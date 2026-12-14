//! Real PE-reassembled Windows Task Manager modules (`#![forbid(unsafe_code)]`).

#![forbid(unsafe_code)]

pub mod win2k_xp;

pub use win2k_xp::{
    PerfSnapshot, ProcessEntry, RecompMenuSpec, TaskEntry, TaskMgrEvent, TaskMgrTab, UpdateSpeed,
    Win2kXpTaskMgrRecomp,
};
pub mod win10;
pub mod win11;
pub mod win7;
