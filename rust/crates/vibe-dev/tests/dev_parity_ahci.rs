//! src/dos/ahci.ts against vibe_dev::ahci, scenario by scenario (tests/ts/ahci_scenarios.json).

mod common;

use common::{Harness, fnv, n, pattern};
use serde_json::{Value, json};
use vibe_dev::ahci::AhciController;
use vibe_dev::device::Device;
use vibe_dev::ide::MemoryBlockDevice;

fn make(sc: &Value) -> Box<dyn Device> {
	let base = sc["mmioBase"].as_u64().unwrap_or(0xFEBF_0000) as u32;
	let irq = sc["irq"].as_u64().unwrap_or(11) as u8;
	let mut ahci = AhciController::new(base, irq);
	let d = &sc["drive"];
	if d.is_object() {
		let len = n(d, "sectors") as usize * 512;
		let img: Vec<u8> = (0..len as u32).map(|i| pattern(d, i)).collect();
		ahci.attach_drive(Some(Box::new(MemoryBlockDevice::new(img, d["readOnly"].as_bool().unwrap_or(false)))));
	} else {
		ahci.attach_drive(None);
	}
	Box::new(ahci)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let v = call_inner(h, op);
	// common::run only remaps after port and MMIO ops; a relocation from a call must take
	// effect before the next op, as memory.unregisterMmio/registerMmio do in TS
	h.bus.check_remap();
	v
}

fn call_inner(h: &mut Harness, op: &Value) -> Value {
	let a = h.dev::<AhciController>();
	match op["fn"].as_str().unwrap() {
		"readback" => json!(fnv(&a.drive_mut().unwrap().read_sectors(n(op, "lba"), n(op, "count") as usize))),
		"relocate" => {
			a.relocate_mmio(n(op, "base") as u32);
			json!(a.mmio_base)
		}
		"reset" => {
			a.reset();
			Value::Null
		}
		"reimport" => {
			let s = a.export_state();
			a.import_state(&s);
			Value::Null
		}
		"importNull" => {
			a.import_state(&Value::Null);
			Value::Null
		}
		f => panic!("ahci: unknown call {}", f),
	}
}

#[test]
fn ahci_matches_typescript() {
	let (s, r) = common::check(&["ahci_scenarios.json"], make, call);
	eprintln!("ahci: {} scenarios, {} records match", s, r);
}
