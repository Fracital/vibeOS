// ZIP/JAR reader for rt.jar, the Minecraft client jar and classpath jars. Stored entries are
// returned as borrowed slices of the archive; deflated entries go through miniz_oxide.

use std::borrow::Cow;
use std::cell::RefCell;
use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::classfile::{parse_class, ClassFile};

const SIG_EOCD: u32 = 0x0605_4b50;
const SIG_CD: u32 = 0x0201_4b50;
const SIG_LFH: u32 = 0x0403_4b50;

#[derive(Debug, Clone)]
pub struct ZipEntry {
	pub name: Arc<str>,
	pub method: u16,
	pub compressed_size: u32,
	pub uncompressed_size: u32,
	pub crc32: u32,
	pub local_header_offset: u32,
}

fn le16(b: &[u8], p: usize) -> u16 {
	u16::from_le_bytes([b[p], b[p + 1]])
}

fn le32(b: &[u8], p: usize) -> u32 {
	u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

// Raw (no zlib header) inflate that also reports how many input bytes the stream used, which
// java.util.zip.Inflater needs to advance its input window.
pub fn inflate_raw_with_consumed(src: &[u8], expected: usize) -> Result<(Vec<u8>, usize), String> {
	use miniz_oxide::inflate::core::{decompress, inflate_flags, DecompressorOxide};
	use miniz_oxide::inflate::TINFLStatus;
	let mut r = Box::<DecompressorOxide>::default();
	let mut out = vec![0u8; if expected > 0 { expected } else { (src.len() * 3).max(64) }];
	let mut in_pos = 0;
	let mut out_pos = 0;
	loop {
		let flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
		let (status, consumed, written) = decompress(&mut r, &src[in_pos..], &mut out, out_pos, flags);
		in_pos += consumed;
		out_pos += written;
		match status {
			TINFLStatus::Done => {
				out.truncate(out_pos);
				return Ok((out, in_pos));
			}
			TINFLStatus::HasMoreOutput => {
				let n = out.len() * 2;
				out.resize(n, 0);
			}
			TINFLStatus::NeedsMoreInput => return Err("Corrupt deflate stream: truncated input".into()),
			s => return Err(format!("Corrupt deflate stream: {s:?}")),
		}
	}
}

pub fn inflate_raw(src: &[u8], expected: usize) -> Result<Vec<u8>, String> {
	inflate_raw_with_consumed(src, expected).map(|(v, _)| v)
}

// Deflate made of stored blocks only (the TS Deflater native emits the same format).
pub fn deflate_stored(src: &[u8]) -> Vec<u8> {
	const MAX: usize = 65535;
	let blocks = src.len().div_ceil(MAX).max(1);
	let mut out = Vec::with_capacity(src.len() + blocks * 5);
	let mut pos = 0;
	for b in 0..blocks {
		let len = MAX.min(src.len() - pos);
		let nlen = (len as u16) ^ 0xffff;
		out.push(if b == blocks - 1 { 1 } else { 0 });
		out.extend_from_slice(&(len as u16).to_le_bytes());
		out.extend_from_slice(&nlen.to_le_bytes());
		out.extend_from_slice(&src[pos..pos + len]);
		pos += len;
	}
	out
}

pub struct JarArchive {
	pub name: String,
	pub bytes: Arc<[u8]>,
	pub entries: FxHashMap<Arc<str>, ZipEntry>,
	// sorted entry names, for directory and prefix queries
	pub sorted_names: Vec<Arc<str>>,
}

impl JarArchive {
	pub fn new(bytes: impl Into<Arc<[u8]>>, name: &str) -> Result<JarArchive, String> {
		let bytes: Arc<[u8]> = bytes.into();
		let b = &bytes[..];
		let len = b.len();
		if len < 22 {
			return Err(format!("Invalid JAR/ZIP archive \"{name}\": too short"));
		}
		let min_pos = len.saturating_sub(65557);
		let mut eocd = None;
		let mut i = len - 22;
		loop {
			if le32(b, i) == SIG_EOCD {
				eocd = Some(i);
				break;
			}
			if i == min_pos {
				break;
			}
			i -= 1;
		}
		let eocd = eocd.ok_or_else(|| format!("Invalid JAR/ZIP archive \"{name}\": EOCD signature not found"))?;
		let total = le16(b, eocd + 10) as usize;
		let mut pos = le32(b, eocd + 16) as usize;
		let mut entries = FxHashMap::default();
		entries.reserve(total);
		for _ in 0..total {
			if pos + 46 > len {
				break;
			}
			if le32(b, pos) != SIG_CD {
				return Err(format!("Invalid Central Directory header at offset {pos} in \"{name}\""));
			}
			let method = le16(b, pos + 10);
			let crc32 = le32(b, pos + 16);
			let compressed_size = le32(b, pos + 20);
			let uncompressed_size = le32(b, pos + 24);
			let name_len = le16(b, pos + 28) as usize;
			let extra_len = le16(b, pos + 30) as usize;
			let comment_len = le16(b, pos + 32) as usize;
			let local_header_offset = le32(b, pos + 42);
			let end = (pos + 46 + name_len).min(len);
			let ename: Arc<str> = Arc::from(String::from_utf8_lossy(&b[pos + 46..end]).as_ref());
			entries.insert(
				ename.clone(),
				ZipEntry { name: ename, method, compressed_size, uncompressed_size, crc32, local_header_offset },
			);
			pos += 46 + name_len + extra_len + comment_len;
		}
		let mut sorted_names: Vec<Arc<str>> = entries.keys().cloned().collect();
		sorted_names.sort();
		Ok(JarArchive { name: name.to_string(), bytes, entries, sorted_names })
	}

	pub fn has_entry(&self, name: &str) -> bool {
		self.entries.contains_key(name)
	}

	fn compressed_slice(&self, e: &ZipEntry) -> Result<&[u8], String> {
		let b = &self.bytes[..];
		let off = e.local_header_offset as usize;
		if off + 30 > b.len() || le32(b, off) != SIG_LFH {
			return Err(format!("Invalid local file header at {off} for \"{}\"", e.name));
		}
		let name_len = le16(b, off + 26) as usize;
		let extra_len = le16(b, off + 28) as usize;
		let start = off + 30 + name_len + extra_len;
		let end = (start + e.compressed_size as usize).min(b.len());
		Ok(&b[start..end])
	}

	pub fn read_entry(&self, name: &str) -> Result<Option<Cow<'_, [u8]>>, String> {
		let Some(e) = self.entries.get(name) else { return Ok(None) };
		let slice = self.compressed_slice(e)?;
		match e.method {
			0 => Ok(Some(Cow::Borrowed(slice))),
			8 => Ok(Some(Cow::Owned(inflate_raw(slice, e.uncompressed_size as usize)?))),
			m => Err(format!("Unsupported ZIP compression method {m} for \"{name}\"")),
		}
	}

	pub fn read_manifest(&self) -> Vec<(String, String)> {
		let Ok(Some(raw)) = self.read_entry("META-INF/MANIFEST.MF") else { return Vec::new() };
		let text = String::from_utf8_lossy(&raw);
		let mut out: Vec<(String, String)> = Vec::new();
		for line in text.split('\n') {
			let line = line.strip_suffix('\r').unwrap_or(line);
			if line.is_empty() {
				break;
			}
			if let Some(rest) = line.strip_prefix(' ') {
				if let Some(last) = out.last_mut() {
					last.1.push_str(rest);
				}
				continue;
			}
			if let Some(idx) = line.find(':') {
				if idx > 0 {
					out.push((line[..idx].trim().to_string(), line[idx + 1..].trim().to_string()));
				}
			}
		}
		out
	}

	pub fn manifest_value(&self, key: &str) -> Option<String> {
		self.read_manifest().into_iter().find(|(k, _)| k == key).map(|(_, v)| v)
	}

	pub fn list_classes(&self) -> Vec<&str> {
		self.sorted_names.iter().filter_map(|k| k.strip_suffix(".class")).collect()
	}

	// first index in sorted_names whose name starts with prefix
	fn prefix_start(&self, prefix: &str) -> usize {
		self.sorted_names.partition_point(|n| &**n < prefix)
	}

	pub fn has_prefix(&self, prefix: &str) -> bool {
		let i = self.prefix_start(prefix);
		i < self.sorted_names.len() && self.sorted_names[i].starts_with(prefix)
	}
}

#[derive(Default)]
pub struct ClassPath {
	pub archives: Vec<JarArchive>,
	loose_classes: FxHashMap<String, Arc<ClassFile>>,
	loose_resources: FxHashMap<String, Arc<[u8]>>,
	cache: RefCell<FxHashMap<String, Option<Arc<ClassFile>>>>,
}

impl ClassPath {
	pub fn new() -> ClassPath {
		ClassPath::default()
	}

	pub fn add_jar(&mut self, bytes: impl Into<Arc<[u8]>>, name: &str) -> Result<&JarArchive, String> {
		let jar = JarArchive::new(bytes, name)?;
		self.archives.push(jar);
		self.cache.borrow_mut().retain(|_, v| v.is_some());
		Ok(self.archives.last().unwrap())
	}

	pub fn add_class_bytes(&mut self, bytes: impl Into<Arc<[u8]>>) -> Result<Arc<ClassFile>, String> {
		let cf = Arc::new(parse_class(bytes).map_err(|e| e.0)?);
		self.loose_classes.insert(cf.this_class.to_string(), cf.clone());
		self.cache.borrow_mut().remove(&*cf.this_class);
		Ok(cf)
	}

	pub fn add_resource(&mut self, path: &str, bytes: impl Into<Arc<[u8]>>) {
		let clean = path.strip_prefix('/').unwrap_or(path);
		self.loose_resources.insert(clean.to_string(), bytes.into());
	}

	pub fn load_class(&self, name: &str) -> Option<Arc<ClassFile>> {
		let norm: Cow<str> = if name.contains('.') { Cow::Owned(name.replace('.', "/")) } else { Cow::Borrowed(name) };
		if let Some(c) = self.loose_classes.get(&*norm) {
			return Some(c.clone());
		}
		if let Some(hit) = self.cache.borrow().get(&*norm) {
			return hit.clone();
		}
		let entry = format!("{norm}.class");
		let mut found = None;
		for jar in &self.archives {
			match jar.read_entry(&entry) {
				Ok(Some(raw)) => {
					let bytes: Arc<[u8]> = match raw {
						Cow::Borrowed(s) => Arc::from(s),
						Cow::Owned(v) => Arc::from(v),
					};
					match parse_class(bytes) {
						Ok(cf) => {
							found = Some(Arc::new(cf));
							break;
						}
						Err(_) => continue,
					}
				}
				_ => continue,
			}
		}
		self.cache.borrow_mut().insert(norm.into_owned(), found.clone());
		found
	}

	pub fn has_class(&self, name: &str) -> bool {
		if self.loose_classes.contains_key(name) {
			return true;
		}
		if let Some(hit) = self.cache.borrow().get(name) {
			return hit.is_some();
		}
		let entry = format!("{name}.class");
		self.archives.iter().any(|j| j.has_entry(&entry))
	}

	pub fn get_resource(&self, path: &str) -> Option<Arc<[u8]>> {
		let clean = path.strip_prefix('/').unwrap_or(path);
		if let Some(r) = self.loose_resources.get(clean) {
			return Some(r.clone());
		}
		for jar in &self.archives {
			if let Ok(Some(d)) = jar.read_entry(clean) {
				return Some(match d {
					Cow::Borrowed(s) => Arc::from(s),
					Cow::Owned(v) => Arc::from(v),
				});
			}
		}
		None
	}

	pub fn has_resource_or_dir(&self, path: &str) -> bool {
		let clean = path.trim_start_matches('/').trim_end_matches('/');
		if clean.is_empty() {
			return true;
		}
		if self.loose_resources.contains_key(clean) {
			return true;
		}
		let dir = format!("{clean}/");
		if self.loose_resources.keys().any(|k| k.starts_with(&dir)) {
			return true;
		}
		self.archives.iter().any(|j| j.has_entry(clean) || j.has_prefix(&dir))
	}

	pub fn list_resources(&self, prefix: &str) -> Vec<String> {
		let clean = prefix.trim_start_matches('/').trim_end_matches('/');
		let dir = if clean.is_empty() { String::new() } else { format!("{clean}/") };
		let mut seen = rustc_hash::FxHashSet::default();
		let mut out = Vec::new();
		for k in self.loose_resources.keys() {
			if (dir.is_empty() || k == clean || k.starts_with(&dir)) && seen.insert(k.clone()) {
				out.push(k.clone());
			}
		}
		for jar in &self.archives {
			if dir.is_empty() {
				for k in &jar.sorted_names {
					if seen.insert(k.to_string()) {
						out.push(k.to_string());
					}
				}
				continue;
			}
			if jar.has_entry(clean) && seen.insert(clean.to_string()) {
				out.push(clean.to_string());
			}
			let start = jar.prefix_start(&dir);
			for k in &jar.sorted_names[start..] {
				if !k.starts_with(&dir) {
					break;
				}
				if seen.insert(k.to_string()) {
					out.push(k.to_string());
				}
			}
		}
		out
	}
}
