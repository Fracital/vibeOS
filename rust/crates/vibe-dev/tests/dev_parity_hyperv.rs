//! src/dos/hyperv.ts (HyperVEnlightenments) and the reference TSC page, APIC assist page
//! and HLT idle warper of src/dos/hypervisorWasm.ts against vibe_dev::hyperv
//! (tests/ts/hyperv_scenarios.json).

mod common;

use std::sync::Mutex;

use common::{Harness, n};
use serde_json::{Value, json};
use vibe_dev::device::Device;
use vibe_dev::hyperv::{HltIdleWarper, HvApicAssistPage, HvApicOp, HvRefTscPage, HyperV, TimerDeadlines, jbig};

/// The side objects one scenario creates through call ops (the harness bus holds HyperV).
#[derive(Default)]
struct Side {
	clock_ms: f64,
	tpr: u32,
	tsc: Option<HvRefTscPage>,
	assist: HvApicAssistPage,
	warper: Option<HltIdleWarper>,
}

static SIDE: Mutex<Option<Side>> = Mutex::new(None);

fn make(sc: &Value) -> Box<dyn Device> {
	let clock = sc["clockMs"].as_f64().unwrap_or(0.0);
	*SIDE.lock().unwrap() = Some(Side { clock_ms: clock, ..Default::default() });
	let mut hv = HyperV::new(sc["maxVcpus"].as_f64(), sc["maxLogicalProcessors"].as_f64(), sc["gpuParavirt"].as_bool().unwrap_or(true), clock);
	hv.apic_hooks = sc["hooks"].as_bool().unwrap_or(true);
	Box::new(hv)
}

fn opt_ram<'a>(op: &Value, ram: &'a mut [u8]) -> Option<&'a mut [u8]> {
	if op["noRam"].as_bool() == Some(true) { None } else { Some(ram) }
}

fn base(op: &Value) -> Option<u64> {
	op["base"].as_u64()
}

fn ms(v: &Value) -> Option<f64> {
	v.as_f64()
}

fn call(h: &mut Harness, op: &Value) -> Value {
	let f = op["fn"].as_str().unwrap();
	let mut guard = SIDE.lock().unwrap();
	let side = guard.as_mut().unwrap();
	let Harness { ram, bus, .. } = h;
	let hv = bus.get::<HyperV>().unwrap();
	let tsc_state = |t: &HvRefTscPage| t.export();
	match f {
		"clock" => {
			side.clock_ms = op["ms"].as_f64().unwrap();
			Value::Null
		}
		"cpuid" => hv.cpuid(n(op, "leaf") as u32).map(|r| json!(r)).unwrap_or(Value::Null),
		"rdmsr" => hv.read_msr(n(op, "msr") as u32, n(op, "vp") as u32, n(op, "cycles") as u32, side.clock_ms, Some(side.tpr)).map(|(l, h)| json!([l, h])).unwrap_or(Value::Null),
		"wrmsr" => json!(hv.write_msr(n(op, "msr") as u32, n(op, "lo") as u32, n(op, "hi") as u32)),
		"tpr" => {
			side.tpr = n(op, "value") as u32;
			Value::Null
		}
		"drain" => json!(hv
			.apic_ops
			.drain(..)
			.map(|o| match o {
				HvApicOp::Eoi => json!(["eoi"]),
				HvApicOp::IcrWrite(l, h) => json!(["icr", l, h]),
				HvApicOp::TprWrite(v) => json!(["tpr", v]),
			})
			.collect::<Vec<_>>()),
		"reset" => {
			hv.reset();
			Value::Null
		}
		"tscNew" => {
			let off = op["offset"].as_str().map(|s| s.parse::<i64>().unwrap()).unwrap_or(0);
			let t = HvRefTscPage::new(op["freq"].as_f64().unwrap(), off);
			let s = tsc_state(&t);
			side.tsc = Some(t);
			s
		}
		"tscScale" => jbig(HvRefTscPage::compute_tsc_scale(op["freq"].as_f64().unwrap()) as i128),
		"tscMsr" => {
			let t = side.tsc.as_mut().unwrap();
			t.write_msr(n(op, "lo") as u32, n(op, "hi") as u32, opt_ram(op, ram));
			tsc_state(t)
		}
		"tscRecal" => {
			let t = side.tsc.as_mut().unwrap();
			let off = op["offset"].as_str().map(|s| s.parse::<i64>().unwrap());
			t.recalibrate(op["freq"].as_f64().unwrap(), off, opt_ram(op, ram));
			tsc_state(t)
		}
		"tscInvalidate" => {
			let t = side.tsc.as_mut().unwrap();
			t.invalidate(opt_ram(op, ram));
			tsc_state(t)
		}
		"tscTime" => {
			let v: u128 = op["tsc"].as_str().unwrap().parse().unwrap();
			jbig(side.tsc.as_ref().unwrap().reference_time_100ns(v as u64) as i128)
		}
		"tscWrite" => json!(side.tsc.as_ref().unwrap().write_to_guest(ram, base(op))),
		"tscReset" => {
			let t = side.tsc.as_mut().unwrap();
			t.reset();
			tsc_state(t)
		}
		"assistArm" => {
			let r = side.assist.arm_no_eoi(ram, base(op));
			json!([r, side.assist.armed, side.assist.armed_count])
		}
		"assistConsume" => {
			let r = side.assist.consume_eoi_assist(ram, base(op));
			json!([r, side.assist.fast_eoi_count])
		}
		"assistMsr" | "assistDisarm" | "assistReset" => {
			match f {
				"assistMsr" => side.assist.write_msr(n(op, "lo") as u32, n(op, "hi") as u32, opt_ram(op, ram)),
				"assistDisarm" => side.assist.disarm(ram, base(op)),
				_ => side.assist.reset(),
			}
			side.assist.export()
		}
		"warpNew" => {
			let o = &op["options"];
			let w = HltIdleWarper::new(ms(&o["cpuHz"]), ms(&o["maxWarpNs"]), ms(&o["minWarpNs"]), ms(&o["inputCooldownNs"]), ms(&o["inputMaxWarpNs"]));
			let r = json!([w.cpu_hz, w.max_warp_ns, w.min_warp_ns, w.input_cooldown_ns, w.input_max_warp_ns]);
			side.warper = Some(w);
			r
		}
		"warp" => {
			let d = &op["deadlines"];
			let dl = TimerDeadlines { pit_ns: ms(&d["pitNs"]), rtc_ns: ms(&d["rtcNs"]), hpet_ns: ms(&d["hpetNs"]), lapic_ns: ms(&d["lapicNs"]), external_ns: ms(&d["externalNs"]) };
			let w = side.warper.as_mut().unwrap();
			let r = w.compute_warp(op["ifl"].as_bool().unwrap(), &dl, op["pending"].as_bool().unwrap_or(false), op["now"].as_f64().unwrap_or(f64::INFINITY));
			json!([r.can_warp, r.warp_ns, r.warp_cycles, r.source, r.clamped, w.total_warps, w.total_warped_ns, w.total_warped_cycles, w.clamped_warps])
		}
		"warpInput" => {
			side.warper.as_mut().unwrap().notify_input(op["now"].as_f64().unwrap());
			Value::Null
		}
		"warpReset" => {
			side.warper.as_mut().unwrap().reset();
			Value::Null
		}
		_ => panic!("hyperv: unknown call {}", f),
	}
}

#[test]
fn hyperv_matches_typescript() {
	let (s, r) = common::check(&["hyperv_scenarios.json"], make, call);
	eprintln!("hyperv: {} scenarios, {} records match", s, r);
}
