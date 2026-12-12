// java.nio buffer views for natives (TS extractByteBuffer / extractFloatBuffer /
// extractIntBuffer): direct buffers resolve to Unsafe off-heap memory through address +
// position, heap buffers to their backing array, and plain primitive arrays to themselves.

use crate::classfile::Kind;
use crate::heap::{NativeData, Ref, Value};
use crate::vm::Vm;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BufKind {
	Byte,
	Float,
	Int,
}

enum Loc {
	Native,
	Array(Ref, usize),
	Unsafe(i64, Option<usize>),
}

fn field(vm: &Vm, r: Ref, key: &str, kind: Kind) -> Option<Value> {
	let s = vm.syms.lookup(key)?;
	let o = vm.heap.get(r);
	let has = match &o.body {
		crate::heap::Body::Fields(_) => vm.class(o.class).field_by_key.contains_key(&s),
		_ => false,
	} || o.extra.as_ref().is_some_and(|e| e.contains_key(&s));
	if !has {
		return None;
	}
	Some(vm.get_field_sym(r, s, kind))
}

fn locate(vm: &Vm, r: Ref, kind: BufKind) -> Option<Loc> {
	if let Some(NativeData::Bytes { .. }) = vm.native(r) {
		return Some(Loc::Native);
	}
	if vm.array(r).and_then(|a| a.as_bytes()).is_some() {
		return Some(Loc::Array(r, 0));
	}
	let pos = field(vm, r, "position:I", Kind::Int).map(|v| v.i()).unwrap_or(0).max(0) as usize;
	let cap = field(vm, r, "capacity:I", Kind::Int).map(|v| v.i()).unwrap_or(0).max(0) as usize;
	if let Some(addr) = field(vm, r, "address:J", Kind::Long).map(|v| v.j()) {
		if addr != 0 {
			let shift = match kind {
				BufKind::Float | BufKind::Int => 2,
				BufKind::Byte => {
					let n = vm.class_name_of(r);
					if n.contains("IntBuffer") || n.contains("FloatBuffer") {
						2
					} else if n.contains("ShortBuffer") || n.contains("CharBuffer") {
						1
					} else if n.contains("LongBuffer") || n.contains("DoubleBuffer") {
						3
					} else {
						0
					}
				}
			};
			let p = pos << shift;
			let c = cap << shift;
			return Some(Loc::Unsafe(addr + p as i64, if c > p { Some(c - p) } else { None }));
		}
	}
	let off = field(vm, r, "offset:I", Kind::Int).map(|v| v.i()).unwrap_or(0).max(0) as usize;
	let hb_key = match kind {
		BufKind::Byte => ["hb:[B", "hb:[I"],
		BufKind::Float => ["hb:[F", "hb:[F"],
		BufKind::Int => ["hb:[I", "hb:[I"],
	};
	for k in hb_key {
		if let Some(Value::Ref(Some(hb))) = field(vm, r, k, Kind::Ref) {
			if let Some(a) = vm.array(hb) {
				return Some(Loc::Array(hb, (off + pos) * a.elem_size()));
			}
		}
	}
	None
}

pub fn buffer_bytes(vm: &Vm, obj: Option<Ref>, kind: BufKind) -> Option<&[u8]> {
	let r = obj?;
	match locate(vm, r, kind)? {
		Loc::Native => match vm.native(r) {
			Some(NativeData::Bytes { bytes, pos }) => Some(&bytes[(*pos).min(bytes.len())..]),
			_ => None,
		},
		Loc::Array(a, off) => {
			let b = vm.array(a)?.as_bytes()?;
			Some(&b[off.min(b.len())..])
		}
		Loc::Unsafe(addr, len) => crate::natives::unsafe_slice(vm, addr, len),
	}
}

pub fn buffer_bytes_mut(vm: &mut Vm, obj: Option<Ref>, kind: BufKind) -> Option<&mut [u8]> {
	let r = obj?;
	match locate(vm, r, kind)? {
		Loc::Native => None,
		Loc::Array(a, off) => {
			let b = vm.array_mut(a)?.as_bytes_mut()?;
			let o = off.min(b.len());
			Some(&mut b[o..])
		}
		Loc::Unsafe(addr, len) => {
			let s = crate::natives::unsafe_slice_mut(vm, addr)?;
			let n = len.unwrap_or(s.len()).min(s.len());
			Some(&mut s[..n])
		}
	}
}

pub fn read_f32s(vm: &Vm, obj: Option<Ref>, n: usize) -> Option<Vec<f32>> {
	let b = buffer_bytes(vm, obj, BufKind::Float)?;
	Some(b.chunks_exact(4).take(n).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
}

pub fn write_f32s(vm: &mut Vm, obj: Option<Ref>, vals: &[f32]) {
	if let Some(b) = buffer_bytes_mut(vm, obj, BufKind::Float) {
		for (i, v) in vals.iter().enumerate() {
			if i * 4 + 4 > b.len() {
				break;
			}
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
	}
}

pub fn write_i32s(vm: &mut Vm, obj: Option<Ref>, vals: &[i32]) {
	if let Some(b) = buffer_bytes_mut(vm, obj, BufKind::Int) {
		for (i, v) in vals.iter().enumerate() {
			if i * 4 + 4 > b.len() {
				break;
			}
			b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
		}
	}
}

pub fn int_count(vm: &Vm, obj: Option<Ref>) -> usize {
	buffer_bytes(vm, obj, BufKind::Int).map(|b| b.len() / 4).unwrap_or(0)
}

pub fn read_i32s(vm: &Vm, obj: Option<Ref>) -> Vec<i32> {
	buffer_bytes(vm, obj, BufKind::Int)
		.map(|b| b.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
		.unwrap_or_default()
}

// a buffer's current window, frozen so a later position() change does not move it
#[derive(Clone, Copy, Debug)]
pub enum BufLoc {
	Array(Ref, usize),
	Unsafe(i64, Option<usize>),
}

pub fn buffer_loc(vm: &Vm, obj: Option<Ref>, kind: BufKind) -> Option<BufLoc> {
	match locate(vm, obj?, kind)? {
		Loc::Native => None,
		Loc::Array(a, off) => Some(BufLoc::Array(a, off)),
		Loc::Unsafe(addr, len) => Some(BufLoc::Unsafe(addr, len)),
	}
}

pub fn loc_bytes(vm: &Vm, l: BufLoc) -> Option<&[u8]> {
	match l {
		BufLoc::Array(a, off) => {
			let b = vm.array(a)?.as_bytes()?;
			Some(&b[off.min(b.len())..])
		}
		BufLoc::Unsafe(addr, len) => crate::natives::unsafe_slice(vm, addr, len),
	}
}

// the bytes between position and limit (TS nioRemainingBytes), for natives that consume a
// buffer's remaining contents (alBufferData, alGenSources into an IntBuffer)
pub fn remaining_bytes(vm: &Vm, obj: Option<Ref>) -> Option<&[u8]> {
	let r = obj?;
	let all = buffer_bytes(vm, Some(r), BufKind::Byte)?;
	if vm.array(r).is_some() {
		return Some(all);
	}
	let n = vm.class_name_of(r);
	let shift = if n.contains("IntBuffer") || n.contains("FloatBuffer") {
		2
	} else if n.contains("ShortBuffer") || n.contains("CharBuffer") {
		1
	} else if n.contains("LongBuffer") || n.contains("DoubleBuffer") {
		3
	} else {
		0
	};
	let pos = field(vm, r, "position:I", Kind::Int).map(|v| v.i()).unwrap_or(0);
	let lim = field(vm, r, "limit:I", Kind::Int).map(|v| v.i()).unwrap_or(all.len() as i32 >> shift);
	let len = (((lim - pos).max(0) as usize) << shift).min(all.len());
	Some(&all[..len])
}

pub fn remaining_i32s(vm: &Vm, obj: Option<Ref>) -> Vec<i32> {
	remaining_bytes(vm, obj).map(|b| b.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()).unwrap_or_default()
}

pub fn remaining_f32s(vm: &Vm, obj: Option<Ref>) -> Vec<f32> {
	remaining_bytes(vm, obj).map(|b| b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()).unwrap_or_default()
}
