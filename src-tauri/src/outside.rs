//! What the window reaches outside itself: a web page in the person's own browser, and the files that the
//! page saves with a download.
//!
//! A page is opened only when its host is in `app/src/ide/webHosts.json`, the one list for the window and
//! the shell. A project is somebody else's work: its texts must not send people anywhere with one click.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{Emitter, Url, Webview, Wry};

/// The window hears this when a file is saved: `{number, name, folder, ok}`.
const SAVED_EVENT: &str = "nanomuck://saved";
const WEB_HOSTS: &str = include_str!("../../app/src/ide/webHosts.json");
const ADDRESS_LIMIT: usize = 2048;
const SAVED_LIMIT: usize = 20;

static SAVED: Mutex<SavedFiles> = Mutex::new(SavedFiles::new());
/// The page tells about saved files itself. Until it has said so the shell does, in a plain box: a file
/// is never saved without a word.
static PAGE_TELLS: AtomicBool = AtomicBool::new(false);

// ------------------------------------------------------------------------------------------- web pages

fn web_hosts() -> Vec<String> {
    serde_json::from_str(WEB_HOSTS).unwrap_or_default()
}

/// The address, when it may be opened: https, a host of the list, and nothing that could make another
/// place look like it.
fn web_address(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    let plain = url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.as_str().len() <= ADDRESS_LIMIT;
    let host = url.host_str()?;
    (plain && web_hosts().iter().any(|known| known == host)).then_some(url)
}

/// A program of Windows by its full path, so that no file of that name in the current folder is started.
fn windows_program(name: &str) -> PathBuf {
    std::env::var_os("SystemRoot")
        .map_or_else(|| PathBuf::from("C:\\Windows"), PathBuf::from)
        .join(name)
}

/// Open a page in the person's own browser. No shell reads the address, and it is the text that the
/// parser wrote, not the one of the page.
#[tauri::command]
pub fn open_web(address: String) -> Result<(), String> {
    let url = web_address(&address).ok_or("This address is not opened from here.")?;
    Command::new(windows_program("System32\\rundll32.exe"))
        .arg("url.dll,FileProtocolHandler")
        .arg(url.as_str())
        .spawn()
        .map(drop)
        .map_err(|_| "The browser did not open.".to_string())
}

/// A link of the page that asks for a new window: the browser gets it, NanoMuck never.
pub fn new_window(url: &Url) -> NewWindowResponse<Wry> {
    let _ = open_web(url.to_string());
    NewWindowResponse::Deny
}

// ----------------------------------------------------------------------------------------- saved files

struct Saved {
    number: u64,
    path: PathBuf,
}

/// The last files that the page has saved, so that `show_saved` needs no path from the page.
struct SavedFiles {
    count: u64,
    done: Vec<Saved>,
    /// Address and place of the downloads that still run.
    running: Vec<(String, PathBuf)>,
}

impl SavedFiles {
    const fn new() -> Self {
        Self {
            count: 0,
            done: Vec::new(),
            running: Vec::new(),
        }
    }

    /// Where the file goes: `path`, or the first free name after it ("a (1).zip"). The browser part writes
    /// over a file that is there when the shell names the place.
    fn begin(&mut self, address: &str, path: &Path, exists: impl Fn(&Path) -> bool) -> PathBuf {
        let taken = |place: &Path| exists(place) || self.running.iter().any(|(_, at)| at == place);
        let part = |text: Option<&std::ffi::OsStr>| {
            text.unwrap_or_default().to_string_lossy().into_owned()
        };
        let (stem, ending) = (part(path.file_stem()), part(path.extension()));
        let ending = if ending.is_empty() {
            ending
        } else {
            format!(".{ending}")
        };
        let place = std::iter::once(path.to_path_buf())
            .chain((1..).map(|n| path.with_file_name(format!("{stem} ({n}){ending}"))))
            .find(|place| !taken(place))
            .unwrap_or_else(|| path.to_path_buf());
        self.running.push((address.to_string(), place.clone()));
        place
    }

    /// The number of the file, and where it is: `path`, or the place that was named for it when it failed.
    fn end(&mut self, address: &str, path: Option<PathBuf>) -> Option<(u64, PathBuf)> {
        let running = self.running.iter().position(|(at, _)| at == address);
        let named = running.map(|index| self.running.remove(index).1);
        let failed = path.is_none();
        let path = path.or(named)?;
        self.count += 1;
        if !failed {
            self.done.push(Saved {
                number: self.count,
                path: path.clone(),
            });
            let old = self.done.len().saturating_sub(SAVED_LIMIT);
            self.done.drain(..old);
        }
        Some((self.count, path))
    }

    fn path(&self, number: u64) -> Option<&Path> {
        let file = self.done.iter().find(|file| file.number == number)?;
        Some(&file.path)
    }
}

/// The name of a file and of its folder, for a sentence: ("a.zip", "Downloads").
fn name_and_folder(path: &Path) -> (String, String) {
    let last = |path: &Path| {
        path.file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned()
    };
    (last(path), path.parent().map(last).unwrap_or_default())
}

/// What the page saves. Without this the browser part shows a box of its own that names no place.
pub fn download(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let files = || SAVED.lock().unwrap_or_else(PoisonError::into_inner);
    match event {
        DownloadEvent::Requested { url, destination } => {
            *destination = files().begin(url.as_str(), destination, Path::exists);
        }
        DownloadEvent::Finished { url, path, success } => {
            let ended = files().end(url.as_str(), path.filter(|_| success));
            if let Some((number, path)) = ended {
                let (name, folder) = name_and_folder(&path);
                tell(&webview, number, &name, &folder, success);
            }
        }
        _ => {}
    }
    true
}

fn tell(webview: &Webview, number: u64, name: &str, folder: &str, ok: bool) {
    if PAGE_TELLS.load(Ordering::SeqCst) {
        let saved =
            serde_json::json!({ "number": number, "name": name, "folder": folder, "ok": ok });
        let _ = webview.emit(SAVED_EVENT, saved);
        return;
    }
    let words = if ok {
        format!("Saved {name} in {folder}.")
    } else {
        format!("{name} could not be saved. Try again.")
    };
    let _ = webview.eval(format!("alert({})", serde_json::Value::from(words)));
}

/// The page says that it listens to `nanomuck://saved` and tells the person itself.
#[tauri::command]
pub fn page_tells_saved() {
    PAGE_TELLS.store(true, Ordering::SeqCst);
}

/// Mark a file that the page has saved in the Explorer. `/select` only marks: nothing is opened.
#[tauri::command]
pub fn show_saved(number: u64) -> Result<(), String> {
    let path = SAVED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .path(number)
        .map(Path::to_path_buf)
        .filter(|path| path.is_file())
        .ok_or(GONE)?;
    explore(&select_argument(&path))
}

/// Mark a file of a project in the Explorer, or open its folder there. The path is the one of the
/// background service, which has checked that it lies in a project (projects/location.py): the page
/// only names the project and the file.
#[tauri::command(async)]
pub fn show_in_folder(root: String, path: String) -> Result<(), String> {
    let answer = crate::updates::daemon_get(&location_request(&root, &path))
        .map_err(|_| "NanoMuck cannot show this place.")?;
    explore(&place_argument(&located(&answer).ok_or(GONE)?))
}

const GONE: &str = "This file is not there any more.";

fn location_request(root: &str, path: &str) -> String {
    let asked = Url::parse_with_params(
        "http://127.0.0.1/api/v1/projects/location",
        [("root", root), ("path", path)],
    );
    asked.map_or_else(
        |_| String::new(),
        |url| format!("{}?{}", url.path(), url.query().unwrap_or_default()),
    )
}

fn located(answer: &str) -> Option<PathBuf> {
    let answer: serde_json::Value = serde_json::from_str(answer).ok()?;
    let found = answer.get("found")?.as_bool()?;
    found.then_some(PathBuf::from(answer.get("path")?.as_str()?))
}

/// Only a folder is opened. Everything else is marked: with its path alone the Explorer would START it.
fn place_argument(path: &Path) -> String {
    if path.is_dir() {
        format!("\"{}\"", path.display())
    } else {
        select_argument(path)
    }
}

fn explore(argument: &str) -> Result<(), String> {
    let mut explorer = Command::new(windows_program("explorer.exe"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        explorer.raw_arg(argument);
    }
    #[cfg(not(windows))]
    explorer.arg(argument);
    explorer
        .spawn()
        .map(drop) // it answers 1 also when all is well
        .map_err(|_| "The Explorer did not open.".to_string())
}

/// A name in Windows holds no quotation mark, so the quotes cannot end early.
fn select_argument(path: &Path) -> String {
    format!("/select,\"{}\"", path.display())
}

// -------------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_only_marked_never_started() {
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        let file = here.join("Cargo.toml");
        assert_eq!(
            place_argument(&file),
            format!("/select,\"{}\"", file.display())
        );
        assert_eq!(place_argument(here), format!("\"{}\"", here.display()));
        let gone = here.join("gone.exe");
        assert!(place_argument(&gone).starts_with("/select,"));
    }

    #[test]
    fn the_service_names_the_place_and_the_page_does_not() {
        assert_eq!(
            location_request("C:\\chips\\a & b", "out/ä#1.gds"),
            "/api/v1/projects/location?root=C%3A%5Cchips%5Ca+%26+b&path=out%2F%C3%A4%231.gds"
        );
        let place = located(r#"{"path":"C:\\chips\\a.gds","found":true}"#);
        assert_eq!(place, Some(PathBuf::from("C:\\chips\\a.gds")));
        for answer in [
            r#"{"path":"C:\\chips\\a.gds","found":false}"#,
            r#"{"path":null,"found":true}"#,
            r#"{"path":"C:\\a"}"#,
            "",
        ] {
            assert_eq!(located(answer), None, "{answer}");
        }
    }

    #[test]
    fn only_the_pages_of_the_list_are_opened() {
        for (text, address) in [
            ("https://github.com", "https://github.com/"),
            ("HTTPS://GitHub.COM/a/B", "https://github.com/a/B"),
            ("https://github.com:443/a", "https://github.com/a"),
            (
                "https://www.klayout.de/a b\"c'd?x=\"1 2\"&y=%25",
                "https://www.klayout.de/a%20b%22c'd?x=%221%202%22&y=%25",
            ),
            (
                "https://www.nand2tetris.org/project01#x \"y",
                "https://www.nand2tetris.org/project01#x%20%22y",
            ),
        ] {
            let url = web_address(text).map(|url| url.to_string());
            assert_eq!(url.as_deref(), Some(address), "{text}");
        }
        for text in [
            "",
            "github.com",
            "http://github.com/",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,x",
            "ms-settings:",
            "\\\\server\\share\\a.exe",
            "C:\\Windows\\System32\\calc.exe",
            "https://github.com.evil.example/",
            "https://evilgithub.com/",
            "https://gist.github.com/",
            "https://github.com./",
            "https://github.com@evil.example/",
            "https://a@github.com/",
            "https://a:b@github.com/",
            "https://github.com:444/",
            "https://evil.example/https://github.com/",
            "https://evil.example\\@github.com/",
            "https://127.0.0.1/",
            "https://api.openai.com/v1/chat/completions",
        ] {
            assert_eq!(web_address(text), None, "{text}");
        }
        let long = format!("https://github.com/{}", "x".repeat(ADDRESS_LIMIT));
        assert_eq!(web_address(&long), None);
    }

    #[test]
    fn the_list_has_no_empty_and_no_doubled_host() {
        let hosts = web_hosts();
        assert!(hosts.len() > 10, "{hosts:?}");
        for (index, host) in hosts.iter().enumerate() {
            // Written as the parser writes it, or it would never match.
            let url = Url::parse(&format!("https://{host}/")).unwrap();
            assert_eq!(url.host_str(), Some(host.as_str()));
            assert!(host.contains('.') && !host.contains('*'), "{host}");
            assert!(!hosts[..index].contains(host), "{host} stands there twice");
        }
    }

    fn done(files: &mut SavedFiles, path: &str) -> u64 {
        files.begin("blob:1", Path::new(path), |_| false);
        files.end("blob:1", Some(path.into())).unwrap().0
    }

    #[test]
    fn only_the_last_twenty_saved_files_are_kept() {
        let mut files = SavedFiles::new();
        for index in 1..=25 {
            assert_eq!(done(&mut files, &format!("C:\\d\\{index}.zip")), index);
        }
        assert_eq!(files.done.len(), SAVED_LIMIT);
        assert_eq!(files.path(5), None);
        assert_eq!(files.path(6), Some(Path::new("C:\\d\\6.zip")));
        assert_eq!(files.path(25), Some(Path::new("C:\\d\\25.zip")));
        assert_eq!(files.path(26), None);
        assert!(files.running.is_empty());
    }

    #[test]
    fn a_file_that_is_there_is_not_written_over() {
        let there = [
            "C:\\d\\work.zip",
            "C:\\d\\work (1).zip",
            "C:\\d\\notes",
            "C:\\d\\a.tar.gz",
        ];
        let exists = |path: &Path| there.iter().any(|name| path == Path::new(name));
        for (wanted, place) in [
            ("C:\\d\\new.zip", "C:\\d\\new.zip"),
            ("C:\\d\\work.zip", "C:\\d\\work (2).zip"),
            ("C:\\d\\notes", "C:\\d\\notes (1)"),
            ("C:\\d\\a.tar.gz", "C:\\d\\a.tar (1).gz"),
        ] {
            let mut files = SavedFiles::new();
            let begun = files.begin("blob:1", Path::new(wanted), exists);
            assert_eq!(begun, Path::new(place));
            // A second one, while the first is still written and not to be seen yet.
            let other = files.begin("blob:2", Path::new(wanted), exists);
            assert_ne!(other, begun);
            assert!(!exists(&other));
        }
    }

    #[test]
    fn a_file_that_could_not_be_saved_has_its_name_and_no_place_to_show() {
        let mut files = SavedFiles::new();
        files.begin("blob:1", Path::new("C:\\d\\a.zip"), |_| false);
        files.begin("blob:2", Path::new("C:\\d\\b.zip"), |_| false);
        let (number, path) = files.end("blob:2", None).unwrap();
        assert_eq!(path, Path::new("C:\\d\\b.zip"));
        assert_eq!(files.path(number), None);
        assert_eq!(files.running.len(), 1);
        assert!(files.end("blob:3", None).is_none(), "nothing is known");
    }

    #[cfg(windows)]
    #[test]
    fn the_words_for_a_saved_file() {
        for (path, name, folder) in [
            ("D:\\a\\Downloads\\x y.zip", "x y.zip", "Downloads"),
            ("D:\\x.zip", "x.zip", "D:\\"),
        ] {
            let words = (name.to_string(), folder.to_string());
            assert_eq!(name_and_folder(Path::new(path)), words);
        }
        assert_eq!(
            select_argument(Path::new("C:\\a, b\\x y.zip")),
            "/select,\"C:\\a, b\\x y.zip\""
        );
    }

    #[test]
    fn an_unknown_number_shows_nothing_and_an_unknown_page_opens_nothing() {
        assert_eq!(
            show_saved(u64::MAX),
            Err("This file is not there any more.".to_string())
        );
        assert_eq!(
            open_web("https://evil.example/".to_string()),
            Err("This address is not opened from here.".to_string())
        );
    }
}
