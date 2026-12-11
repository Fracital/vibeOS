//! vibe-cpu-diff: differential testing of the vibeOS x86 CPUs against the host processor.
//!
//! - [`reference`]: the host CPU as the oracle (ptrace single-step in a forked child).
//! - [`casegen`]: generated single-instruction cases per instruction class and mode.
//! - [`harness`]: drives src/dos/cpuDiffHarness.ts (cpu16.ts, x64.ts and their wasm JITs).
//! - [`compare`]: state comparison with undefined flags masked.
//! - [`report`]: rankings by iced-x86 Code and engine.
//! - [`probes`]: real instructions from vibe-census (probes.json in, engine-support.json out).

pub mod case;
pub mod layout;
pub mod prng;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod reference;
pub mod casegen;
pub mod compare;
pub mod harness;
pub mod inproc;
pub mod probes;
pub mod report;
