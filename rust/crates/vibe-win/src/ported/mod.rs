//! Isolated 1:1 line-by-line Rust ports of Windows NT 5.1 / Win7-11 components.
//!
//! Each submodule maps 1:1 to an upstream Windows DLL or executable and carries
//! `// PORT-REF: <binary>:<file>:<symbol>` provenance tags so both `vibe-box`
//! (desktop) and `vibe-wasm` (web) share the exact same ported state machines,
//! `.rc` resources, WndProcs, and draw calls without drifting.

pub mod bash;
pub mod calc;
pub mod cli_sys_tools;
pub mod cmd;
pub mod comctl32_listview;
pub mod comctl32_treeview_bars;
pub mod control_panel;
pub mod display_personalization;
pub mod dwm_snap_anim;
pub mod edition_app_variants;
pub mod explorer;
pub mod help_support;
pub mod iexplore_edge;
pub mod inline_rename;
pub mod modern_context_menu;
pub mod mspaint;
pub mod notepad;
pub mod rounded_corners_sdf;
pub mod shell_dialogs;
pub mod start_menu_exact;
pub mod strict_hwnd_verifier;
pub mod taskmgr;
pub mod text_render;
pub mod tray_flyouts;
pub mod user_avatar;
pub mod wordpad_regedit;
