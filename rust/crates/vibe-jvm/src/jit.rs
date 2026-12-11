// Method JIT entry points. The Cranelift backend lives in jit_cl.rs (native hosts with the
// `jit` feature); everywhere else every method stays in the interpreter.

#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
use std::rc::Rc;

use crate::vm::{JResult, MethodId, Vm};

#[cfg(all(feature = "jit", not(target_arch = "wasm32")))]
pub use crate::jit_cl::{Jit, JitCode};

#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
pub struct Jit;

#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
impl Jit {
	pub fn new() -> Option<Jit> {
		None
	}
}

#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
#[derive(Clone)]
pub struct JitCode(pub Rc<()>);

pub fn try_compile(vm: &mut Vm, mid: MethodId) {
	#[cfg(all(feature = "jit", not(target_arch = "wasm32")))]
	{
		crate::jit_cl::try_compile(vm, mid);
	}
	#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
	{
		vm.methods[mid.0 as usize].jit_failed = true;
	}
}

pub fn run(vm: &mut Vm, mid: MethodId, code: &JitCode, base: usize) -> JResult<u64> {
	#[cfg(all(feature = "jit", not(target_arch = "wasm32")))]
	{
		crate::jit_cl::run(vm, mid, code, base)
	}
	#[cfg(not(all(feature = "jit", not(target_arch = "wasm32"))))]
	{
		let _ = (code, Rc::<()>::default());
		vm.interpret(mid, base)
	}
}
