//! src/dos/apic.ts (LocalApic, IoApic) against vibe_dev::apic (tests/ts/apic_scenarios.json
//! and ioapic_scenarios.json). The TS callbacks are recorded by the adapters and compared
//! with the Rust queues through 'drain' calls.

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::apic::{IoApic, LocalApic};
use vibe_dev::device::Device;
use vibe_dev::hyperv::HvApicAssistPage;

fn make(sc: &Value) -> Box<dyn Device> {
	if sc["device"] == "ioapic" {
		return Box::new(IoApic::new(n(sc, "ioApicId") as u32));
	}
	let mut a = LocalApic::new(n(sc, "apicId") as u32);
	if sc["assist"].as_bool() == Some(true) {
		a.assist = Some(HvApicAssistPage::default());
	}
	Box::new(a)
}

fn js_num(v: f64) -> Value {
	json!(v)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let f = op["fn"].as_str().unwrap();
	let Harness { ram, bus, .. } = h;
	if let Some(io) = bus.get::<IoApic>() {
		return match f {
			"drain" => json!(io.delivered.drain(..).map(|d| json!([d.vector, d.dest, d.dest_mode, d.delivery_mode, d.level])).collect::<Vec<_>>()),
			"raise" => {
				io.raise_irq(op["gsi"].as_i64().unwrap() as i32);
				Value::Null
			}
			"lower" => {
				io.lower_irq(op["gsi"].as_i64().unwrap() as i32);
				Value::Null
			}
			"level" => {
				io.set_irq_level(op["gsi"].as_i64().unwrap() as i32, op["high"].as_bool().unwrap());
				Value::Null
			}
			"eoi" => {
				io.handle_eoi(n(op, "vector") as u32);
				Value::Null
			}
			"import" => {
				io.import(&op["state"]);
				Value::Null
			}
			"reset" => {
				io.reset();
				Value::Null
			}
			_ => panic!("ioapic: unknown call {}", f),
		};
	}
	let a = bus.get::<LocalApic>().unwrap();
	match f {
		"drain" => {
			let ipis: Vec<Value> = a.ipis.drain(..).map(|i| json!([i.dest, i.delivery_mode, i.vector, i.shorthand])).collect();
			let eois: Vec<u8> = a.eois.drain(..).collect();
			json!({ "ipis": ipis, "eois": eois })
		}
		"raise" => {
			a.raise_vector(n(op, "vector") as u32, op["level"].as_bool().unwrap_or(false));
			Value::Null
		}
		"tick" => {
			a.tick_cycles(op["cycles"].as_f64().unwrap());
			Value::Null
		}
		"pending" => json!(a.pending_vector(ram)),
		"has" => json!(a.has_pending_interrupt(ram)),
		"take" => json!(a.take_pending_vector(ram)),
		"ack" => json!(a.acknowledge_vector(n(op, "vector") as u32)),
		"deadline" => a.next_timer_deadline_cycles().map(js_num).unwrap_or(Value::Null),
		"cr8" => {
			a.cr8 = n(op, "value") as u8;
			Value::Null
		}
		"tprFromCr8" => {
			a.set_tpr_from_cr8(n(op, "value") as u32);
			json!(a.cr8_from_tpr())
		}
		"assistMsr" => {
			a.assist.as_mut().unwrap().write_msr(n(op, "lo") as u32, n(op, "hi") as u32, Some(ram));
			Value::Null
		}
		"assistState" => {
			let p = a.assist.as_ref().unwrap().export();
			json!({ "enabled": p["enabled"], "gpa": p["gpa"], "armed": p["armed"], "armedCount": p["armedCount"], "fastEoiCount": p["fastEoiCount"], "msr": p["msr"] })
		}
		"import" => {
			a.import(&op["state"]);
			Value::Null
		}
		"reset" => {
			a.reset();
			Value::Null
		}
		_ => panic!("apic: unknown call {}", f),
	}
}

#[test]
fn local_and_io_apic_match_typescript() {
	let (s, r) = common::check(&["apic_scenarios.json", "ioapic_scenarios.json"], make, call);
	eprintln!("apic: {} scenarios, {} records match", s, r);
}
