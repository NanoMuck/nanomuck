// Release builds are desktop applications, not console applications.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    nanomuck_lib::run();
}
