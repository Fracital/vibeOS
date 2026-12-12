// javax.sound.sampled for any Java program: AudioSystem hands out SourceDataLine and Clip
// objects of two classes without bytecode whose methods are natives over the JavaAudio mixer,
// plus a RIFF WAVE reader for getAudioInputStream (the JDK finds its readers through service
// providers, which this VM does not load). Port of the javax.sound half of javaAudio.ts.

use crate::al::SharedAudio;
use crate::audio::*;
use crate::heap::{NativeData, Ref, Value, NULL};
use crate::vm::{ClassId, JResult, Throw, Vm};

const SDL_CLASS: &str = "vibeos/sound/DirectSourceDataLine";
const CLIP_CLASS: &str = "vibeos/sound/DirectClip";

#[derive(Clone)]
struct PcmFormat {
	rate: f32,
	bits: i32,
	channels: usize,
	signed: bool,
	big_endian: bool,
	frame_size: usize,
	obj: Option<Ref>,
}

struct LineState {
	clip: bool,
	format: Option<PcmFormat>,
	open: bool,
	running: bool,
	src: i32,
	buffer_bytes: usize,
	listeners: Vec<Ref>,
	frames: usize,
}

fn fail(vm: &mut Vm, cls: &str, msg: &str) -> Throw {
	vm.throwable(cls, Some(msg))
}

fn call(vm: &mut Vm, obj: Ref, name: &str, desc: &str, args: &[Value]) -> JResult<Value> {
	let cls = vm.class_name_of(obj).to_string();
	let mut full = vec![Value::Ref(Some(obj))];
	full.extend_from_slice(args);
	vm.invoke_virtual(&cls, name, desc, &full)
}

fn read_format(vm: &mut Vm, f: Value) -> JResult<PcmFormat> {
	let Some(f) = f.r() else { return Err(fail(vm, "java/lang/IllegalArgumentException", "null AudioFormat")) };
	let enc = call(vm, f, "getEncoding", "()Ljavax/sound/sampled/AudioFormat$Encoding;", &[])?;
	let enc_name = match enc.r() {
		Some(e) => {
			let s = call(vm, e, "toString", "()Ljava/lang/String;", &[])?;
			vm.extract_string(s)
		}
		None => "PCM_SIGNED".into(),
	};
	let rate = call(vm, f, "getSampleRate", "()F", &[])?.f();
	let bits = call(vm, f, "getSampleSizeInBits", "()I", &[])?.i();
	let channels = call(vm, f, "getChannels", "()I", &[])?.i();
	let big = call(vm, f, "isBigEndian", "()Z", &[])?.i() != 0;
	let ok = (enc_name == "PCM_SIGNED" || enc_name == "PCM_UNSIGNED") && (bits == 8 || bits == 16) && (channels == 1 || channels == 2) && (4000.0..=192000.0).contains(&rate);
	if !ok {
		let msg = format!("Unsupported audio format {enc_name} {rate} Hz, {bits} bit, {channels} channels");
		return Err(fail(vm, "java/lang/IllegalArgumentException", &msg));
	}
	Ok(PcmFormat { rate, bits, channels: channels as usize, signed: enc_name == "PCM_SIGNED", big_endian: big, frame_size: (bits as usize >> 3) * channels as usize, obj: Some(f) })
}

fn state(vm: &Vm, line: Value) -> Option<&LineState> {
	vm.native_any::<LineState>(line.r()?)
}

fn state_mut(vm: &mut Vm, line: Value) -> Option<&mut LineState> {
	vm.native_any_mut::<LineState>(line.r()?)
}

fn frame_position(au: &JavaAudio, st: &LineState) -> u64 {
	let Some(src) = au.sources.get(&st.src) else { return 0 };
	if !st.clip {
		return src.line.as_ref().map(|l| l.played_frames).unwrap_or(0) + src.offset.floor() as u64;
	}
	if src.current >= src.queue.len() && !src.queue.is_empty() {
		return st.frames as u64;
	}
	src.offset.floor() as u64
}

fn line_event(vm: &mut Vm, audio: &SharedAudio, line: Ref, ty: &str) -> JResult<()> {
	let listeners = match state(vm, line.into()) {
		Some(st) if !st.listeners.is_empty() => st.listeners.clone(),
		_ => return Ok(()),
	};
	let pos = {
		let st = state(vm, line.into()).unwrap();
		frame_position(&audio.borrow(), st)
	};
	let tc = vm.load_class("javax/sound/sampled/LineEvent$Type");
	if vm.class(tc).cf.is_none() {
		return Ok(());
	}
	vm.ensure_initialized(tc)?;
	let t = vm.get_static_raw(tc, ty, "Ljavax/sound/sampled/LineEvent$Type;");
	let ev = vm.create_object("javax/sound/sampled/LineEvent", None)?;
	vm.invoke_special(
		"javax/sound/sampled/LineEvent",
		"<init>",
		"(Ljavax/sound/sampled/Line;Ljavax/sound/sampled/LineEvent$Type;J)V",
		&[ev.into(), line.into(), t, Value::Long(pos as i64)],
	)?;
	for l in listeners {
		call(vm, l, "update", "(Ljavax/sound/sampled/LineEvent;)V", &[ev.into()])?;
	}
	Ok(())
}

fn make_line(vm: &mut Vm, clip: bool, format: Option<PcmFormat>) -> JResult<Value> {
	if let Some(f) = format.as_ref().and_then(|f| f.obj) {
		vm.pinned.push(f);
	}
	let st = LineState { clip, format, open: false, running: false, src: 0, buffer_bytes: 0, listeners: Vec::new(), frames: 0 };
	let r = vm.create_object(if clip { CLIP_CLASS } else { SDL_CLASS }, Some(NativeData::Any(Box::new(st))))?;
	vm.pinned.push(r);
	Ok(r.into())
}

fn line_class_name(vm: &mut Vm, info: Value) -> JResult<String> {
	let Some(i) = info.r() else { return Ok(String::new()) };
	let c = call(vm, i, "getLineClass", "()Ljava/lang/Class;", &[])?;
	Ok(vm.class_of_class_object(c.r()).map(|c| vm.class(c).name.to_string()).unwrap_or_default())
}

fn sdl_queued_frames(au: &JavaAudio, st: &LineState) -> usize {
	let Some(src) = au.sources.get(&st.src) else { return 0 };
	let f: usize = src.queue.iter().skip(src.current).map(|b| b.frames).sum();
	f.saturating_sub(src.offset.floor() as usize)
}

// block like the real API: pump the mixer and the other cooperative threads until cond holds
fn wait_for(vm: &mut Vm, audio: &SharedAudio, max_ms: f64, cond: &dyn Fn(&Vm, &JavaAudio) -> bool) {
	let start = crate::clock::millis_f64();
	audio.borrow_mut().pump(true);
	loop {
		if cond(vm, &audio.borrow()) || crate::clock::millis_f64() - start >= max_ms {
			return;
		}
		vm.pump_coop_threads();
		#[cfg(not(target_arch = "wasm32"))]
		std::thread::sleep(std::time::Duration::from_millis(4));
		audio.borrow_mut().pump(true);
	}
}

fn pcm_buffer(au: &mut JavaAudio, fmt: &PcmFormat, bytes: &[u8]) -> AlBuffer {
	let mut b = au.new_buffer();
	b.freq = fmt.rate as i32;
	b.channels = fmt.channels;
	b.bits = fmt.bits;
	b.format = match (fmt.channels, fmt.bits) {
		(2, 8) => AL_FORMAT_STEREO8,
		(2, _) => AL_FORMAT_STEREO16,
		(_, 8) => AL_FORMAT_MONO8,
		_ => AL_FORMAT_MONO16,
	};
	let data = decode_pcm(bytes, fmt.bits, fmt.channels, fmt.signed, !fmt.big_endian);
	b.frames = data.len() / fmt.channels;
	b.data = data.into();
	b
}

fn new_line_source(au: &mut JavaAudio, hooks: LineHooks) -> i32 {
	let id = au.gen_source();
	au.sources.get_mut(&id).unwrap().line = Some(hooks);
	id
}

fn read_stream_fully(vm: &mut Vm, stream: Ref, frame_size: usize, frame_len: i64) -> JResult<Vec<u8>> {
	let chunk = vm.new_prim_array(8, 65536)?;
	vm.pinned.push(chunk);
	let mut out = Vec::new();
	let limit = if frame_len > 0 { frame_len as usize * frame_size } else { usize::MAX };
	while out.len() < limit {
		let fs = frame_size.max(1);
		let want = (65536 - 65536 % fs).min(limit - out.len());
		let n = call(vm, stream, "read", "([BII)I", &[chunk.into(), Value::Int(0), Value::Int(want as i32)])?.i();
		if n <= 0 {
			break;
		}
		out.extend(vm.byte_array(Some(chunk)).unwrap()[..n as usize].iter().map(|&b| b as u8));
	}
	vm.pinned.retain(|r| *r != chunk);
	Ok(out)
}

fn start_clip(vm: &mut Vm, audio: &SharedAudio, line: Ref) -> JResult<()> {
	let (open, sid, running) = match state(vm, line.into()) {
		Some(s) => (s.open, s.src, s.running),
		None => return Ok(()),
	};
	if !open {
		return Ok(());
	}
	{
		let mut au = audio.borrow_mut();
		let Some(src) = au.sources.get(&sid) else { return Ok(()) };
		if src.current >= src.queue.len() {
			return Ok(());
		}
		if src.state == AL_PAUSED {
			au.sources.get_mut(&sid).unwrap().state = AL_PLAYING;
		} else if src.state != AL_PLAYING {
			let off = src.offset;
			au.play(sid);
			au.sources.get_mut(&sid).unwrap().offset = off;
		}
	}
	if !running {
		state_mut(vm, line.into()).unwrap().running = true;
		line_event(vm, audio, line, "START")?;
	}
	Ok(())
}

// raise STOP events for clips whose sources ran out during the last pumps
pub fn fire_line_ends(vm: &mut Vm) {
	let Some(audio) = vm.audio.clone() else { return };
	let ended: Vec<i32> = std::mem::take(&mut audio.borrow_mut().ended_lines);
	if ended.is_empty() {
		return;
	}
	let lines: Vec<Ref> = vm.pinned.iter().copied().filter(|r| state(vm, (*r).into()).is_some_and(|s| s.clip && ended.contains(&s.src))).collect();
	for l in lines {
		if let Some(st) = state_mut(vm, l.into()) {
			st.running = false;
		}
		let _ = line_event(vm, &audio, l, "STOP");
	}
}

pub fn register(vm: &mut Vm, audio: SharedAudio) {
	let ld = vm.load_class("javax/sound/sampled/SourceDataLine");
	let lc = vm.load_class("javax/sound/sampled/Clip");
	vm.define_synthetic_class(SDL_CLASS, vec![ld]);
	vm.define_synthetic_class(CLIP_CLASS, vec![lc]);
	macro_rules! reg {
		($cls:expr, $name:expr, |$au:ident, $vm:ident, $a:ident| $body:expr) => {{
			let $au = audio.clone();
			vm.register_native($cls, $name, "*", move |$vm: &mut Vm, $a: &[Value]| -> JResult<Value> {
				let _ = (&$vm, &$a, &$au);
				$body
			});
		}};
	}
	let v = Value::Void;
	let asys = "javax/sound/sampled/AudioSystem";
	reg!(asys, "getLine", |au, vm, a| {
		let name = line_class_name(vm, a[0])?;
		if name == "javax/sound/sampled/Clip" {
			return make_line(vm, true, None);
		}
		if matches!(name.as_str(), "javax/sound/sampled/SourceDataLine" | "javax/sound/sampled/DataLine" | "javax/sound/sampled/Line") {
			let mut fmt = None;
			if let Some(info) = a[0].r() {
				if vm.instance_of(Some(info), "javax/sound/sampled/DataLine$Info") {
					let arr = call(vm, info, "getFormats", "()[Ljavax/sound/sampled/AudioFormat;", &[])?;
					if let Some(first) = vm.ref_array(arr.r()).and_then(|x| x.first().copied().flatten()) {
						fmt = read_format(vm, first.into()).ok();
					}
				}
			}
			return make_line(vm, false, fmt);
		}
		let msg = format!("No line matching {} is supported.", name.replace('/', "."));
		Err(fail(vm, "java/lang/IllegalArgumentException", &msg))
	});
	reg!(asys, "isLineSupported", |au, vm, a| {
		let name = line_class_name(vm, a[0])?;
		Ok(Value::Int(matches!(name.as_str(), "javax/sound/sampled/Clip" | "javax/sound/sampled/SourceDataLine" | "javax/sound/sampled/DataLine") as i32))
	});
	reg!(asys, "getSourceDataLine", |au, vm, a| {
		let f = read_format(vm, a[0])?;
		make_line(vm, false, Some(f))
	});
	reg!(asys, "getClip", |au, vm, a| make_line(vm, true, None));
	reg!(asys, "getMixerInfo", |au, vm, a| Ok(vm.new_obj_array("javax/sound/sampled/Mixer$Info", 0)?.into()));
	reg!(asys, "getSourceLineInfo", |au, vm, a| Ok(vm.new_obj_array("javax/sound/sampled/Line$Info", 0)?.into()));
	reg!(asys, "getTargetLineInfo", |au, vm, a| Ok(vm.new_obj_array("javax/sound/sampled/Line$Info", 0)?.into()));
	reg!(asys, "getAudioInputStream", |au, vm, a| {
		let arg = a[a.len() - 1];
		let Some(r) = arg.r() else { return Err(fail(vm, "java/lang/NullPointerException", "null source")) };
		if a.len() == 2 {
			// format conversion: the stream is already in a format the lines accept
			return Ok(arg);
		}
		let stream = if vm.instance_of(Some(r), "java/io/File") {
			let fis = vm.create_object("java/io/FileInputStream", None)?;
			vm.invoke_special("java/io/FileInputStream", "<init>", "(Ljava/io/File;)V", &[fis.into(), arg])?;
			fis
		} else if vm.instance_of(Some(r), "java/net/URL") {
			call(vm, r, "openStream", "()Ljava/io/InputStream;", &[])?.r().ok_or_else(|| vm.npe("openStream"))?
		} else {
			r
		};
		vm.pinned.push(stream);
		let bytes = read_stream_fully(vm, stream, 1, 0);
		vm.pinned.retain(|x| *x != stream);
		let Some(w) = parse_wav(&bytes?) else {
			return Err(fail(vm, "javax/sound/sampled/UnsupportedAudioFileException", "could not get audio input stream from input stream (only RIFF WAVE PCM is supported)"));
		};
		let fmt = vm.create_object("javax/sound/sampled/AudioFormat", None)?;
		vm.invoke_special(
			"javax/sound/sampled/AudioFormat",
			"<init>",
			"(FIIZZ)V",
			&[fmt.into(), Value::Float(w.rate as f32), Value::Int(w.bits), Value::Int(w.channels as i32), Value::Int((w.bits > 8) as i32), Value::Int(0)],
		)?;
		let pcm = vm.new_byte_array(&w.data);
		let bais = vm.create_object("java/io/ByteArrayInputStream", None)?;
		vm.invoke_special("java/io/ByteArrayInputStream", "<init>", "([B)V", &[bais.into(), pcm.into()])?;
		let ais = vm.create_object("javax/sound/sampled/AudioInputStream", None)?;
		let frames = w.data.len() / ((w.bits as usize >> 3) * w.channels).max(1);
		vm.invoke_special(
			"javax/sound/sampled/AudioInputStream",
			"<init>",
			"(Ljava/io/InputStream;Ljavax/sound/sampled/AudioFormat;J)V",
			&[ais.into(), bais.into(), fmt.into(), Value::Long(frames as i64)],
		)?;
		Ok(ais.into())
	});

	for cls in [SDL_CLASS, CLIP_CLASS] {
		reg!(cls, "isOpen", |au, vm, a| Ok(Value::Int(state(vm, a[0]).is_some_and(|s| s.open) as i32)));
		reg!(cls, "isRunning", |au, vm, a| {
			au.borrow_mut().pump(false);
			let Some(st) = state(vm, a[0]) else { return Ok(Value::Int(0)) };
			let a2 = au.borrow();
			let Some(src) = a2.sources.get(&st.src).filter(|_| st.running) else { return Ok(Value::Int(0)) };
			Ok(Value::Int(if st.clip { (src.state == AL_PLAYING) as i32 } else { (!src.queue.is_empty()) as i32 }))
		});
		reg!(cls, "isActive", |au, vm, a| {
			au.borrow_mut().pump(false);
			let Some(st) = state(vm, a[0]) else { return Ok(Value::Int(0)) };
			let a2 = au.borrow();
			Ok(Value::Int(a2.sources.get(&st.src).is_some_and(|s| st.running && s.state == AL_PLAYING && !s.queue.is_empty()) as i32))
		});
		reg!(cls, "getFormat", |au, vm, a| Ok(Value::Ref(state(vm, a[0]).and_then(|s| s.format.as_ref()).and_then(|f| f.obj))));
		reg!(cls, "getBufferSize", |au, vm, a| Ok(Value::Int(state(vm, a[0]).map(|s| s.buffer_bytes as i32).unwrap_or(0))));
		reg!(cls, "getLevel", |au, vm, a| Ok(Value::Float(-1.0)));
		reg!(cls, "getFramePosition", |au, vm, a| {
			au.borrow_mut().pump(false);
			Ok(Value::Int(state(vm, a[0]).map(|s| frame_position(&au.borrow(), s) as i32).unwrap_or(0)))
		});
		reg!(cls, "getLongFramePosition", |au, vm, a| {
			au.borrow_mut().pump(false);
			Ok(Value::Long(state(vm, a[0]).map(|s| frame_position(&au.borrow(), s) as i64).unwrap_or(0)))
		});
		reg!(cls, "getMicrosecondPosition", |au, vm, a| {
			au.borrow_mut().pump(false);
			let us = state(vm, a[0]).and_then(|s| s.format.as_ref().map(|f| (frame_position(&au.borrow(), s) as f64 * 1e6 / f.rate as f64) as i64)).unwrap_or(0);
			Ok(Value::Long(us))
		});
		reg!(cls, "addLineListener", |au, vm, a| {
			if let Some(l) = a.get(1).and_then(|x| x.r()) {
				vm.pinned.push(l);
				if let Some(st) = state_mut(vm, a[0]) {
					st.listeners.push(l);
				}
			}
			Ok(v)
		});
		reg!(cls, "removeLineListener", |au, vm, a| {
			let l = a.get(1).and_then(|x| x.r());
			if let Some(st) = state_mut(vm, a[0]) {
				st.listeners.retain(|x| Some(*x) != l);
			}
			Ok(v)
		});
		reg!(cls, "isControlSupported", |au, vm, a| Ok(Value::Int(0)));
		reg!(cls, "getControls", |au, vm, a| Ok(vm.new_obj_array("javax/sound/sampled/Control", 0)?.into()));
		reg!(cls, "getControl", |au, vm, a| {
			let t = match a.get(1).and_then(|x| x.r()) {
				Some(t) => {
					let s = call(vm, t, "toString", "()Ljava/lang/String;", &[])?;
					vm.extract_string(s)
				}
				None => "null".into(),
			};
			Err(fail(vm, "java/lang/IllegalArgumentException", &format!("Unsupported control type: {t}")))
		});
		reg!(cls, "close", |au, vm, a| {
			let Some(st) = state_mut(vm, a[0]) else { return Ok(v) };
			if !st.open {
				return Ok(v);
			}
			st.open = false;
			st.running = false;
			let sid = std::mem::replace(&mut st.src, 0);
			au.borrow_mut().sources.remove(&sid);
			line_event(vm, &au, a[0].r().unwrap(), "CLOSE")?;
			Ok(v)
		});
		reg!(cls, "stop", |au, vm, a| {
			let Some(st) = state_mut(vm, a[0]) else { return Ok(v) };
			if !st.running {
				return Ok(v);
			}
			st.running = false;
			let sid = st.src;
			au.borrow_mut().pause(sid);
			line_event(vm, &au, a[0].r().unwrap(), "STOP")?;
			Ok(v)
		});
		reg!(cls, "toString", |au, vm, a| {
			let s = if state(vm, a[0]).is_some_and(|s| s.clip) { "vibeOS Clip" } else { "vibeOS SourceDataLine" };
			Ok(vm.new_string(s)?.into())
		});
		reg!(cls, "hashCode", |au, vm, a| Ok(Value::Int(a[0].r().map(|r| vm.heap.get(r).id as i32).unwrap_or(0))));
		reg!(cls, "equals", |au, vm, a| Ok(Value::Int((a[0].r() == a.get(1).and_then(|x| x.r())) as i32)));
	}

	reg!(SDL_CLASS, "open", |au, vm, a| {
		if state(vm, a[0]).is_none_or(|s| s.open) {
			return Ok(v);
		}
		let fmt = if a.len() > 1 && !a[1].is_null() { Some(read_format(vm, a[1])?) } else { state(vm, a[0]).unwrap().format.clone() };
		let Some(fmt) = fmt else { return Err(fail(vm, "java/lang/IllegalArgumentException", "no AudioFormat for SourceDataLine.open()")) };
		if let Some(f) = fmt.obj {
			vm.pinned.push(f);
		}
		let requested = if a.len() > 2 { a[2].i() } else { 0 };
		// the JDK's DirectAudioDevice defaults to half a second of audio
		let size = if requested > 0 { requested as usize } else { (fmt.rate as usize / 2) * fmt.frame_size };
		let sid = new_line_source(&mut au.borrow_mut(), LineHooks { drop_processed: true, hold_when_empty: true, ..Default::default() });
		let st = state_mut(vm, a[0]).unwrap();
		st.buffer_bytes = (size - size % fmt.frame_size).max(fmt.frame_size);
		st.format = Some(fmt);
		st.src = sid;
		st.open = true;
		line_event(vm, &au, a[0].r().unwrap(), "OPEN")?;
		Ok(v)
	});
	reg!(SDL_CLASS, "start", |au, vm, a| {
		let Some(st) = state_mut(vm, a[0]) else { return Ok(v) };
		if !st.open || st.running || st.src == 0 {
			return Ok(v);
		}
		st.running = true;
		let sid = st.src;
		au.borrow_mut().play(sid);
		line_event(vm, &au, a[0].r().unwrap(), "START")?;
		Ok(v)
	});
	reg!(SDL_CLASS, "write", |au, vm, a| {
		let Some(arr) = vm.byte_array(a.get(1).and_then(|x| x.r())).map(|b| b.to_vec()) else {
			return Err(fail(vm, "java/lang/NullPointerException", "null buffer"));
		};
		let (off, mut len) = (a.get(2).map(|x| x.i()).unwrap_or(0), a.get(3).map(|x| x.i()).unwrap_or(0));
		if off < 0 || len < 0 || off as usize + len as usize > arr.len() {
			return Err(fail(vm, "java/lang/ArrayIndexOutOfBoundsException", &format!("{off}+{len} > {}", arr.len())));
		}
		let Some((fmt, running, cap)) = state(vm, a[0]).filter(|s| s.open && s.src != 0).and_then(|s| s.format.clone().map(|f| (f, s.running, s.buffer_bytes))) else {
			return Ok(Value::Int(0));
		};
		len -= len % fmt.frame_size as i32;
		if len == 0 {
			return Ok(Value::Int(0));
		}
		let frames = len as usize / fmt.frame_size;
		let capacity = cap / fmt.frame_size;
		if running {
			// block until the chunk fits; a chunk larger than the buffer waits for an empty queue
			let room = capacity.max(frames);
			let line = a[0];
			wait_for(vm, &au, 10000.0, &|vm, aud| match state(vm, line) {
				Some(s) => !s.running || !s.open || sdl_queued_frames(aud, s) + frames <= room,
				None => true,
			});
		}
		let Some(sid) = state(vm, a[0]).filter(|s| s.open).map(|s| s.src) else { return Ok(Value::Int(0)) };
		let bytes: Vec<u8> = arr[off as usize..(off + len) as usize].iter().map(|&b| b as u8).collect();
		let mut aud = au.borrow_mut();
		let buf = pcm_buffer(&mut aud, &fmt, &bytes);
		if let Some(src) = aud.sources.get_mut(&sid) {
			src.queue.push(buf);
			src.ty = AL_STREAMING;
		}
		Ok(Value::Int(len))
	});
	reg!(SDL_CLASS, "available", |au, vm, a| {
		au.borrow_mut().pump(false);
		let Some(st) = state(vm, a[0]).filter(|s| s.open) else { return Ok(Value::Int(0)) };
		let Some(f) = &st.format else { return Ok(Value::Int(0)) };
		let q = sdl_queued_frames(&au.borrow(), st) * f.frame_size;
		Ok(Value::Int(st.buffer_bytes.saturating_sub(q) as i32))
	});
	reg!(SDL_CLASS, "drain", |au, vm, a| {
		if !state(vm, a[0]).is_some_and(|s| s.open && s.running) {
			return Ok(v);
		}
		let line = a[0];
		wait_for(vm, &au, 2000.0, &|vm, aud| match state(vm, line) {
			Some(s) => !s.running || !s.open || sdl_queued_frames(aud, s) == 0,
			None => true,
		});
		Ok(v)
	});
	reg!(SDL_CLASS, "flush", |au, vm, a| {
		let Some(st) = state(vm, a[0]) else { return Ok(v) };
		let played = frame_position(&au.borrow(), st);
		let sid = st.src;
		if let Some(src) = au.borrow_mut().sources.get_mut(&sid) {
			src.queue.clear();
			src.current = 0;
			src.offset = 0.0;
			if let Some(l) = src.line.as_mut() {
				l.played_frames = played;
			}
		}
		Ok(v)
	});

	reg!(CLIP_CLASS, "open", |au, vm, a| {
		if state(vm, a[0]).is_some_and(|s| s.open) {
			return Err(fail(vm, "java/lang/IllegalStateException", "Clip is already open"));
		}
		let (fmt, bytes) = if a.len() == 2 {
			let Some(stream) = a[1].r() else { return Err(fail(vm, "java/lang/NullPointerException", "null AudioInputStream")) };
			let f = call(vm, stream, "getFormat", "()Ljavax/sound/sampled/AudioFormat;", &[])?;
			let fmt = read_format(vm, f)?;
			let fl = call(vm, stream, "getFrameLength", "()J", &[])?.j();
			let bytes = read_stream_fully(vm, stream, fmt.frame_size, fl)?;
			(fmt, bytes)
		} else {
			let fmt = read_format(vm, a[1])?;
			let Some(arr) = vm.byte_array(a.get(2).and_then(|x| x.r())) else { return Err(fail(vm, "java/lang/NullPointerException", "null data")) };
			let (off, len) = (a[3].i().max(0) as usize, a[4].i().max(0) as usize);
			let end = (off + len).min(arr.len());
			let bytes = arr[off.min(end)..end].iter().map(|&b| b as u8).collect();
			(fmt, bytes)
		};
		if let Some(f) = fmt.obj {
			vm.pinned.push(f);
		}
		let (sid, frames) = {
			let mut aud = au.borrow_mut();
			let buf = pcm_buffer(&mut aud, &fmt, &bytes);
			let frames = buf.frames;
			let sid = new_line_source(&mut aud, LineHooks::default());
			let src = aud.sources.get_mut(&sid).unwrap();
			src.queue = vec![buf];
			src.ty = AL_STATIC;
			(sid, frames)
		};
		let st = state_mut(vm, a[0]).unwrap();
		st.buffer_bytes = frames * fmt.frame_size;
		st.format = Some(fmt);
		st.frames = frames;
		st.src = sid;
		st.open = true;
		line_event(vm, &au, a[0].r().unwrap(), "OPEN")?;
		Ok(v)
	});
	reg!(CLIP_CLASS, "start", |au, vm, a| {
		start_clip(vm, &au, a[0].r().unwrap())?;
		Ok(v)
	});
	reg!(CLIP_CLASS, "loop", |au, vm, a| {
		let Some(sid) = state(vm, a[0]).map(|s| s.src) else { return Ok(v) };
		let count = a.get(1).map(|x| x.i()).unwrap_or(0);
		if let Some(src) = au.borrow_mut().sources.get_mut(&sid) {
			src.looping = count < 0;
			if let Some(l) = src.line.as_mut() {
				l.loops_left = count.max(0);
			}
		}
		start_clip(vm, &au, a[0].r().unwrap())?;
		Ok(v)
	});
	reg!(CLIP_CLASS, "setLoopPoints", |au, vm, a| Ok(v));
	reg!(CLIP_CLASS, "getFrameLength", |au, vm, a| Ok(Value::Int(state(vm, a[0]).map(|s| s.frames as i32).unwrap_or(0))));
	reg!(CLIP_CLASS, "getMicrosecondLength", |au, vm, a| {
		Ok(Value::Long(state(vm, a[0]).and_then(|s| s.format.as_ref().map(|f| (s.frames as f64 * 1e6 / f.rate as f64) as i64)).unwrap_or(0)))
	});
	fn set_clip_frame(vm: &mut Vm, au: &SharedAudio, line: Value, frame: i64) {
		let Some((sid, total)) = state(vm, line).map(|s| (s.src, s.frames)) else { return };
		let mut aud = au.borrow_mut();
		let Some(src) = aud.sources.get_mut(&sid) else { return };
		let f = frame.clamp(0, total as i64) as usize;
		if f >= total {
			src.current = src.queue.len();
			src.offset = 0.0;
			return;
		}
		src.current = 0;
		src.offset = f as f64;
		if src.state == AL_STOPPED {
			src.state = AL_INITIAL;
		}
	}
	reg!(CLIP_CLASS, "setFramePosition", |au, vm, a| {
		set_clip_frame(vm, &au, a[0], a[1].i() as i64);
		Ok(v)
	});
	reg!(CLIP_CLASS, "setMicrosecondPosition", |au, vm, a| {
		if let Some(rate) = state(vm, a[0]).and_then(|s| s.format.as_ref().map(|f| f.rate)) {
			set_clip_frame(vm, &au, a[0], (a[1].j() as f64 * rate as f64 / 1e6) as i64);
		}
		Ok(v)
	});
	reg!(CLIP_CLASS, "available", |au, vm, a| Ok(Value::Int(0)));
	reg!(CLIP_CLASS, "flush", |au, vm, a| Ok(v));
	reg!(CLIP_CLASS, "drain", |au, vm, a| {
		let Some((sid, frames, rate, running)) = state(vm, a[0]).and_then(|s| s.format.as_ref().map(|f| (s.src, s.frames, f.rate, s.running))) else { return Ok(v) };
		let (looping, offset, loops) = match au.borrow().sources.get(&sid) {
			Some(s) => (s.looping, s.offset, s.line.as_ref().map(|l| l.loops_left).unwrap_or(0)),
			None => return Ok(v),
		};
		if !running || looping {
			return Ok(v);
		}
		let remaining = (frames as f64 - offset) / rate as f64 * 1000.0 * (1 + loops) as f64;
		wait_for(vm, &au, (remaining + 100.0).min(30000.0), &|_, aud| aud.sources.get(&sid).is_none_or(|s| s.state != AL_PLAYING));
		Ok(v)
	});
	let _ = (NULL, ClassId(0));
}
