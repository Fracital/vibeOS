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
	let mut dump: Vec<(u64, String)> = Vec::new();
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
		if !dump.is_empty() {
			b.borrow_mut().on_frame = Some(Box::new(move |br| {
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
		let g = &vm.gc_stats;
		eprintln!("[vibe-jvm] gc collections={} freed={} live={} heap_slots={} gc_ms={:.1}", g.collections, g.freed, g.last_live, vm.heap.objs.len(), g.total_ns as f64 / 1e6);
		let s = &vm.stats;
		let secs = t_run.as_secs_f64();
		eprintln!(
			"[vibe-jvm] classes={} insns={} interp_calls={} jit_calls={} compiled={} boot={:.1}ms run={:.1}ms mips={:.1}",
			s.classes_loaded,
			s.instructions_executed,
			s.interpreter_invocations,
			s.jit_invocations,
			s.compiled_methods,
			t_boot.as_secs_f64() * 1e3,
			secs * 1e3,
			s.instructions_executed as f64 / secs.max(1e-9) / 1e6
		);
	}
	code
}
