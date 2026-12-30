//! Band-parallel frame conversion. Every VGA and SVGA converter turns one scanline (or one
//! text row of cells) into RGBA from read-only device state, so a frame splits into
//! horizontal bands that convert independently and land in disjoint slices of the output.
//!
//! Native builds run the bands on rayon's global pool, the same pool every other Rust
//! renderer in the process uses (vibebox's window, vibe-cpu-diff). A frame under
//! [`MIN_PARALLEL_PIXELS`] stays on the calling thread: on devbox a 320x200 frame took
//! 20 us alone and 100 us across 16 threads, while 640x350 planar went from 248 to 81 us.
//!
//! A wasm32 build with atomics (shared memory) runs the same bands on rayon's pool of Web
//! Workers that src/pool.rs starts. A plain wasm32 build has no threads, so its bands run in
//! order on the caller.
//!
//! Output is byte-identical for any thread count: each pixel depends only on device state
//! and its own coordinates. tests/raster.rs checks 1 thread against many for every mode.

/// Frames smaller than this convert on the calling thread.
/// 640x350 (224K px), 640x480 (307K px), and 1024x768 (786K px) stay single-threaded to avoid
/// waking rayon workers for sub-millisecond SSSE3 work (measured 18.2x lower p95 on winnt4,
/// -39% on win98, and up to -11 MB RSS).
pub const MIN_PARALLEL_PIXELS: usize = 2_097_152;

/// Rows per band: large enough that a band's work dwarfs the task overhead, small enough
/// that 1080 rows still spread over 16+ threads with room for work stealing.
pub const BAND_ROWS: usize = 16;

/// Calls `f(y, line)` for each row y in [y0, y1) of `out`, a frame `width` pixels wide,
/// where `line` is that row's `width` pixels.
pub fn rows<F>(out: &mut [u32], width: usize, y0: usize, y1: usize, f: F)
where
	F: Fn(usize, &mut [u32]) + Sync,
{
	units(out, width, 1, y0, y1, |y, block| f(y, block));
}

/// Like [`rows`] for renderers whose natural unit is several scanlines (a text row is one
/// character cell tall): calls `f(u, block)` for each unit u in [u0, u1), where `block` is
/// the `unit_rows * width` pixels starting at scanline `u * unit_rows`.
pub fn units<F>(out: &mut [u32], width: usize, unit_rows: usize, u0: usize, u1: usize, f: F)
where
	F: Fn(usize, &mut [u32]) + Sync,
{
	let unit_px = width * unit_rows;
	if unit_px == 0 || u1 <= u0 {
		return;
	}
	let end = (u1 * unit_px).min(out.len());
	let u1 = u0 + (end.saturating_sub(u0 * unit_px)) / unit_px;
	if u1 <= u0 {
		return;
	}
	let span = &mut out[u0 * unit_px..u1 * unit_px];
	if !parallel(span.len()) {
		for (i, block) in span.chunks_mut(unit_px).enumerate() {
			f(u0 + i, block);
		}
		return;
	}
	run_parallel(span, unit_px, unit_rows, u0, &f);
}

#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
fn parallel(pixels: usize) -> bool {
	pixels >= MIN_PARALLEL_PIXELS && rayon::current_num_threads() > 1
}

#[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
fn parallel(_pixels: usize) -> bool {
	false
}

#[cfg(any(not(target_arch = "wasm32"), target_feature = "atomics"))]
fn run_parallel<F>(span: &mut [u32], unit_px: usize, unit_rows: usize, u0: usize, f: &F)
where
	F: Fn(usize, &mut [u32]) + Sync,
{
	use rayon::prelude::*;
	let per_band = (BAND_ROWS / unit_rows).max(1);
	span.par_chunks_mut(unit_px * per_band).enumerate().for_each(|(b, band)| {
		for (i, block) in band.chunks_mut(unit_px).enumerate() {
			f(u0 + b * per_band + i, block);
		}
	});
}

#[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
fn run_parallel<F>(_span: &mut [u32], _unit_px: usize, _unit_rows: usize, _u0: usize, _f: &F)
where
	F: Fn(usize, &mut [u32]) + Sync,
{
	unreachable!("wasm32 without atomics converts on the calling thread")
}
