//! The background service when a window opens and when it closes.
//!
//! The service ends itself: only it can say without a gap whether something still runs. The shell tells
//! it that the window closes (`POST /api/v1/service/end`) and does what the answer allows. The other side
//! of it is nanomuckd/service_life.py.
//!
//! NanoMuck always closes: every question here has a limit, and a service that gives no answer (it hangs,
//! it was ended, it is an older one) is left as it always was: the process the shell started is ended, and
//! nothing else. The window is gone already when the shell asks, so nobody looks at a window that hangs.

use std::net::SocketAddr;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::{launch_trust, updates};

const ASK_LIMIT: Duration = Duration::from_secs(5);
/// Longer than the 20 s after which the service ends its own process hard.
const END_LIMIT: Duration = Duration::from_secs(30);
const PAUSE: Duration = Duration::from_millis(100);

/// What happens to running work when the window closes. The window says it in `close_window`, after it
/// asked the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Work {
    Finish,
    Stop,
}

/// A window that closes without a word stops nothing.
static WORK: Mutex<Work> = Mutex::new(Work::Finish);
static CLOSING: AtomicBool = AtomicBool::new(false);

fn work_named(name: &str) -> Option<Work> {
    match name {
        "finish" => Some(Work::Finish),
        "stop" => Some(Work::Stop),
        _ => None,
    }
}

fn set_work(work: Work) {
    *WORK.lock().unwrap_or_else(PoisonError::into_inner) = work;
}

/// The window closes itself, after its questions: `work` is "finish" or "stop".
#[tauri::command]
pub fn close_window(window: tauri::WebviewWindow, work: String) -> Result<(), String> {
    set_work(work_named(&work).ok_or("Say \"finish\" or \"stop\".")?);
    window.destroy().map_err(|error| {
        set_work(Work::Finish); // the window is still there: the next close is a new question
        format!("The window could not be closed ({error})")
    })
}

/// NanoMuck is closing: nothing is started any more.
pub fn closing() -> bool {
    CLOSING.load(Ordering::SeqCst)
}

// ------------------------------------------------------------------------- the answers of the service

/// What the service says when the window closes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Answer {
    /// Nothing holds it: it ends now.
    Ending,
    /// It ends later by itself: it stops or finishes work, or another window uses it.
    Later,
    /// It was started by hand.
    NotOurs,
    /// No answer that can be read.
    Nothing,
}

fn read_answer(body: &str) -> Answer {
    match updates::json_string(body, "state").as_deref() {
        Some("ending") => Answer::Ending,
        Some("stopping" | "finishing" | "in_use") => Answer::Later,
        Some("not_ours") => Answer::NotOurs,
        _ => Answer::Nothing,
    }
}

/// What the shell does with the process that it started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum After {
    /// It ends by itself; if it does not, end it with everything that it started.
    WaitThenEnd,
    /// The old way, at once.
    EndNow,
    Leave,
}

/// Without the access token the whole service is ended only after it said that nothing holds it. With
/// the token on it must not outlive its window: nobody else has the token.
fn after(answer: Answer, token: bool) -> After {
    match answer {
        Answer::Nothing => After::EndNow,
        _ if token => After::WaitThenEnd,
        Answer::Ending => After::WaitThenEnd,
        Answer::Later | Answer::NotOurs => After::Leave,
    }
}

/// `connected`: so many windows of this program are still there and talk to the service.
fn ask_to_end(address: SocketAddr, work: Work, connected: usize, token: Option<&str>) -> Answer {
    // The token goes only to a listener that proves that it holds it already.
    if token.is_some_and(|token| !launch_trust::proves_itself(address, token)) {
        return Answer::Nothing;
    }
    let work = match work {
        Work::Finish => "finish",
        Work::Stop => "stop",
    };
    let body = format!(
        "{{\"pid\": {}, \"work\": \"{work}\", \"connected\": {connected}}}",
        std::process::id()
    );
    updates::daemon_request(
        address,
        "POST",
        "/api/v1/service/end",
        Some(&body),
        ASK_LIMIT,
    )
    .map_or(Answer::Nothing, |body| read_answer(&body))
}

// ------------------------------------------------------------------------------------ the window closes

/// Tell the service that the window is closed, and see that it ends when it says so. Once, whatever ends
/// the program.
pub fn end() {
    end_with(0);
}

/// The same while the window is still open: the installer follows at once.
pub fn end_before_update() {
    end_with(1);
}

/// The installer did not start after all: this window goes on, and needs a service again.
pub fn start_again(handle: &AppHandle) {
    CLOSING.store(false, Ordering::SeqCst);
    for window in handle.webview_windows().values() {
        let _ = window.show(); // hidden by `cleanup_before_exit`
    }
    if super::daemon_is_running() {
        return; // it failed before anything was ended
    }
    match launch_trust::own_token() {
        Some(token) => launch_trust::start_again(handle, token),
        None => launch_trust::report_start(handle, super::start_service(handle)),
    }
}

fn end_with(connected: usize) {
    if CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    let work = *WORK.lock().unwrap_or_else(PoisonError::into_inner);
    let token = launch_trust::own_token();
    let child = super::take_daemon();
    // With the token on there is nobody to ask but our own service.
    if child.is_some() || token.is_none() {
        end_service(
            launch_trust::address(),
            work,
            connected,
            token.as_deref(),
            child,
            END_LIMIT,
        );
    }
}

/// `child` is the process that this shell started, if it did. A service that somebody else started is
/// asked too, because this window used it, but nothing of it is ever ended from here.
fn end_service(
    address: SocketAddr,
    work: Work,
    connected: usize,
    token: Option<&str>,
    child: Option<Child>,
    limit: Duration,
) {
    // It must not outlive its token, so its work cannot go on.
    let work = if token.is_some() { Work::Stop } else { work };
    let answer = ask_to_end(address, work, connected, token);
    let Some(mut child) = child else { return };
    match after(answer, token.is_some()) {
        After::Leave => {}
        After::EndNow => super::end_daemon(child),
        After::WaitThenEnd => {
            if !ends_within(&mut child, limit) {
                launch_trust::kill_process_tree(&child);
                super::end_daemon(child);
            }
        }
    }
}

fn ends_within(child: &mut Child, limit: Duration) -> bool {
    let until = Instant::now() + limit;
    loop {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(PAUSE);
    }
}

// ------------------------------------------------------------------------------------- a window opens

/// What to do about a service that was there before this window.
#[derive(Debug, PartialEq, Eq)]
enum Join {
    /// It knows this window now, or it is one that does not ask for it (an older one, another program).
    Use,
    /// It ends, or it has just ended: this window needs a service of its own.
    StartOwn,
}

fn join_service(address: SocketAddr, limit: Duration) -> Join {
    let body = format!("{{\"pid\": {}}}", std::process::id());
    let answer = updates::daemon_request(
        address,
        "POST",
        "/api/v1/service/window",
        Some(&body),
        ASK_LIMIT,
    );
    let ending = match answer {
        Ok(body) => updates::json_string(&body, "state").as_deref() == Some("ending"),
        Err(_) => false,
    };
    let until = Instant::now() + limit;
    while super::is_listening(address) {
        if !ending || Instant::now() >= until {
            return Join::Use;
        }
        std::thread::sleep(PAUSE);
    }
    Join::StartOwn
}

/// The port is taken when the window opens: most often by the service of a window that closed a moment ago
/// or that still finishes a build. Tell it that a window is here. On a thread: the window opens at once.
pub fn join(handle: &AppHandle) {
    let handle = handle.clone();
    std::thread::spawn(move || {
        if join_service(launch_trust::address(), END_LIMIT) == Join::StartOwn && !closing() {
            launch_trust::report_start(&handle, super::start_service(&handle));
            if closing() {
                super::stop_daemon(); // the window was closed while it started
            }
        }
    });
}

// -------------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// A service that gives one answer to each question, and hands the questions to the test.
    fn service(answers: Vec<String>) -> (SocketAddr, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (asked, questions) = mpsc::channel();
        std::thread::spawn(move || {
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
                let (mut received, mut chunk) = (Vec::new(), [0u8; 4096]);
                while let Ok(count) = stream.read(&mut chunk) {
                    received.extend_from_slice(&chunk[..count]);
                    if count == 0 || received.ends_with(b"}") {
                        break;
                    }
                }
                let _ = asked.send(String::from_utf8(received).unwrap());
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (address, questions)
    }

    fn says(state: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n\
             {{\"state\":\"{state}\",\"running\":[\"Blinker: a run called \\\"state\\\" is running\"]}}"
        )
    }

    /// A process that lives until it is ended.
    fn sleeper() -> Child {
        let mut command = if cfg!(windows) {
            let mut command = Command::new("ping");
            command.args(["-n", "300", "127.0.0.1"]);
            command
        } else {
            let mut command = Command::new("sleep");
            command.arg("300");
            command
        };
        command.stdout(Stdio::null()).spawn().unwrap()
    }

    fn lives(process: u32) -> bool {
        let list = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {process}"), "/NH"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&list.stdout).contains(&process.to_string())
    }

    fn end_a_process(pid: u32) {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[test]
    fn only_finish_and_stop_are_accepted() {
        assert_eq!(work_named("finish"), Some(Work::Finish));
        assert_eq!(work_named("stop"), Some(Work::Stop));
        for other in ["", "Finish", "stop ", "kill", "true"] {
            assert_eq!(work_named(other), None, "{other:?}");
        }
        assert_eq!(*WORK.lock().unwrap(), Work::Finish, "no word stops nothing");
    }

    #[test]
    fn the_answer_decides_what_happens_to_the_service() {
        for (state, without_token) in [
            ("ending", After::WaitThenEnd),
            ("stopping", After::Leave),
            ("finishing", After::Leave),
            ("in_use", After::Leave),
            ("not_ours", After::Leave),
        ] {
            let body = format!("{{\"state\":\"{state}\",\"running\":[]}}");
            assert_eq!(after(read_answer(&body), false), without_token, "{state}");
            // Nobody else has its token, so it never outlives the window.
            assert_eq!(
                after(read_answer(&body), true),
                After::WaitThenEnd,
                "{state}"
            );
        }
    }

    #[test]
    fn an_answer_that_cannot_be_read_means_the_old_way() {
        for body in [
            "",
            "{}",
            "[]",
            "{\"state\":\"\"}",
            "{\"state\":7}",
            "{\"state\":\"gone\"}",
        ] {
            assert_eq!(read_answer(body), Answer::Nothing, "{body}");
        }
        assert_eq!(after(Answer::Nothing, false), After::EndNow);
        assert_eq!(after(Answer::Nothing, true), After::EndNow);
    }

    #[test]
    fn the_question_says_who_closes_and_what_the_person_chose() {
        for (work, word) in [(Work::Finish, "finish"), (Work::Stop, "stop")] {
            let (address, questions) = service(vec![says("finishing")]);
            assert_eq!(ask_to_end(address, work, 1, None), Answer::Later);
            let asked = questions.recv().unwrap();
            assert!(
                asked.starts_with("POST /api/v1/service/end HTTP/1.0\r\n"),
                "{asked}"
            );
            let body = format!(
                "{{\"pid\": {}, \"work\": \"{word}\", \"connected\": 1}}",
                std::process::id()
            );
            assert!(asked.ends_with(&format!("\r\n\r\n{body}")), "{asked}");
            assert!(!asked.contains("Origin"), "{asked}");
        }
    }

    #[test]
    fn a_token_is_never_sent_to_a_listener_that_does_not_prove_itself() {
        let health = "HTTP/1.1 200 OK\r\n\r\n{\"service\":\"nanomuckd\",\"version\":\"0.5.0\",\
                      \"tokenRequired\":true,\"proof\":\"00\"}";
        let (address, questions) = service(vec![health.to_string(), says("ending")]);
        assert_eq!(
            ask_to_end(address, Work::Stop, 0, Some(TOKEN)),
            Answer::Nothing
        );
        let asked = questions.recv().unwrap();
        assert!(asked.starts_with("GET /api/v1/health?nonce="), "{asked}");
        assert!(!asked.contains(TOKEN), "{asked}");
        assert!(questions.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    #[cfg(windows)]
    fn a_service_that_works_on_is_not_ended() {
        for state in ["finishing", "stopping", "in_use", "not_ours"] {
            let child = sleeper();
            let pid = child.id();
            let (address, _questions) = service(vec![says(state)]);
            end_service(
                address,
                Work::Finish,
                0,
                None,
                Some(child),
                Duration::from_millis(200),
            );
            assert!(lives(pid), "{state}");
            end_a_process(pid);
        }
    }

    #[test]
    #[cfg(windows)]
    fn a_service_that_does_not_end_as_it_said_is_ended_after_the_limit() {
        let child = sleeper();
        let pid = child.id();
        let (address, _questions) = service(vec![says("ending")]);
        let began = Instant::now();
        end_service(
            address,
            Work::Finish,
            0,
            None,
            Some(child),
            Duration::from_millis(700),
        );
        assert!(began.elapsed() >= Duration::from_millis(700));
        assert!(!lives(pid));
    }

    #[test]
    #[cfg(windows)]
    fn closing_never_waits_for_a_service_that_is_silent_gone_or_older() {
        // Accepts, and never says a word.
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        // The port of nobody.
        let gone = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        // rc.5 and older do not know the question.
        let (older, _questions) =
            service(vec!["HTTP/1.1 405 Method Not Allowed\r\n\r\n{}".to_string()]);
        for address in [silent.local_addr().unwrap(), gone, older] {
            let child = sleeper();
            let pid = child.id();
            let began = Instant::now();
            end_service(address, Work::Finish, 0, None, Some(child), END_LIMIT);
            assert!(
                began.elapsed() < Duration::from_secs(12),
                "{:?}",
                began.elapsed()
            );
            assert!(
                !lives(pid),
                "the old way: the process that was started is ended"
            );
        }
    }

    #[test]
    fn a_service_of_somebody_else_is_only_asked() {
        let (address, questions) = service(vec![says("ending")]);
        let began = Instant::now();
        end_service(address, Work::Finish, 0, None, None, END_LIMIT);
        assert!(questions.recv().is_ok());
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_window_joins_a_service_that_stays_and_waits_for_one_that_ends() {
        let limit = Duration::from_secs(20);
        let older = "HTTP/1.1 404 Not Found\r\n\r\n{}".to_string();
        for answer in [says("running"), older] {
            // Stays open behind the answer: `service` ends its listener with its last answer.
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let thread = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.read(&mut [0u8; 4096]);
                let _ = stream.write_all(answer.as_bytes());
                drop(stream);
                listener
            });
            assert_eq!(join_service(address, limit), Join::Use);
            drop(thread.join().unwrap());
        }
        // It says that it ends, and lets go of the port a moment later.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0u8; 4096]);
            let _ = stream.write_all(says("ending").as_bytes());
            drop(stream);
            std::thread::sleep(Duration::from_millis(600));
            drop(listener);
        });
        let began = Instant::now();
        assert_eq!(join_service(address, limit), Join::StartOwn);
        assert!(began.elapsed() >= Duration::from_millis(500));
        // It ended before it could be asked.
        assert_eq!(join_service(address, limit), Join::StartOwn);
    }

    /// The service of this source, started as the shell starts it (python.exe of a virtual environment is
    /// a launcher with a child, like the packed service).
    #[test]
    #[ignore = "starts the real service from .venv; run it with: cargo test -- --ignored"]
    #[cfg(windows)]
    fn an_idle_service_ends_and_leaves_no_process() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let python = root.join(".venv").join("Scripts").join("python.exe");
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let address = SocketAddr::from(([127, 0, 0, 1], port));
        let mut command = launch_trust::service_command(&python);
        if std::env::var_os("PYTHONPATH").is_none() {
            command.env("PYTHONPATH", root.join("daemon"));
        }
        let child = command
            .args(["-m", "nanomuckd", "--port", &port.to_string()])
            .current_dir(&root)
            .spawn()
            .unwrap();
        let pid = child.id();
        let until = Instant::now() + Duration::from_secs(90);
        while !crate::is_listening(address) {
            assert!(Instant::now() < until, "the service did not start");
            std::thread::sleep(PAUSE);
        }
        assert_eq!(join_service(address, END_LIMIT), Join::Use);
        let began = Instant::now();
        end_service(address, Work::Finish, 0, None, Some(child), END_LIMIT);
        assert!(
            began.elapsed() < Duration::from_secs(20),
            "{:?}",
            began.elapsed()
        );
        assert!(!lives(pid));
        assert!(
            !crate::is_listening(address),
            "the service itself is gone too"
        );
    }
}
