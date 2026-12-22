//! The window comes back where it was, with its size, and maximised when it was maximised.
//!
//! Windows itself knows the place that a window has when it is neither minimised nor maximised, at any
//! moment. It is asked at each move, because the window is gone when the program ends. The events alone do
//! not do: while a window is maximised, its new corner is told before the library knows that it is.

use std::path::Path;
use std::sync::{Mutex, PoisonError};

use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

use crate::launch_trust;

const FILE: &str = "window.json";
/// So much of the title bar lies on one screen, or nobody could take the window and move it.
const TITLE_BAR: i64 = 40;
const TITLE_BAR_SEEN: (i64, i64) = (120, 20);
/// Windows itself counts in 16 bits here: more is no place.
const FARTHEST: i64 = 32_767;

static LAST: Mutex<Option<Place>> = Mutex::new(None);

/// The outer frame in the pixels of the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Frame {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    normal: Frame,
    maximised: bool,
}

// -------------------------------------------------------------------------------------------- the file

fn write(place: &Place) -> String {
    let Frame {
        x,
        y,
        width,
        height,
    } = place.normal;
    serde_json::json!({
        "x": x, "y": y, "width": width, "height": height, "maximised": place.maximised
    })
    .to_string()
}

fn read(text: &str) -> Option<Place> {
    let all: serde_json::Value = serde_json::from_str(text).ok()?;
    let number = |name: &str| {
        let number = all.get(name)?.as_i64()?;
        (-FARTHEST..=FARTHEST).contains(&number).then_some(number)
    };
    let normal = Frame {
        x: number("x")?,
        y: number("y")?,
        width: number("width")?,
        height: number("height")?,
    };
    (normal.width > 0 && normal.height > 0).then_some(Place {
        normal,
        maximised: all.get("maximised")?.as_bool()?,
    })
}

// ------------------------------------------------------------------------------------- a place to use

/// The place, as far as it is on the screens that are there now: none when nobody could reach the window,
/// not larger than the free part of its screen, not smaller than `smallest`.
fn usable(place: Place, screens: &[Frame], smallest: (i64, i64)) -> Option<Place> {
    let normal = place.normal;
    let seen = |screen: &&Frame| {
        let shared = |from: i64, length: i64, start: i64, size: i64| {
            (from + length).min(start + size) - from.max(start)
        };
        let width = shared(normal.x, normal.width, screen.x, screen.width);
        let height = shared(normal.y, TITLE_BAR, screen.y, screen.height);
        (width >= TITLE_BAR_SEEN.0 && height >= TITLE_BAR_SEEN.1).then_some(width)
    };
    let screen = screens
        .iter()
        .filter(|screen| seen(screen).is_some())
        .max_by_key(seen)?;
    let fit = |from: i64, length: i64, start: i64, size: i64, least: i64| {
        if length > size {
            (start, size.max(least))
        } else {
            (from, length.max(least))
        }
    };
    let (x, width) = fit(normal.x, normal.width, screen.x, screen.width, smallest.0);
    let (y, height) = fit(normal.y, normal.height, screen.y, screen.height, smallest.1);
    Some(Place {
        normal: Frame {
            x,
            y,
            width,
            height,
        },
        ..place
    })
}

/// The part of a screen without the task bar. Windows counts the place of a window from the corner of
/// this part, so wherever the bar is, it begins at the corner of the screen.
fn free(corner: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> Frame {
    Frame {
        x: corner.x.into(),
        y: corner.y.into(),
        width: size.width.into(),
        height: size.height.into(),
    }
}

/// Where the window was when the program ended, if it can go there again.
pub fn remembered(handle: &AppHandle, config: &WindowConfig) -> Option<Place> {
    let file = launch_trust::data_folder().join(FILE);
    let place = read(&std::fs::read_to_string(file).ok()?)?;
    let screens: Vec<Frame> = handle
        .available_monitors()
        .ok()?
        .iter()
        .map(|screen| free(*screen.position(), screen.work_area().size))
        .collect();
    let smallest = |size: Option<f64>| size.map_or(0, |size| size as i64);
    usable(
        place,
        &screens,
        (smallest(config.min_width), smallest(config.min_height)),
    )
}

/// Put a window that is still hidden there. The caller shows it afterwards, whatever happened here.
pub fn restore(window: &WebviewWindow, place: &Place) {
    // The size is multiplied when the window comes to a screen with another scaling. The second time it
    // is there already.
    for _ in 0..2 {
        windows::set(window, place.normal);
    }
    if place.maximised {
        let _ = window.maximize();
    }
}

// ------------------------------------------------------------------------------------- while it runs

/// What to remember. A native tool fills the whole screen: that is no place to come back to.
fn kept(last: Option<Place>, now: Option<Place>, full_screen: bool) -> Option<Place> {
    if full_screen {
        last
    } else {
        now.or(last)
    }
}

pub fn watch(window: &WebviewWindow) {
    let watched = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            let full_screen = watched.is_fullscreen().unwrap_or(true);
            let now = windows::get(&watched);
            let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
            *last = kept(*last, now, full_screen);
        }
    });
}

/// The program ends. A place that cannot be written is a window at the usual place next time.
pub fn save() {
    let last = *LAST.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(place) = last {
        save_in(&launch_trust::data_folder(), &place);
    }
}

fn save_in(folder: &Path, place: &Place) {
    let _ = std::fs::create_dir_all(folder);
    let _ = std::fs::write(folder.join(FILE), write(place));
}

// ------------------------------------------------------------------------------------- asking Windows

#[cfg(windows)]
mod windows {
    use super::{Frame, Place};
    use std::ffi::c_void;
    use tauri::WebviewWindow;

    /// WINDOWPLACEMENT of Windows.
    #[repr(C)]
    #[derive(Default)]
    struct Placement {
        length: u32,
        flags: u32,
        show: u32,
        minimised: [i32; 2],
        maximised: [i32; 2],
        normal: [i32; 4],
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowPlacement(window: *mut c_void, placement: *mut Placement) -> i32;
        fn SetWindowPlacement(window: *mut c_void, placement: *const Placement) -> i32;
    }

    const HIDDEN: u32 = 0;
    const MINIMISED: u32 = 2;
    const MAXIMISED: u32 = 3;
    const RESTORES_TO_MAXIMISED: u32 = 2;
    const LENGTH: u32 = std::mem::size_of::<Placement>() as u32;

    pub fn get(window: &WebviewWindow) -> Option<Place> {
        get_of(window.hwnd().ok()?.0)
    }

    pub fn set(window: &WebviewWindow, normal: Frame) {
        if let Ok(handle) = window.hwnd() {
            set_of(handle.0, normal);
        }
    }

    pub(super) fn get_of(window: *mut c_void) -> Option<Place> {
        let mut now = Placement {
            length: LENGTH,
            ..Placement::default()
        };
        if unsafe { GetWindowPlacement(window, &mut now) } == 0 {
            return None;
        }
        Some(place(now.show, now.flags, now.normal))
    }

    pub(super) fn place(show: u32, flags: u32, normal: [i32; 4]) -> Place {
        let [left, top, right, bottom] = normal.map(i64::from);
        Place {
            normal: Frame {
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
            },
            maximised: show == MAXIMISED
                || (show == MINIMISED && flags & RESTORES_TO_MAXIMISED != 0),
        }
    }

    pub(super) fn set_of(window: *mut c_void, normal: Frame) {
        let Frame {
            x,
            y,
            width,
            height,
        } = normal;
        let place = Placement {
            length: LENGTH,
            show: HIDDEN,
            normal: [x, y, x + width, y + height].map(|number| number as i32),
            ..Placement::default()
        };
        unsafe {
            SetWindowPlacement(window, &place);
        }
    }
}

#[cfg(not(windows))]
mod windows {
    use super::{Frame, Place};

    pub fn get(_: &tauri::WebviewWindow) -> Option<Place> {
        None
    }

    pub fn set(_: &tauri::WebviewWindow, _: Frame) {}
}

// -------------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    const SMALLEST: (i64, i64) = (820, 600);
    const SCREEN: Frame = frame(0, 0, 1920, 1080);
    const LEFT: Frame = frame(-2560, -200, 2560, 1440);

    const fn frame(x: i64, y: i64, width: i64, height: i64) -> Frame {
        Frame {
            x,
            y,
            width,
            height,
        }
    }

    const fn normal(x: i64, y: i64, width: i64, height: i64) -> Place {
        Place {
            normal: frame(x, y, width, height),
            maximised: false,
        }
    }

    #[test]
    fn a_place_on_a_screen_is_used() {
        for place in [
            normal(100, 100, 1280, 800),
            normal(-500, 60, 1280, 800), // partly outside, the title bar can be taken
            normal(1800, 1000, 1280, 800),
            normal(0, -10, 1280, 800),
            Place {
                maximised: true,
                ..normal(300, 200, 900, 700)
            },
        ] {
            assert_eq!(usable(place, &[SCREEN], SMALLEST), Some(place));
        }
    }

    #[test]
    fn a_place_on_a_screen_that_is_gone_is_not() {
        for place in [
            normal(1920, 100, 1280, 800),
            normal(1801, 100, 1280, 800), // 119 pixels
            normal(-1161, 100, 1280, 800),
            normal(100, 1061, 1280, 800),
            normal(100, -21, 1280, 800), // the title bar is above the screen
            normal(-2000, 100, 1280, 800),
        ] {
            assert_eq!(usable(place, &[SCREEN], SMALLEST), None, "{place:?}");
        }
        assert_eq!(usable(normal(0, 0, 900, 700), &[], SMALLEST), None);
    }

    #[test]
    fn a_window_larger_than_the_screen_is_cut() {
        let place = |x, y, width, height| usable(normal(x, y, width, height), &[SCREEN], SMALLEST);
        assert_eq!(place(-50, 20, 3000, 700), Some(normal(0, 20, 1920, 700)));
        assert_eq!(place(40, 50, 900, 2000), Some(normal(40, 0, 900, 1080)));
        // Smaller than the window can be, and a screen that is smaller still.
        assert_eq!(place(40, 50, 200, 100), Some(normal(40, 50, 820, 600)));
        assert_eq!(
            usable(normal(0, 0, 900, 700), &[frame(0, 0, 640, 480)], SMALLEST),
            Some(normal(0, 0, 820, 600))
        );
    }

    #[test]
    fn a_window_larger_than_the_screen_ends_above_the_task_bar() {
        let screen = free(
            PhysicalPosition::new(-1920, 0),
            PhysicalSize::new(1920, 1032),
        );
        let place = |y, width, height| usable(normal(-1920, y, width, height), &[screen], SMALLEST);
        assert_eq!(place(0, 2400, 1600), Some(normal(-1920, 0, 1920, 1032)));
        assert_eq!(place(1000, 900, 700), Some(normal(-1920, 1000, 900, 700)));
        assert_eq!(
            place(1030, 900, 700),
            None,
            "its title bar is behind the task bar"
        );
    }

    #[test]
    fn a_screen_left_of_the_main_one_has_negative_numbers() {
        let place = normal(-2400, -150, 1280, 800);
        assert_eq!(usable(place, &[SCREEN, LEFT], SMALLEST), Some(place));
        assert_eq!(usable(place, &[SCREEN], SMALLEST), None);
        // On both: it is cut to the one that shows more of it.
        let wide = normal(-1000, 10, 2500, 1300);
        let cut = usable(wide, &[LEFT, SCREEN], SMALLEST);
        assert_eq!(cut, Some(normal(0, 0, 1920, 1080)));
    }

    #[test]
    fn a_broken_file_is_ignored() {
        let place = Place {
            maximised: true,
            ..normal(-2400, -150, 1280, 800)
        };
        assert_eq!(read(&write(&place)), Some(place));
        let good = r#"{"x":1,"y":2,"width":900,"height":700,"maximised":false}"#;
        assert_eq!(read(good), Some(normal(1, 2, 900, 700)));
        for text in [
            "".to_string(),
            "{}".to_string(),
            "[1,2,900,700]".to_string(),
            good[..30].to_string(),
            good.replace("900", "NaN"),
            good.replace("900", "1e300"),
            good.replace("900", "99999999999999999999"),
            good.replace("900", "2000000000"),
            good.replace("900", "0"),
            good.replace("900", "-900"),
            good.replace("900", "\"900\""),
            good.replace("\"x\":1", "\"x\":-40000"),
            good.replace(",\"maximised\":false", ""),
        ] {
            assert_eq!(read(&text), None, "{text:?}");
        }
    }

    #[test]
    fn full_screen_is_never_remembered() {
        let (before, whole) = (normal(100, 100, 900, 700), normal(0, 0, 1920, 1080));
        assert_eq!(kept(Some(before), Some(whole), true), Some(before));
        assert_eq!(kept(None, Some(whole), true), None);
        assert_eq!(kept(Some(before), None, false), Some(before));
        assert_eq!(kept(Some(before), Some(whole), false), Some(whole));
    }

    #[test]
    fn the_place_is_written_also_when_the_folder_is_new() {
        let name = launch_trust::random_hex(6).unwrap();
        let folder = std::env::temp_dir().join(format!("nanomuck-place-{name}"));
        let place = normal(1, 2, 900, 700);
        save_in(&folder.join("new"), &place);
        let text = std::fs::read_to_string(folder.join("new").join(FILE)).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!(read(&text), Some(place));
    }

    #[cfg(windows)]
    mod of_windows {
        use super::*;
        use std::ffi::c_void;
        use std::ptr::null_mut;

        #[link(name = "user32")]
        extern "system" {
            fn CreateWindowExA(
                more_style: u32,
                class: *const u8,
                name: *const u8,
                style: u32,
                x: i32,
                y: i32,
                width: i32,
                height: i32,
                parent: *mut c_void,
                menu: *mut c_void,
                instance: *mut c_void,
                more: *mut c_void,
            ) -> *mut c_void;
            fn DestroyWindow(window: *mut c_void) -> i32;
            fn IsWindowVisible(window: *mut c_void) -> i32;
        }

        const OVERLAPPED: u32 = 0x00CF_0000;

        #[test]
        fn windows_gives_back_the_place_that_was_set() {
            let window = unsafe {
                CreateWindowExA(
                    0,
                    c"STATIC".as_ptr().cast(),
                    c"".as_ptr().cast(),
                    OVERLAPPED,
                    10,
                    10,
                    300,
                    200,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            };
            assert!(!window.is_null());
            let place = normal(120, 90, 900, 700);
            windows::set_of(window, place.normal);
            let (now, visible) = (windows::get_of(window), unsafe { IsWindowVisible(window) });
            unsafe { DestroyWindow(window) };
            assert_eq!(now, Some(place));
            assert_eq!(visible, 0, "it is shown by the caller");
            assert_eq!(windows::get_of(window), None, "gone");
        }

        #[test]
        fn a_minimised_window_comes_back_as_it_was_before() {
            let seen = |show, flags| windows::place(show, flags, [10, 20, 910, 720]);
            let plain = normal(10, 20, 900, 700);
            let maximised = Place {
                maximised: true,
                ..plain
            };
            assert_eq!(seen(1, 0), plain);
            assert_eq!(seen(2, 0), plain, "minimised");
            assert_eq!(seen(2, 2), maximised, "minimised, maximised before");
            assert_eq!(seen(3, 0), maximised);
            assert_eq!(seen(1, 2), plain, "no longer maximised");
        }
    }
}
