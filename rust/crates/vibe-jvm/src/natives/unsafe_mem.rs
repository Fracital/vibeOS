// sun.misc.Unsafe (object field offsets, CAS, off-heap memory) and the java.nio.Bits bulk
// copies between arrays and direct buffers.

use crate::classfile::Kind;
use crate::heap::{NativeData, Ref, Value, NULL};
use crate::vm::{ClassId, JResult, Vm};

use super::{arg, class_arg, int, reg, FieldOffsetMeta};

const U: &str = "sun/misc/Unsafe";

fn field_meta(vm: &mut Vm, f: Ref) -> FieldOffsetMeta {
	if let Some(NativeData::FieldMeta { cls, field, is_static, .. }) = vm.native(f) {
		return FieldOffsetMeta { cls: cls.clone(), field: field.clone(), is_static: *is_static };
	}
	let owner = { let fv = vm.get_field(f, "clazz", "Ljava/lang/Class;"); class_arg(vm, fv) };
	let name_v = vm.get_field(f, "name", "Ljava/lang/String;");
	let fname = if name_v.is_null() { "unknown".to_string() } else { vm.extract_string(name_v) };
	let typ = { let fv = vm.get_field(f, "type", "Ljava/lang/Class;"); class_arg(vm, fv) };
	let cls = owner.map(|c| vm.class(c).name.to_string()).unwrap_or_else(|| "unknown".into());
	let mut desc = "Ljava/lang/Object;".to_string();
	if let Some(t) = typ {
		let tc = vm.class(t);
		desc = if tc.is_primitive || tc.is_array { tc.name.to_string() } else { format!("L{};", tc.name) };
	} else if let Some(o) = owner {
		if let Some(cf) = vm.class(o).cf.clone() {
			if let Some(fi) = cf.fields.iter().find(|x| *x.name == *fname) {
				desc = fi.descriptor.to_string();
			}
		}
	}
	let mods = vm.get_field(f, "modifiers", "I").i() as u16;
	FieldOffsetMeta { cls, field: format!("{fname}:{desc}"), is_static: mods & crate::classfile::ACC_STATIC != 0 }
}

fn field_offset(vm: &mut Vm, f: Ref) -> i64 {
	let meta = field_meta(vm, f);
	let key = format!("{}.{}", meta.cls, meta.field);
	if let Some(&o) = vm.st.field_offsets.get(&key) {
		return o;
	}
	let off = vm.st.next_field_offset;
	vm.st.next_field_offset += 8;
	vm.st.field_offsets.insert(key, off);
	let sym = vm.sym(&meta.field);
	let kind = Kind::from_desc(split_key(&meta.field).1);
	vm.st.field_offset_fast.insert(off, (sym, kind, meta.is_static));
	vm.st.field_offset_meta.insert(off, meta);
	off
}

fn split_key(k: &str) -> (&str, &str) {
	k.split_once(':').unwrap_or((k, "Ljava/lang/Object;"))
}

fn read_slot(vm: &mut Vm, obj: Option<Ref>, off: i64) -> Value {
	let Some(o) = obj else { return NULL };
	if let Some(a) = vm.array(o) {
		let idx = (off - 16) >> 2;
		if idx >= 0 && (idx as usize) < a.len() {
			return a.get(idx as usize);
		}
		return NULL;
	}
	if let Some(&(sym, kind, false)) = vm.st.field_offset_fast.get(&off) {
		return vm.get_field_sym(o, sym, kind);
	}
	if let Some(meta) = vm.st.field_offset_meta.get(&off).cloned() {
		let (n, d) = split_key(&meta.field);
		if meta.is_static && &*vm.class_name_of(o) == "java/lang/Class" {
			if let Some(c) = class_arg(vm, o.into()) {
				return vm.get_static_raw(c, n, d);
			}
		}
		return vm.get_field(o, n, d);
	}
	vm.get_field(o, &format!("__off_{off}"), "Ljava/lang/Object;")
}

fn write_slot(vm: &mut Vm, obj: Option<Ref>, off: i64, v: Value) {
	let Some(o) = obj else { return };
	if let Some(a) = vm.array_mut(o) {
		let idx = (off - 16) >> 2;
		if idx >= 0 && (idx as usize) < a.len() {
			a.set(idx as usize, v);
		}
		return;
	}
	if let Some(&(sym, kind, false)) = vm.st.field_offset_fast.get(&off) {
		vm.set_field_sym(o, sym, kind, v);
		return;
	}
	if let Some(meta) = vm.st.field_offset_meta.get(&off).cloned() {
		let (n, d) = split_key(&meta.field);
		if meta.is_static && &*vm.class_name_of(o) == "java/lang/Class" {
			if let Some(c) = class_arg(vm, o.into()) {
				vm.set_static_raw(c, n, d, v);
				return;
			}
		}
		vm.set_field(o, n, d, v);
		return;
	}
	let key = format!("__off_{off}");
	let k = vm.sym(&format!("{key}:Ljava/lang/Object;"));
	vm.heap.get_mut(o).extra.get_or_insert_with(Default::default).insert(k, v);
}

// (block base, offset in block) for an off-heap address
pub(crate) fn find_block(vm: &Vm, addr: i64) -> Option<(u64, usize)> {
	let a = addr as u64;
	let (&base, buf) = vm.st.unsafe_heap.range(..=a).next_back()?;
	let off = (a - base) as usize;
	if off < buf.len() { Some((base, off)) } else { None }
}

pub(crate) fn unsafe_slice(vm: &Vm, addr: i64, len: Option<usize>) -> Option<&[u8]> {
	let (base, off) = find_block(vm, addr)?;
	let buf = &vm.st.unsafe_heap[&base];
	let end = match len {
		Some(l) => (off + l).min(buf.len()),
		None => buf.len(),
	};
	Some(&buf[off..end])
}

pub(crate) fn unsafe_slice_mut(vm: &mut Vm, addr: i64) -> Option<&mut [u8]> {
	let (base, off) = find_block(vm, addr)?;
	let buf = vm.st.unsafe_heap.get_mut(&base)?;
	Some(&mut buf[off..])
}

fn mem_read<const N: usize>(vm: &Vm, addr: i64) -> Option<[u8; N]> {
	let s = unsafe_slice(vm, addr, Some(N))?;
	if s.len() < N {
		return None;
	}
	Some(s[..N].try_into().unwrap())
}

fn mem_write(vm: &mut Vm, addr: i64, bytes: &[u8]) {
	if let Some(s) = unsafe_slice_mut(vm, addr) {
		let n = bytes.len().min(s.len());
		s[..n].copy_from_slice(&bytes[..n]);
	}
}

fn alloc_block(vm: &mut Vm, size: usize) -> i64 {
	let addr = vm.st.next_unsafe_addr;
	vm.st.next_unsafe_addr += (((size + 15) & !15).max(16)) as u64;
	vm.st.unsafe_heap.insert(addr, vec![0u8; size]);
	addr as i64
}

fn array_bytes(vm: &Vm, r: Option<Ref>) -> Option<&[u8]> {
	vm.array(r?)?.as_bytes()
}

pub(super) fn register(vm: &mut Vm) {
	reg(vm, U, "registerNatives", "()V", |_, _| Ok(Value::Void));
	reg(vm, U, "getUnsafe", "()Lsun/misc/Unsafe;", |vm, _| {
		if let Some(u) = vm.st.unsafe_obj {
			return Ok(u.into());
		}
		let u = vm.create_object(U, None)?;
		vm.pinned.push(u);
		vm.st.unsafe_obj = Some(u);
		Ok(u.into())
	});
	reg(vm, U, "arrayBaseOffset", "(Ljava/lang/Class;)I", |_, _| Ok(Value::Int(16)));
	reg(vm, U, "arrayIndexScale", "(Ljava/lang/Class;)I", |vm, a| {
		let comp = class_arg(vm, arg(a, 1)).and_then(|c| vm.class(c).component.clone());
		Ok(Value::Int(match comp.as_deref() {
			Some("B") | Some("Z") => 1,
			Some("S") | Some("C") => 2,
			Some("J") | Some("D") => 8,
			_ => 4,
		}))
	});
	reg(vm, U, "addressSize", "()I", |_, _| Ok(Value::Int(8)));
	reg(vm, U, "pageSize", "()I", |_, _| Ok(Value::Int(4096)));
	reg(vm, U, "allocateInstance", "(Ljava/lang/Class;)Ljava/lang/Object;", |vm, a| {
		let c = class_arg(vm, arg(a, 1)).unwrap_or(ClassId(0));
		Ok(vm.new_object(c)?.into())
	});
	reg(vm, U, "objectFieldOffset", "(Ljava/lang/reflect/Field;)J", |vm, a| Ok(Value::Long(field_offset(vm, arg(a, 1).r().unwrap()))));
	reg(vm, U, "staticFieldOffset", "(Ljava/lang/reflect/Field;)J", |vm, a| Ok(Value::Long(field_offset(vm, arg(a, 1).r().unwrap()))));
	reg(vm, U, "staticFieldBase", "(Ljava/lang/reflect/Field;)Ljava/lang/Object;", |vm, a| {
		let m = field_meta(vm, arg(a, 1).r().unwrap());
		let c = vm.load_class(&m.cls);
		Ok(vm.class_object(c)?.into())
	});
	reg(vm, U, "ensureClassInitialized", "(Ljava/lang/Class;)V", |vm, a| {
		if let Some(c) = class_arg(vm, arg(a, 1)) {
			vm.ensure_initialized(c)?;
		}
		Ok(Value::Void)
	});
	reg(vm, U, "shouldBeInitialized", "(Ljava/lang/Class;)Z", |vm, a| {
		Ok(int(class_arg(vm, arg(a, 1)).is_some_and(|c| vm.class(c).init != crate::vm::InitState::Done)))
	});
	fn get_int(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		Ok(Value::Int(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).i()))
	}
	fn put_int(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		write_slot(vm, arg(a, 1).r(), arg(a, 2).j(), Value::Int(arg(a, 3).i()));
		Ok(Value::Void)
	}
	fn get_long(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		Ok(Value::Long(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).j()))
	}
	fn put_long(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		write_slot(vm, arg(a, 1).r(), arg(a, 2).j(), Value::Long(arg(a, 3).j()));
		Ok(Value::Void)
	}
	fn get_obj(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		Ok(Value::Ref(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).r()))
	}
	fn put_obj(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
		write_slot(vm, arg(a, 1).r(), arg(a, 2).j(), Value::Ref(arg(a, 3).r()));
		Ok(Value::Void)
	}
	for (n, d) in [("getInt", "(Ljava/lang/Object;J)I"), ("getIntVolatile", "(Ljava/lang/Object;J)I"), ("getByte", "(Ljava/lang/Object;J)B"), ("getShort", "(Ljava/lang/Object;J)S"), ("getChar", "(Ljava/lang/Object;J)C")] {
		reg(vm, U, n, d, get_int);
	}
	for (n, d) in [
		("putInt", "(Ljava/lang/Object;JI)V"),
		("putIntVolatile", "(Ljava/lang/Object;JI)V"),
		("putOrderedInt", "(Ljava/lang/Object;JI)V"),
		("putBoolean", "(Ljava/lang/Object;JZ)V"),
		("putBooleanVolatile", "(Ljava/lang/Object;JZ)V"),
		("putByte", "(Ljava/lang/Object;JB)V"),
		("putShort", "(Ljava/lang/Object;JS)V"),
		("putChar", "(Ljava/lang/Object;JC)V"),
	] {
		reg(vm, U, n, d, put_int);
	}
	for (n, d) in [("getLong", "(Ljava/lang/Object;J)J"), ("getLongVolatile", "(Ljava/lang/Object;J)J")] {
		reg(vm, U, n, d, get_long);
	}
	for (n, d) in [("putLong", "(Ljava/lang/Object;JJ)V"), ("putLongVolatile", "(Ljava/lang/Object;JJ)V"), ("putOrderedLong", "(Ljava/lang/Object;JJ)V")] {
		reg(vm, U, n, d, put_long);
	}
	for (n, d) in [("getObject", "(Ljava/lang/Object;J)Ljava/lang/Object;"), ("getObjectVolatile", "(Ljava/lang/Object;J)Ljava/lang/Object;")] {
		reg(vm, U, n, d, get_obj);
	}
	for (n, d) in [
		("putObject", "(Ljava/lang/Object;JLjava/lang/Object;)V"),
		("putObjectVolatile", "(Ljava/lang/Object;JLjava/lang/Object;)V"),
		("putOrderedObject", "(Ljava/lang/Object;JLjava/lang/Object;)V"),
	] {
		reg(vm, U, n, d, put_obj);
	}
	for n in ["getBoolean", "getBooleanVolatile"] {
		reg(vm, U, n, "(Ljava/lang/Object;J)Z", |vm, a| Ok(int(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).i() != 0)));
	}
	reg(vm, U, "getFloat", "(Ljava/lang/Object;J)F", |vm, a| Ok(Value::Float(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).f())));
	reg(vm, U, "putFloat", "(Ljava/lang/Object;JF)V", |vm, a| {
		write_slot(vm, arg(a, 1).r(), arg(a, 2).j(), Value::Float(arg(a, 3).f()));
		Ok(Value::Void)
	});
	reg(vm, U, "getDouble", "(Ljava/lang/Object;J)D", |vm, a| Ok(Value::Double(read_slot(vm, arg(a, 1).r(), arg(a, 2).j()).d())));
	reg(vm, U, "putDouble", "(Ljava/lang/Object;JD)V", |vm, a| {
		write_slot(vm, arg(a, 1).r(), arg(a, 2).j(), Value::Double(arg(a, 3).d()));
		Ok(Value::Void)
	});
	reg(vm, U, "compareAndSwapInt", "(Ljava/lang/Object;JII)Z", |vm, a| {
		let (o, off) = (arg(a, 1).r(), arg(a, 2).j());
		if read_slot(vm, o, off).i() == arg(a, 3).i() {
			write_slot(vm, o, off, Value::Int(arg(a, 4).i()));
			return Ok(int(true));
		}
		Ok(int(false))
	});
	reg(vm, U, "compareAndSwapLong", "(Ljava/lang/Object;JJJ)Z", |vm, a| {
		let (o, off) = (arg(a, 1).r(), arg(a, 2).j());
		if read_slot(vm, o, off).j() == arg(a, 3).j() {
			write_slot(vm, o, off, Value::Long(arg(a, 4).j()));
			return Ok(int(true));
		}
		Ok(int(false))
	});
	reg(vm, U, "compareAndSwapObject", "(Ljava/lang/Object;JLjava/lang/Object;Ljava/lang/Object;)Z", |vm, a| {
		let (o, off) = (arg(a, 1).r(), arg(a, 2).j());
		if read_slot(vm, o, off).r() == arg(a, 3).r() {
			write_slot(vm, o, off, Value::Ref(arg(a, 4).r()));
			return Ok(int(true));
		}
		Ok(int(false))
	});
	for n in ["loadFence", "storeFence", "fullFence"] {
		reg(vm, U, n, "()V", |_, _| Ok(Value::Void));
	}
	reg(vm, U, "park", "(ZJ)V", |vm, _| {
		vm.pump_coop_threads();
		Ok(Value::Void)
	});
	reg(vm, U, "unpark", "(Ljava/lang/Object;)V", |_, _| Ok(Value::Void));
	reg(vm, U, "allocateMemory", "(J)J", |vm, a| Ok(Value::Long(alloc_block(vm, arg(a, 1).j().max(0) as usize))));
	reg(vm, U, "reallocateMemory", "(JJ)J", |vm, a| {
		let old = arg(a, 1).j() as u64;
		let n = arg(a, 2).j().max(0) as usize;
		let prev = vm.st.unsafe_heap.remove(&old);
		let addr = alloc_block(vm, n);
		if let Some(p) = prev {
			let k = p.len().min(n);
			vm.st.unsafe_heap.get_mut(&(addr as u64)).unwrap()[..k].copy_from_slice(&p[..k]);
		}
		Ok(Value::Long(addr))
	});
	reg(vm, U, "freeMemory", "(J)V", |vm, a| {
		vm.st.unsafe_heap.remove(&(arg(a, 1).j() as u64));
		Ok(Value::Void)
	});
	reg(vm, U, "putByte", "(JB)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &[arg(a, 2).i() as u8]);
		Ok(Value::Void)
	});
	reg(vm, U, "getByte", "(J)B", |vm, a| Ok(Value::Int(mem_read::<1>(vm, arg(a, 1).j()).map(|b| b[0] as i8 as i32).unwrap_or(0))));
	reg(vm, U, "putShort", "(JS)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &(arg(a, 2).i() as i16).to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getShort", "(J)S", |vm, a| Ok(Value::Int(mem_read::<2>(vm, arg(a, 1).j()).map(|b| i16::from_le_bytes(b) as i32).unwrap_or(0))));
	reg(vm, U, "putChar", "(JC)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &(arg(a, 2).i() as u16).to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getChar", "(J)C", |vm, a| Ok(Value::Int(mem_read::<2>(vm, arg(a, 1).j()).map(|b| u16::from_le_bytes(b) as i32).unwrap_or(0))));
	reg(vm, U, "putInt", "(JI)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &arg(a, 2).i().to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getInt", "(J)I", |vm, a| Ok(Value::Int(mem_read::<4>(vm, arg(a, 1).j()).map(i32::from_le_bytes).unwrap_or(0))));
	reg(vm, U, "putLong", "(JJ)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &arg(a, 2).j().to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getLong", "(J)J", |vm, a| Ok(Value::Long(mem_read::<8>(vm, arg(a, 1).j()).map(i64::from_le_bytes).unwrap_or(0))));
	reg(vm, U, "putFloat", "(JF)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &arg(a, 2).f().to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getFloat", "(J)F", |vm, a| Ok(Value::Float(mem_read::<4>(vm, arg(a, 1).j()).map(f32::from_le_bytes).unwrap_or(0.0))));
	reg(vm, U, "putDouble", "(JD)V", |vm, a| {
		mem_write(vm, arg(a, 1).j(), &arg(a, 2).d().to_le_bytes());
		Ok(Value::Void)
	});
	reg(vm, U, "getDouble", "(J)D", |vm, a| Ok(Value::Double(mem_read::<8>(vm, arg(a, 1).j()).map(f64::from_le_bytes).unwrap_or(0.0))));
	reg(vm, U, "setMemory", "(Ljava/lang/Object;JJB)V", |vm, a| {
		let n = arg(a, 3).j().max(0) as usize;
		let v = arg(a, 4).i() as u8;
		if let Some(s) = unsafe_slice_mut(vm, arg(a, 2).j()) {
			let k = n.min(s.len());
			s[..k].fill(v);
		}
		Ok(Value::Void)
	});
	reg(vm, U, "copyMemory", "(Ljava/lang/Object;JLjava/lang/Object;JJ)V", |vm, a| {
		let (so, soff, dobj, doff, len) = (arg(a, 1).r(), arg(a, 2).j(), arg(a, 3).r(), arg(a, 4).j(), arg(a, 5).j());
		if len <= 0 {
			return Ok(Value::Void);
		}
		let src: Option<Vec<u8>> = if so.is_some() {
			array_bytes(vm, so).map(|b| b[((soff - 16).max(0) as usize).min(b.len())..].to_vec())
		} else {
			unsafe_slice(vm, soff, None).map(|s| s.to_vec())
		};
		let Some(src) = src else { return Ok(Value::Void) };
		let dst: Option<&mut [u8]> = if dobj.is_some() {
			vm.array_mut(dobj.unwrap()).and_then(|a| a.as_bytes_mut()).map(|b| {
				let st = ((doff - 16).max(0) as usize).min(b.len());
				&mut b[st..]
			})
		} else {
			unsafe_slice_mut(vm, doff)
		};
		if let Some(d) = dst {
			let n = (len as usize).min(src.len()).min(d.len());
			d[..n].copy_from_slice(&src[..n]);
		}
		Ok(Value::Void)
	});
	reg(vm, "java/util/concurrent/atomic/AtomicLong", "VMSupportsCS8", "()Z", |_, _| Ok(int(true)));

	fn copy_from(vm: &mut Vm, src: Option<Ref>, src_off: i64, dst_addr: i64, n: i64) {
		let Some(s) = array_bytes(vm, src).map(|b| b[(src_off.max(0) as usize).min(b.len())..].to_vec()) else { return };
		if n <= 0 {
			return;
		}
		if let Some(d) = unsafe_slice_mut(vm, dst_addr) {
			let k = (n as usize).min(s.len()).min(d.len());
			d[..k].copy_from_slice(&s[..k]);
		}
	}
	fn copy_to(vm: &mut Vm, src_addr: i64, dst: Option<Ref>, dst_off: i64, n: i64) {
		let Some(s) = unsafe_slice(vm, src_addr, None).map(|x| x.to_vec()) else { return };
		if n <= 0 {
			return;
		}
		let Some(d) = dst.and_then(|r| vm.array_mut(r)).and_then(|a| a.as_bytes_mut()) else { return };
		let st = (dst_off.max(0) as usize).min(d.len());
		let k = (n as usize).min(s.len()).min(d.len() - st);
		d[st..st + k].copy_from_slice(&s[..k]);
	}
	let b = "java/nio/Bits";
	reg(vm, b, "copyFromArray", "(Ljava/lang/Object;JJJJ)V", |vm, a| {
		copy_from(vm, arg(a, 0).r(), arg(a, 2).j(), arg(a, 3).j(), arg(a, 4).j());
		Ok(Value::Void)
	});
	reg(vm, b, "copyToArray", "(JLjava/lang/Object;JJJ)V", |vm, a| {
		copy_to(vm, arg(a, 0).j(), arg(a, 1).r(), arg(a, 3).j(), arg(a, 4).j());
		Ok(Value::Void)
	});
	for t in ["Short", "Int", "Long"] {
		reg(vm, b, &format!("copyFrom{t}Array"), "(Ljava/lang/Object;JJJ)V", |vm, a| {
			copy_from(vm, arg(a, 0).r(), arg(a, 1).j(), arg(a, 2).j(), arg(a, 3).j());
			Ok(Value::Void)
		});
		reg(vm, b, &format!("copyTo{t}Array"), "(JLjava/lang/Object;JJ)V", |vm, a| {
			copy_to(vm, arg(a, 0).j(), arg(a, 1).r(), arg(a, 2).j(), arg(a, 3).j());
			Ok(Value::Void)
		});
	}
}
