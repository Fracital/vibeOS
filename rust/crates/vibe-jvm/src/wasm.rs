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
	log: Option<js_sys::Function>,
	props: Vec<(String, String)>,
	bridge: Option<crate::lwjgl::Shared>,
}

struct JsSink(js_sys::Function);

impl crate::audio::AudioSink for JsSink {
	fn write(&mut self, samples: &[f32]) {
		let a = js_sys::Float32Array::from(samples);
		let _ = self.0.call1(&JsValue::NULL, &a);
	}
}

#[wasm_bindgen]
impl JavaVm {
	#[wasm_bindgen(constructor)]
	pub fn new() -> JavaVm {
		JavaVm { classpath: Some(ClassPath::new()), vm: None, out: Rc::new(RefCell::new(Vec::new())), log: None, props: Vec::new(), bridge: None }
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
			for (k, v) in self.props.drain(..) {
				vm.set_sysprop(&k, &v);
			}
			match self.log.clone() {
				Some(f) => {
					let f2 = f.clone();
					vm.set_stdout(move |t| {
						let _ = f.call2(&JsValue::NULL, &JsValue::from_str(t), &JsValue::FALSE);
					});
					vm.set_stderr(move |t| {
						let _ = f2.call2(&JsValue::NULL, &JsValue::from_str(t), &JsValue::TRUE);
					});
				}
				None => {
					let o = self.out.clone();
					vm.set_stdout(move |t| o.borrow_mut().push(t.to_string()));
					let e = self.out.clone();
					vm.set_stderr(move |t| e.borrow_mut().push(format!("ERR: {t}")));
				}
			}
			self.vm = Some(vm);
		}
		self.vm.as_mut().unwrap()
	}

	// console lines go to log(text, isErr) as they are printed (runMain blocks for a game)
	#[wasm_bindgen(js_name = setLog)]
	pub fn set_log(&mut self, log: js_sys::Function) {
		self.log = Some(log);
	}

	#[wasm_bindgen(js_name = setProperty)]
	pub fn set_property(&mut self, key: &str, value: &str) {
		match self.vm.as_mut() {
			Some(vm) => {
				vm.set_sysprop(key, value);
			}
			None => self.props.push((key.to_string(), value.to_string())),
		}
	}

	// a file in the guest's C:\ (assets, servers.dat); parent directories are created
	#[wasm_bindgen(js_name = addFile)]
	pub fn add_file(&mut self, path: &str, bytes: Vec<u8>) {
		let vm = self.vm();
		let mut dir = path.to_string();
		while let Some(i) = dir.rfind('\\') {
			dir.truncate(i);
			if dir.is_empty() || !vm.st.vfs_dirs.insert(dir.clone()) {
				break;
			}
		}
		vm.st.vfs_files.insert(path.to_string(), bytes);
	}

	// a guest file known by size only; provider(path) returns its bytes on first read
	#[wasm_bindgen(js_name = addLazyFile)]
	pub fn add_lazy_file(&mut self, path: &str, size: u32) {
		let vm = self.vm();
		let mut dir = path.to_string();
		while let Some(i) = dir.rfind('\\') {
			dir.truncate(i);
			if dir.is_empty() || !vm.st.vfs_dirs.insert(dir.clone()) {
				break;
			}
		}
		vm.st.vfs_lazy.insert(path.to_string(), size as usize);
	}

	#[wasm_bindgen(js_name = setFileProvider)]
	pub fn set_file_provider(&mut self, provider: js_sys::Function) {
		let vm = self.vm();
		vm.file_provider = Some(Box::new(move |path| {
			let r = provider.call1(&JsValue::NULL, &JsValue::from_str(path)).ok()?;
			if r.is_undefined() || r.is_null() {
				return None;
			}
			Some(js_sys::Uint8Array::new(&r).to_vec())
		}));
	}

	// LWJGL over WebGL2. onFrame(frameCount, drawCalls, vertices) runs after each Display.update
	// and returns an Int32Array of input records [kind, a, b, c, d]: 1 key (LWJGL code, state,
	// char), 2 mouse move (x, y, dx, dy), 3 button (button, state), 4 wheel (delta),
	// 5 resize (w, h), 6 close
	#[wasm_bindgen(js_name = attachLwjgl)]
	pub fn attach_lwjgl(&mut self, gl: crate::gl_web::VibeGl, width: i32, height: i32, on_frame: js_sys::Function) {
		let vm = self.vm();
		let mut b = crate::lwjgl::Bridge::new(Box::new(crate::gl_web::WebGl::new(gl)));
		b.width = width.max(1);
		b.height = height.max(1);
		b.on_frame = Some(Box::new(move |br| {
			let r = on_frame.call3(
				&JsValue::NULL,
				&JsValue::from_f64(br.frame_count as f64),
				&JsValue::from_f64(br.draw_calls as f64),
				&JsValue::from_f64(br.vertices_submitted as f64),
			);
			let Ok(r) = r else { return };
			if r.is_undefined() || r.is_null() {
				return;
			}
			let ev: Vec<i32> = js_sys::Int32Array::from(r).to_vec();
			for e in ev.chunks_exact(5) {
				match e[0] {
					1 => br.push_key_code(e[1], e[2] != 0, e[3]),
					2 => br.push_mouse_move(e[1], e[2], e[3], e[4]),
					3 => br.push_mouse_button(e[1], e[2] != 0),
					4 => br.push_mouse_wheel(e[1]),
					5 => br.resize(e[1], e[2]),
					6 => br.close_requested = true,
					_ => {}
				}
			}
		}));
		let shared = Rc::new(RefCell::new(b));
		crate::lwjgl::attach(vm, shared.clone());
		self.bridge = Some(shared);
	}

	// mixed audio goes to sink(Float32Array) (interleaved stereo at rate) as it is rendered
	#[wasm_bindgen(js_name = setAudioSink)]
	pub fn set_audio_sink(&mut self, rate: u32, sink: js_sys::Function) {
		let vm = self.vm();
		if let Some(a) = &vm.audio {
			a.borrow_mut().set_output(rate, Box::new(JsSink(sink)));
		}
	}

	// whether the game asked the display to close (window closed)
	#[wasm_bindgen(js_name = closeRequested)]
	pub fn close_requested(&self) -> bool {
		self.bridge.as_ref().is_some_and(|b| b.borrow().close_requested)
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

// LWJGL Keyboard.KEY_* code for a DOM KeyboardEvent.code (0 when unmapped)
#[wasm_bindgen(js_name = lwjglKey)]
pub fn lwjgl_key(code: &str) -> i32 {
	crate::lwjgl::dom_code_to_key(code) as i32
}
