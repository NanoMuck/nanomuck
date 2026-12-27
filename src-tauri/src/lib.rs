use std::net::{SocketAddr, TcpStream};
use std::process::Child;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::Duration;

use tauri::{Manager, RunEvent};

mod instance;
mod launch_trust;
mod outside;
mod recovery;
mod service;
mod updates;
mod window;
mod window_place;

use launch_trust::ServiceStart;

static DAEMON: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

fn is_listening(address: SocketAddr) -> bool {
    TcpStream::connect_timeout(&address, Duration::from_millis(150)).is_ok()
}

fn daemon_is_running() -> bool {
    is_listening(SocketAddr::from(([127, 0, 0, 1], 8765)))
}

fn start_daemon(handle: &tauri::AppHandle) -> ServiceStart {
    if daemon_is_running() {
        service::join(handle);
        return ServiceStart::PortInUse;
    }
    start_service(handle)
}

fn start_service(handle: &tauri::AppHandle) -> ServiceStart {
    let bundled = match handle.path().resource_dir() {
        Ok(folder) => folder.join("nanomuckd.exe"),
        Err(error) => return ServiceStart::Refused(error.to_string()),
    };
    #[cfg(debug_assertions)]
    let executable = if bundled.exists() {
        bundled
    } else {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(".venv")
            .join("Scripts")
            .join("nanomuckd.exe")
    };
    #[cfg(not(debug_assertions))]
    let executable = bundled;

    let log_before = launch_trust::log_stamp(&launch_trust::service_log());
    match launch_trust::start_without_token(&executable) {
        Ok(child) => {
            *DAEMON.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(child);
            ServiceStart::Started(log_before)
        }
        Err(failed) => failed,
    }
}

fn take_daemon() -> Option<Child> {
    DAEMON
        .get()?
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

/// End the process that this shell started, without asking it (service.rs asks first).
fn stop_daemon() {
    if let Some(child) = take_daemon() {
        end_daemon(child);
    }
}

fn end_daemon(mut child: Child) {
    if launch_trust::own_token().is_some() {
        launch_trust::kill_process_tree(&child); // a service must not outlive its token
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The usual start, once a question about an update is answered. On a thread of its own: a window that is
/// made inside an event of the main thread hangs on Windows.
fn open_after_the_question(handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        if let Err(error) = window::open_all(&handle, None) {
            eprintln!("The window could not be opened: {error}");
            return handle.exit(1);
        }
        launch_trust::report_start(&handle, start_daemon(&handle));
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if !instance::start() {
        return; // the open window has come to the front
    }
    // SEC-2 / SEC-4 (docs/LOCAL_TRUST.md): a per-launch access token and a check of what is on the
    // service's port, OFF unless NANOMUCK_REQUIRE_TOKEN=1. On, the window is created once the service
    // proves itself; off, at once.
    let token_mode = launch_trust::token_required_by_environment();
    let mut context = tauri::generate_context!();
    launch_trust::hold_windows_back(&mut context); // window.rs makes them, in both cases
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // In-app updates (UPD-1 to UPD-3, docs/UPDATES.md). The window has no updater permission:
        // it asks the four commands of updates.rs, which enforce the user's update setting and
        // refuse to install while the background service reports running work. A builder has one
        // invoke handler: a later command belongs in this list.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::UpdateState::default())
        .invoke_handler(tauri::generate_handler![
            updates::update_support,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            service::close_window,
            instance::project_to_open,
            outside::open_web,
            outside::page_tells_saved,
            outside::show_saved,
            outside::show_in_folder
        ])
        .setup(move |app| {
            instance::ready(app.handle());
            if token_mode {
                launch_trust::start(app);
                return Ok(());
            }
            // An update that did not finish or does not work asks first (recovery.rs, UPD-4).
            if recovery::asks(app.handle(), open_after_the_question) {
                return Ok(());
            }
            // The window opens whatever happened; a failed start is explained in a dialog.
            window::open_all(app.handle(), None)?;
            launch_trust::report_start(app.handle(), start_daemon(app.handle()));
            Ok(())
        })
        .build(context)
        .expect("error while building NanoMuck");

    app.run(|_, event| {
        // The last window is gone (`Exit` alone comes when something else ends the program).
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            window_place::save();
            service::end();
        }
    });
}
