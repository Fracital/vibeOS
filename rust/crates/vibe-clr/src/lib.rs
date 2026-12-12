// vibe-clr: the vibeOS .NET runtime in Rust. A zero-copy ECMA-335 metadata reader, the type
// system and member binding, a CIL interpreter over typed value slots with a mark-sweep
// heap, and the base class library subset of the TypeScript CLR in src/nt/clr, with the
// same observable behaviour (console output, exceptions, exit codes).

pub mod bcl;
pub mod bind;
pub mod compiler;
pub mod host;
pub mod interp;
pub mod metadata;
pub mod numeric;
pub mod objects;
pub mod opcodes;
pub mod runtime;
pub mod types;
pub mod value;

#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use host::{new_runtime, run_managed_process, split_command_line, ClrHost, ProcessOptions, ProcessResult, CLR_UNHANDLED_EXIT};
pub use runtime::Runtime;
