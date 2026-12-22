//! vibe-exe2c: real PE32 x86-32 to C99 to optimized WebAssembly lifter pipeline.

pub mod cfg;
pub mod compile;
pub mod lift;
pub mod pe_loader;
