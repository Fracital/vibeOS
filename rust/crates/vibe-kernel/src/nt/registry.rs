//! Windows Registry Hive tree (`HKLM`, `HKCU`, `HKCR`, `HKU`) with NT kernel path
//! translation (`\Registry\Machine\...`, `\Registry\User\...`) and `.reg` text persistence.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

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
		match s.to_ascii_uppercase().as_str() {
			"HKLM" | "HKEY_LOCAL_MACHINE" => Some(RegHive::Hklm),
			"HKCU" | "HKEY_CURRENT_USER" => Some(RegHive::Hkcu),
			"HKCR" | "HKEY_CLASSES_ROOT" => Some(RegHive::Hkcr),
			"HKU" | "HKEY_USERS" => Some(RegHive::Hku),
			_ => None,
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

/// Normalizes a Windows or NT kernel registry path into `(RegHive, Vec<String>)`.
pub fn normalize_registry_path(raw_path: &str) -> Option<(RegHive, Vec<String>)> {
	let replaced = raw_path.trim().replace('/', "\\");
	let trimmed = replaced.trim_matches('\\');
	if trimmed.is_empty() {
		return None;
	}
	let lower = trimmed.to_ascii_lowercase();
	let rewritten = if lower == "registry\\machine" {
		"HKLM".to_string()
	} else if lower.starts_with("registry\\machine\\") {
		format!("HKLM{}", &trimmed["registry\\machine".len()..])
	} else if lower == "registry\\user" {
		"HKCU".to_string()
	} else if lower.starts_with("registry\\user\\") {
		format!("HKCU{}", &trimmed["registry\\user".len()..])
	} else {
		trimmed.to_string()
	};

	let mut parts = rewritten.split('\\').filter(|s| !s.is_empty());
	let first = parts.next()?;
	let hive = RegHive::from_alias(first)?;
	let segments: Vec<String> = parts.map(|s| s.to_string()).collect();
	Some((hive, segments))
}

#[derive(Debug, Clone)]
struct RegKeyNode {
	name: String,
	subkeys: BTreeMap<String, RegKeyNode>,
	values: BTreeMap<String, (String, RegValue)>,
}

impl RegKeyNode {
	fn new(name: &str) -> Self {
		Self {
			name: name.to_string(),
			subkeys: BTreeMap::new(),
			values: BTreeMap::new(),
		}
	}
}

#[derive(Debug, Clone)]
pub struct NtRegistry {
	hives: BTreeMap<RegHive, RegKeyNode>,
}

impl Default for NtRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl NtRegistry {
	pub fn new() -> Self {
		let mut hives = BTreeMap::new();
		hives.insert(RegHive::Hklm, RegKeyNode::new("HKLM"));
		hives.insert(RegHive::Hkcu, RegKeyNode::new("HKCU"));
		hives.insert(RegHive::Hkcr, RegKeyNode::new("HKCR"));
		hives.insert(RegHive::Hku, RegKeyNode::new("HKU"));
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

	fn get_node(&self, hive: RegHive, segments: &[String]) -> Option<&RegKeyNode> {
		let mut cur = self.hives.get(&hive)?;
		for seg in segments {
			cur = cur.subkeys.get(&seg.to_ascii_lowercase())?;
		}
		Some(cur)
	}

	fn get_node_mut(&mut self, hive: RegHive, segments: &[String]) -> Option<&mut RegKeyNode> {
		let mut cur = self.hives.get_mut(&hive)?;
		for seg in segments {
			cur = cur.subkeys.get_mut(&seg.to_ascii_lowercase())?;
		}
		Some(cur)
	}

	fn ensure_node_mut(&mut self, hive: RegHive, segments: &[String]) -> &mut RegKeyNode {
		let mut cur = self.hives.get_mut(&hive).expect("hive exists");
		for seg in segments {
			let key = seg.to_ascii_lowercase();
			cur = cur.subkeys.entry(key).or_insert_with(|| RegKeyNode::new(seg));
		}
		cur
	}

	pub fn create_key(&mut self, path: &str) -> bool {
		let Some((hive, segments)) = normalize_registry_path(path) else {
			return false;
		};
		let _ = self.ensure_node_mut(hive, &segments);
		true
	}

	pub fn key_exists(&self, path: &str) -> bool {
		let Some((hive, segments)) = normalize_registry_path(path) else {
			return false;
		};
		self.get_node(hive, &segments).is_some()
	}

	pub fn delete_key(&mut self, path: &str) -> bool {
		let Some((hive, segments)) = normalize_registry_path(path) else {
			return false;
		};
		let Some((last, parent_segs)) = segments.split_last() else {
			return false;
		};
		let Some(parent) = self.get_node_mut(hive, parent_segs) else {
			return false;
		};
		parent.subkeys.remove(&last.to_ascii_lowercase()).is_some()
	}

	pub fn set_value(&mut self, path: &str, name: &str, value: RegValue) -> bool {
		let Some((hive, segments)) = normalize_registry_path(path) else {
			return false;
		};
		let node = self.ensure_node_mut(hive, &segments);
		let key = name.to_ascii_lowercase();
		node.values.insert(key, (name.to_string(), value));
		true
	}

	pub fn get_value(&self, path: &str, name: &str) -> Option<&RegValue> {
		let (hive, segments) = normalize_registry_path(path)?;
		let node = self.get_node(hive, &segments)?;
		node.values.get(&name.to_ascii_lowercase()).map(|(_, v)| v)
	}

	pub fn delete_value(&mut self, path: &str, name: &str) -> bool {
		let Some((hive, segments)) = normalize_registry_path(path) else {
			return false;
		};
		let Some(node) = self.get_node_mut(hive, &segments) else {
			return false;
		};
		node.values.remove(&name.to_ascii_lowercase()).is_some()
	}

	pub fn enum_subkeys(&self, path: &str) -> Option<Vec<String>> {
		let (hive, segments) = normalize_registry_path(path)?;
		let node = self.get_node(hive, &segments)?;
		Some(node.subkeys.values().map(|n| n.name.clone()).collect())
	}

	pub fn enum_values(&self, path: &str) -> Option<Vec<(String, RegValue)>> {
		let (hive, segments) = normalize_registry_path(path)?;
		let node = self.get_node(hive, &segments)?;
		Some(node.values.values().cloned().collect())
	}

	/// Exports one hive in standard Windows Registry Editor Version 5.00 text format.
	pub fn export_reg(&self, hive: RegHive) -> String {
		let mut out = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
		if let Some(root) = self.hives.get(&hive) {
			fn walk(node: &RegKeyNode, prefix: &str, out: &mut String) {
				if !node.values.is_empty() {
					out.push('[');
					out.push_str(prefix);
					out.push_str("]\r\n");
					for (name, val) in node.values.values() {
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
				for child in node.subkeys.values() {
					let next = format!("{prefix}\\{}", child.name);
					walk(child, &next, out);
				}
			}
			walk(root, hive.full_name(), &mut out);
		}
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
}
