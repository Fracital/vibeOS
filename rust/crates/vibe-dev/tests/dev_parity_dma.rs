//! src/dos/dma.ts against vibe_dev::dma, scenario by scenario (tests/ts/dma_scenarios.json).

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::{Device, PhysMem};
use vibe_dev::dma::DualDma;

fn make(_: &Value) -> Box<dyn Device> {
	Box::new(DualDma::new())
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let ch = n(op, "ch") as usize;
	let Harness { ram, bus, .. } = h;
	let d = bus.get::<DualDma>().unwrap();
	match op["fn"].as_str().unwrap() {
		"read" => json!(d.read_channel_bytes(ch, n(op, "count") as usize, &PhysMem { ram })),
		"write" => {
			let data: Vec<u8> = op["data"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect();
			json!(d.write_channel_bytes(ch, &data, &mut PhysMem { ram }))
		}
		"info" => json!([d.physical_address(ch), d.remaining_bytes(ch), d.is_masked(ch), d.is_auto_init(ch), d.is_terminal_count(ch)]),
		"reset" => {
			d.reset();
			Value::Null
		}
		f => panic!("dma: unknown call {}", f),
	}
}

#[test]
fn dma_matches_typescript() {
	let (s, r) = common::check(&["dma_scenarios.json"], make, call);
	eprintln!("dma: {} scenarios, {} records match", s, r);
}
