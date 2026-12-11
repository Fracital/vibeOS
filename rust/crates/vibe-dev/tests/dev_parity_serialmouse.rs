//! src/dos/serialMouse.ts against vibe_dev::serial_mouse, scenario by scenario
//! (tests/ts/serialmouse_scenarios.json): the COM1 serial mouse UART and the InPort mouse.

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::serial_mouse::{InPortMouse, SerialMouse};

fn make(sc: &Value) -> Box<dyn Device> {
	match sc["device"].as_str().unwrap() {
		"serialmouse" => Box::new(SerialMouse::default()),
		"inportmouse" => Box::new(InPortMouse::default()),
		d => panic!("unknown device {}", d),
	}
}

fn f(op: &Value, k: &str) -> f64 {
	op[k].as_f64().unwrap_or(0.0)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let fname = op["fn"].as_str().unwrap();
	let (bus, mut ctx) = h.split();
	if let Some(m) = bus.get::<SerialMouse>() {
		match fname {
			"attach_bda" => m.attach_bda(ctx.mem.ram),
			"move" => m.on_pointer_move(&mut ctx, f(op, "dx"), f(op, "dy"), n(op, "buttons") as u8, f(op, "maxStep")),
			"info" => return json!([m.is_listening(), m.has_pending_packet(), m.init_epoch()]),
			"reset" => m.reset(),
			"import" => m.import_state(&op["state"]),
			other => panic!("serialmouse: unknown call {}", other),
		}
		return Value::Null;
	}
	let m = bus.get::<InPortMouse>().unwrap();
	match fname {
		"move" => m.on_pointer_move(&mut ctx, f(op, "dx"), f(op, "dy"), n(op, "buttons") as u8),
		"tick" => m.tick_with_isr(&mut ctx, n(op, "isr") as u8),
		"info" => return json!(m.is_listening()),
		"reset" => m.reset(),
		other => panic!("inportmouse: unknown call {}", other),
	}
	Value::Null
}

#[test]
fn serial_and_inport_mouse_match_typescript() {
	let (s, r) = common::check(&["serialmouse_scenarios.json"], make, call);
	eprintln!("serial mouse: {} scenarios, {} records match", s, r);
}
