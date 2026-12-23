//! Desktop shell of the untis GUI.
//!
//! The shell is deliberately thin: it starts the Go backend (`untisd`)
//! as a sidecar, reads the connection line the backend prints on start
//! and hands it to the frontend through the `backend_info` command. If the
//! backend crashes, the shell starts it again. All application logic lives
//! in the backend and the TypeScript frontend.

use serde::{Deserialize, Serialize};
use std::future::Future;
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::mpsc::Receiver;
use tokio::sync::watch;
use tokio::time::Instant;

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

/// Notes a crash and returns how long to wait before the next start, or None
/// to give up. Forgets the crashes that are too long ago.
fn restart_delay(crashes: &mut Vec<Instant>, now: Instant) -> Option<Duration> {
    crashes.push(now);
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

/// How long a page that lost its connection waits for another backend. One that
/// is told to stop closes its port first, but ends only after its open requests.
const END_TIMEOUT: Duration = Duration::from_secs(10);

/// Returns the backend connection details, waiting for the sidecar to
/// start if necessary. `lost` is the token of a connection that broke.
#[tauri::command]
async fn backend_info(state: State<'_, Backend>, lost: Option<String>) -> Result<BackendInfo, String> {
    connection(&state.info, lost).await
}

async fn connection(info: &watch::Sender<Option<Handshake>>, lost: Option<String>) -> Handshake {
    let mut rx = info.subscribe();
    let other = |v: &Option<Handshake>| match v {
        None => false,
        Some(Ok(info)) => lost.as_ref() != Some(&info.token),
        Some(Err(_)) => true,
    };
    // A connection can also break although the backend goes on.
    let _ = tokio::time::timeout(END_TIMEOUT, rx.wait_for(other)).await;
    let res = rx.wait_for(|v| v.is_some()).await.map_err(|_| "backend stopped before it was ready".to_string())?;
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
        let state = app.state::<Backend>();
        if let Some(err) = supervise(&state.info, || run_backend(&app)).await {
            eprintln!("{err}");
            // In this order: a retry must not be overwritten by the error.
            state.info.send_replace(Some(Err(err)));
            state.process.lock().unwrap().supervised = false;
        }
    });
}

/// Runs the backend with `run` until it cannot be started or crashes too
/// often, and returns why. None when the app is closing. Each start has a new
/// address and token: the page asks for them when it loses the connection, and
/// sends nothing more to the old address, where any program could listen now.
async fn supervise<F>(info: &watch::Sender<Option<Handshake>>, run: impl Fn() -> F) -> Option<String>
where
    F: Future<Output = Exit>,
{
    let mut crashes = Vec::new();
    let mut worked = false;
    loop {
        let reason = match run().await {
            Exit::Closing => return None,
            Exit::Early(err) if !worked => return Some(err),
            Exit::Early(err) => Some(err), // it can work again, for example with more memory
            Exit::Crashed(reason) => reason,
        };
        worked = true;
        info.send_replace(None); // whoever asks waits for the next start
        let Some(delay) = restart_delay(&mut crashes, Instant::now()) else {
            return Some(match reason {
                Some(reason) => format!("untisd keeps stopping: {reason}"),
                None => "untisd keeps stopping".into(),
            });
        };
        tokio::time::sleep(delay).await;
    }
}

/// How a run of the backend ended.
enum Exit {
    /// Before its handshake, with the reason.
    Early(String),
    /// After it was ready, with the reason if it gave one.
    Crashed(Option<String>),
    /// Together with the app.
    Closing,
}

/// Runs the backend once and publishes its handshake.
async fn run_backend(app: &tauri::AppHandle) -> Exit {
    let state = app.state::<Backend>();
    let (_running, ended) = mpsc::channel::<()>(); // dropped when this run is over
    let mut events = {
        let mut process = state.process.lock().unwrap();
        if process.closing {
            return Exit::Closing;
        }
        match spawn_backend(app) {
            Ok((events, child)) => {
                process.sidecar = Some(Sidecar { child, ended });
                events
            }
            Err(err) => return Exit::Early(err),
        }
    };

    let mut buf = String::new();
    let mut ready = false;
    let mut reason = None;
    let mut code = None;
    while let Some(ev) = events.recv().await {
        match ev {
            CommandEvent::Stdout(bytes) if !ready => {
                buf.push_str(&String::from_utf8_lossy(&bytes));
                match parse_handshake(&buf) {
                    Some(Ok(parsed)) => {
                        ready = true;
                        state.info.send_replace(Some(Ok(parsed)));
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
    if process.closing {
        return Exit::Closing;
    }
    if !ready {
        return Exit::Early(exited_early(code, reason));
    }
    Exit::Crashed(reason)
}

fn spawn_backend(app: &tauri::AppHandle) -> Result<(Receiver<CommandEvent>, CommandChild), String> {
    let command = app
        .shell()
        .sidecar("untisd")
        .map_err(|e| format!("untisd sidecar missing: {e}"))?
        // The backend exits when our end of its stdin closes, so it never
        // outlives the shell, even if the shell is killed.
        .args(["--watch-stdin"]);
    command.spawn().map_err(|e| format!("could not start untisd: {e}"))
}

/// Brings the window to the front, for a user who starts the app again. If the
/// backend was given up, it tries again like the Retry button.
fn show_window(app: &tauri::AppHandle) {
    let failed = app.try_state::<Backend>().is_some_and(|b| matches!(*b.info.borrow(), Some(Err(_))));
    if failed {
        start_backend(app);
    }
    for window in app.webview_windows().values() {
        if failed {
            let _ = window.reload();
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // First, so that a second start ends before it starts anything else.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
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
                // Whoever starts the app from now on wants a new window.
                tauri_plugin_single_instance::destroy(window.app_handle());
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
            // For a restart, which closes no window.
            tauri_plugin_single_instance::destroy(handle);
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
    use std::cell::RefCell;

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
        note_reason(&mut reason, "fatal error: out of memory\n\ngoroutine 1 [running]:\n");
        assert_eq!(reason.as_deref(), Some("fatal error: out of memory"));
    }

    fn crash() -> Exit {
        Exit::Crashed(Some("too many open files".into()))
    }

    fn backend(token: &str) -> BackendInfo {
        BackendInfo { port: 1, token: token.into(), version: "dev".into() }
    }

    /// Returns the result of `f` and the time it took, on a clock that runs
    /// ahead when everything waits.
    fn timed<T>(f: impl Future<Output = T>) -> (T, Duration) {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().unwrap();
        runtime.block_on(async {
            let start = Instant::now();
            (f.await, start.elapsed())
        })
    }

    /// Lets `supervise` run with these ends of backends that run for a while.
    /// Returns its result and the time it took.
    fn supervised(runs: Duration, exits: impl IntoIterator<Item = Exit>) -> (Option<String>, Duration) {
        let info = watch::Sender::new(None);
        let exits = RefCell::new(exits.into_iter());
        let run = || {
            let exit = exits.borrow_mut().next().expect("one start too many");
            assert!(info.borrow().is_none(), "the page can still get the old address");
            info.send_replace(Some(Ok(backend("old"))));
            async move {
                tokio::time::sleep(runs).await;
                exit
            }
        };
        let got = timed(supervise(&info, run));
        assert!(exits.borrow_mut().next().is_none(), "one start is missing");
        got
    }

    #[test]
    fn starts_again_after_a_crash() {
        // pauses of 0.5 and 1 seconds
        assert_eq!(supervised(Duration::ZERO, [crash(), crash(), Exit::Closing]), (None, Duration::from_millis(1500)));
    }

    #[test]
    fn gives_up_after_many_crashes_and_says_why() {
        let (result, _) = supervised(Duration::ZERO, (0..6).map(|_| crash()));
        assert_eq!(result.as_deref(), Some("untisd keeps stopping: too many open files"));
    }

    #[test]
    fn goes_on_when_it_crashes_only_now_and_then() {
        let (result, _) = supervised(Duration::from_secs(61), (0..20).map(|_| crash()).chain([Exit::Closing]));
        assert_eq!(result, None);
    }

    #[test]
    fn shows_why_it_does_not_start() {
        let early = || Exit::Early("no settings".into());
        assert_eq!(supervised(Duration::ZERO, [early()]).0.as_deref(), Some("no settings"));
    }

    #[test]
    fn tries_again_when_a_start_after_a_crash_fails() {
        let early = || Exit::Early("out of memory".into());
        assert_eq!(supervised(Duration::ZERO, [crash(), early(), Exit::Closing]).0, None);
        let (result, _) = supervised(Duration::ZERO, [crash(), early(), early(), early(), early(), early()]);
        assert_eq!(result.as_deref(), Some("untisd keeps stopping: out of memory"));
    }

    /// What a page gets that lost the connection with the token "old", while
    /// the backend changes like this, one second each.
    fn after_loss(changes: Vec<Option<Handshake>>) -> (Result<String, String>, Duration) {
        let info = std::sync::Arc::new(watch::Sender::new(Some(Ok(backend("old")))));
        timed(async {
            let sender = info.clone();
            tokio::spawn(async move {
                for c in changes {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    sender.send_replace(c);
                }
            });
            connection(&info, Some("old".into())).await.map(|b| b.token)
        })
    }

    #[test]
    fn a_page_waits_for_the_next_backend_while_the_old_one_ends() {
        assert_eq!(after_loss(vec![None, Some(Ok(backend("new")))]), (Ok("new".into()), Duration::from_secs(2)));
        assert_eq!(after_loss(vec![None, Some(Err("given up".into()))]), (Err("given up".into()), Duration::from_secs(2)));
    }

    #[test]
    fn a_page_goes_on_when_the_backend_never_ended() {
        assert_eq!(after_loss(vec![]), (Ok("old".into()), END_TIMEOUT));
    }

    #[test]
    fn a_page_waits_for_a_slow_start() {
        let changes = (0..20).map(|_| None).chain([Some(Ok(backend("new")))]).collect();
        assert_eq!(after_loss(changes), (Ok("new".into()), Duration::from_secs(21)));
    }

    #[test]
    fn a_new_page_gets_the_backend_at_once() {
        let info = watch::Sender::new(Some(Ok(backend("old"))));
        let (got, took) = timed(connection(&info, None));
        assert_eq!((got.unwrap().token, took), ("old".into(), Duration::ZERO));
    }

    #[test]
    fn restarts_after_a_crash_but_not_forever() {
        let start = Instant::now();
        let mut crashes = Vec::new();
        let mut crash = |now| restart_delay(&mut crashes, now);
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
