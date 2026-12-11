// vibe-jvm: the vibeOS Java 8 virtual machine in Rust (port of src/nt/java/*.ts).

pub mod buffers;
pub mod classfile;
pub mod gl;
pub mod heap;
pub mod interp;
pub mod jar;
pub mod jit;
pub mod lwjgl;
#[cfg(all(feature = "jit", not(target_arch = "wasm32")))]
mod jit_cl;
pub mod natives;
pub mod threads;
pub mod vm;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use heap::{Ref, Value, NULL};
pub use jar::{ClassPath, JarArchive};
pub use vm::{JResult, Throw, Vm, VmOptions};
