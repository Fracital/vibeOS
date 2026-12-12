//! rayon's global thread pool, on native threads or on Web Workers. Everything in vibe-dev
//! that runs in parallel (frame and tile conversion, tile hashing, restore page copies)
//! goes through rayon, so starting this pool is all a host does to make it multi-threaded.
//!
//! Native: call nothing, or `init(n)` early to size the pool.
//!
//! wasm32: build with shared memory and `-Z build-std=panic_abort,std` on nightly:
//!
//! ```text
//! RUSTFLAGS='-C target-feature=+atomics,+bulk-memory,+mutable-globals
//!   -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--max-memory=4294967296
//!   -C link-arg=--export=__stack_pointer -C link-arg=--export=__wasm_init_tls
//!   -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align'
//! cargo +nightly build -Z build-std=panic_abort,std --target wasm32-unknown-unknown --release
//! ```
//!
//! The module then imports its memory (`env.memory`, a shared WebAssembly.Memory) and one
//! function, `env.vibe_spawn_worker(handle: u32)`, which the host crate declares and passes
//! to [`init_wasm`]. The host crate exports [`worker_entry`] and an allocator as plain
//! C-ABI functions (vibe-wasm already exports one for its other buffers). Each pool thread
//! is one Web Worker:
//!
//! 1. The page instantiates the module on the shared memory and calls the host's init,
//!    which calls `init_wasm(threads, spawn)`. rayon calls `spawn(handle)` once per
//!    thread; `handle` owns that thread's work queue.
//! 2. For each handle, JS allocates a stack (1 MiB is plenty: pool threads only convert
//!    pixels and copy pages) and a TLS block of `__tls_size` bytes aligned to `__tls_align`
//!    through the module's allocator, and posts { module, memory, handle, stackTop, tls } to
//!    a new Worker.
//! 3. The Worker instantiates the same module with the same memory (the data segments are
//!    applied only once, guarded by the module), sets `exports.__stack_pointer.value =
//!    stackTop`, calls `exports.__wasm_init_tls(tls)`, then the worker entry export with
//!    `handle`. That call runs the rayon worker loop and returns only when the pool shuts
//!    down.
//!
//! The thread that called init must not block in a way that keeps workers from starting
//! (the browser main thread cannot block at all): run the machine in a dedicated Worker.

use std::fmt;

#[derive(Debug)]
pub struct PoolError(String);

impl fmt::Display for PoolError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.0)
	}
}

impl std::error::Error for PoolError {}

/// Sizes rayon's global pool on a native host. Fails if the pool already exists (any rayon
/// call before this one creates it with one thread per core).
pub fn init(threads: usize) -> Result<(), PoolError> {
	rayon::ThreadPoolBuilder::new().num_threads(threads.max(1)).build_global().map_err(|e| PoolError(e.to_string()))
}

/// Builds rayon's global pool with `threads` workers that run wherever `spawn` puts them:
/// `spawn(handle)` must arrange for [`worker_entry`]`(handle)` to be called on a new thread
/// (a Web Worker on the same memory). Returns once every handle has been passed to `spawn`;
/// the workers start whenever their thread does.
pub fn init_with(threads: usize, spawn: impl Fn(u32) + Send + Sync + 'static) -> Result<(), PoolError> {
	rayon::ThreadPoolBuilder::new()
		.num_threads(threads.max(1))
		.spawn_handler(move |thread| {
			// the address is the handle: wasm32 pointers are 32 bits, and the box lives until
			// worker_entry takes it back on the worker
			let handle = Box::into_raw(Box::new(thread)) as usize as u32;
			spawn(handle);
			Ok(())
		})
		.build_global()
		.map_err(|e| PoolError(e.to_string()))
}

/// [`init_with`] for a C-ABI host: `spawn` is the imported JS function that starts a Worker.
pub fn init_wasm(threads: usize, spawn: extern "C" fn(u32)) -> Result<(), PoolError> {
	init_with(threads, move |h| spawn(h))
}

/// Runs one pool thread's work loop on the calling thread until the pool shuts down.
///
/// # Safety
/// `handle` must come from the `spawn` callback of [`init_with`] and be used exactly once.
pub unsafe fn worker_entry(handle: u32) {
	let thread = unsafe { Box::from_raw(handle as usize as *mut rayon::ThreadBuilder) };
	thread.run();
}

/// Threads in the global pool (1 on a wasm32 build without atomics, or before init_wasm).
pub fn threads() -> usize {
	rayon::current_num_threads()
}
