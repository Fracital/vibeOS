//! vibe-kernel library: `no_std` + `alloc` NT Executive subsystems.
//!
//! Used both by the bare-metal x86_64 kernel binary (`src/main.rs`) and host-side unit tests.

#![no_std]

extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod alpc;
pub mod cc;
pub mod cm_hive;
pub mod dbgk;
pub mod direct_win32k_render;
pub mod fsrtl;
pub mod inbv_fstub;
pub mod kse_vf;
pub mod nt;
pub mod nvs_mdl;
pub mod po_etw;
pub mod rust_thread_scheduler;
pub mod se;
pub mod tm;
pub mod whea;
