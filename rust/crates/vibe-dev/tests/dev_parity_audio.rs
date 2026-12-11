//! src/dos/audioHardware.ts against vibe_dev::audio, scenario by scenario
//! (tests/ts/audio_scenarios.json): SB16 DSP, mixer and DMA playback, OPL3 timers and
//! synthesis (mixed output compared as an FNV-1a hash of the f32 samples), PC speaker,
//! MPU-401, gameport and the RTC model.

mod common;

use common::{Harness, fnv, n};
use serde_json::{Value, json};
use vibe_dev::audio::{AudioHardware, RtcTime};
use vibe_dev::device::Device;

fn make(_: &Value) -> Box<dyn Device> {
	Box::new(AudioHardware::new(0.0))
}

fn f(op: &Value, k: &str) -> f64 {
	op[k].as_f64().unwrap_or(0.0)
}

fn call(h: &mut Harness, op: &Value) -> Value {
	match op["fn"].as_str().unwrap() {
		"clock" => {
			h.now_ns = n(op, "us") * 1000;
			Value::Null
		}
		"dma_out" => {
			for w in op["writes"].as_array().unwrap() {
				h.dma.out8(w[0].as_u64().unwrap() as u16, w[1].as_u64().unwrap() as u8);
			}
			Value::Null
		}
		"dma_state" => h.dma.export(),
		"mix" => {
			let (bus, mut ctx) = h.split();
			let a = bus.get::<AudioHardware>().unwrap();
			let out = a.mix_audio_samples(&mut ctx, n(op, "frames") as usize, f(op, "rate"), Some((n(op, "port61") as u8, n(op, "reload") as u32)));
			let bytes: Vec<u8> = out.iter().flat_map(|s| s.to_le_bytes()).collect();
			let head: Vec<f64> = out.iter().take(8).map(|s| *s as f64).collect();
			json!([out.len(), fnv(&bytes), head])
		}
		other => {
			let now_us = h.now_ns as f64 / 1000.0;
			let a = h.dev::<AudioHardware>();
			match other {
				"gamepad" => {
					let axes: Vec<f64> = op["axes"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
					a.gameport.set_gamepad_state(&axes, n(op, "buttons") as u8);
					Value::Null
				}
				"gameport_advance" => {
					a.gameport.advance_time_us(f(op, "us"));
					Value::Null
				}
				"discharge" => json!((0..4).map(|i| a.gameport.axis_discharge_us(i)).collect::<Vec<f64>>()),
				"volumes" => {
					let (ml, mr) = a.sb16.master_volume();
					let (vl, vr) = a.sb16.voice_volume();
					let (fl, fr) = a.sb16.fm_volume();
					json!([[ml, mr], [vl, vr], [fl, fr], a.sb16.irq_status()])
				}
				"rtc_out" => {
					a.rtc.out8(n(op, "port") as u16, n(op, "value") as u8);
					Value::Null
				}
				"rtc_read" => json!(a.rtc.read_register(n(op, "reg") as u8, RtcTime::now())),
				"rtc_rate" => json!(a.rtc.periodic_rate_hz()),
				"speaker" => {
					a.speaker.set_frequency(f(op, "hz"));
					a.speaker.set_enabled(op["on"].as_bool().unwrap());
					Value::Null
				}
				"reset" => {
					a.reset(now_us);
					Value::Null
				}
				"opl_advance" => {
					a.opl3.advance_timers(f(op, "us"));
					Value::Null
				}
				"rtc_tick" => {
					let with_irq = op["mem"].as_bool().unwrap();
					// the RTC needs the harness interrupt log while the device is borrowed
					let mut sink = vibe_dev::device::IrqSink::default();
					let r = a.rtc.tick(f(op, "ms"), if with_irq { Some(&mut sink) } else { None });
					h.irq.events.extend(sink.events);
					json!(r)
				}
				f => panic!("audio: unknown call {}", f),
			}
		}
	}
}

#[test]
fn audio_matches_typescript() {
	let (s, r) = common::check(&["audio_scenarios.json"], make, call);
	eprintln!("audio: {} scenarios, {} records match", s, r);
}
