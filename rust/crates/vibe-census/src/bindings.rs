//! Binding census: what every binary imports, the export tables that resolve ordinal
//! imports and forwarders, and the API set schema that maps api-ms-win-* contracts to
//! their host DLLs.

use std::collections::HashMap;

use vibe_pe::ne::{NeImage, NeRelocTarget};
use vibe_pe::pe::PeImage;

pub fn norm_dll(name: &str) -> String {
	let mut n = name.trim().to_ascii_lowercase();
	if !n.contains('.') {
		n.push_str(".dll");
	}
	n
}

/// "dll!name" or "dll!#ordinal" for every PE import, delay-load imports included.
pub fn pe_imports(img: &PeImage<'_>) -> Vec<String> {
	let mut out = Vec::new();
	let mut push = |dll: &str, name: &Option<String>, ord: Option<u16>| {
		let d = norm_dll(dll);
		match (name, ord) {
			(Some(n), _) if !n.is_empty() => out.push(format!("{d}!{n}")),
			(_, Some(o)) => out.push(format!("{d}!#{o}")),
			_ => {}
		}
	};
	for d in &img.imports {
		for f in &d.functions {
			push(&d.dll_name, &f.name, f.ordinal);
		}
	}
	for d in &img.delay_imports {
		for f in &d.functions {
			push(&d.dll_name, &f.name, f.ordinal);
		}
	}
	out.sort();
	out.dedup();
	out
}

/// Win16 imports come from the relocation records: module index into the module
/// reference table plus an ordinal or an imported name. Module names are lowercased
/// without an extension ("kernel", "user", "gdi"), as the Win16 HLE routes them.
pub fn ne_imports(img: &NeImage) -> Vec<String> {
	let mut out = Vec::new();
	let module = |i: u16| img.module_refs.get((i as usize).wrapping_sub(1)).map(|m| m.to_ascii_lowercase());
	for s in &img.segments {
		for r in &s.relocations {
			match &r.target {
				NeRelocTarget::ImportOrdinal { module_index, ordinal } => {
					if let Some(m) = module(*module_index) {
						out.push(format!("{m}!#{ordinal}"));
					}
				}
				NeRelocTarget::ImportName { module_index, name, .. } => {
					if let Some(m) = module(*module_index) {
						out.push(format!("{m}!{name}"));
					}
				}
				_ => {}
			}
		}
	}
	out.sort();
	out.dedup();
	out
}

/// Exported names of one module, for resolving ordinal imports and forwarders.
#[derive(Clone, Default)]
pub struct ExportTable {
	pub priority: u32,
	pub by_ordinal: HashMap<u32, String>,
	/// export name -> forwarder string ("NTDLL.RtlAllocateHeap")
	pub forwards: HashMap<String, String>,
}

/// Which copy of a DLL resolves ordinals when several eras ship one: XP first (the HLE's
/// main target), then the other NT releases, then 9x, then whatever an app ships.
pub fn os_priority(source: &str, os: &str) -> u32 {
	if !source.starts_with("disk:") {
		return 40;
	}
	match os {
		"winxp" => 0,
		"win2k" => 1,
		"win7" => 2,
		"win11" => 3,
		"win10" => 4,
		"winnt4" => 5,
		"win98" => 6,
		"winme" => 7,
		"win95" => 8,
		"win31" => 9,
		"win30" => 10,
		_ => 20,
	}
}

pub fn pe_exports(img: &PeImage<'_>) -> Option<ExportTable> {
	let e = img.exports.as_ref()?;
	let mut t = ExportTable::default();
	let mut fwd_by_index: HashMap<u32, &str> = HashMap::new();
	for (i, f) in e.functions.iter().enumerate() {
		if let Some(fw) = &f.forwarder {
			fwd_by_index.insert(i as u32, fw);
		}
	}
	for n in &e.names {
		t.by_ordinal.insert(n.ordinal, n.name.clone());
		if let Some(fw) = fwd_by_index.get(&(n.index as u32)) {
			t.forwards.insert(n.name.clone(), fw.to_string());
		}
	}
	(!t.by_ordinal.is_empty()).then_some(t)
}

pub fn ne_exports(img: &NeImage) -> Option<ExportTable> {
	let mut t = ExportTable::default();
	for n in img.resident_names.iter().chain(img.non_resident_names.iter()) {
		if n.ordinal != 0 {
			t.by_ordinal.entry(n.ordinal as u32).or_insert_with(|| n.name.clone());
		}
	}
	(!t.by_ordinal.is_empty()).then_some(t)
}

/// API set schema v6 (Windows 10 and 11): contract name without its last "-lN-N-N"
/// version part -> default host DLL.
pub fn parse_apiset(img: &PeImage<'_>) -> HashMap<String, String> {
	let mut out = HashMap::new();
	let Some(sec) = img.sections.iter().find(|s| s.name.trim_end_matches('\0') == ".apiset") else { return out };
	let Some(b) = img.data.get(sec.pointer_to_raw_data as usize..(sec.pointer_to_raw_data as usize + sec.size_of_raw_data as usize).min(img.data.len())) else {
		return out;
	};
	let u32_at = |o: usize| b.get(o..o + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap()));
	let wstr = |o: usize, len: usize| -> Option<String> {
		let s = b.get(o..o + len)?;
		Some(String::from_utf16_lossy(&s.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()).to_ascii_lowercase())
	};
	if u32_at(0) != Some(6) {
		return out;
	}
	let (Some(count), Some(entries)) = (u32_at(12), u32_at(16)) else { return out };
	for i in 0..count.min(1 << 16) as usize {
		let e = entries as usize + i * 24;
		let (Some(name_off), Some(hashed_len), Some(value_off), Some(value_count)) = (u32_at(e + 4), u32_at(e + 12), u32_at(e + 16), u32_at(e + 20)) else { break };
		let Some(name) = wstr(name_off as usize, hashed_len as usize) else { continue };
		// the value with an empty importing-module name is the default host
		let mut host = None;
		for v in 0..value_count.min(64) as usize {
			let ve = value_off as usize + v * 20;
			let (Some(imp_len), Some(val_off), Some(val_len)) = (u32_at(ve + 8), u32_at(ve + 12), u32_at(ve + 16)) else { break };
			if val_len == 0 {
				continue;
			}
			if imp_len == 0 || host.is_none() {
				host = wstr(val_off as usize, val_len as usize);
			}
		}
		if let Some(h) = host {
			out.insert(name, h);
		}
	}
	out
}

/// api-ms-win-core-file-l1-2-4.dll -> its host, via the schema key without the version.
pub fn apiset_host<'a>(schema: &'a HashMap<String, String>, dll: &str) -> Option<&'a String> {
	if !(dll.starts_with("api-") || dll.starts_with("ext-")) {
		return None;
	}
	let stem = dll.strip_suffix(".dll").unwrap_or(dll);
	let cut = stem.rfind('-')?;
	schema.get(&stem[..cut])
}
