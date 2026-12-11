//! vibe-census: the static half of the instruction rammer (docs/RUST_RUNTIME_ROADMAP.md).
//!
//!   vibe-census scan [--corpus ~/.cache/vibeos-census/corpus] [--out ~/.cache/vibeos-census/out] [--limit N]
//!       decodes every PE, NE, MZ and COM binary of the corpus and writes
//!       out/census.json (every distinct encoding and every import, with counts and examples)
//!       and out/probes.json (one real instruction per encoding, for `vibe-cpu-diff probes`)
//!   vibe-cpu-diff probes                   (writes out/engine-support.json)
//!   vibe-census rank [--out DIR] [--registry hle-registry.json] [--top 50]
//!       joins census.json with engine-support.json and the HLE binding registry and writes
//!       out/ranked.json, out/top.txt and out/report.html
//!
//! The HLE registry is the `dispatch` table of public/analyzer/graph.json.br (written by
//! tooling/compile-symbols.mjs), decompressed to JSON: { "<module>": [[name, status, ..]] }
//! with status 1 implemented, 2 stub, 3 forward.

mod bindings;
mod code;
mod corpus;
mod rank;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use rayon::prelude::*;
use serde_json::{json, Value};
use vibe_pe::{detect, Format};

use code::{FileCensus, Site};
use corpus::Blob;

pub struct Args {
	map: HashMap<String, String>,
	pub pos: Vec<String>,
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
	pub fn get(&self, k: &str, d: &str) -> String {
		self.map.get(k).cloned().unwrap_or_else(|| d.to_string())
	}
	pub fn path(&self, k: &str, d: &str) -> PathBuf {
		let v = self.get(k, d);
		match v.strip_prefix("~/") {
			Some(rest) => PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(rest),
			None => PathBuf::from(v),
		}
	}
}

#[derive(Default)]
struct EncAgg {
	binaries: u32,
	catalog: u32,
	sites: u64,
	example: Option<(u32, Site)>,
}

#[derive(Default)]
struct ImpAgg {
	binaries: u32,
	catalog: u32,
	example: u32,
}

#[derive(Default)]
struct Agg {
	formats: HashMap<&'static str, u32>,
	mode_insns: [u64; 3],
	mode_binaries: [u32; 3],
	invalid: u64,
	dropped: u64,
	truncated: u32,
	unreadable: u32,
	/// imports of a DLL the same catalog package ships (guest code, not an HLE binding)
	app_provided: HashMap<String, u32>,
	enc: HashMap<u32, EncAgg>,
	imp: HashMap<String, ImpAgg>,
	exports: HashMap<String, bindings::ExportTable>,
	apiset: Option<(u32, HashMap<String, String>)>,
}

impl Agg {
	fn add_census(&mut self, idx: u32, catalog: bool, c: FileCensus) {
		for m in 0..3 {
			self.mode_insns[m] += c.mode_insns[m];
			if c.mode_insns[m] > 0 {
				self.mode_binaries[m] += 1;
			}
		}
		self.invalid += c.invalid;
		self.dropped += c.dropped_traces;
		self.truncated += c.truncated as u32;
		for (k, s) in c.keys {
			let e = self.enc.entry(k).or_default();
			e.binaries += 1;
			e.catalog += catalog as u32;
			e.sites += s.sites as u64;
			// keep the example from a catalog binary when there is one
			if e.example.is_none() || (catalog && e.catalog == 1) {
				e.example = Some((idx, s));
			}
		}
	}

	fn add_exports(&mut self, name: String, t: bindings::ExportTable) {
		match self.exports.get(&name) {
			Some(old) if old.priority <= t.priority => {}
			_ => {
				self.exports.insert(name, t);
			}
		}
	}

	fn merge(mut self, o: Agg) -> Agg {
		for (k, v) in o.formats {
			*self.formats.entry(k).or_default() += v;
		}
		for m in 0..3 {
			self.mode_insns[m] += o.mode_insns[m];
			self.mode_binaries[m] += o.mode_binaries[m];
		}
		self.invalid += o.invalid;
		self.dropped += o.dropped;
		self.truncated += o.truncated;
		self.unreadable += o.unreadable;
		for (k, v) in o.app_provided {
			*self.app_provided.entry(k).or_default() += v;
		}
		for (k, v) in o.enc {
			let e = self.enc.entry(k).or_default();
			let first_catalog = e.catalog == 0 && v.catalog > 0;
			e.binaries += v.binaries;
			e.catalog += v.catalog;
			e.sites += v.sites;
			if e.example.is_none() || first_catalog {
				e.example = v.example;
			}
		}
		for (k, v) in o.imp {
			let e = self.imp.entry(k).or_default();
			if e.binaries == 0 || (e.catalog == 0 && v.catalog > 0) {
				e.example = v.example;
			}
			e.binaries += v.binaries;
			e.catalog += v.catalog;
		}
		for (k, v) in o.exports {
			self.add_exports(k, v);
		}
		if let Some(a) = o.apiset
			&& self.apiset.as_ref().is_none_or(|s| a.0 < s.0)
		{
			self.apiset = Some(a);
		}
		self
	}
}

fn scan_blob(corpus: &Path, idx: u32, b: &Blob, pkg_dlls: &HashMap<String, HashSet<String>>, mut a: Agg) -> Agg {
	let Some(data) = corpus::read_blob(corpus, &b.sha256) else {
		a.unreadable += 1;
		return a;
	};
	let catalog = b.is_catalog();
	let fname = b.file_name();
	let prio = b.origins.iter().map(|o| bindings::os_priority(&o.source, &o.os)).min().unwrap_or(40);
	let mut imports = Vec::new();
	match detect(&data) {
		Format::Pe => match vibe_pe::pe::PeImage::parse(&data) {
			Ok(img) => {
				*a.formats.entry(if img.is_pe32_plus() { "pe32+" } else { "pe32" }).or_default() += 1;
				if img.clr.is_some() {
					*a.formats.entry("clr").or_default() += 1;
				}
				if let Some(c) = code::census_pe(&img) {
					a.add_census(idx, catalog, c);
				} else {
					*a.formats.entry("pe-non-x86").or_default() += 1;
				}
				imports = bindings::pe_imports(&img);
				if let Some(t) = bindings::pe_exports(&img) {
					a.add_exports(fname.clone(), bindings::ExportTable { priority: prio, ..t });
				}
				if fname == "apisetschema.dll" {
					let s = bindings::parse_apiset(&img);
					if !s.is_empty() && a.apiset.as_ref().is_none_or(|x| prio < x.0) {
						a.apiset = Some((prio, s));
					}
				}
			}
			Err(_) => *a.formats.entry("pe-rejected").or_default() += 1,
		},
		Format::Ne => match vibe_pe::ne::NeImage::parse(&data) {
			Ok(img) => {
				*a.formats.entry("ne").or_default() += 1;
				a.add_census(idx, catalog, code::census_ne(&data, &img));
				imports = bindings::ne_imports(&img);
				if let Some(t) = bindings::ne_exports(&img) {
					a.add_exports(img.module_name.to_ascii_lowercase(), bindings::ExportTable { priority: prio, ..t });
				}
			}
			Err(_) => *a.formats.entry("ne-rejected").or_default() += 1,
		},
		Format::Le | Format::Lx => *a.formats.entry("le-lx").or_default() += 1,
		Format::Mz => match vibe_pe::mz::MzImage::parse(&data) {
			Ok(img) => {
				*a.formats.entry("mz").or_default() += 1;
				a.add_census(idx, catalog, code::census_mz(&data, img.image_offset, img.image_size, img.header.e_cs, img.header.e_ip));
			}
			Err(_) => *a.formats.entry("mz-rejected").or_default() += 1,
		},
		Format::Unknown => {
			if fname.ends_with(".com") && data.len() <= 0xff00 {
				*a.formats.entry("com").or_default() += 1;
				a.add_census(idx, catalog, code::census_com(&data));
			} else {
				*a.formats.entry("not-executable").or_default() += 1;
			}
		}
	}
	let shipped: Vec<&HashSet<String>> = b.origins.iter().filter_map(|o| pkg_dlls.get(&o.package)).collect();
	for k in imports {
		let dll = k.split('!').next().unwrap_or("");
		if shipped.iter().any(|s| s.contains(dll)) {
			*a.app_provided.entry(dll.to_string()).or_default() += 1;
			continue;
		}
		let e = a.imp.entry(k).or_default();
		if e.binaries == 0 || (e.catalog == 0 && catalog) {
			e.example = idx;
		}
		e.binaries += 1;
		e.catalog += catalog as u32;
	}
	a
}

fn hexs(b: &[u8]) -> String {
	b.iter().map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(" ")
}

fn cmd_scan(a: &Args) {
	let corpus = a.path("corpus", "~/.cache/vibeos-census/corpus");
	let out = a.path("out", "~/.cache/vibeos-census/out");
	std::fs::create_dir_all(&out).unwrap();
	let mut blobs = corpus::load_manifest(&corpus).unwrap_or_else(|e| {
		eprintln!("{e}");
		std::process::exit(2)
	});
	if let Some(n) = a.map.get("limit").and_then(|v| v.parse::<usize>().ok()) {
		blobs.truncate(n);
	}
	// DLL names each catalog package ships next to its programs
	let mut pkg_dlls: HashMap<String, HashSet<String>> = HashMap::new();
	for b in &blobs {
		for o in &b.origins {
			if !o.package.is_empty() {
				let name = o.path.rsplit(['/', '\\']).next().unwrap_or("").to_ascii_lowercase();
				pkg_dlls.entry(o.package.clone()).or_default().insert(bindings::norm_dll(&name));
			}
		}
	}
	let t0 = Instant::now();
	eprintln!("scan: {} blobs from {}", blobs.len(), corpus.display());
	let done = std::sync::atomic::AtomicU32::new(0);
	let agg = blobs
		.par_iter()
		.enumerate()
		.fold(Agg::default, |acc, (i, b)| {
			let r = scan_blob(&corpus, i as u32, b, &pkg_dlls, acc);
			let n = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
			if n % 2500 == 0 {
				eprintln!("  {n} blobs, {:.0} s", t0.elapsed().as_secs_f64());
			}
			r
		})
		.reduce(Agg::default, Agg::merge);
	let secs = t0.elapsed().as_secs_f64();

	// resolve ordinal imports through the chosen export tables, then API sets
	let schema = agg.apiset.as_ref().map(|s| s.1.clone()).unwrap_or_default();
	let mut imports: HashMap<String, ImpAgg> = HashMap::new();
	for (k, v) in &agg.imp {
		let (dll, func) = k.split_once('!').unwrap();
		let func = match func.strip_prefix('#').and_then(|o| o.parse::<u32>().ok()) {
			Some(o) => {
				let stem = dll.strip_suffix(".dll").unwrap_or(dll);
				agg.exports.get(dll).or_else(|| agg.exports.get(stem)).and_then(|t| t.by_ordinal.get(&o)).cloned().unwrap_or_else(|| func.to_string())
			}
			None => func.to_string(),
		};
		let e = imports.entry(format!("{dll}!{func}")).or_default();
		if e.binaries == 0 {
			e.example = v.example;
		}
		e.binaries += v.binaries;
		e.catalog += v.catalog;
	}
	let mut imp_list: Vec<(&String, &ImpAgg)> = imports.iter().collect();
	imp_list.sort_by(|x, y| y.1.catalog.cmp(&x.1.catalog).then(y.1.binaries.cmp(&x.1.binaries)).then(x.0.cmp(y.0)));
	let imp_json: Vec<Value> = imp_list
		.iter()
		.map(|(k, v)| {
			let (dll, func) = k.split_once('!').unwrap();
			let host = bindings::apiset_host(&schema, dll).cloned();
			let fwd = agg.exports.get(host.as_deref().unwrap_or(dll)).and_then(|t| t.forwards.get(func)).cloned();
			json!({ "dll": dll, "name": func, "host": host, "forward": fwd, "binaries": v.binaries, "catalog": v.catalog, "example": blobs[v.example as usize].first_path() })
		})
		.collect();

	let mut enc: Vec<(&u32, &EncAgg)> = agg.enc.iter().collect();
	enc.sort_by(|x, y| y.1.binaries.cmp(&x.1.binaries).then(y.1.sites.cmp(&x.1.sites)).then(x.0.cmp(y.0)));
	let mut probes = Vec::new();
	let enc_json: Vec<Value> = enc
		.iter()
		.map(|(k, v)| {
			let (mode, _, _) = code::key_parts(**k);
			let id = code::key_id(**k);
			let (bi, s) = v.example.unwrap();
			let bytes = &s.bytes[..s.len as usize];
			let mut d = iced_x86::Decoder::with_ip(mode, bytes, 0, iced_x86::DecoderOptions::NONE);
			let ins = d.decode();
			let mut text = String::new();
			use iced_x86::Formatter;
			iced_x86::IntelFormatter::new().format(&ins, &mut text);
			probes.push(json!({ "id": id, "mode": mode, "bytes": hexs(bytes), "text": text }));
			let blob = &blobs[bi as usize];
			json!({
				"id": id, "mode": mode, "code": format!("{:?}", ins.code()), "mnemonic": format!("{:?}", ins.mnemonic()).to_lowercase(),
				"text": text, "bytes": hexs(bytes), "binaries": v.binaries, "catalog": v.catalog, "sites": v.sites,
				"vibeJit": vibe_jit::supports(bytes, mode, true),
				"example": { "sha256": blob.sha256, "path": blob.first_path(), "source": blob.origins[0].source, "addr": format!("{:#x}", s.addr) },
			})
		})
		.collect();
	let mut formats: Vec<_> = agg.formats.iter().collect();
	formats.sort();
	let mut app_dlls: Vec<(&String, &u32)> = agg.app_provided.iter().collect();
	app_dlls.sort_by(|x, y| y.1.cmp(x.1).then(x.0.cmp(y.0)));
	let app_dlls: Vec<Value> = app_dlls.into_iter().take(200).map(|(k, n)| json!([k, n])).collect();
	let doc = json!({
		"schemaVersion": 1,
		"corpus": corpus.to_string_lossy(),
		"blobs": blobs.len(),
		"catalogBlobs": blobs.iter().filter(|b| b.is_catalog()).count(),
		"unreadable": agg.unreadable,
		"formats": formats.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>(),
		"instructions": { "16": agg.mode_insns[0], "32": agg.mode_insns[1], "64": agg.mode_insns[2] },
		"binariesWithCode": { "16": agg.mode_binaries[0], "32": agg.mode_binaries[1], "64": agg.mode_binaries[2] },
		"invalidStops": agg.invalid, "droppedTraces": agg.dropped, "truncatedBinaries": agg.truncated,
		"apisetContracts": schema.len(), "exportTables": agg.exports.len(),
		"appProvidedImports": agg.app_provided.values().sum::<u32>(),
		"appProvidedDlls": app_dlls,
		"seconds": secs,
		"encodings": enc_json,
		"imports": imp_json,
	});
	std::fs::write(out.join("census.json"), serde_json::to_vec(&doc).unwrap()).unwrap();
	std::fs::write(out.join("probes.json"), serde_json::to_vec(&json!({ "probes": probes })).unwrap()).unwrap();
	eprintln!(
		"scan: {} blobs in {:.1} s; instructions 16/32/64: {}/{}/{}; {} distinct encodings; {} distinct imports; formats {:?}",
		blobs.len(),
		secs,
		agg.mode_insns[0],
		agg.mode_insns[1],
		agg.mode_insns[2],
		agg.enc.len(),
		imports.len(),
		formats
	);
	eprintln!("wrote {}/census.json and probes.json", out.display());
}

fn main() {
	let argv: Vec<String> = std::env::args().skip(1).collect();
	let a = Args::parse(&argv);
	match a.pos.first().map(|s| s.as_str()) {
		Some("scan") => cmd_scan(&a),
		Some("rank") => rank::cmd_rank(&a),
		_ => {
			eprintln!("usage: vibe-census scan|rank (see src/main.rs)");
			std::process::exit(2);
		}
	}
}
