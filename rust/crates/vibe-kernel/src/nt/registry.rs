//! Windows Registry Hive tree (`HKLM`, `HKCU`, `HKCR`, `HKU`) with NT kernel path
//! translation (`\Registry\Machine\...`, `\Registry\User\...`) and `.reg` text persistence.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::object_manager::AsciiInsensitiveMap;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum RegHive {
	Hklm,
	Hkcu,
	Hkcr,
	Hku,
}

impl RegHive {
	pub fn short_name(self) -> &'static str {
		match self {
			RegHive::Hklm => "HKLM",
			RegHive::Hkcu => "HKCU",
			RegHive::Hkcr => "HKCR",
			RegHive::Hku => "HKU",
		}
	}

	pub fn full_name(self) -> &'static str {
		match self {
			RegHive::Hklm => "HKEY_LOCAL_MACHINE",
			RegHive::Hkcu => "HKEY_CURRENT_USER",
			RegHive::Hkcr => "HKEY_CLASSES_ROOT",
			RegHive::Hku => "HKEY_USERS",
		}
	}

	pub fn from_alias(s: &str) -> Option<Self> {
		if s.eq_ignore_ascii_case("HKLM") || s.eq_ignore_ascii_case("HKEY_LOCAL_MACHINE") {
			Some(RegHive::Hklm)
		} else if s.eq_ignore_ascii_case("HKCU") || s.eq_ignore_ascii_case("HKEY_CURRENT_USER") {
			Some(RegHive::Hkcu)
		} else if s.eq_ignore_ascii_case("HKCR") || s.eq_ignore_ascii_case("HKEY_CLASSES_ROOT") {
			Some(RegHive::Hkcr)
		} else if s.eq_ignore_ascii_case("HKU") || s.eq_ignore_ascii_case("HKEY_USERS") {
			Some(RegHive::Hku)
		} else {
			None
		}
	}

	#[inline]
	const fn index(self) -> usize {
		match self {
			RegHive::Hklm => 0,
			RegHive::Hkcu => 1,
			RegHive::Hkcr => 2,
			RegHive::Hku => 3,
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
	None(Vec<u8>),
	Sz(String),
	ExpandSz(String),
	Binary(Vec<u8>),
	Dword(u32),
	MultiSz(Vec<String>),
	Qword(u64),
}

impl RegValue {
	pub fn reg_type(&self) -> u32 {
		match self {
			RegValue::None(_) => REG_NONE,
			RegValue::Sz(_) => REG_SZ,
			RegValue::ExpandSz(_) => REG_EXPAND_SZ,
			RegValue::Binary(_) => REG_BINARY,
			RegValue::Dword(_) => REG_DWORD,
			RegValue::MultiSz(_) => REG_MULTI_SZ,
			RegValue::Qword(_) => REG_QWORD,
		}
	}

	pub fn as_str(&self) -> Option<&str> {
		match self {
			RegValue::Sz(s) | RegValue::ExpandSz(s) => Some(s.as_str()),
			_ => None,
		}
	}

	pub fn as_dword(&self) -> Option<u32> {
		match self {
			RegValue::Dword(v) => Some(*v),
			_ => None,
		}
	}

	pub fn as_qword(&self) -> Option<u64> {
		match self {
			RegValue::Qword(v) => Some(*v),
			_ => None,
		}
	}

	pub fn format_reg(&self) -> String {
		match self {
			RegValue::Sz(s) => format!("\"{}\"", escape_reg_string(s)),
			RegValue::ExpandSz(s) => format!("hex(2):{}", bytes_to_hex_csv(&utf16le_encode(s))),
			RegValue::Dword(v) => format!("dword:{v:08x}"),
			RegValue::Binary(b) => format!("hex:{}", bytes_to_hex_csv(b)),
			RegValue::MultiSz(items) => {
				let mut joined = String::new();
				for item in items {
					joined.push_str(item);
					joined.push('\0');
				}
				joined.push('\0');
				format!("hex(7):{}", bytes_to_hex_csv(&utf16le_encode_raw(&joined)))
			}
			RegValue::Qword(v) => format!("hex(b):{}", bytes_to_hex_csv(&v.to_le_bytes())),
			RegValue::None(b) => format!("hex(0):{}", bytes_to_hex_csv(b)),
		}
	}
}

fn escape_reg_string(value: &str) -> String {
	let mut out = String::with_capacity(value.len());
	for ch in value.chars() {
		match ch {
			'\\' => out.push_str("\\\\"),
			'"' => out.push_str("\\\""),
			'\r' => out.push_str("\\r"),
			'\n' => out.push_str("\\n"),
			_ => out.push(ch),
		}
	}
	out
}

fn unescape_reg_string(raw: &str) -> String {
	let mut out = String::with_capacity(raw.len());
	let mut chars = raw.chars();
	while let Some(ch) = chars.next() {
		if ch == '\\' {
			match chars.next() {
				Some('n') => out.push('\n'),
				Some('r') => out.push('\r'),
				Some('t') => out.push('\t'),
				Some(other) => out.push(other),
				None => break,
			}
		} else {
			out.push(ch);
		}
	}
	out
}

fn utf16le_encode_raw(s: &str) -> Vec<u8> {
	let mut out = Vec::with_capacity(s.len() * 2);
	for unit in s.encode_utf16() {
		out.extend_from_slice(&unit.to_le_bytes());
	}
	out
}

fn utf16le_encode(s: &str) -> Vec<u8> {
	let mut out = utf16le_encode_raw(s);
	out.extend_from_slice(&[0, 0]);
	out
}

fn utf16le_decode(bytes: &[u8]) -> String {
	let mut units = Vec::with_capacity(bytes.len() / 2);
	for chunk in bytes.chunks_exact(2) {
		let u = u16::from_le_bytes([chunk[0], chunk[1]]);
		if u == 0 {
			break;
		}
		units.push(u);
	}
	String::from_utf16_lossy(&units)
}

fn decode_multi_sz(bytes: &[u8]) -> Vec<String> {
	let mut result = Vec::new();
	let mut cur = Vec::new();
	for chunk in bytes.chunks_exact(2) {
		let u = u16::from_le_bytes([chunk[0], chunk[1]]);
		if u == 0 {
			if cur.is_empty() {
				break;
			}
			result.push(String::from_utf16_lossy(&cur));
			cur.clear();
		} else {
			cur.push(u);
		}
	}
	result
}

fn bytes_to_hex_csv(bytes: &[u8]) -> String {
	let mut out = String::with_capacity(bytes.len() * 3);
	for (i, &b) in bytes.iter().enumerate() {
		if i > 0 {
			out.push(',');
		}
		out.push_str(&format!("{b:02x}"));
	}
	out
}

fn hex_csv_to_bytes(csv: &str) -> Vec<u8> {
	let mut out = Vec::new();
	for part in csv.split(',') {
		let trimmed = part.trim();
		if !trimmed.is_empty()
			&& let Ok(v) = u8::from_str_radix(trimmed, 16)
		{
			out.push(v);
		}
	}
	out
}

/// Zero-allocation parser for Windows or NT kernel registry paths.
#[inline]
fn parse_registry_path_borrowed<'a>(
	raw_path: &'a str,
) -> Option<(RegHive, impl Iterator<Item = &'a str> + Clone)> {
	let trimmed = raw_path.trim().trim_matches(['\\', '/']);
	if trimmed.is_empty() {
		return None;
	}
	let mut parts = trimmed.split(['\\', '/']).filter(|s| !s.is_empty());
	let first = parts.next()?;
	if first.eq_ignore_ascii_case("registry") {
		let second = parts.next()?;
		let hive = if second.eq_ignore_ascii_case("machine") {
			RegHive::Hklm
		} else if second.eq_ignore_ascii_case("user") {
			RegHive::Hkcu
		} else {
			return None;
		};
		return Some((hive, parts));
	}
	let hive = RegHive::from_alias(first)?;
	Some((hive, parts))
}

/// Normalizes a Windows or NT kernel registry path into `(RegHive, Vec<String>)`.
pub fn normalize_registry_path(raw_path: &str) -> Option<(RegHive, Vec<String>)> {
	let (hive, parts) = parse_registry_path_borrowed(raw_path)?;
	let segments: Vec<String> = parts.map(|s| s.to_string()).collect();
	Some((hive, segments))
}

#[derive(Debug, Clone)]
struct RegKeyNode {
	name: String,
	subkeys: AsciiInsensitiveMap<RegKeyNode>,
	values: AsciiInsensitiveMap<(String, RegValue)>,
}

impl RegKeyNode {
	fn new(name: &str) -> Self {
		Self {
			name: name.to_string(),
			subkeys: AsciiInsensitiveMap::new(),
			values: AsciiInsensitiveMap::new(),
		}
	}
}

#[derive(Debug, Clone)]
pub struct NtRegistry {
	hives: [RegKeyNode; 4],
}

impl Default for NtRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl NtRegistry {
	pub fn new() -> Self {
		let hives = [
			RegKeyNode::new("HKLM"),
			RegKeyNode::new("HKCU"),
			RegKeyNode::new("HKCR"),
			RegKeyNode::new("HKU"),
		];
		let mut reg = Self { hives };
		reg.seed_defaults();
		reg
	}

	fn seed_defaults(&mut self) {
		let cv = "HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion";
		self.set_value(cv, "ProductName", RegValue::Sz("Windows 11 Pro".to_string()));
		self.set_value(cv, "CurrentVersion", RegValue::Sz("6.3".to_string()));
		self.set_value(cv, "CurrentMajorVersionNumber", RegValue::Dword(10));
		self.set_value(cv, "CurrentMinorVersionNumber", RegValue::Dword(0));
		self.set_value(cv, "CurrentBuild", RegValue::Sz("22631".to_string()));
		self.set_value(cv, "CurrentBuildNumber", RegValue::Sz("22631".to_string()));
		self.set_value(cv, "SystemRoot", RegValue::Sz("C:\\Windows".to_string()));
		self.set_value(cv, "RegisteredOwner", RegValue::Sz("user".to_string()));
		self.create_key("HKLM\\SYSTEM\\CurrentControlSet\\Services");
		self.create_key("HKCU\\Environment");
	}

	#[inline]
	fn get_node<'a>(&self, hive: RegHive, segments: impl Iterator<Item = &'a str>) -> Option<&RegKeyNode> {
		let mut cur = &self.hives[hive.index()];
		for seg in segments {
			cur = cur.subkeys.get(seg)?;
		}
		Some(cur)
	}

	#[inline]
	fn get_node_mut<'a>(
		&mut self,
		hive: RegHive,
		segments: impl Iterator<Item = &'a str>,
	) -> Option<&mut RegKeyNode> {
		let mut cur = &mut self.hives[hive.index()];
		for seg in segments {
			cur = cur.subkeys.get_mut(seg)?;
		}
		Some(cur)
	}

	#[inline]
	fn ensure_node_mut<'a>(
		&mut self,
		hive: RegHive,
		segments: impl Iterator<Item = &'a str>,
	) -> &mut RegKeyNode {
		let mut cur = &mut self.hives[hive.index()];
		for seg in segments {
			cur = cur.subkeys.get_or_insert_with(seg, || RegKeyNode::new(seg));
		}
		cur
	}

	pub fn create_key(&mut self, path: &str) -> bool {
		let Some((hive, segments)) = parse_registry_path_borrowed(path) else {
			return false;
		};
		let _ = self.ensure_node_mut(hive, segments);
		true
	}

	pub fn key_exists(&self, path: &str) -> bool {
		let Some((hive, segments)) = parse_registry_path_borrowed(path) else {
			return false;
		};
		self.get_node(hive, segments).is_some()
	}

	pub fn delete_key(&mut self, path: &str) -> bool {
		let Some((hive, mut segments)) = parse_registry_path_borrowed(path) else {
			return false;
		};
		let Some(mut prev) = segments.next() else {
			return false;
		};
		let mut cur = &mut self.hives[hive.index()];
		for next in segments {
			let Some(child) = cur.subkeys.get_mut(prev) else {
				return false;
			};
			cur = child;
			prev = next;
		}
		cur.subkeys.remove(prev).is_some()
	}

	pub fn set_value(&mut self, path: &str, name: &str, value: RegValue) -> bool {
		let Some((hive, segments)) = parse_registry_path_borrowed(path) else {
			return false;
		};
		let node = self.ensure_node_mut(hive, segments);
		if let Some(existing) = node.values.get_mut(name) {
			if existing.0 != name {
				existing.0.clear();
				existing.0.push_str(name);
			}
			existing.1 = value;
		} else {
			node.values.insert(name.to_string(), (name.to_string(), value));
		}
		true
	}

	pub fn get_value(&self, path: &str, name: &str) -> Option<&RegValue> {
		let (hive, segments) = parse_registry_path_borrowed(path)?;
		let node = self.get_node(hive, segments)?;
		node.values.get(name).map(|(_, v)| v)
	}

	pub fn delete_value(&mut self, path: &str, name: &str) -> bool {
		let Some((hive, segments)) = parse_registry_path_borrowed(path) else {
			return false;
		};
		let Some(node) = self.get_node_mut(hive, segments) else {
			return false;
		};
		node.values.remove(name).is_some()
	}

	pub fn enum_subkeys(&self, path: &str) -> Option<Vec<String>> {
		let (hive, segments) = parse_registry_path_borrowed(path)?;
		let node = self.get_node(hive, segments)?;
		Some(node.subkeys.values().map(|n| n.name.clone()).collect())
	}

	pub fn enum_values(&self, path: &str) -> Option<Vec<(String, RegValue)>> {
		let (hive, segments) = parse_registry_path_borrowed(path)?;
		let node = self.get_node(hive, segments)?;
		Some(node.values.values().cloned().collect())
	}

	/// Exports one hive in standard Windows Registry Editor Version 5.00 text format.
	pub fn export_reg(&self, hive: RegHive) -> String {
		let mut out = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
		let root = &self.hives[hive.index()];
		fn walk(node: &RegKeyNode, prefix: &str, out: &mut String) {
			if !node.values.is_empty() {
				out.push('[');
				out.push_str(prefix);
				out.push_str("]\r\n");
				let mut vals: Vec<&(String, RegValue)> = node.values.values().collect();
				vals.sort_unstable_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
				for (name, val) in vals {
					if name.is_empty() {
						out.push_str("@=");
					} else {
						out.push('"');
						out.push_str(&escape_reg_string(name));
						out.push_str("\"=");
					}
					out.push_str(&val.format_reg());
					out.push_str("\r\n");
				}
				out.push_str("\r\n");
			}
			let mut children: Vec<&RegKeyNode> = node.subkeys.values().collect();
			children.sort_unstable_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
			for child in children {
				let next = format!("{prefix}\\{}", child.name);
				walk(child, &next, out);
			}
		}
		walk(root, hive.full_name(), &mut out);
		out
	}

	/// Imports a Windows `.reg` text snippet into the registry tree. Returns the number
	/// of values written.
	pub fn import_reg(&mut self, text: &str) -> usize {
		let mut current_key: Option<String> = None;
		let mut count = 0usize;
		for raw_line in text.lines() {
			let line = raw_line.trim();
			if line.is_empty() || line.starts_with(';') || line.starts_with("Windows Registry Editor") {
				continue;
			}
			if line.starts_with('[') && line.ends_with(']') {
				let inner = &line[1..line.len() - 1];
				if let Some(del_path) = inner.strip_prefix('-') {
					self.delete_key(del_path);
					current_key = None;
				} else {
					self.create_key(inner);
					current_key = Some(inner.to_string());
				}
				continue;
			}
			let Some(key_path) = current_key.as_deref() else {
				continue;
			};
			let Some(eq) = line.find('=') else {
				continue;
			};
			let lhs = line[..eq].trim();
			let rhs = line[eq + 1..].trim();
			let val_name = if lhs == "@" {
				String::new()
			} else if lhs.starts_with('"') && lhs.ends_with('"') && lhs.len() >= 2 {
				unescape_reg_string(&lhs[1..lhs.len() - 1])
			} else {
				continue;
			};
			if rhs == "-" {
				self.delete_value(key_path, &val_name);
				continue;
			}
			let parsed = if rhs.starts_with('"') && rhs.ends_with('"') && rhs.len() >= 2 {
				Some(RegValue::Sz(unescape_reg_string(&rhs[1..rhs.len() - 1])))
			} else if let Some(hex_dw) = rhs.strip_prefix("dword:") {
				u32::from_str_radix(hex_dw.trim(), 16).ok().map(RegValue::Dword)
			} else if let Some(csv) = rhs.strip_prefix("hex:") {
				Some(RegValue::Binary(hex_csv_to_bytes(csv)))
			} else if let Some(csv) = rhs.strip_prefix("hex(2):") {
				Some(RegValue::ExpandSz(utf16le_decode(&hex_csv_to_bytes(csv))))
			} else if let Some(csv) = rhs.strip_prefix("hex(7):") {
				Some(RegValue::MultiSz(decode_multi_sz(&hex_csv_to_bytes(csv))))
			} else if let Some(csv) = rhs.strip_prefix("hex(b):") {
				let bytes = hex_csv_to_bytes(csv);
				if bytes.len() >= 8 {
					let mut arr = [0u8; 8];
					arr.copy_from_slice(&bytes[..8]);
					Some(RegValue::Qword(u64::from_le_bytes(arr)))
				} else {
					None
				}
			} else if let Some(csv) = rhs.strip_prefix("hex(0):") {
				Some(RegValue::None(hex_csv_to_bytes(csv)))
			} else {
				None
			};
			if let Some(v) = parsed {
				self.set_value(key_path, &val_name, v);
				count += 1;
			}
		}
		count
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn registry_nt_paths_case_insensitivity_and_reg_roundtrip() {
		let mut reg = NtRegistry::new();
		// Seeded default accessible via NT kernel path
		let sysroot = reg
			.get_value(
				"\\Registry\\Machine\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
				"systemroot",
			)
			.and_then(|v| v.as_str());
		assert_eq!(sysroot, Some("C:\\Windows"));

		// Write all types
		let p = "HKLM\\Software\\VibeTest";
		reg.set_value(p, "Str", RegValue::Sz("hello".to_string()));
		reg.set_value(p, "Exp", RegValue::ExpandSz("%SystemRoot%\\System32".to_string()));
		reg.set_value(p, "Dw", RegValue::Dword(0xdead_beef));
		reg.set_value(p, "Qw", RegValue::Qword(0x0102_0304_0506_0708));
		reg.set_value(p, "Bin", RegValue::Binary(vec![0xaa, 0xbb, 0xcc]));
		reg.set_value(p, "Multi", RegValue::MultiSz(vec!["one".to_string(), "two".to_string()]));

		let exported = reg.export_reg(RegHive::Hklm);
		let mut reg2 = NtRegistry::new();
		let imported = reg2.import_reg(&exported);
		assert!(imported >= 6);
		assert_eq!(reg2.get_value(p, "Str").and_then(|v| v.as_str()), Some("hello"));
		assert_eq!(
			reg2.get_value(p, "Exp").and_then(|v| v.as_str()),
			Some("%SystemRoot%\\System32")
		);
		assert_eq!(reg2.get_value(p, "Dw").and_then(|v| v.as_dword()), Some(0xdead_beef));
		assert_eq!(
			reg2.get_value(p, "Qw").and_then(|v| v.as_qword()),
			Some(0x0102_0304_0506_0708)
		);
		assert_eq!(
			reg2.get_value(p, "Multi"),
			Some(&RegValue::MultiSz(vec!["one".to_string(), "two".to_string()]))
		);

		assert!(reg2.delete_value(p, "Dw"));
		assert!(reg2.get_value(p, "Dw").is_none());
		assert!(reg2.delete_key(p));
		assert!(!reg2.key_exists(p));
	}

	#[test]
	fn bench_registry_10k_zero_alloc_lookups() {
		extern crate std;
		let reg = NtRegistry::new();
		let queries = [
			("\\Registry\\Machine\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", "systemroot"),
			("HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion", "ProductName"),
			("HKEY_LOCAL_MACHINE\\software\\microsoft\\windows nt\\currentversion", "CurrentBuild"),
			("\\registry\\machine\\Software\\Microsoft\\Windows NT\\CurrentVersion", "CurrentMajorVersionNumber"),
		];
		let t0 = std::time::Instant::now();
		let mut found = 0usize;
		for i in 0..10_000usize {
			let (path, val) = queries[i & 3];
			if reg.get_value(path, val).is_some() {
				found += 1;
			}
		}
		let dt = t0.elapsed();
		assert_eq!(found, 10_000);
		std::eprintln!(
			"[bench] NtRegistry: 10,000 get_value lookups in {:?} ({:.2} M ops/s)",
			dt,
			10_000.0 / dt.as_secs_f64() / 1e6,
		);
	}
}
