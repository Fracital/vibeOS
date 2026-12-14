//! Faithful C11-first -> 1:1 `#![forbid(unsafe_code)]` Rust ports of core Win32
//! binaries, shell DLLs, Notepad++, and Authentic Win 11 Edge Fluent.

#![forbid(unsafe_code)]

pub mod calc_xp_c;
pub mod cmd_xp_c;
pub mod comctl32_c;
pub mod comdlg32_c;
pub mod edge_fluent_c;
pub mod gdi32_blt_c;
pub mod mspaint_xp_c;
pub mod notepad_xp_c;
pub mod notepadpp_c;
pub mod regedit_xp_c;
pub mod shell32_c;
pub mod taskmgr_xp_c;
pub mod user32_wm_c;
