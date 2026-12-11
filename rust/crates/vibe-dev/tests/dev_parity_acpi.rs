//! src/dos/acpi.ts against vibe_dev::acpi (tests/ts/acpi_scenarios.json): the PM device on
//! its ports and the table builders, compared as FNV hashes per table plus full hex dumps.

mod common;

use common::{Harness, fnv, n};
use serde_json::{Value, json};
use vibe_dev::acpi::{AcpiPm, AcpiPmEvent, AcpiTableOptions, acpi_checksum, build_acpi_tables, build_dsdt_aml, encode_eisa_id, ACPI_HPET_ADDR};
use vibe_dev::device::Device;

fn make(sc: &Value) -> Box<dyn Device> {
	Box::new(AcpiPm::new(n(sc, "clock0") as f64))
}

fn hex(b: &[u8]) -> String {
	b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn opt_u32(o: &Value, k: &str) -> Option<u32> {
	o[k].as_u64().map(|x| x as u32)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let f = op["fn"].as_str().unwrap();
	if f == "clock" {
		h.now_ns = n(op, "ns");
		return Value::Null;
	}
	let now = h.now_ns as f64;
	let Harness { irq, bus, .. } = h;
	let d = bus.get::<AcpiPm>().unwrap();
	d.clock_ns = now;
	match f {
		"advance" => {
			d.advance_ns(irq, op["ns"].as_f64().unwrap());
			Value::Null
		}
		"pm1event" => {
			d.raise_pm1_event(irq, n(op, "bit") as u32);
			Value::Null
		}
		"timer" => json!(d.read_pm_timer(irq)),
		"drain" => json!(d
			.events
			.drain(..)
			.map(|e| match e {
				AcpiPmEvent::Sleep(t) => json!(["sleep", t]),
				AcpiPmEvent::PowerOff => json!(["off"]),
				AcpiPmEvent::Reset => json!(["reset"]),
			})
			.collect::<Vec<_>>()),
		"import" => {
			d.import(&op["state"]);
			Value::Null
		}
		"reset" => {
			d.reset();
			Value::Null
		}
		"checksum" => {
			let b: Vec<u8> = op["bytes"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect();
			json!(acpi_checksum(&b))
		}
		"eisa" => match encode_eisa_id(op["id"].as_str().unwrap()) {
			Ok(v) => json!(v),
			Err(_) => json!("error"),
		},
		"dsdtAml" => json!(hex(&build_dsdt_aml(opt_u32(op, "hpetAddr").unwrap_or(ACPI_HPET_ADDR)))),
		"build" => {
			let o = &op["options"];
			let b = build_acpi_tables(&AcpiTableOptions {
				acpi_base: n(o, "acpiBase") as u32,
				rsdp_addr: n(o, "rsdpAddr") as u32,
				cpu_count: o["cpuCount"].as_f64(),
				io_apic_id: opt_u32(o, "ioApicId"),
				lapic_addr: opt_u32(o, "lapicAddr"),
				io_apic_addr: opt_u32(o, "ioApicAddr"),
				hpet_addr: opt_u32(o, "hpetAddr"),
			});
			let a = b.addresses;
			let tables: [(&str, &Vec<u8>); 8] = [("rsdp", &b.rsdp), ("facs", &b.facs), ("dsdt", &b.dsdt), ("fadt", &b.fadt), ("madt", &b.madt), ("hpet", &b.hpet), ("rsdt", &b.rsdt), ("xsdt", &b.xsdt)];
			let mut sums = serde_json::Map::new();
			for (k, t) in tables {
				sums.insert(k.into(), json!([t.len(), fnv(t)]));
			}
			let mut out = json!({
				"acpiBase": b.acpi_base, "rsdpAddr": b.rsdp_addr, "totalSize": b.total_size,
				"addresses": { "rsdp": a.rsdp, "facs": a.facs, "dsdt": a.dsdt, "fadt": a.fadt, "madt": a.madt, "hpet": a.hpet, "rsdt": a.rsdt, "xsdt": a.xsdt },
				"blob": fnv(&b.reclaim_blob), "blobLen": b.reclaim_blob.len(), "sums": sums,
			});
			for k in op["full"].as_array().into_iter().flatten() {
				let k = k.as_str().unwrap();
				let t = tables.iter().find(|(n, _)| *n == k).unwrap().1;
				out[k] = json!(hex(t));
			}
			out
		}
		_ => panic!("acpi: unknown call {}", f),
	}
}

#[test]
fn acpi_pm_and_tables_match_typescript() {
	let (s, r) = common::check(&["acpi_scenarios.json"], make, call);
	eprintln!("acpi: {} scenarios, {} records match", s, r);
}
