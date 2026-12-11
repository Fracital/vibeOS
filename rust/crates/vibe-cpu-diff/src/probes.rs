//! Real instructions from vibe-census.
//!
//! Input (~/.cache/vibeos-census/out/probes.json, written by vibe-census):
//!   { "probes": [ { "id": "32|Add_rm32_r32|m|a32|", "mode": 32, "bytes": "01 43 10", "text": "add [ebx+10h],eax" } ] }
//! Memory operands are canonicalized by vibe-census; this crate steers whatever base and
//! index registers the instruction uses into mapped data, as it does for generated cases.
//!
//! Output (~/.cache/vibeos-census/out/engine-support.json):
//!   {
//!     "schemaVersion": 1,
//!     "engines": ["cpu16", "cpu16-jit", "x64", "x64-jit", "vibe-cpu"],
//!     "results": { "<probe id>": { "<engine>": "<status>" } },
//!     "detail":  { "<probe id>": { "<engine>": "<first difference or error>" } }
//!   }
//! Status values:
//!   ok           engine state equals the host CPU's after the instruction (faults included)
//!   precision    only x87 register values differ, and they agree when rounded to f64
//!   mismatch     registers, flags (undefined ones masked), memory or fault differ
//!   unsupported  engine raised #UD or reported an unimplemented opcode; the host ran it
//!   engine-error engine threw a non-CPU error
//!   host-ud      the host CPU (Ryzen 9 7950X) raises #UD: not valid on it (3DNow!, XOP, ..)
//!   intercepted  int/syscall/sysenter: not executed on the host, so not compared
//!   skipped      the probe could not be turned into a case (undecodable, no mapping)
//!   ref-error    the reference child failed on this case
//! Engines only appear for the modes they run: cpu16/cpu16-jit for 16 and 32, x64/x64-jit
//! for 64, vibe-cpu for all three.

use serde::Deserialize;

use iced_x86::{Decoder, DecoderOptions};

use crate::casegen::{materialize, pick_rip, Built};
use crate::case::unhex;
use crate::prng::Rng;

#[derive(Deserialize)]
pub struct Probe {
	pub id: String,
	pub mode: u8,
	pub bytes: String,
	#[serde(default)]
	pub text: String,
}

#[derive(Deserialize)]
struct ProbeFile {
	probes: Vec<Probe>,
}

pub fn load(path: &std::path::Path) -> Result<Vec<Probe>, String> {
	let s = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let f: ProbeFile = serde_json::from_str(&s).map_err(|e| format!("{}: {e}", path.display()))?;
	Ok(f.probes)
}

fn hash(s: &str) -> u64 {
	let mut h: u64 = 0xcbf2_9ce4_8422_2325;
	for b in s.bytes() {
		h ^= b as u64;
		h = h.wrapping_mul(0x100_0000_01b3);
	}
	h
}

/// Builds one case per probe; None for a probe that cannot be built.
pub fn build(probes: &[Probe], first_id: u64) -> Vec<Option<Built>> {
	probes
		.iter()
		.enumerate()
		.map(|(i, p)| {
			if !matches!(p.mode, 16 | 32 | 64) {
				return None;
			}
			let bytes = unhex(&p.bytes.replace(' ', ""));
			if bytes.is_empty() {
				return None;
			}
			let mut rng = Rng::new(hash(&p.id));
			let rip = pick_rip(p.mode, &mut rng) & !0xF;
			let mut d = Decoder::with_ip(p.mode as u32, &bytes, rip, DecoderOptions::NONE);
			let ins = d.decode();
			if ins.is_invalid() {
				return None;
			}
			let len = ins.len();
			materialize(first_id + i as u64, p.mode, rip, ins, bytes[..len].to_vec(), &mut rng, &format!("probe:{}", p.id))
		})
		.collect()
}
