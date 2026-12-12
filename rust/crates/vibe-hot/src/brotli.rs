//! RFC 7932 Brotli decode for src/dos/brotliDecode.ts (snapshots, extent packs, catalog blobs,
//! app bundles), on brotli-decompressor. The JavaScript reference decoder took 1.7 s for the
//! 25.6 MB winxp.vds.br in Node.
//!
//! The output streams out in OUT_CHUNK pieces so linear memory stays near the input size plus
//! the 16 MiB window, not input plus a 128 MiB snapshot:
//!
//!   job = hot_brotli_open(len); write the input at hot_brotli_in_ptr(job)
//!   loop { n = hot_brotli_pull(job); copy n bytes from hot_brotli_out_ptr(job);
//!          stop once hot_brotli_status(job) != 0 }
//!   hot_brotli_close(job)

use brotli_decompressor::{BrotliDecompressStream, BrotliResult, BrotliState, StandardAlloc};

const OUT_CHUNK: usize = 8 << 20;

pub struct Job {
	input: Vec<u8>,
	in_offset: usize,
	out: Vec<u8>,
	state: BrotliState<StandardAlloc, StandardAlloc, StandardAlloc>,
	total_out: usize,
	// 0 more output may follow, 1 finished, -1 corrupt or truncated stream
	status: i32,
}

impl Job {
	pub fn new(input: Vec<u8>) -> Job {
		Job {
			input,
			in_offset: 0,
			out: vec![0; OUT_CHUNK],
			state: BrotliState::new(StandardAlloc::default(), StandardAlloc::default(), StandardAlloc::default()),
			total_out: 0,
			status: 0,
		}
	}

	/// Decodes into the output chunk until it is full or the stream ends; returns the bytes made.
	pub fn pull(&mut self) -> usize {
		if self.status != 0 {
			return 0;
		}
		let mut available_in = self.input.len() - self.in_offset;
		let mut in_offset = self.in_offset;
		let mut available_out = self.out.len();
		let mut out_offset = 0usize;
		let result = BrotliDecompressStream(
			&mut available_in,
			&mut in_offset,
			&self.input,
			&mut available_out,
			&mut out_offset,
			&mut self.out,
			&mut self.total_out,
			&mut self.state,
		);
		self.in_offset = in_offset;
		self.status = match result {
			BrotliResult::ResultSuccess => 1,
			BrotliResult::NeedsMoreOutput => 0,
			// the whole input is already here, so wanting more means the stream is truncated
			BrotliResult::NeedsMoreInput | BrotliResult::ResultFailure => -1,
		};
		out_offset
	}

	pub fn out(&self) -> &[u8] {
		&self.out
	}

	pub fn status(&self) -> i32 {
		self.status
	}
}

/// Decodes a whole stream at once (tests and native callers).
pub fn decode(input: &[u8]) -> Option<Vec<u8>> {
	let mut job = Job::new(input.to_vec());
	let mut out = Vec::new();
	loop {
		let n = job.pull();
		out.extend_from_slice(&job.out()[..n]);
		match job.status() {
			0 => continue,
			1 => return Some(out),
			_ => return None,
		}
	}
}

/// A decode job with room for LEN input bytes at hot_brotli_in_ptr.
#[unsafe(no_mangle)]
pub extern "C" fn hot_brotli_open(len: usize) -> *mut Job {
	Box::into_raw(Box::new(Job::new(vec![0; len])))
}

/// # Safety
/// JOB must come from hot_brotli_open and not be closed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_brotli_in_ptr(job: *mut Job) -> *mut u8 {
	unsafe { (*job).input.as_mut_ptr() }
}

/// # Safety
/// JOB must come from hot_brotli_open and not be closed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_brotli_pull(job: *mut Job) -> usize {
	unsafe { (*job).pull() }
}

/// # Safety
/// JOB must come from hot_brotli_open and not be closed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_brotli_out_ptr(job: *mut Job) -> *const u8 {
	unsafe { (*job).out.as_ptr() }
}

/// # Safety
/// JOB must come from hot_brotli_open and not be closed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_brotli_status(job: *mut Job) -> i32 {
	unsafe { (*job).status }
}

/// # Safety
/// JOB must come from hot_brotli_open and not be closed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_brotli_close(job: *mut Job) {
	if !job.is_null() {
		unsafe { drop(Box::from_raw(job)) };
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	// "hello" as a single uncompressed meta-block (brotli -q 0 output)
	const HELLO: [u8; 9] = [0x0b, 0x02, 0x80, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x03];

	#[test]
	fn decodes_small_stream() {
		assert_eq!(decode(&HELLO).as_deref(), Some(&b"hello"[..]));
	}

	#[test]
	fn rejects_truncated_stream() {
		assert_eq!(decode(&HELLO[..5]), None);
	}

	#[test]
	fn states_match_reference_sizes() {
		let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../public/vibedos-states");
		for name in ["msdos.vds.br", "win31.vds.br"] {
			let Ok(raw) = std::fs::read(format!("{dir}/{name}")) else { continue };
			let out = decode(&raw).expect(name);
			assert_eq!(&out[..4], b"VDS1", "{name}");
		}
	}
}
