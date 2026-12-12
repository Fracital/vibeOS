// OpenAL natives for LWJGL 2 (org.lwjgl.openal.AL, AL10, AL11, ALC10) over JavaAudio. Every
// overload is registered by name, so arguments are checked for int versus NIO buffer.

use std::cell::RefCell;
use std::rc::Rc;

use crate::audio::*;
use crate::buffers;
use crate::heap::{Value, NULL};
use crate::vm::{JResult, Vm};

pub type SharedAudio = Rc<RefCell<JavaAudio>>;

fn ai(a: &[Value], i: usize) -> i32 {
	a.get(i).map(|v| v.i()).unwrap_or(0)
}
fn af(a: &[Value], i: usize) -> f32 {
	a.get(i).map(|v| v.f()).unwrap_or(0.0)
}
fn is_int(a: &[Value], i: usize) -> bool {
	matches!(a.get(i), Some(Value::Int(_) | Value::Long(_)))
}

fn set_source_param(au: &mut JavaAudio, sid: i32, p: i32, v: f32) {
	if p == AL_BUFFER {
		au.set_static_buffer(sid, v as i32);
		return;
	}
	if p == AL_SAMPLE_OFFSET {
		au.set_queue_offset_frames(sid, v as f64);
		return;
	}
	if p == AL_SEC_OFFSET || p == AL_BYTE_OFFSET {
		let (freq, fsize) = au.sources.get(&sid).and_then(|s| s.queue.first()).map(|b| (b.freq as f64, (b.channels as i32 * (b.bits >> 3)) as f64)).unwrap_or((44100.0, 1.0));
		let frames = if p == AL_SEC_OFFSET { v as f64 * freq } else { v as f64 / fsize };
		au.set_queue_offset_frames(sid, frames);
		return;
	}
	let mut err = 0;
	if let Some(s) = au.sources.get_mut(&sid) {
		match p {
			AL_GAIN => s.gain = v.max(0.0),
			AL_PITCH => {
				if v > 0.0 {
					s.pitch = v
				} else {
					err = AL_INVALID_VALUE
				}
			}
			AL_LOOPING => s.looping = v != 0.0,
			AL_SOURCE_RELATIVE => s.relative = v != 0.0,
			AL_REFERENCE_DISTANCE => s.ref_distance = v.max(0.0),
			AL_ROLLOFF_FACTOR => s.rolloff = v.max(0.0),
			AL_MAX_DISTANCE => s.max_distance = v.max(0.0),
			AL_MIN_GAIN => s.min_gain = v,
			AL_MAX_GAIN => s.max_gain = v,
			AL_CONE_INNER_ANGLE => s.cone_inner = v,
			AL_CONE_OUTER_ANGLE => s.cone_outer = v,
			AL_CONE_OUTER_GAIN => s.cone_outer_gain = v,
			_ => err = AL_INVALID_ENUM,
		}
	}
	if err != 0 {
		au.set_error(err);
	}
}

fn set_source_vec(au: &mut JavaAudio, sid: i32, p: i32, v: [f32; 3]) {
	let mut bad = false;
	if let Some(s) = au.sources.get_mut(&sid) {
		match p {
			AL_POSITION => s.position = v,
			AL_VELOCITY => s.velocity = v,
			AL_DIRECTION => s.direction = v,
			_ => bad = true,
		}
	}
	if bad {
		au.set_error(AL_INVALID_ENUM);
	}
}

fn get_source_int(au: &mut JavaAudio, sid: i32, p: i32) -> i32 {
	let Some(s) = au.sources.get(&sid) else { return 0 };
	match p {
		AL_SOURCE_STATE => s.state,
		AL_BUFFERS_QUEUED => s.queue.len() as i32,
		AL_BUFFERS_PROCESSED => JavaAudio::processed_count(s) as i32,
		AL_BUFFER => {
			if s.ty == AL_STATIC {
				s.queue.first().map(|b| b.id).unwrap_or(0)
			} else {
				s.queue.get(s.current).map(|b| b.id).unwrap_or(0)
			}
		}
		AL_LOOPING => s.looping as i32,
		AL_SOURCE_RELATIVE => s.relative as i32,
		AL_SOURCE_TYPE => s.ty,
		AL_SAMPLE_OFFSET => JavaAudio::queue_offset_frames(s) as i32,
		AL_BYTE_OFFSET => s.queue.first().map(|b| JavaAudio::queue_offset_frames(s) as i32 * b.channels as i32 * (b.bits >> 3)).unwrap_or(0),
		AL_SEC_OFFSET => (JavaAudio::queue_offset_frames(s) as f64 / s.queue.first().map(|b| b.freq as f64).unwrap_or(44100.0)) as i32,
		_ => get_source_float(au, sid, p).round() as i32,
	}
}

fn get_source_float(au: &mut JavaAudio, sid: i32, p: i32) -> f32 {
	let Some(s) = au.sources.get(&sid) else { return 0.0 };
	match p {
		AL_GAIN => s.gain,
		AL_PITCH => s.pitch,
		AL_REFERENCE_DISTANCE => s.ref_distance,
		AL_ROLLOFF_FACTOR => s.rolloff,
		AL_MAX_DISTANCE => s.max_distance,
		AL_MIN_GAIN => s.min_gain,
		AL_MAX_GAIN => s.max_gain,
		AL_CONE_INNER_ANGLE => s.cone_inner,
		AL_CONE_OUTER_ANGLE => s.cone_outer,
		AL_CONE_OUTER_GAIN => s.cone_outer_gain,
		AL_SEC_OFFSET => (JavaAudio::queue_offset_frames(s) as f64 / s.queue.first().map(|b| b.freq as f64).unwrap_or(44100.0)) as f32,
		AL_SAMPLE_OFFSET | AL_BYTE_OFFSET | AL_SOURCE_STATE | AL_BUFFERS_QUEUED | AL_BUFFERS_PROCESSED | AL_LOOPING | AL_SOURCE_RELATIVE | AL_BUFFER | AL_SOURCE_TYPE => {
			get_source_int(au, sid, p) as f32
		}
		_ => {
			au.set_error(AL_INVALID_ENUM);
			0.0
		}
	}
}

fn set_listener(au: &mut JavaAudio, p: i32, v: &[f32]) {
	let l = &mut au.listener;
	match p {
		AL_GAIN if !v.is_empty() => l.gain = v[0].max(0.0),
		AL_POSITION if v.len() >= 3 => l.position = [v[0], v[1], v[2]],
		AL_VELOCITY if v.len() >= 3 => l.velocity = [v[0], v[1], v[2]],
		AL_ORIENTATION if v.len() >= 6 => {
			l.at = [v[0], v[1], v[2]];
			l.up = [v[3], v[4], v[5]];
		}
		_ => au.set_error(AL_INVALID_ENUM),
	}
}

fn get_global(au: &mut JavaAudio, p: i32) -> f32 {
	match p {
		AL_DISTANCE_MODEL => au.distance_model as f32,
		AL_DOPPLER_FACTOR => au.doppler_factor,
		AL_DOPPLER_VELOCITY => au.doppler_velocity,
		AL_SPEED_OF_SOUND => au.speed_of_sound,
		_ => {
			au.set_error(AL_INVALID_ENUM);
			0.0
		}
	}
}

pub fn register(vm: &mut Vm, audio: SharedAudio) {
	macro_rules! reg {
		($cls:expr, $name:expr, |$au:ident, $vm:ident, $a:ident| $body:expr) => {{
			let s = audio.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				#[allow(unused_mut)]
				let mut $au = s.borrow_mut();
				let _ = (&$vm, &$a, &$au);
				$body
			});
		}};
	}
	let v = Value::Void;
	let al = "org/lwjgl/openal/AL";
	reg!(al, "create", |au, vm, a| {
		au.al_created = true;
		Ok(v)
	});
	reg!(al, "destroy", |au, vm, a| {
		au.al_created = false;
		au.sources.clear();
		au.buffers.clear();
		Ok(v)
	});
	reg!(al, "isCreated", |au, vm, a| Ok(Value::Int(au.al_created as i32)));
	reg!(al, "getDevice", |au, vm, a| Ok(NULL));
	reg!(al, "getContext", |au, vm, a| Ok(NULL));

	let al10 = "org/lwjgl/openal/AL10";
	fn ids(vm: &Vm, a: &[Value], i: usize) -> Vec<i32> {
		if is_int(a, i) { vec![ai(a, i)] } else { buffers::remaining_i32s(vm, a.get(i).and_then(|v| v.r())) }
	}
	reg!(al10, "alGetError", |au, vm, a| Ok(Value::Int(au.take_error())));
	reg!(al10, "alGenBuffers", |au, vm, a| {
		if a.is_empty() {
			return Ok(Value::Int(au.gen_buffer()));
		}
		let n = buffers::remaining_i32s(vm, a[0].r()).len();
		let out: Vec<i32> = (0..n).map(|_| au.gen_buffer()).collect();
		drop(au);
		write_remaining_i32s(vm, a[0], &out);
		Ok(v)
	});
	reg!(al10, "alGenSources", |au, vm, a| {
		if a.is_empty() {
			return Ok(Value::Int(au.gen_source()));
		}
		let n = buffers::remaining_i32s(vm, a[0].r()).len();
		let out: Vec<i32> = (0..n).map(|_| au.gen_source()).collect();
		drop(au);
		write_remaining_i32s(vm, a[0], &out);
		Ok(v)
	});
	reg!(al10, "alDeleteBuffers", |au, vm, a| {
		for id in ids(vm, a, 0) {
			au.delete_buffer(id);
		}
		Ok(v)
	});
	reg!(al10, "alDeleteSources", |au, vm, a| {
		for id in ids(vm, a, 0) {
			au.delete_source(id);
		}
		Ok(v)
	});
	reg!(al10, "alIsBuffer", |au, vm, a| Ok(Value::Int((ai(a, 0) == 0 || au.buffers.contains_key(&ai(a, 0))) as i32)));
	reg!(al10, "alIsSource", |au, vm, a| Ok(Value::Int(au.sources.contains_key(&ai(a, 0)) as i32)));
	reg!(al10, "alBufferData", |au, vm, a| {
		let bytes = buffers::remaining_bytes(vm, a.get(2).and_then(|x| x.r())).map(|b| b.to_vec()).unwrap_or_default();
		au.buffer_data(ai(a, 0), ai(a, 1), &bytes, ai(a, 3));
		Ok(v)
	});
	reg!(al10, "alGetBufferi", |au, vm, a| {
		let Some(b) = au.buffers.get(&ai(a, 0)).cloned() else {
			au.set_error(AL_INVALID_NAME);
			return Ok(Value::Int(0));
		};
		Ok(Value::Int(match ai(a, 1) {
			AL_FREQUENCY => b.freq,
			AL_BITS => b.bits,
			AL_CHANNELS => b.channels as i32,
			AL_SIZE => b.frames as i32 * b.channels as i32 * (b.bits >> 3),
			_ => {
				au.set_error(AL_INVALID_ENUM);
				0
			}
		}))
	});
	reg!(al10, "alGetBufferf", |au, vm, a| {
		let e = if au.buffers.contains_key(&ai(a, 0)) { AL_INVALID_ENUM } else { AL_INVALID_NAME };
		au.set_error(e);
		Ok(Value::Float(0.0))
	});
	for n in ["alSourcei", "alSourcef"] {
		reg!(al10, n, |au, vm, a| {
			let sid = ai(a, 0);
			if au.has_source(sid) {
				set_source_param(&mut au, sid, ai(a, 1), af(a, 2));
			}
			Ok(v)
		});
	}
	reg!(al10, "alSource3f", |au, vm, a| {
		let sid = ai(a, 0);
		if au.has_source(sid) {
			set_source_vec(&mut au, sid, ai(a, 1), [af(a, 2), af(a, 3), af(a, 4)]);
		}
		Ok(v)
	});
	reg!("org/lwjgl/openal/AL11", "alSource3i", |au, vm, a| {
		let sid = ai(a, 0);
		if au.has_source(sid) {
			set_source_vec(&mut au, sid, ai(a, 1), [af(a, 2), af(a, 3), af(a, 4)]);
		}
		Ok(v)
	});
	reg!(al10, "alSource", |au, vm, a| {
		let sid = ai(a, 0);
		if !au.has_source(sid) {
			return Ok(v);
		}
		let vals = buffers::remaining_f32s(vm, a.get(2).and_then(|x| x.r()));
		let p = ai(a, 1);
		if p == AL_POSITION || p == AL_VELOCITY || p == AL_DIRECTION {
			if vals.len() >= 3 {
				set_source_vec(&mut au, sid, p, [vals[0], vals[1], vals[2]]);
			} else {
				au.set_error(AL_INVALID_VALUE);
			}
		} else if let Some(&x) = vals.first() {
			set_source_param(&mut au, sid, p, x);
		}
		Ok(v)
	});
	for (n, op) in [("alSourcePlay", 0), ("alSourcePause", 1), ("alSourceStop", 2), ("alSourceRewind", 3)] {
		reg!(al10, n, |au, vm, a| {
			for id in ids(vm, a, 0) {
				if !au.has_source(id) {
					continue;
				}
				match op {
					0 => au.play(id),
					1 => au.pause(id),
					2 => au.stop(id),
					_ => au.rewind(id),
				}
			}
			Ok(v)
		});
	}
	reg!(al10, "alSourceQueueBuffers", |au, vm, a| {
		let sid = ai(a, 0);
		if au.has_source(sid) {
			let list = ids(vm, a, 1);
			au.queue_buffers(sid, &list);
		}
		Ok(v)
	});
	reg!(al10, "alSourceUnqueueBuffers", |au, vm, a| {
		au.pump(false);
		let sid = ai(a, 0);
		let ok = au.has_source(sid);
		if a.len() == 1 {
			if !ok {
				return Ok(Value::Int(0));
			}
			return Ok(Value::Int(au.unqueue_buffers(sid, 1).and_then(|v| v.first().copied()).unwrap_or(0)));
		}
		if !ok {
			return Ok(v);
		}
		let n = buffers::remaining_i32s(vm, a[1].r()).len();
		let out = au.unqueue_buffers(sid, n);
		drop(au);
		if let Some(out) = out {
			write_remaining_i32s(vm, a[1], &out);
		}
		Ok(v)
	});
	reg!(al10, "alGetSourcei", |au, vm, a| {
		au.pump(false);
		let sid = ai(a, 0);
		Ok(Value::Int(if au.has_source(sid) { get_source_int(&mut au, sid, ai(a, 1)) } else { 0 }))
	});
	reg!(al10, "alGetSourcef", |au, vm, a| {
		au.pump(false);
		let sid = ai(a, 0);
		Ok(Value::Float(if au.has_source(sid) { get_source_float(&mut au, sid, ai(a, 1)) } else { 0.0 }))
	});
	reg!(al10, "alGetSource", |au, vm, a| {
		let sid = ai(a, 0);
		if !au.has_source(sid) {
			return Ok(v);
		}
		let p = ai(a, 1);
		let s = au.sources[&sid].clone();
		let vals: Vec<f32> = match p {
			AL_POSITION => s.position.to_vec(),
			AL_VELOCITY => s.velocity.to_vec(),
			AL_DIRECTION => s.direction.to_vec(),
			_ => vec![get_source_float(&mut au, sid, p)],
		};
		drop(au);
		write_remaining_f32s(vm, a.get(2).copied().unwrap_or(NULL), &vals);
		Ok(v)
	});
	reg!(al10, "alListener", |au, vm, a| {
		let vals = buffers::remaining_f32s(vm, a.get(1).and_then(|x| x.r()));
		set_listener(&mut au, ai(a, 0), &vals);
		Ok(v)
	});
	for n in ["alListenerf", "alListeneri"] {
		reg!(al10, n, |au, vm, a| {
			set_listener(&mut au, ai(a, 0), &[af(a, 1)]);
			Ok(v)
		});
	}
	reg!(al10, "alListener3f", |au, vm, a| {
		set_listener(&mut au, ai(a, 0), &[af(a, 1), af(a, 2), af(a, 3)]);
		Ok(v)
	});
	reg!("org/lwjgl/openal/AL11", "alListener3i", |au, vm, a| {
		set_listener(&mut au, ai(a, 0), &[af(a, 1), af(a, 2), af(a, 3)]);
		Ok(v)
	});
	reg!(al10, "alGetListenerf", |au, vm, a| Ok(Value::Float(if ai(a, 0) == AL_GAIN { au.listener.gain } else { 0.0 })));
	reg!(al10, "alGetListeneri", |au, vm, a| Ok(Value::Int(if ai(a, 0) == AL_GAIN { au.listener.gain.round() as i32 } else { 0 })));
	reg!(al10, "alGetListener", |au, vm, a| {
		let l = au.listener.clone();
		let vals: Vec<f32> = match ai(a, 0) {
			AL_POSITION => l.position.to_vec(),
			AL_VELOCITY => l.velocity.to_vec(),
			AL_ORIENTATION => [l.at, l.up].concat(),
			_ => vec![l.gain],
		};
		drop(au);
		write_remaining_f32s(vm, a.get(1).copied().unwrap_or(NULL), &vals);
		Ok(v)
	});
	reg!(al10, "alDistanceModel", |au, vm, a| {
		let m = ai(a, 0);
		if m == AL_NONE || (AL_INVERSE_DISTANCE..=AL_EXPONENT_DISTANCE_CLAMPED).contains(&m) {
			au.distance_model = m;
		} else {
			au.set_error(AL_INVALID_VALUE);
		}
		Ok(v)
	});
	reg!(al10, "alDopplerFactor", |au, vm, a| {
		au.doppler_factor = af(a, 0);
		Ok(v)
	});
	reg!(al10, "alDopplerVelocity", |au, vm, a| {
		au.doppler_velocity = af(a, 0);
		Ok(v)
	});
	reg!("org/lwjgl/openal/AL11", "alSpeedOfSound", |au, vm, a| {
		au.speed_of_sound = af(a, 0);
		Ok(v)
	});
	for n in ["alEnable", "alDisable"] {
		reg!(al10, n, |au, vm, a| Ok(v));
	}
	reg!(al10, "alIsEnabled", |au, vm, a| Ok(Value::Int(0)));
	reg!(al10, "alGetInteger", |au, vm, a| {
		let g = get_global(&mut au, ai(a, 0));
		if a.len() > 1 {
			drop(au);
			buffers::write_i32s(vm, a[1].r(), &[g as i32]);
			return Ok(v);
		}
		Ok(Value::Int(g as i32))
	});
	reg!(al10, "alGetFloat", |au, vm, a| {
		let g = get_global(&mut au, ai(a, 0));
		if a.len() > 1 {
			drop(au);
			buffers::write_f32s(vm, a[1].r(), &[g]);
			return Ok(v);
		}
		Ok(Value::Float(g))
	});
	reg!(al10, "alGetDouble", |au, vm, a| Ok(if a.len() > 1 { v } else { Value::Double(get_global(&mut au, ai(a, 0)) as f64) }));
	reg!(al10, "alGetBoolean", |au, vm, a| Ok(Value::Int((get_global(&mut au, ai(a, 0)) != 0.0) as i32)));
	reg!(al10, "alGetString", |au, vm, a| {
		let s = match ai(a, 0) {
			AL_VENDOR => "vibeOS",
			AL_VERSION => "1.1 vibeOS",
			AL_RENDERER => "vibeOS software mixer",
			AL_EXTENSIONS => "",
			_ => {
				au.set_error(AL_INVALID_ENUM);
				return Ok(NULL);
			}
		};
		drop(au);
		Ok(vm.new_string(s)?.into())
	});
	reg!(al10, "alIsExtensionPresent", |au, vm, a| Ok(Value::Int(0)));
	reg!(al10, "alGetEnumValue", |au, vm, a| {
		Ok(Value::Int(match vm.extract_string(a[0]).as_str() {
			"AL_FORMAT_MONO8" => AL_FORMAT_MONO8,
			"AL_FORMAT_MONO16" => AL_FORMAT_MONO16,
			"AL_FORMAT_STEREO8" => AL_FORMAT_STEREO8,
			"AL_FORMAT_STEREO16" => AL_FORMAT_STEREO16,
			_ => 0,
		}))
	});
	let alc = "org/lwjgl/openal/ALC10";
	reg!(alc, "alcGetError", |au, vm, a| Ok(Value::Int(0)));
	reg!(alc, "alcGetString", |au, vm, a| {
		drop(au);
		Ok(vm.new_string("vibeOS")?.into())
	});
	reg!(alc, "alcIsExtensionPresent", |au, vm, a| Ok(Value::Int(0)));
	reg!(alc, "alcGetInteger", |au, vm, a| {
		let p = ai(a, 1);
		let val = match p {
			0x1000 | 0x1001 => 1,
			0x1007 => au.sample_rate as i32,
			_ => 0,
		};
		drop(au);
		write_remaining_i32s(vm, a.get(2).copied().unwrap_or(NULL), &[val]);
		Ok(v)
	});
	reg!(alc, "alcGetCurrentContext", |au, vm, a| Ok(NULL));
	for n in ["alcProcessContext", "alcSuspendContext"] {
		reg!(alc, n, |au, vm, a| Ok(v));
	}
}

// write at the buffer's position (honors position like the TS remainingInts views)
pub(crate) fn write_remaining_i32s(vm: &mut Vm, buf: Value, vals: &[i32]) {
	buffers::write_i32s(vm, buf.r(), vals);
}

pub(crate) fn write_remaining_f32s(vm: &mut Vm, buf: Value, vals: &[f32]) {
	buffers::write_f32s(vm, buf.r(), vals);
}
