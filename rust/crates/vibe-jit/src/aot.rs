//! The AOT block cache (machine mode): compiled blocks on disk, keyed by what the code
//! generator read, so a later run maps them instead of compiling.
//!
//! A block's code depends on its guest code bytes, its address (RIP and CS base: branch
//! targets and page-local linking are compiled in), the mode, the CS limit, the SS size, the
//! vibe-jit sources and the host ISA flags. The first two are checked per block: lookup goes
//! by (RIP, CS base, mode, CS limit, SS size) and a candidate is used only when its recorded
//! code bytes equal the guest's current bytes at that page offset, byte for byte. The rest
//! is the segment's version, a hash of this crate's code generator sources and the host ISA
//! flags; segments of other versions are ignored. Guest physical addresses are not part of
//! the key, so a block found once is reused wherever the guest maps that code.
//!
//! Layout: `<dir>/seg-<unix ms>-<pid>.vja`, each written to a temporary name and renamed,
//! so readers never see a partial segment and concurrent runs never share a file. Segments
//! are mapped, and opening one reads only its trailing index: records (about 1.8 KiB each,
//! 95 MB for a winxp boot) are paged in when a lookup hits them.
//!
//! ```text
//! "VJA2" | version u64 | records... | index | count u32 | index offset u64 | "VJAI"
//! index entry: rip u64 | cs_base u64 | mode u32 | cs_limit u32 | ss_big u32 | record offset u32
//! record: rip u64 | cs_base u64 | mode u32 | cs_limit u32 | ss_big u32 | off u16 | code_len u16
//!         | nbytes u16 | bytes | align u64 | len u64 | ncode u32 | code
//!         | nrelocs u32 | (offset u32, namespace u32, index u32)* | nslots u32 | (tag u8, target u64)*
//! ```

use std::path::{Path, PathBuf};

use crate::{CompiledBlock, FastMap, Key};

const MAGIC: &[u8; 4] = b"VJA2";
const INDEX_MAGIC: &[u8; 4] = b"VJAI";
const DEFAULT_MAX_CACHE_MB: u64 = 512;

fn max_cache_bytes() -> u64 {
	std::env::var("VIBEBOX_AOT_MAX_MB")
		.ok()
		.and_then(|v| v.trim().parse::<u64>().ok())
		.unwrap_or(DEFAULT_MAX_CACHE_MB)
		.saturating_mul(1024 * 1024)
}

fn segment_matches_version(path: &Path, version: u64) -> Option<bool> {
	use std::io::Read;
	let mut file = std::fs::File::open(path).ok()?;
	let mut header = [0u8; 12];
	match file.read_exact(&mut header) {
		Ok(()) => Some(&header[..4] == MAGIC && u64::from_le_bytes(header[4..12].try_into().unwrap()) == version),
		Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Some(false),
		Err(_) => None,
	}
}

/// Removes stale-version/corrupt `.vja` segments and deletes oldest current-version segments
/// until total size is at or below `max_bytes`. A newly written `keep` segment is never deleted.
fn prune_dir(dir: &Path, version: u64, max_bytes: u64, keep: Option<&Path>) -> usize {
	let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
	let mut removed = 0usize;
	let mut current: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
	let mut total = 0u64;
	for entry in rd.filter_map(|e| e.ok()) {
		let path = entry.path();
		if path.extension().is_none_or(|x| x != "vja") {
			continue;
		}
		if keep.is_some_and(|k| k == path) {
			if let Ok(meta) = entry.metadata() {
				let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
				total = total.saturating_add(meta.len());
				current.push((path, meta.len(), mtime));
			}
			continue;
		}
		if segment_matches_version(&path, version) == Some(false) {
			if std::fs::remove_file(&path).is_ok() {
				removed += 1;
			}
			continue;
		}
		let Ok(meta) = entry.metadata() else { continue };
		let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
		total = total.saturating_add(meta.len());
		current.push((path, meta.len(), mtime));
	}
	if total <= max_bytes {
		return removed;
	}
	current.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
	for (path, size, _) in current {
		if total <= max_bytes {
			break;
		}
		if keep.is_some_and(|k| k == path) {
			continue;
		}
		if std::fs::remove_file(&path).is_ok() {
			total = total.saturating_sub(size);
			removed += 1;
		}
	}
	removed
}

/// What a lookup goes by: everything in [`Key`] except the physical page.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Idx {
	rip: u64,
	cs_base: u64,
	mode: u32,
	cs_limit: u32,
	ss_big: u32,
}

impl Idx {
	fn of(k: &Key) -> Idx {
		Idx { rip: k.rip, cs_base: k.cs_base, mode: k.mode, cs_limit: k.cs_limit, ss_big: k.ss_big }
	}
}

#[derive(Clone)]
pub struct Cand {
	pub(crate) off: u16,
	pub(crate) code_len: u16,
	pub(crate) bytes: Vec<u8>,
	pub(crate) block: CompiledBlock,
}

pub struct Record {
	idx: Idx,
	cand: Cand,
}

impl Record {
	pub(crate) fn new(key: &Key, off: u16, code_len: u16, bytes: &[u8], block: &CompiledBlock) -> Record {
		Record { idx: Idx::of(key), cand: Cand { off, code_len, bytes: bytes.to_vec(), block: block.clone() } }
	}
}

/// The loaded cache: an index of every record of every segment of the current version.
/// Records are decoded only when a lookup hits their address.
pub struct Db {
	dir: PathBuf,
	version: u64,
	segs: Vec<memmap2::Mmap>,
	/// (segment, record offset) by address
	map: FastMap<Idx, Vec<(u32, u32)>>,
	pub records: usize,
	pub segments: usize,
	pub load_ms: f64,
}

fn fnv(h: &mut u64, bytes: &[u8]) {
	for &b in bytes {
		*h ^= b as u64;
		*h = h.wrapping_mul(0x100_0000_01B3);
	}
}

const AOT_CODEGEN_ABI_VERSION: u32 = 1;

/// The cache version: explicit codegen ABI version and the host ISA flags.
pub fn version(isa_flags: &str, amd: bool) -> u64 {
	static BASE_HASH: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
	let mut h = *BASE_HASH.get_or_init(|| {
		let mut base = 0xCBF2_9CE4_8422_2325u64;
		fnv(&mut base, &AOT_CODEGEN_ABI_VERSION.to_le_bytes());
		fnv(&mut base, std::env::consts::ARCH.as_bytes());
		fnv(&mut base, b"cranelift 0.138");
		base
	});
	fnv(&mut h, isa_flags.as_bytes());
	fnv(&mut h, &[amd as u8]);
	h
}

/// `$VIBEBOX_CACHE/aot`, else `~/.cache/vibebox/aot`.
pub fn default_dir() -> PathBuf {
	if let Some(c) = std::env::var_os("VIBEBOX_CACHE") {
		return PathBuf::from(c).join("aot");
	}
	let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
	home.join(".cache/vibebox/aot")
}

struct Rd<'a> {
	b: &'a [u8],
	p: usize,
}

impl Rd<'_> {
	fn take(&mut self, n: usize) -> Option<&[u8]> {
		let s = self.b.get(self.p..self.p.checked_add(n)?)?;
		self.p += n;
		Some(s)
	}
	fn u8(&mut self) -> Option<u8> {
		Some(self.take(1)?[0])
	}
	fn u16(&mut self) -> Option<u16> {
		Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
	}
	fn u32(&mut self) -> Option<u32> {
		Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
	}
	fn u64(&mut self) -> Option<u64> {
		Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
	}
}

fn read_record(r: &mut Rd) -> Option<Record> {
	let idx = Idx { rip: r.u64()?, cs_base: r.u64()?, mode: r.u32()?, cs_limit: r.u32()?, ss_big: r.u32()? };
	let off = r.u16()?;
	let code_len = r.u16()?;
	let nb = r.u16()? as usize;
	let bytes = r.take(nb)?.to_vec();
	let align = r.u64()?;
	let len = r.u64()?;
	let nc = r.u32()? as usize;
	let code = r.take(nc)?.to_vec();
	let nr = r.u32()? as usize;
	let mut relocs = Vec::with_capacity(nr.min(1 << 16));
	for _ in 0..nr {
		let (o, ns, i) = (r.u32()?, r.u32()?, r.u32()?);
		// a relocation must lie inside the code: a corrupt segment must not patch past it
		if o as usize + 8 > code.len() {
			return None;
		}
		relocs.push((o, ns, i));
	}
	let ns = r.u32()? as usize;
	let mut slots = Vec::with_capacity(ns.min(1 << 16));
	for _ in 0..ns {
		let tag = r.u8()?;
		let t = r.u64()?;
		slots.push(if tag != 0 { Some(t) } else { None });
	}
	if relocs.iter().any(|&(_, n, i)| n == crate::compile::RELOC_SLOT && i as usize >= slots.len()) {
		return None;
	}
	Some(Record { idx, cand: Cand { off, code_len, bytes, block: CompiledBlock { code, align, relocs, slots, len } } })
}

fn write_record(out: &mut Vec<u8>, rec: &Record) {
	let i = &rec.idx;
	let c = &rec.cand;
	out.extend_from_slice(&i.rip.to_le_bytes());
	out.extend_from_slice(&i.cs_base.to_le_bytes());
	out.extend_from_slice(&i.mode.to_le_bytes());
	out.extend_from_slice(&i.cs_limit.to_le_bytes());
	out.extend_from_slice(&i.ss_big.to_le_bytes());
	out.extend_from_slice(&c.off.to_le_bytes());
	out.extend_from_slice(&c.code_len.to_le_bytes());
	out.extend_from_slice(&(c.bytes.len() as u16).to_le_bytes());
	out.extend_from_slice(&c.bytes);
	out.extend_from_slice(&c.block.align.to_le_bytes());
	out.extend_from_slice(&c.block.len.to_le_bytes());
	out.extend_from_slice(&(c.block.code.len() as u32).to_le_bytes());
	out.extend_from_slice(&c.block.code);
	out.extend_from_slice(&(c.block.relocs.len() as u32).to_le_bytes());
	for &(o, ns, idx) in &c.block.relocs {
		out.extend_from_slice(&o.to_le_bytes());
		out.extend_from_slice(&ns.to_le_bytes());
		out.extend_from_slice(&idx.to_le_bytes());
	}
	out.extend_from_slice(&(c.block.slots.len() as u32).to_le_bytes());
	for s in &c.block.slots {
		out.push(s.is_some() as u8);
		out.extend_from_slice(&s.unwrap_or(0).to_le_bytes());
	}
}

impl Db {
	/// Loads every segment of `version` in `dir` (a missing directory is an empty cache).
	pub fn open(dir: &Path, version: u64) -> Db {
		let t = std::time::Instant::now();
		let mut db = Db { dir: dir.to_path_buf(), version, segs: Vec::new(), map: FastMap::default(), records: 0, segments: 0, load_ms: 0.0 };
		let _ = prune_dir(dir, version, max_cache_bytes(), None);
		let Ok(rd) = std::fs::read_dir(dir) else { return db };
		let mut files: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "vja")).collect();
		files.sort();
		files.reverse();
		let mut corrupt = Vec::new();
		for f in files {
			let Ok(file) = std::fs::File::open(&f) else { continue };
			// a segment is never written in place (temporary name, then rename)
			let Ok(b) = (unsafe { memmap2::Mmap::map(&file) }) else { continue };
			if b.len() < 28 || &b[..4] != MAGIC || u64::from_le_bytes(b[4..12].try_into().unwrap()) != version || &b[b.len() - 4..] != INDEX_MAGIC {
				drop(b);
				corrupt.push(f);
				continue;
			}
			let n = u32::from_le_bytes(b[b.len() - 16..b.len() - 12].try_into().unwrap()) as usize;
			let at = u64::from_le_bytes(b[b.len() - 12..b.len() - 4].try_into().unwrap()) as usize;
			if at.checked_add(n.saturating_mul(32)) != Some(b.len() - 16) {
				drop(b);
				corrupt.push(f);
				continue;
			}
			db.segments += 1;
			let seg = db.segs.len() as u32;
			let mut r = Rd { b: &b, p: at };
			for _ in 0..n {
				let (Some(rip), Some(cs_base), Some(mode), Some(cs_limit), Some(ss_big), Some(off)) = (r.u64(), r.u64(), r.u32(), r.u32(), r.u32(), r.u32()) else { break };
				if off as usize >= at {
					continue;
				}
				db.map.entry(Idx { rip, cs_base, mode, cs_limit, ss_big }).or_default().push((seg, off));
				db.records += 1;
			}
			db.segs.push(b);
		}
		for f in corrupt {
			let _ = std::fs::remove_file(f);
		}
		db.load_ms = t.elapsed().as_secs_f64() * 1e3;
		db
	}

	/// True when any cached segment holds a record at `key`'s address.
	#[cfg(feature = "machine")]
	#[inline]
	pub(crate) fn contains_key(&self, key: &Key) -> bool {
		self.map.contains_key(&Idx::of(key))
	}

	/// The records for this address whose code bytes `matches` accepts, decoded.
	pub(crate) fn find(&self, key: &Key, mut matches: impl FnMut(u16, &[u8]) -> bool) -> Option<Cand> {
		for &(seg, off) in self.map.get(&Idx::of(key))? {
			let b = &self.segs[seg as usize];
			// off, code_len and the bytes sit at fixed places after the 28-byte address part
			let p = off as usize + 28;
			let (Some(o), Some(n)) = (b.get(p..p + 2), b.get(p + 4..p + 6)) else { continue };
			let o = u16::from_le_bytes([o[0], o[1]]);
			let n = u16::from_le_bytes([n[0], n[1]]) as usize;
			let Some(bytes) = b.get(p + 6..p + 6 + n) else { continue };
			if !matches(o, bytes) {
				continue;
			}
			let mut r = Rd { b, p: off as usize };
			if let Some(rec) = read_record(&mut r) {
				return Some(rec.cand);
			}
		}
		None
	}

	/// Writes `records` as a new segment; returns its path (None when there is nothing to write).
	pub fn write(&self, records: &[Record]) -> std::io::Result<Option<PathBuf>> {
		if records.is_empty() {
			return Ok(None);
		}
		std::fs::create_dir_all(&self.dir)?;
		let mut out = Vec::with_capacity(records.len() * 512);
		out.extend_from_slice(MAGIC);
		out.extend_from_slice(&self.version.to_le_bytes());
		let mut index = Vec::with_capacity(records.len() * 32);
		for r in records {
			let off = out.len() as u32;
			write_record(&mut out, r);
			let i = &r.idx;
			for v in [i.rip, i.cs_base] {
				index.extend_from_slice(&v.to_le_bytes());
			}
			for v in [i.mode, i.cs_limit, i.ss_big, off] {
				index.extend_from_slice(&v.to_le_bytes());
			}
		}
		let at = out.len() as u64;
		out.extend_from_slice(&index);
		out.extend_from_slice(&(records.len() as u32).to_le_bytes());
		out.extend_from_slice(&at.to_le_bytes());
		out.extend_from_slice(INDEX_MAGIC);
		let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
		let name = format!("seg-{ms}-{}.vja", std::process::id());
		let tmp = self.dir.join(format!(".{name}.tmp"));
		std::fs::write(&tmp, &out)?;
		let path = self.dir.join(name);
		std::fs::rename(&tmp, &path)?;
		let _ = prune_dir(&self.dir, self.version, max_cache_bytes(), Some(&path));
		Ok(Some(path))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	struct TempDir(PathBuf);
	impl Drop for TempDir {
		fn drop(&mut self) {
			let _ = std::fs::remove_dir_all(&self.0);
		}
	}

	fn make_segment_bytes(version: u64, payload_len: usize) -> Vec<u8> {
		let rec = Record {
			idx: Idx { rip: 0x1000, cs_base: 0, mode: 1, cs_limit: 0xFFFF, ss_big: 0 },
			cand: Cand {
				off: 0,
				code_len: 1,
				bytes: vec![0x90],
				block: CompiledBlock { code: vec![0xC3; payload_len], align: 16, relocs: Vec::new(), slots: Vec::new(), len: 1 },
			},
		};
		let mut out = Vec::new();
		out.extend_from_slice(MAGIC);
		out.extend_from_slice(&version.to_le_bytes());
		let off = out.len() as u32;
		write_record(&mut out, &rec);
		let at = out.len() as u64;
		for v in [rec.idx.rip, rec.idx.cs_base] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		for v in [rec.idx.mode, rec.idx.cs_limit, rec.idx.ss_big, off] {
			out.extend_from_slice(&v.to_le_bytes());
		}
		out.extend_from_slice(&1u32.to_le_bytes());
		out.extend_from_slice(&at.to_le_bytes());
		out.extend_from_slice(INDEX_MAGIC);
		out
	}

	#[test]
	fn prune_dir_removes_stale_and_enforces_budget_oldest_first() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-aot-test-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let _guard = TempDir(dir.clone());

		let current_ver = 0x1234_5678_9ABC_DEF0u64;
		let stale_ver = current_ver ^ 1;
		let stale = dir.join("seg-100-1.vja");
		let corrupt = dir.join("seg-101-1.vja");
		let old_ok = dir.join("seg-200-1.vja");
		let mid_ok = dir.join("seg-300-1.vja");
		let new_ok = dir.join("seg-400-1.vja");

		std::fs::write(&stale, make_segment_bytes(stale_ver, 64)).unwrap();
		std::fs::write(&corrupt, b"BAD").unwrap();
		let seg_bytes = make_segment_bytes(current_ver, 512);
		let seg_len = seg_bytes.len() as u64;
		std::fs::write(&old_ok, &seg_bytes).unwrap();
		std::thread::sleep(std::time::Duration::from_millis(15));
		std::fs::write(&mid_ok, &seg_bytes).unwrap();
		std::thread::sleep(std::time::Duration::from_millis(15));
		std::fs::write(&new_ok, &seg_bytes).unwrap();

		let budget = seg_len * 2;
		let removed = prune_dir(&dir, current_ver, budget, Some(&new_ok));
		assert_eq!(removed, 3);
		assert!(!stale.exists(), "stale-version segment should be deleted");
		assert!(!corrupt.exists(), "corrupt segment should be deleted");
		assert!(!old_ok.exists(), "oldest current-version segment should be evicted");
		assert!(mid_ok.exists(), "newer segment within budget should be kept");
		assert!(new_ok.exists(), "newest segment should be kept");

		let db = Db::open(&dir, current_ver);
		assert_eq!(db.segments, 2);
		assert_eq!(db.records, 2);
	}
}
