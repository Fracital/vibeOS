//! vibe-kernel library: `no_std` + `alloc` NT Executive subsystems.
//!
//! Used both by the bare-metal x86_64 kernel binary (`src/main.rs`) and host-side unit tests.

#![no_std]

extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod nt;
