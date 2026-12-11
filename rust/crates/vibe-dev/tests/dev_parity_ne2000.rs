//! src/dos/ne2000.ts against vibe_dev::ne2000, scenario by scenario (tests/ts/ne2000_scenarios.json).

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::ne2000::Ne2000;

fn make(_: &Value) -> Box<dyn Device> {
	Box::new(Ne2000::default())
}

fn bytes(v: &Value) -> Vec<u8> {
	v.as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect()
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let Harness { irq, bus, .. } = h;
	let r = {
		let d = bus.get::<Ne2000>().unwrap();
		match op["fn"].as_str().unwrap() {
			"receive" => json!(d.receive_frame(irq, &bytes(&op["frame"]), op["defer"].as_bool().unwrap_or(false))),
			"flush" => {
				d.flush_rx_irq(irq);
				Value::Null
			}
			"tx" => json!(std::mem::take(&mut d.tx_frames)),
			"counters" => json!([d.rx_irq_wakes, d.rx_ring_freed]),
			"relocate" => {
				d.relocate_pci_base(n(op, "base") as u16);
				json!(d.pci_io_base())
			}
			"roundtrip" => {
				let st = d.export();
				d.import(&st);
				Value::Null
			}
			"reset" => {
				d.reset();
				Value::Null
			}
			f => panic!("ne2000: unknown call {}", f),
		}
	};
	bus.check_remap();
	r
}

#[test]
fn ne2000_matches_typescript() {
	let (s, r) = common::check(&["ne2000_scenarios.json"], make, call);
	eprintln!("ne2000: {} scenarios, {} records match", s, r);
}
