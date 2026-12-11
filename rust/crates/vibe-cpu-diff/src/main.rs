//! vibe-cpu-diff CLI.
//!
//!   vibe-cpu-diff run [--modes 16,32,64] [--classes all|alu,sse,..] [--count N per mode]
//!                     [--engines all|cpu16,cpu16-jit,x64,x64-jit,vibe-cpu] [--seed S]
//!                     [--jobs J reference threads] [--workers W node processes] [--out DIR]
//!   vibe-cpu-diff probes [FILE] [--out FILE] [--engines ..] [--jobs J] [--workers W]
//!   vibe-cpu-diff fixtures [--out DIR] [--count N] [--classes ..]   reference fixtures for vibe-cpu
//!   vibe-cpu-diff codes                 eligible iced-x86 Codes per mode and class
//!   vibe-cpu-diff selftest              one case per mode on the reference
//!
//! `run` writes DIR/report.json, DIR/summary.txt and DIR/failures.jsonl.

use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use rayon::prelude::*;
use serde_json::json;

use vibe_cpu_diff::case::{hex, Case, Page, State};
use vibe_cpu_diff::casegen::{self, Built, CLASSES};
use vibe_cpu_diff::compare::{compare, decode_case, Status, Verdict};
use vibe_cpu_diff::harness::{self, Job, Outcome, HARNESS_ENGINES};
use vibe_cpu_diff::layout::*;
use vibe_cpu_diff::reference::{self, RefOutput, Reference};
use vibe_cpu_diff::{inproc, probes, report};

struct Args {
	map: HashMap<String, String>,
	pos: Vec<String>,
}

impl Args {
	fn parse(v: &[String]) -> Args {
		let mut map = HashMap::new();
		let mut pos = Vec::new();
		let mut i = 0;
		while i < v.len() {
			if let Some(k) = v[i].strip_prefix("--") {
				if let Some((a, b)) = k.split_once('=') {
					map.insert(a.to_string(), b.to_string());
				} else if i + 1 < v.len() && !v[i + 1].starts_with("--") {
					map.insert(k.to_string(), v[i + 1].clone());
					i += 1;
				} else {
					map.insert(k.to_string(), "1".into());
				}
			} else {
				pos.push(v[i].clone());
			}
			i += 1;
		}
		Args { map, pos }
	}
	fn get(&self, k: &str, d: &str) -> String {
		self.map.get(k).cloned().unwrap_or_else(|| d.to_string())
	}
	fn num(&self, k: &str, d: u64) -> u64 {
		self.map.get(k).and_then(|v| v.parse().ok()).unwrap_or(d)
	}
}

fn home() -> PathBuf {
	PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()))
}

fn engines_for(sel: &str) -> Vec<String> {
	let mut all: Vec<String> = HARNESS_ENGINES.iter().map(|e| e.0.to_string()).collect();
	all.extend(inproc::ENGINES.iter().map(|e| e.0.to_string()));
	if sel == "all" {
		return all;
	}
	sel.split(',').map(|s| s.trim().to_string()).filter(|s| all.contains(s)).collect()
}

fn engine_modes(name: &str) -> &'static [u8] {
	HARNESS_ENGINES.iter().find(|e| e.0 == name).map(|e| e.3).or_else(|| inproc::ENGINES.iter().find(|e| e.0 == name).map(|e| e.1)).unwrap_or(&[])
}

/// Runs the reference and every engine on the cases and returns, per case, the reference
/// output and (engine, verdict) pairs.
fn execute(cases: &[Built], engines: &[String], workers: usize) -> (Vec<RefOutput>, Vec<Vec<(String, Verdict)>>) {
	let t0 = Instant::now();
	let refs: Vec<RefOutput> = cases.par_iter().map(|b| reference::run_on_thread(&b.case)).collect();
	let ref_err = refs.iter().filter(|r| r.err.is_some()).count();
	eprintln!("reference: {} cases in {:.1} s ({} errors)", cases.len(), t0.elapsed().as_secs_f64(), ref_err);
	if let Some(e) = refs.iter().find_map(|r| r.err.clone()) {
		eprintln!("  first reference error: {e}");
	}

	let mut verdicts: Vec<Vec<(String, Verdict)>> = vec![Vec::new(); cases.len()];
	let decoded: Vec<_> = cases.iter().map(|b| decode_case(&b.case)).collect();

	// harness engines
	let mut jobs = Vec::new();
	let heng: Vec<(usize, &(&str, &str, bool, &[u8]))> =
		HARNESS_ENGINES.iter().enumerate().filter(|(_, e)| engines.iter().any(|x| x == e.0)).collect();
	for (ci, b) in cases.iter().enumerate() {
		if refs[ci].err.is_some() || refs[ci].states.is_empty() {
			continue;
		}
		for (ei, e) in &heng {
			if !e.3.contains(&b.case.mode) {
				continue;
			}
			let mut c = b.case.clone();
			c.id = (ci as u64) * 8 + *ei as u64;
			jobs.push(Job { id: c.id, line: c.to_harness(e.1, e.2) });
		}
	}
	if !jobs.is_empty() {
		let t1 = Instant::now();
		let n = jobs.len();
		let out = harness::run_jobs(&harness::repo_root(), jobs, workers, 128, Duration::from_secs(60));
		eprintln!("harness: {n} runs in {:.1} s on {workers} node processes", t1.elapsed().as_secs_f64());
		let mut ids: Vec<&u64> = out.keys().collect();
		ids.sort();
		for id in ids {
			let ci = (*id / 8) as usize;
			let e = HARNESS_ENGINES[(*id % 8) as usize];
			let b = &cases[ci];
			let v = match &out[id] {
				Outcome::Done(r) => compare(&b.case, &decoded[ci], &refs[ci].states, &r.states, e.2, r.err.as_deref()),
				Outcome::Failed(m) => Verdict { status: Status::EngineError, fields: vec![], detail: m.clone() },
			};
			verdicts[ci].push((e.0.to_string(), v));
		}
	}

	// in-process engines
	for (name, modes) in inproc::ENGINES {
		if !engines.iter().any(|x| x == name) {
			continue;
		}
		let t1 = Instant::now();
		let vs: Vec<Option<Verdict>> = cases
			.par_iter()
			.enumerate()
			.map(|(ci, b)| {
				if refs[ci].err.is_some() || refs[ci].states.is_empty() || !modes.contains(&b.case.mode) {
					return None;
				}
				let (states, err): (Vec<State>, Option<String>) = inproc::run(name, &b.case);
				Some(compare(&b.case, &decoded[ci], &refs[ci].states, &states, false, err.as_deref()))
			})
			.collect();
		for (ci, v) in vs.into_iter().enumerate() {
			if let Some(v) = v {
				verdicts[ci].push((name.to_string(), v));
			}
		}
		eprintln!("{name}: {:.1} s", t1.elapsed().as_secs_f64());
	}
	(refs, verdicts)
}

fn cmd_run(a: &Args) {
	let modes: Vec<u8> = a.get("modes", "16,32,64").split(',').filter_map(|s| s.parse().ok()).collect();
	let classes_s = a.get("classes", "all");
	let classes: Vec<&str> = if classes_s == "all" { CLASSES.to_vec() } else { CLASSES.iter().copied().filter(|c| classes_s.split(',').any(|x| x == *c)).collect() };
	let count = a.num("count", 2000) as usize;
	let seed = a.num("seed", 1);
	let engines = engines_for(&a.get("engines", "all"));
	let workers = a.num("workers", 8) as usize;
	let out = PathBuf::from(a.get("out", &home().join(".cache/vibe-cpu-diff/run").to_string_lossy()));
	std::fs::create_dir_all(&out).expect("out dir");

	let t0 = Instant::now();
	let mut cases: Vec<Built> = Vec::new();
	for (mi, &m) in modes.iter().enumerate() {
		let mut v = casegen::generate(m, &classes, count, seed.wrapping_add(mi as u64 * 1000), (mi as u64) << 32);
		eprintln!("generated {} {m}-bit cases", v.len());
		cases.append(&mut v);
	}
	eprintln!("generation: {:.1} s", t0.elapsed().as_secs_f64());
	let (refs, verdicts) = execute(&cases, &engines, workers);
	write_results(&out, &cases, &refs, &verdicts);
}

fn write_results(out: &std::path::Path, cases: &[Built], refs: &[RefOutput], verdicts: &[Vec<(String, Verdict)>]) {
	let mut records = Vec::new();
	for (ci, b) in cases.iter().enumerate() {
		for (eng, v) in &verdicts[ci] {
			records.push(report::Record { case: &b.case, text: &b.text, engine: eng, verdict: v });
		}
	}
	let rep = report::build(&records);
	let summary = rep.summary(30);
	std::fs::write(out.join("report.json"), serde_json::to_string_pretty(&rep.to_json()).unwrap()).unwrap();
	std::fs::write(out.join("summary.txt"), &summary).unwrap();
	let mut f = std::io::BufWriter::new(std::fs::File::create(out.join("failures.jsonl")).unwrap());
	for (ci, b) in cases.iter().enumerate() {
		for (eng, v) in &verdicts[ci] {
			if matches!(v.status, Status::Mismatch | Status::Unsupported | Status::EngineError | Status::Precision) {
				let line = json!({
					"engine": eng, "status": v.status.name(), "fields": v.fields, "detail": v.detail,
					"code": b.case.codes.first(), "text": b.text, "mode": b.case.mode, "bytes": hex(&b.case.code),
					"case": serde_json::to_value(&b.case).unwrap(),
					"ref": serde_json::to_value(&refs[ci].states).unwrap(),
				});
				let _ = writeln!(f, "{line}");
			}
		}
	}
	print!("{summary}");
	eprintln!("wrote {}", out.display());
}

fn cmd_probes(a: &Args) {
	let input = a.pos.get(1).cloned().unwrap_or_else(|| home().join(".cache/vibeos-census/out/probes.json").to_string_lossy().into_owned());
	let output = a.get("out", &home().join(".cache/vibeos-census/out/engine-support.json").to_string_lossy());
	let engines = engines_for(&a.get("engines", "all"));
	let workers = a.num("workers", 8) as usize;
	let probes = match probes::load(std::path::Path::new(&input)) {
		Ok(p) => p,
		Err(e) => {
			eprintln!("{e}");
			std::process::exit(2);
		}
	};
	eprintln!("{} probes from {input}", probes.len());
	let built = probes::build(&probes, 0);
	let mut idx = Vec::new();
	let mut cases = Vec::new();
	for (i, b) in built.into_iter().enumerate() {
		if let Some(b) = b {
			idx.push(i);
			cases.push(b);
		}
	}
	let (refs, verdicts) = execute(&cases, &engines, workers);
	let mut results: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
	let mut detail: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
	let mut counts: BTreeMap<String, BTreeMap<String, u32>> = BTreeMap::new();
	for p in &probes {
		let r = results.entry(p.id.clone()).or_default();
		for e in &engines {
			if engine_modes(e).contains(&p.mode) {
				r.insert(e.clone(), "skipped".into());
			}
		}
	}
	for (k, ci) in idx.iter().enumerate() {
		let p = &probes[*ci];
		let r = results.entry(p.id.clone()).or_default();
		let last = refs[k].states.last();
		let ref_fault = last.and_then(|s| s.fault);
		for e in &engines {
			if !engine_modes(e).contains(&p.mode) {
				continue;
			}
			let status = if refs[k].err.is_some() {
				"ref-error".to_string()
			} else if ref_fault == Some(6) {
				"host-ud".to_string()
			} else if ref_fault.is_some_and(|f| f >= 0x100) {
				"intercepted".to_string()
			} else if let Some((_, v)) = verdicts[k].iter().find(|(n, _)| n == e) {
				if !v.detail.is_empty() && v.status != Status::Ok {
					detail.entry(p.id.clone()).or_default().insert(e.clone(), v.detail.clone());
				}
				v.status.name().to_string()
			} else {
				"skipped".to_string()
			};
			r.insert(e.clone(), status);
		}
	}
	for r in results.values() {
		for (e, s) in r {
			*counts.entry(e.clone()).or_default().entry(s.clone()).or_default() += 1;
		}
	}
	let doc = json!({
		"schemaVersion": 1,
		"generatedBy": "vibe-cpu-diff probes",
		"input": input,
		"engines": engines,
		"counts": counts,
		"results": results,
		"detail": detail,
	});
	if let Some(dir) = std::path::Path::new(&output).parent() {
		let _ = std::fs::create_dir_all(dir);
	}
	std::fs::write(&output, serde_json::to_string(&doc).unwrap()).unwrap();
	for (e, c) in &counts {
		println!("{e}: {}", c.iter().map(|(k, v)| format!("{k} {v}")).collect::<Vec<_>>().join(", "));
	}
	let out_dir = std::path::Path::new(&output).with_extension("report");
	std::fs::create_dir_all(&out_dir).unwrap();
	write_results(&out_dir, &cases, &refs, &verdicts);
	eprintln!("wrote {output}");
}

/// Instructions whose results differ between x86 implementations (or that the vibe-cpu
/// Intel model lacks), kept out of the fixtures: the x87 transcendentals (vibe-cpu
/// computes them through f64), the RCP/RSQRT approximation tables, the MASKMOV fault
/// behaviour with an all-zero mask, and the AMD-only SSE4A and the SHA extensions.
fn implementation_specific(code: &str) -> bool {
	["F2xm1", "Fsin", "Fcos", "Fptan", "Fpatan", "Fyl2x", "Rcpps", "Rcpss", "Rsqrtps", "Rsqrtss", "Maskmov", "Extrq", "Insertq", "Movntss", "Movntsd", "Sha"]
		.iter()
		.any(|p| code.starts_with(p))
}

/// Vector, x87 and MMX inputs of a case, for the classes that carry them.
fn vector_in(c: &Case, j: &mut serde_json::Value) {
	if c.cmp.is_empty() {
		return;
	}
	j["cmp"] = json!(c.cmp);
	j["mx"] = json!(format!("{:x}", c.mxcsr));
	if let Some(v) = &c.vec {
		j["v"] = json!(hex(v));
	}
	if let Some(f) = &c.fpu {
		j["f"] = json!({"cw": f.cw, "sw": f.sw, "tw": f.tw, "st": f.st.iter().map(|x| format!("{x:x}")).collect::<Vec<_>>()});
	}
	if let Some(mm) = &c.mm {
		j["mm"] = json!(mm.iter().map(|x| format!("{x:x}")).collect::<Vec<_>>());
	}
}

fn vector_out(c: &Case, s: &State, j: &mut serde_json::Value) {
	if c.cmp.contains('v') {
		if let Some(v) = &s.vec {
			j["v"] = json!(hex(v));
		}
		if let Some(m) = s.mxcsr {
			j["mx"] = json!(format!("{m:x}"));
		}
	}
	if c.cmp.contains('f') || c.cmp.contains('m') {
		if let Some(f) = &s.fpu {
			j["f"] = json!({"cw": f.cw, "sw": f.sw, "tw": f.tw, "st": f.st.iter().map(|x| hex(x)).collect::<Vec<_>>()});
		}
	}
	if c.cmp.contains('m') {
		if let Some(mm) = &s.mm {
			j["mm"] = json!(mm.iter().map(|x| format!("{x:x}")).collect::<Vec<_>>());
		}
	}
}

/// Reference fixtures for vibe-cpu's tests: one JSON line per case with the input state and
/// the host CPU's state after each instruction, one file per instruction class.
fn cmd_fixtures(a: &Args) {
	let out = PathBuf::from(a.get("out", &harness::repo_root().join("rust/crates/vibe-cpu/tests/fixtures").to_string_lossy()));
	let count = a.num("count", 100) as usize;
	let seed = a.num("seed", 7);
	let classes_s = a.get("classes", "alu,shift,muldiv,bit,string,stack,flow,bmi");
	std::fs::create_dir_all(&out).unwrap();
	for class in classes_s.split(',') {
		let mut lines = Vec::new();
		let mut id = 0u64;
		for (mi, m) in [16u8, 32, 64].into_iter().enumerate() {
			let cases = casegen::generate(m, &[class], count, seed.wrapping_add(mi as u64 * 7919), id);
			id += cases.len() as u64;
			let refs: Vec<RefOutput> = cases.par_iter().map(|b| reference::run_on_thread(&b.case)).collect();
			for (b, r) in cases.iter().zip(refs) {
				if r.err.is_some() || r.states.is_empty() {
					continue;
				}
				if b.case.codes.first().is_some_and(|c| implementation_specific(c)) {
					continue;
				}
				let ins = decode_case(&b.case);
				let undef: u64 = ins.iter().map(|i| vibe_cpu_diff::compare::iced_flags(i.rflags_undefined())).fold(0, |x, y| x | y);
				let c = &b.case;
				let states: Vec<serde_json::Value> = r
					.states
					.iter()
					.map(|s| {
						let mut runs: Vec<(u64, Vec<u8>)> = Vec::new();
						for (a, v) in &s.mem {
							match runs.last_mut() {
								Some((start, bytes)) if *start + bytes.len() as u64 == *a => bytes.push(*v),
								_ => runs.push((*a, vec![*v])),
							}
						}
						let mut j = json!({
							"rip": format!("{:x}", s.rip),
							"fl": format!("{:x}", s.rflags),
							"g": s.gpr.iter().map(|g| format!("{g:x}")).collect::<Vec<_>>(),
							"m": runs.iter().map(|(a, b)| json!([format!("{a:x}"), hex(b)])).collect::<Vec<_>>(),
						});
						if let Some(e) = s.fault {
							j["e"] = json!(e);
						}
						vector_out(&b.case, s, &mut j);
						j
					})
					.collect();
				let mut line = json!({
						"id": c.id,
						"code": c.codes.first(),
						"text": b.text,
						"mode": c.mode,
						"bytes": hex(&c.code),
						"n": c.n,
						"rip": format!("{:x}", c.rip),
						"fl": format!("{:x}", c.rflags),
						"g": c.gpr.iter().map(|g| format!("{g:x}")).collect::<Vec<_>>(),
						"p": c.pages.iter().map(|p| json!({"a": format!("{:x}", p.addr), "s": p.seed, "w": p.overlays.iter().map(|(o, d)| json!([o, hex(d)])).collect::<Vec<_>>()})).collect::<Vec<_>>(),
						"undef": format!("{undef:x}"),
						"ref": states,
				});
				vector_in(c, &mut line);
				lines.push(line.to_string());
			}
		}
		let path = out.join(format!("{class}.jsonl"));
		std::fs::write(&path, lines.join("\n") + "\n").unwrap();
		eprintln!("{}: {} cases", path.display(), lines.len());
	}
}

fn cmd_codes() {
	for m in [16u8, 32, 64] {
		let t = casegen::code_table(m);
		let total: usize = t.values().map(|v| v.len()).sum();
		println!("{m}-bit: {total} codes: {}", t.iter().map(|(k, v)| format!("{k} {}", v.len())).collect::<Vec<_>>().join(", "));
	}
}

fn cmd_selftest() {
	let mut r = Reference::spawn().expect("spawn reference");
	for (mode, rip, page, code) in [
		(64u8, CODE64_HIGH, CODE64_HIGH, vec![0xB8, 1, 0, 0, 0, 0x01, 0xC0]),
		(32, CODE32, CODE32, vec![0xB8, 1, 0, 0, 0, 0x01, 0xC0]),
		(16, CODE16, SEG16_BASE + CODE16, vec![0xB8, 1, 0, 0x01, 0xC0]),
	] {
		let mut gpr = [0u64; 16];
		gpr[0] = 5;
		let c = Case {
			id: 1,
			mode,
			code: code.clone(),
			n: 2,
			rip,
			rflags: 0x202,
			gpr,
			fs_base: 0,
			gs_base: 0,
			vec: None,
			mxcsr: 0x1F80,
			fpu: None,
			mm: None,
			pages: vec![Page { addr: page, seed: 1, overlays: vec![(0, code)] }],
			cmp: String::new(),
			codes: vec![],
			seed: 1,
			demand: false,
			source: String::new(),
		};
		let out = r.run(&c);
		println!("mode {mode}: err={:?}", out.err);
		for s in out.states {
			println!("  rip={:x} fl={:x} rax={:x} sreg={:?} fault={:?}", s.rip, s.rflags, s.gpr[0], s.sreg, s.fault);
		}
	}
}

fn main() {
	let argv: Vec<String> = std::env::args().skip(1).collect();
	let a = Args::parse(&argv);
	let jobs = a.num("jobs", 16) as usize;
	rayon::ThreadPoolBuilder::new().num_threads(jobs).build_global().ok();
	match a.pos.first().map(|s| s.as_str()) {
		Some("run") => cmd_run(&a),
		Some("probes") => cmd_probes(&a),
		Some("codes") => cmd_codes(),
		Some("fixtures") => cmd_fixtures(&a),
		Some("selftest") => cmd_selftest(),
		_ => {
			eprintln!("usage: vibe-cpu-diff run|probes|codes|fixtures|selftest (see src/main.rs)");
			std::process::exit(2);
		}
	}
}
