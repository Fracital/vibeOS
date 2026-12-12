// OpenAL 1.1 state (buffers, sources, listener) and the software mixer behind both the LWJGL
// OpenAL natives and javax.sound.sampled. Port of src/nt/java/javaAudio.ts, kept in step with
// it: a pump renders the frames due on the wall clock since the previous pump into stereo f32
// and hands them to an AudioSink (a device, a WAV file, or the browser host on wasm32).
// Source state and processed-buffer counts come from this timeline, so paulscode's
// StreamThread refills its queue in step with playback.

use std::collections::HashMap;
use std::sync::Arc;

pub const AL_NONE: i32 = 0;
pub const AL_SOURCE_RELATIVE: i32 = 0x202;
pub const AL_CONE_INNER_ANGLE: i32 = 0x1001;
pub const AL_CONE_OUTER_ANGLE: i32 = 0x1002;
pub const AL_PITCH: i32 = 0x1003;
pub const AL_POSITION: i32 = 0x1004;
pub const AL_DIRECTION: i32 = 0x1005;
pub const AL_VELOCITY: i32 = 0x1006;
pub const AL_LOOPING: i32 = 0x1007;
pub const AL_BUFFER: i32 = 0x1009;
pub const AL_GAIN: i32 = 0x100a;
pub const AL_MIN_GAIN: i32 = 0x100d;
pub const AL_MAX_GAIN: i32 = 0x100e;
pub const AL_ORIENTATION: i32 = 0x100f;
pub const AL_SOURCE_STATE: i32 = 0x1010;
pub const AL_INITIAL: i32 = 0x1011;
pub const AL_PLAYING: i32 = 0x1012;
pub const AL_PAUSED: i32 = 0x1013;
pub const AL_STOPPED: i32 = 0x1014;
pub const AL_BUFFERS_QUEUED: i32 = 0x1015;
pub const AL_BUFFERS_PROCESSED: i32 = 0x1016;
pub const AL_REFERENCE_DISTANCE: i32 = 0x1020;
pub const AL_ROLLOFF_FACTOR: i32 = 0x1021;
pub const AL_CONE_OUTER_GAIN: i32 = 0x1022;
pub const AL_MAX_DISTANCE: i32 = 0x1023;
pub const AL_SEC_OFFSET: i32 = 0x1024;
pub const AL_SAMPLE_OFFSET: i32 = 0x1025;
pub const AL_BYTE_OFFSET: i32 = 0x1026;
pub const AL_SOURCE_TYPE: i32 = 0x1027;
pub const AL_STATIC: i32 = 0x1028;
pub const AL_STREAMING: i32 = 0x1029;
pub const AL_UNDETERMINED: i32 = 0x1030;
pub const AL_FORMAT_MONO8: i32 = 0x1100;
pub const AL_FORMAT_MONO16: i32 = 0x1101;
pub const AL_FORMAT_STEREO8: i32 = 0x1102;
pub const AL_FORMAT_STEREO16: i32 = 0x1103;
pub const AL_FREQUENCY: i32 = 0x2001;
pub const AL_BITS: i32 = 0x2002;
pub const AL_CHANNELS: i32 = 0x2003;
pub const AL_SIZE: i32 = 0x2004;
pub const AL_NO_ERROR: i32 = 0;
pub const AL_INVALID_NAME: i32 = 0xa001;
pub const AL_INVALID_ENUM: i32 = 0xa002;
pub const AL_INVALID_VALUE: i32 = 0xa003;
pub const AL_INVALID_OPERATION: i32 = 0xa004;
pub const AL_VENDOR: i32 = 0xb001;
pub const AL_VERSION: i32 = 0xb002;
pub const AL_RENDERER: i32 = 0xb003;
pub const AL_EXTENSIONS: i32 = 0xb004;
pub const AL_DOPPLER_FACTOR: i32 = 0xc000;
pub const AL_DOPPLER_VELOCITY: i32 = 0xc001;
pub const AL_SPEED_OF_SOUND: i32 = 0xc003;
pub const AL_DISTANCE_MODEL: i32 = 0xd000;
pub const AL_INVERSE_DISTANCE: i32 = 0xd001;
pub const AL_INVERSE_DISTANCE_CLAMPED: i32 = 0xd002;
pub const AL_LINEAR_DISTANCE: i32 = 0xd003;
pub const AL_LINEAR_DISTANCE_CLAMPED: i32 = 0xd004;
pub const AL_EXPONENT_DISTANCE: i32 = 0xd005;
pub const AL_EXPONENT_DISTANCE_CLAMPED: i32 = 0xd006;

const FLT_MAX: f32 = f32::MAX;
// a pump after a long stall (GC, chunk load) renders at most this much, so a stall drops audio
// instead of fast-forwarding every source by seconds
const MAX_CATCH_UP_MS: f64 = 250.0;
// sinks get blocks of at least this many frames; pumps from AL queries can be microseconds apart
const MIN_POST_FRAMES: usize = 512;

// where mixed audio goes
pub trait AudioSink {
	// interleaved stereo, clamped to -1..1
	fn write(&mut self, samples: &[f32]);
	// samples kept for a host that pulls them (CollectSink); push sinks keep nothing
	fn take_samples(&mut self) -> Vec<f32> {
		Vec::new()
	}
}

pub struct NullSink;
impl AudioSink for NullSink {
	fn write(&mut self, _samples: &[f32]) {}
}

// 16-bit stereo WAV file, header patched when dropped
pub struct WavSink {
	file: std::fs::File,
	rate: u32,
	bytes: u32,
}

impl WavSink {
	pub fn create(path: &str, rate: u32) -> std::io::Result<WavSink> {
		use std::io::Write;
		let mut file = std::fs::File::create(path)?;
		file.write_all(&wav_header(rate, 0))?;
		Ok(WavSink { file, rate, bytes: 0 })
	}
}

fn wav_header(rate: u32, data_bytes: u32) -> Vec<u8> {
	let mut h = Vec::with_capacity(44);
	h.extend_from_slice(b"RIFF");
	h.extend_from_slice(&(36 + data_bytes).to_le_bytes());
	h.extend_from_slice(b"WAVEfmt ");
	h.extend_from_slice(&16u32.to_le_bytes());
	h.extend_from_slice(&1u16.to_le_bytes());
	h.extend_from_slice(&2u16.to_le_bytes());
	h.extend_from_slice(&rate.to_le_bytes());
	h.extend_from_slice(&(rate * 4).to_le_bytes());
	h.extend_from_slice(&4u16.to_le_bytes());
	h.extend_from_slice(&16u16.to_le_bytes());
	h.extend_from_slice(b"data");
	h.extend_from_slice(&data_bytes.to_le_bytes());
	h
}

impl AudioSink for WavSink {
	fn write(&mut self, samples: &[f32]) {
		use std::io::Write;
		let mut b = Vec::with_capacity(samples.len() * 2);
		for s in samples {
			b.extend_from_slice(&((s * 32767.0) as i16).to_le_bytes());
		}
		if self.file.write_all(&b).is_ok() {
			self.bytes += b.len() as u32;
		}
	}
}

impl Drop for WavSink {
	fn drop(&mut self) {
		use std::io::{Seek, SeekFrom, Write};
		if self.file.seek(SeekFrom::Start(0)).is_ok() {
			let _ = self.file.write_all(&wav_header(self.rate, self.bytes));
		}
	}
}

// keeps rendered samples for a host to take (the wasm32 build hands them to an AudioWorklet)
#[derive(Default)]
pub struct CollectSink {
	pub samples: std::collections::VecDeque<f32>,
	pub cap: usize,
}

impl AudioSink for CollectSink {
	fn write(&mut self, samples: &[f32]) {
		self.samples.extend(samples.iter().copied());
		let cap = if self.cap == 0 { 48000 * 2 * 2 } else { self.cap };
		while self.samples.len() > cap {
			self.samples.pop_front();
		}
	}
	fn take_samples(&mut self) -> Vec<f32> {
		self.samples.drain(..).collect()
	}
}

#[derive(Clone, Debug)]
pub struct AlBuffer {
	pub id: i32,
	pub format: i32,
	pub freq: i32,
	pub channels: usize,
	pub bits: i32,
	pub frames: usize,
	// interleaved by channel, -1..1
	pub data: Arc<[f32]>,
}

#[derive(Clone, Debug, Default)]
pub struct LineHooks {
	// javax.sound lines: processed buffers are dropped as soon as they finish
	pub drop_processed: bool,
	// a SourceDataLine stays running through an underrun and resumes when written to
	pub hold_when_empty: bool,
	pub loops_left: i32,
	pub played_frames: u64,
	pub ended: bool,
}

#[derive(Clone, Debug)]
pub struct AlSource {
	pub id: i32,
	pub state: i32,
	pub ty: i32,
	pub gain: f32,
	pub pitch: f32,
	pub looping: bool,
	pub relative: bool,
	pub position: [f32; 3],
	pub velocity: [f32; 3],
	pub direction: [f32; 3],
	pub ref_distance: f32,
	pub rolloff: f32,
	pub max_distance: f32,
	pub min_gain: f32,
	pub max_gain: f32,
	pub cone_inner: f32,
	pub cone_outer: f32,
	pub cone_outer_gain: f32,
	pub queue: Vec<AlBuffer>,
	// index of the buffer playing now; buffers before it are processed
	pub current: usize,
	// frame position inside queue[current], fractional
	pub offset: f64,
	pub line: Option<LineHooks>,
}

#[derive(Clone, Debug)]
pub struct Listener {
	pub position: [f32; 3],
	pub velocity: [f32; 3],
	pub at: [f32; 3],
	pub up: [f32; 3],
	pub gain: f32,
}

#[derive(Default, Clone, Debug)]
pub struct AudioStats {
	pub buffers_created: u64,
	pub sources_created: u64,
	pub buffers_queued: u64,
	pub static_attaches: u64,
	pub plays: u64,
	pub frames_rendered: u64,
	pub samples_posted: u64,
	pub non_zero_samples: u64,
	pub sum_squares: f64,
	pub peak: f32,
}

pub struct JavaAudio {
	pub buffers: HashMap<i32, AlBuffer>,
	pub sources: HashMap<i32, AlSource>,
	pub listener: Listener,
	pub stats: AudioStats,
	pub distance_model: i32,
	pub doppler_factor: f32,
	pub doppler_velocity: f32,
	pub speed_of_sound: f32,
	pub al_created: bool,
	pub sample_rate: u32,
	pub sink: Box<dyn AudioSink>,
	// wall clock in ms; tests replace it
	pub now: Box<dyn Fn() -> f64>,
	next_id: i32,
	error: i32,
	last_pump_ms: f64,
	frame_carry: f64,
	pending: Vec<f32>,
	pumping: bool,
	// sources whose javax.sound line reached its end during the last render (for STOP events)
	pub ended_lines: Vec<i32>,
}

impl Default for JavaAudio {
	fn default() -> Self {
		Self::new()
	}
}

impl JavaAudio {
	pub fn new() -> JavaAudio {
		JavaAudio {
			buffers: HashMap::new(),
			sources: HashMap::new(),
			listener: Listener { position: [0.0; 3], velocity: [0.0; 3], at: [0.0, 0.0, -1.0], up: [0.0, 1.0, 0.0], gain: 1.0 },
			stats: AudioStats::default(),
			distance_model: AL_INVERSE_DISTANCE_CLAMPED,
			doppler_factor: 1.0,
			doppler_velocity: 1.0,
			speed_of_sound: 343.3,
			al_created: false,
			sample_rate: 48000,
			sink: Box::new(NullSink),
			now: Box::new(crate::clock::millis_f64),
			next_id: 1,
			error: AL_NO_ERROR,
			last_pump_ms: -1.0,
			frame_carry: 0.0,
			pending: Vec::new(),
			pumping: false,
			ended_lines: Vec::new(),
		}
	}

	pub fn set_output(&mut self, rate: u32, sink: Box<dyn AudioSink>) {
		if rate > 0 {
			self.sample_rate = rate;
		}
		self.sink = sink;
	}

	pub fn set_error(&mut self, code: i32) {
		if self.error == AL_NO_ERROR {
			self.error = code;
		}
	}

	pub fn take_error(&mut self) -> i32 {
		std::mem::replace(&mut self.error, AL_NO_ERROR)
	}

	fn alloc_id(&mut self) -> i32 {
		let id = self.next_id;
		self.next_id += 1;
		id
	}

	pub fn new_buffer(&mut self) -> AlBuffer {
		let id = self.alloc_id();
		self.stats.buffers_created += 1;
		AlBuffer { id, format: AL_FORMAT_MONO16, freq: 44100, channels: 1, bits: 16, frames: 0, data: Arc::from(Vec::new()) }
	}

	pub fn gen_buffer(&mut self) -> i32 {
		let b = self.new_buffer();
		let id = b.id;
		self.buffers.insert(id, b);
		id
	}

	pub fn gen_source(&mut self) -> i32 {
		let id = self.alloc_id();
		self.sources.insert(
			id,
			AlSource {
				id,
				state: AL_INITIAL,
				ty: AL_UNDETERMINED,
				gain: 1.0,
				pitch: 1.0,
				looping: false,
				relative: false,
				position: [0.0; 3],
				velocity: [0.0; 3],
				direction: [0.0; 3],
				ref_distance: 1.0,
				rolloff: 1.0,
				max_distance: FLT_MAX,
				min_gain: 0.0,
				max_gain: 1.0,
				cone_inner: 360.0,
				cone_outer: 360.0,
				cone_outer_gain: 0.0,
				queue: Vec::new(),
				current: 0,
				offset: 0.0,
				line: None,
			},
		);
		self.stats.sources_created += 1;
		id
	}

	pub fn delete_buffer(&mut self, id: i32) {
		if id != 0 && self.buffers.remove(&id).is_none() {
			self.set_error(AL_INVALID_NAME);
		}
	}

	pub fn delete_source(&mut self, id: i32) {
		if self.sources.remove(&id).is_none() {
			self.set_error(AL_INVALID_NAME);
		}
	}

	pub fn has_source(&mut self, id: i32) -> bool {
		let ok = self.sources.contains_key(&id);
		if !ok {
			self.set_error(AL_INVALID_NAME);
		}
		ok
	}

	pub fn src(&mut self, id: i32) -> Option<&mut AlSource> {
		self.sources.get_mut(&id)
	}

	// raw PCM in one of the four AL formats; 16-bit data is little endian (direct buffers use native order)
	pub fn buffer_data(&mut self, id: i32, format: i32, bytes: &[u8], freq: i32) {
		if !self.buffers.contains_key(&id) {
			self.set_error(AL_INVALID_NAME);
			return;
		}
		if !(AL_FORMAT_MONO8..=AL_FORMAT_STEREO16).contains(&format) || freq <= 0 {
			self.set_error(AL_INVALID_VALUE);
			return;
		}
		let channels = if format == AL_FORMAT_STEREO8 || format == AL_FORMAT_STEREO16 { 2 } else { 1 };
		let bits = if format == AL_FORMAT_MONO8 || format == AL_FORMAT_STEREO8 { 8 } else { 16 };
		let data = decode_pcm(bytes, bits, channels, true, bits == 16);
		let b = self.buffers.get_mut(&id).unwrap();
		b.format = format;
		b.freq = freq;
		b.channels = channels;
		b.bits = bits;
		b.frames = data.len() / channels;
		b.data = Arc::from(data);
	}

	pub fn set_static_buffer(&mut self, sid: i32, bid: i32) {
		let buf = if bid == 0 { None } else { self.buffers.get(&bid).cloned() };
		let Some(src) = self.sources.get(&sid) else { return };
		if src.state == AL_PLAYING || src.state == AL_PAUSED {
			self.set_error(AL_INVALID_OPERATION);
			return;
		}
		if bid != 0 && buf.is_none() {
			self.set_error(AL_INVALID_VALUE);
			return;
		}
		let src = self.sources.get_mut(&sid).unwrap();
		match buf {
			None => {
				src.queue.clear();
				src.ty = AL_UNDETERMINED;
			}
			Some(b) => {
				src.queue = vec![b];
				src.ty = AL_STATIC;
				self.stats.static_attaches += 1;
			}
		}
		src.current = 0;
		src.offset = 0.0;
	}

	pub fn queue_buffers(&mut self, sid: i32, ids: &[i32]) {
		if self.sources.get(&sid).is_some_and(|s| s.ty == AL_STATIC) {
			self.set_error(AL_INVALID_OPERATION);
			return;
		}
		let mut add = Vec::new();
		for &id in ids {
			if id == 0 {
				continue;
			}
			match self.buffers.get(&id) {
				Some(b) => add.push(b.clone()),
				None => {
					self.set_error(AL_INVALID_NAME);
					return;
				}
			}
		}
		self.stats.buffers_queued += add.len() as u64;
		if let Some(src) = self.sources.get_mut(&sid) {
			src.queue.extend(add);
			src.ty = AL_STREAMING;
		}
	}

	pub fn processed_count(src: &AlSource) -> usize {
		if src.state == AL_INITIAL || src.looping {
			return 0;
		}
		src.current.min(src.queue.len())
	}

	// unqueued buffer ids, or None when fewer than n are processed
	pub fn unqueue_buffers(&mut self, sid: i32, n: usize) -> Option<Vec<i32>> {
		if n == 0 {
			return Some(Vec::new());
		}
		let processed = self.sources.get(&sid).map(Self::processed_count).unwrap_or(0);
		if n > processed {
			self.set_error(AL_INVALID_VALUE);
			return None;
		}
		let src = self.sources.get_mut(&sid)?;
		let removed: Vec<i32> = src.queue.drain(..n).map(|b| b.id).collect();
		src.current -= n;
		if src.queue.is_empty() {
			src.ty = AL_UNDETERMINED;
		}
		Some(removed)
	}

	pub fn play(&mut self, sid: i32) {
		self.stats.plays += 1;
		if self.last_pump_ms < 0.0 {
			self.last_pump_ms = (self.now)();
		}
		let Some(src) = self.sources.get_mut(&sid) else { return };
		if src.state == AL_PAUSED {
			src.state = AL_PLAYING;
			return;
		}
		src.current = 0;
		src.offset = 0.0;
		src.state = AL_PLAYING;
	}

	pub fn pause(&mut self, sid: i32) {
		if let Some(src) = self.sources.get_mut(&sid) {
			if src.state == AL_PLAYING {
				src.state = AL_PAUSED;
			}
		}
	}

	pub fn stop(&mut self, sid: i32) {
		if let Some(src) = self.sources.get_mut(&sid) {
			if src.state == AL_INITIAL && src.queue.is_empty() {
				src.state = AL_STOPPED;
				return;
			}
			src.state = AL_STOPPED;
			src.current = src.queue.len();
			src.offset = 0.0;
		}
	}

	pub fn rewind(&mut self, sid: i32) {
		if let Some(src) = self.sources.get_mut(&sid) {
			src.state = AL_INITIAL;
			src.current = 0;
			src.offset = 0.0;
		}
	}

	// frames from the start of the queue (processed buffers included), as AL_SAMPLE_OFFSET counts
	pub fn queue_offset_frames(src: &AlSource) -> u64 {
		if src.state == AL_INITIAL || src.state == AL_STOPPED {
			return 0;
		}
		let mut f: u64 = src.queue.iter().take(src.current).map(|b| b.frames as u64).sum();
		f += src.offset.floor() as u64;
		f
	}

	pub fn set_queue_offset_frames(&mut self, sid: i32, frames: f64) {
		let Some(src) = self.sources.get_mut(&sid) else { return };
		let mut rest = frames.max(0.0);
		for (i, b) in src.queue.iter().enumerate() {
			if rest < b.frames as f64 {
				src.current = i;
				src.offset = rest;
				return;
			}
			rest -= b.frames as f64;
		}
		self.set_error(AL_INVALID_VALUE);
	}

	pub fn any_playing(&self) -> bool {
		self.sources.values().any(|s| s.state == AL_PLAYING)
	}

	// renders the frames due on the wall clock since the previous pump
	pub fn pump(&mut self, flush: bool) {
		if self.pumping {
			return;
		}
		let now = (self.now)();
		if self.last_pump_ms < 0.0 {
			self.last_pump_ms = now;
			return;
		}
		let mut elapsed = now - self.last_pump_ms;
		if elapsed <= 0.0 {
			if flush {
				self.flush();
			}
			return;
		}
		self.last_pump_ms = now;
		if elapsed > MAX_CATCH_UP_MS {
			elapsed = MAX_CATCH_UP_MS;
		}
		let exact = elapsed * self.sample_rate as f64 / 1000.0 + self.frame_carry;
		let frames = exact.floor() as usize;
		self.frame_carry = exact - frames as f64;
		self.pumping = true;
		if frames > 0 {
			self.render(frames);
		}
		if flush || self.pending.len() / 2 >= MIN_POST_FRAMES {
			self.flush();
		}
		self.pumping = false;
	}

	pub fn render(&mut self, frames: usize) {
		self.stats.frames_rendered += frames as u64;
		if !self.any_playing() {
			// silence keeps a device sink fed at a steady rate
			self.pending.resize(self.pending.len() + frames * 2, 0.0);
			return;
		}
		let start = self.pending.len();
		self.pending.resize(start + frames * 2, 0.0);
		let ids: Vec<i32> = self.sources.iter().filter(|(_, s)| s.state == AL_PLAYING).map(|(id, _)| *id).collect();
		for id in ids {
			let gains = self.source_gains(&self.sources[&id]);
			let rate = self.sample_rate as f64;
			let mut src = self.sources.remove(&id).unwrap();
			let ended = render_source(&mut src, &mut self.pending[start..], frames, gains, rate);
			if ended {
				self.ended_lines.push(id);
			}
			self.sources.insert(id, src);
		}
	}

	pub fn flush(&mut self) {
		if self.pending.is_empty() {
			return;
		}
		let mut block = std::mem::take(&mut self.pending);
		let mut nz = 0u64;
		let mut sum = 0f64;
		let mut peak = self.stats.peak;
		for v in block.iter_mut() {
			*v = v.clamp(-1.0, 1.0);
			if *v != 0.0 {
				nz += 1;
			}
			sum += (*v as f64) * (*v as f64);
			peak = peak.max(v.abs());
		}
		self.stats.samples_posted += block.len() as u64;
		self.stats.non_zero_samples += nz;
		self.stats.sum_squares += sum;
		self.stats.peak = peak;
		self.sink.write(&block);
		block.clear();
		self.pending = block;
	}

	// (left, right, flat) gains for a source
	pub fn source_gains(&self, src: &AlSource) -> (f32, f32, f32) {
		let l = &self.listener;
		let (mut dx, mut dy, mut dz) = (src.position[0], src.position[1], src.position[2]);
		if !src.relative {
			dx -= l.position[0];
			dy -= l.position[1];
			dz -= l.position[2];
		}
		let dist = (dx * dx + dy * dy + dz * dz).sqrt();
		let g = (src.gain * self.attenuation(src, dist)).clamp(src.min_gain.min(src.max_gain), src.max_gain.max(src.min_gain));
		let g = g * l.gain;
		let mut pan = 0.0;
		if dist > 1e-6 {
			let (mut rx, mut ry, mut rz) = (1.0f32, 0.0f32, 0.0f32);
			if !src.relative {
				let [ax, ay, az] = l.at;
				let [ux, uy, uz] = l.up;
				rx = ay * uz - az * uy;
				ry = az * ux - ax * uz;
				rz = ax * uy - ay * ux;
				let rl = (rx * rx + ry * ry + rz * rz).sqrt();
				if rl > 1e-9 {
					rx /= rl;
					ry /= rl;
					rz /= rl;
				} else {
					(rx, ry, rz) = (1.0, 0.0, 0.0);
				}
			}
			pan = ((dx * rx + dy * ry + dz * rz) / dist).clamp(-1.0, 1.0);
		}
		let angle = (pan + 1.0) * std::f32::consts::PI / 4.0;
		(g * angle.cos(), g * angle.sin(), g)
	}

	pub fn attenuation(&self, src: &AlSource, distance: f32) -> f32 {
		let model = self.distance_model;
		if model == AL_NONE {
			return 1.0;
		}
		let (r, max, roll) = (src.ref_distance, src.max_distance, src.rolloff);
		let mut d = distance;
		let clamped = matches!(model, AL_INVERSE_DISTANCE_CLAMPED | AL_LINEAR_DISTANCE_CLAMPED | AL_EXPONENT_DISTANCE_CLAMPED);
		if clamped {
			if max < r {
				return 1.0;
			}
			d = d.clamp(r, max);
		}
		if model == AL_LINEAR_DISTANCE || model == AL_LINEAR_DISTANCE_CLAMPED {
			if max == r {
				return 1.0;
			}
			return (1.0 - roll * (d - r) / (max - r)).clamp(0.0, 1.0);
		}
		if model == AL_EXPONENT_DISTANCE || model == AL_EXPONENT_DISTANCE_CLAMPED {
			if r <= 0.0 || d <= 0.0 {
				return 1.0;
			}
			return (d / r).powf(-roll);
		}
		let denom = r + roll * (d - r);
		if denom.is_nan() || denom <= 0.0 {
			return 1.0;
		}
		r / denom
	}
}

// mixes one playing source into out (interleaved stereo); returns true when a javax.sound line ended
fn render_source(src: &mut AlSource, out: &mut [f32], frames: usize, gains: (f32, f32, f32), rate: f64) -> bool {
	let pitch = if src.pitch > 0.0 { src.pitch as f64 } else { 1.0 };
	let mut i = 0;
	let mut empty_hops = 0;
	while i < frames {
		let Some(buf) = src.queue.get(src.current).cloned() else {
			if src.line.as_ref().is_some_and(|l| l.hold_when_empty) {
				return false;
			}
			src.state = AL_STOPPED;
			src.current = src.queue.len();
			src.offset = 0.0;
			if let Some(l) = src.line.as_mut() {
				l.ended = true;
				return true;
			}
			return false;
		};
		if buf.frames > 0 {
			empty_hops = 0;
			let step = buf.freq as f64 * pitch / rate;
			let data = &buf.data;
			let last = buf.frames - 1;
			let mut off = src.offset;
			if buf.channels == 1 {
				let (gl, gr) = (gains.0, gains.1);
				while i < frames && off < buf.frames as f64 {
					let k = off as usize;
					let f = (off - k as f64) as f32;
					let a = data[k];
					let s = a + ((if k < last { data[k + 1] } else { a }) - a) * f;
					out[i * 2] += s * gl;
					out[i * 2 + 1] += s * gr;
					off += step;
					i += 1;
				}
			} else {
				let g = gains.2;
				while i < frames && off < buf.frames as f64 {
					let k = off as usize;
					let f = (off - k as f64) as f32;
					let k2 = k * 2;
					let n2 = if k < last { k2 + 2 } else { k2 };
					let (a, b) = (data[k2], data[k2 + 1]);
					out[i * 2] += (a + (data[n2] - a) * f) * g;
					out[i * 2 + 1] += (b + (data[n2 + 1] - b) * f) * g;
					off += step;
					i += 1;
				}
			}
			src.offset = off;
			if off < buf.frames as f64 {
				continue;
			}
			src.offset = off - buf.frames as f64;
		} else {
			empty_hops += 1;
			if empty_hops > src.queue.len() + 1 {
				// a queue of empty buffers would loop forever
				src.state = AL_STOPPED;
				src.current = src.queue.len();
				src.offset = 0.0;
				return false;
			}
		}
		if let Some(l) = src.line.as_mut() {
			l.played_frames += buf.frames as u64;
		}
		let at_end = src.current + 1 >= src.queue.len();
		if at_end && src.looping {
			src.current = 0;
		} else if at_end && src.line.as_ref().is_some_and(|l| l.loops_left > 0) {
			src.line.as_mut().unwrap().loops_left -= 1;
			src.current = 0;
		} else {
			src.current += 1;
		}
		if src.line.as_ref().is_some_and(|l| l.drop_processed) && src.current > 0 {
			src.queue.drain(..src.current);
			src.current = 0;
		}
	}
	false
}

// PCM bytes to interleaved f32; trailing partial frames are dropped
pub fn decode_pcm(bytes: &[u8], bits: i32, channels: usize, signed: bool, little: bool) -> Vec<f32> {
	let bps = (bits >> 3) as usize;
	let frame = bps * channels;
	let frames = if frame > 0 { bytes.len() / frame } else { 0 };
	let n = frames * channels;
	let mut out = Vec::with_capacity(n);
	match bits {
		8 => {
			for &b in &bytes[..n] {
				out.push(if signed { (b as i8) as f32 / 128.0 } else { (b as f32 - 128.0) / 128.0 });
			}
		}
		16 => {
			for c in bytes[..n * 2].chunks_exact(2) {
				let v = if little { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) };
				let s = if signed { v as i16 as f32 } else { v as f32 - 32768.0 };
				out.push(s / 32768.0);
			}
		}
		24 => {
			for c in bytes[..n * 3].chunks_exact(3) {
				let v = if little { c[0] as i32 | (c[1] as i32) << 8 | (c[2] as i32) << 16 } else { (c[0] as i32) << 16 | (c[1] as i32) << 8 | c[2] as i32 };
				let s = if signed { ((v << 8) >> 8) as f32 } else { (v - 0x80_0000) as f32 };
				out.push(s / 8_388_608.0);
			}
		}
		32 => {
			for c in bytes[..n * 4].chunks_exact(4) {
				let a = [c[0], c[1], c[2], c[3]];
				let s = if signed {
					(if little { i32::from_le_bytes(a) } else { i32::from_be_bytes(a) }) as f64
				} else {
					(if little { u32::from_le_bytes(a) } else { u32::from_be_bytes(a) }) as f64 - 2_147_483_648.0
				};
				out.push((s / 2_147_483_648.0) as f32);
			}
		}
		_ => {}
	}
	out
}

pub struct WavData {
	pub rate: u32,
	pub bits: i32,
	pub channels: usize,
	pub data: Vec<u8>,
}

pub fn parse_wav(b: &[u8]) -> Option<WavData> {
	if b.len() < 12 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
		return None;
	}
	let le16 = |p: usize| u16::from_le_bytes([b[p], b[p + 1]]);
	let le32 = |p: usize| u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]);
	let mut pos = 12;
	let mut fmt: Option<(u16, u16, u32, u16)> = None;
	while pos + 8 <= b.len() {
		let id = &b[pos..pos + 4];
		let size = le32(pos + 4) as usize;
		let body = pos + 8;
		if id == b"fmt " && size >= 16 && body + 16 <= b.len() {
			let mut format = le16(body);
			// WAVE_FORMAT_EXTENSIBLE carries the real format code in its sub-format GUID
			if format == 0xfffe && size >= 26 && body + 26 <= b.len() {
				format = le16(body + 24);
			}
			fmt = Some((format, le16(body + 2), le32(body + 4), le16(body + 14)));
		} else if id == b"data" {
			let (format, ch, rate, bits) = fmt?;
			if format != 1 {
				return None;
			}
			let end = b.len().min(body + size);
			return Some(WavData { rate, bits: bits as i32, channels: ch as usize, data: b[body..end].to_vec() });
		}
		pos = body + size + (size & 1);
	}
	None
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::cell::Cell;
	use std::rc::Rc;

	fn sine(freq: f32, rate: i32, frames: usize) -> Vec<u8> {
		let mut v = Vec::new();
		for i in 0..frames {
			let s = ((i as f32 * freq * 2.0 * std::f32::consts::PI / rate as f32).sin() * 16000.0) as i16;
			v.extend_from_slice(&s.to_le_bytes());
		}
		v
	}

	#[test]
	fn queue_processed_advances_with_clock() {
		let t = Rc::new(Cell::new(0.0f64));
		let mut a = JavaAudio::new();
		let tc = t.clone();
		a.now = Box::new(move || tc.get());
		let s = a.gen_source();
		let b1 = a.gen_buffer();
		let b2 = a.gen_buffer();
		a.buffer_data(b1, AL_FORMAT_MONO16, &sine(440.0, 48000, 4800), 48000);
		a.buffer_data(b2, AL_FORMAT_MONO16, &sine(440.0, 48000, 4800), 48000);
		a.queue_buffers(s, &[b1, b2]);
		a.play(s);
		a.pump(false);
		t.set(150.0);
		a.pump(true);
		assert_eq!(JavaAudio::processed_count(&a.sources[&s]), 1);
		assert_eq!(a.unqueue_buffers(s, 1), Some(vec![b1]));
		t.set(260.0);
		a.pump(true);
		assert_eq!(a.sources[&s].state, AL_STOPPED);
		assert!(a.stats.non_zero_samples > 0);
	}

	#[test]
	fn pan_and_attenuation() {
		let mut a = JavaAudio::new();
		let s = a.gen_source();
		a.sources.get_mut(&s).unwrap().position = [5.0, 0.0, 0.0];
		let (l, r, _) = a.source_gains(&a.sources[&s]);
		assert!(r > l * 10.0, "right {r} left {l}");
		let att = a.attenuation(&a.sources[&s], 5.0);
		assert!((att - 0.2).abs() < 1e-5);
	}
}
