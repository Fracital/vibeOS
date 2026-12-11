//! src/dos/hpet.ts against vibe_dev::hpet (tests/ts/hpet_scenarios.json).

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::hpet::Hpet;
use vibe_dev::hyperv::jbig;

fn make(sc: &Value) -> Box<dyn Device> {
	let mut h = Hpet::new();
	if sc["readTick"].as_bool() == Some(true) {
		h.read_tick_ns = Some(100.0);
	}
	Box::new(h)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let Harness { irq, bus, .. } = h;
	let d = bus.get::<Hpet>().unwrap();
	match op["fn"].as_str().unwrap() {
		"tick" => {
			d.tick_ns(irq, op["ns"].as_f64().unwrap());
			Value::Null
		}
		"read64" => jbig(d.read64(irq, n(op, "offset") as u32) as i128),
		"write64" => {
			d.write64(n(op, "offset") as u32, u64::from_str_radix(op["value"].as_str().unwrap(), 16).unwrap());
			Value::Null
		}
		"info" => json!([d.is_enabled(), d.is_legacy_route(), d.int_status, format!("{:x}", d.main_counter), d.timer_gsi(0), d.timer_gsi(1), d.timer_gsi(2)]),
		"import" => {
			d.import(&op["state"]);
			Value::Null
		}
		"reset" => {
			d.reset();
			Value::Null
		}
		f => panic!("hpet: unknown call {}", f),
	}
}

#[test]
fn hpet_matches_typescript() {
	let (s, r) = common::check(&["hpet_scenarios.json"], make, call);
	eprintln!("hpet: {} scenarios, {} records match", s, r);
}
