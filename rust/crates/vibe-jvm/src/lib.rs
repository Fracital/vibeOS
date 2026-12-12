// vibe-jvm: the vibeOS Java 8 virtual machine in Rust (port of src/nt/java/*.ts).

pub mod al;
pub mod audio;
pub mod buffers;
pub mod classfile;
pub mod clock;
pub mod gc;
pub mod gl;
#[cfg(target_arch = "wasm32")]
pub mod gl_web;
#[cfg(not(target_arch = "wasm32"))]
pub mod gl_gles;
#[cfg(all(feature = "egl", not(target_arch = "wasm32")))]
pub mod egl;
pub mod heap;
pub mod interp;
pub mod jar;
pub mod jit;
pub mod jsound;
pub mod lwjgl;
#[cfg(all(feature = "jit", not(target_arch = "wasm32")))]
mod jit_cl;
pub mod natives;
#[cfg(all(feature = "pulse", not(target_arch = "wasm32")))]
pub mod pulse;
pub mod threads;
pub mod vm;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use heap::{Ref, Value, NULL};
pub use jar::{ClassPath, JarArchive};
pub use vm::{JResult, Throw, Vm, VmOptions};
