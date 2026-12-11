//! src/dos/ide.ts against vibe_dev::ide, scenario by scenario (tests/ts/ide_scenarios.json).

mod common;

use common::{Harness, fnv, n, pattern};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::ide::{DriveOptions, IdeController, MemoryBlockDevice};

/// The drives of scenario.drives, byte i of each being pattern(drive, i) as in adapters/ide.mjs.
fn make(sc: &Value) -> Box<dyn Device> {
	let mut ide = IdeController::default();
	for (slot, d) in sc["drives"].as_array().into_iter().flatten().enumerate() {
		if d.is_null() {
			continue;
		}
		let len = n(d, "sectors") as usize * 512;
		let img: Vec<u8> = (0..len as u32).map(|i| pattern(d, i)).collect();
		let opts = DriveOptions { model: d["model"].as_str().map(String::from), read_only: d["readOnly"].as_bool().unwrap_or(false), copy_on_write: d["copyOnWrite"].as_bool().unwrap_or(false), ..Default::default() };
		ide.attach_drive(slot, Box::new(MemoryBlockDevice::new(img, opts.read_only)), opts);
	}
	Box::new(ide)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let ide = h.dev::<IdeController>();
	match op["fn"].as_str().unwrap() {
		"readback" => json!(fnv(&ide.read_back(n(op, "slot") as usize, n(op, "lba"), n(op, "count") as usize))),
		"pending" => json!([ide.is_irq_pending(), ide.cow_sector_count(0), ide.cow_sector_count(1)]),
		"reimport" => {
			let s = ide.export_state();
			ide.import_state(&s);
			Value::Null
		}
		"detach" => {
			ide.detach_drive(n(op, "slot") as usize);
			Value::Null
		}
		f => panic!("ide: unknown call {}", f),
	}
}

#[test]
fn ide_matches_typescript() {
	let (s, r) = common::check(&["ide_scenarios.json"], make, call);
	eprintln!("ide: {} scenarios, {} records match", s, r);
}
