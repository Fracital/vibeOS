// Cranelift method compiler (placeholder until the backend lands: compilation is declined, so
// every method keeps running in the interpreter).

use std::rc::Rc;

use crate::vm::{JResult, MethodId, Vm};

pub struct Jit;

impl Jit {
	pub fn new() -> Option<Jit> {
		Some(Jit)
	}
}

#[derive(Clone)]
pub struct JitCode(pub Rc<()>);

pub fn try_compile(vm: &mut Vm, mid: MethodId) {
	vm.methods[mid.0 as usize].jit_failed = true;
}

pub fn run(vm: &mut Vm, mid: MethodId, _code: &JitCode, base: usize) -> JResult<u64> {
	vm.interpret(mid, base)
}
