//! One NanoMuck at a time. A second start brings the open window to the front, gives it the project file it
//! was started with, and ends before it shows anything.
//!
//! The first start holds a lock on a file; Windows frees it when the process ends, also after a crash. The
//! file beside it says where the first one listens (a port of this PC only) and a secret made for this
//! launch. What the port understands is two words, `show` and `open <project file>`; anything else, and
//! everything without the secret, gets no answer.
//!
//! NanoMuck always starts: only a clear "ok" from the first window ends the second start. Where the lock
//! cannot be made, or the first one gives no answer for `HAND_OVER_LIMIT`, it opens a window of its own.

use std::fs::{File, TryLockError};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use crate::{launch_trust, service, window};

/// The window listens to this; it then takes the file with `project_to_open`.
pub const OPEN_EVENT: &str = "nanomuck://open-project";
const PROJECT_ENDINGS: [&str; 2] = ["nanomuck", "sbproj"];
/// A window that closes may wait this long for its service (service.rs).
const HAND_OVER_LIMIT: Duration = Duration::from_secs(45);
const HAND_OVER_PAUSE: Duration = Duration::from_millis(500);
const READ_LIMIT: Duration = Duration::from_secs(1);
/// So long the first window may need to come to the front. It is slow while it starts, too.
const SHOW_LIMIT: Duration = Duration::from_secs(3);
const ANSWER_LIMIT: Duration = Duration::from_secs(5);
const MESSAGE_LIMIT: usize = 64 * 1024;

static HANDLE: OnceLock<AppHandle> = OnceLock::new();
static LOCK: OnceLock<File> = OnceLock::new();
/// The project file that nobody has opened yet.
static TO_OPEN: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Eq)]
enum Message {
    Show,
    Open(String),
}

// ------------------------------------------------------------------------------------- the project file

/// A full path, when it is the project file of a NanoMuck project that is there. Without `canonicalize`: it
/// gives paths that begin with `\\?\`, which the service does not expect.
fn project_file(path: &Path) -> Option<String> {
    let ending = path.extension()?.to_str()?.to_ascii_lowercase();
    if !PROJECT_ENDINGS.contains(&ending.as_str()) || !path.is_file() {
        return None;
    }
    std::path::absolute(path).ok()?.to_str().map(str::to_owned)
}

/// The first of the program's arguments that is a project file; a relative one counts from `folder`.
fn project_argument(args: impl IntoIterator<Item = String>, folder: &Path) -> Option<String> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .find_map(|arg| project_file(&folder.join(arg)))
}

/// The project file this window is to open: the one NanoMuck was started with, or the one of a second
/// start. It is given out once.
#[tauri::command]
pub fn project_to_open() -> Option<String> {
    TO_OPEN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

fn keep_to_open(project: String) {
    *TO_OPEN.lock().unwrap_or_else(PoisonError::into_inner) = Some(project);
}

// --------------------------------------------------------------------------------------- the first start

/// What a connection has to say, or nothing: the secret in the first line, the word in the second.
fn read_message(stream: &mut TcpStream, secret: &str) -> Option<Message> {
    let until = Instant::now() + READ_LIMIT;
    let (mut received, mut chunk) = (Vec::new(), [0u8; 4096]);
    while received.iter().filter(|byte| **byte == b'\n').count() < 2 {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => received.extend_from_slice(&chunk[..count]),
        }
        if received.len() > MESSAGE_LIMIT {
            return None;
        }
    }
    let text = String::from_utf8(received).ok()?;
    let mut lines = text.split('\n');
    if !launch_trust::constant_time_equal(lines.next()?.as_bytes(), secret.as_bytes()) {
        return None;
    }
    match lines.next()? {
        "show" => Some(Message::Show),
        line => project_file(Path::new(line.strip_prefix("open ")?)).map(Message::Open),
    }
}

fn listen(listener: &TcpListener, secret: &str, act: &dyn Fn(Message) -> &'static str) {
    for connection in listener.incoming() {
        let Ok(mut stream) = connection else {
            std::thread::sleep(HAND_OVER_PAUSE);
            continue;
        };
        if let Some(message) = read_message(&mut stream, secret) {
            let _ = stream.set_write_timeout(Some(READ_LIMIT));
            let _ = stream.write_all(act(message).as_bytes());
        }
    }
}

/// What the first window does with a message. "ok" only when it is in front: a window that hangs must not
/// send the second start away.
fn act(message: Message) -> &'static str {
    if service::closing() {
        return "closing";
    }
    let Some(handle) = HANDLE.get() else {
        return "wait"; // it has only just started
    };
    let (shown, seen) = mpsc::channel();
    let too_late = Arc::new(AtomicBool::new(false));
    let dropped = too_late.clone();
    let front = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if dropped.load(Ordering::SeqCst) {
            return; // the second start asks again
        }
        window::bring_to_front(&front);
        if let Message::Open(project) = message {
            keep_to_open(project);
            let _ = front.emit(OPEN_EVENT, ());
        }
        let _ = shown.send(());
    });
    if seen.recv_timeout(SHOW_LIMIT).is_ok() {
        "ok"
    } else {
        too_late.store(true, Ordering::SeqCst);
        "wait"
    }
}

// -------------------------------------------------------------------------------------- the second start

/// Give the message to the first window. Its answer, if there is one.
fn hand_over(folder: &Path, message: &Message) -> Option<String> {
    let place = std::fs::read_to_string(folder.join("instance.txt")).ok()?;
    let mut lines = place.lines();
    let port: u16 = lines.next()?.parse().ok()?;
    let secret = lines.next()?;
    allow_to_the_front(lines.next()?.parse().ok()?);
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, READ_LIMIT).ok()?;
    stream.set_write_timeout(Some(READ_LIMIT)).ok()?;
    stream.set_read_timeout(Some(ANSWER_LIMIT)).ok()?;
    let word = match message {
        Message::Show => "show".to_string(),
        Message::Open(project) => format!("open {project}"),
    };
    stream
        .write_all(format!("{secret}\n{word}\n").as_bytes())
        .ok()?;
    let mut answer = String::new();
    stream.take(16).read_to_string(&mut answer).ok()?;
    Some(answer)
}

/// Windows lets a program come to the front only when the one in front allows it: this start, which the
/// person has just asked for.
fn allow_to_the_front(process: u32) {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" {
            fn AllowSetForegroundWindow(process: u32) -> i32;
        }
        unsafe {
            AllowSetForegroundWindow(process);
        }
    }
    #[cfg(not(windows))]
    let _ = process;
}

#[derive(Debug)]
enum Start {
    /// The lock is ours as long as the file is open.
    First(File),
    /// The first window has the message.
    HandedOver,
    /// No lock is possible here, or its owner does not answer: better two windows than none.
    Unguarded,
}

fn begin(
    folder: &Path,
    message: &Message,
    limit: Duration,
    act: impl Fn(Message) -> &'static str + Send + 'static,
) -> Start {
    let until = Instant::now() + limit;
    loop {
        let _ = std::fs::create_dir_all(folder);
        let Ok(lock) = File::create(folder.join("instance.lock")) else {
            return Start::Unguarded;
        };
        match lock.try_lock() {
            Ok(()) => {
                return match open_port(folder, act) {
                    Some(()) => Start::First(lock),
                    None => Start::Unguarded,
                };
            }
            Err(TryLockError::WouldBlock) => {}
            Err(TryLockError::Error(_)) => return Start::Unguarded,
        }
        if hand_over(folder, message).as_deref() == Some("ok") {
            return Start::HandedOver;
        }
        if Instant::now() >= until {
            return Start::Unguarded;
        }
        std::thread::sleep(HAND_OVER_PAUSE);
    }
}

fn open_port(folder: &Path, act: impl Fn(Message) -> &'static str + Send + 'static) -> Option<()> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    let secret = launch_trust::random_hex(32).ok()?;
    let place = format!("{port}\n{secret}\n{}\n", std::process::id());
    std::fs::write(folder.join("instance.txt"), place).ok()?;
    std::thread::spawn(move || listen(&listener, &secret, &act));
    Some(())
}

// --------------------------------------------------------------------------------------- the whole start

/// The first thing the program does. `false`: another window has taken over, end now.
pub fn start() -> bool {
    let folder = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let args = std::env::args_os()
        .skip(1)
        .filter_map(|arg| arg.into_string().ok());
    let project = project_argument(args, &folder);
    // A window started from the source stands beside the installed program and does not replace it.
    if !cfg!(debug_assertions) {
        let message = project.clone().map_or(Message::Show, Message::Open);
        match begin(&launch_trust::data_folder(), &message, HAND_OVER_LIMIT, act) {
            Start::HandedOver => return false,
            Start::First(lock) => {
                let _ = LOCK.set(lock);
            }
            Start::Unguarded => {}
        }
    }
    if let Some(project) = project {
        keep_to_open(project);
    }
    true
}

/// From now on a message can reach the window.
pub fn ready(handle: &AppHandle) {
    let _ = HANDLE.set(handle.clone());
}

// -------------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own for one test.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!(
                "nanomuck-instance-{}-{name}",
                launch_trust::random_hex(6).unwrap()
            ));
            std::fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }

        fn file(&self, name: &str) -> String {
            let path = self.0.join(name);
            std::fs::write(&path, "{}").unwrap();
            path.to_str().unwrap().to_string()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const SHORT: Duration = Duration::from_millis(100);

    /// Say `text` to the first start as it stands in instance.txt, and give its answer.
    fn say(folder: &Folder, text: &str) -> String {
        let place = std::fs::read_to_string(folder.0.join("instance.txt")).unwrap();
        let port: u16 = place.lines().next().unwrap().parse().unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let _ = stream.write_all(text.as_bytes());
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    fn secret(folder: &Folder) -> String {
        let place = std::fs::read_to_string(folder.0.join("instance.txt")).unwrap();
        place.lines().nth(1).unwrap().to_string()
    }

    /// A first start whose window hands its messages to the test and answers as it is told.
    fn first(folder: &Folder, answer: &'static str) -> (File, mpsc::Receiver<Message>) {
        let (sent, got) = mpsc::channel();
        let start = begin(&folder.0, &Message::Show, SHORT, move |message| {
            let _ = sent.send(message);
            answer
        });
        let Start::First(lock) = start else {
            panic!("{start:?}")
        };
        (lock, got)
    }

    #[test]
    fn the_second_start_is_seen_and_the_lock_is_free_after_it() {
        let folder = Folder::new("lock");
        let (lock, got) = first(&folder, "ok");
        for _ in 0..2 {
            let second = begin(&folder.0, &Message::Show, SHORT, |_| "ok");
            assert!(matches!(second, Start::HandedOver), "{second:?}");
            assert_eq!(got.recv_timeout(READ_LIMIT), Ok(Message::Show));
        }
        drop(lock); // the program has ended
        let next = begin(&folder.0, &Message::Show, SHORT, |_| "ok");
        assert!(matches!(next, Start::First(_)), "{next:?}");
    }

    #[test]
    fn a_project_file_reaches_the_first_window() {
        let folder = Folder::new("open");
        let (_lock, got) = first(&folder, "ok");
        let project = folder.file("Zähler mit Leerzeichen.sbproj");
        let message = Message::Open(project.clone());
        let second = begin(&folder.0, &message, SHORT, |_| "ok");
        assert!(matches!(second, Start::HandedOver), "{second:?}");
        assert_eq!(got.recv_timeout(READ_LIMIT), Ok(Message::Open(project)));
    }

    #[test]
    fn only_a_clear_ok_sends_the_second_start_away() {
        for answer in ["closing", "wait", "", "okay"] {
            let folder = Folder::new("answers");
            let (_lock, _got) = first(&folder, answer);
            let second = begin(&folder.0, &Message::Show, SHORT, |_| "ok");
            assert!(matches!(second, Start::Unguarded), "{answer:?}: {second:?}");
        }
        // The lock is held, and nobody listens (any more) where the file says.
        for place in ["", "x", "1\nold\n1\n", "80"] {
            let folder = Folder::new("place");
            let (_lock, _got) = first(&folder, "ok");
            std::fs::write(folder.0.join("instance.txt"), place).unwrap();
            let second = begin(&folder.0, &Message::Show, SHORT, |_| "ok");
            assert!(matches!(second, Start::Unguarded), "{place:?}: {second:?}");
        }
    }

    #[test]
    fn a_program_that_is_closing_lets_the_second_start_wait() {
        let folder = Folder::new("closing");
        let (lock, _got) = first(&folder, "closing");
        let ends = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(900));
            drop(lock);
        });
        let began = Instant::now();
        let second = begin(&folder.0, &Message::Show, HAND_OVER_LIMIT, |_| "ok");
        assert!(matches!(second, Start::First(_)), "{second:?}");
        assert!(began.elapsed() >= Duration::from_millis(800));
        ends.join().unwrap();
    }

    #[test]
    fn where_no_lock_is_possible_the_program_still_starts() {
        let folder = Folder::new("none");
        let file = folder.file("a file where the folder should be");
        let start = begin(Path::new(&file), &Message::Show, HAND_OVER_LIMIT, |_| "ok");
        assert!(matches!(start, Start::Unguarded), "{start:?}");
    }

    #[test]
    fn a_wrong_secret_gets_no_answer_and_changes_nothing() {
        let folder = Folder::new("secret");
        let (_lock, got) = first(&folder, "ok");
        let right = secret(&folder);
        let project = folder.file("a.sbproj");
        let text = folder.file("a.txt");
        for wrong in [
            "show\n\n".to_string(),
            "\nshow\n".to_string(),
            format!("{}\nshow\n", "0".repeat(64)),
            format!("{}\nopen {project}\n", &right[..63]),
            format!("{right}\nclose\n"),
            format!("{right}\nopen {text}\n"),
            format!("{right}\nopen {project}.gone.sbproj\n"),
            "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".to_string(),
        ] {
            assert_eq!(say(&folder, &wrong), "", "{wrong:?}");
        }
        assert!(got.try_recv().is_err());
        assert_eq!(say(&folder, &format!("{right}\nshow\n")), "ok", "control");
    }

    #[test]
    fn a_message_longer_than_the_limit_or_without_an_end_is_dropped() {
        let folder = Folder::new("long");
        let (_lock, got) = first(&folder, "ok");
        let right = secret(&folder);
        let long = "x".repeat(MESSAGE_LIMIT);
        assert_eq!(say(&folder, &format!("{right}\nopen {long}\n")), "");
        let began = Instant::now();
        assert_eq!(say(&folder, &format!("{right}\nshow")), "");
        assert!(began.elapsed() < Duration::from_secs(4));
        assert!(got.try_recv().is_err());
    }

    #[test]
    fn a_project_file_among_the_arguments() {
        let folder = Folder::new("arguments");
        let find =
            |args: &[&str]| project_argument(args.iter().map(|arg| arg.to_string()), &folder.0);
        for name in ["a.nanomuck", "Größe und Maß.sbproj", "OLD.SBPROJ"] {
            let full = folder.file(name);
            assert_eq!(find(&[name]).as_deref(), Some(full.as_str()), "relative");
            assert_eq!(find(&["--flag", &full, "b.txt"]), Some(full.clone()));
        }
        folder.file("notes.txt");
        folder.file("-dash.sbproj");
        std::fs::create_dir(folder.0.join("folder.sbproj")).unwrap();
        for args in [
            &[][..],
            &[""],
            &["notes.txt"],
            &["missing.nanomuck"],
            &["folder.sbproj"],
            &["-dash.sbproj"],
            &["--project"],
            &["nanomuck"],
        ] {
            assert_eq!(find(args), None, "{args:?}");
        }
    }

    #[test]
    fn a_project_is_given_out_once() {
        keep_to_open("C:\\chips\\a.sbproj".to_string());
        assert_eq!(project_to_open().as_deref(), Some("C:\\chips\\a.sbproj"));
        assert_eq!(project_to_open(), None);
    }
}
