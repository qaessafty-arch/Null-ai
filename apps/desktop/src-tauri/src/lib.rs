//! NULL desktop shell.
//!
//! Responsibilities (everything else lives in the shared server and web UI):
//! * start the bundled NULL server on loopback with a per-launch token and the
//!   vault master key from the OS keychain, and stop it on exit;
//! * hand the webview its connection over IPC (`server_connection`);
//! * a global emergency stop (tray menu + Ctrl/Cmd+Shift+Backspace) that works
//!   even when the window is hidden or unresponsive.

use null_desktop_core::{emergency_stop, find_node, free_port, random_hex, server_script, wait_healthy, ServerLaunch};
use serde::Serialize;
use std::process::Child;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const KEYRING_SERVICE: &str = "ai.null.desktop";
const KEYRING_USER: &str = "vault-master-key";

#[derive(Clone, Serialize)]
struct Connection {
    url: String,
    token: String,
}

#[derive(Default)]
enum ServerState {
    #[default]
    Starting,
    Ready { conn: Connection, port: u16 },
    Failed(String),
}

#[derive(Default)]
struct Shared {
    state: Mutex<ServerState>,
    changed: Condvar,
    child: Mutex<Option<Child>>,
}

type AppState = Arc<Shared>;

/// The vault master key never touches disk in plain text: it lives in the OS keychain
/// (Windows Credential Manager, macOS Keychain, Secret Service on Linux).
fn master_key() -> Result<String, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| format!("OS keychain unavailable: {e}"))?;
    match entry.get_password() {
        Ok(k) => Ok(k),
        Err(keyring::Error::NoEntry) => {
            let k = random_hex(32).map_err(|e| e.to_string())?;
            entry.set_password(&k).map_err(|e| format!("could not store the master key in the OS keychain: {e}"))?;
            Ok(k)
        }
        Err(e) => Err(format!("could not read the master key from the OS keychain: {e}")),
    }
}

fn start_server(app: &AppHandle, shared: &AppState) -> Result<(Connection, u16), String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let launch = ServerLaunch {
        node: find_node(std::env::var("NULL_NODE").ok().as_deref()).map_err(|e| e.to_string())?,
        script: server_script(&resources),
        data_dir,
        port: free_port().map_err(|e| e.to_string())?,
        token: random_hex(32).map_err(|e| e.to_string())?,
        master_key: master_key()?,
        ollama_url: std::env::var("OLLAMA_URL").ok(),
    };
    let child = launch.command().spawn().map_err(|e| format!("could not start the NULL server: {e}"))?;
    *shared.child.lock().unwrap() = Some(child);
    wait_healthy(launch.port, Duration::from_secs(30)).map_err(|e| e.to_string())?;
    Ok((Connection { url: launch.url(), token: launch.token.clone() }, launch.port))
}

fn stop_server(shared: &AppState) {
    if let Some(mut child) = shared.child.lock().unwrap().take() {
        child.kill().ok();
        child.wait().ok();
    }
}

fn trigger_emergency_stop(shared: &AppState) -> Result<(), String> {
    let state = shared.state.lock().unwrap();
    match &*state {
        ServerState::Ready { conn, port } => emergency_stop(*port, &conn.token).map_err(|e| e.to_string()),
        ServerState::Starting => Err("the NULL server is still starting".into()),
        ServerState::Failed(e) => Err(e.clone()),
    }
}

/// Waits (up to 40 s) for the local server, then returns where it is.
#[tauri::command]
fn server_connection(state: State<'_, AppState>) -> Result<Connection, String> {
    let guard = state.state.lock().unwrap();
    let (guard, _) = state
        .changed
        .wait_timeout_while(guard, Duration::from_secs(40), |s| matches!(s, ServerState::Starting))
        .unwrap();
    match &*guard {
        ServerState::Ready { conn, .. } => Ok(conn.clone()),
        ServerState::Starting => Err("the NULL server did not start in time".into()),
        ServerState::Failed(e) => Err(e.clone()),
    }
}

#[tauri::command]
fn desktop_emergency_stop(state: State<'_, AppState>) -> Result<(), String> {
    trigger_emergency_stop(&state)
}

pub fn run() {
    let shared: AppState = Arc::default();
    let stop_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Backspace);

    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &stop_shortcut && event.state() == ShortcutState::Pressed {
                        let shared = app.state::<AppState>().inner().clone();
                        if let Err(e) = trigger_emergency_stop(&shared) {
                            eprintln!("emergency stop failed: {e}");
                        }
                    }
                })
                .build(),
        )
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![server_connection, desktop_emergency_stop])
        .setup(move |app| {
            if let Err(e) = app.global_shortcut().register(stop_shortcut) {
                eprintln!("could not register the emergency stop shortcut: {e}");
            }

            let stop = MenuItem::with_id(app, "stop", "Emergency stop", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "Show NULL", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&stop, &show, &quit])?;
            let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("NULL").on_menu_event(|app, event| match event.id.as_ref() {
                "stop" => {
                    let shared = app.state::<AppState>().inner().clone();
                    if let Err(e) = trigger_emergency_stop(&shared) {
                        eprintln!("emergency stop failed: {e}");
                    }
                }
                "show" => {
                    if let Some(w) = app.get_webview_window("main") {
                        w.show().ok();
                        w.set_focus().ok();
                    }
                }
                "quit" => app.exit(0),
                _ => {}
            });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            let handle = app.handle().clone();
            let shared = shared.clone();
            std::thread::spawn(move || {
                let next = match start_server(&handle, &shared) {
                    Ok((conn, port)) => ServerState::Ready { conn, port },
                    Err(e) => {
                        stop_server(&shared);
                        ServerState::Failed(e)
                    }
                };
                *shared.state.lock().unwrap() = next;
                shared.changed.notify_all();
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building NULL");

    app.run(move |handle, event| {
        if let RunEvent::Exit = event {
            stop_server(&handle.state::<AppState>().inner().clone());
        }
    });
}
