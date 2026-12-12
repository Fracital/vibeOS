//! vibe-pe: one parser for every Windows and DOS executable format vibeOS loads.
//!
//! - [`mz`]: DOS MZ header, relocations, Rich header.
//! - [`ne`]: 16-bit New Executable (Windows 1.x to 3.x, OS/2 1.x): segments with
//!   relocations, entry table, resident and nonresident names, module references,
//!   resources.
//! - [`le`]: LE/LX (VxDs, OS/2 2.x, DOS extenders): header, objects, names, imported
//!   modules. Enough to identify and list a module.
//! - [`pe`]: PE32 and PE32+ for every machine: headers, sections, imports (by name and
//!   ordinal, delay-load, bound), exports with forwarders, base relocations, TLS with
//!   callbacks, load config with the CFG, EH continuation and SafeSEH tables, ARM64EC and
//!   CHPE metadata, exception data (x64 RUNTIME_FUNCTION and UNWIND_INFO, ARM64 and ARMNT
//!   .pdata), debug directory with CodeView records, the CLI (.NET) header and metadata
//!   root, the resource tree, and Authenticode certificates.
//! - [`resource`]: typed decoders for resource data (icons, group icons, cursors, bitmaps,
//!   dialogs, menus, string tables, accelerators, version info, message tables,
//!   manifests), in both the Win32 and the 16-bit NE layouts.
//! - [`json`]: the JSON encoding the wasm32 module returns to TypeScript (src/nt/vibePe.ts).
//!
//! Every read is bounds checked ([`read`]); malformed input produces an [`Error`] for the
//! headers a loader cannot do without, and otherwise shortens the parse and records an
//! anomaly string. Nothing panics on any input.
//!
//! Entry points: [`detect`] to classify bytes, [`parse`] for any format, or
//! [`pe::PeImage::parse`] / [`ne::NeImage::parse`] / [`le::LeImage::parse`] directly.

pub mod json;
pub mod le;
pub mod mz;
pub mod ne;
pub mod pe;
pub mod read;
pub mod resource;
pub mod stub;
pub mod wasm;

use core::fmt;

/// A UTF-16 string kept as raw code units, so unpaired surrogates in resource names and
/// dialog text survive (JavaScript strings keep them too).
#[derive(Clone, PartialEq, Eq, Hash, Default, PartialOrd, Ord)]
pub struct WStr(pub Vec<u16>);

impl WStr {
	pub fn from_latin1(bytes: &[u8]) -> WStr {
		WStr(bytes.iter().map(|&b| b as u16).collect())
	}
	pub fn to_string_lossy(&self) -> String {
		String::from_utf16_lossy(&self.0)
	}
	pub fn is_empty(&self) -> bool {
		self.0.is_empty()
	}
}

impl fmt::Debug for WStr {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{:?}", self.to_string_lossy())
	}
}

impl fmt::Display for WStr {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.to_string_lossy())
	}
}

/// A resource type, name or language key: an integer id or a string.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum ResId {
	Id(u32),
	Name(WStr),
}

impl ResId {
	pub fn id(&self) -> Option<u32> {
		match self {
			ResId::Id(v) => Some(*v),
			ResId::Name(_) => None,
		}
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
	TooSmall,
	BadMagic,
	BadHeader,
	Truncated,
	Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
	pub kind: ErrorKind,
	pub message: String,
}

impl Error {
	pub fn new(kind: ErrorKind, message: impl Into<String>) -> Error {
		Error { kind, message: message.into() }
	}
}

impl fmt::Display for Error {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.message)
	}
}

impl std::error::Error for Error {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
	/// Plain DOS executable (no recognized new-format header at e_lfanew).
	Mz,
	Ne,
	Le,
	Lx,
	Pe,
	Unknown,
}

impl Format {
	pub fn name(self) -> &'static str {
		match self {
			Format::Mz => "mz",
			Format::Ne => "ne",
			Format::Le => "le",
			Format::Lx => "lx",
			Format::Pe => "pe",
			Format::Unknown => "unknown",
		}
	}
}

/// Classifies `data` by its DOS header and the signature at e_lfanew.
pub fn detect(data: &[u8]) -> Format {
	let Some(magic) = read::u16_at(data, 0) else { return Format::Unknown };
	if magic != mz::DOS_MAGIC && magic != mz::DOS_MAGIC_SWAPPED {
		return Format::Unknown;
	}
	if data.len() < 0x40 {
		return Format::Mz;
	}
	let lfanew = read::u32_at(data, 0x3c).unwrap_or(0) as usize;
	if magic == mz::DOS_MAGIC && read::u32_at(data, lfanew) == Some(pe::PE_SIGNATURE) {
		return Format::Pe;
	}
	match read::u16_at(data, lfanew) {
		Some(ne::NE_SIGNATURE) if lfanew >= 0x40 && lfanew + 0x40 <= data.len() => Format::Ne,
		Some(0x454c) if lfanew >= 0x40 && lfanew + 0xac <= data.len() => Format::Le,
		Some(0x584c) if lfanew >= 0x40 && lfanew + 0xac <= data.len() => Format::Lx,
		_ => Format::Mz,
	}
}

/// A parsed executable of any supported format.
#[derive(Debug, Clone)]
pub enum Image<'a> {
	Mz(mz::MzImage),
	Ne(ne::NeImage),
	Le(le::LeImage),
	Pe(pe::PeImage<'a>),
}

/// Detects the format and parses it with default options.
pub fn parse(data: &[u8]) -> Result<Image<'_>, Error> {
	match detect(data) {
		Format::Pe => pe::PeImage::parse(data).map(Image::Pe),
		Format::Ne => ne::NeImage::parse(data).map(Image::Ne),
		Format::Le | Format::Lx => le::LeImage::parse(data).map(Image::Le),
		Format::Mz => mz::MzImage::parse(data).map(Image::Mz),
		Format::Unknown => Err(Error::new(ErrorKind::BadMagic, "Not an MZ executable")),
	}
}
