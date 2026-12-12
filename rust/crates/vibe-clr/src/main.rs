// vibe-clr command line: run a managed .exe and print its console output.
//
//   vibe-clr [--stats] [--gc-mb N] [--path C:\app\App.exe] [--lib Dir] [--stdin FILE] app.exe [args...]
//
// stdout and stderr of the guest go to the process streams unchanged (CRLF line ends);
// --stats prints "[vibe-clr] insns=N run=Tms ..." to stderr at exit.

use std::io::Write;
use std::time::Instant;

use vibe_clr::{ClrHost, ProcessOptions};

struct StdHost {
	out: std::io::BufWriter<std::io::Stdout>,
	input: Option<std::vec::IntoIter<Vec<u16>>>,
	quiet_log: bool,
}

impl ClrHost for StdHost {
	fn write(&mut self, stream: u8, text: &[u16]) {
		let s = String::from_utf16_lossy(text);
		if stream == 2 {
			let _ = self.out.flush();
			eprint!("{s}");
		} else {
			let _ = self.out.write_all(s.as_bytes());
		}
	}

	fn log(&mut self, msg: &str) {
		if !self.quiet_log {
			eprintln!("{msg}");
		}
	}

	fn read_line(&mut self) -> Option<Vec<u16>> {
		match &mut self.input {
			Some(it) => it.next(),
			None => {
				let mut s = String::new();
				match std::io::stdin().read_line(&mut s) {
					Ok(0) | Err(_) => None,
					Ok(_) => Some(s.trim_end_matches(['\r', '\n']).encode_utf16().collect()),
				}
			}
		}
	}

	fn now_ms(&mut self) -> f64 {
		std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
	}

	fn get_env(&mut self, name: &str) -> Option<String> {
		std::env::var(name).ok()
	}
}

fn main() {
	// deep managed recursion through native callbacks runs on the host stack
	let child = std::thread::Builder::new().stack_size(1 << 30).spawn(real_main).expect("spawn runtime thread");
	let code = child.join().unwrap_or(70);
	std::process::exit(code);
}

fn real_main() -> i32 {
	let mut args: Vec<String> = std::env::args().skip(1).collect();
	let mut stats = false;
	let mut win_path: Option<String> = None;
	let mut lib_dirs: Vec<String> = Vec::new();
	let mut input: Option<std::vec::IntoIter<Vec<u16>>> = None;
	let mut quiet_log = true;
	let mut gc_mb: Option<usize> = None;
	while let Some(a) = args.first().cloned() {
		if !a.starts_with("--") {
			break;
		}
		args.remove(0);
		match a.as_str() {
			"--stats" => stats = true,
			"--verbose" => quiet_log = false,
			// collect whenever this many MB were allocated since the last collection
			"--gc-mb" => gc_mb = args.remove(0).parse().ok(),
			"--path" => win_path = Some(args.remove(0)),
			"--lib" => lib_dirs.push(args.remove(0)),
			"--stdin" => {
				let text = std::fs::read_to_string(args.remove(0)).unwrap_or_default();
				let lines: Vec<Vec<u16>> = text.lines().map(|l| l.encode_utf16().collect()).collect();
				input = Some(lines.into_iter());
			}
			_ => {
				eprintln!("vibe-clr: unknown option {a}");
				return 2;
			}
		}
	}
	let Some(file) = args.first().cloned() else {
		eprintln!("usage: vibe-clr [--stats] [--path C:\\app\\App.exe] [--lib DIR] [--stdin FILE] app.exe [args...]");
		return 2;
	};
	let bytes = match std::fs::read(&file) {
		Ok(b) => b,
		Err(e) => {
			eprintln!("vibe-clr: {file}: {e}");
			return 2;
		}
	};
	let base = std::path::Path::new(&file).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| ".".into());
	lib_dirs.push(base);
	let name = std::path::Path::new(&file).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
	let opts = ProcessOptions {
		path: win_path.unwrap_or_else(|| format!("C:\\apps\\{name}")),
		args: args[1..].to_vec(),
		mapped: false,
		read_assembly: Some(Box::new(move |asm: &str, _dir: &str| {
			for d in &lib_dirs {
				for ext in [".dll", ".exe"] {
					if let Ok(b) = std::fs::read(format!("{d}/{asm}{ext}")) {
						return Some(b);
					}
				}
			}
			None
		})),
	};
	let host = StdHost { out: std::io::BufWriter::new(std::io::stdout()), input, quiet_log };
	let t0 = Instant::now();
	let mut rt = vibe_clr::new_runtime(Box::new(host));
	if let Some(mb) = gc_mb {
		rt.heap.threshold = mb << 20;
		rt.heap.min_threshold = mb << 20;
	}
	let mut opts = opts;
	let res = vibe_clr::host::run_in(&mut rt, bytes, &mut opts);
	let ms = t0.elapsed().as_secs_f64() * 1000.0;
	rt.host.write(1, &[]);
	drop(rt.host);
	if stats {
		eprintln!(
			"[vibe-clr] insns={} run={:.2}ms mips={:.1} methods={} types={} heap_live={} allocs={} gcs={} exit={}",
			rt.instructions,
			ms,
			rt.instructions as f64 / ms / 1000.0,
			rt.methods.len(),
			rt.types.len(),
			rt.heap.live(),
			rt.heap.total_allocs,
			rt.heap.collections,
			res.exit_code
		);
	}
	res.exit_code
}
