//! src/dos/usbTablet.ts against vibe_dev::usb_tablet, scenario by scenario
//! (tests/ts/usbtablet_scenarios.json).

mod common;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::usb_tablet::UsbTablet;

fn make(_: &Value) -> Box<dyn Device> {
	Box::new(UsbTablet::default())
}

fn f(op: &Value, k: &str) -> f64 {
	op[k].as_f64().unwrap_or(0.0)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let r = {
		let (bus, mut ctx) = h.split();
		let d = bus.get::<UsbTablet>().unwrap();
		match op["fn"].as_str().unwrap() {
			"move" => {
				d.set_absolute_position(&mut ctx, f(op, "x"), f(op, "y"), f(op, "w"), f(op, "h"), n(op, "buttons") as u8, f(op, "wheel"));
				Value::Null
			}
			"key" => {
				d.inject_usb_key_scancode(&mut ctx, n(op, "sc") as u8, op["ext"].as_bool().unwrap_or(false));
				Value::Null
			}
			"frame" => {
				d.process_frame(&mut ctx);
				Value::Null
			}
			"relocate" => {
				d.relocate_io_base(n(op, "base") as u16);
				json!(d.io_base())
			}
			"keyboard" => {
				d.set_keyboard_enabled(op["on"].as_bool().unwrap_or(false));
				Value::Null
			}
			"import" => {
				d.import(&op["state"]);
				Value::Null
			}
			"roundtrip" => {
				let st = d.export();
				d.import(&st);
				Value::Null
			}
			"info" => json!([
				d.is_running(),
				d.is_active(),
				d.is_configured(),
				d.is_keyboard_active(),
				d.is_keyboard_enabled(),
				d.device_address(),
				d.keyboard_device_address(),
				d.keyboard_leds(),
				d.report_bytes(),
				d.keyboard_report_bytes()
			]),
			x => panic!("usbtablet: unknown call {}", x),
		}
	};
	h.bus.check_remap();
	r
}

#[test]
fn usb_tablet_matches_typescript() {
	let (s, r) = common::check(&["usbtablet_scenarios.json"], make, call);
	eprintln!("usbtablet: {} scenarios, {} records match", s, r);
}
