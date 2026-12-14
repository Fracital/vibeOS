//! Reassembled Windows Notepad editions (`#![forbid(unsafe_code)]`).

pub mod win2k_xp;

pub use win2k_xp::Win2kXpNotepadRecomp;
pub mod win10;
pub mod win11;
pub mod win7;
