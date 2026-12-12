// wasm32 API for the browser worker: create a VM from jars and class files, run a main class,
// and collect its console output.

use std::cell::RefCell;
use std::rc::Rc;

use wasm_bindgen::prelude::*;

use crate::jar::ClassPath;
use crate::vm::{Vm, VmOptions};

#[wasm_bindgen]
extern "C" {
	#[wasm_bindgen(js_namespace = Date, js_name = now)]
	fn date_now() -> f64;
	#[wasm_bindgen(js_namespace = performance, js_name = now)]
	pub fn perf_now() -> f64;
}

pub fn now_millis() -> i64 {
	date_now() as i64
}

#[wasm_bindgen]
pub struct JavaVm {
	classpath: Option<ClassPath>,
	vm: Option<Vm>,
	out: Rc<RefCell<Vec<String>>>,
}

#[wasm_bindgen]
impl JavaVm {
	#[wasm_bindgen(constructor)]
	pub fn new() -> JavaVm {
		JavaVm { classpath: Some(ClassPath::new()), vm: None, out: Rc::new(RefCell::new(Vec::new())) }
	}

	#[wasm_bindgen(js_name = addJar)]
	pub fn add_jar(&mut self, bytes: Vec<u8>, name: &str) -> Result<(), JsValue> {
		let cp = self.classpath.as_mut().ok_or("VM already started")?;
		cp.add_jar(bytes, name).map(|_| ()).map_err(|e| JsValue::from_str(&e))
	}

	#[wasm_bindgen(js_name = addClass)]
	pub fn add_class(&mut self, bytes: Vec<u8>) -> Result<String, JsValue> {
		let cp = self.classpath.as_mut().ok_or("VM already started")?;
		cp.add_class_bytes(bytes).map(|c| c.this_class.to_string()).map_err(|e| JsValue::from_str(&e))
	}

	fn vm(&mut self) -> &mut Vm {
		if self.vm.is_none() {
			let mut vm = Vm::new(self.classpath.take().unwrap_or_default(), VmOptions::default());
			let o = self.out.clone();
			vm.set_stdout(move |t| o.borrow_mut().push(t.to_string()));
			let e = self.out.clone();
			vm.set_stderr(move |t| e.borrow_mut().push(format!("ERR: {t}")));
			self.vm = Some(vm);
		}
		self.vm.as_mut().unwrap()
	}

	#[wasm_bindgen(js_name = runMain)]
	pub fn run_main(&mut self, class: &str, args: Vec<String>) -> Result<(), JsValue> {
		let vm = self.vm();
		let a: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
		match vm.run_main(class, &a) {
			Ok(()) => Ok(()),
			Err(t) => Err(JsValue::from_str(&vm.describe_throw(&t))),
		}
	}

	// console lines written since the last call
	#[wasm_bindgen(js_name = takeOutput)]
	pub fn take_output(&mut self) -> Vec<String> {
		std::mem::take(&mut *self.out.borrow_mut())
	}

	// mixed Java audio (interleaved stereo f32) rendered since the last call; the host feeds it
	// to an AudioWorklet. rate is the AudioContext sample rate.
	#[wasm_bindgen(js_name = enableAudio)]
	pub fn enable_audio(&mut self, rate: u32) {
		let vm = self.vm();
		if let Some(a) = &vm.audio {
			a.borrow_mut().set_output(rate, Box::new(crate::audio::CollectSink::default()));
		}
	}

	#[wasm_bindgen(js_name = takeAudio)]
	pub fn take_audio(&mut self) -> Vec<f32> {
		let vm = self.vm();
		let Some(a) = &vm.audio else { return Vec::new() };
		let mut a = a.borrow_mut();
		a.pump(true);
		a.sink.take_samples()
	}

	#[wasm_bindgen(js_name = instructionsExecuted)]
	pub fn instructions_executed(&mut self) -> f64 {
		self.vm().stats.instructions_executed as f64
	}
}

impl Default for JavaVm {
	fn default() -> Self {
		Self::new()
	}
}
