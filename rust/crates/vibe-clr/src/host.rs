// Process host for managed executables: what mscoree.dll!_CorExeMain does once the loader
// has mapped a .NET image. Creates a Runtime with the BCL, preloads the private assemblies
// the image references, runs the entry point and turns the outcome into a process exit code.
// ClrHost is the boundary to the embedder: console streams, P/Invoke, guest memory, clock.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::metadata::table as tb;
use crate::metadata::{col, token_table, Metadata, PeView};
use crate::objects::lossy;
use crate::runtime::{is_framework_assembly, Ctx, Runtime};
use crate::types::Throw;
use crate::value::Value;

// exit status of a process killed by an unhandled managed exception (the SEH code the
// desktop CLR raises, 'CCR' + 0xE0)
pub const CLR_UNHANDLED_EXIT: i32 = 0xE0434352u32 as i32;

pub trait ClrHost {
	// process stdout (1) or stderr (2), UTF-16 text
	fn write(&mut self, stream: u8, text: &[u16]);
	fn log(&mut self, _msg: &str) {}
	// one line of console input without the terminator; None at end of input
	fn read_line(&mut self) -> Option<Vec<u16>> {
		None
	}
	// a P/Invoke call; None when no Win32 host is attached
	fn pinvoke(&mut self, _dll: &str, _entry: &str, _args: &[Value]) -> Option<Value> {
		None
	}
	// milliseconds since the Unix epoch (Date.now)
	fn now_ms(&mut self) -> f64 {
		0.0
	}
	fn tick_count(&mut self) -> Option<i32> {
		None
	}
	fn get_env(&mut self, _name: &str) -> Option<String> {
		None
	}
	// unmanaged memory (ldind / stind on native int addresses); code is a compiler::ind value
	fn mem_read(&mut self, _addr: u32, _code: u8) -> Option<Value> {
		None
	}
	fn mem_write(&mut self, _addr: u32, _code: u8, _v: Value) -> bool {
		false
	}
	// NUL terminated UTF-16 / ANSI strings in guest memory (new string(char*), new string(sbyte*))
	fn read_wstring(&mut self, _addr: u32) -> Option<Vec<u16>> {
		None
	}
	fn read_cstring(&mut self, _addr: u32) -> Option<Vec<u16>> {
		None
	}
}

// Splits a Windows command line the way CommandLineToArgvW does for the common cases
// (whitespace separates, double quotes group).
pub fn split_command_line(raw: &str) -> Vec<String> {
	let mut out = Vec::new();
	let mut cur = String::new();
	let mut quoted = false;
	let mut any = false;
	for ch in raw.chars() {
		if ch == '"' {
			quoted = !quoted;
			any = true;
		} else if !quoted && ch.is_whitespace() {
			if any {
				out.push(std::mem::take(&mut cur));
			}
			any = false;
		} else {
			cur.push(ch);
			any = true;
		}
	}
	if any {
		out.push(cur);
	}
	out
}

fn assembly_ref_names(md: &Metadata) -> Vec<String> {
	(1..=md.count(tb::ASSEMBLY_REF)).map(|r| md.str(md.get(tb::ASSEMBLY_REF, r, col::ASSEMBLYREF_NAME)).to_string()).collect()
}

pub struct ProcessOptions {
	// Windows path of the executable, for AppDomain.BaseDirectory and Assembly.Location
	pub path: String,
	// arguments after the program name
	pub args: Vec<String>,
	// the image is laid out at its RVAs (copied from guest memory) instead of a file
	pub mapped: bool,
	// bytes of a private assembly (for example C:\app\Lib.dll for "Lib")
	pub read_assembly: Option<Box<dyn FnMut(&str, &str) -> Option<Vec<u8>>>>,
}

pub struct ProcessResult {
	pub exit_code: i32,
	// set when the process ended on an unhandled exception
	pub unhandled: Option<String>,
}

pub fn new_runtime(host: Box<dyn ClrHost>) -> Runtime {
	let mut rt = Runtime::new(host);
	let mut defs = crate::bcl::core::core_types();
	defs.extend(crate::bcl::text::text_types());
	defs.extend(crate::bcl::collections::collection_types());
	rt.register_natives(defs);
	rt
}

// Reads every non-framework assembly reachable from the root through AssemblyRef rows
fn preload_private_assemblies(root: &Metadata, base_dir: &str, read: &mut dyn FnMut(&str, &str) -> Option<Vec<u8>>) -> FxHashMap<String, Vec<u8>> {
	let mut found = FxHashMap::default();
	let mut seen = FxHashSet::default();
	let mut queue: std::collections::VecDeque<String> = assembly_ref_names(root).into();
	while let Some(name) = queue.pop_front() {
		let key = name.to_ascii_lowercase();
		if seen.contains(&key) || is_framework_assembly(&name) {
			continue;
		}
		seen.insert(key.clone());
		let Some(bytes) = read(&name, base_dir) else { continue };
		if let Ok(view) = PeView::from_file(bytes.clone()) {
			if let Ok(md) = Metadata::new(view) {
				queue.extend(assembly_ref_names(&md));
			}
		}
		found.insert(key, bytes);
	}
	found
}

pub fn run_managed_process(image: Vec<u8>, mut opts: ProcessOptions, host: Box<dyn ClrHost>) -> (ProcessResult, Runtime) {
	let mut rt = new_runtime(host);
	let r = run_in(&mut rt, image, &mut opts);
	(r, rt)
}

pub fn run_in(rt: &mut Runtime, image: Vec<u8>, opts: &mut ProcessOptions) -> ProcessResult {
	let base_dir = match opts.path.rfind('\\') {
		Some(i) => opts.path[..=i].to_string(),
		None => "C:\\".to_string(),
	};
	rt.base_directory = base_dir.clone();
	rt.command_line_args = std::iter::once(opts.path.clone()).chain(opts.args.iter().cloned()).collect();
	let view = if opts.mapped { PeView::from_mapped(image) } else { PeView::from_file(image) };
	let view = match view {
		Ok(v) => v,
		Err(e) => {
			rt.host.write(2, &crate::objects::utf16(&format!("{e}\r\n")));
			return ProcessResult { exit_code: 1, unhandled: None };
		}
	};
	let asm = match rt.load_assembly(view, &opts.path) {
		Ok(a) => a,
		Err(e) => {
			rt.host.write(2, &crate::objects::utf16(&format!("{e}\r\n")));
			return ProcessResult { exit_code: 1, unhandled: None };
		}
	};
	if let Some(read) = opts.read_assembly.as_mut() {
		let md = rt.md(asm);
		let privates = preload_private_assemblies(&md, &base_dir, read.as_mut());
		rt.assembly_resolver = Some(Box::new(move |name: &str| privates.get(&name.to_ascii_lowercase()).cloned()));
	}
	let ep = rt.assemblies[asm as usize].entry_point;
	if ep == 0 || token_table(ep) != tb::METHOD_DEF {
		rt.host.write(2, &crate::objects::utf16("This assembly has no managed entry point.\r\n"));
		return ProcessResult { exit_code: 1, unhandled: None };
	}
	let res = (|| -> Result<Value, Throw> {
		let main = rt.resolve_method_token(asm, ep, &Ctx::none())?;
		let args = if rt.m(main).param_count > 0 { vec![rt.string_array(&opts.args)] } else { Vec::new() };
		rt.invoke(main, &args)
	})();
	match res {
		Ok(Value::I4(c)) => ProcessResult { exit_code: c, unhandled: None },
		Ok(_) => ProcessResult { exit_code: rt.exit_code, unhandled: None },
		Err(Throw::Exit(c)) => ProcessResult { exit_code: c, unhandled: None },
		Err(Throw::Ex(o)) => {
			let t = rt.type_of(Value::Obj(o)).map(|t| rt.full_name(t)).unwrap_or_else(|| "System.Exception".into());
			let msg = lossy(&rt.exception_message(o));
			let text = format!("{t}: {msg}");
			rt.host.write(2, &crate::objects::utf16(&format!("\r\nUnhandled Exception: {text}\r\n")));
			ProcessResult { exit_code: CLR_UNHANDLED_EXIT, unhandled: Some(text) }
		}
	}
}
