//! Mutation fuzzer for vibe-pe, std only. Seeds come from the census corpus
//! (~/.cache/vibeos-census/corpus, zstd blobs listed in manifest.jsonl, decompressed
//! with the zstd CLI); each round applies seeded bit flips, interesting-value writes into
//! the headers and directory tables, truncation and splicing, then runs every parser,
//! the JSON encoder and every resource decoder under catch_unwind. Any panic is a bug:
//! the parsers promise to shorten the parse, never to crash.
//!
//! cargo run -p vibe-pe --release --example fuzz -- [seconds=120] [threads=8] [files=400] [corpus]
//! A panic prints sha256:seed:splice-sha256; rerun one with FUZZ_REPLAY=<that triple>.

use std::alloc::{GlobalAlloc, Layout as AllocLayout, System};
use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::panic;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use vibe_pe::json::{image_to_json, JsonOptions};
use vibe_pe::resource::{self, Layout};
use vibe_pe::{parse, Image};

/// Bytes one thread may hold live. Past it the allocator prints the input being parsed
/// and refuses, so a memory blowup is reported as a finding instead of an OOM kill.
const THREAD_LIMIT: isize = 2 << 30;

thread_local! {
	static LIVE: Cell<isize> = const { Cell::new(0) };
	static CURRENT: RefCell<[u8; 192]> = const { RefCell::new([0; 192]) };
}

struct Guarded;

unsafe impl GlobalAlloc for Guarded {
	unsafe fn alloc(&self, l: AllocLayout) -> *mut u8 {
		if !charge(l.size() as isize) {
			return std::ptr::null_mut();
		}
		unsafe { System.alloc(l) }
	}
	unsafe fn alloc_zeroed(&self, l: AllocLayout) -> *mut u8 {
		if !charge(l.size() as isize) {
			return std::ptr::null_mut();
		}
		unsafe { System.alloc_zeroed(l) }
	}
	unsafe fn dealloc(&self, p: *mut u8, l: AllocLayout) {
		let _ = LIVE.try_with(|c| c.set(c.get().wrapping_sub(l.size() as isize)));
		unsafe { System.dealloc(p, l) }
	}
	unsafe fn realloc(&self, p: *mut u8, l: AllocLayout, new: usize) -> *mut u8 {
		if !charge(new as isize - l.size() as isize) {
			return std::ptr::null_mut();
		}
		unsafe { System.realloc(p, l, new) }
	}
}

fn charge(n: isize) -> bool {
	LIVE.try_with(|c| {
		let v = c.get().wrapping_add(n);
		if n > 0 && v > THREAD_LIMIT {
			let _ = CURRENT.try_with(|cur| {
				let b = cur.borrow();
				let len = b.iter().position(|&x| x == 0).unwrap_or(b.len());
				let mut e = std::io::stderr();
				let _ = e.write_all(b"fuzz: thread allocation limit hit while parsing ");
				let _ = e.write_all(&b[..len]);
				let _ = e.write_all(b"\n");
			});
			return false;
		}
		c.set(v);
		true
	})
	.unwrap_or(true)
}

#[global_allocator]
static GLOBAL: Guarded = Guarded;

fn set_current(s: &str) {
	CURRENT.with(|cur| {
		let mut b = cur.borrow_mut();
		b.fill(0);
		let n = s.len().min(b.len() - 1);
		b[..n].copy_from_slice(&s.as_bytes()[..n]);
	});
}

struct Rng(u64);

impl Rng {
	fn next(&mut self) -> u64 {
		self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
		let mut z = self.0;
		z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
		z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
		z ^ (z >> 31)
	}
	fn below(&mut self, n: usize) -> usize {
		if n == 0 { 0 } else { (self.next() % n as u64) as usize }
	}
}

const INTERESTING: [u32; 12] = [0, 1, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fff_ffff, 0x8000_0000, 0xffff_fff0, 0xffff_ffff];

/// File offsets worth hitting: DOS header, the new-format header and section table, and
/// the start of every directory a PE points at.
fn hot_spots(data: &[u8]) -> Vec<usize> {
	let mut v = vec![0x3c, 0x18, 0x06];
	let lfanew = u32::from_le_bytes(data.get(0x3c..0x40).and_then(|s| s.try_into().ok()).unwrap_or([0; 4])) as usize;
	for k in 0..0x140 {
		v.push(lfanew.saturating_add(k));
	}
	if let Ok(Image::Pe(img)) = parse(data) {
		for d in &img.data_directories {
			if let Some(off) = img.rva_to_offset(d.virtual_address) {
				for k in 0..64 {
					v.push(off + k);
				}
			}
		}
	}
	v.retain(|&o| o + 4 <= data.len());
	v
}

fn mutate(src: &[u8], spots: &[usize], other: &[u8], rng: &mut Rng) -> Vec<u8> {
	let mut d = src.to_vec();
	let rounds = 1 + rng.below(8);
	for _ in 0..rounds {
		if d.is_empty() {
			break;
		}
		match rng.below(7) {
			0 => {
				let i = rng.below(d.len());
				d[i] ^= 1 << rng.below(8);
			}
			1 | 2 => {
				let o = if spots.is_empty() || rng.below(4) == 0 { rng.below(d.len()) } else { spots[rng.below(spots.len())] };
				// an earlier round may have truncated the copy below a hot spot
				if o >= d.len() {
					continue;
				}
				let v = INTERESTING[rng.below(INTERESTING.len())];
				let w = [1, 2, 4][rng.below(3)];
				let end = (o + w).min(d.len());
				d[o..end].copy_from_slice(&v.to_le_bytes()[..end - o]);
			}
			3 => {
				let o = if spots.is_empty() { rng.below(d.len()) } else { spots[rng.below(spots.len())] };
				if o >= d.len() {
					continue;
				}
				let end = (o + 4).min(d.len());
				let v = rng.next() as u32;
				d[o..end].copy_from_slice(&v.to_le_bytes()[..end - o]);
			}
			4 => {
				let n = rng.below(d.len() + 1);
				d.truncate(n);
			}
			5 if !other.is_empty() => {
				let from = rng.below(other.len());
				let len = rng.below(4096).min(other.len() - from);
				let to = rng.below(d.len());
				let end = (to + len).min(d.len());
				d[to..end].copy_from_slice(&other[from..from + (end - to)]);
			}
			_ => {
				let i = rng.below(d.len());
				d[i] = rng.next() as u8;
			}
		}
	}
	d
}

/// Everything a consumer can call on untrusted bytes.
fn exercise(d: &[u8]) {
	let opts = JsonOptions { decode_resources: true, ..Default::default() };
	let j = image_to_json(d, &opts);
	std::hint::black_box(j.len());
	match parse(d) {
		Ok(Image::Pe(img)) => {
			let mut budget: u64 = 256 << 20;
			for r in &img.resources {
				if (r.size as u64) > budget {
					continue;
				}
				budget -= r.size as u64;
				if let (Some(t), Some(data)) = (r.type_id.id(), img.resource_data(r)) {
					std::hint::black_box(resource::decode(t, r.name.id(), &data, Layout::Win32));
				}
			}
			std::hint::black_box(img.compute_checksum());
			for f in img.exports.iter().flat_map(|e| e.names.iter()) {
				std::hint::black_box(img.exports.as_ref().unwrap().by_name(&f.name));
			}
		}
		Ok(Image::Ne(img)) => {
			for g in &img.resources {
				for r in &g.resources {
					if let (Some(t), Some(data)) = (g.type_id.id(), img.resource_data(d, r)) {
						std::hint::black_box(resource::decode(t, r.id.id(), data, Layout::Ne));
					}
				}
			}
		}
		_ => {}
	}
	// the decoders also see raw, unframed bytes
	for t in [1, 2, 3, 4, 5, 6, 9, 11, 12, 14, 16, 24] {
		std::hint::black_box(resource::decode(t, Some(1), d.get(..d.len().min(4096)).unwrap_or(&[]), Layout::Win32));
		std::hint::black_box(resource::decode(t, Some(1), d.get(..d.len().min(4096)).unwrap_or(&[]), Layout::Ne));
	}
}

fn load(corpus: &str, sha: &str) -> Option<Vec<u8>> {
	let path = format!("{corpus}/blobs/{}/{sha}.zst", &sha[..2]);
	let mut child = Command::new("zstd").args(["-dcq", &path]).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
	let mut out = Vec::new();
	child.stdout.take()?.read_to_end(&mut out).ok()?;
	child.wait().ok()?.success().then_some(out)
}

fn main() {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let secs: u64 = args.first().and_then(|s| s.parse().ok()).unwrap_or(120);
	let threads: usize = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(8);
	let nfiles: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(400);
	let home = std::env::var("HOME").unwrap_or_default();
	let corpus = args.get(3).cloned().unwrap_or(format!("{home}/.cache/vibeos-census/corpus"));

	// a replay loads only its two blobs: the seed set would count against the main
	// thread's allocation limit and hide the input's own blowup
	if let Ok(rep) = std::env::var("FUZZ_REPLAY") {
		let parts: Vec<&str> = rep.split(':').collect();
		set_current(&rep);
		let d = load(&corpus, parts[0]).expect("blob");
		let other = load(&corpus, parts[2]).expect("splice blob");
		let m = mutate(&d, &hot_spots(&d), &other, &mut Rng(parts[1].parse().unwrap()));
		exercise(&m);
		eprintln!("replay finished without panic");
		return;
	}

	// pick seed files spread over every source, small enough to copy each round
	let manifest = std::fs::read_to_string(format!("{corpus}/manifest.jsonl")).expect("manifest.jsonl");
	let mut seen = std::collections::HashSet::new();
	let mut picks: Vec<String> = Vec::new();
	let mut rng = Rng(0x5eed);
	let lines: Vec<&str> = manifest.lines().collect();
	let mut tries = 0;
	while picks.len() < nfiles && tries < lines.len() * 4 {
		tries += 1;
		let l = lines[rng.below(lines.len())];
		let sha = l.split("\"sha256\":\"").nth(1).and_then(|s| s.get(..64)).unwrap_or("");
		let size: usize = l.split("\"size\":").nth(1).and_then(|s| s.split([',', '}']).next()).and_then(|s| s.parse().ok()).unwrap_or(0);
		if sha.len() == 64 && size <= 2 << 20 && seen.insert(sha.to_string()) {
			picks.push(sha.to_string());
		}
	}
	let seeds: Vec<(String, Vec<u8>, Vec<usize>)> = picks
		.iter()
		.filter_map(|s| {
			let d = load(&corpus, s)?;
			let spots = hot_spots(&d);
			Some((s.clone(), d, spots))
		})
		.collect();
	eprintln!("fuzz: {} seed files, {threads} threads, {secs} s", seeds.len());


	let panics: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
	let iters = Arc::new(AtomicU64::new(0));
	let stop = Arc::new(AtomicBool::new(false));
	let last_panic = Arc::new(Mutex::new(String::new()));
	{
		let lp = last_panic.clone();
		panic::set_hook(Box::new(move |info| {
			*lp.lock().unwrap() = info.to_string();
		}));
	}
	let seeds = Arc::new(seeds);
	let deadline = Instant::now() + Duration::from_secs(secs);
	let mut handles = Vec::new();
	for t in 0..threads {
		let (seeds, panics, iters, stop, last_panic) = (seeds.clone(), panics.clone(), iters.clone(), stop.clone(), last_panic.clone());
		handles.push(std::thread::spawn(move || {
			let mut rng = Rng(0x1234_5678 ^ (t as u64) << 40);
			while !stop.load(Ordering::Relaxed) && Instant::now() < deadline {
				let i = rng.below(seeds.len());
				let j = rng.below(seeds.len());
				let seed = rng.next();
				let (sha, d, spots) = &seeds[i];
				let m = mutate(d, spots, &seeds[j].1, &mut Rng(seed));
				set_current(&format!("{sha}:{seed}:{}", seeds[j].0));
				if panic::catch_unwind(|| exercise(&m)).is_err() {
					let msg = last_panic.lock().unwrap().clone();
					let mut p = panics.lock().unwrap();
					if p.len() < 50 {
						p.push(format!("{sha}:{seed}:{} {msg}", seeds[j].0));
					}
				}
				iters.fetch_add(1, Ordering::Relaxed);
			}
		}));
	}
	for h in handles {
		if h.join().is_err() {
			eprintln!("fuzz: a worker thread died outside catch_unwind: {}", last_panic.lock().unwrap());
		}
	}
	let p = panics.lock().unwrap();
	println!("iterations: {}", iters.load(Ordering::Relaxed));
	println!("panics: {}", p.len());
	for line in p.iter() {
		println!("  {line}");
	}
	if !p.is_empty() {
		std::process::exit(1);
	}
}
