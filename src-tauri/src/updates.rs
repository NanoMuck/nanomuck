//! The desktop side of in-app updates (checklist UPD-1 to UPD-3; docs/UPDATES.md).
//!
//! The window is granted no updater permission at all (`capabilities/default.json`). Everything
//! that reaches the update server, and everything that installs, goes through the four commands
//! below, so the page cannot skip a rule:
//!
//! * `update_support`   what this build can do: is a release signing key set, and is the background
//!                      service on the port the same release as this shell;
//! * `update_check`     ask the update server. Refused while updates are off (the user's setting,
//!                      read from the background service) or while the build holds no real
//!                      signing key or update address: such a build cannot verify an update, so it
//!                      does not look for one;
//! * `update_download`  fetch the offered update and verify its signature (and the version the
//!                      signature was made for, `requireSignedVersion`). Nothing is installed;
//! * `update_install`   ask the background service whether anything is running, refuse when it is
//!                      or when it cannot be asked, and only then start the installer. On Windows
//!                      the installer ends this process once it has started.
//!
//! Strings are the only answer type (`Answer`), so no JSON library is needed here: a command that
//! has more to say (the list of what is running) hands the background service's own JSON text to
//! the window in one string. The two small readers of the service's answers (`json_bool`,
//! `json_string`) fail closed: anything unexpected reads as "cannot tell", never as "idle".
//!
//! Signature verification, the download and the install belong to `tauri-plugin-updater` and are
//! not exercised by this repository's tests: they need a signed installer and a clean machine
//! (docs/UPDATES.md, "What is not verified here").

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::{recovery, service, window_place};

pub type Answer = BTreeMap<String, String>;

/// The background service's port: the one `daemon_is_running` in lib.rs connects to. The per-user
/// port and token of SEC-2 will replace both; `daemon_token` is the one place that needs the token.
const DAEMON_PORT: u16 = 8765;
const DAEMON_TIMEOUT: Duration = Duration::from_secs(5);
const RESPONSE_LIMIT: usize = 256 * 1024;
const NOTES_LIMIT: usize = 8000;
/// Sent to the service only when the shell was started with a token (SEC-2): the service then wants
/// it on every request except the open health answer.
const TOKEN_ENV: &str = "NANOMUCK_TOKEN";
const TOKEN_HEADER: &str = "X-NanoMuck-Token";
/// Base64 of "untrusted comment: minisign public k", how a key from `tauri signer generate` begins
/// (with or without the colon after "key"). A placeholder or a mistyped key does not.
const KEY_PREFIX: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBr";
/// The window listens to this for the download's progress: `[received bytes, total bytes or null]`.
pub const PROGRESS_EVENT: &str = "nanomuck://update-progress";

const NOT_CONFIGURED_KEY: &str =
    "This build has no update signing key yet, so it cannot verify an \
update and does not look for one. This build is updated by installing the newest build by hand.";
const NOT_CONFIGURED_ADDRESS: &str = "This build has no update server address yet, so it does not \
look for updates. This build is updated by installing the newest build by hand.";
const NO_CONFIG: &str = "This build has no updater configuration, so it does not look for updates.";

// ------------------------------------------------------------------------------------- state

#[derive(Default)]
pub struct UpdateState(Mutex<Slot>);

#[derive(Default)]
struct Slot {
    /// What the last check found (the window was shown this).
    offered: Option<Update>,
    /// The offered update's verified installer, kept until it is installed or a check finds
    /// another version. Held in memory: the updater API installs from bytes.
    downloaded: Option<(String, Vec<u8>)>,
    /// A check, a download or an install is running.
    working: bool,
}

/// Marks the slot busy and frees it again when dropped, so two steps never overlap.
struct Working<'a>(&'a Mutex<Slot>);

impl Drop for Working<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.lock() {
            slot.working = false;
        }
    }
}

fn begin(state: &UpdateState) -> Result<Working<'_>, String> {
    let mut slot = state
        .0
        .lock()
        .map_err(|_| "The update state is unavailable.".to_string())?;
    if slot.working {
        return Err("Another update step is still running. Wait for it to finish.".to_string());
    }
    slot.working = true;
    Ok(Working(&state.0))
}

fn lock(state: &UpdateState) -> Result<std::sync::MutexGuard<'_, Slot>, String> {
    state
        .0
        .lock()
        .map_err(|_| "The update state is unavailable.".to_string())
}

// ------------------------------------------------------------------------------------ helpers

fn answer(pairs: &[(&str, &str)]) -> Answer {
    pairs
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

fn failure(context: &str, error: impl std::fmt::Display) -> String {
    format!("{context} ({error})")
}

/// The first value written after `"key":` in a JSON text, whatever follows it. Only for answers the
/// background service writes itself, with the key in a known position (docs/UPDATES.md).
fn value_after_key<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\"");
    let mut from = 0;
    while let Some(found) = body[from..].find(&needle) {
        let after = from + found + needle.len();
        if let Some(rest) = body[after..].trim_start().strip_prefix(':') {
            return Some(rest.trim_start());
        }
        from = after; // the text was a value that happened to equal the key
    }
    None
}

/// `true` or `false` after the key; anything else (including a longer word) is `None`.
pub fn json_bool(body: &str, key: &str) -> Option<bool> {
    let value = value_after_key(body, key)?;
    let word: String = value
        .chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect();
    match word.as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

/// A plain string value after the key. A value with an escape in it is refused rather than guessed.
pub fn json_string(body: &str, key: &str) -> Option<String> {
    let value = value_after_key(body, key)?.strip_prefix('"')?;
    let end = value.find('"')?;
    let text = &value[..end];
    if text.contains('\\') || text.is_empty() {
        return None;
    }
    Some(text.to_string())
}

fn looks_like_public_key(pubkey: &str) -> bool {
    pubkey.starts_with(KEY_PREFIX)
        && pubkey.len() >= KEY_PREFIX.len() + 40
        && pubkey
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '='))
}

fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    authority
        .rsplit('@')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
}

/// Why this build cannot look for updates, or `None` when it is set up for it. The key and the
/// address are release-infrastructure values; the repository holds placeholders until they are set.
pub fn setup_problem(pubkey: &str, endpoints: &[String]) -> Option<String> {
    if !looks_like_public_key(pubkey) {
        return Some(NOT_CONFIGURED_KEY.to_string());
    }
    let usable = !endpoints.is_empty()
        && endpoints.iter().all(|endpoint| {
            endpoint.starts_with("https://") && !host_of(endpoint).ends_with(".invalid")
        });
    if usable {
        None
    } else {
        Some(NOT_CONFIGURED_ADDRESS.to_string())
    }
}

fn updater_config(app: &AppHandle) -> Option<(String, Vec<String>)> {
    let config = app.config().plugins.0.get("updater")?;
    let pubkey = config.get("pubkey")?.as_str()?.to_string();
    let endpoints = config
        .get("endpoints")
        .and_then(|list| list.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    Some((pubkey, endpoints))
}

fn configuration_problem(app: &AppHandle) -> Option<String> {
    match updater_config(app) {
        Some((pubkey, endpoints)) => setup_problem(&pubkey, &endpoints),
        None => Some(NO_CONFIG.to_string()),
    }
}

// ------------------------------------------------------------------------ the background service

fn daemon_token() -> Option<String> {
    std::env::var(TOKEN_ENV)
        .ok()
        .filter(|token| !token.is_empty())
}

/// The body of a successful answer. A plain HTTP/1.0 request, so the service never chunks it.
fn parse_response(raw: &[u8]) -> Result<String, String> {
    let text = String::from_utf8_lossy(raw);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "The background service sent an incomplete answer.".to_string())?;
    let status = head.lines().next().unwrap_or("");
    let code = status.split_whitespace().nth(1).unwrap_or("");
    if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        return Err("The background service sent an answer NanoMuck cannot read.".to_string());
    }
    if code != "200" {
        return Err(format!(
            "The background service answered {status:?} instead of 200."
        ));
    }
    Ok(body.to_string())
}

pub(crate) fn daemon_get(path: &str) -> Result<String, String> {
    let address = SocketAddr::from(([127, 0, 0, 1], DAEMON_PORT));
    daemon_request(address, "GET", path, None, DAEMON_TIMEOUT)
}

fn request_text(
    address: SocketAddr,
    method: &str,
    path: &str,
    body: Option<&str>,
    token: Option<&str>,
) -> String {
    let token = token.map_or(String::new(), |token| {
        format!("{TOKEN_HEADER}: {token}\r\n")
    });
    let about_body = body.map_or(String::new(), |body| {
        format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        )
    });
    format!(
        "{method} {path} HTTP/1.0\r\nHost: {address}\r\nAccept: application/json\r\n{token}{about_body}Connection: close\r\n\r\n{}",
        body.unwrap_or("")
    )
}

/// One question to the background service, with a JSON `body` or without. `limit` is for the connection
/// and then again for the whole answer.
pub(crate) fn daemon_request(
    address: SocketAddr,
    method: &str,
    path: &str,
    body: Option<&str>,
    limit: Duration,
) -> Result<String, String> {
    let mut stream = TcpStream::connect_timeout(&address, limit)
        .map_err(|error| failure("The background service did not answer", error))?;
    let _ = stream.set_write_timeout(Some(limit));
    stream
        .write_all(request_text(address, method, path, body, daemon_token().as_deref()).as_bytes())
        .map_err(|error| failure("The background service did not take the request", error))?;
    let until = Instant::now() + limit;
    let (mut raw, mut chunk) = (Vec::new(), [0u8; 8192]);
    while raw.len() < RESPONSE_LIMIT {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            return Err("The background service did not finish its answer.".to_string());
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => raw.extend_from_slice(&chunk[..count]),
            Err(error) => return Err(failure("The background service stopped answering", error)),
        }
    }
    parse_response(&raw)
}

/// What the background service says is running. Unreadable and unknown both read as "cannot tell".
pub enum Gate {
    Idle,
    Busy(String),
    Unknown(String),
}

pub fn read_activity() -> Gate {
    match daemon_get("/api/v1/activity") {
        Ok(body) => match json_bool(&body, "idle") {
            Some(true) => Gate::Idle,
            Some(false) => Gate::Busy(body),
            None => Gate::Unknown(
                "The background service sent an answer NanoMuck could not read, so it cannot \
                 tell whether anything is running."
                    .to_string(),
            ),
        },
        Err(message) => Gate::Unknown(format!(
            "{message} NanoMuck cannot tell whether anything is running, so it will not update."
        )),
    }
}

/// The user's update mode, from the background service. `Err` when it cannot be read: updates then
/// stay off, because "off" is a promise that no request is made.
fn update_mode() -> Result<String, String> {
    let body = daemon_get("/api/v1/updates/settings")
        .map_err(|message| format!("{message} The update setting could not be read, so NanoMuck does not contact the update server."))?;
    json_string(&body, "mode").ok_or_else(|| {
        "The update setting could not be read, so NanoMuck does not contact the update server."
            .to_string()
    })
}

/// Everything that must hold before this process talks to the update server or installs.
async fn permit(app: &AppHandle) -> Result<(), String> {
    if let Some(problem) = configuration_problem(app) {
        return Err(problem);
    }
    let mode = tauri::async_runtime::spawn_blocking(update_mode)
        .await
        .map_err(|error| failure("The update setting could not be read", error))??;
    if mode == "off" {
        return Err(
            "Updates are turned off in Settings, so NanoMuck does not contact the \
                    update server."
                .to_string(),
        );
    }
    Ok(())
}

// ------------------------------------------------------------------------------------ commands

#[tauri::command]
pub async fn update_support(app: AppHandle) -> Answer {
    let shell_version = app.package_info().version.to_string();
    let problem = configuration_problem(&app);
    let compare_with = shell_version.clone();
    let (pair, daemon_version) =
        tauri::async_runtime::spawn_blocking(move || match daemon_get("/api/v1/health") {
            Ok(body) => match json_string(&body, "version") {
                Some(version) if version == compare_with => ("same".to_string(), version),
                Some(version) => ("different".to_string(), version),
                None => ("unknown".to_string(), String::new()),
            },
            Err(_) => ("unreachable".to_string(), String::new()),
        })
        .await
        .unwrap_or_else(|_| ("unreachable".to_string(), String::new()));
    // The page asks this once it runs and has its service: with the same release, an update is finished.
    if pair == "same" {
        if let Some(folder) = recovery::folder(&app) {
            recovery::works(&folder, &shell_version);
        }
    }
    answer(&[
        ("shellVersion", shell_version.as_str()),
        (
            "configured",
            if problem.is_none() { "true" } else { "false" },
        ),
        ("reason", problem.as_deref().unwrap_or("")),
        ("pair", pair.as_str()),
        ("daemonVersion", daemon_version.as_str()),
    ])
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, UpdateState>) -> Result<Answer, String> {
    let _working = begin(&state)?;
    permit(&app).await?;
    let current = app.package_info().version.to_string();
    // An update that is found takes the hook along to `update_install`. The installer ends this process
    // without the end of the program that tells the service, so it is told here, before.
    let closing = app.clone();
    let found = app
        .updater_builder()
        .on_before_exit(move || {
            window_place::save();
            service::end_before_update();
            closing.cleanup_before_exit(); // what the plugin's own hook does
        })
        .build()
        .map_err(|error| failure("NanoMuck could not prepare the update check", error))?
        .check()
        .await
        .map_err(|error| failure("NanoMuck could not check for updates", error))?;
    if let Some(update) = &found {
        if recovery::folder(&app)
            .is_some_and(|folder| recovery::is_skipped(&folder, &update.version))
        {
            return Err(format!(
                "Version {} did not install or start properly on this computer, so it is not offered again. The next version will be.",
                update.version
            ));
        }
    }
    let mut slot = lock(&state)?;
    let Some(update) = found else {
        slot.offered = None;
        slot.downloaded = None;
        return Ok(answer(&[
            ("state", "up_to_date"),
            ("currentVersion", current.as_str()),
        ]));
    };
    let kept = slot
        .downloaded
        .as_ref()
        .is_some_and(|(version, _)| *version == update.version);
    if !kept {
        slot.downloaded = None;
    }
    let notes: String = update
        .body
        .clone()
        .unwrap_or_default()
        .chars()
        .take(NOTES_LIMIT)
        .collect();
    let published = update
        .raw_json
        .get("pub_date")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    let reply = answer(&[
        ("state", "available"),
        ("currentVersion", current.as_str()),
        ("version", update.version.as_str()),
        ("date", published.as_str()),
        ("notes", notes.as_str()),
        ("host", update.download_url.host_str().unwrap_or("")),
        ("downloaded", if kept { "true" } else { "false" }),
    ]);
    slot.offered = Some(update);
    Ok(reply)
}

#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    state: State<'_, UpdateState>,
    expected_version: String,
) -> Result<Answer, String> {
    let _working = begin(&state)?;
    permit(&app).await?;
    let offered = lock(&state)?.offered.clone();
    let Some(update) = offered else {
        return Ok(answer(&[
            ("state", "missing"),
            (
                "message",
                "There is no update to download. Check for updates first.",
            ),
        ]));
    };
    if update.version != expected_version {
        return Ok(answer(&[
            ("state", "changed"),
            (
                "message",
                "The update that was offered changed. Check for updates again.",
            ),
        ]));
    }
    if lock(&state)?
        .downloaded
        .as_ref()
        .is_some_and(|(version, _)| *version == expected_version)
    {
        return Ok(answer(&[
            ("state", "downloaded"),
            ("version", expected_version.as_str()),
        ]));
    }
    let announcer = app.clone();
    let mut received: u64 = 0;
    let mut announced: u64 = 0;
    let bytes = update
        .download(
            move |chunk, total| {
                received += chunk as u64;
                // About once per megabyte, so a fast download does not flood the window.
                if received - announced >= 1024 * 1024 || Some(received) == total {
                    announced = received;
                    let _ = announcer.emit(PROGRESS_EVENT, (received, total));
                }
            },
            || {},
        )
        .await
        .map_err(|error| {
            failure(
                "The update was not installed: it could not be downloaded or its signature did not verify",
                error,
            )
        })?;
    lock(&state)?.downloaded = Some((update.version.clone(), bytes));
    Ok(answer(&[
        ("state", "downloaded"),
        ("version", update.version.as_str()),
    ]))
}

#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    state: State<'_, UpdateState>,
    expected_version: String,
) -> Result<Answer, String> {
    let _working = begin(&state)?;
    permit(&app).await?;
    // 1. Ask the background service now: running work or an answer that cannot be read stops it.
    let gate = tauri::async_runtime::spawn_blocking(read_activity)
        .await
        .map_err(|error| failure("The background service could not be asked", error))?;
    match gate {
        Gate::Idle => {}
        Gate::Busy(activity) => {
            return Ok(answer(&[
                ("state", "refused"),
                ("why", "busy"),
                (
                    "message",
                    "Work is running, so the update was not installed.",
                ),
                ("activity", activity.as_str()),
            ]));
        }
        Gate::Unknown(message) => {
            return Ok(answer(&[
                ("state", "refused"),
                ("why", "unknown"),
                ("message", message.as_str()),
            ]));
        }
    }
    // 2. The verified installer of the version the window was shown (anything else is put back).
    let taken = {
        let mut slot = lock(&state)?;
        match (slot.downloaded.take(), slot.offered.clone()) {
            (Some((version, bytes)), Some(update))
                if version == expected_version && update.version == expected_version =>
            {
                Some((update, version, bytes))
            }
            (downloaded, _) => {
                slot.downloaded = downloaded;
                None
            }
        }
    };
    let Some((update, version, bytes)) = taken else {
        return Ok(answer(&[
            ("state", "missing"),
            (
                "message",
                "That update is not downloaded. Download it again.",
            ),
        ]));
    };
    // 3. The note and the copy for the way back (recovery.rs). Without them nothing is installed.
    let folder = recovery::folder(&app);
    let current = app.package_info().version.to_string();
    let prepared = match &folder {
        Some(folder) => recovery::prepare(folder, &current, &version, &bytes),
        None => Err(std::io::Error::other("no folder for the program's data")),
    };
    if let Err(error) = prepared {
        lock(&state)?.downloaded = Some((version, bytes));
        return Err(failure(
            "NanoMuck could not keep a copy of the update for the way back, so nothing was installed",
            error,
        ));
    }
    // 4. Start the installer. On Windows this ends the process and does not return; an error means
    // it did not start, and the verified installer is kept for another try.
    match update.install(&bytes) {
        Ok(()) => Ok(answer(&[
            ("state", "installing"),
            (
                "message",
                "The installer started. Restart NanoMuck if it does not restart itself.",
            ),
        ])),
        Err(error) => {
            if let Some(folder) = &folder {
                recovery::forget(folder);
            }
            if let Ok(mut slot) = lock(&state) {
                slot.downloaded = Some((version, bytes));
            }
            service::start_again(&app);
            Err(failure(
                "The installer could not be started, so nothing changed",
                error,
            ))
        }
    }
}

// -------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    // The public key of the minisign-verify test vectors (a published example, not a NanoMuck key).
    const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgRTc2MjBGMTg0MkI0RTgxRgpSV1FmNkxSQ0dBOWk1M21sWWVjTzRJelQ1MVRHUHB2V3VjTlNDaDFDQk0wUVRhTG43M1k3R0ZPMwo=";

    #[test]
    fn the_placeholder_is_not_a_key_and_a_real_key_shape_is() {
        assert!(!looks_like_public_key("REPLACE-AT-RELEASE-TIME"));
        assert!(!looks_like_public_key(""));
        assert!(!looks_like_public_key(KEY_PREFIX)); // the prefix alone is not a key
        assert!(looks_like_public_key(KEY));
        assert!(!looks_like_public_key(&format!("{KEY} \n"))); // whitespace is not base64
    }

    #[test]
    fn a_build_without_a_key_or_an_address_is_not_set_up() {
        let real = vec!["https://downloads.example.org/nanomuck/latest.json".to_string()];
        assert!(setup_problem("REPLACE", &real).is_some());
        assert!(setup_problem(KEY, &[]).is_some());
        assert!(setup_problem(
            KEY,
            &["http://downloads.example.org/latest.json".to_string()]
        )
        .is_some());
        assert!(setup_problem(
            KEY,
            &["https://updates.invalid/nanomuck/latest.json".to_string()]
        )
        .is_some());
        assert!(setup_problem(KEY, &real).is_none());
    }

    #[test]
    fn the_host_is_read_from_an_address() {
        assert_eq!(
            host_of("https://updates.invalid/nanomuck/x"),
            "updates.invalid"
        );
        assert_eq!(
            host_of("https://user@host.example:8443/a?b#c"),
            "host.example"
        );
        assert_eq!(host_of("host.example/path"), "host.example");
    }

    #[test]
    fn idle_is_true_only_when_the_service_says_so() {
        assert_eq!(
            json_bool(r#"{"idle":true,"reasons":[]}"#, "idle"),
            Some(true)
        );
        assert_eq!(
            json_bool(r#"{"idle": false, "reasons": []}"#, "idle"),
            Some(false)
        );
        assert_eq!(json_bool(r#"{"idle":"true"}"#, "idle"), None);
        assert_eq!(json_bool(r#"{"idle":truthy}"#, "idle"), None);
        assert_eq!(json_bool(r#"{"reasons":[]}"#, "idle"), None);
        assert_eq!(json_bool("", "idle"), None);
        // The first occurrence is the top-level key; later text cannot change the answer.
        let busy = r#"{"idle":false,"reasons":[{"summary":"\"idle\":true"}]}"#;
        assert_eq!(json_bool(busy, "idle"), Some(false));
    }

    #[test]
    fn a_text_that_only_equals_the_key_is_skipped() {
        let body = r#"{"note":"idle","idle":true}"#;
        assert_eq!(json_bool(body, "idle"), Some(true));
    }

    #[test]
    fn strings_are_read_plain_or_not_at_all() {
        let settings = r#"{"settings":{"mode":"off","channel":"lts"},"lastCheck":null}"#;
        assert_eq!(json_string(settings, "mode").as_deref(), Some("off"));
        assert_eq!(json_string(r#"{"mode":"a\"b"}"#, "mode"), None);
        assert_eq!(json_string(r#"{"mode":""}"#, "mode"), None);
        assert_eq!(json_string(r#"{"mode":null}"#, "mode"), None);
        let health = r#"{"status":"ok","daemon":"nanomuckd","version":"0.4.0-alpha.5","release":{"daemonVersion":"0.4.0-alpha.5"}}"#;
        assert_eq!(
            json_string(health, "version").as_deref(),
            Some("0.4.0-alpha.5")
        );
    }

    #[test]
    fn only_a_complete_200_answer_is_a_body() {
        let ok = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}";
        assert_eq!(parse_response(ok).unwrap(), "{}");
        assert!(parse_response(b"HTTP/1.1 401 Unauthorized\r\n\r\n{}").is_err());
        assert!(parse_response(b"HTTP/1.1 403 Forbidden\r\n\r\n{}").is_err());
        assert!(parse_response(b"HTTP/1.1 200 OK\r\ncontent-length: 2").is_err());
        assert!(parse_response(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n"
        )
        .is_err());
        assert!(parse_response(b"").is_err());
    }

    #[test]
    fn the_request_names_the_loopback_host_the_service_requires() {
        // trust.py refuses a request without a loopback Host header, so the request must carry it.
        let address = SocketAddr::from(([127, 0, 0, 1], DAEMON_PORT));
        assert_eq!(
            request_text(address, "GET", "/x", None, None),
            "GET /x HTTP/1.0\r\nHost: 127.0.0.1:8765\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
        );
    }

    #[test]
    fn a_question_with_a_body_says_its_length_and_carries_the_token() {
        let address = SocketAddr::from(([127, 0, 0, 1], DAEMON_PORT));
        assert_eq!(
            request_text(address, "POST", "/x", Some("{\"pid\": 5}"), Some("0f0f")),
            "POST /x HTTP/1.0\r\nHost: 127.0.0.1:8765\r\nAccept: application/json\r\n\
             X-NanoMuck-Token: 0f0f\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\
             Connection: close\r\n\r\n{\"pid\": 5}"
        );
    }

    #[test]
    fn an_answer_that_never_ends_is_not_waited_for() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n");
            while stream.write_all(b"x").is_ok() {
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        let began = Instant::now();
        assert!(daemon_request(address, "GET", "/", None, Duration::from_millis(500)).is_err());
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn the_plugin_accepts_the_shipped_configuration_and_it_fails_closed() {
        // The plugin's own deserializer reads plugins.updater of tauri.conf.json: a key it could not
        // read would stop the whole app from starting, not only the updates.
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let config: tauri_plugin_updater::Config =
            serde_json::from_value(file["plugins"]["updater"].clone())
                .expect("the updater plugin must accept plugins.updater");
        assert!(
            config.require_signed_version,
            "a signature must name its version"
        );
        assert!(!config.allow_downgrades, "never an older release");
        assert!(!config.dangerous_insecure_transport_protocol);
        assert!(
            !config.dangerous_accept_invalid_certs && !config.dangerous_accept_invalid_hostnames
        );
        assert!(!config.endpoints.is_empty());
        assert!(config.endpoints.iter().all(|url| url.scheme() == "https"));
        assert_eq!(
            config
                .windows
                .as_ref()
                .map(|windows| windows.install_mode.to_string()),
            Some("passive".to_string())
        );
        // Until the release infrastructure sets the key and the address, this build does not look for
        // updates at all; once it sets them, `setup_problem` must say the build is set up.
        let endpoints: Vec<String> = config.endpoints.iter().map(|url| url.to_string()).collect();
        let placeholder = config.pubkey.starts_with("REPLACE_AT_RELEASE_TIME");
        assert_eq!(
            setup_problem(&config.pubkey, &endpoints).is_some(),
            placeholder
        );
        assert_eq!(
            file["bundle"]["createUpdaterArtifacts"],
            serde_json::Value::Bool(true)
        );
    }
}

/// What the real plugin does with a fixture server, a published signature and a mock app. The
/// signature is the minisign tool's own for the four bytes `test`, published as a test vector of
/// the minisign-verify crate (the library the plugin verifies with); no key of ours is involved.
/// Not covered, because it needs a signed installer on a clean machine: that an update installs
/// (docs/UPDATES.md, "What is not verified here").
///
/// Run with `cargo test --features updater-fixture-tests --lib plugin_behaviour`. On Windows the test
/// executable must first get a comctl32 v6 manifest (docs/UPDATES.md, "Run the plugin fixture tests").
#[cfg(all(test, feature = "updater-fixture-tests"))]
mod plugin_behaviour {
    use super::*;
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::thread;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    /// base64 of the vector's public key file, and of a copy whose key id differs in one bit.
    const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgRTc2MjBGMTg0MkI0RTgxRgpSV1FmNkxSQ0dBOWk1M21sWWVjTzRJelQ1MVRHUHB2V3VjTlNDaDFDQk0wUVRhTG43M1k3R0ZPMwo=";
    const OTHER_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgRTc2MjBGMTg0MkI0RTgxRgpSV1FlNkxSQ0dBOWk1M21sWWVjTzRJelQ1MVRHUHB2V3VjTlNDaDFDQk0wUVRhTG43M1k3R0ZPMwo=";
    /// base64 of the signature file for the bytes `test` (trusted comment: timestamp and file only).
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIG1pbmlzaWduIHNlY3JldCBrZXkKUldRZjZMUkNHQTlpNTlTTE9GeHo2Tnh2QVNYREplUnR1Wnlrd1FlcGJERUd0ODdpZzFCTnBXYVZXdU5ybTczWWlJaUpicTcxV2krZFA5ZUtMOE9DMzUxdndJYXNTU2JYeHdBPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNTU1Nzc5OTY2CWZpbGU6dGVzdApRdEtNWFd5WWN3ZHBaQWxQRjd0RTJFTkprUmQxdWp2S2psajFtOVJ0SFRCblpQYTVXS1U1dVdSczVHb1A1TS9WcUU4MVFGdU1LSTVrL1NmTlFVYU9BQT09Cg==";

    /// The key the plugin looks up on this machine (`windows-x86_64`, `linux-x86_64`, ...).
    fn platform() -> String {
        tauri_plugin_updater::target().expect("a platform the updater supports")
    }

    /// A loopback server that answers `/latest.json` with a manifest and `/installer.exe` with bytes.
    fn serve(platform: &str, version: &str, signature: &str, installer: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a free loopback port");
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let manifest = Arc::new(format!(
            r#"{{"version":"{version}","notes":"fixture","pub_date":"2026-11-24T10:00:00Z","platforms":{{"{platform}":{{"url":"{base}/installer.exe","signature":"{signature}"}}}}}}"#
        ));
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let path = request.split_whitespace().nth(1).unwrap_or("/");
                let (status, kind, body): (&str, &str, Vec<u8>) =
                    if path.starts_with("/latest.json") {
                        ("200 OK", "application/json", manifest.as_bytes().to_vec())
                    } else if path.starts_with("/installer.exe") {
                        ("200 OK", "application/octet-stream", installer.to_vec())
                    } else {
                        ("404 Not Found", "text/plain", b"not found".to_vec())
                    };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        base
    }

    /// A mock app whose updater is configured like the shipped one (tauri.conf.json), except for the
    /// key, the address (the fixture, plain http on loopback) and, where a test says so, the rule that
    /// a signature must name its version.
    fn app(
        public_key: &str,
        base: &str,
        require_signed_version: Option<bool>,
    ) -> tauri::App<MockRuntime> {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut updater = file["plugins"]["updater"].clone();
        updater["pubkey"] = public_key.into();
        updater["endpoints"] = serde_json::json!([format!("{base}/latest.json")]);
        updater["dangerousInsecureTransportProtocol"] = true.into();
        if let Some(required) = require_signed_version {
            updater["requireSignedVersion"] = required.into();
        }
        let mut context = mock_context(noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".to_string(), updater);
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .expect("a mock app with the updater plugin")
    }

    /// The mock app reports version 0.1.0; every manifest below is judged against that.
    fn check(app: &tauri::App<MockRuntime>) -> Result<Option<Update>, String> {
        let updater = app.handle().updater().map_err(|error| error.to_string())?;
        tauri::async_runtime::block_on(updater.check()).map_err(|error| error.to_string())
    }

    fn download(update: &Update) -> Result<Vec<u8>, String> {
        tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
            .map_err(|error| error.to_string())
    }

    #[test]
    fn a_valid_signature_for_the_exact_bytes_downloads_when_the_version_is_not_required() {
        let base = serve(&platform(), "9.9.9", SIGNATURE, b"test".to_vec());
        let app = app(KEY, &base, Some(false));
        let update = check(&app)
            .expect("a check")
            .expect("a newer version is offered");
        assert_eq!(update.version, "9.9.9");
        assert_eq!(update.body.as_deref(), Some("fixture"));
        assert_eq!(download(&update).expect("verified bytes"), b"test");
    }

    #[test]
    fn the_shipped_rule_refuses_a_signature_that_does_not_name_its_version() {
        // The signature itself is valid for these bytes; the shipped configuration still refuses it,
        // because a signature that does not say which release it is for could be an older one.
        let base = serve(&platform(), "9.9.9", SIGNATURE, b"test".to_vec());
        let app = app(KEY, &base, None);
        let update = check(&app).unwrap().expect("offered");
        let error = download(&update).expect_err("must be refused");
        assert!(error.contains("requireSignedVersion"), "{error}");
    }

    #[test]
    fn a_changed_installer_is_refused_even_with_a_signature_that_is_valid_for_the_original() {
        let base = serve(&platform(), "9.9.9", SIGNATURE, b"Test".to_vec());
        let app = app(KEY, &base, Some(false));
        let update = check(&app).unwrap().expect("offered");
        let error = download(&update).expect_err("the changed bytes must be refused");
        eprintln!("changed installer: {error}");
        assert!(error.to_lowercase().contains("signature"), "{error}");
    }

    #[test]
    fn a_signature_checked_against_another_key_is_refused() {
        let base = serve(&platform(), "9.9.9", SIGNATURE, b"test".to_vec());
        let app = app(OTHER_KEY, &base, Some(false));
        let update = check(&app).unwrap().expect("offered");
        let error = download(&update).expect_err("another key must be refused");
        eprintln!("another key: {error}");
        assert!(error.to_lowercase().contains("signature"), "{error}");
    }

    #[test]
    fn a_release_that_is_not_newer_is_never_offered() {
        for version in ["0.1.0", "0.0.9", "0.1.0-alpha.1"] {
            let base = serve(&platform(), version, SIGNATURE, b"test".to_vec());
            let app = app(KEY, &base, None);
            assert!(
                check(&app).unwrap().is_none(),
                "{version} must not be offered"
            );
        }
    }

    /// A signature made by the real `tauri signer sign --app-version X` with a throwaway key that is made
    /// OUTSIDE the repository for the run (docs/UPDATES.md, "Run the plugin fixture tests"): the files are
    /// named by environment variables, so no key and no signature of ours is ever stored here. This is the
    /// check that the shipped rule (`requireSignedVersion`) accepts what the Tauri CLI writes and refuses
    /// the same signature under any other announced version (the replay that rule exists to stop).
    #[test]
    #[ignore = "needs SB_FIXTURE_PUBKEY_FILE, SB_FIXTURE_PAYLOAD, SB_FIXTURE_SIGNATURE_FILE and SB_FIXTURE_VERSION"]
    fn a_signature_made_by_the_tauri_cli_verifies_only_for_the_version_it_was_made_for() {
        let read = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
        let key = std::fs::read_to_string(read("SB_FIXTURE_PUBKEY_FILE")).unwrap();
        let signature = std::fs::read_to_string(read("SB_FIXTURE_SIGNATURE_FILE")).unwrap();
        let payload = std::fs::read(read("SB_FIXTURE_PAYLOAD")).unwrap();
        let signed_for = read("SB_FIXTURE_VERSION");
        let (key, signature) = (key.trim(), signature.trim());
        assert!(
            looks_like_public_key(key),
            "the Tauri CLI's public key has the shape this build checks"
        );
        // 1. Announced as the version it was signed for: verified, byte for byte.
        let base = serve(&platform(), &signed_for, signature, payload.clone());
        let honest = app(key, &base, None); // the shipped rule: requireSignedVersion is true
        let update = check(&honest).unwrap().expect("offered");
        assert_eq!(download(&update).expect("verified"), payload);
        // 2. The same signature announced as another version, higher or lower: refused.
        for announced in ["10.0.0", "9.9.8"] {
            let base = serve(&platform(), announced, signature, payload.clone());
            let replayed = app(key, &base, None);
            let update = check(&replayed).unwrap().expect("offered");
            let error = download(&update).expect_err("a signature bound to another version");
            eprintln!("announced {announced}, signed for {signed_for}: {error}");
            assert!(error.to_lowercase().contains("version"), "{error}");
        }
    }

    #[test]
    fn a_manifest_without_this_platform_is_an_error_and_never_an_update() {
        let base = serve("solaris-sparc", "9.9.9", SIGNATURE, b"test".to_vec());
        let app = app(KEY, &base, None);
        assert!(check(&app).is_err());
    }
}
