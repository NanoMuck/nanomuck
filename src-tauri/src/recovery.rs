//! The way back when an update does not finish or its new version does not work (checklist UPD-4,
//! docs/UPDATES.md section 9).
//!
//! Before the installer starts, a journal and a copy of the installer are written into the program's own
//! data folder. The next start reads the journal before a window or the service is started:
//!
//! * the old version starts again: the update did not finish. Offer to try again or to stay;
//! * the new version starts for the third time and its page never reached a service of the same release:
//!   offer to go back, with the installer kept from the update that brought the old version;
//! * the page of the new version reached its service: the update is finished, and its installer becomes the
//!   one that is kept for the next time.
//!
//! What it cannot do: the first version with updates was installed by hand, so there is no installer of it to
//! go back to; and a program file that was left half written cannot show a question. Both need the installer
//! by hand. Nothing here touches projects, settings or the Linux part.
//!
//! A kept installer had its signature verified by the updater when it was downloaded; its SHA-256 is compared
//! before it is started again.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::updates::{read_activity, Gate};

const JOURNAL: &str = "update.txt";
const NEXT: &str = "next-setup.exe";
const KEPT: &str = "kept-setup.exe";
const KEPT_NOTE: &str = "kept.txt";
const SKIPPED: &str = "skipped.txt";
/// So many starts of a new version may pass without its page reaching its service; the next one asks.
const QUIET_STARTS: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Journal {
    from: String,
    to: String,
    sha256: String,
    starts: u32,
    /// The person chose to go back, and the older installer was started.
    back: bool,
}

/// What the start of the program has to ask.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Question {
    NotFinished { to: String, can_retry: bool },
    NotWorking { from: String, to: String },
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Whole or not at all: written beside the file, flushed, then renamed over it.
fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let part = path.with_extension("part");
    let written = fs::File::create(&part).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(error) = written.and_then(|()| fs::rename(&part, path)) {
        let _ = fs::remove_file(&part);
        return Err(error);
    }
    Ok(())
}

fn field(text: &str, name: &str) -> Option<String> {
    text.lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn read_journal(folder: &Path) -> Option<Journal> {
    let text = fs::read_to_string(folder.join(JOURNAL)).ok()?;
    Some(Journal {
        from: field(&text, "from")?,
        to: field(&text, "to")?,
        sha256: field(&text, "sha256")?,
        starts: field(&text, "starts")?.parse().ok()?,
        back: field(&text, "back")? == "yes",
    })
}

fn write_journal(folder: &Path, journal: &Journal) -> io::Result<()> {
    let text = format!(
        "from={}\nto={}\nsha256={}\nstarts={}\nback={}\n",
        journal.from,
        journal.to,
        journal.sha256,
        journal.starts,
        if journal.back { "yes" } else { "no" }
    );
    write_whole(&folder.join(JOURNAL), text.as_bytes())
}

fn intact(path: &Path, sha256: &str) -> bool {
    fs::read(path).is_ok_and(|bytes| hash(&bytes) == sha256)
}

/// The kept installer, when it is the one of `version` and unchanged.
fn kept(folder: &Path, version: &str) -> Option<PathBuf> {
    let note = fs::read_to_string(folder.join(KEPT_NOTE)).ok()?;
    let path = folder.join(KEPT);
    (field(&note, "version")? == version && intact(&path, &field(&note, "sha256")?)).then_some(path)
}

/// The journal goes last: as long as it is there, the next start cleans up again.
fn clear(folder: &Path) {
    let _ = fs::remove_file(folder.join(NEXT));
    let _ = fs::remove_file(folder.join(JOURNAL));
}

/// Before the installer starts. An error means: do not start it.
pub fn prepare(folder: &Path, from: &str, to: &str, installer: &[u8]) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    clear(folder);
    let journal = Journal {
        from: from.to_string(),
        to: to.to_string(),
        sha256: hash(installer),
        starts: 0,
        back: false,
    };
    write_whole(&folder.join(NEXT), installer)
        .and_then(|()| write_journal(folder, &journal))
        .inspect_err(|_| clear(folder))
}

/// The installer did not start after all.
pub fn forget(folder: &Path) {
    clear(folder);
}

/// At the start of `version`, before anything else is started.
fn at_start(folder: &Path, version: &str) -> Option<Question> {
    let Some(mut journal) = read_journal(folder) else {
        clear(folder); // none, or one that cannot be read
        return None;
    };
    if version == journal.from {
        if journal.back {
            skip(folder, &journal.to);
            clear(folder);
            return None;
        }
        return Some(Question::NotFinished {
            can_retry: intact(&folder.join(NEXT), &journal.sha256),
            to: journal.to,
        });
    }
    if version != journal.to {
        clear(folder); // another version was installed by hand
        return None;
    }
    let ask = journal.starts >= QUIET_STARTS && kept(folder, &journal.from).is_some();
    journal.starts = journal.starts.saturating_add(1);
    let _ = write_journal(folder, &journal);
    ask.then_some(Question::NotWorking {
        from: journal.from,
        to: journal.to,
    })
}

/// The page of `version` runs and its service answers as the same release: the update is finished.
pub fn works(folder: &Path, version: &str) {
    let Some(journal) = read_journal(folder).filter(|journal| journal.to == version) else {
        return;
    };
    // The note goes first and comes back last, so it never describes another file.
    let _ = fs::remove_file(folder.join(KEPT_NOTE));
    if intact(&folder.join(NEXT), &journal.sha256)
        && fs::rename(folder.join(NEXT), folder.join(KEPT)).is_ok()
    {
        let note = format!("version={version}\nsha256={}\n", journal.sha256);
        let _ = write_whole(&folder.join(KEPT_NOTE), note.as_bytes());
    }
    let _ = fs::remove_file(folder.join(SKIPPED));
    clear(folder);
}

fn skip(folder: &Path, version: &str) {
    let _ = write_whole(
        &folder.join(SKIPPED),
        format!("version={version}\n").as_bytes(),
    );
}

/// Not offered again: it did not finish or did not work on this computer. The next version is.
pub fn is_skipped(folder: &Path, version: &str) -> bool {
    fs::read_to_string(folder.join(SKIPPED))
        .ok()
        .and_then(|note| field(&note, "version"))
        .is_some_and(|skipped| skipped == version)
}

// ---------------------------------------------------------------------------------- in the program

pub fn folder(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|path| path.join("updates"))
}

fn words(question: &Question, version: &str) -> (String, String, String, String) {
    match question {
        Question::NotFinished { to, can_retry: true } => (
            "The update did not finish".to_string(),
            format!("NanoMuck {to} was not installed. You still have {version}.\n\nYour projects and settings were not changed."),
            "Try again".to_string(),
            format!("Stay with {version}"),
        ),
        Question::NotFinished { to, .. } => (
            "The update did not finish".to_string(),
            format!("NanoMuck {to} was not installed. You still have {version}.\n\nYour projects and settings were not changed."),
            "OK".to_string(),
            String::new(),
        ),
        Question::NotWorking { from, to } => (
            "The new version does not start properly".to_string(),
            format!("NanoMuck {to} did not start properly the last times.\n\nYou can go back to {from}, which you had before. Your projects and settings are not changed."),
            format!("Go back to {from}"),
            format!("Keep {to}"),
        ),
    }
}

fn start_installer(path: &Path) -> io::Result<()> {
    // As the updater starts it: a progress bar, no questions, and the program starts again afterwards.
    Command::new(path)
        .args(["/P", "/UPDATE", "/R"])
        .spawn()
        .map(|_| ())
}

fn tell(app: &AppHandle, text: String, then: impl FnOnce() + Send + 'static) {
    app.dialog()
        .message(text)
        .title("NanoMuck")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| then());
}

/// Starts the installer that `question` offers. An error is a sentence for the person.
fn carry_out(folder: &Path, question: &Question) -> Result<(), String> {
    if let Gate::Busy(_) = read_activity() {
        return Err("A build or another tool is still running, so nothing was installed. NanoMuck asks again the next time it starts.".to_string());
    }
    let journal = read_journal(folder)
        .ok_or("The note about the update is gone, so nothing was installed.")?;
    let gone = "The kept installer is missing or damaged, so nothing was installed.";
    let path = match question {
        Question::NotFinished { .. } => {
            Some(folder.join(NEXT)).filter(|path| intact(path, &journal.sha256))
        }
        Question::NotWorking { from, .. } => kept(folder, from),
    }
    .ok_or(gone)?;
    if matches!(question, Question::NotWorking { .. }) {
        let going_back = Journal {
            back: true,
            ..journal
        };
        write_journal(folder, &going_back)
            .map_err(|error| format!("Nothing was installed ({error})."))?;
    }
    start_installer(&path).map_err(|error| {
        format!("The installer could not be started, so nothing changed ({error}).")
    })
}

/// Whether something has to be asked before the program starts as usual; `go_on` does that afterwards.
pub fn asks(app: &AppHandle, go_on: fn(AppHandle)) -> bool {
    let version = app.package_info().version.to_string();
    let Some(folder) = folder(app) else {
        return false;
    };
    let Some(question) = at_start(&folder, &version) else {
        return false;
    };
    ask(app, folder, question, go_on);
    true
}

fn ask(app: &AppHandle, folder: PathBuf, question: Question, go_on: fn(AppHandle)) {
    let version = app.package_info().version.to_string();
    let (title, text, yes, no) = words(&question, &version);
    let buttons = if no.is_empty() {
        MessageDialogButtons::OkCustom(yes)
    } else {
        MessageDialogButtons::OkCancelCustom(yes, no)
    };
    let handle = app.clone();
    app.dialog()
        .message(text)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(buttons)
        .show(move |agreed| {
            let offers = !matches!(
                question,
                Question::NotFinished {
                    can_retry: false,
                    ..
                }
            );
            if agreed && offers {
                match carry_out(&folder, &question) {
                    Ok(()) => handle.exit(0),
                    Err(problem) => {
                        let next = handle.clone();
                        tell(&handle, problem, move || go_on(next));
                    }
                }
                return;
            }
            // Staying with the old version: this update is not offered again by itself.
            if let Question::NotFinished { to, .. } = &question {
                skip(&folder, to);
                clear(&folder);
            }
            go_on(handle);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place(PathBuf);
    impl Place {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("nanomuck-recovery-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            Place(path)
        }
    }
    impl Drop for Place {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// 1 was brought by an update that finished; 2 is being installed.
    fn updating(name: &str) -> Place {
        let place = Place::new(name);
        prepare(&place.0, "0", "1", b"one").unwrap();
        works(&place.0, "1");
        prepare(&place.0, "1", "2", b"two").unwrap();
        place
    }

    #[test]
    fn a_program_that_was_never_updated_asks_nothing() {
        let place = Place::new("never");
        assert_eq!(at_start(&place.0, "1"), None);
        works(&place.0, "1");
        assert!(!is_skipped(&place.0, "1"));
        assert!(!place.0.exists());
    }

    #[test]
    fn an_update_that_works_leaves_its_installer_for_the_next_time() {
        let place = updating("works");
        assert_eq!(at_start(&place.0, "2"), None);
        works(&place.0, "2");
        assert_eq!(fs::read(kept(&place.0, "2").unwrap()).unwrap(), b"two");
        assert!(kept(&place.0, "1").is_none());
        assert!(!place.0.join(JOURNAL).exists() && !place.0.join(NEXT).exists());
        assert_eq!(at_start(&place.0, "2"), None);
    }

    #[test]
    fn an_update_that_did_not_finish_can_be_tried_again_only_with_the_whole_installer() {
        let place = updating("unfinished");
        let asked = |can_retry| {
            Some(Question::NotFinished {
                to: "2".into(),
                can_retry,
            })
        };
        assert_eq!(at_start(&place.0, "1"), asked(true));
        assert_eq!(
            at_start(&place.0, "1"),
            asked(true),
            "asked until it is answered"
        );
        fs::write(place.0.join(NEXT), b"tw").unwrap();
        assert_eq!(at_start(&place.0, "1"), asked(false));
    }

    #[test]
    fn a_new_version_that_never_works_offers_the_old_one_at_the_third_start() {
        let place = updating("broken");
        assert_eq!(at_start(&place.0, "2"), None);
        assert_eq!(at_start(&place.0, "2"), None);
        let offer = Some(Question::NotWorking {
            from: "1".into(),
            to: "2".into(),
        });
        assert_eq!(at_start(&place.0, "2"), offer);
        fs::write(place.0.join(KEPT), b"changed").unwrap();
        assert_eq!(
            at_start(&place.0, "2"),
            None,
            "a changed installer is never offered"
        );
    }

    #[test]
    fn the_first_update_has_nothing_to_go_back_to() {
        let place = Place::new("first");
        prepare(&place.0, "0", "1", b"one").unwrap();
        for _ in 0..5 {
            assert_eq!(at_start(&place.0, "1"), None);
        }
    }

    #[test]
    fn after_going_back_the_bad_version_is_not_offered_again() {
        let place = updating("back");
        let journal = read_journal(&place.0).unwrap();
        write_journal(
            &place.0,
            &Journal {
                back: true,
                ..journal
            },
        )
        .unwrap();
        assert_eq!(at_start(&place.0, "1"), None);
        assert!(is_skipped(&place.0, "2") && !is_skipped(&place.0, "3"));
        assert!(
            kept(&place.0, "1").is_some(),
            "still there for the next update"
        );
        prepare(&place.0, "1", "3", b"three").unwrap();
        works(&place.0, "3");
        assert!(!is_skipped(&place.0, "2"));
    }

    #[test]
    fn a_damaged_note_or_a_version_installed_by_hand_ends_the_matter() {
        let place = updating("other");
        assert_eq!(at_start(&place.0, "9"), None);
        assert!(!place.0.join(JOURNAL).exists());
        fs::write(place.0.join(JOURNAL), b"from=1\nto=").unwrap();
        assert_eq!(at_start(&place.0, "1"), None);
        assert!(!place.0.join(JOURNAL).exists());
    }

    #[test]
    fn without_room_for_the_copy_nothing_is_installed() {
        let place = Place::new("full");
        fs::write(&place.0, b"a file where the folder should be").unwrap();
        assert!(prepare(&place.0, "1", "2", b"two").is_err());
        fs::remove_file(&place.0).unwrap();
    }

    #[test]
    fn every_question_says_that_projects_are_safe() {
        for question in [
            Question::NotFinished {
                to: "2".into(),
                can_retry: true,
            },
            Question::NotFinished {
                to: "2".into(),
                can_retry: false,
            },
            Question::NotWorking {
                from: "1".into(),
                to: "2".into(),
            },
        ] {
            assert!(words(&question, "1")
                .1
                .contains("Your projects and settings"));
        }
    }
}
