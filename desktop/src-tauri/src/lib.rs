//! Desktop shell of the untis GUI.
//!
//! The shell is deliberately thin: it starts the Go backend (`untisd`)
//! as a sidecar, reads the connection line the backend prints on start
//! and hands it to the frontend through the `backend_info` command. If the
//! backend crashes, the shell starts it again. All application logic lives
//! in the backend and the TypeScript frontend.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::mpsc::Receiver;
use tokio::sync::watch;

/// Connection details printed by `untisd` as its first stdout line.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackendInfo {
    pub port: u16,
    pub token: String,
    pub version: String,
}

type Handshake = Result<BackendInfo, String>;

/// Parses the first complete line of the sidecar's stdout. Returns None
/// while no full line has arrived yet.
fn parse_handshake(buf: &str) -> Option<Handshake> {
    let (line, _) = buf.split_once('\n')?;
    Some(
        serde_json::from_str::<BackendInfo>(line.trim())
            .map_err(|e| format!("unexpected handshake from untisd: {e}")),
    )
}

/// Adds a piece of stderr to the reason `untisd` may give for exiting: its
/// last line that starts with "untisd: ", or the first one of a Go panic. Log
/// lines look different.
fn note_reason(reason: &mut Option<String>, stderr: &str) {
    let is_panic = |l: &str| l.starts_with("panic: ") || l.starts_with("fatal error: ");
    let line = stderr.lines().rev().find_map(|l| l.trim().strip_prefix("untisd: ").or(is_panic(l).then_some(l)));
    if let Some(line) = line {
        *reason = Some(line.to_string());
    }
}

/// The error for a backend that stopped before its handshake.
fn exited_early(code: Option<i32>, reason: Option<String>) -> String {
    match reason {
        Some(reason) => format!("untisd exited early: {reason}"),
        None => format!("untisd exited early (code {code:?})"),
    }
}

/// The backend is given up when it crashed more often than this within
/// [`CRASH_WINDOW`]: it would crash again, and each start asks WebUntis.
const MAX_CRASHES: usize = 5;
const CRASH_WINDOW: Duration = Duration::from_secs(5 * 60);

/// After a longer time without a backend it gets a new address and token. The
/// page tries the old address again after three seconds and sends its token
/// there, so another program that takes the port would get to know it.
const MAX_RESUME: Duration = Duration::from_secs(3);

/// How long to wait before the next start after these crashes (the last one
/// included), or None to give up. Forgets those that are too long ago.
fn restart_delay(crashes: &mut Vec<Instant>, now: Instant) -> Option<Duration> {
    crashes.retain(|t| now.duration_since(*t) < CRASH_WINDOW);
    (crashes.len() <= MAX_CRASHES).then(|| Duration::from_millis(250) * 2u32.pow(crashes.len() as u32))
}

/// The running backend.
struct Sidecar {
    child: CommandChild,
    /// Disconnects when the process has ended.
    ended: mpsc::Receiver<()>,
}

impl Sidecar {
    /// Ends the backend by closing its stdin. Killing it could cut off a save.
    fn stop(self) {
        drop(self.child);
        // It ends without us as well. Waiting only keeps a restart of the app
        // from meeting the old one. It gives open requests up to 3 seconds.
        let _ = self.ended.recv_timeout(Duration::from_secs(4));
    }
}

/// How long the page may take to save the last changes when the window is
/// closed. It gives up by itself after one second.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);

/// Shared state: the handshake, None while the backend is starting, and the
/// running backend.
struct Backend {
    info: watch::Sender<Option<Handshake>>,
    process: Mutex<Process>,
}

#[derive(Default)]
struct Process {
    sidecar: Option<Sidecar>,
    /// Whether `supervise` runs.
    supervised: bool,
    /// The app is closing, so nothing may start any more.
    closing: bool,
}

/// Returns the backend connection details, waiting for the sidecar to
/// start if necessary.
#[tauri::command]
async fn backend_info(state: State<'_, Backend>) -> Result<BackendInfo, String> {
    let mut rx = state.info.subscribe();
    let res = rx
        .wait_for(|v| v.is_some())
        .await
        .map_err(|_| "backend stopped before it was ready".to_string())?;
    res.clone().expect("checked by wait_for")
}

/// Starts the backend again after it was given up. The Retry button of the
/// start screen calls this before it loads the page again.
#[tauri::command]
fn retry_backend(app: tauri::AppHandle) {
    start_backend(&app);
}

/// Restarts the app after the built-in updater replaced its files (the
/// AppImage or the programs of a portable folder). The backend is stopped
/// by the exit handler below; the new process starts the new one.
#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
    app.request_restart();
}

/// Starts the backend and keeps it running, unless that is already the case.
fn start_backend(app: &tauri::AppHandle) {
    let state = app.state::<Backend>();
    {
        let mut process = state.process.lock().unwrap();
        if process.supervised || process.closing {
            return;
        }
        process.supervised = true;
    }
    state.info.send_replace(None);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let run = |start| run_backend(&app, start);
        if let Some(err) = supervise(run, || reload_page(&app)).await {
            eprintln!("{err}");
            let state = app.state::<Backend>();
            // In this order: a retry must not be overwritten by the error.
            state.info.send_replace(Some(Err(err)));
            state.process.lock().unwrap().supervised = false;
        }
    });
}

/// How to start the backend.
#[derive(Clone, Debug)]
enum Start {
    First,
    /// At the address and with the token that the open page knows. It goes on
    /// by itself as soon as the backend is back.
    Resume(BackendInfo),
    /// At a new address. The open page has to be loaded again.
    Moved,
}

/// Runs the backend with `run` until it cannot be started or crashes too
/// often, and returns why. None when the app is closing. `reload` loads the
/// open page again, which then shows the start screen with the error.
async fn supervise<F: Future<Output = Exit>>(run: impl Fn(Start) -> F, reload: impl Fn()) -> Option<String> {
    let mut crashes = Vec::new();
    let mut start = Start::First;
    // Since when the page may have been without a backend. Several short pauses
    // add up if it could not connect in between.
    let mut away = tokio::time::Instant::now();
    loop {
        let started = tokio::time::Instant::now();
        let mut exit = run(start.clone()).await;
        if let (Start::Resume(_), Exit::Early(err)) = (&start, &exit) {
            eprintln!("{err}; trying another address");
            exit = run(Start::Moved).await;
        }
        match exit {
            Exit::Closing => return None,
            Exit::Early(err) => {
                if !matches!(start, Start::First) {
                    reload();
                }
                return Some(err);
            }
            Exit::Crashed(info, reason) => {
                let now = Instant::now();
                crashes.push(now);
                let Some(delay) = restart_delay(&mut crashes, now) else {
                    reload();
                    return Some(match reason {
                        Some(reason) => format!("untisd keeps stopping: {reason}"),
                        None => "untisd keeps stopping".into(),
                    });
                };
                if started.elapsed() > MAX_RESUME {
                    away = tokio::time::Instant::now(); // long enough for the page to connect
                }
                start = if away.elapsed() + delay < MAX_RESUME { Start::Resume(info) } else { Start::Moved };
                tokio::time::sleep(delay).await;
            }
        }
    }
}

fn reload_page(app: &tauri::AppHandle) {
    for window in app.webview_windows().values() {
        if let Err(err) = window.eval("location.reload()") {
            eprintln!("could not reload the page: {err}");
        }
    }
}

/// How a run of the backend ended.
enum Exit {
    /// Before its handshake, with the reason. It would do so again.
    Early(String),
    /// After it was ready, with the reason if it gave one.
    Crashed(BackendInfo, Option<String>),
    /// Together with the app.
    Closing,
}

/// Runs the backend once and publishes its handshake.
async fn run_backend(app: &tauri::AppHandle, start: Start) -> Exit {
    let state = app.state::<Backend>();
    let (_running, ended) = mpsc::channel::<()>(); // dropped when this run is over
    let mut events = {
        let mut process = state.process.lock().unwrap();
        if process.closing {
            return Exit::Closing;
        }
        match spawn_backend(app, &start) {
            Ok((events, child)) => {
                process.sidecar = Some(Sidecar { child, ended });
                events
            }
            Err(err) => return Exit::Early(err),
        }
    };

    let mut buf = String::new();
    let mut info = None;
    let mut reason = None;
    let mut code = None;
    while let Some(ev) = events.recv().await {
        match ev {
            CommandEvent::Stdout(bytes) if info.is_none() => {
                buf.push_str(&String::from_utf8_lossy(&bytes));
                match parse_handshake(&buf) {
                    Some(Ok(parsed)) => {
                        info = Some(parsed.clone());
                        state.info.send_replace(Some(Ok(parsed)));
                        if let Start::Moved = start {
                            reload_page(app);
                        }
                    }
                    Some(Err(err)) => {
                        // Not our backend, or a broken one.
                        if let Some(sidecar) = state.process.lock().unwrap().sidecar.take() {
                            let _ = sidecar.child.kill();
                        }
                        return Exit::Early(err);
                    }
                    None => {}
                }
            }
            CommandEvent::Stderr(bytes) => {
                let text = String::from_utf8_lossy(&bytes);
                eprint!("{text}");
                note_reason(&mut reason, &text);
            }
            CommandEvent::Error(err) => eprintln!("untisd: {err}"),
            CommandEvent::Terminated(status) => {
                eprintln!("untisd exited: {:?}", status.code);
                code = status.code;
                break;
            }
            _ => {}
        }
    }

    let mut process = state.process.lock().unwrap();
    process.sidecar = None;
    match info {
        _ if process.closing => Exit::Closing,
        Some(info) => {
            state.info.send_replace(None); // whoever asks waits for the next start
            Exit::Crashed(info, reason)
        }
        None => Exit::Early(exited_early(code, reason)),
    }
}

/// Tells the backend to take over an address and token. Not as arguments, which
/// other users of the machine can read.
fn resume_env(start: &Start) -> HashMap<String, String> {
    let Start::Resume(info) = start else { return HashMap::new() };
    HashMap::from([
        ("UNTISD_RESUME_ADDR".into(), format!("127.0.0.1:{}", info.port)),
        ("UNTISD_RESUME_TOKEN".into(), info.token.clone()),
    ])
}

fn spawn_backend(app: &tauri::AppHandle, start: &Start) -> Result<(Receiver<CommandEvent>, CommandChild), String> {
    let command = app
        .shell()
        .sidecar("untisd")
        .map_err(|e| format!("untisd sidecar missing: {e}"))?
        // The backend exits when our end of its stdin closes, so it never
        // outlives the shell, even if the shell is killed.
        .args(["--watch-stdin"])
        .envs(resume_env(start));
    command.spawn().map_err(|e| format!("could not start untisd: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            app.manage(Backend { info: watch::Sender::new(None), process: Mutex::default() });
            start_backend(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // The page closes the window once everything is saved. It cannot if
            // it hangs, crashed or did not start again after a reload.
            if let WindowEvent::CloseRequested { .. } = event {
                let window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(CLOSE_TIMEOUT);
                    let _ = window.destroy(); // an error if it is closed already
                });
            }
        })
        .invoke_handler(tauri::generate_handler![backend_info, retry_backend, restart_app])
        .build(tauri::generate_context!())
        .expect("error while building the untis desktop app");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<Backend>();
            let sidecar = {
                let mut process = state.process.lock().unwrap();
                process.closing = true;
                process.sidecar.take()
            }; // unlocked again: the end of the run needs the lock too
            if let Some(sidecar) = sidecar {
                sidecar.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[test]
    fn waits_for_a_full_line() {
        assert!(parse_handshake(r#"{"port": 1"#).is_none());
    }

    #[test]
    fn parses_the_first_line() {
        let info = parse_handshake("{\"port\":41234,\"token\":\"abc\",\"version\":\"dev\"}\r\nlog line\n")
            .unwrap()
            .unwrap();
        assert_eq!(info.port, 41234);
        assert_eq!(info.token, "abc");
        assert_eq!(info.version, "dev");
    }

    #[test]
    fn passes_on_why_the_backend_exited() {
        let mut reason = None;
        note_reason(&mut reason, "time=2026-10-05T07:50:00 level=INFO msg=starting\n");
        assert_eq!(exited_early(Some(1), reason.clone()), "untisd exited early (code Some(1))");
        note_reason(&mut reason, "untisd: open /c/settings.json: permission denied\n");
        note_reason(&mut reason, "\n");
        assert_eq!(exited_early(Some(1), reason), "untisd exited early: open /c/settings.json: permission denied");

        let mut reason = None;
        note_reason(&mut reason, "panic: runtime error: index out of range\n\ngoroutine 1 [running]:\nmain.main()\n");
        assert_eq!(reason.as_deref(), Some("panic: runtime error: index out of range"));
    }

    fn crash(port: u16, reason: Option<&str>) -> Exit {
        let info = BackendInfo { port, token: format!("token {port}"), version: "dev".into() };
        Exit::Crashed(info, reason.map(Into::into))
    }

    /// Lets `supervise` run with these ends. Returns how it started the backend
    /// each time, how often it loaded the page again, and its result.
    fn supervised(exits: Vec<Exit>) -> (Vec<String>, usize, Option<String>) {
        let (starts, reloads, result, _) = supervised_for(Duration::ZERO, exits);
        (starts, reloads, result)
    }

    /// The same with backends that run for a while, and with the time it took.
    fn supervised_for(runs: Duration, exits: Vec<Exit>) -> (Vec<String>, usize, Option<String>, Duration) {
        let exits = RefCell::new(exits.into_iter());
        let starts = RefCell::new(Vec::new());
        let reloads = Cell::new(0);
        let run = |start| {
            starts.borrow_mut().push(match start {
                Start::Resume(info) => format!("{} with {}", info.port, info.token),
                other => format!("{other:?}"),
            });
            let exit = exits.borrow_mut().next().expect("one start too many");
            async move {
                tokio::time::sleep(runs).await;
                exit
            }
        };
        // the clock runs ahead when everything waits
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().unwrap();
        let (result, took) = runtime.block_on(async {
            let start = tokio::time::Instant::now();
            (supervise(run, || reloads.set(reloads.get() + 1)).await, start.elapsed())
        });
        assert!(exits.borrow_mut().next().is_none(), "one start is missing");
        (starts.into_inner(), reloads.get(), result, took)
    }

    #[test]
    fn goes_on_where_it_crashed() {
        let got = supervised(vec![crash(1, None), Exit::Closing]);
        assert_eq!(got, (vec!["First".into(), "1 with token 1".into()], 0, None));
    }

    #[test]
    fn moves_when_the_address_is_taken() {
        let got = supervised(vec![crash(1, None), Exit::Early("address in use".into()), crash(2, None), Exit::Closing]);
        let starts = ["First", "1 with token 1", "Moved", "2 with token 2"].map(String::from).to_vec();
        assert_eq!(got, (starts, 0, None));
    }

    #[test]
    fn gives_up_after_many_crashes_and_says_why() {
        let crashes = (1..=6).map(|port| crash(port, Some("too many open files"))).collect();
        let (starts, reloads, result) = supervised(crashes);
        // nobody else gets the token during the long pauses
        assert_eq!(starts, ["First", "1 with token 1", "2 with token 2", "Moved", "Moved", "Moved"]);
        assert_eq!((reloads, result.as_deref()), (1, Some("untisd keeps stopping: too many open files")));
    }

    #[test]
    fn goes_on_after_a_crash_long_after_the_last_one() {
        // each run lasts long enough for the page to connect again
        let got = supervised_for(Duration::from_secs(60), vec![crash(1, None), crash(1, None), crash(1, None), Exit::Closing]);
        assert_eq!(got.0, ["First", "1 with token 1", "1 with token 1", "1 with token 1"]);
        // four runs, with pauses of 0.5, 1 and 2 seconds in between
        assert_eq!(got.3, Duration::from_millis(243_500));
    }

    #[test]
    fn hands_over_the_address_and_the_token() {
        let info = BackendInfo { port: 41234, token: "abc".into(), version: "dev".into() };
        let env = resume_env(&Start::Resume(info));
        assert_eq!((env["UNTISD_RESUME_ADDR"].as_str(), env["UNTISD_RESUME_TOKEN"].as_str()), ("127.0.0.1:41234", "abc"));
        assert!(resume_env(&Start::First).is_empty() && resume_env(&Start::Moved).is_empty());
    }

    #[test]
    fn shows_why_it_does_not_start() {
        let early = || Exit::Early("no settings".into());
        assert_eq!(supervised(vec![early()]), (vec!["First".into()], 0, Some("no settings".into())));
        let (starts, reloads, result) = supervised(vec![crash(1, None), early(), early()]);
        assert_eq!((starts.len(), reloads, result.as_deref()), (3, 1, Some("no settings")));
    }

    #[test]
    fn restarts_after_a_crash_but_not_forever() {
        let start = Instant::now();
        let mut crashes = Vec::new();
        let mut crash = |now: Instant| {
            crashes.push(now);
            restart_delay(&mut crashes, now)
        };
        let delays: Vec<_> = (0..6).map(|i| crash(start + Duration::from_secs(i)).map(|d| d.as_millis())).collect();
        assert_eq!(delays, [Some(500), Some(1000), Some(2000), Some(4000), Some(8000), None]);
        // a crash much later has nothing to do with these
        assert_eq!(crash(start + CRASH_WINDOW * 2), Some(Duration::from_millis(500)));
    }

    #[test]
    fn reports_garbage() {
        let err = parse_handshake("panic: boom\n").unwrap().unwrap_err();
        assert!(err.contains("unexpected handshake"));
    }
}
