//! Rankings: per engine, every iced-x86 Code with its case count and status counts, sorted
//! by the number of failing cases; plus the fields that differ most and a few examples.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;

use serde::Serialize;
use serde_json::json;

use crate::case::{hex, Case};
use crate::compare::{Status, Verdict};

pub struct Record<'a> {
	pub case: &'a Case,
	pub text: &'a str,
	pub engine: &'a str,
	pub verdict: &'a Verdict,
}

#[derive(Default, Serialize, Clone)]
pub struct CodeRow {
	pub code: String,
	pub mode: Vec<u8>,
	pub cases: u32,
	pub ok: u32,
	pub precision: u32,
	pub mismatch: u32,
	pub unsupported: u32,
	pub engine_error: u32,
	pub fields: BTreeMap<String, u32>,
	pub example: Option<serde_json::Value>,
}

impl CodeRow {
	pub fn bad(&self) -> u32 {
		self.mismatch + self.unsupported + self.engine_error
	}
}

pub struct Report {
	pub engines: BTreeMap<String, Vec<CodeRow>>,
	pub totals: BTreeMap<String, BTreeMap<&'static str, u32>>,
	pub cases_by_mode: BTreeMap<String, BTreeMap<u8, u32>>,
}

pub fn build(records: &[Record<'_>]) -> Report {
	let mut by: HashMap<(String, String), CodeRow> = HashMap::new();
	let mut totals: BTreeMap<String, BTreeMap<&'static str, u32>> = BTreeMap::new();
	let mut cases_by_mode: BTreeMap<String, BTreeMap<u8, u32>> = BTreeMap::new();
	for r in records {
		if r.verdict.status == Status::RefError {
			continue;
		}
		*totals.entry(r.engine.to_string()).or_default().entry(r.verdict.status.name()).or_default() += 1;
		*cases_by_mode.entry(r.engine.to_string()).or_default().entry(r.case.mode).or_default() += 1;
		let code = r.case.codes.first().cloned().unwrap_or_default();
		let row = by.entry((r.engine.to_string(), code.clone())).or_insert_with(|| CodeRow { code, ..Default::default() });
		row.cases += 1;
		if !row.mode.contains(&r.case.mode) {
			row.mode.push(r.case.mode);
		}
		match r.verdict.status {
			Status::Ok => row.ok += 1,
			Status::Precision => row.precision += 1,
			Status::Mismatch => row.mismatch += 1,
			Status::Unsupported => row.unsupported += 1,
			Status::EngineError => row.engine_error += 1,
			Status::RefError => {}
		}
		for f in &r.verdict.fields {
			let key = if f.starts_with("xmm") || f.starts_with("ymm") || f.starts_with("st") || f.starts_with("mm") {
				f.trim_end_matches(|c: char| c.is_ascii_digit() || c == 'h').to_string()
			} else {
				f.clone()
			};
			*row.fields.entry(key).or_default() += 1;
		}
		if row.example.is_none() && matches!(r.verdict.status, Status::Mismatch | Status::Unsupported | Status::EngineError) {
			row.example = Some(json!({
				"mode": r.case.mode,
				"bytes": hex(&r.case.code),
				"text": r.text,
				"status": r.verdict.status.name(),
				"detail": r.verdict.detail,
				"case": r.case.id,
				"source": r.case.source,
			}));
		}
	}
	let mut engines: BTreeMap<String, Vec<CodeRow>> = BTreeMap::new();
	for ((eng, _), row) in by {
		engines.entry(eng).or_default().push(row);
	}
	for rows in engines.values_mut() {
		rows.sort_by(|a, b| b.bad().cmp(&a.bad()).then(b.precision.cmp(&a.precision)).then(a.code.cmp(&b.code)));
	}
	Report { engines, totals, cases_by_mode }
}

impl Report {
	pub fn to_json(&self) -> serde_json::Value {
		json!({
			"schemaVersion": 1,
			"totals": self.totals,
			"casesByMode": self.cases_by_mode,
			"engines": self.engines,
		})
	}

	pub fn summary(&self, top: usize) -> String {
		let mut s = String::new();
		for (eng, t) in &self.totals {
			let _ = writeln!(s, "engine {eng}: {}", t.iter().map(|(k, v)| format!("{k} {v}")).collect::<Vec<_>>().join(", "));
			if let Some(m) = self.cases_by_mode.get(eng) {
				let _ = writeln!(s, "  cases by mode: {}", m.iter().map(|(k, v)| format!("{k}-bit {v}")).collect::<Vec<_>>().join(", "));
			}
			let rows = &self.engines[eng];
			let failing: Vec<&CodeRow> = rows.iter().filter(|r| r.bad() > 0).collect();
			let _ = writeln!(s, "  codes with failures: {} of {}", failing.len(), rows.len());
			for r in failing.iter().take(top) {
				let mut fields: Vec<(&String, &u32)> = r.fields.iter().collect();
				fields.sort_by(|a, b| b.1.cmp(a.1));
				let ex = r.example.as_ref().map(|e| format!("{} [{}]", e["text"].as_str().unwrap_or(""), e["bytes"].as_str().unwrap_or(""))).unwrap_or_default();
				let _ = writeln!(
					s,
					"  {:>4} {:<34} cases {:>4} mism {:>4} unsup {:>4} err {:>3}  {}  e.g. {}",
					r.bad(),
					r.code,
					r.cases,
					r.mismatch,
					r.unsupported,
					r.engine_error,
					fields.iter().take(4).map(|(k, v)| format!("{k}:{v}")).collect::<Vec<_>>().join(" "),
					ex
				);
			}
		}
		s
	}
}
