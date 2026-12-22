//! The one place that makes the window, with the access token (`launch_trust::launch`) and without it
//! (`run` in lib.rs). What the window hears from the page and from Windows is hung on here.

use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

use crate::{outside, window_place};

/// Make the windows of tauri.conf.json. `script` runs in each before any script of its page.
pub fn open_all(handle: &AppHandle, script: Option<&str>) -> tauri::Result<()> {
    let windows = handle.config().app.windows.clone();
    for config in &windows {
        open(handle, config, script)?;
    }
    Ok(())
}

/// In front of everything, also when it was minimised: Windows brings a hidden or minimised window
/// nowhere.
pub fn bring_to_front(handle: &AppHandle) {
    for window in handle.webview_windows().values() {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open(
    handle: &AppHandle,
    config: &WindowConfig,
    script: Option<&str>,
) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::from_config(handle, config)?
        .on_new_window(|url, _| outside::new_window(&url))
        .on_download(outside::download)
        // "Counter Lab - NanoMuck": the page has this title, but Windows shows it only when it is told.
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });
    if let Some(script) = script {
        builder = builder.initialization_script(script);
    }
    let place = window_place::remembered(handle, config);
    if place.is_some() {
        builder = builder.visible(false); // it does not jump: shown below, where it was
    }
    let window = builder.build()?;
    if let Some(place) = place {
        window_place::restore(&window, &place);
        let _ = window.show();
    }
    window_place::watch(&window);
    Ok(window)
}
