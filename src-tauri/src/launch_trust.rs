//! SEC-2 and SEC-4 of docs/LTS_RELEASE_CHECKLIST.md: a per-launch access token for the local service, and
//! the check made before the shell uses a service that is already listening on the service's port.
//! The design, what is proven and what is not: docs/LOCAL_TRUST.md.
//!
//! **OFF unless the shell was started with `NANOMUCK_REQUIRE_TOKEN=1`.** Without it `lib.rs` keeps
//! its old path (a TCP connect to 127.0.0.1:8765 decides whether to start the service, and the window is
//! created from the configuration as before), and the only thing that runs here is the start report at
//! the end of the file: it explains a failed start in a dialog and decides nothing.
//!
//! With the flag on:
//!
//! * the shell makes 32 random bytes from the operating system (`getrandom`, already in the
//!   dependency tree through tauri) and writes them as 64 hex digits; the token lives in memory only;
//! * it looks at the port first. A listener that is not ours is never attached to (the shell cannot know
//!   its token) and never stopped: the shell says plainly, in a dialog, that the port is in use, and exits;
//! * otherwise it starts its own service with the token in the child's environment (`NANOMUCK_TOKEN`)
//!   and asks `GET /api/v1/health?nonce=...` (no token is ever sent to a listener that has not proved
//!   itself). The service answers with a keyed proof (HMAC-SHA256 of the nonce under the token): only a
//!   process that holds the token can give it, so a squatter, or a service left over from an earlier
//!   window, cannot pass for the child;
//! * only then is the window created, with an initialization script that defines `window.__SB_TOKEN__` in
//!   the top frame of the IDE's own origins (WebView2 would otherwise run it in every frame, including the
//!   frames that show project output);
//! * when the shell quits it stops the service's whole process tree, so a service never outlives its
//!   token.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// The environment variable that turns this on, for the shell.
pub const REQUIRE_TOKEN_ENV: &str = "NANOMUCK_REQUIRE_TOKEN";
/// The environment variable the service reads its token from (nanomuckd/trust.py).
pub const TOKEN_ENV: &str = "NANOMUCK_TOKEN";
/// Set to 1 for the service the shell starts: write the log file (nanomuckd/__main__.py).
pub const SERVICE_LOG_ENV: &str = "NANOMUCK_SERVICE_LOG";
/// The number of this process, for the service the shell starts: it ends itself when this process is gone
/// and nothing runs (nanomuckd/service_life.py).
pub const SHELL_PID_ENV: &str = "NANOMUCK_SHELL_PID";
/// The property the initialization script defines on the window (app/src/api/token.ts).
pub const WINDOW_GLOBAL: &str = "__SB_TOKEN__";
/// The service's port: the IDE's content security policy and its client allow no other.
pub const SERVICE_PORT: u16 = 8765;
/// Random bytes in a token; the token is their lower-case hex, twice as long.
pub const TOKEN_BYTES: usize = 32;
/// The open health route and the keyed proof it gives to a caller that sends a nonce.
const HEALTH_PATH: &str = "/api/v1/health";
const PROOF_PREFIX: &str = "nanomuck-health-v1:";
/// The origins of the IDE's own pages: nanomuckd's `IDE_ORIGINS` (a test keeps the two equal).
const WEBVIEW_ORIGINS: [&str; 5] = [
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const MAX_RESPONSE: usize = 64 * 1024;
const START_DEADLINE: Duration = Duration::from_secs(60);
const START_PAUSE: Duration = Duration::from_millis(250);
const WINDOWS_NO_WINDOW: u32 = 0x0800_0000;

static ACTIVE: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------------------------

/// Only the value `1` turns it on: anything else (unset, empty, `0`, `true`) leaves it off.
pub fn token_required(value: Option<&str>) -> bool {
    value == Some("1")
}

pub fn token_required_by_environment() -> bool {
    token_required(std::env::var(REQUIRE_TOKEN_ENV).ok().as_deref())
}

/// The token of this launch; `None` while the token mode is off. Empty until there is one.
pub fn own_token() -> Option<String> {
    ACTIVE
        .load(Ordering::SeqCst)
        .then(|| std::env::var(TOKEN_ENV).unwrap_or_default())
}

/// Keep the configured windows from being created at start-up: window.rs makes them, with the token on
/// only once the service has proved itself and with the token already in place.
pub fn hold_windows_back<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    for window in context.config_mut().app.windows.iter_mut() {
        window.create = false;
    }
}

// ---------------------------------------------------------------------------------------------
// The token
// ---------------------------------------------------------------------------------------------

pub fn hex_encode(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(DIGITS[(byte >> 4) as usize] as char);
        text.push(DIGITS[(byte & 15) as usize] as char);
    }
    text
}

/// A token as the shell makes it: exactly 64 lower-case hexadecimal digits.
pub fn is_token(text: &str) -> bool {
    text.len() == TOKEN_BYTES * 2
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer)
        .map_err(|error| format!("The operating system could not provide random bytes: {error}"))?;
    Ok(hex_encode(&buffer))
}

pub fn generate_token() -> Result<String, String> {
    random_hex(TOKEN_BYTES)
}

const INIT_TEMPLATE: &str = r#"(function () {
  try {
    var allowed = __ORIGINS__;
    if (window.top !== window || allowed.indexOf(window.location.origin) === -1) { return; }
    Object.defineProperty(window, "__GLOBAL__", { value: "__TOKEN__", writable: false, configurable: false, enumerable: false });
  } catch (error) { /* a page that cannot take the property simply has no token */ }
})();"#;

/// The script the webview runs before any page script. It defines the token only in the top frame of the
/// IDE's own origins; the token must be a token as `generate_token` makes it, so it cannot carry script.
pub fn init_script(token: &str) -> Result<String, String> {
    if !is_token(token) {
        return Err("The access token is not 64 lower-case hexadecimal digits.".to_string());
    }
    let origins = WEBVIEW_ORIGINS
        .iter()
        .map(|origin| format!("\"{origin}\""))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(INIT_TEMPLATE
        .replace("__ORIGINS__", &format!("[{origins}]"))
        .replace("__GLOBAL__", WINDOW_GLOBAL)
        .replace("__TOKEN__", token))
}

// ---------------------------------------------------------------------------------------------
// The keyed proof
// ---------------------------------------------------------------------------------------------

/// HMAC-SHA256 (RFC 2104). Pinned by the RFC 4231 vectors in the tests below.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut block = [0u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner_pad = [0x36u8; BLOCK];
    let mut outer_pad = [0x5cu8; BLOCK];
    for index in 0..BLOCK {
        inner_pad[index] ^= block[index];
        outer_pad[index] ^= block[index];
    }
    let mut inner = Sha256::new();
    inner.update(inner_pad);
    inner.update(message);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(outer_pad);
    outer.update(inner);
    let mut mac = [0u8; 32];
    mac.copy_from_slice(&outer.finalize());
    mac
}

/// What a service that holds `token` answers to `nonce` (nanomuckd/trust.py `health_proof`).
pub fn expected_proof(token: &str, nonce: &str) -> String {
    hex_encode(&hmac_sha256(
        token.as_bytes(),
        format!("{PROOF_PREFIX}{nonce}").as_bytes(),
    ))
}

pub fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |all, (a, b)| all | (a ^ b))
            == 0
}

pub fn proof_matches(token: &str, nonce: &str, proof: &str) -> bool {
    constant_time_equal(expected_proof(token, nonce).as_bytes(), proof.as_bytes())
}

// ---------------------------------------------------------------------------------------------
// What the service says about itself
// ---------------------------------------------------------------------------------------------

/// The fields of a health answer that matter here. The open answer of a service that wants a token has
/// `service`, `version`, `revision`, `tokenRequired` (and `proof` when a nonce was sent); the full answer
/// of a service without a token has `daemon`, `version`, `revision`, `runtime` and more.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HealthAnswer {
    pub service: Option<String>,
    pub version: Option<String>,
    pub revision: Option<String>,
    pub token_required: bool,
    pub proof: Option<String>,
    pub reports_runtime: bool,
}

impl HealthAnswer {
    /// Names itself nanomuckd and gives a version. Anything can say that: it is not proof of anything
    /// (the proof of the token is).
    pub fn names_nanomuckd(&self) -> bool {
        self.service.as_deref() == Some("nanomuckd") && self.version.is_some()
    }

    /// The service of this program from before it was renamed (0.5.0-rc.3 and earlier). Only used for
    /// the words of a message.
    fn earlier_name(&self) -> Option<&'static str> {
        match self.service.as_deref() {
            Some("wafersmithd") => Some("Wafersmith"),
            Some("siliconbenchd") => Some("SiliconBench"),
            _ => None,
        }
    }
}

/// Read a health answer. `None` for anything that is not a JSON object (or is too deeply nested).
pub fn parse_health(body: &str) -> Option<HealthAnswer> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let object = value.as_object()?;
    let text = |key: &str| {
        object
            .get(key)
            .and_then(|item| item.as_str())
            .map(str::to_owned)
    };
    Some(HealthAnswer {
        service: text("service").or_else(|| text("daemon")),
        version: text("version"),
        revision: text("revision"),
        token_required: object
            .get("tokenRequired")
            .and_then(|item| item.as_bool())
            .unwrap_or(false),
        proof: text("proof"),
        reports_runtime: object.get("runtime").is_some_and(|item| item.is_object()),
    })
}

// ---------------------------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------------------------

/// A version as NanoMuck spells it (`0.4.0-alpha.5`) or as Python does (`0.4.0a5`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    /// Pre-release label (`alpha`, `beta`, `rc`) and number.
    pub pre: Option<(String, u64)>,
}

pub fn parse_version(text: &str) -> Option<Version> {
    let text = text.trim().split('+').next()?;
    let end = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (numbers, suffix) = text.split_at(end);
    // A dot that only separates the numbers from a label (`0.4.0.alpha.5`) is not a fourth number; a
    // dot at the very end (`1.2.3.`) is a mistake.
    let numbers = if suffix.is_empty() {
        numbers
    } else {
        numbers.strip_suffix('.').unwrap_or(numbers)
    };
    let numbers = numbers
        .split('.')
        .map(|part| part.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    let [major, minor, patch] = numbers[..] else {
        return None;
    };
    if suffix.is_empty() {
        return Some(Version {
            major,
            minor,
            patch,
            pre: None,
        });
    }
    let rest = suffix.trim_start_matches(['-', '.', '_']);
    if rest.is_empty() {
        return None; // a separator with nothing after it (`1.2.3-`)
    }
    let label_end = rest
        .find(|c: char| !c.is_ascii_alphabetic())
        .unwrap_or(rest.len());
    let label = match rest[..label_end].to_ascii_lowercase().as_str() {
        "a" | "alpha" => "alpha".to_string(),
        "b" | "beta" => "beta".to_string(),
        "c" | "rc" => "rc".to_string(),
        "" => return None,
        other => other.to_string(),
    };
    let digits = rest[label_end..].trim_start_matches(['-', '.', '_']);
    let number = if digits.is_empty() {
        0
    } else {
        digits.parse::<u64>().ok()?
    };
    Some(Version {
        major,
        minor,
        patch,
        pre: Some((label, number)),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Compatibility {
    /// The same release.
    Same,
    /// The same major and minor release, not the same build.
    SameLine,
    Different,
    /// One of the two versions could not be read.
    Unknown,
}

pub fn compare_versions(app: &str, service: Option<&str>) -> Compatibility {
    match (parse_version(app), service.and_then(parse_version)) {
        (Some(app), Some(service)) if app == service => Compatibility::Same,
        (Some(app), Some(service)) if (app.major, app.minor) == (service.major, service.minor) => {
            Compatibility::SameLine
        }
        (Some(_), Some(_)) => Compatibility::Different,
        _ => Compatibility::Unknown,
    }
}

impl Compatibility {
    /// The policy of nanomuckd/updates/compat.py: until 1.0, and for every pre-release, a window works
    /// only with the service of exactly its own release. From 1.0 on the same major and minor release is
    /// enough, which `SameLine` already says; the shell's own version is what decides which applies.
    pub fn works_with(self, app: &str) -> bool {
        match self {
            Compatibility::Same => true,
            Compatibility::SameLine => {
                parse_version(app).is_some_and(|v| v.major >= 1 && v.pre.is_none())
            }
            Compatibility::Different | Compatibility::Unknown => false,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Looking at the port
// ---------------------------------------------------------------------------------------------

/// What answers on the port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Listener {
    /// Nothing accepted the connection.
    Free,
    /// Something accepted it but did not answer as an HTTP server (or answered too slowly, or too much).
    NotHttp,
    /// An HTTP server that is not a NanoMuck service.
    OtherService { status: u16 },
    /// The service of this program under an earlier name: Wafersmith or SiliconBench.
    EarlierName(&'static str),
    /// Names itself a NanoMuck service. Whether it is *ours* is a question for the proof.
    NanoMuck(HealthAnswer),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawResponse {
    pub status: u16,
    pub body: String,
}

fn decode_chunked(raw: &[u8]) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    let mut at = 0;
    loop {
        let line_end = at + raw.get(at..)?.windows(2).position(|pair| pair == b"\r\n")?;
        let size_text = std::str::from_utf8(&raw[at..line_end]).ok()?;
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        at = line_end + 2;
        if size == 0 {
            return Some(body);
        }
        let end = at.checked_add(size)?;
        body.extend_from_slice(raw.get(at..end)?);
        if raw.get(end..end + 2)? != b"\r\n" {
            return None;
        }
        at = end + 2;
    }
}

/// Read an HTTP/1.x response: the status and the body (chunked or not). `None` when it is not one.
pub fn parse_http_response(bytes: &[u8]) -> Option<RawResponse> {
    let split = bytes.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&bytes[..split]).ok()?;
    let raw_body = &bytes[split + 4..];
    let mut lines = head.split("\r\n");
    let mut status_line = lines.next()?.splitn(3, ' ');
    if !status_line.next()?.starts_with("HTTP/1.") {
        return None;
    }
    let status: u16 = status_line.next()?.parse().ok()?;
    if !(100..=599).contains(&status) {
        return None;
    }
    let (mut chunked, mut length) = (false, None);
    for line in lines {
        let (name, value) = line.split_once(':')?;
        match name.trim().to_ascii_lowercase().as_str() {
            "transfer-encoding" => chunked = value.to_ascii_lowercase().contains("chunked"),
            "content-length" => length = value.trim().parse::<usize>().ok(),
            _ => {}
        }
    }
    let body = if chunked {
        decode_chunked(raw_body)?
    } else if let Some(length) = length {
        raw_body[..length.min(raw_body.len())].to_vec()
    } else {
        raw_body.to_vec()
    };
    Some(RawResponse {
        status,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

/// What a received answer says the listener is.
pub fn classify(received: &[u8]) -> Listener {
    let Some(response) = parse_http_response(received) else {
        return Listener::NotHttp;
    };
    match parse_health(&response.body) {
        Some(answer) if response.status == 200 && answer.names_nanomuckd() => {
            Listener::NanoMuck(answer)
        }
        answer => match answer.and_then(|answer| answer.earlier_name()) {
            Some(name) => Listener::EarlierName(name),
            None => Listener::OtherService {
                status: response.status,
            },
        },
    }
}

/// The request the shell sends to an unverified listener. It carries no token, no Origin and nothing
/// private: a nonce, so that a service that holds the token can prove it.
pub fn health_request(address: SocketAddr, nonce: &str) -> String {
    format!(
        "GET {HEALTH_PATH}?nonce={nonce} HTTP/1.1\r\nHost: {address}\r\nAccept: application/json\r\n\
         User-Agent: NanoMuck-shell\r\nConnection: close\r\n\r\n"
    )
}

/// Ask the listener on `address` what it is. Never sends the token. Bounded in time and in size, so a
/// listener that is silent, slow or endless cannot hold the shell up.
pub fn probe_health(address: SocketAddr, nonce: &str, timeout: Duration) -> Listener {
    let Ok(mut stream) = TcpStream::connect_timeout(&address, timeout) else {
        return Listener::Free;
    };
    let _ = stream.set_write_timeout(Some(timeout));
    if stream
        .write_all(health_request(address, nonce).as_bytes())
        .is_err()
    {
        return Listener::NotHttp;
    }
    let deadline = Instant::now() + timeout;
    let (mut received, mut chunk) = (Vec::new(), [0u8; 4096]);
    while received.len() < MAX_RESPONSE {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(count) => received.extend_from_slice(&chunk[..count]),
        }
    }
    classify(&received)
}

/// The listener answered with the proof only the holder of `token` can give for this `nonce`.
pub fn is_ours(listener: &Listener, token: &str, nonce: &str) -> bool {
    match listener {
        Listener::NanoMuck(answer) => {
            answer.token_required
                && answer
                    .proof
                    .as_deref()
                    .is_some_and(|proof| proof_matches(token, nonce, proof))
        }
        _ => false,
    }
}

/// The listener on `address` holds `token` now: only then may anything be sent that carries it.
pub fn proves_itself(address: SocketAddr, token: &str) -> bool {
    random_hex(16).is_ok_and(|nonce| {
        is_token(token) && is_ours(&probe_health(address, &nonce, PROBE_TIMEOUT), token, &nonce)
    })
}

// ---------------------------------------------------------------------------------------------
// What to do about it, and what to tell the person
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// The port is free: start our own service.
    StartOwn,
    /// Something is on the port: do not use it, do not stop it, say so.
    Refuse(String),
}

/// With the token on the shell never attaches to a service it did not start (it cannot know that
/// service's token) and never stops one it did not start. So there is no "attach" answer.
pub fn decide(listener: &Listener, app_version: &str) -> Verdict {
    match port_in_use_message(listener, app_version) {
        Some(message) => Verdict::Refuse(message),
        None => Verdict::StartOwn,
    }
}

/// Plain words for a port that is not free; `None` when it is free.
pub fn port_in_use_message(listener: &Listener, app_version: &str) -> Option<String> {
    let ending =
        "NanoMuck has not touched it. Close the program that uses the port, then start \
                  NanoMuck again.";
    match listener {
        Listener::Free => None,
        Listener::EarlierName(name) => Some(format!(
            "{name} is still open. That is this program under its earlier name, and only one of the \
             two can run at a time. Close {name}, then start NanoMuck again. If this message comes \
             back, restart the computer: the background service of {name} can keep running after its \
             window is closed."
        )),
        Listener::NotHttp | Listener::OtherService { .. } => Some(format!(
            "Port {SERVICE_PORT} is in use by a program that is not the NanoMuck service, so NanoMuck \
             cannot start its own service. {ending}"
        )),
        Listener::NanoMuck(answer) => {
            let which = match (answer.version.as_deref(), compare_versions(app_version, answer.version.as_deref())) {
                (Some(version), Compatibility::Same) => format!("version {version}, the same as this app"),
                (Some(version), _) => format!("version {version}; this app is {app_version}"),
                (None, _) => "of a version that could not be read".to_string(),
            };
            let token = if answer.token_required {
                "It wants an access token, and only the window that started it has that token."
            } else {
                "It does not use the access token this window requires."
            };
            Some(format!(
                "Port {SERVICE_PORT} is already used by a NanoMuck service ({which}) that this window did not \
                 start, so this window cannot use it. {token} It is probably left over from an earlier NanoMuck \
                 window, or was started from a terminal. NanoMuck has not stopped it. End the process \
                 nanomuckd.exe in Task Manager (or close the program that started it), then start NanoMuck \
                 again."
            ))
        }
    }
}

fn stopped_message(code: Option<i32>) -> String {
    let code = code.map_or("no exit code".to_string(), |code| {
        format!("exit code {code}")
    });
    format!(
        "The NanoMuck service stopped while it was starting ({code}). Its files may be damaged: reinstall \
         NanoMuck, or start the service from a terminal to see what it says."
    )
}

/// Our own service, started from this install, is not the release of the app that started it.
pub fn mismatch_message(app_version: &str, service_version: Option<&str>) -> String {
    let service = service_version.map_or(
        "of a version that could not be read".to_string(),
        |version| format!("version {version}"),
    );
    format!(
        "The NanoMuck service that started is {service}, but this app is version {app_version}. The app and the \
         service must be the same release, so NanoMuck did not use it. Reinstall NanoMuck so that both come \
         from the same installer."
    )
}

fn silent_message(seconds: u64) -> String {
    format!(
        "The NanoMuck service did not answer on port {SERVICE_PORT} within {seconds} seconds. Close \
         NanoMuck and start it again; if it keeps happening, restart the PC."
    )
}

// ---------------------------------------------------------------------------------------------
// Starting our own service and waiting until it proves it is ours
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartOutcome {
    /// The listener holds our token; this is what it said about itself.
    Ours(HealthAnswer),
    /// Our child ended (with this exit code, if it had one) before it proved itself.
    ChildExited(Option<i32>),
    /// The deadline passed with something else, or nothing, answering.
    NotOurs(Listener),
}

/// Probe until the listener proves it holds `token`, our child ends, or `deadline` passes. `exited`
/// says whether the child has ended: `Some(code)` when it has.
pub fn wait_until_ours(
    address: SocketAddr,
    token: &str,
    deadline: Duration,
    pause: Duration,
    mut exited: impl FnMut() -> Option<Option<i32>>,
) -> Result<StartOutcome, String> {
    let started = Instant::now();
    loop {
        if let Some(code) = exited() {
            return Ok(StartOutcome::ChildExited(code));
        }
        let nonce = random_hex(16)?;
        let listener = probe_health(address, &nonce, PROBE_TIMEOUT);
        if let Listener::NanoMuck(answer) = &listener {
            if is_ours(&listener, token, &nonce) {
                return Ok(StartOutcome::Ours(answer.clone()));
            }
        }
        if started.elapsed() >= deadline {
            return Ok(StartOutcome::NotOurs(listener));
        }
        std::thread::sleep(pause);
    }
}

/// Start the service with the token in its environment (and nowhere else: not on its command line,
/// not on disk). `extra_arguments` is for tests, which give the service a port of its own.
pub fn spawn_service(
    executable: &std::path::Path,
    token: &str,
    extra_arguments: &[String],
) -> std::io::Result<Child> {
    let mut command = service_command(executable);
    command.args(extra_arguments).env(TOKEN_ENV, token);
    command.spawn()
}

/// How the shell starts the service: without a console, its output discarded, told to write its log file
/// instead (nanomuckd/__main__.py), and told whose service it is.
pub fn service_command(executable: &std::path::Path) -> Command {
    let mut command = Command::new(executable);
    command
        .env(SERVICE_LOG_ENV, "1")
        .env(SHELL_PID_ENV, std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(WINDOWS_NO_WINDOW);
    }
    command
}

/// Stop `child` and everything it started. The packaged service is two processes (a launcher and the
/// service itself), so ending only the launcher would leave the service behind. It may hold a build: the
/// caller must know that nothing runs, or that the token is on and nobody can use the service again.
pub fn kill_process_tree(child: &Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(WINDOWS_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = child;
    }
}

fn service_executable(handle: &AppHandle) -> Result<PathBuf, String> {
    let bundled = handle
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("nanomuckd.exe");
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
    if executable.exists() {
        Ok(executable)
    } else {
        Err(format!(
            "Bundled service is missing: {}",
            executable.display()
        ))
    }
}

/// The token mode's version of start-up (`lib.rs` calls it instead of `start_daemon`). Returns at once;
/// the work happens on a thread, and a failure ends in a dialog and the end of the program.
pub fn start(app: &tauri::App) {
    ACTIVE.store(true, Ordering::SeqCst);
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        if let Err(message) = launch(&handle) {
            fail(&handle, &message);
        }
    });
}

pub fn address() -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], SERVICE_PORT))
}

fn launch(handle: &AppHandle) -> Result<(), String> {
    let token = generate_token()?;
    // The shell's own requests to the service (updates.rs `daemon_token`) read the token from this
    // process's environment; nothing else is told, and nothing is written to disk.
    std::env::set_var(TOKEN_ENV, &token);
    bring_up(handle, &token)?;

    // Only now create the window(s), with the token already defined in them. This is the thread `start`
    // made, not the main thread and not a closure run on it: Tauri 2.11 documents that on Windows
    // `WebviewWindowBuilder::from_config` deadlocks inside an event handler or a synchronous command and
    // says to create windows from separate threads or async commands.
    let script = init_script(&token)?;
    crate::window::open_all(handle, Some(&script))
        .map_err(|error| format!("NanoMuck could not open its window: {error}"))
}

/// The window is open and its service has ended: a new one, with the same token, which the page holds.
pub fn start_again(handle: &AppHandle, token: String) {
    let handle = handle.clone();
    std::thread::spawn(move || {
        if let Err(message) = bring_up(&handle, &token) {
            eprintln!("NanoMuck: {message}");
            super::stop_daemon();
            handle
                .dialog()
                .message(message)
                .title("NanoMuck cannot reach its background service")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::Ok)
                .show(|_| {});
        }
    });
}

/// Start the service with the token and wait until what answers has proved that it holds it.
fn bring_up(handle: &AppHandle, token: &str) -> Result<(), String> {
    let app_version = env!("CARGO_PKG_VERSION");
    // 1. Is the port ours to use?
    if let Verdict::Refuse(message) = decide(
        &probe_health(address(), &random_hex(16)?, PROBE_TIMEOUT),
        app_version,
    ) {
        return Err(message);
    }

    // 2. Start our own service with the token, and keep it where quitting finds it.
    let executable = service_executable(handle)?;
    let child = spawn_service(&executable, token, &[])
        .map_err(|error| format!("The NanoMuck service could not be started: {error}"))?;
    *super::DAEMON
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "internal error".to_string())? = Some(child);

    // 3. Wait until what answers on the port proves it holds the token.
    let exited = || -> Option<Option<i32>> {
        let mut guard = super::DAEMON.get()?.lock().ok()?;
        match guard.as_mut() {
            Some(child) => child.try_wait().ok().flatten().map(|status| status.code()),
            None => Some(None), // quitting: stop_daemon already took the child
        }
    };
    match wait_until_ours(address(), token, START_DEADLINE, START_PAUSE, exited)? {
        StartOutcome::Ours(answer) => {
            // It is our child. The window still works only with the service of its own release
            // (nanomuckd/updates/compat.py): a service from another build is not used.
            if !compare_versions(app_version, answer.version.as_deref()).works_with(app_version) {
                return Err(mismatch_message(app_version, answer.version.as_deref()));
            }
            Ok(())
        }
        StartOutcome::ChildExited(code) => {
            let now = probe_health(address(), &random_hex(16)?, PROBE_TIMEOUT);
            Err(port_in_use_message(&now, app_version).unwrap_or_else(|| stopped_message(code)))
        }
        StartOutcome::NotOurs(now) => Err(port_in_use_message(&now, app_version)
            .unwrap_or_else(|| silent_message(START_DEADLINE.as_secs()))),
    }
}

/// Say what went wrong, stop what we started, and end the program when the person has read it. The
/// program has no window yet, so the dialog is the only way to be seen.
fn fail(handle: &AppHandle, message: &str) {
    eprintln!("NanoMuck: {message}");
    super::stop_daemon();
    let exit = handle.clone();
    handle
        .dialog()
        .message(message)
        .title("NanoMuck cannot start")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| exit.exit(1));
}

// ---------------------------------------------------------------------------------------------
// The start report: with the token off, say in plain words why the service did not start
// ---------------------------------------------------------------------------------------------

/// How long one question to the port may take, and how often it is asked. A healthy service can need more
/// than 2 s for its health answer: it asks wsl.exe which Linux environments exist.
const REPORT_LIMIT: Duration = Duration::from_secs(5);
const REPORT_TRIES: u32 = 3;
const REPORT_PAUSE: Duration = Duration::from_millis(500);

/// What `start_daemon` (lib.rs) found or did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServiceStart {
    /// Something listens on the port already. The window uses it, whatever it is.
    PortInUse,
    /// nanomuckd.exe is not in this folder.
    Missing(PathBuf),
    /// Windows did not start it, and said why.
    Refused(String),
    /// It was started; this is what its log file was just before.
    Started(LogStamp),
}

/// The size and the time of the log file, `None` when there is none. The file stays from one start to the
/// next, so it says something about this start only when it changed.
pub type LogStamp = Option<(u64, SystemTime)>;

pub fn log_stamp(log: &std::path::Path) -> LogStamp {
    let file = std::fs::metadata(log).ok()?;
    Some((file.len(), file.modified().ok()?))
}

pub fn start_without_token(executable: &std::path::Path) -> Result<Child, ServiceStart> {
    if !executable.exists() {
        let folder = executable.parent().unwrap_or(executable);
        return Err(ServiceStart::Missing(folder.to_path_buf()));
    }
    service_command(executable)
        .spawn()
        .map_err(|error| ServiceStart::Refused(error.to_string()))
}

/// The process the shell started, as the report sees it.
enum ChildNow {
    Running,
    Ended(Option<i32>),
    /// NanoMuck is closing: there is nothing left to explain.
    Quitting,
}

/// What the port says to the report. `Listener` calls a silent or slow listener `NotHttp`; here it must
/// not be called another program, because it can be NanoMuck's own service on a busy PC.
#[derive(Debug, PartialEq, Eq)]
enum StartProbe {
    Answer(Listener),
    /// Something accepted the connection and gave no whole answer in time.
    NoAnswer,
    Free,
}

/// The answer says where it ends and has come that far: a side that keeps the line open has no more to say.
fn has_its_end(received: &[u8]) -> bool {
    let Some(split) = received.windows(4).position(|four| four == b"\r\n\r\n") else {
        return false;
    };
    let (head, body) = received.split_at(split);
    let body = &body[4..];
    String::from_utf8_lossy(head)
        .split("\r\n")
        .filter_map(|line| line.split_once(':'))
        .any(
            |(name, value)| match name.trim().to_ascii_lowercase().as_str() {
                "content-length" => value
                    .trim()
                    .parse::<usize>()
                    .is_ok_and(|length| body.len() >= length),
                "transfer-encoding" => decode_chunked(body).is_some(),
                _ => false,
            },
        )
}

fn probe_start(address: SocketAddr, limit: Duration) -> StartProbe {
    let Ok(mut stream) = TcpStream::connect_timeout(&address, limit) else {
        return StartProbe::Free;
    };
    let _ = stream.set_write_timeout(Some(limit));
    let request = health_request(address, &random_hex(16).unwrap_or_default());
    if stream.write_all(request.as_bytes()).is_err() {
        return StartProbe::NoAnswer;
    }
    let deadline = Instant::now() + limit;
    let (mut received, mut chunk, mut whole) = (Vec::new(), [0u8; 4096], false);
    while !whole {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match stream.read(&mut chunk) {
            Ok(0) => whole = true,
            Ok(count) => {
                received.extend_from_slice(&chunk[..count]);
                whole = received.len() >= MAX_RESPONSE || has_its_end(&received);
            }
            Err(_) => break,
        }
    }
    let listener = classify(&received);
    // Bytes that are not HTTP, and a health answer that can be read, need no end to be understood.
    let http = received.starts_with(b"HTTP/1.") || b"HTTP/1.".starts_with(&received);
    if !received.is_empty() && (whole || !http || matches!(listener, Listener::NanoMuck(_))) {
        StartProbe::Answer(listener)
    } else {
        StartProbe::NoAnswer
    }
}

/// Ask up to three times, one question per `limit`, until something answers: the service of a window that
/// was opened a moment earlier may still be on its way.
fn probe_until_answered(address: SocketAddr, limit: Duration) -> StartProbe {
    let mut probe = StartProbe::Free;
    for turn in 1..=REPORT_TRIES {
        let asked = Instant::now();
        probe = probe_start(address, limit);
        if matches!(probe, StartProbe::Answer(_)) || turn == REPORT_TRIES {
            break;
        }
        std::thread::sleep(limit.saturating_sub(asked.elapsed()));
    }
    probe
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Notice {
    title: &'static str,
    text: String,
}

const COULD_NOT_START: &str = "NanoMuck's background service could not start";

/// What to say about what is on the port; `None` when the window can work with it, or when it is free.
fn port_notice(probe: &StartProbe, app_version: &str) -> Option<Notice> {
    let (title, text) = match probe {
        StartProbe::Free | StartProbe::Answer(Listener::Free) => return None,
        StartProbe::Answer(Listener::NanoMuck(answer)) => {
            let version = answer.version.as_deref();
            let same = compare_versions(app_version, version).works_with(app_version);
            if same && !answer.token_required {
                return None;
            }
            // It is text from another process: keep a strange one short.
            let version: String = version.unwrap_or("unknown").chars().take(40).collect();
            let (title, what) = if same {
                (
                    "NanoMuck cannot reach its background service",
                    "A background service that this window cannot use is still running".to_string(),
                )
            } else {
                (
                    "Another version of NanoMuck is still running",
                    format!(
                        "A background service of NanoMuck {version} is still running and this window is \
                         {app_version}"
                    ),
                )
            };
            (
                title,
                format!(
                    "{what}. Close NanoMuck, restart the computer and open it again. Your projects \
                     and recorded runs are kept. The restart stops a build that is still running."
                ),
            )
        }
        StartProbe::Answer(Listener::EarlierName(name)) => (
            if *name == "Wafersmith" {
                "Wafersmith is still open"
            } else {
                "SiliconBench is still open"
            },
            format!(
                "That is this program under its earlier name, and only one of the two can run at a time. Let its \
                 builds finish, close {name} and this window, and open NanoMuck again. If this message \
                 comes back, restart the computer: the background service of {name} can keep running after \
                 its window is closed. Nothing was changed."
            ),
        ),
        StartProbe::Answer(Listener::NotHttp | Listener::OtherService { .. }) => (
            "NanoMuck cannot reach its background service",
            format!(
                "Another program is using port {SERVICE_PORT} on this PC, so NanoMuck cannot reach its own \
                 background service. Close that program or restart the computer, then open NanoMuck again. \
                 Nothing was changed."
            ),
        ),
        StartProbe::NoAnswer => (
            "NanoMuck's background service has not answered yet",
            format!(
                "Something is using port {SERVICE_PORT} but did not answer in time. This can be NanoMuck's \
                 own service while the PC is busy. This window keeps trying. If it stays disconnected, restart \
                 the computer."
            ),
        ),
    };
    Some(Notice { title, text })
}

/// The one thing to tell the person about this start, if there is anything to tell. `child` says how the
/// process that was started is doing; `log` is the file the service writes.
fn start_notice(
    start: &ServiceStart,
    address: SocketAddr,
    app_version: &str,
    log: &std::path::Path,
    limit: Duration,
    mut child: impl FnMut() -> ChildNow,
) -> Option<Notice> {
    match start {
        ServiceStart::PortInUse => port_notice(&probe_until_answered(address, limit), app_version),
        ServiceStart::Missing(folder) => Some(Notice {
            title: "NanoMuck's background service is missing",
            text: format!(
                "nanomuckd.exe is not in {}. Security software may have removed or blocked it. Your projects \
                 are not affected. Run the same NanoMuck installer again. If the file disappears again, look \
                 in the history of your security software. Do not turn it off.",
                folder.display()
            ),
        }),
        ServiceStart::Refused(error) => Some(Notice {
            title: COULD_NOT_START,
            text: format!(
                "Windows reported: {}. Your projects are not affected. Close and reopen NanoMuck. If this \
                 comes back, restart the computer, then run the same installer again.",
                error.trim_end_matches('.')
            ),
        }),
        ServiceStart::Started(log_before) => {
            let code = loop {
                match child() {
                    ChildNow::Quitting => return None,
                    ChildNow::Ended(code) => break code,
                    ChildNow::Running if super::is_listening(address) => return None,
                    ChildNow::Running => std::thread::sleep(REPORT_PAUSE),
                }
            };
            // A second window opened in the same moment ends here too: the first one's service has the port.
            let probe = probe_until_answered(address, limit);
            if probe != StartProbe::Free {
                return port_notice(&probe, app_version);
            }
            let code = code.map_or("no exit code".to_string(), |code| {
                format!("exit code {code}")
            });
            // A service that ended before it wrote anything leaves the file of older starts as it was.
            let log_now = log_stamp(log);
            let details = if log_now.is_some() && log_now != *log_before {
                format!(" Details are in {}.", log.display())
            } else {
                String::new()
            };
            Some(Notice {
                title: COULD_NOT_START,
                text: format!(
                    "The service stopped before it was ready ({code}). Close and reopen NanoMuck. If this \
                     comes back, restart the computer.{details}"
                ),
            })
        }
    }
}

/// Where this program keeps what belongs to this PC and not to a project.
pub fn data_folder() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map_or_else(std::env::temp_dir, PathBuf::from)
        .join("NanoMuck")
}

/// The file nanomuckd/__main__.py writes.
pub fn service_log() -> PathBuf {
    data_folder().join("logs").join("nanomuckd.log")
}

fn daemon_now() -> ChildNow {
    let Some(mut guard) = super::DAEMON.get().and_then(|lock| lock.lock().ok()) else {
        return ChildNow::Quitting;
    };
    match guard.as_mut().map(Child::try_wait) {
        Some(Ok(Some(status))) => ChildNow::Ended(status.code()),
        Some(_) => ChildNow::Running,
        None => ChildNow::Quitting, // stop_daemon already took the child
    }
}

/// Watch the start on a thread of its own and show at most one dialog about it. It never stops, refuses or
/// closes anything, and the window opens without waiting for it.
pub fn report_start(handle: &AppHandle, start: ServiceStart) {
    let handle = handle.clone();
    std::thread::spawn(move || {
        let version = env!("CARGO_PKG_VERSION");
        let Some(notice) = start_notice(
            &start,
            address(),
            version,
            &service_log(),
            REPORT_LIMIT,
            daemon_now,
        ) else {
            return;
        };
        eprintln!("{}: {}", notice.title, notice.text);
        let mut dialog = handle
            .dialog()
            .message(notice.text)
            .title(notice.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::Ok);
        // In front of the window, not behind it.
        if let Some(window) = handle.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        dialog.show(|_| {});
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const OTHER: &str = "f0e1d2c3b4a59687f0e1d2c3b4a59687f0e1d2c3b4a59687f0e1d2c3b4a59687";
    const NONCE: &str = "fedcba9876543210fedcba9876543210";
    /// nanomuckd/trust.py computes the same value (tests/daemon/test_token.py: PROOF_VECTOR).
    const PROOF_VECTOR: &str = "358c3f4b48b75cc72836667e87e2c9ed8cca0ba25e53d34ebe11d2ddc85531ef";
    const MIMIC: &str = r#"{"service":"nanomuckd","version":"0.4.0-alpha.5","revision":"abc1234","tokenRequired":true"#;

    // ---- the switch ----

    #[test]
    fn only_the_value_one_turns_the_token_on() {
        assert!(token_required(Some("1")));
        for off in [
            None,
            Some(""),
            Some("0"),
            Some("true"),
            Some("yes"),
            Some(" 1"),
            Some("1 "),
            Some("11"),
        ] {
            assert!(!token_required(off), "{off:?}");
        }
    }

    // ---- the token ----

    #[test]
    fn hex_encoding_is_lower_case_and_two_digits_per_byte() {
        assert_eq!(hex_encode(&[]), "");
        assert_eq!(hex_encode(&[0x00, 0x0f, 0xa5, 0xff]), "000fa5ff");
        assert_eq!(hex_encode(&(0..=255u8).collect::<Vec<_>>()).len(), 512);
    }

    #[test]
    fn a_token_is_64_lower_case_hex_digits_and_every_one_is_new() {
        let first = generate_token().unwrap();
        let second = generate_token().unwrap();
        assert!(is_token(&first) && is_token(&second));
        assert_eq!(first.len(), 64);
        assert_ne!(first, second);
        assert_ne!(first, "0".repeat(64));
        // 32 random bytes: a repeat of one byte value across all of them would mean a broken generator.
        let distinct = first
            .as_bytes()
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len();
        assert!(distinct > 6, "{first}");
    }

    #[test]
    fn what_counts_as_a_token() {
        assert!(is_token(TOKEN));
        for not in [
            "",
            "abc",
            &TOKEN[..63],
            &format!("{TOKEN}0"),
            &TOKEN.to_uppercase(),
            &format!("g{}", &TOKEN[1..]),
        ] {
            assert!(!is_token(not), "{not}");
        }
    }

    #[test]
    fn the_init_script_defines_the_token_once_and_only_for_the_ide_top_frame() {
        let script = init_script(TOKEN).unwrap();
        assert_eq!(script.matches(TOKEN).count(), 1);
        assert!(script.contains(&format!("\"{WINDOW_GLOBAL}\"")));
        assert!(script.contains("window.top !== window"));
        assert!(script.contains("allowed.indexOf(window.location.origin) === -1"));
        for origin in WEBVIEW_ORIGINS {
            assert!(script.contains(&format!("\"{origin}\"")), "{origin}");
        }
        assert!(!script.contains("__TOKEN__") && !script.contains("__ORIGINS__"));
        assert!(
            !script.contains("127.0.0.1:8765"),
            "the service's own origin is not one of the IDE's"
        );
        assert!(script.contains("writable: false") && script.contains("configurable: false"));
    }

    #[test]
    fn the_init_script_cannot_be_given_anything_but_a_token() {
        for bad in [
            "",
            "abc",
            "\"; alert(1); \"",
            &format!("{}\";alert(1);//", &TOKEN[..40]),
            &TOKEN.to_uppercase(),
        ] {
            assert!(init_script(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_origins_the_shell_trusts_are_the_ones_the_ide_uses() {
        assert!(WEBVIEW_ORIGINS
            .iter()
            .all(|origin| !origin.ends_with('/') && !origin.contains('*')));
        assert!(
            WEBVIEW_ORIGINS.contains(&"http://tauri.localhost")
                && WEBVIEW_ORIGINS.contains(&"tauri://localhost")
        );
    }

    // ---- the keyed proof ----

    fn hmac_hex(key: &[u8], message: &[u8]) -> String {
        hex_encode(&hmac_sha256(key, message))
    }

    #[test]
    fn hmac_sha256_matches_the_rfc_4231_vectors() {
        assert_eq!(
            hmac_hex(&[0x0b; 20], b"Hi There"),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(
            hmac_hex(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // A key longer than the block size is hashed first.
        assert_eq!(
            hmac_hex(
                &[0xaa; 131],
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            ),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    #[test]
    fn the_proof_is_what_the_service_computes() {
        assert_eq!(expected_proof(TOKEN, NONCE), PROOF_VECTOR);
        assert!(proof_matches(TOKEN, NONCE, PROOF_VECTOR));
        assert!(!proof_matches(OTHER, NONCE, PROOF_VECTOR), "another token");
        assert!(
            !proof_matches(TOKEN, "0".repeat(32).as_str(), PROOF_VECTOR),
            "another nonce"
        );
        assert!(
            !proof_matches(TOKEN, NONCE, &PROOF_VECTOR[..63]),
            "too short"
        );
        assert!(!proof_matches(TOKEN, NONCE, ""), "empty");
        assert!(
            !proof_matches(TOKEN, NONCE, &PROOF_VECTOR.to_uppercase()),
            "the service answers in lower case"
        );
    }

    // ---- reading a health answer ----

    #[test]
    fn the_open_answer_of_a_service_that_wants_a_token() {
        let answer = parse_health(&format!("{MIMIC},\"proof\":\"{PROOF_VECTOR}\"}}")).unwrap();
        assert_eq!(answer.service.as_deref(), Some("nanomuckd"));
        assert_eq!(answer.version.as_deref(), Some("0.4.0-alpha.5"));
        assert_eq!(answer.revision.as_deref(), Some("abc1234"));
        assert!(answer.token_required && answer.names_nanomuckd() && !answer.reports_runtime);
        assert_eq!(answer.proof.as_deref(), Some(PROOF_VECTOR));
    }

    #[test]
    fn the_full_answer_of_a_service_without_a_token() {
        let body = r#"{"status":"ok","daemon":"nanomuckd","version":"0.4.0-alpha.5","revision":"abc1234",
            "apiVersion":1,"uptimeSeconds":3.5,"runtime":{"type":"wsl","status":"available","detail":"x"},
            "release":{"nested":{"version":"9.9.9"}}}"#;
        let answer = parse_health(body).unwrap();
        assert!(answer.names_nanomuckd() && !answer.token_required && answer.reports_runtime);
        assert_eq!(
            answer.version.as_deref(),
            Some("0.4.0-alpha.5"),
            "a nested `version` is not the service's"
        );
        assert_eq!(answer.proof, None);
    }

    #[test]
    fn what_is_not_a_health_answer() {
        for body in [
            "",
            "not json",
            "[]",
            "42",
            "null",
            "\"nanomuckd\"",
            "{",
            "{\"service\":}",
        ] {
            assert_eq!(parse_health(body), None, "{body}");
        }
        // Wrong types are ignored, not trusted.
        let odd = parse_health(
            r#"{"service":7,"version":[],"tokenRequired":"yes","proof":{},"runtime":3}"#,
        )
        .unwrap();
        assert_eq!(odd, HealthAnswer::default());
        assert!(!odd.names_nanomuckd());
        // A name without a version does not count.
        assert!(!parse_health(r#"{"service":"nanomuckd"}"#)
            .unwrap()
            .names_nanomuckd());
        assert!(!parse_health(r#"{"service":"other","version":"1"}"#)
            .unwrap()
            .names_nanomuckd());
    }

    #[test]
    fn a_hostile_body_cannot_overflow_the_parser() {
        let nested = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
        assert_eq!(parse_health(&nested), None);
        let deep_object = format!("{}1{}", "{\"a\":".repeat(5_000), "}".repeat(5_000));
        assert_eq!(parse_health(&deep_object), None);
    }

    // ---- reading an HTTP answer ----

    fn http(status_line: &str, headers: &[&str], body: &[u8]) -> Vec<u8> {
        let mut bytes = format!("{status_line}\r\n").into_bytes();
        for header in headers {
            bytes.extend_from_slice(format!("{header}\r\n").as_bytes());
        }
        bytes.extend_from_slice(b"\r\n");
        bytes.extend_from_slice(body);
        bytes
    }

    #[test]
    fn a_plain_response() {
        let bytes = http(
            "HTTP/1.1 200 OK",
            &["content-type: application/json", "Content-Length: 7"],
            b"{\"a\":1}",
        );
        assert_eq!(
            parse_http_response(&bytes),
            Some(RawResponse {
                status: 200,
                body: "{\"a\":1}".to_string()
            })
        );
        let short = http("HTTP/1.1 200 OK", &["content-length: 3"], b"abcdef");
        assert_eq!(
            parse_http_response(&short).unwrap().body,
            "abc",
            "no more than the length it announced"
        );
        let open_ended = http("HTTP/1.0 404 Not Found", &[], b"nothing here");
        assert_eq!(
            parse_http_response(&open_ended),
            Some(RawResponse {
                status: 404,
                body: "nothing here".to_string()
            })
        );
    }

    #[test]
    fn a_chunked_response() {
        let bytes = http(
            "HTTP/1.1 200 OK",
            &["Transfer-Encoding: chunked"],
            b"4\r\nwiki\r\n5;ext=1\r\npedia\r\n0\r\n\r\n",
        );
        assert_eq!(parse_http_response(&bytes).unwrap().body, "wikipedia");
        for broken in [
            &b"zz\r\nwiki\r\n0\r\n\r\n"[..],
            b"4\r\nwi",
            b"4\r\nwikiXX0\r\n\r\n",
            b"ffffffffffffffff\r\nx",
        ] {
            assert_eq!(
                parse_http_response(&http(
                    "HTTP/1.1 200 OK",
                    &["transfer-encoding: chunked"],
                    broken
                )),
                None
            );
        }
    }

    #[test]
    fn what_is_not_http() {
        for bytes in [
            &b""[..],
            b"\x16\x03\x01 a tls hello",
            b"SSH-2.0-OpenSSH_9.0\r\n\r\n",
            b"HTTP/1.1 200 OK\r\n", // no end of the head
            b"HTTP/2 200\r\n\r\n",  // not HTTP/1.x
            b"HTTP/1.1 99 Too Low\r\n\r\n",
            b"HTTP/1.1 600 Too High\r\n\r\n",
            b"HTTP/1.1 abc OK\r\n\r\n",
            b"HTTP/1.1 200 OK\r\nno colon here\r\n\r\n",
            &[0xff, 0xfe, b'\r', b'\n', b'\r', b'\n'],
        ] {
            assert_eq!(
                parse_http_response(bytes),
                None,
                "{:?}",
                String::from_utf8_lossy(bytes)
            );
        }
    }

    #[test]
    fn what_a_received_answer_says_the_listener_is() {
        let json = |status_line: &str, body: &str| {
            classify(&http(
                status_line,
                &[&format!("content-length: {}", body.len())],
                body.as_bytes(),
            ))
        };
        assert!(matches!(
            json("HTTP/1.1 200 OK", &format!("{MIMIC}}}")),
            Listener::NanoMuck(_)
        ));
        assert!(matches!(
            json(
                "HTTP/1.1 200 OK",
                r#"{"status":"ok","daemon":"nanomuckd","version":"1.0.0","runtime":{}}"#
            ),
            Listener::NanoMuck(_)
        ));
        assert_eq!(
            json("HTTP/1.1 200 OK", "<html>Welcome to nginx</html>"),
            Listener::OtherService { status: 200 }
        );
        assert_eq!(
            json("HTTP/1.1 404 Not Found", r#"{"detail":"Not Found"}"#),
            Listener::OtherService { status: 404 }
        );
        assert_eq!(
            json("HTTP/1.1 500 Server Error", &format!("{MIMIC}}}")),
            Listener::OtherService { status: 500 }
        );
        assert_eq!(
            json(
                "HTTP/1.1 200 OK",
                r#"{"service":"other-thing","version":"1"}"#
            ),
            Listener::OtherService { status: 200 }
        );
        // The service of 0.5.0-rc.3 and earlier, with and without a token.
        for old in [
            r#"{"service":"siliconbenchd","version":"0.5.0-rc.3","revision":"a42d00b","tokenRequired":true}"#,
            r#"{"status":"ok","daemon":"siliconbenchd","version":"0.5.0-beta.5","runtime":{}}"#,
        ] {
            assert_eq!(
                json("HTTP/1.1 200 OK", old),
                Listener::EarlierName("SiliconBench")
            );
        }
        // The service of 0.5.0-rc.4.
        assert_eq!(
            json(
                "HTTP/1.1 200 OK",
                r#"{"service":"wafersmithd","version":"0.5.0-rc.4","revision":"cd046dc","tokenRequired":true}"#
            ),
            Listener::EarlierName("Wafersmith")
        );
        assert_eq!(classify(b"garbage"), Listener::NotHttp);
        assert_eq!(classify(b""), Listener::NotHttp);
    }

    #[test]
    fn the_request_to_an_unverified_listener_carries_nothing_private() {
        let request = health_request(address(), NONCE);
        assert!(request.starts_with(&format!("GET /api/v1/health?nonce={NONCE} HTTP/1.1\r\n")));
        assert!(
            request.contains("Host: 127.0.0.1:8765\r\n")
                && request.contains("Connection: close\r\n")
        );
        assert!(request.ends_with("\r\n\r\n"));
        let lower = request.to_ascii_lowercase();
        for forbidden in [
            "origin:",
            "x-nanomuck-token",
            "sbtoken",
            TOKEN,
            "authorization",
            "cookie",
        ] {
            assert!(!lower.contains(forbidden), "{forbidden}");
        }
    }

    // ---- versions ----

    #[test]
    fn versions_in_the_two_spellings_are_the_same_version() {
        let expected = Version {
            major: 0,
            minor: 4,
            patch: 0,
            pre: Some(("alpha".to_string(), 5)),
        };
        for text in [
            "0.4.0-alpha.5",
            "0.4.0a5",
            "0.4.0-alpha5",
            "0.4.0.alpha.5",
            " 0.4.0-alpha.5 ",
            "0.4.0-alpha.5+build.7",
            "0.4.0A5",
        ] {
            assert_eq!(parse_version(text), Some(expected.clone()), "{text}");
        }
        assert_eq!(
            parse_version("1.2.3"),
            Some(Version {
                major: 1,
                minor: 2,
                patch: 3,
                pre: None
            })
        );
        assert_eq!(
            parse_version("1.0.0-rc.2").unwrap().pre,
            Some(("rc".to_string(), 2))
        );
        assert_eq!(
            parse_version("1.0.0b3").unwrap().pre,
            Some(("beta".to_string(), 3))
        );
        assert_eq!(
            parse_version("1.0.0-alpha").unwrap().pre,
            Some(("alpha".to_string(), 0))
        );
        for bad in [
            "",
            "1",
            "1.2",
            "1.2.3.4",
            "a.b.c",
            "1.2.x",
            "v1.2.3",
            "1.2.3-",
            "1.2.3-.5",
            "1.2.3-alpha.x",
            "99999999999999999999.0.0",
        ] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
    }

    #[test]
    fn versions_compare_by_release() {
        assert_eq!(
            compare_versions("0.4.0-alpha.5", Some("0.4.0a5")),
            Compatibility::Same
        );
        assert_eq!(
            compare_versions("0.4.0-alpha.5", Some("0.4.0-alpha.4")),
            Compatibility::SameLine
        );
        assert_eq!(
            compare_versions("0.4.0-alpha.5", Some("0.4.0")),
            Compatibility::SameLine
        );
        assert_eq!(
            compare_versions("0.4.0-alpha.5", Some("0.5.0-alpha.5")),
            Compatibility::Different
        );
        assert_eq!(
            compare_versions("1.0.0", Some("2.0.0")),
            Compatibility::Different
        );
        assert_eq!(
            compare_versions("0.4.0-alpha.5", Some("garbage")),
            Compatibility::Unknown
        );
        assert_eq!(
            compare_versions("0.4.0-alpha.5", None),
            Compatibility::Unknown
        );
        assert_eq!(
            compare_versions("garbage", Some("0.4.0-alpha.5")),
            Compatibility::Unknown
        );
    }

    #[test]
    fn a_window_works_only_with_its_own_release_until_1_0_and_for_every_pre_release() {
        assert!(Compatibility::Same.works_with("0.4.0-alpha.5"));
        assert!(!Compatibility::SameLine.works_with("0.4.0-alpha.5"));
        assert!(!Compatibility::SameLine.works_with("0.4.0"));
        assert!(!Compatibility::SameLine.works_with("1.0.0-rc.1"));
        assert!(Compatibility::SameLine.works_with("1.2.3"));
        assert!(
            !Compatibility::Different.works_with("1.2.3")
                && !Compatibility::Unknown.works_with("1.2.3")
        );
        assert!(!Compatibility::SameLine.works_with("garbage"));
    }

    // ---- what to do about a listener ----

    fn nanomuck(version: &str, token_required: bool) -> Listener {
        Listener::NanoMuck(HealthAnswer {
            service: Some("nanomuckd".into()),
            version: Some(version.into()),
            token_required,
            ..HealthAnswer::default()
        })
    }

    #[test]
    fn only_a_free_port_is_ours_to_use_and_nothing_else_is_ever_attached_to() {
        assert_eq!(decide(&Listener::Free, "0.4.0-alpha.5"), Verdict::StartOwn);
        for listener in [
            Listener::NotHttp,
            Listener::OtherService { status: 200 },
            nanomuck("0.4.0-alpha.5", true),
            nanomuck("0.4.0-alpha.5", false),
            nanomuck("0.3.0", true),
        ] {
            assert!(
                matches!(decide(&listener, "0.4.0-alpha.5"), Verdict::Refuse(_)),
                "{listener:?}"
            );
        }
    }

    #[test]
    fn the_person_is_told_plainly_what_is_on_the_port() {
        let app = "0.4.0-alpha.5";
        let message = |listener: &Listener| port_in_use_message(listener, app).unwrap();
        assert_eq!(port_in_use_message(&Listener::Free, app), None);

        let squatter = message(&Listener::OtherService { status: 200 });
        assert!(squatter
            .contains("Port 8765 is in use by a program that is not the NanoMuck service"));
        assert!(
            squatter.contains("has not touched it")
                && squatter.contains("start NanoMuck again")
        );
        assert_eq!(squatter, message(&Listener::NotHttp));

        for name in ["Wafersmith", "SiliconBench"] {
            let earlier = message(&Listener::EarlierName(name));
            assert!(earlier.contains(&format!("Close {name}, then start NanoMuck again")));
        }

        let same = message(&nanomuck("0.4.0a5", true));
        assert!(
            same.contains("already used by a NanoMuck service")
                && same.contains("the same as this app")
        );
        assert!(
            same.contains("did not start")
                && same.contains("has not stopped it")
                && same.contains("Task Manager")
        );
        assert!(same.contains("wants an access token"));

        let older = message(&nanomuck("0.3.0", false));
        assert!(older.contains("version 0.3.0; this app is 0.4.0-alpha.5"));
        assert!(older.contains("does not use the access token"));

        let unreadable = message(&Listener::NanoMuck(HealthAnswer {
            service: Some("nanomuckd".into()),
            ..HealthAnswer::default()
        }));
        assert!(unreadable.contains("version that could not be read"));
        for text in [&squatter, &same, &older, &unreadable] {
            assert!(
                !text.contains("killed") && !text.contains("terminated"),
                "the shell never stops what it did not start"
            );
            assert!(!text.contains(TOKEN));
        }
        assert!(
            stopped_message(Some(1)).contains("exit code 1")
                && stopped_message(None).contains("no exit code")
        );
        assert!(silent_message(60).contains("within 60 seconds"));

        let mismatch = mismatch_message(app, Some("0.4.0-alpha.4"));
        assert!(
            mismatch.contains("version 0.4.0-alpha.4")
                && mismatch.contains("this app is version 0.4.0-alpha.5")
        );
        assert!(mismatch.contains("same release") && mismatch.contains("Reinstall"));
        assert!(mismatch_message(app, None).contains("could not be read"));
    }

    // ---- a squatter on a real port ----

    /// A listener on a port of its own that answers every connection the way `reply` says, and keeps the
    /// requests it was sent. Stops when `finish` is called.
    struct Fixture {
        address: SocketAddr,
        requests: std::sync::Arc<Mutex<Vec<String>>>,
        stop: std::sync::Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl Fixture {
        fn start(reply: impl Fn(&str) -> Option<Vec<u8>> + Send + 'static) -> Fixture {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let address = listener.local_addr().unwrap();
            let requests = std::sync::Arc::new(Mutex::new(Vec::new()));
            let stop = std::sync::Arc::new(AtomicBool::new(false));
            let (seen, flag) = (requests.clone(), stop.clone());
            let thread = std::thread::spawn(move || {
                while !flag.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
                            let mut request = Vec::new();
                            let mut chunk = [0u8; 1024];
                            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                                match stream.read(&mut chunk) {
                                    Ok(0) | Err(_) => break,
                                    Ok(count) => request.extend_from_slice(&chunk[..count]),
                                }
                            }
                            let request = String::from_utf8_lossy(&request).into_owned();
                            seen.lock().unwrap().push(request.clone());
                            if let Some(answer) = reply(&request) {
                                let _ = stream.write_all(&answer);
                            }
                            // Dropping the stream closes it. A reply of None answers nothing and
                            // closes too, which the probe must also survive.
                        }
                        Err(_) => std::thread::sleep(Duration::from_millis(5)),
                    }
                }
            });
            Fixture {
                address,
                requests,
                stop,
                thread: Some(thread),
            }
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    fn nonce_of(request: &str) -> String {
        request
            .split("nonce=")
            .nth(1)
            .and_then(|rest| rest.split(' ').next())
            .unwrap_or("")
            .to_string()
    }

    fn json_response(body: &str) -> Vec<u8> {
        http(
            "HTTP/1.1 200 OK",
            &[
                "content-type: application/json",
                &format!("content-length: {}", body.len()),
            ],
            body.as_bytes(),
        )
    }

    /// A service that holds `token`: it answers the nonce it is sent with the proof.
    fn real_service(token: &'static str) -> Fixture {
        Fixture::start(move |request| {
            let proof = expected_proof(token, &nonce_of(request));
            Some(json_response(&format!("{MIMIC},\"proof\":\"{proof}\"}}")))
        })
    }

    const QUICK: Duration = Duration::from_millis(600);

    #[test]
    fn nothing_listening_is_a_free_port() {
        let address = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap()
        };
        assert_eq!(probe_health(address, NONCE, QUICK), Listener::Free);
    }

    #[test]
    fn a_service_that_holds_the_token_is_ours_and_nobody_else_is() {
        let ours = real_service(TOKEN);
        let nonce = random_hex(16).unwrap();
        let listener = probe_health(ours.address, &nonce, QUICK);
        assert!(is_ours(&listener, TOKEN, &nonce), "{listener:?}");
        assert!(
            !is_ours(&listener, OTHER, &nonce),
            "a service that holds a different token is not ours"
        );
        assert!(
            !is_ours(&listener, TOKEN, &random_hex(16).unwrap()),
            "a proof for another nonce is no proof"
        );

        // What the shell sent: a nonce, and neither the token nor an Origin.
        let requests = ours.requests();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with(&format!("GET /api/v1/health?nonce={nonce} HTTP/1.1\r\n")));
        let lower = requests[0].to_ascii_lowercase();
        assert!(
            !lower.contains(TOKEN)
                && !lower.contains("origin:")
                && !lower.contains("x-nanomuck-token")
        );
    }

    #[test]
    fn a_perfect_imitation_without_the_token_is_not_ours() {
        // Names itself right, wants a token, has the right version: but cannot give the proof.
        let mimic = Fixture::start(|_| Some(json_response(&format!("{MIMIC}}}"))));
        let wrong_proof = Fixture::start(|request| {
            Some(json_response(&format!(
                "{MIMIC},\"proof\":\"{}\"}}",
                expected_proof(OTHER, &nonce_of(request))
            )))
        });
        let replayed = Fixture::start(|_| {
            Some(json_response(&format!(
                "{MIMIC},\"proof\":\"{PROOF_VECTOR}\"}}"
            )))
        });
        for squatter in [&mimic, &wrong_proof, &replayed] {
            let nonce = random_hex(16).unwrap();
            let listener = probe_health(squatter.address, &nonce, QUICK);
            assert!(
                matches!(listener, Listener::NanoMuck(_)),
                "it does look like the service: {listener:?}"
            );
            assert!(!is_ours(&listener, TOKEN, &nonce));
            assert!(matches!(
                decide(&listener, "0.4.0-alpha.5"),
                Verdict::Refuse(_)
            ));
        }
    }

    #[test]
    fn other_programs_on_the_port_are_recognised_and_never_waited_for() {
        let cases: Vec<(&str, Fixture)> = vec![
            (
                "a web page",
                Fixture::start(|_| {
                    Some(http(
                        "HTTP/1.1 200 OK",
                        &["content-length: 13"],
                        b"<html></html>",
                    ))
                }),
            ),
            (
                "an error",
                Fixture::start(|_| Some(http("HTTP/1.1 500 Oops", &["content-length: 0"], b""))),
            ),
            (
                "garbage",
                Fixture::start(|_| Some(b"\x00\x01\x02 not http at all".to_vec())),
            ),
            ("a close without a word", Fixture::start(|_| None)),
            (
                "a service that is not ours",
                Fixture::start(|_| {
                    Some(json_response(
                        r#"{"service":"other-thing","version":"1.0.0"}"#,
                    ))
                }),
            ),
        ];
        for (name, fixture) in &cases {
            let started = Instant::now();
            let listener = probe_health(fixture.address, NONCE, QUICK);
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "{name} held the shell up"
            );
            assert!(
                matches!(listener, Listener::NotHttp | Listener::OtherService { .. }),
                "{name}: {listener:?}"
            );
            assert!(
                matches!(decide(&listener, "0.4.0-alpha.5"), Verdict::Refuse(message) if message.contains("not the NanoMuck service")),
                "{name}"
            );
        }
    }

    #[test]
    fn a_silent_or_endless_listener_cannot_hold_the_shell_up() {
        // Accepts and says nothing until the shell gives up.
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = silent.local_addr().unwrap();
        let started = Instant::now();
        let listener = probe_health(address, NONCE, Duration::from_millis(400));
        assert_eq!(listener, Listener::NotHttp);
        assert!(started.elapsed() < Duration::from_secs(3));
        drop(silent);

        // Sends far more than it should, as fast as it can.
        let endless = Fixture::start(|_| {
            let mut bytes = http("HTTP/1.1 200 OK", &[], b"");
            bytes.extend(std::iter::repeat_n(b'a', 4 * 1024 * 1024));
            Some(bytes)
        });
        let started = Instant::now();
        let listener = probe_health(endless.address, NONCE, QUICK);
        assert!(
            matches!(listener, Listener::OtherService { status: 200 }),
            "{listener:?}"
        );
        assert!(started.elapsed() < Duration::from_secs(3));

        // Drips one byte at a time, forever.
        let drip = Fixture::start(|_| None);
        assert!(matches!(
            probe_health(drip.address, NONCE, Duration::from_millis(200)),
            Listener::NotHttp
        ));
    }

    #[test]
    fn a_chunked_answer_from_the_real_service_shape_is_understood() {
        let body = format!("{MIMIC}}}");
        let (first, second) = body.split_at(10);
        let chunked = format!(
            "{:x}\r\n{first}\r\n{:x}\r\n{second}\r\n0\r\n\r\n",
            first.len(),
            second.len()
        );
        let service = Fixture::start(move |_| {
            Some(http(
                "HTTP/1.1 200 OK",
                &["transfer-encoding: chunked"],
                chunked.as_bytes(),
            ))
        });
        assert!(matches!(
            probe_health(service.address, NONCE, QUICK),
            Listener::NanoMuck(_)
        ));
    }

    // ---- waiting for our own service ----

    #[test]
    fn the_shell_waits_until_the_service_proves_itself() {
        // Not up for the first two probes (the port refuses), then a service that holds the token.
        let probes = std::sync::Arc::new(AtomicBool::new(false));
        let late = {
            let probes = probes.clone();
            Fixture::start(move |request| {
                if !probes.swap(true, Ordering::SeqCst) {
                    return Some(http("HTTP/1.1 503 Starting", &["content-length: 0"], b""));
                }
                let proof = expected_proof(TOKEN, &nonce_of(request));
                Some(json_response(&format!("{MIMIC},\"proof\":\"{proof}\"}}")))
            })
        };
        let outcome = wait_until_ours(
            late.address,
            TOKEN,
            Duration::from_secs(10),
            Duration::from_millis(20),
            || None,
        );
        assert!(
            matches!(&outcome, Ok(StartOutcome::Ours(answer)) if answer.names_nanomuckd()),
            "{outcome:?}"
        );
        assert!(late.requests().len() >= 2);
    }

    #[test]
    fn a_service_that_never_proves_itself_is_not_waited_for_beyond_the_deadline() {
        let squatter = Fixture::start(|_| Some(json_response(&format!("{MIMIC}}}"))));
        let started = Instant::now();
        let outcome = wait_until_ours(
            squatter.address,
            TOKEN,
            Duration::from_millis(300),
            Duration::from_millis(20),
            || None,
        )
        .unwrap();
        assert!(
            matches!(outcome, StartOutcome::NotOurs(Listener::NanoMuck(_))),
            "{outcome:?}"
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_child_that_ends_is_reported_whatever_answers() {
        let squatter = Fixture::start(|_| Some(json_response(&format!("{MIMIC}}}"))));
        let outcome = wait_until_ours(
            squatter.address,
            TOKEN,
            Duration::from_secs(10),
            Duration::from_millis(20),
            || Some(Some(1)),
        );
        assert_eq!(outcome, Ok(StartOutcome::ChildExited(Some(1))));
        let outcome = wait_until_ours(
            squatter.address,
            TOKEN,
            Duration::from_secs(10),
            Duration::from_millis(20),
            || Some(None),
        );
        assert_eq!(outcome, Ok(StartOutcome::ChildExited(None)));
        assert!(
            squatter.requests().is_empty(),
            "an ended child is noticed before the port is asked"
        );
    }

    // ---- the start report: the token is off ----

    const APP: &str = "0.5.0-rc.1";
    const BUSY_TITLE: &str = "NanoMuck's background service has not answered yet";
    const BUSY_TEXT: &str = "Something is using port 8765 but did not answer in time. This can be \
        NanoMuck's own service while the PC is busy. This window keeps trying. If it stays disconnected, \
        restart the computer.";
    const OTHER_PROGRAM_TEXT: &str = "Another program is using port 8765 on this PC, so NanoMuck cannot \
        reach its own background service. Close that program or restart the computer, then open NanoMuck \
        again. Nothing was changed.";

    /// The full health answer of a service without a token (daemon/nanomuckd/app.py).
    fn service_of(version: &str) -> Vec<u8> {
        json_response(&format!(
            r#"{{"status":"ok","daemon":"nanomuckd","version":"{version}","runtime":{{"type":"wsl"}}}}"#
        ))
    }

    /// A listener that accepts every connection, sends `first` and then keeps the line open.
    fn stalls_after(first: &'static [u8]) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let mut open = Vec::new();
            while let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.write_all(first);
                open.push(stream);
            }
        });
        address
    }

    /// What the report says about a port that was in use when the window opened.
    fn port_report(address: SocketAddr, limit: Duration) -> Option<Notice> {
        let child = || -> ChildNow { panic!("no service was started") };
        let log = std::path::Path::new("unused");
        start_notice(&ServiceStart::PortInUse, address, APP, log, limit, child)
    }

    const SHORT: Duration = Duration::from_millis(400);

    /// An address nothing listens on. Not on 127.0.0.1: a fixture of another test could be given the port.
    fn unused(last: u8) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, last], free_port()))
    }

    #[test]
    fn a_service_of_this_release_on_the_port_needs_no_dialog() {
        // As Python spells the version, and with an answer that takes as long as a slow wsl.exe.
        let slow = Fixture::start(|_| {
            std::thread::sleep(Duration::from_millis(2500));
            Some(service_of("0.5.0rc1"))
        });
        assert_eq!(port_report(slow.address, REPORT_LIMIT), None);
        assert_eq!(slow.requests().len(), 1, "one question was enough");
    }

    #[test]
    fn a_service_of_another_release_is_named() {
        let old = Fixture::start(|_| Some(service_of("0.5.0-beta.5")));
        let notice = port_report(old.address, SHORT).unwrap();
        assert_eq!(
            notice.title,
            "Another version of NanoMuck is still running"
        );
        assert_eq!(
            notice.text,
            "A background service of NanoMuck 0.5.0-beta.5 is still running and this window is 0.5.0-rc.1. \
             Close NanoMuck, restart the computer and open it again. Your projects and recorded runs are \
             kept. The restart stops a build that is still running."
        );
    }

    #[test]
    fn a_service_that_wants_a_token_is_not_passed_over_in_silence() {
        // Of this release, so its version is no reason; but this window has no token to give it.
        let body = r#"{"service":"nanomuckd","version":"0.5.0rc1","tokenRequired":true}"#;
        let guarded = Fixture::start(move |_| Some(json_response(body)));
        let notice = port_report(guarded.address, SHORT).unwrap();
        assert_eq!(
            notice.title,
            "NanoMuck cannot reach its background service"
        );
        assert_eq!(
            notice.text,
            "A background service that this window cannot use is still running. Close NanoMuck, restart the \
             computer and open it again. Your projects and recorded runs are kept. The restart stops a build \
             that is still running."
        );
    }

    #[test]
    fn another_program_is_called_that_only_when_it_answered() {
        let web = Fixture::start(|_| Some(http("HTTP/1.1 404 No", &["content-length: 0"], b"")));
        let garbage = Fixture::start(|_| Some(b"\x00\x01 not http".to_vec()));
        let greeting = stalls_after(b"220 mail ready\r\n"); // says something, then waits for us

        // Whole answers of web servers that keep the line open although they were asked to close it.
        let keeps = stalls_after(b"HTTP/1.1 404 No\r\ncontent-length: 9\r\n\r\nnot found");
        let chunks = stalls_after(
            b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n2\r\nhi\r\n0\r\n\r\n",
        );
        for address in [web.address, garbage.address, greeting, keeps, chunks] {
            let notice = port_report(address, SHORT).unwrap();
            assert_eq!(
                notice.title,
                "NanoMuck cannot reach its background service"
            );
            assert_eq!(notice.text, OTHER_PROGRAM_TEXT);
        }
    }

    #[test]
    fn a_listener_that_is_silent_or_stops_half_way_is_not_called_another_program() {
        let closes = Fixture::start(|_| None);
        for address in [
            stalls_after(b""),
            stalls_after(b"HTT"),
            stalls_after(b"HTTP/1.1 200 OK\r\ncontent-length: 400\r\n\r\n{\"daemon\":\"silic"),
            stalls_after(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n9\r\n{\"daemon"),
            closes.address,
        ] {
            let notice = port_report(address, SHORT).unwrap();
            assert_eq!(
                (notice.title, notice.text.as_str()),
                (BUSY_TITLE, BUSY_TEXT)
            );
        }
        assert_eq!(closes.requests().len(), 3, "asked three times, not more");
    }

    #[test]
    fn a_port_that_became_free_needs_no_dialog() {
        let address = unused(78);
        assert_eq!(port_report(address, SHORT), None);
    }

    #[test]
    fn a_missing_service_file_is_explained() {
        let folder = std::env::temp_dir().join("NanoMuck is not here");
        let failed = start_without_token(&folder.join("nanomuckd.exe")).unwrap_err();
        assert_eq!(failed, ServiceStart::Missing(folder.clone()));
        let nowhere = unused(77);
        let log = std::path::Path::new("unused");
        let child = || ChildNow::Quitting;
        let notice = start_notice(&failed, nowhere, APP, log, SHORT, child).unwrap();
        assert_eq!(notice.title, "NanoMuck's background service is missing");
        assert_eq!(
            notice.text,
            format!(
                "nanomuckd.exe is not in {}. Security software may have removed or blocked it. Your projects \
                 are not affected. Run the same NanoMuck installer again. If the file disappears again, look \
                 in the history of your security software. Do not turn it off.",
                folder.display()
            )
        );
    }

    #[test]
    fn a_service_windows_refuses_to_start_is_explained_in_its_words() {
        // A file that is there and is not a program.
        let folder = std::env::temp_dir().join(format!("sb-start-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let executable = folder.join("nanomuckd.exe");
        std::fs::write(&executable, "not a program").unwrap();
        let failed = start_without_token(&executable).unwrap_err();
        let _ = std::fs::remove_dir_all(&folder);
        let ServiceStart::Refused(said) = &failed else {
            panic!("{failed:?}")
        };
        assert!(!said.is_empty());
        let nowhere = unused(77);
        let log = std::path::Path::new("unused");
        let child = || ChildNow::Quitting;
        let notice = start_notice(&failed, nowhere, APP, log, SHORT, child).unwrap();
        assert_eq!(notice.title, COULD_NOT_START);
        assert_eq!(
            notice.text,
            format!(
                "Windows reported: {said}. Your projects are not affected. Close and reopen NanoMuck. If this \
                 comes back, restart the computer, then run the same installer again."
            )
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_service_is_started_with_its_log_on_and_a_child_that_ends_is_explained() {
        // cmd.exe stands in for the service: it ends with 3 only when it was told to write the log.
        let stand_in = std::path::Path::new("cmd.exe");
        let asks = "if %NANOMUCK_SERVICE_LOG%==1 (exit 3) else (exit 4)";
        let mut with_token = spawn_service(stand_in, TOKEN, &["/C".into(), asks.into()]).unwrap();
        assert_eq!(with_token.wait().unwrap().code(), Some(3));
        let mut process = service_command(stand_in)
            .args(["/C", asks])
            .spawn()
            .unwrap();
        let mut child = || match process.try_wait().unwrap() {
            Some(status) => ChildNow::Ended(status.code()),
            None => ChildNow::Running,
        };

        let nowhere = unused(77);
        let written = std::env::temp_dir().join(format!("sb-service-{}.log", std::process::id()));
        let _ = std::fs::remove_file(&written);
        let mut report = |before: LogStamp| {
            let started = ServiceStart::Started(before);
            start_notice(&started, nowhere, APP, &written, SHORT, &mut child).unwrap()
        };
        let said = "The service stopped before it was ready (exit code 3). Close and reopen NanoMuck. If \
                    this comes back, restart the computer.";
        // It may have ended before it could write anything: then no file is promised.
        let notice = report(log_stamp(&written));
        assert_eq!(
            notice.title,
            "NanoMuck's background service could not start"
        );
        assert_eq!(notice.text, said);
        // It wrote the first log there is.
        let with_details = format!("{said} Details are in {}.", written.display());
        std::fs::write(&written, "a start of last week").unwrap();
        assert_eq!(report(None).text, with_details);
        // That file is still there at the next start: it is named only when this start added to it.
        let before = log_stamp(&written);
        assert!(before.is_some());
        assert_eq!(report(before).text, said);
        let mut again = std::fs::OpenOptions::new()
            .append(true)
            .open(&written)
            .unwrap();
        again.write_all(b", and why this one stopped").unwrap();
        drop(again);
        assert_eq!(report(before).text, with_details);
        // A full file starts over: smaller than before, and still about this start.
        std::fs::write(&written, "new").unwrap();
        assert_eq!(report(before).text, with_details);
        let _ = std::fs::remove_file(&written);
    }

    #[test]
    fn a_second_window_opened_at_once_is_told_nothing_when_the_first_ones_service_answers() {
        // Both windows found the port free; this one's service ended on the port the other one took, and
        // the other one needs a moment until it answers.
        let address = unused(78);
        let first = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            let listener = TcpListener::bind(address).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(&service_of(APP));
        });
        let log = std::path::Path::new("unused");
        let ended = || ChildNow::Ended(Some(1));
        let started = ServiceStart::Started(None);
        let notice = start_notice(&started, address, APP, log, Duration::from_secs(2), ended);
        assert_eq!(notice, None);
        first.join().unwrap();

        // With another program on the port, that is the reason, not "the service stopped".
        let web = Fixture::start(|_| Some(http("HTTP/1.1 404 No", &["content-length: 0"], b"")));
        let notice = start_notice(&started, web.address, APP, log, SHORT, ended).unwrap();
        assert_eq!(notice.text, OTHER_PROGRAM_TEXT);
    }

    #[test]
    fn a_service_that_starts_and_a_window_that_closes_need_no_dialog() {
        let log = std::path::Path::new("unused");
        let started = ServiceStart::Started(None);
        let service = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = service.local_addr().unwrap();
        let running = || ChildNow::Running;
        assert_eq!(
            start_notice(&started, address, APP, log, SHORT, running),
            None
        );
        let nowhere = unused(77);
        let mut turns = 0;
        let closing = || {
            turns += 1;
            if turns < 2 {
                ChildNow::Running
            } else {
                ChildNow::Quitting
            }
        };
        assert_eq!(
            start_notice(&started, nowhere, APP, log, SHORT, closing),
            None
        );
    }

    #[test]
    fn the_report_changes_no_decision_and_never_speaks_of_tokens() {
        // Whether the shell starts its own service is still one TCP connect: whatever accepts is used.
        let ours = Fixture::start(|_| Some(service_of(APP)));
        let older = Fixture::start(|_| Some(service_of("0.4.0-alpha.5")));
        let guarded = Fixture::start(|_| Some(json_response(&format!("{MIMIC}}}"))));
        let web = Fixture::start(|_| Some(http("HTTP/1.1 200 OK", &["content-length: 0"], b"")));
        let silent = stalls_after(b"");
        for address in [
            ours.address,
            older.address,
            guarded.address,
            web.address,
            silent,
        ] {
            assert!(crate::is_listening(address));
            if let Some(notice) = port_report(address, SHORT) {
                let said = format!("{} {}", notice.title, notice.text).to_lowercase();
                assert!(
                    !said.contains("token") && !said.contains("task manager"),
                    "{said}"
                );
            }
        }
        let nowhere = unused(77);
        assert!(!crate::is_listening(nowhere));
    }

    // ---- the real service (needs the venv's nanomuckd.exe; run with `cargo test -- --ignored`) ----

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    fn venv_service() -> Option<PathBuf> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(".venv")
            .join("Scripts")
            .join("nanomuckd.exe");
        path.exists().then_some(path)
    }

    /// Stops the service's tree whatever the test does.
    struct Tree(Child);
    impl Drop for Tree {
        fn drop(&mut self) {
            kill_process_tree(&self.0);
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    #[ignore = "starts the real service from .venv; run it with: cargo test -- --ignored"]
    fn the_real_service_proves_itself_and_is_stopped_with_its_tree() {
        let Some(executable) = venv_service() else {
            eprintln!("skipped: .venv/Scripts/nanomuckd.exe does not exist");
            return;
        };
        ACTIVE.store(true, Ordering::SeqCst);

        // With a token: the open answer, and the proof that only the holder can give.
        let port = free_port();
        let address = SocketAddr::from(([127, 0, 0, 1], port));
        let token = generate_token().unwrap();
        let child = spawn_service(
            &executable,
            &token,
            &["--port".to_string(), port.to_string()],
        )
        .unwrap();
        let service = Tree(child);
        let outcome = wait_until_ours(
            address,
            &token,
            Duration::from_secs(90),
            Duration::from_millis(250),
            || None,
        )
        .unwrap();
        assert!(matches!(outcome, StartOutcome::Ours(_)), "{outcome:?}");
        let nonce = random_hex(16).unwrap();
        let listener = probe_health(address, &nonce, Duration::from_secs(5));
        let Listener::NanoMuck(answer) = &listener else {
            panic!("{listener:?}")
        };
        eprintln!("real service, with a token: {answer:?}");
        assert!(
            answer.token_required && !answer.reports_runtime,
            "the open answer reveals nothing but what it is"
        );
        assert_eq!(
            answer.version.as_deref(),
            Some(env!("CARGO_PKG_VERSION")),
            "the app and the service are one release"
        );
        assert_eq!(
            compare_versions(env!("CARGO_PKG_VERSION"), answer.version.as_deref()),
            Compatibility::Same
        );
        assert!(is_ours(&listener, &token, &nonce));
        assert!(
            !is_ours(&listener, &generate_token().unwrap(), &nonce),
            "another token cannot claim it"
        );
        assert!(
            matches!(
                decide(&listener, env!("CARGO_PKG_VERSION")),
                Verdict::Refuse(_)
            ),
            "a second window would refuse it"
        );

        // Stopping it ends the whole tree: the port is free again.
        drop(service);
        let deadline = Instant::now() + Duration::from_secs(15);
        while probe_health(address, &nonce, Duration::from_millis(300)) != Listener::Free {
            assert!(
                Instant::now() < deadline,
                "the service is still answering after its tree was stopped"
            );
            std::thread::sleep(Duration::from_millis(200));
        }

        // Without a token: the full answer, and no proof.
        let port = free_port();
        let address = SocketAddr::from(([127, 0, 0, 1], port));
        let mut plain = Command::new(&executable);
        plain
            .args(["--port", &port.to_string()])
            .env_remove(TOKEN_ENV)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let service = Tree(plain.spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(90);
        let listener = loop {
            let found = probe_health(address, &nonce, Duration::from_secs(5));
            if found != Listener::Free || Instant::now() > deadline {
                break found;
            }
            std::thread::sleep(Duration::from_millis(250));
        };
        let Listener::NanoMuck(answer) = &listener else {
            panic!("{listener:?}")
        };
        eprintln!("real service, without a token: {answer:?}");
        assert!(!answer.token_required && answer.reports_runtime && answer.proof.is_none());
        assert!(
            !is_ours(&listener, &token, &nonce),
            "a service without the token is never ours"
        );
        let message = port_in_use_message(&listener, env!("CARGO_PKG_VERSION")).unwrap();
        assert!(
            message.contains("does not use the access token"),
            "{message}"
        );
        drop(service);
    }
}
