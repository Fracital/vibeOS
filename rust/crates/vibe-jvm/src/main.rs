// vibe-jvm command line: run a main class from jars and class files.
//
//   vibe-jvm [--cp a.jar:b.jar:Dir.class] [--max-insns N] [--no-jit] [--stats] Main [args...]
//
// Each stdout/stderr call of the guest prints as one line, like console.log in the TS JVM.

use std::time::Instant;

use vibe_jvm::{ClassPath, Vm, VmOptions};

fn main() {
	// deep Java recursion runs on the host stack
	let child = std::thread::Builder::new().stack_size(1 << 30).spawn(real_main).expect("spawn VM thread");
	let code = child.join().unwrap_or(70);
	std::process::exit(code);
}

fn real_main() -> i32 {
	let mut args: Vec<String> = std::env::args().skip(1).collect();
	let mut cp = ClassPath::new();
	let mut opts = VmOptions::default();
	let mut stats = false;
	let mut lwjgl = false;
	let mut frames: u64 = 0;
	let mut gl_kind = String::from("null");
	let mut audio_wav: Option<String> = None;
	let mut vfs: Vec<(String, String)> = Vec::new();
	let mut dump: Vec<(u64, String)> = Vec::new();
	// --input "450:move:427,236;451:down:0;452:up:0;600:key:KeyW:1" (frame:action), screen pixels top-down
	let mut input: Vec<(u64, String)> = Vec::new();
	// --fps-window A:B prints the frame rate between frames A and B (in-game measurement)
	let mut fps_window: Option<(u64, u64)> = None;
	while let Some(a) = args.first().cloned() {
		if !a.starts_with("--") {
			break;
		}
		args.remove(0);
		match a.as_str() {
			"--cp" => {
				let list = args.remove(0);
				for p in list.split(':').filter(|p| !p.is_empty()) {
					let bytes = match std::fs::read(p) {
						Ok(b) => b,
						Err(e) => {
							eprintln!("vibe-jvm: {p}: {e}");
							return 2;
						}
					};
					let res = if p.ends_with(".class") {
						cp.add_class_bytes(bytes).map(|_| ())
					} else {
						cp.add_jar(bytes, p.rsplit('/').next().unwrap_or(p)).map(|_| ())
					};
					if let Err(e) = res {
						eprintln!("vibe-jvm: {p}: {e}");
						return 2;
					}
				}
			}
			"--max-insns" => opts.max_instructions = args.remove(0).parse().unwrap_or(u64::MAX),
			"--jit-threshold" => opts.jit_threshold = args.remove(0).parse().unwrap_or(16),
			"--no-jit" => opts.jit = false,
			"--stats" => stats = true,
			"--lwjgl" => lwjgl = true,
			"--frames" => frames = args.remove(0).parse().unwrap_or(0),
			"--gl" => gl_kind = args.remove(0),
			"--fps-window" => {
				// frames A:B, or tA:tB in ms after the first frame (the run stops at tB)
				let w = args.remove(0);
				let (a, b) = w.split_once(':').unwrap_or(("0", "0"));
				let p = |x: &str| match x.strip_prefix('t') {
					Some(ms) => (1u64 << 63) | ms.parse::<u64>().unwrap_or(0),
					None => x.parse().unwrap_or(0),
				};
				fps_window = Some((p(a), p(b)));
			}
			"--audio-wav" => audio_wav = Some(args.remove(0)),
			"--audio-pulse" => audio_wav = Some(String::from("pulse:")),
			// --vfs HOSTDIR 'C:\\Users\\Player\\.minecraft\\assets': copy a host tree into the guest C:\\
			"--vfs" => {
				let h = args.remove(0);
				let g = args.remove(0);
				vfs.push((h, g));
			}
			"--input" => {
				for item in args.remove(0).split(';').filter(|s| !s.is_empty()) {
					// "t<ms>:" fires that many ms after the first frame, so clicks do not depend on fps
					if let Some((f, act)) = item.split_once(':') {
						let f = f.trim();
						let key = match f.strip_prefix('t') {
							Some(ms) => (1u64 << 63) | ms.parse::<u64>().unwrap_or(0),
							None => f.parse().unwrap_or(0),
						};
						input.push((key, act.to_string()));
					}
				}
			}
			"--dump-frame" => {
				let n = args.remove(0).parse().unwrap_or(1);
				dump.push((n, args.remove(0)));
			}
			_ => {
				eprintln!("vibe-jvm: unknown option {a}");
				return 2;
			}
		}
	}
	if let Some(i) = args.iter().position(|a| a == "javap") {
		return javap(&cp, &args[i + 1..]);
	}
	let Some(main_class) = args.first().cloned() else {
		eprintln!("usage: vibe-jvm [--cp path:...] [--max-insns N] [--no-jit] [--stats] MainClass [args...]");
		return 2;
	};
	let rest: Vec<&str> = args[1..].iter().map(|s| s.as_str()).collect();
	let t0_ms = vibe_jvm::clock::millis_f64();
	let t0 = Instant::now();
	let mut vm = Vm::new(cp, opts);
	if let Some(n) = std::env::var("VIBE_JVM_GC_MIN").ok().and_then(|v| v.parse().ok()) {
		vm.gc_min_threshold = n;
		vm.gc_threshold = n;
	}
	for (host, guest) in &vfs {
		import_vfs(&mut vm, std::path::Path::new(host), guest);
	}
	#[cfg(feature = "pulse")]
	if audio_wav.as_deref() == Some("pulse:") {
		match vibe_jvm::pulse::PulseSink::open("vibe-jvm", 48000) {
			Ok(s) => vm.audio.as_ref().unwrap().borrow_mut().set_output(48000, Box::new(s)),
			Err(e) => eprintln!("vibe-jvm: audio: {e}"),
		}
		audio_wav = None;
	}
	if let Some(p) = audio_wav.as_deref().filter(|p| *p != "pulse:") {
		match vibe_jvm::audio::WavSink::create(p, 48000) {
			Ok(s) => vm.audio.as_ref().unwrap().borrow_mut().set_output(48000, Box::new(s)),
			Err(e) => eprintln!("vibe-jvm: {p}: {e}"),
		}
	}
	if std::env::var_os("VIBE_JVM_PROF").is_some() {
		vm.enable_profiler();
	}
	let bridge = if lwjgl || frames > 0 || gl_kind != "null" {
		let backend: Box<dyn vibe_jvm::gl::GlBackend> = match gl_kind.as_str() {
			#[cfg(feature = "egl")]
			"egl" => match vibe_jvm::egl::create_gles(854, 480) {
				Ok((g, info)) => {
					eprintln!("[vibe-jvm] EGL {} / {}", info.vendor, info.renderer);
					Box::new(g)
				}
				Err(e) => {
					eprintln!("vibe-jvm: EGL: {e}");
					return 2;
				}
			},
			"null" => Box::new(vibe_jvm::gl::NullGl),
			k => {
				eprintln!("vibe-jvm: unknown --gl backend {k} (built without the egl feature?)");
				return 2;
			}
		};
		let b = std::rc::Rc::new(std::cell::RefCell::new(vibe_jvm::lwjgl::Bridge::new(backend)));
		vibe_jvm::lwjgl::attach(&mut vm, b.clone());
		b.borrow_mut().frame_limit = frames;
		b.borrow_mut().trace_frame = std::env::var("VIBE_JVM_GL_TRACE").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
		if !dump.is_empty() || !input.is_empty() || fps_window.is_some() {
			let mut win_start = 0u64;
			let mut win_frame = 0u64;
			let mut fps_window = fps_window;
			let mut input = input;
			b.borrow_mut().on_frame = Some(Box::new(move |br| {
				if let Some((fa, fb)) = fps_window {
					let t = br.first_frame_at.map(|t| (vibe_jvm::clock::nanos() - t) / 1_000_000).unwrap_or(0);
					let timed = fa >> 63 == 1;
					let hit = |k: u64| if timed { t >= (k & !(1u64 << 63)) } else { br.frame_count == k };
					if win_start == 0 && hit(fa) {
						win_start = vibe_jvm::clock::nanos();
						win_frame = br.frame_count;
					}
					if win_start > 0 && hit(fb) {
						let s = (vibe_jvm::clock::nanos() - win_start) as f64 / 1e9;
						let n = br.frame_count - win_frame;
						eprintln!("[vibe-jvm] fps window: {n} frames in {s:.1} s = {:.2} fps", n as f64 / s);
						win_start = 0;
						fps_window = None;
						br.close_requested = true;
						br.frame_limit = br.frame_count + 1;
					}
				}
				let since_first = br.first_frame_at.map(|t| (vibe_jvm::clock::nanos() - t) / 1_000_000).unwrap_or(0);
				for (n, act) in input.iter_mut() {
					if *n == u64::MAX {
						continue;
					}
					if *n >> 63 == 1 {
						if since_first < (*n & !(1u64 << 63)) {
							continue;
						}
						*n = u64::MAX;
					} else if br.frame_count != *n {
						continue;
					}
					let parts: Vec<&str> = act.split(':').collect();
					match parts.as_slice() {
						["move", xy] => {
							let (x, y) = xy.split_once(',').unwrap_or(("0", "0"));
							let (x, y) = (x.parse().unwrap_or(0), y.parse().unwrap_or(0));
							let (dx, dy) = (x - br.mouse_x, y - (br.height - br.mouse_y));
							br.push_mouse_move(x, y, dx, dy);
						}
						["down", b] => br.push_mouse_button(b.parse().unwrap_or(0), true),
						["up", b] => br.push_mouse_button(b.parse().unwrap_or(0), false),
						["key", code, st] => br.push_key(code, *st == "1", None),
						["char", c] => {
							if let Some(ch) = c.chars().next() {
								br.push_key("", true, Some(ch));
							}
						}
						_ => eprintln!("[vibe-jvm] bad input action {act}"),
					}
				}
				for (n, path) in &dump {
					if br.frame_count == *n {
						let (w, h) = (br.width, br.height);
						if let Some(px) = br.gl.read_frame(w, h) {
							let _ = std::fs::write(path, vibe_jvm::gl::encode_png(w as u32, h as u32, &px));
							eprintln!("[vibe-jvm] frame {n} -> {path}");
						}
					}
				}
			}));
		}
		Some(b)
	} else {
		None
	};
	let t_boot = t0.elapsed();
	let r = vm.run_main(&main_class, &rest);
	let t_run = t0.elapsed() - t_boot;
	let code = match r {
		Ok(()) => 0,
		Err(t) => {
			let d = vm.describe_throw(&t);
			eprintln!("Exception in thread \"main\" {d}");
			1
		}
	};
	if vm.prof.is_some() {
		eprint!("{}", vm.profile_report());
	}
	if stats {
		if let Some(b) = &bridge {
			let b = b.borrow();
			let since = b.first_frame_at.map(|t| (vibe_jvm::clock::nanos() - t) as f64 / 1e9).unwrap_or(0.0);
			let fps = if b.frame_count > 1 && since > 0.0 { (b.frame_count - 1) as f64 / since } else { 0.0 };
			eprintln!(
				"[vibe-jvm] lwjgl frames={} draws={} verts={} first_frame={:.1}ms fps_after_first={:.1}",
				b.frame_count,
				b.draw_calls,
				b.vertices_submitted,
				b.first_frame_at.map(|t| t as f64 / 1e6 - t0_ms).unwrap_or(0.0),
				fps
			);
		}
		if let Some(a) = &vm.audio {
			let a = a.borrow();
			let st = &a.stats;
			let rms = if st.samples_posted > 0 { (st.sum_squares / st.samples_posted as f64).sqrt() } else { 0.0 };
			eprintln!(
				"[vibe-jvm] audio sources={} buffers={} queued={} static={} plays={} rendered_frames={} nonzero={} of {} rms={:.4} peak={:.3}",
				st.sources_created, st.buffers_created, st.buffers_queued, st.static_attaches, st.plays, st.frames_rendered, st.non_zero_samples, st.samples_posted, rms, st.peak
			);
		}
		let g = &vm.gc_stats;
		eprintln!("[vibe-jvm] gc collections={} freed={} live={} heap_slots={} gc_ms={:.1}", g.collections, g.freed, g.last_live, vm.heap.objs.len(), g.total_ns as f64 / 1e6);
		let s = &vm.stats;
		let secs = t_run.as_secs_f64();
		eprintln!(
			"[vibe-jvm] classes={} insns={} interp_calls={} jit_calls={} compiled={} server_ticks={} boot={:.1}ms run={:.1}ms mips={:.1}",
			s.classes_loaded,
			s.instructions_executed,
			s.interpreter_invocations,
			s.jit_invocations,
			s.compiled_methods,
			s.server_ticks,
			t_boot.as_secs_f64() * 1e3,
			secs * 1e3,
			s.instructions_executed as f64 / secs.max(1e-9) / 1e6
		);
	}
	code
}

const OPNAMES: &str = "nop aconst_null iconst_m1 iconst_0 iconst_1 iconst_2 iconst_3 iconst_4 iconst_5 lconst_0 lconst_1 fconst_0 fconst_1 fconst_2 dconst_0 dconst_1 bipush sipush ldc ldc_w ldc2_w iload lload fload dload aload iload_0 iload_1 iload_2 iload_3 lload_0 lload_1 lload_2 lload_3 fload_0 fload_1 fload_2 fload_3 dload_0 dload_1 dload_2 dload_3 aload_0 aload_1 aload_2 aload_3 iaload laload faload daload aaload baload caload saload istore lstore fstore dstore astore istore_0 istore_1 istore_2 istore_3 lstore_0 lstore_1 lstore_2 lstore_3 fstore_0 fstore_1 fstore_2 fstore_3 dstore_0 dstore_1 dstore_2 dstore_3 astore_0 astore_1 astore_2 astore_3 iastore lastore fastore dastore aastore bastore castore sastore pop pop2 dup dup_x1 dup_x2 dup2 dup2_x1 dup2_x2 swap iadd ladd fadd dadd isub lsub fsub dsub imul lmul fmul dmul idiv ldiv fdiv ddiv irem lrem frem drem ineg lneg fneg dneg ishl lshl ishr lshr iushr lushr iand land ior lor ixor lxor iinc i2l i2f i2d l2i l2f l2d f2i f2l f2d d2i d2l d2f i2b i2c i2s lcmp fcmpl fcmpg dcmpl dcmpg ifeq ifne iflt ifge ifgt ifle if_icmpeq if_icmpne if_icmplt if_icmpge if_icmpgt if_icmple if_acmpeq if_acmpne goto jsr ret tableswitch lookupswitch ireturn lreturn freturn dreturn areturn return getstatic putstatic getfield putfield invokevirtual invokespecial invokestatic invokeinterface invokedynamic new newarray anewarray arraylength athrow checkcast instanceof monitorenter monitorexit wide multianewarray ifnull ifnonnull goto_w jsr_w";

// vibe-jvm --cp ... javap [-c] Class [Class...]: members, and with -c the bytecode
fn javap(cp: &ClassPath, args: &[String]) -> i32 {
	let names: Vec<&str> = OPNAMES.split(' ').collect();
	let code = args.iter().any(|a| a == "-c");
	for cls in args.iter().filter(|a| *a != "-c") {
		let Some(cf) = cp.load_class(cls) else {
			println!("{cls}: not found");
			continue;
		};
		println!("class {} extends {} implements {:?} flags=0x{:x}", cf.this_class, cf.super_class.as_deref().unwrap_or("-"), cf.interfaces, cf.access_flags);
		for f in &cf.fields {
			println!("  field 0x{:04x} {}:{}", f.access_flags, f.name, f.descriptor);
		}
		for m in &cf.methods {
			println!("  method 0x{:04x} {}{}", m.access_flags, m.name, m.descriptor);
			let (true, Some(c)) = (code, &m.code) else { continue };
			let b = cf.code_bytes(c);
			let mut pc = 0;
			while pc < b.len() {
				let op = b[pc] as usize;
				let len = vibe_jvm::classfile::insn_length(b, pc);
				let mut extra = String::new();
				if matches!(op, 0xb2..=0xb9) || op == 0xbb || op == 0xbd || op == 0xc0 || op == 0xc1 || op == 0x12 || op == 0x13 || op == 0x14 {
					let idx = if op == 0x12 { b[pc + 1] as u16 } else { u16::from_be_bytes([b[pc + 1], b[pc + 2]]) };
					extra = match cf.cp.get(idx as usize) {
						Some(vibe_jvm::classfile::Cp::Class(_)) => cf.class_name(idx).map(|s| s.to_string()).unwrap_or_default(),
						Some(vibe_jvm::classfile::Cp::String(si)) => format!("{:?}", cf.utf8(*si).map(|s| s.to_string()).unwrap_or_default()),
						Some(vibe_jvm::classfile::Cp::Integer(v)) => v.to_string(),
						Some(vibe_jvm::classfile::Cp::Float(v)) => format!("{v}f"),
						Some(vibe_jvm::classfile::Cp::Long(v)) => format!("{v}L"),
						Some(vibe_jvm::classfile::Cp::Double(v)) => format!("{v}d"),
						_ => cf.member_ref(idx).map(|r| format!("{}.{}{}", r.class_name, r.name, r.descriptor)).unwrap_or_default(),
					};
				} else if (0x99..=0xa8).contains(&op) || op == 0xc6 || op == 0xc7 {
					extra = format!("-> {}", pc as i32 + i16::from_be_bytes([b[pc + 1], b[pc + 2]]) as i32);
				} else if len == 2 || len == 3 {
					extra = format!("{:?}", &b[pc + 1..pc + len]);
				}
				println!("      {pc:5}: {} {extra}", names.get(op).unwrap_or(&"?"));
				pc += len.max(1);
			}
		}
	}
	0
}

fn import_vfs(vm: &mut Vm, host: &std::path::Path, guest: &str) {
	vm.st.vfs_dirs.insert(guest.to_string());
	let Ok(rd) = std::fs::read_dir(host) else { return };
	for e in rd.flatten() {
		let name = e.file_name().to_string_lossy().into_owned();
		let g = format!("{guest}\\{name}");
		let p = e.path();
		if p.is_dir() {
			import_vfs(vm, &p, &g);
		} else if let Ok(b) = std::fs::read(&p) {
			vm.st.vfs_files.insert(g, b);
		}
	}
}
