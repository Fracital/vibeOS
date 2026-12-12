// wasm32 API for the browser worker: create a runtime, add private assemblies, run a managed
// executable's entry point and collect its console output.

use std::cell::RefCell;
use std::rc::Rc;

use rustc_hash::FxHashMap;
use wasm_bindgen::prelude::*;

use crate::host::{run_in, ClrHost, ProcessOptions};

#[wasm_bindgen]
extern "C" {
	#[wasm_bindgen(js_namespace = Date, js_name = now)]
	fn date_now() -> f64;
	#[wasm_bindgen(js_namespace = performance, js_name = now)]
	fn perf_now() -> f64;
}

struct JsHost {
	out: Rc<RefCell<Vec<u16>>>,
	err: Rc<RefCell<Vec<u16>>>,
	input: Rc<RefCell<Vec<Vec<u16>>>>,
}

impl ClrHost for JsHost {
	fn write(&mut self, stream: u8, text: &[u16]) {
		if stream == 2 { self.err.borrow_mut().extend_from_slice(text) } else { self.out.borrow_mut().extend_from_slice(text) }
	}

	fn read_line(&mut self) -> Option<Vec<u16>> {
		let mut i = self.input.borrow_mut();
		if i.is_empty() { None } else { Some(i.remove(0)) }
	}

	fn now_ms(&mut self) -> f64 {
		date_now()
	}
}

#[wasm_bindgen]
pub struct ClrRuntime {
	libs: Rc<RefCell<FxHashMap<String, Vec<u8>>>>,
	out: Rc<RefCell<Vec<u16>>>,
	err: Rc<RefCell<Vec<u16>>>,
	input: Rc<RefCell<Vec<Vec<u16>>>>,
	instructions: f64,
	run_ms: f64,
	unhandled: Option<String>,
}

impl Default for ClrRuntime {
	fn default() -> Self {
		Self::new()
	}
}

#[wasm_bindgen]
impl ClrRuntime {
	#[wasm_bindgen(constructor)]
	pub fn new() -> ClrRuntime {
		ClrRuntime { libs: Rc::default(), out: Rc::default(), err: Rc::default(), input: Rc::default(), instructions: 0.0, run_ms: 0.0, unhandled: None }
	}

	// a private assembly the program references by name ("Lib" for Lib.dll)
	#[wasm_bindgen(js_name = addAssembly)]
	pub fn add_assembly(&mut self, name: &str, bytes: Vec<u8>) {
		self.libs.borrow_mut().insert(name.to_ascii_lowercase(), bytes);
	}

	// queues one line of console input
	#[wasm_bindgen(js_name = pushInput)]
	pub fn push_input(&mut self, line: &str) {
		self.input.borrow_mut().push(line.encode_utf16().collect());
	}

	// runs the entry point of an .exe image (file layout, or mapped at its RVAs by a PE loader)
	#[wasm_bindgen(js_name = runImage)]
	pub fn run_image(&mut self, exe: Vec<u8>, path: &str, args: Vec<String>, mapped: bool) -> i32 {
		let host = JsHost { out: self.out.clone(), err: self.err.clone(), input: self.input.clone() };
		let mut rt = crate::host::new_runtime(Box::new(host));
		let libs = self.libs.clone();
		let mut opts = ProcessOptions {
			path: if path.is_empty() { "C:\\apps\\app.exe".into() } else { path.to_string() },
			args,
			mapped,
			read_assembly: Some(Box::new(move |name: &str, _dir: &str| libs.borrow().get(&name.to_ascii_lowercase()).cloned())),
		};
		let t0 = perf_now();
		let res = run_in(&mut rt, exe, &mut opts);
		self.run_ms = perf_now() - t0;
		self.instructions = rt.instructions as f64;
		self.unhandled = res.unhandled;
		res.exit_code
	}

	// "Type: message" of the exception that ended the last run, if any
	#[wasm_bindgen(getter)]
	pub fn unhandled(&self) -> Option<String> {
		self.unhandled.clone()
	}

	// runs the entry point of an .exe image; returns the process exit code
	pub fn run(&mut self, exe: Vec<u8>, path: &str, args: Vec<String>) -> i32 {
		let host = JsHost { out: self.out.clone(), err: self.err.clone(), input: self.input.clone() };
		let mut rt = crate::host::new_runtime(Box::new(host));
		let libs = self.libs.clone();
		let mut opts = ProcessOptions {
			path: if path.is_empty() { "C:\\apps\\app.exe".into() } else { path.to_string() },
			args,
			mapped: false,
			read_assembly: Some(Box::new(move |name: &str, _dir: &str| libs.borrow().get(&name.to_ascii_lowercase()).cloned())),
		};
		let t0 = perf_now();
		let res = run_in(&mut rt, exe, &mut opts);
		self.run_ms = perf_now() - t0;
		self.instructions = rt.instructions as f64;
		res.exit_code
	}

	// console output written so far (stdout), cleared by the call
	#[wasm_bindgen(js_name = takeStdout)]
	pub fn take_stdout(&mut self) -> String {
		String::from_utf16_lossy(&std::mem::take(&mut *self.out.borrow_mut()))
	}

	#[wasm_bindgen(js_name = takeStderr)]
	pub fn take_stderr(&mut self) -> String {
		String::from_utf16_lossy(&std::mem::take(&mut *self.err.borrow_mut()))
	}

	#[wasm_bindgen(getter)]
	pub fn instructions(&self) -> f64 {
		self.instructions
	}

	#[wasm_bindgen(getter, js_name = runMs)]
	pub fn run_ms(&self) -> f64 {
		self.run_ms
	}
}
