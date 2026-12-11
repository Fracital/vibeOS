//! src/dos/wispNet.ts against vibe_dev::wisp_net, step by step: tests/ts/wisp_trace.mjs runs
//! tests/ts/wisp_scenarios.json on the TS stack with a fake NIC, relay and clock, this test
//! runs the same steps on the Rust stack with the same fakes, and every frame to the guest,
//! Wisp packet to the relay, relay open/close, HTTP fetch and step value must match.

mod common;

use std::cell::RefCell;
use std::process::Command;
use std::rc::Rc;

use serde_json::{Value, json};
use vibe_dev::wisp_net::{GuestNic, ProxyHttpResponse, WispNetOptions, WispNetworkStack, WispTransport};

fn hex(b: &[u8]) -> String {
	b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn unhex(s: &str) -> Vec<u8> {
	(0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

#[derive(Default)]
struct World {
	log: Vec<Value>,
	used: u64,
	capacity: u64,
	/// readyState per relay connection, index = id - 1.
	sockets: Vec<u8>,
	initial_ready_state: u8,
}

type Shared = Rc<RefCell<World>>;

struct FakeNic(Shared);

impl GuestNic for FakeNic {
	fn receive_frame(&mut self, frame: &[u8], defer: bool) -> bool {
		let mut w = self.0.borrow_mut();
		let ok = w.used < w.capacity;
		if ok {
			w.used += 1;
		}
		w.log.push(json!(["rx", hex(frame), defer, ok]));
		ok
	}
	fn flush_rx_irq(&mut self) {
		self.0.borrow_mut().log.push(json!(["flush"]));
	}
}

struct FakeRelay(Shared);

impl WispTransport for FakeRelay {
	fn open(&mut self, url: &str) -> Option<u64> {
		let mut w = self.0.borrow_mut();
		let rs = w.initial_ready_state;
		w.sockets.push(rs);
		let id = w.sockets.len() as u64;
		w.log.push(json!(["open", id, url]));
		Some(id)
	}
	fn ready_state(&self, id: u64) -> u8 {
		self.0.borrow().sockets[id as usize - 1]
	}
	fn send(&mut self, id: u64, data: &[u8]) -> bool {
		self.0.borrow_mut().log.push(json!(["send", id, hex(data)]));
		true
	}
	fn close(&mut self, id: u64) {
		let mut w = self.0.borrow_mut();
		w.log.push(json!(["close", id]));
		let s = &mut w.sockets[id as usize - 1];
		if *s < 2 {
			*s = 2;
		}
	}
}

fn run(sc: &Value) -> Vec<Value> {
	let world: Shared = Rc::new(RefCell::new(World { capacity: sc["nicCapacity"].as_u64().unwrap_or(1_000_000), initial_ready_state: sc["initialReadyState"].as_u64().unwrap_or(0) as u8, ..Default::default() }));
	let mac: [u8; 6] = match sc["mac"].as_array() {
		Some(a) => std::array::from_fn(|i| a[i].as_u64().unwrap() as u8),
		None => [0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
	};
	let opts = WispNetOptions { wisp_url: sc["wispUrl"].as_str().map(String::from), intercept_http: sc["interceptHttp"].as_bool().unwrap_or(true), synthetic_dns: sc["syntheticDns"].as_bool().unwrap_or(true) };
	let mut stack = WispNetworkStack::new(mac, Box::new(FakeRelay(world.clone())), opts);
	let mut nic = FakeNic(world.clone());
	let mut clock = sc["startMs"].as_f64().unwrap_or(0.0);
	let mut out = Vec::new();
	for st in sc["steps"].as_array().unwrap() {
		let t = st["t"].as_str().unwrap();
		let sock = |w: &Shared| st["sock"].as_u64().unwrap_or(w.borrow().sockets.len() as u64);
		let mut value = Value::Null;
		match t {
			"guest" => stack.handle_guest_frame(&mut nic, &unhex(st["frame"].as_str().unwrap()), clock),
			"open" => {
				let id = sock(&world);
				world.borrow_mut().sockets[id as usize - 1] = 1;
				stack.on_open(&mut nic, id, clock);
			}
			"msg" => {
				let id = sock(&world);
				stack.on_message(&mut nic, id, &unhex(st["data"].as_str().unwrap()), clock);
			}
			"wsclose" => {
				let id = sock(&world);
				world.borrow_mut().sockets[id as usize - 1] = 3;
				stack.on_close(&mut nic, id, clock);
			}
			"advance" => {
				clock += st["ms"].as_f64().unwrap();
				stack.poll(&mut nic, clock);
			}
			"ringfree" => {
				{
					let mut w = world.borrow_mut();
					w.used = w.used.saturating_sub(st["n"].as_u64().unwrap());
				}
				stack.drain_all_tcp_rx(&mut nic, clock);
			}
			"httpok" => {
				let headers = st["headers"].as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect();
				let resp = ProxyHttpResponse { status: st["status"].as_u64().unwrap() as u16, status_text: st["statusText"].as_str().unwrap().into(), headers, body: unhex(st["body"].as_str().unwrap()) };
				stack.complete_http(&mut nic, st["id"].as_u64().unwrap(), Ok(resp), clock);
			}
			"httperr" => stack.complete_http(&mut nic, st["id"].as_u64().unwrap(), Err(st["message"].as_str().unwrap().into()), clock),
			"close" => stack.close(&mut nic, clock),
			"stats" => value = json!({ "stats": stack.stats().to_json(), "dns": stack.dns_cache_size() }),
			"cleardns" => stack.clear_dns_cache(),
			"synth" => value = json!(stack.synthetic_host_for_ip(st["ip"].as_u64().unwrap() as u32)),
			other => panic!("unknown step {}", other),
		}
		let http: Vec<Value> = stack.take_http_requests().into_iter().map(|r| json!({ "id": r.id, "method": r.method, "url": r.url, "headers": r.headers.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(), "body": r.body.as_deref().map(hex) })).collect();
		let log = std::mem::take(&mut world.borrow_mut().log);
		out.push(json!({ "t": t, "log": log, "http": http, "value": value }));
	}
	out
}

#[test]
fn wisp_stack_matches_typescript() {
	let file = common::ts_dir().join("wisp_scenarios.json");
	let out = match Command::new("node").arg(common::ts_dir().join("wisp_trace.mjs")).arg(&file).output() {
		Ok(o) => o,
		Err(e) => {
			eprintln!("node not available ({}), skipping the TypeScript comparison", e);
			return;
		}
	};
	assert!(out.status.success(), "wisp_trace.mjs failed:\n{}", String::from_utf8_lossy(&out.stderr));
	let ts: Value = serde_json::from_slice(&out.stdout).expect("wisp_trace.mjs output");
	let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
	let (mut steps, mut events) = (0, 0);
	let mut failures = Vec::new();
	for sc in &list {
		let name = sc["name"].as_str().unwrap();
		let rust = run(sc);
		let want = ts[name].as_array().unwrap_or_else(|| panic!("no TS result for {}", name));
		for (i, (r, t)) in rust.iter().zip(want).enumerate() {
			steps += 1;
			events += t["log"].as_array().map_or(0, |a| a.len());
			if let Some(d) = common::first_diff(r, t, "") {
				failures.push(format!("{} step {} ({}): {}", name, i, sc["steps"][i]["t"], d));
				break;
			}
		}
		if rust.len() != want.len() {
			failures.push(format!("{}: {} records, TS {}", name, rust.len(), want.len()));
		}
	}
	assert!(failures.is_empty(), "{} scenario(s) differ from TypeScript:\n{}", failures.len(), failures.join("\n"));
	eprintln!("wisp: {} scenarios, {} steps, {} wire events match", list.len(), steps, events);
}
