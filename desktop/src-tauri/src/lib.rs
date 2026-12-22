//! Desktop shell of the untis GUI.
//!
//! The shell is deliberately thin: it starts the Go backend (`untisd`)
//! as a sidecar, reads the connection line the backend prints on start
//! and hands it to the frontend through the `backend_info` command. If the
//! backend crashes, the shell starts it again. All application logic lives in the backend and the TypeScript frontend.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, State};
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
/// last line that starts with "untisd: ". Log lines look different.
fn note_reason(reason: &mut Option<String>, stderr: &str) {
    if let Some(line) = stderr.lines().rev().find_map(|l| l.trim().strip_prefix("untisd: ")) {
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

/// How long to wait before the next start after these crashes (the last one
/// included), or None to give up. Forgets those that are too long ago.
fn restart_delay(crashes: &mut Vec<Instant>, now: Instant) -> Option<Duration> {
    crashes.retain(|t| now.duration_since(*t) < CRASH_WINDOW);
    (crashes.len() <= MAX_CRASHES).then(|| Duration::from_millis(250) * 2u32.pow(crashes.len() as u32))
}

/// Shared state: the handshake, None while the backend is starting, and the
/// running child.
struct Backend {
    info: watch::Sender<Option<Handshake>>,
    process: Mutex<Process>,
}

#[derive(Default)]
struct Process {
    child: Option<CommandChild>,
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
        if let Some(err) = supervise(&app).await {
            eprintln!("{err}");
            let state = app.state::<Backend>();
            // In this order: a retry must not be overwritten by the error.
            state.info.send_replace(Some(Err(err)));
            state.process.lock().unwrap().supervised = false;
        }
    });
}

/// Runs the backend until it cannot be started or crashes too often, and
/// returns why. None when the app is closing.
async fn supervise(app: &tauri::AppHandle) -> Option<String> {
    let mut crashes = Vec::new();
    let mut last: Option<BackendInfo> = None;
    loop {
        // The open page knows the old address and token. With the same ones it
        // goes on by itself as soon as the backend is back.
        let exit = match run_backend(app, last.as_ref(), false).await {
            Exit::Early(err) if last.is_some() => {
                eprintln!("{err}; trying another address");
                run_backend(app, None, true).await
            }
            exit => exit,
        };
        match exit {
            Exit::Closing => return None,
            Exit::Early(err) => {
                if last.is_some() {
                    reload_page(app); // to the start screen, which shows the error
                }
                return Some(err);
            }
            Exit::Crashed(info) => {
                last = Some(info);
                app.state::<Backend>().info.send_replace(None);
                let now = Instant::now();
                crashes.push(now);
                let Some(delay) = restart_delay(&mut crashes, now) else {
                    reload_page(app);
                    return Some("untisd keeps stopping, see the log of the app".into());
                };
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
    /// After it was ready.
    Crashed(BackendInfo),
    /// Together with the app.
    Closing,
}

/// Runs the backend once, at the address and with the token of `resume` if
/// there is one, and publishes its handshake.
async fn run_backend(app: &tauri::AppHandle, resume: Option<&BackendInfo>, reload: bool) -> Exit {
    let state = app.state::<Backend>();
    let mut events = {
        let mut process = state.process.lock().unwrap();
        if process.closing {
            return Exit::Closing;
        }
        match spawn_backend(app, resume) {
            Ok((events, child)) => {
                process.child = Some(child);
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
                        if reload {
                            reload_page(app);
                        }
                    }
                    Some(Err(err)) => {
                        // Not our backend, or a broken one.
                        if let Some(child) = state.process.lock().unwrap().child.take() {
                            let _ = child.kill();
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
    process.child = None;
    match info {
        _ if process.closing => Exit::Closing,
        Some(info) => Exit::Crashed(info),
        None => Exit::Early(exited_early(code, reason)),
    }
}

fn spawn_backend(app: &tauri::AppHandle, resume: Option<&BackendInfo>) -> Result<(Receiver<CommandEvent>, CommandChild), String> {
    let mut command = app
        .shell()
        .sidecar("untisd")
        .map_err(|e| format!("untisd sidecar missing: {e}"))?
        // The backend exits when our end of its stdin closes, so it never
        // outlives the shell, even if the shell is killed.
        .args(["--watch-stdin"]);
    if let Some(info) = resume {
        // Not as arguments, which other users of the machine can read.
        command = command
            .env("UNTISD_RESUME_ADDR", format!("127.0.0.1:{}", info.port))
            .env("UNTISD_RESUME_TOKEN", &info.token);
    }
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
        .invoke_handler(tauri::generate_handler![backend_info, retry_backend, restart_app])
        .build(tauri::generate_context!())
        .expect("error while building the untis desktop app");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<Backend>();
            let mut process = state.process.lock().unwrap();
            process.closing = true;
            if let Some(child) = process.child.take() {
                let _ = child.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
