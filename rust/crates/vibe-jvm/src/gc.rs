// Non-moving mark-sweep collector. Roots: the VM slot stack (scanned conservatively, since
// slots are untagged), class statics, class objects, interned strings, constant pool caches,
// cooperative threads, pinned handles and objects natives allocated during their current call.
// Heap objects are traced precisely from their class layouts.

use crate::classfile::Kind;
use crate::heap::{ArrayData, Body, NativeData, Ref, Value};
use crate::vm::{CpCache, Vm};

#[derive(Default, Clone, Debug)]
pub struct GcStats {
	pub collections: u64,
	pub freed: u64,
	pub last_live: usize,
	pub total_ns: u64,
}

impl Vm {
	#[inline]
	pub(crate) fn maybe_gc(&mut self) {
		if self.heap.allocated_since_gc >= self.gc_threshold {
			self.gc();
		}
	}

	pub fn gc(&mut self) {
		let t0 = crate::clock::nanos();
		let mut stack: Vec<u32> = Vec::with_capacity(4096);
		let n = self.heap.objs.len() as u64;
		macro_rules! root {
			($v:expr) => {{
				let v: u64 = $v;
				if v != 0 && v < n {
					let o = &mut self.heap.objs[v as usize];
					if !o.mark && !matches!(o.body, Body::Free) {
						o.mark = true;
						stack.push(v as u32);
					}
				}
			}};
		}
		// conservative: any live handle value in the used part of the slot stack
		for i in 0..self.sp.min(self.stack_len()) {
			root!(self.stack_get(i));
		}
		for ci in 0..self.classes.len() {
			let c = &self.classes[ci];
			let refs: Vec<u64> = c
				.statics
				.iter()
				.zip(c.static_kinds.iter())
				.filter(|(_, k)| **k == Kind::Ref)
				.map(|(v, _)| *v)
				.chain(c.class_object.map(|r| r.0.get() as u64))
				.chain(c.cp_cache.iter().filter_map(|e| match e {
					CpCache::Ldc(v, Kind::Ref) => Some(*v),
					_ => None,
				}))
				.collect();
			for v in refs {
				root!(v);
			}
		}
		let extra: Vec<u64> = self
			.interned
			.values()
			.chain(self.pinned.iter())
			.chain(self.heap.temps.iter())
			.chain(self.current_thread.iter())
			.map(|r| r.0.get() as u64)
			.collect();
		for v in extra {
			root!(v);
		}
		let threads: Vec<u64> = self
			.coop_threads
			.iter()
			.flat_map(|t| {
				let t = t.borrow();
				std::iter::once(t.thread_obj).chain(t.roots.clone()).map(|r| r.0.get() as u64).collect::<Vec<_>>()
			})
			.collect();
		for v in threads {
			root!(v);
		}

		// trace
		let mut kids: Vec<u64> = Vec::new();
		while let Some(i) = stack.pop() {
			kids.clear();
			{
				let o = &self.heap.objs[i as usize];
				match &o.body {
					Body::Fields(f) => {
						let slots = &self.classes[o.class.0 as usize].inst_slots;
						for (k, s) in f.iter().enumerate() {
							if slots.get(k).map(|fs| fs.kind == Kind::Ref).unwrap_or(false) {
								kids.push(*s);
							}
						}
					}
					Body::Array(ArrayData::Ref(a)) => kids.extend(a.iter().map(|r| Ref::slot(*r))),
					_ => {}
				}
				if let Some(ex) = &o.extra {
					kids.extend(ex.values().filter_map(|v| v.r()).map(|r| r.0.get() as u64));
				}
				match o.native.as_deref() {
					Some(NativeData::Lambda(l)) => kids.extend(l.captured.iter().filter_map(|v| v.r()).map(|r| r.0.get() as u64)),
					Some(NativeData::Value(Value::Ref(Some(r)))) => kids.push(r.0.get() as u64),
					_ => {}
				}
			}
			for &v in &kids {
				root!(v);
			}
		}

		// sweep
		let mut freed = 0u64;
		let mut live = 0usize;
		for (i, o) in self.heap.objs.iter_mut().enumerate().skip(1) {
			if matches!(o.body, Body::Free) {
				continue;
			}
			if o.mark {
				o.mark = false;
				live += 1;
			} else {
				o.body = Body::Free;
				o.data = std::ptr::null_mut();
				o.len = 0;
				o.kind = crate::heap::BODY_FREE;
				o.extra = None;
				o.native = None;
				self.heap.free.push(i as u32);
				freed += 1;
			}
		}
		self.heap.live = live;
		self.heap.allocated_since_gc = 0;
		self.gc_threshold = (live / 2).max(self.gc_min_threshold);
		let dt = crate::clock::nanos() - t0;
		self.gc_stats.collections += 1;
		self.gc_stats.freed += freed;
		self.gc_stats.last_live = live;
		self.gc_stats.total_ns += dt;
	}
}
