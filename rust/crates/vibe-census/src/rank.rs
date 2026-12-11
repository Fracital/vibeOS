//! Joins the scan with engine support and the HLE binding registry into ranked lists.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;

use serde_json::{json, Value};

use crate::Args;

const BAD: [&str; 3] = ["unsupported", "mismatch", "engine-error"];

/// TypeScript engines that run each mode (src/dos/cpu16.ts handles 16 and 32-bit code,
/// src/dos/x64.ts long mode), plus the Rust engines.
fn ts_engines(mode: u64) -> &'static [&'static str] {
	if mode == 64 { &["x64", "x64-jit"] } else { &["cpu16", "cpu16-jit"] }
}

fn read_json(p: &std::path::Path) -> Option<Value> {
	serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

fn esc(s: &str) -> String {
	s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

pub fn cmd_rank(a: &Args) {
	let out = a.path("out", "~/.cache/vibeos-census/out");
	let top: usize = a.get("top", "50").parse().unwrap_or(50);
	let census = read_json(&out.join("census.json")).expect("census.json (run vibe-census scan first)");
	let support = read_json(&a.path("support", &out.join("engine-support.json").to_string_lossy())).unwrap_or(json!({}));
	let registry = read_json(&a.path("registry", &out.join("hle-registry.json").to_string_lossy())).unwrap_or(json!({}));

	// ---- instructions --------------------------------------------------------------
	let results = &support["results"];
	let detail = &support["detail"];
	let mut enc_rows = Vec::new();
	let mut per_engine: BTreeMap<String, BTreeMap<String, u64>> = BTreeMap::new();
	for e in census["encodings"].as_array().unwrap() {
		let id = e["id"].as_str().unwrap();
		let mode = e["mode"].as_u64().unwrap();
		let r = &results[id];
		let mut st: BTreeMap<String, String> = BTreeMap::new();
		if let Some(m) = r.as_object() {
			for (k, v) in m {
				st.insert(k.clone(), v.as_str().unwrap_or("").to_string());
			}
		}
		st.insert("vibe-jit".into(), if e["vibeJit"].as_bool() == Some(true) { "ok".into() } else { "unsupported".into() });
		for (k, v) in &st {
			*per_engine.entry(k.clone()).or_default().entry(v.clone()).or_default() += 1;
		}
		let ts_bad: Vec<String> = ts_engines(mode).iter().filter(|n| st.get(**n).is_some_and(|s| BAD.contains(&s.as_str()))).map(|n| format!("{n}={}", st[*n])).collect();
		let ts_unsupported = ts_engines(mode).iter().any(|n| st.get(*n).is_some_and(|s| s == "unsupported" || s == "engine-error"));
		let first_detail = ts_engines(mode).iter().find_map(|n| detail[id][*n].as_str()).unwrap_or("").to_string();
		enc_rows.push((e.clone(), st, ts_bad, ts_unsupported, first_detail));
	}
	let rank_key = |e: &Value| (std::cmp::Reverse(e["binaries"].as_u64().unwrap_or(0)), std::cmp::Reverse(e["sites"].as_u64().unwrap_or(0)));
	let mut unsupported: Vec<_> = enc_rows.iter().filter(|r| r.3).collect();
	unsupported.sort_by_key(|r| rank_key(&r.0));
	let mut mismatched: Vec<_> = enc_rows.iter().filter(|r| !r.3 && !r.2.is_empty()).collect();
	mismatched.sort_by_key(|r| rank_key(&r.0));
	let mut rust_gaps: Vec<_> = enc_rows.iter().filter(|r| r.1.get("vibe-cpu").is_some_and(|s| BAD.contains(&s.as_str()))).collect();
	rust_gaps.sort_by_key(|r| rank_key(&r.0));

	// ---- bindings ------------------------------------------------------------------
	let mut reg: HashMap<String, HashMap<String, u64>> = HashMap::new();
	if let Some(m) = registry.as_object() {
		for (module, list) in m {
			let names = reg.entry(module.to_ascii_lowercase()).or_default();
			for e in list.as_array().into_iter().flatten() {
				if let (Some(n), Some(s)) = (e[0].as_str(), e[1].as_u64()) {
					names.insert(n.to_string(), s);
				}
			}
		}
	}
	// Win16 imports are uppercase (GLOBALALLOC) and module names are case-insensitive, so
	// match names without case; real Win32 exports never differ only by case within a DLL
	let reg_ci: HashMap<String, HashMap<String, u64>> = reg.iter().map(|(m, names)| (m.clone(), names.iter().map(|(n, s)| (n.to_ascii_lowercase(), *s)).collect())).collect();
	let mut any_module: HashMap<String, u64> = HashMap::new();
	for names in reg_ci.values() {
		for (n, s) in names {
			let e = any_module.entry(n.clone()).or_insert(*s);
			if *s != 2 {
				*e = *s;
			}
		}
	}
	let lookup = |dll: &str, name: &str| -> Option<u64> {
		let stem = dll.strip_suffix(".dll").unwrap_or(dll);
		let n = name.to_ascii_lowercase();
		let hit = reg_ci.get(dll).or_else(|| reg_ci.get(stem)).and_then(|m| m.get(&n)).copied();
		// an API set contract only names a function; any module that implements it serves it
		if hit.is_none() && (dll.starts_with("api-") || dll.starts_with("ext-")) {
			return any_module.get(&n).copied();
		}
		hit
	};
	let mut missing = Vec::new();
	let mut stubs = Vec::new();
	let mut absent_modules: BTreeMap<String, (u64, u64, u64)> = BTreeMap::new();
	let (mut bound, mut total) = (0u64, 0u64);
	for i in census["imports"].as_array().unwrap() {
		let dll = i["dll"].as_str().unwrap();
		let name = i["name"].as_str().unwrap();
		total += 1;
		let host = i["host"].as_str();
		let fwd = i["forward"].as_str().and_then(|f| f.split_once('.')).map(|(d, n)| (format!("{}.dll", d.to_ascii_lowercase()), n.to_string()));
		let status = lookup(dll, name).or_else(|| host.and_then(|h| lookup(h, name))).or_else(|| fwd.as_ref().and_then(|(d, n)| lookup(d, n)));
		match status {
			Some(2) => stubs.push(i),
			Some(_) => bound += 1,
			None => {
				let module = host.unwrap_or(dll);
				let stem = module.strip_suffix(".dll").unwrap_or(module);
				if !reg.contains_key(module) && !reg.contains_key(stem) && !reg.contains_key(dll) {
					let m = absent_modules.entry(module.to_string()).or_default();
					m.0 += 1;
					m.1 = m.1.max(i["catalog"].as_u64().unwrap_or(0));
					m.2 = m.2.max(i["binaries"].as_u64().unwrap_or(0));
				}
				missing.push(i);
			}
		}
	}
	let imp_key = |i: &Value| (std::cmp::Reverse(i["catalog"].as_u64().unwrap_or(0)), std::cmp::Reverse(i["binaries"].as_u64().unwrap_or(0)));
	missing.sort_by_key(|i| imp_key(i));
	stubs.sort_by_key(|i| imp_key(i));
	let missing_in_present: Vec<_> = missing
		.iter()
		.filter(|i| {
			let d = i["host"].as_str().unwrap_or(i["dll"].as_str().unwrap());
			reg.contains_key(d) || reg.contains_key(d.strip_suffix(".dll").unwrap_or(d))
		})
		.collect();
	let mut absent: Vec<_> = absent_modules.into_iter().collect();
	absent.sort_by_key(|(_, v)| (std::cmp::Reverse(v.1), std::cmp::Reverse(v.2)));

	// ---- outputs -------------------------------------------------------------------
	let enc_line = |r: &(Value, BTreeMap<String, String>, Vec<String>, bool, String)| {
		let e = &r.0;
		format!(
			"{:>5} bin {:>5} cat {:>9} sites  {:<44} {:<34} [{}]  {}  e.g. {} @{}{}",
			e["binaries"],
			e["catalog"],
			e["sites"],
			e["id"].as_str().unwrap(),
			e["text"].as_str().unwrap(),
			e["bytes"].as_str().unwrap(),
			r.2.join(" "),
			e["example"]["path"].as_str().unwrap_or(""),
			e["example"]["addr"].as_str().unwrap_or(""),
			if r.4.is_empty() { String::new() } else { format!("  ({})", r.4.chars().take(90).collect::<String>()) }
		)
	};
	let imp_line = |i: &Value| {
		format!(
			"{:>5} cat {:>6} bin  {}!{}{}  e.g. {}",
			i["catalog"],
			i["binaries"],
			i["dll"].as_str().unwrap(),
			i["name"].as_str().unwrap(),
			i["host"].as_str().map(|h| format!(" (host {h})")).unwrap_or_default(),
			i["example"].as_str().unwrap_or("")
		)
	};
	let mut t = String::new();
	let _ = writeln!(t, "vibe-census: {} blobs ({} catalog), formats {}", census["blobs"], census["catalogBlobs"], census["formats"]);
	let _ = writeln!(t, "instructions decoded 16/32/64: {}/{}/{}; distinct encodings {}", census["instructions"]["16"], census["instructions"]["32"], census["instructions"]["64"], enc_rows.len());
	let _ = writeln!(t, "engine status counts over distinct encodings: {}", serde_json::to_string(&per_engine).unwrap());
	let _ = writeln!(t, "imports: {total} distinct, {bound} implemented, {} stubs, {} missing ({} in modules the HLE has)\n", stubs.len(), missing.len(), missing_in_present.len());
	let _ = writeln!(t, "== top {top} unsupported encodings (a TypeScript engine of the mode raises #UD or reports it unimplemented), by binaries");
	for r in unsupported.iter().take(top) {
		let _ = writeln!(t, "{}", enc_line(r));
	}
	let _ = writeln!(t, "\n== top {top} mismatching encodings (supported but state differs from the host CPU), by binaries");
	for r in mismatched.iter().take(top) {
		let _ = writeln!(t, "{}", enc_line(r));
	}
	let _ = writeln!(t, "\n== top {top} vibe-cpu gaps, by binaries");
	for r in rust_gaps.iter().take(top) {
		let _ = writeln!(t, "vibe-cpu={} {}", r.1.get("vibe-cpu").map(|s| s.as_str()).unwrap_or(""), enc_line(r));
	}
	let _ = writeln!(t, "\n== top {top} missing bindings, by catalog programs importing them");
	for i in missing.iter().take(top) {
		let _ = writeln!(t, "{}", imp_line(i));
	}
	let _ = writeln!(t, "\n== top {top} missing bindings in modules the HLE already has");
	for i in missing_in_present.iter().take(top) {
		let _ = writeln!(t, "{}", imp_line(i));
	}
	let _ = writeln!(t, "\n== top {top} stub bindings");
	for i in stubs.iter().take(top) {
		let _ = writeln!(t, "{}", imp_line(i));
	}
	let _ = writeln!(t, "\n== top {top} modules with no HLE dispatch at all (missing functions, max catalog importers, max binaries)");
	for (m, v) in absent.iter().take(top) {
		let _ = writeln!(t, "{:>6} fns {:>5} cat {:>6} bin  {m}", v.0, v.1, v.2);
	}
	std::fs::write(out.join("top.txt"), &t).unwrap();

	let pick = |rows: &[&(Value, BTreeMap<String, String>, Vec<String>, bool, String)]| -> Vec<Value> {
		rows.iter().map(|r| json!({ "encoding": r.0, "engines": r.1, "detail": r.4 })).collect()
	};
	let ranked = json!({
		"engineStatus": per_engine,
		"unsupported": pick(&unsupported),
		"mismatch": pick(&mismatched),
		"vibeCpuGaps": pick(&rust_gaps),
		"bindings": { "total": total, "implemented": bound, "stubs": stubs, "missing": missing, "absentModules": absent.iter().map(|(m, v)| json!({"module": m, "functions": v.0, "catalog": v.1, "binaries": v.2})).collect::<Vec<_>>() },
	});
	std::fs::write(out.join("ranked.json"), serde_json::to_vec(&ranked).unwrap()).unwrap();

	// static HTML: the same lists as tables, for agents and people picking the next fix
	let mut h = String::from("<!doctype html><meta charset=utf-8><title>vibe-census</title><style>body{font:13px system-ui;margin:16px}table{border-collapse:collapse;margin-bottom:24px}td,th{border:1px solid #ccc;padding:2px 6px;text-align:left}code{font:12px monospace}</style>");
	let _ = write!(h, "<h1>vibe-census</h1><pre>{}</pre>", esc(&t.lines().take(4).collect::<Vec<_>>().join("\n")));
	let table = |h: &mut String, title: &str, rows: &[&(Value, BTreeMap<String, String>, Vec<String>, bool, String)]| {
		let _ = write!(h, "<h2>{}</h2><table><tr><th>binaries</th><th>catalog</th><th>sites</th><th>encoding</th><th>example</th><th>engines</th><th>first difference</th></tr>", esc(title));
		for r in rows {
			let e = &r.0;
			let _ = write!(
				h,
				"<tr><td>{}</td><td>{}</td><td>{}</td><td><code>{}</code><br><code>{}</code> [{}]</td><td>{} @{}</td><td>{}</td><td>{}</td></tr>",
				e["binaries"],
				e["catalog"],
				e["sites"],
				esc(e["id"].as_str().unwrap()),
				esc(e["text"].as_str().unwrap()),
				e["bytes"].as_str().unwrap(),
				esc(e["example"]["path"].as_str().unwrap_or("")),
				e["example"]["addr"].as_str().unwrap_or(""),
				esc(&r.1.iter().map(|(k, v)| format!("{k}:{v}")).collect::<Vec<_>>().join(" ")),
				esc(&r.4)
			);
		}
		h.push_str("</table>");
	};
	table(&mut h, "Unsupported encodings", &unsupported.iter().take(500).copied().collect::<Vec<_>>());
	table(&mut h, "Mismatching encodings", &mismatched.iter().take(500).copied().collect::<Vec<_>>());
	let imp_table = |h: &mut String, title: &str, rows: &[&Value]| {
		let _ = write!(h, "<h2>{}</h2><table><tr><th>catalog</th><th>binaries</th><th>import</th><th>host</th><th>example</th></tr>", esc(title));
		for i in rows {
			let _ = write!(
				h,
				"<tr><td>{}</td><td>{}</td><td><code>{}!{}</code></td><td>{}</td><td>{}</td></tr>",
				i["catalog"],
				i["binaries"],
				esc(i["dll"].as_str().unwrap()),
				esc(i["name"].as_str().unwrap()),
				esc(i["host"].as_str().unwrap_or("")),
				esc(i["example"].as_str().unwrap_or(""))
			);
		}
		h.push_str("</table>");
	};
	imp_table(&mut h, "Missing bindings", &missing.iter().take(1000).copied().collect::<Vec<_>>());
	imp_table(&mut h, "Stub bindings", &stubs.iter().take(500).copied().collect::<Vec<_>>());
	std::fs::write(out.join("report.html"), h).unwrap();
	print!("{t}");
	eprintln!("wrote {0}/top.txt, {0}/ranked.json, {0}/report.html", out.display());
}
