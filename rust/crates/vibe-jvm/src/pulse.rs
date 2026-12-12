// PulseAudio playback sink (libpulse-simple; PipeWire serves the same API) for native hosts.
// pa_simple_write blocks while the server buffer is full, which paces the mixer in real time.

use std::ffi::{c_char, c_int, c_void, CString};

use crate::audio::AudioSink;

#[repr(C)]
struct SampleSpec {
	format: c_int,
	rate: u32,
	channels: u8,
}

#[link(name = "pulse-simple")]
unsafe extern "C" {
	fn pa_simple_new(
		server: *const c_char,
		name: *const c_char,
		dir: c_int,
		dev: *const c_char,
		stream: *const c_char,
		ss: *const SampleSpec,
		map: *const c_void,
		attr: *const c_void,
		error: *mut c_int,
	) -> *mut c_void;
	fn pa_simple_write(s: *mut c_void, data: *const c_void, bytes: usize, error: *mut c_int) -> c_int;
	fn pa_simple_free(s: *mut c_void);
}

const PA_STREAM_PLAYBACK: c_int = 1;
const PA_SAMPLE_FLOAT32LE: c_int = 5;

pub struct PulseSink {
	s: *mut c_void,
}

impl PulseSink {
	pub fn open(app: &str, rate: u32) -> Result<PulseSink, String> {
		let name = CString::new(app).unwrap();
		let stream = CString::new("Java audio").unwrap();
		let ss = SampleSpec { format: PA_SAMPLE_FLOAT32LE, rate, channels: 2 };
		let mut err = 0;
		// SAFETY: all pointers are valid for the call; NULL selects defaults
		let s = unsafe {
			pa_simple_new(std::ptr::null(), name.as_ptr(), PA_STREAM_PLAYBACK, std::ptr::null(), stream.as_ptr(), &ss, std::ptr::null(), std::ptr::null(), &mut err)
		};
		if s.is_null() {
			return Err(format!("pa_simple_new failed (pulse error {err})"));
		}
		Ok(PulseSink { s })
	}
}

impl AudioSink for PulseSink {
	fn write(&mut self, samples: &[f32]) {
		let mut err = 0;
		// SAFETY: samples is a valid slice for the byte length passed
		unsafe {
			pa_simple_write(self.s, samples.as_ptr() as *const c_void, samples.len() * 4, &mut err);
		}
	}
}

impl Drop for PulseSink {
	fn drop(&mut self) {
		// SAFETY: s came from pa_simple_new and is freed once
		unsafe { pa_simple_free(self.s) }
	}
}
