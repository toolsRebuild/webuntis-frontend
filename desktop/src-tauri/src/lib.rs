//! Desktop shell of the untis GUI.
//!
//! The shell is deliberately thin: it starts the Go backend (`untisd`)
//! as a sidecar, reads the connection line the backend prints on start
//! and hands it to the frontend through the `backend_info` command. All
//! application logic lives in the backend and the TypeScript frontend.

use serde::{Deserialize, Serialize};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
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

/// Shared state: the handshake (once known) and the running backend.
struct Backend {
    info: watch::Receiver<Option<Handshake>>,
    sidecar: Mutex<Option<Sidecar>>,
}

/// Returns the backend connection details, waiting for the sidecar to
/// start if necessary.
#[tauri::command]
async fn backend_info(state: State<'_, Backend>) -> Result<BackendInfo, String> {
    let mut rx = state.info.clone();
    let res = rx
        .wait_for(|v| v.is_some())
        .await
        .map_err(|_| "backend stopped before it was ready".to_string())?;
    res.clone().expect("checked by wait_for")
}

/// Restarts the app after the built-in updater replaced its files (the
/// AppImage or the programs of a portable folder). The backend is stopped
/// by the exit handler below; the new process starts the new one.
#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
    app.request_restart();
}

fn spawn_backend(app: &tauri::AppHandle) -> Result<(Sidecar, watch::Receiver<Option<Handshake>>), String> {
    let (tx, rx) = watch::channel(None);
    let (running, ended) = mpsc::channel::<()>();
    let (mut events, child) = app
        .shell()
        .sidecar("untisd")
        .map_err(|e| format!("untisd sidecar missing: {e}"))?
        // The backend exits when our end of its stdin closes, so it never
        // outlives the shell, even if the shell is killed.
        .args(["--watch-stdin"])
        .spawn()
        .map_err(|e| format!("could not start untisd: {e}"))?;

    tauri::async_runtime::spawn(async move {
        let _running = running; // dropped at the end of this task
        let mut buf = String::new();
        let mut ready = false;
        let mut reason = None;
        while let Some(ev) = events.recv().await {
            match ev {
                CommandEvent::Stdout(bytes) if !ready => {
                    buf.push_str(&String::from_utf8_lossy(&bytes));
                    if let Some(parsed) = parse_handshake(&buf) {
                        ready = true;
                        let _ = tx.send(Some(parsed));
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
                    if !ready {
                        let _ = tx.send(Some(Err(exited_early(status.code, reason.take()))));
                    }
                    break;
                }
                _ => {}
            }
        }
    });
    Ok((Sidecar { child, ended }, rx))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle();
            let backend = match spawn_backend(handle) {
                Ok((sidecar, info)) => Backend { info, sidecar: Mutex::new(Some(sidecar)) },
                Err(err) => {
                    eprintln!("{err}");
                    let (_tx, info) = watch::channel(Some(Err(err)));
                    Backend { info, sidecar: Mutex::new(None) }
                }
            };
            app.manage(backend);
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
        .invoke_handler(tauri::generate_handler![backend_info, restart_app])
        .build(tauri::generate_context!())
        .expect("error while building the untis desktop app");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let sidecar = handle.state::<Backend>().sidecar.lock().unwrap().take();
            if let Some(sidecar) = sidecar {
                sidecar.stop();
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
    fn reports_garbage() {
        let err = parse_handshake("panic: boom\n").unwrap().unwrap_err();
        assert!(err.contains("unexpected handshake"));
    }
}
