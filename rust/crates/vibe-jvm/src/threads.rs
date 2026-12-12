// Cooperative Java threads. Thread.start never creates a host thread: known thread bodies
// (the integrated server, region file IO, chunk render workers, Netty executors) get a step
// function that the main thread pumps from sleep/yield/park/wait and the LWJGL frame tick.
// Obfuscated names are Minecraft 1.12.2's (bgx ThreadedFileIOBase, bxn ChunkRenderWorker).

use crate::heap::{Ref, Value, NULL};
use crate::vm::{JResult, Vm};

pub fn start_java_thread(vm: &mut Vm, t: Ref) -> JResult<()> {
	let target = vm.field_ref(t, "target", "Ljava/lang/Runnable;").unwrap_or(t);
	let name = crate::natives::thread_name_pub(vm, t);
	let tcls = vm.class_name_of(target).to_string();
	if let Some(hook) = vm.on_thread_start.as_mut() {
		hook(&name, &tcls);
	}
	vm.set_field(t, "threadStatus", "I", Value::Int(5));

	// MC SoundManager starts paulscode from a one-shot loader thread
	if name == "Sound Library Loader" {
		let tc = vm.class_name_of(target).to_string();
		let prev = vm.current_thread.replace(t);
		let r = vm.invoke_virtual(&tc, "run", "()V", &[target.into()]);
		vm.current_thread = prev;
		vm.set_field(t, "threadStatus", "I", Value::Int(2));
		if let Err(e) = r {
			let d = vm.describe_throw(&e);
			vm.err(&format!("[JVM Thread \"{name}\"] Uncaught exception: {d}"));
		}
		return Ok(());
	}

	// paulscode CommandThread / StreamThread: each step re-enters run(); the first snooze() of a
	// step returns (the thread "woke up"), the second unwinds the step
	if vm.instance_of(Some(t), "paulscode/sound/SimpleThread") {
		let tc = vm.class_name_of(t).to_string();
		vm.add_coop_thread(t, name, vec![t], move |vm| {
			let saved = vm.st.snooze_step.replace(0);
			let r = vm.invoke_virtual(&tc, "run", "()V", &[t.into()]);
			vm.st.snooze_step = saved;
			match r {
				Ok(_) => Ok(false),
				Err(crate::vm::Throw::Fatal(m)) if m == COOP_YIELD => Ok(true),
				Err(e) => Err(e),
			}
		});
		return Ok(());
	}

	let target_class = vm.obj_class(target);
	if vm.is_assignable_name("net/minecraft/server/MinecraftServer", target_class) {
		let mut phase = 0;
		let mut next_tick: i64 = 0;
		let tc = tcls.clone();
		vm.add_coop_thread(t, name, vec![target], move |vm| {
			if phase == 0 {
				vm.set_field(target, "aa", "Ljava/lang/Thread;", t.into());
				let ok = vm.invoke_virtual(&tc, "j", "()Z", &[target.into()])?.i();
				if ok != 0 {
					vm.set_field(target, "ab", "J", Value::Long(crate::natives::now_millis_pub()));
					vm.set_field(target, "Q", "Z", Value::Int(1));
					phase = 1;
					return Ok(true);
				}
				phase = 2;
				vm.set_field(target, "x", "Z", Value::Int(1));
				return Ok(false);
			}
			if phase == 1 {
				if vm.get_field(target, "w", "Z").i() == 0 {
					let r = vm.invoke_virtual(&tc, "u", "()V", &[target.into()]);
					vm.set_field(target, "x", "Z", Value::Int(1));
					phase = 2;
					r?;
					return Ok(false);
				}
				// MinecraftServer.run ticks every 50 ms, catching up a little when behind; the client
				// pumps this step from every Display.update, Thread.sleep and Thread.yield, so
				// ticking on each pump ran the server two or three times per frame
				let now = crate::natives::now_millis_pub();
				if next_tick == 0 {
					next_tick = now;
				}
				if now < next_tick {
					return Ok(true);
				}
				// more than a second behind (world load, a stall): skip the backlog like vanilla's
				// "Can't keep up!" path instead of ticking it all
				if now - next_tick > 1000 {
					next_tick = now;
				}
				// one tick per pump: on one thread every tick delays a frame, so a slow server
				// runs behind real time instead of stacking ticks into one frame
				for _ in 0..1 {
					vm.set_field(target, "ab", "J", Value::Long(now));
					vm.invoke_virtual(&tc, "C", "()V", &[target.into()])?;
					next_tick += 50;
					if crate::natives::now_millis_pub() < next_tick {
						break;
					}
				}
				vm.stats.server_ticks += 1;
				return Ok(true);
			}
			Ok(false)
		});
		return Ok(());
	}

	if tcls == "bgx" {
		vm.add_coop_thread(t, name, vec![target], move |vm| {
			vm.invoke_virtual("bgx", "c", "()V", &[target.into()])?;
			Ok(true)
		});
		return Ok(());
	}

	if tcls == "bxn" {
		vm.add_coop_thread(t, name, vec![target], move |vm| {
			if !vm.has_field_value(target, "d", "Z") || vm.get_field(target, "d", "Z").i() == 0 {
				if vm.has_field_value(target, "d", "Z") {
					return Ok(false);
				}
			}
			let Some(dispatcher) = vm.field_ref(target, "b", "Lbxm;") else { return Ok(false) };
			let Some(queue) = vm.field_ref(dispatcher, "f", "Ljava/util/concurrent/PriorityBlockingQueue;") else {
				return Ok(true);
			};
			let qc = vm.class_name_of(queue).to_string();
			for _ in 0..4 {
				let task = vm.invoke_virtual(&qc, "poll", "()Ljava/lang/Object;", &[queue.into()])?;
				if task.is_null() {
					break;
				}
				vm.invoke_virtual("bxn", "a", "(Lbxk;)V", &[target.into(), task])?;
			}
			Ok(true)
		});
		return Ok(());
	}

	let mut unwrapped = target;
	if vm.class_name_of(unwrapped).contains("DefaultRunnableDecorator") {
		if let Some(inner) = vm.field_ref(unwrapped, "r", "Ljava/lang/Runnable;") {
			unwrapped = inner;
		}
	}
	if vm.class_name_of(unwrapped).starts_with("io/netty/util/concurrent/SingleThreadEventExecutor") {
		let mut exec = vm.field_ref(unwrapped, "this$0", "Lio/netty/util/concurrent/SingleThreadEventExecutor;");
		if exec.is_none() {
			exec = find_ref_field_of(vm, unwrapped, "io/netty/util/concurrent/SingleThreadEventExecutor");
		}
		if let Some(exec) = exec {
			vm.set_field(exec, "thread", "Ljava/lang/Thread;", t.into());
			vm.add_coop_thread(t, name, vec![exec], move |vm| {
				let state = if vm.has_field_value(exec, "state", "I") { vm.get_field(exec, "state", "I").i() } else { 2 };
				if state >= 3 {
					return Ok(false);
				}
				let ec = vm.class_name_of(exec).to_string();
				vm.invoke_virtual(&ec, "runAllTasks", "()Z", &[exec.into()])?;
				if let Some(h) = vm.executor_step_hook.clone() {
					h(vm, exec)?;
				}
				Ok(true)
			});
			let prev = vm.current_thread;
			vm.current_thread = Some(t);
			let ec = vm.class_name_of(exec).to_string();
			let r = vm.invoke_virtual(&ec, "runAllTasks", "()Z", &[exec.into()]);
			vm.current_thread = prev;
			r?;
			return Ok(());
		}
	}

	if let Some(h) = vm.thread_start_hook.clone() {
		if let Some(step) = h(vm, t, target) {
			vm.add_coop_thread(t, name, vec![target], step);
		}
	}
	Ok(())
}

fn find_ref_field_of(vm: &mut Vm, obj: Ref, class: &str) -> Option<Ref> {
	let vals: Vec<Option<Ref>> = match &vm.heap.get(obj).body {
		crate::heap::Body::Fields(f) => {
			let c = vm.obj_class(obj);
			let slots = &vm.class(c).inst_slots;
			f.iter()
				.enumerate()
				.filter(|(i, _)| slots.get(*i).map(|s| s.kind == crate::classfile::Kind::Ref).unwrap_or(false))
				.map(|(_, v)| Ref::from_slot(*v))
				.collect()
		}
		_ => Vec::new(),
	};
	vals.into_iter().flatten().find(|r| vm.instance_of(Some(*r), class))
}

pub const COOP_YIELD: &str = "__vibe_coop_yield__";

// Fast 5x5 chunk spawn preload instead of 25x25, so integrated world creation finishes in seconds.
pub fn register(vm: &mut Vm) {
	vm.register_native("paulscode/sound/SimpleThread", "snooze", "(J)V", |vm, _| match vm.st.snooze_step {
		Some(0) => {
			vm.st.snooze_step = Some(1);
			Ok(Value::Void)
		}
		Some(_) => Err(crate::vm::Throw::Fatal(COOP_YIELD.into())),
		None => {
			vm.pump_coop_threads();
			Ok(Value::Void)
		}
	});
	vm.register_native("net/minecraft/server/MinecraftServer", "l", "()V", |vm, a| {
		let server = a[0].r().unwrap();
		let worlds = vm.field_ref(server, "d", "[Loo;");
		let overworld = vm.ref_array(worlds).and_then(|w| w.first().copied().flatten());
		let Some(ow) = overworld else { return Ok(Value::Void) };
		let spawn = vm.invoke_virtual("oo", "T", "()Let;", &[ow.into()])?;
		let cp = vm.invoke_virtual("oo", "r", "()Lon;", &[ow.into()])?;
		if spawn.is_null() || cp.is_null() {
			return Ok(Value::Void);
		}
		let sx = vm.invoke_virtual("et", "p", "()I", &[spawn])?.i();
		let sz = vm.invoke_virtual("et", "r", "()I", &[spawn])?.i();
		let mut dx = -32;
		while dx <= 32 {
			let mut dz = -32;
			while dz <= 32 {
				vm.invoke_virtual("on", "c", "(II)Laxw;", &[cp, Value::Int((sx + dx) >> 4), Value::Int((sz + dz) >> 4)])?;
				dz += 16;
			}
			dx += 16;
		}
		vm.invoke_virtual("net/minecraft/server/MinecraftServer", "t", "()V", &[server.into()])?;
		let _ = NULL;
		Ok(Value::Void)
	});
}
