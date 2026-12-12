// ECMA-335 partition II metadata reader over the PE bytes: CLI header, metadata root, the
// #~ / #- table stream with every table of II.22, the #Strings, #US, #GUID and #Blob heaps,
// and the compressed signature encoding of II.23.2. Rows are never materialized: a column
// read computes its byte offset from the per-table row size and column layout and decodes
// it in place. The image can be a raw file (sections resolved through the section table)
// or an image already mapped at its RVAs by a PE loader.

use std::cell::RefCell;
use std::rc::Rc;

use rustc_hash::FxHashMap;

pub mod table {
	pub const MODULE: u8 = 0x00;
	pub const TYPE_REF: u8 = 0x01;
	pub const TYPE_DEF: u8 = 0x02;
	pub const FIELD_PTR: u8 = 0x03;
	pub const FIELD: u8 = 0x04;
	pub const METHOD_PTR: u8 = 0x05;
	pub const METHOD_DEF: u8 = 0x06;
	pub const PARAM_PTR: u8 = 0x07;
	pub const PARAM: u8 = 0x08;
	pub const INTERFACE_IMPL: u8 = 0x09;
	pub const MEMBER_REF: u8 = 0x0a;
	pub const CONSTANT: u8 = 0x0b;
	pub const CUSTOM_ATTRIBUTE: u8 = 0x0c;
	pub const FIELD_MARSHAL: u8 = 0x0d;
	pub const DECL_SECURITY: u8 = 0x0e;
	pub const CLASS_LAYOUT: u8 = 0x0f;
	pub const FIELD_LAYOUT: u8 = 0x10;
	pub const STAND_ALONE_SIG: u8 = 0x11;
	pub const EVENT_MAP: u8 = 0x12;
	pub const EVENT_PTR: u8 = 0x13;
	pub const EVENT: u8 = 0x14;
	pub const PROPERTY_MAP: u8 = 0x15;
	pub const PROPERTY_PTR: u8 = 0x16;
	pub const PROPERTY: u8 = 0x17;
	pub const METHOD_SEMANTICS: u8 = 0x18;
	pub const METHOD_IMPL: u8 = 0x19;
	pub const MODULE_REF: u8 = 0x1a;
	pub const TYPE_SPEC: u8 = 0x1b;
	pub const IMPL_MAP: u8 = 0x1c;
	pub const FIELD_RVA: u8 = 0x1d;
	pub const ENC_LOG: u8 = 0x1e;
	pub const ENC_MAP: u8 = 0x1f;
	pub const ASSEMBLY: u8 = 0x20;
	pub const ASSEMBLY_PROCESSOR: u8 = 0x21;
	pub const ASSEMBLY_OS: u8 = 0x22;
	pub const ASSEMBLY_REF: u8 = 0x23;
	pub const ASSEMBLY_REF_PROCESSOR: u8 = 0x24;
	pub const ASSEMBLY_REF_OS: u8 = 0x25;
	pub const FILE: u8 = 0x26;
	pub const EXPORTED_TYPE: u8 = 0x27;
	pub const MANIFEST_RESOURCE: u8 = 0x28;
	pub const NESTED_CLASS: u8 = 0x29;
	pub const GENERIC_PARAM: u8 = 0x2a;
	pub const METHOD_SPEC: u8 = 0x2b;
	pub const GENERIC_PARAM_CONSTRAINT: u8 = 0x2c;
	// pseudo table of user string tokens (ldstr)
	pub const STRING: u8 = 0x70;
}

use table as t;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Coded {
	TypeDefOrRef,
	HasConstant,
	HasCustomAttribute,
	HasFieldMarshal,
	HasDeclSecurity,
	MemberRefParent,
	HasSemantics,
	MethodDefOrRef,
	MemberForwarded,
	Implementation,
	CustomAttributeType,
	ResolutionScope,
	TypeOrMethodDef,
}

// 0xff marks tag values the spec leaves unused
const NONE: u8 = 0xff;

impl Coded {
	pub fn def(self) -> (u32, &'static [u8]) {
		match self {
			Coded::TypeDefOrRef => (2, &[t::TYPE_DEF, t::TYPE_REF, t::TYPE_SPEC]),
			Coded::HasConstant => (2, &[t::FIELD, t::PARAM, t::PROPERTY]),
			Coded::HasCustomAttribute => (
				5,
				&[
					t::METHOD_DEF,
					t::FIELD,
					t::TYPE_REF,
					t::TYPE_DEF,
					t::PARAM,
					t::INTERFACE_IMPL,
					t::MEMBER_REF,
					t::MODULE,
					t::DECL_SECURITY,
					t::PROPERTY,
					t::EVENT,
					t::STAND_ALONE_SIG,
					t::MODULE_REF,
					t::TYPE_SPEC,
					t::ASSEMBLY,
					t::ASSEMBLY_REF,
					t::FILE,
					t::EXPORTED_TYPE,
					t::MANIFEST_RESOURCE,
					t::GENERIC_PARAM,
					t::GENERIC_PARAM_CONSTRAINT,
					t::METHOD_SPEC,
				],
			),
			Coded::HasFieldMarshal => (1, &[t::FIELD, t::PARAM]),
			Coded::HasDeclSecurity => (2, &[t::TYPE_DEF, t::METHOD_DEF, t::ASSEMBLY]),
			Coded::MemberRefParent => (3, &[t::TYPE_DEF, t::TYPE_REF, t::MODULE_REF, t::METHOD_DEF, t::TYPE_SPEC]),
			Coded::HasSemantics => (1, &[t::EVENT, t::PROPERTY]),
			Coded::MethodDefOrRef => (1, &[t::METHOD_DEF, t::MEMBER_REF]),
			Coded::MemberForwarded => (1, &[t::FIELD, t::METHOD_DEF]),
			Coded::Implementation => (2, &[t::FILE, t::ASSEMBLY_REF, t::EXPORTED_TYPE]),
			Coded::CustomAttributeType => (3, &[NONE, NONE, t::METHOD_DEF, t::MEMBER_REF, NONE]),
			Coded::ResolutionScope => (2, &[t::MODULE, t::MODULE_REF, t::ASSEMBLY_REF, t::TYPE_REF]),
			Coded::TypeOrMethodDef => (1, &[t::TYPE_DEF, t::METHOD_DEF]),
		}
	}
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Col {
	U16,
	U32,
	Str,
	Guid,
	Blob,
	Table(u8),
	Cd(Coded),
}

use Col::*;

// column layout of every table (II.22), in on-disk order
pub fn schema(table: u8) -> Option<&'static [Col]> {
	use Coded as C;
	Some(match table {
		t::MODULE => &[U16, Str, Guid, Guid, Guid],
		t::TYPE_REF => &[Cd(C::ResolutionScope), Str, Str],
		t::TYPE_DEF => &[U32, Str, Str, Cd(C::TypeDefOrRef), Table(t::FIELD), Table(t::METHOD_DEF)],
		t::FIELD_PTR => &[Table(t::FIELD)],
		t::FIELD => &[U16, Str, Blob],
		t::METHOD_PTR => &[Table(t::METHOD_DEF)],
		t::METHOD_DEF => &[U32, U16, U16, Str, Blob, Table(t::PARAM)],
		t::PARAM_PTR => &[Table(t::PARAM)],
		t::PARAM => &[U16, U16, Str],
		t::INTERFACE_IMPL => &[Table(t::TYPE_DEF), Cd(C::TypeDefOrRef)],
		t::MEMBER_REF => &[Cd(C::MemberRefParent), Str, Blob],
		t::CONSTANT => &[U16, Cd(C::HasConstant), Blob],
		t::CUSTOM_ATTRIBUTE => &[Cd(C::HasCustomAttribute), Cd(C::CustomAttributeType), Blob],
		t::FIELD_MARSHAL => &[Cd(C::HasFieldMarshal), Blob],
		t::DECL_SECURITY => &[U16, Cd(C::HasDeclSecurity), Blob],
		t::CLASS_LAYOUT => &[U16, U32, Table(t::TYPE_DEF)],
		t::FIELD_LAYOUT => &[U32, Table(t::FIELD)],
		t::STAND_ALONE_SIG => &[Blob],
		t::EVENT_MAP => &[Table(t::TYPE_DEF), Table(t::EVENT)],
		t::EVENT_PTR => &[Table(t::EVENT)],
		t::EVENT => &[U16, Str, Cd(C::TypeDefOrRef)],
		t::PROPERTY_MAP => &[Table(t::TYPE_DEF), Table(t::PROPERTY)],
		t::PROPERTY_PTR => &[Table(t::PROPERTY)],
		t::PROPERTY => &[U16, Str, Blob],
		t::METHOD_SEMANTICS => &[U16, Table(t::METHOD_DEF), Cd(C::HasSemantics)],
		t::METHOD_IMPL => &[Table(t::TYPE_DEF), Cd(C::MethodDefOrRef), Cd(C::MethodDefOrRef)],
		t::MODULE_REF => &[Str],
		t::TYPE_SPEC => &[Blob],
		t::IMPL_MAP => &[U16, Cd(C::MemberForwarded), Str, Table(t::MODULE_REF)],
		t::FIELD_RVA => &[U32, Table(t::FIELD)],
		t::ENC_LOG => &[U32, U32],
		t::ENC_MAP => &[U32],
		t::ASSEMBLY => &[U32, U16, U16, U16, U16, U32, Blob, Str, Str],
		t::ASSEMBLY_PROCESSOR => &[U32],
		t::ASSEMBLY_OS => &[U32, U32, U32],
		t::ASSEMBLY_REF => &[U16, U16, U16, U16, U32, Blob, Str, Str, Blob],
		t::ASSEMBLY_REF_PROCESSOR => &[U32, Table(t::ASSEMBLY_REF)],
		t::ASSEMBLY_REF_OS => &[U32, U32, U32, Table(t::ASSEMBLY_REF)],
		t::FILE => &[U32, Str, Blob],
		t::EXPORTED_TYPE => &[U32, U32, Str, Str, Cd(C::Implementation)],
		t::MANIFEST_RESOURCE => &[U32, U32, Str, Cd(C::Implementation)],
		t::NESTED_CLASS => &[Table(t::TYPE_DEF), Table(t::TYPE_DEF)],
		t::GENERIC_PARAM => &[U16, U16, Cd(C::TypeOrMethodDef), Str],
		t::METHOD_SPEC => &[Cd(C::MethodDefOrRef), Blob],
		t::GENERIC_PARAM_CONSTRAINT => &[Table(t::GENERIC_PARAM), Cd(C::TypeDefOrRef)],
		_ => return None,
	})
}

// column indexes used by the runtime
pub mod col {
	pub const TYPEREF_SCOPE: usize = 0;
	pub const TYPEREF_NAME: usize = 1;
	pub const TYPEREF_NAMESPACE: usize = 2;
	pub const TYPEDEF_FLAGS: usize = 0;
	pub const TYPEDEF_NAME: usize = 1;
	pub const TYPEDEF_NAMESPACE: usize = 2;
	pub const TYPEDEF_EXTENDS: usize = 3;
	pub const TYPEDEF_FIELDS: usize = 4;
	pub const TYPEDEF_METHODS: usize = 5;
	pub const FIELD_FLAGS: usize = 0;
	pub const FIELD_NAME: usize = 1;
	pub const FIELD_SIG: usize = 2;
	pub const METHOD_RVA: usize = 0;
	pub const METHOD_IMPLFLAGS: usize = 1;
	pub const METHOD_FLAGS: usize = 2;
	pub const METHOD_NAME: usize = 3;
	pub const METHOD_SIG: usize = 4;
	pub const IFACE_CLASS: usize = 0;
	pub const IFACE_IFACE: usize = 1;
	pub const MEMBERREF_PARENT: usize = 0;
	pub const MEMBERREF_NAME: usize = 1;
	pub const MEMBERREF_SIG: usize = 2;
	pub const CONSTANT_TYPE: usize = 0;
	pub const CONSTANT_PARENT: usize = 1;
	pub const CONSTANT_VALUE: usize = 2;
	pub const CA_PARENT: usize = 0;
	pub const CA_TYPE: usize = 1;
	pub const STANDALONE_SIG: usize = 0;
	pub const METHODIMPL_CLASS: usize = 0;
	pub const METHODIMPL_BODY: usize = 1;
	pub const METHODIMPL_DECL: usize = 2;
	pub const MODULEREF_NAME: usize = 0;
	pub const TYPESPEC_SIG: usize = 0;
	pub const IMPLMAP_FLAGS: usize = 0;
	pub const IMPLMAP_MEMBER: usize = 1;
	pub const IMPLMAP_NAME: usize = 2;
	pub const IMPLMAP_SCOPE: usize = 3;
	pub const FIELDRVA_RVA: usize = 0;
	pub const FIELDRVA_FIELD: usize = 1;
	pub const ASSEMBLY_MAJOR: usize = 1;
	pub const ASSEMBLY_NAME: usize = 7;
	pub const ASSEMBLYREF_MAJOR: usize = 0;
	pub const ASSEMBLYREF_NAME: usize = 6;
	pub const MODULE_NAME: usize = 1;
	pub const NESTED_NESTED: usize = 0;
	pub const NESTED_ENCLOSING: usize = 1;
	pub const GENERICPARAM_OWNER: usize = 2;
	pub const METHODSPEC_METHOD: usize = 0;
	pub const METHODSPEC_INST: usize = 1;
}

#[derive(Debug, Clone)]
pub struct MdError(pub String);

impl std::fmt::Display for MdError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.write_str(&self.0)
	}
}

fn err<T>(msg: impl Into<String>) -> Result<T, MdError> {
	Err(MdError(msg.into()))
}

#[inline]
fn rd16(b: &[u8], o: usize) -> u16 {
	if o + 2 > b.len() {
		return 0;
	}
	u16::from_le_bytes([b[o], b[o + 1]])
}

#[inline]
fn rd32(b: &[u8], o: usize) -> u32 {
	if o + 4 > b.len() {
		return 0;
	}
	u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

#[derive(Clone, Copy, Debug)]
struct Section {
	va: u32,
	// bytes of the section backed by file data (the rest reads as zero)
	len: u32,
	raw: u32,
}

// a PE image: offsets resolve RVAs through the section table, or equal them when mapped
pub struct PeView {
	data: Box<[u8]>,
	mapped: bool,
	sections: Vec<Section>,
	size_of_headers: u32,
	dd_base: usize,
	dd_count: u32,
	pub is_pe32_plus: bool,
}

struct PeHeader {
	opt: usize,
	is_pe32_plus: bool,
	num_sections: usize,
	opt_size: usize,
}

fn pe_header(b: &[u8]) -> Option<PeHeader> {
	if b.len() < 0x40 || b[0] != 0x4d || b[1] != 0x5a {
		return None;
	}
	let pe = rd32(b, 0x3c) as usize;
	if pe + 0x18 > b.len() || rd32(b, pe) != 0x4550 {
		return None;
	}
	let num_sections = rd16(b, pe + 6) as usize;
	let opt_size = rd16(b, pe + 20) as usize;
	let opt = pe + 24;
	let magic = rd16(b, opt);
	Some(PeHeader { opt, is_pe32_plus: magic == 0x20b, num_sections, opt_size })
}

impl PeView {
	// raw PE file bytes; sections are resolved on access, nothing is copied
	pub fn from_file(data: Vec<u8>) -> Result<PeView, MdError> {
		let Some(h) = pe_header(&data) else { return err("not a PE image") };
		let size_of_headers = rd32(&data, h.opt + 60);
		let sec_base = h.opt + h.opt_size;
		let mut sections = Vec::with_capacity(h.num_sections);
		for i in 0..h.num_sections {
			let s = sec_base + i * 40;
			let vsize = rd32(&data, s + 8);
			let va = rd32(&data, s + 12);
			let raw_size = rd32(&data, s + 16);
			let raw_ptr = rd32(&data, s + 20);
			let vs = if vsize == 0 { raw_size } else { vsize };
			let avail = (data.len() as u64).saturating_sub(raw_ptr as u64) as u32;
			let len = raw_size.min(vs).min(avail);
			sections.push(Section { va, len, raw: raw_ptr });
		}
		Ok(Self::finish(data.into_boxed_slice(), false, sections, size_of_headers, &h))
	}

	// an image already laid out at its RVAs (a copy of guest memory from the load base)
	pub fn from_mapped(data: Vec<u8>) -> Result<PeView, MdError> {
		let Some(h) = pe_header(&data) else { return err("not a mapped PE image") };
		let size_of_headers = rd32(&data, h.opt + 60);
		Ok(Self::finish(data.into_boxed_slice(), true, Vec::new(), size_of_headers, &h))
	}

	fn finish(data: Box<[u8]>, mapped: bool, sections: Vec<Section>, size_of_headers: u32, h: &PeHeader) -> PeView {
		let dd_base = h.opt + if h.is_pe32_plus { 112 } else { 96 };
		let dd_count = rd32(&data, h.opt + if h.is_pe32_plus { 108 } else { 92 });
		PeView { data, mapped, sections, size_of_headers, dd_base, dd_count, is_pe32_plus: h.is_pe32_plus }
	}

	pub fn bytes(&self) -> &[u8] {
		&self.data
	}

	pub fn data_directory(&self, index: u32) -> (u32, u32) {
		if index >= self.dd_count {
			return (0, 0);
		}
		let off = self.dd_base + index as usize * 8;
		if off + 8 > self.data.len() {
			return (0, 0);
		}
		(rd32(&self.data, off), rd32(&self.data, off + 4))
	}

	// file offset of an RVA and how many contiguous bytes are readable from there
	pub fn rva_to_off(&self, rva: u32) -> Option<(usize, usize)> {
		let n = self.data.len();
		if self.mapped {
			let o = rva as usize;
			return if o < n { Some((o, n - o)) } else { None };
		}
		for s in &self.sections {
			if rva >= s.va && rva - s.va < s.len {
				let o = (s.raw + (rva - s.va)) as usize;
				return Some((o, (s.len - (rva - s.va)) as usize));
			}
		}
		if rva < self.size_of_headers && (rva as usize) < n {
			return Some((rva as usize, (self.size_of_headers as usize).min(n) - rva as usize));
		}
		None
	}

	pub fn slice_rva(&self, rva: u32, len: usize) -> Option<&[u8]> {
		let (o, avail) = self.rva_to_off(rva)?;
		if len > avail {
			return None;
		}
		Some(&self.data[o..o + len])
	}

	// true when the bytes carry a CLI header (data directory 14)
	pub fn is_managed(&self) -> bool {
		let (rva, size) = self.data_directory(14);
		rva != 0 && size >= 72
	}
}

pub fn is_managed_pe(bytes: &[u8]) -> bool {
	let Some(h) = pe_header(bytes) else { return false };
	let dd_base = h.opt + if h.is_pe32_plus { 112 } else { 96 };
	let count = rd32(bytes, h.opt + if h.is_pe32_plus { 108 } else { 92 });
	if count <= 14 {
		return false;
	}
	let off = dd_base + 14 * 8;
	rd32(bytes, off) != 0 && rd32(bytes, off + 4) >= 72
}

#[derive(Clone, Copy, Debug, Default)]
pub struct CliHeader {
	pub major_runtime_version: u16,
	pub minor_runtime_version: u16,
	pub metadata_rva: u32,
	pub metadata_size: u32,
	pub flags: u32,
	pub entry_point_token: u32,
	pub resources_rva: u32,
	pub resources_size: u32,
}

pub fn read_cli_header(view: &PeView) -> Option<CliHeader> {
	let (rva, _) = view.data_directory(14);
	if rva == 0 {
		return None;
	}
	let b = view.slice_rva(rva, 72)?;
	Some(CliHeader {
		major_runtime_version: rd16(b, 4),
		minor_runtime_version: rd16(b, 6),
		metadata_rva: rd32(b, 8),
		metadata_size: rd32(b, 12),
		flags: rd32(b, 16),
		entry_point_token: rd32(b, 20),
		resources_rva: rd32(b, 24),
		resources_size: rd32(b, 28),
	})
}

// compressed integer reader over a blob (II.23.2)
pub struct BlobReader<'a> {
	pub b: &'a [u8],
	pub pos: usize,
}

impl<'a> BlobReader<'a> {
	pub fn new(b: &'a [u8]) -> Self {
		BlobReader { b, pos: 0 }
	}

	pub fn done(&self) -> bool {
		self.pos >= self.b.len()
	}

	pub fn u8(&mut self) -> Result<u8, MdError> {
		if self.pos >= self.b.len() {
			return err("blob overrun");
		}
		let v = self.b[self.pos];
		self.pos += 1;
		Ok(v)
	}

	pub fn peek(&self) -> i32 {
		if self.pos < self.b.len() { self.b[self.pos] as i32 } else { -1 }
	}

	pub fn u16(&mut self) -> u16 {
		let v = rd16(self.b, self.pos);
		self.pos += 2;
		v
	}

	pub fn u32(&mut self) -> u32 {
		let v = rd32(self.b, self.pos);
		self.pos += 4;
		v
	}

	pub fn u64(&mut self) -> u64 {
		let lo = self.u32() as u64;
		let hi = self.u32() as u64;
		(hi << 32) | lo
	}

	pub fn f32(&mut self) -> f32 {
		f32::from_bits(self.u32())
	}

	pub fn f64(&mut self) -> f64 {
		f64::from_bits(self.u64())
	}

	pub fn compressed(&mut self) -> Result<u32, MdError> {
		let b0 = self.u8()? as u32;
		if b0 & 0x80 == 0 {
			return Ok(b0);
		}
		if b0 & 0xc0 == 0x80 {
			return Ok(((b0 & 0x3f) << 8) | self.u8()? as u32);
		}
		let b1 = self.u8()? as u32;
		let b2 = self.u8()? as u32;
		let b3 = self.u8()? as u32;
		Ok(((b0 & 0x1f) << 24) | (b1 << 16) | (b2 << 8) | b3)
	}

	pub fn compressed_signed(&mut self) -> Result<i32, MdError> {
		let b0 = self.peek();
		let raw = self.compressed()?;
		let bits = if b0 & 0x80 == 0 {
			7
		} else if b0 & 0xc0 == 0x80 {
			14
		} else {
			29
		};
		let negative = raw & 1 != 0;
		let value = (raw >> 1) as i32;
		if !negative {
			return Ok(value);
		}
		Ok(value - (1 << (bits - 1)))
	}
}

// element types (II.23.1.16)
pub mod et {
	pub const END: u8 = 0x00;
	pub const VOID: u8 = 0x01;
	pub const BOOLEAN: u8 = 0x02;
	pub const CHAR: u8 = 0x03;
	pub const I1: u8 = 0x04;
	pub const U1: u8 = 0x05;
	pub const I2: u8 = 0x06;
	pub const U2: u8 = 0x07;
	pub const I4: u8 = 0x08;
	pub const U4: u8 = 0x09;
	pub const I8: u8 = 0x0a;
	pub const U8: u8 = 0x0b;
	pub const R4: u8 = 0x0c;
	pub const R8: u8 = 0x0d;
	pub const STRING: u8 = 0x0e;
	pub const PTR: u8 = 0x0f;
	pub const BYREF: u8 = 0x10;
	pub const VALUETYPE: u8 = 0x11;
	pub const CLASS: u8 = 0x12;
	pub const VAR: u8 = 0x13;
	pub const ARRAY: u8 = 0x14;
	pub const GENERICINST: u8 = 0x15;
	pub const TYPEDBYREF: u8 = 0x16;
	pub const I: u8 = 0x18;
	pub const U: u8 = 0x19;
	pub const FNPTR: u8 = 0x1b;
	pub const OBJECT: u8 = 0x1c;
	pub const SZARRAY: u8 = 0x1d;
	pub const MVAR: u8 = 0x1e;
	pub const CMOD_REQD: u8 = 0x1f;
	pub const CMOD_OPT: u8 = 0x20;
	pub const INTERNAL: u8 = 0x21;
	pub const SENTINEL: u8 = 0x41;
	pub const PINNED: u8 = 0x45;
}

#[derive(Clone, Debug, PartialEq)]
pub enum TypeSig {
	Prim(u8),
	Class(u32),
	ValueType(u32),
	Var(u32),
	MVar(u32),
	SzArray(Box<TypeSig>),
	Array { elem: Box<TypeSig>, rank: u32, sizes: Vec<u32>, lobounds: Vec<i32> },
	Ptr(Box<TypeSig>),
	ByRef(Box<TypeSig>),
	GenericInst { value_type: bool, tok: u32, args: Vec<TypeSig> },
	FnPtr(Box<MethodSig>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct MethodSig {
	pub has_this: bool,
	pub explicit_this: bool,
	pub call_conv: u8,
	pub generic_param_count: u32,
	pub ret: TypeSig,
	pub params: Vec<TypeSig>,
	pub vararg_start: i32,
}

pub mod callconv {
	pub const FIELD: u8 = 0x6;
	pub const LOCAL_SIG: u8 = 0x7;
	pub const GENERICINST: u8 = 0xa;
	pub const GENERIC: u8 = 0x10;
	pub const HASTHIS: u8 = 0x20;
	pub const EXPLICITTHIS: u8 = 0x40;
}

// TypeDefOrRefOrSpecEncoded value to a full metadata token
pub fn decode_type_def_or_ref_encoded(v: u32) -> u32 {
	let tag = v & 3;
	let idx = v >> 2;
	let table = match tag {
		0 => t::TYPE_DEF,
		1 => t::TYPE_REF,
		_ => t::TYPE_SPEC,
	};
	((table as u32) << 24) | idx
}

pub fn read_type_sig(r: &mut BlobReader) -> Result<TypeSig, MdError> {
	loop {
		let e = r.u8()?;
		match e {
			et::CMOD_OPT | et::CMOD_REQD => {
				r.compressed()?;
				continue;
			}
			et::PINNED | et::SENTINEL => continue,
			et::VOID | et::BOOLEAN | et::CHAR | et::I1 | et::U1 | et::I2 | et::U2 | et::I4 | et::U4 | et::I8 | et::U8 | et::R4 | et::R8 | et::STRING | et::I | et::U | et::OBJECT | et::TYPEDBYREF => return Ok(TypeSig::Prim(e)),
			et::PTR => return Ok(TypeSig::Ptr(Box::new(read_type_sig(r)?))),
			et::BYREF => return Ok(TypeSig::ByRef(Box::new(read_type_sig(r)?))),
			et::VALUETYPE => return Ok(TypeSig::ValueType(decode_type_def_or_ref_encoded(r.compressed()?))),
			et::CLASS => return Ok(TypeSig::Class(decode_type_def_or_ref_encoded(r.compressed()?))),
			et::VAR => return Ok(TypeSig::Var(r.compressed()?)),
			et::MVAR => return Ok(TypeSig::MVar(r.compressed()?)),
			et::SZARRAY => return Ok(TypeSig::SzArray(Box::new(read_type_sig(r)?))),
			et::ARRAY => {
				let elem = read_type_sig(r)?;
				let rank = r.compressed()?;
				let nsizes = r.compressed()?;
				let mut sizes = Vec::new();
				for _ in 0..nsizes {
					sizes.push(r.compressed()?);
				}
				let nlo = r.compressed()?;
				let mut lobounds = Vec::new();
				for _ in 0..nlo {
					lobounds.push(r.compressed_signed()?);
				}
				return Ok(TypeSig::Array { elem: Box::new(elem), rank, sizes, lobounds });
			}
			et::GENERICINST => {
				let kind = r.u8()?;
				let tok = decode_type_def_or_ref_encoded(r.compressed()?);
				let n = r.compressed()?;
				let mut args = Vec::with_capacity(n as usize);
				for _ in 0..n {
					args.push(read_type_sig(r)?);
				}
				return Ok(TypeSig::GenericInst { value_type: kind == et::VALUETYPE, tok, args });
			}
			et::FNPTR => return Ok(TypeSig::FnPtr(Box::new(read_method_sig_from(r)?))),
			et::INTERNAL => {
				r.u32();
				return Ok(TypeSig::Prim(et::I));
			}
			_ => return err(format!("bad element type 0x{e:x} in signature")),
		}
	}
}

fn read_method_sig_from(r: &mut BlobReader) -> Result<MethodSig, MdError> {
	let conv = r.u8()?;
	let has_this = conv & callconv::HASTHIS != 0;
	let explicit_this = conv & callconv::EXPLICITTHIS != 0;
	let mut generic_param_count = 0;
	if conv & callconv::GENERIC != 0 {
		generic_param_count = r.compressed()?;
	}
	let count = r.compressed()?;
	let ret = read_type_sig(r)?;
	let mut params = Vec::with_capacity(count as usize);
	let mut vararg_start = -1;
	for i in 0..count {
		if r.peek() == et::SENTINEL as i32 {
			r.u8()?;
			vararg_start = i as i32;
		}
		params.push(read_type_sig(r)?);
	}
	Ok(MethodSig { has_this, explicit_this, call_conv: conv & 0x0f, generic_param_count, ret, params, vararg_start })
}

pub fn read_method_sig(blob: &[u8]) -> Result<MethodSig, MdError> {
	read_method_sig_from(&mut BlobReader::new(blob))
}

pub fn read_field_sig(blob: &[u8]) -> Result<TypeSig, MdError> {
	let mut r = BlobReader::new(blob);
	let conv = r.u8()?;
	if conv & 0x0f != callconv::FIELD {
		return err("not a field signature");
	}
	read_type_sig(&mut r)
}

pub fn read_locals_sig(blob: &[u8]) -> Result<Vec<TypeSig>, MdError> {
	let mut r = BlobReader::new(blob);
	let conv = r.u8()?;
	if conv != callconv::LOCAL_SIG {
		return err("not a locals signature");
	}
	let n = r.compressed()?;
	let mut out = Vec::with_capacity(n as usize);
	for _ in 0..n {
		out.push(read_type_sig(&mut r)?);
	}
	Ok(out)
}

pub fn read_method_spec_sig(blob: &[u8]) -> Result<Vec<TypeSig>, MdError> {
	let mut r = BlobReader::new(blob);
	let conv = r.u8()?;
	if conv != callconv::GENERICINST {
		return err("not a method spec signature");
	}
	let n = r.compressed()?;
	let mut out = Vec::with_capacity(n as usize);
	for _ in 0..n {
		out.push(read_type_sig(&mut r)?);
	}
	Ok(out)
}

pub mod eh {
	pub const EXCEPTION: u32 = 0;
	pub const FILTER: u32 = 1;
	pub const FINALLY: u32 = 2;
	pub const FAULT: u32 = 4;
}

#[derive(Clone, Copy, Debug)]
pub struct ExceptionClause {
	pub flags: u32,
	pub try_offset: u32,
	pub try_length: u32,
	pub handler_offset: u32,
	pub handler_length: u32,
	pub class_token: u32,
	pub filter_offset: u32,
}

pub struct MethodBody<'a> {
	pub max_stack: u16,
	pub init_locals: bool,
	pub local_var_sig_tok: u32,
	pub code: &'a [u8],
	pub clauses: Vec<ExceptionClause>,
}

#[derive(Clone, Copy)]
struct TableInfo {
	off: usize,
	rows: u32,
	row_size: u32,
	// column byte offsets and widths (2 or 4)
	col_off: [u8; 9],
	col_w: [u8; 9],
	coded: [Option<Coded>; 9],
	ncols: u8,
}

pub struct Metadata {
	pub view: PeView,
	pub cli: CliHeader,
	pub version: String,
	strings: (usize, usize),
	blobs: (usize, usize),
	us: (usize, usize),
	guids: (usize, usize),
	tables: [TableInfo; 64],
	string_cache: RefCell<FxHashMap<u32, Rc<str>>>,
	sorted_index: RefCell<FxHashMap<(u8, u8), Rc<FxHashMap<u32, Vec<u32>>>>>,
}

impl Metadata {
	pub fn new(view: PeView) -> Result<Metadata, MdError> {
		let Some(cli) = read_cli_header(&view) else { return err("image has no CLI header") };
		let Some((root, avail)) = view.rva_to_off(cli.metadata_rva) else { return err("metadata RVA is outside the image") };
		let b = view.bytes();
		let mut end = root + avail.min(cli.metadata_size.max(16) as usize);
		if end > b.len() {
			end = b.len();
		}
		if rd32(b, root) != 0x424a5342 {
			return err("bad metadata signature");
		}
		let ver_len = rd32(b, root + 12) as usize;
		let vstart = root + 16;
		let vend = (vstart + ver_len).min(b.len());
		let version = String::from_utf8_lossy(&b[vstart..vend]).trim_end_matches('\0').to_string();
		let mut p = vend + 2;
		let n_streams = rd16(b, p) as usize;
		p += 2;
		let mut strings = (0, 0);
		let mut blobs = (0, 0);
		let mut us = (0, 0);
		let mut guids = (0, 0);
		let mut tables_stream = None;
		for _ in 0..n_streams {
			let offset = rd32(b, p) as usize;
			let size = rd32(b, p + 4) as usize;
			p += 8;
			let name_start = p;
			while p < b.len() && b[p] != 0 {
				p += 1;
			}
			let name = &b[name_start..p.min(b.len())];
			p += 1;
			p = (p + 3) & !3;
			let s = root + offset;
			let range = if s + size <= b.len() { (s, size) } else { (s.min(b.len()), b.len().saturating_sub(s)) };
			match name {
				b"#Strings" => strings = range,
				b"#Blob" => blobs = range,
				b"#US" => us = range,
				b"#GUID" => guids = range,
				b"#~" | b"#-" => {
					if tables_stream.is_none() {
						tables_stream = Some(range)
					}
				}
				_ => {}
			}
		}
		let _ = end;
		let Some(ts) = tables_stream else { return err("metadata has no table stream") };
		let empty = TableInfo { off: 0, rows: 0, row_size: 0, col_off: [0; 9], col_w: [0; 9], coded: [None; 9], ncols: 0 };
		let mut md = Metadata {
			view: PeView { data: Box::new([]), mapped: true, sections: Vec::new(), size_of_headers: 0, dd_base: 0, dd_count: 0, is_pe32_plus: false },
			cli,
			version,
			strings,
			blobs,
			us,
			guids,
			tables: [empty; 64],
			string_cache: RefCell::new(FxHashMap::default()),
			sorted_index: RefCell::new(FxHashMap::default()),
		};
		md.read_tables(view.bytes(), ts)?;
		md.view = view;
		Ok(md)
	}

	fn read_tables(&mut self, b: &[u8], (start, size): (usize, usize)) -> Result<(), MdError> {
		let tb = &b[start..start + size];
		let heap_sizes = *tb.get(6).unwrap_or(&0);
		let valid = u64::from(rd32(tb, 8)) | (u64::from(rd32(tb, 12)) << 32);
		let mut p = 24;
		let mut rows = [0u32; 64];
		for (i, r) in rows.iter_mut().enumerate() {
			if (valid >> i) & 1 != 0 {
				*r = rd32(tb, p);
				p += 4;
			}
		}
		// EnC "extra data" dword in uncompressed streams
		if heap_sizes & 0x40 != 0 {
			p += 4;
		}
		let str_w = if heap_sizes & 1 != 0 { 4 } else { 2 };
		let guid_w = if heap_sizes & 2 != 0 { 4 } else { 2 };
		let blob_w = if heap_sizes & 4 != 0 { 4 } else { 2 };
		let width = |c: Col| -> u8 {
			match c {
				U16 => 2,
				U32 => 4,
				Str => str_w,
				Guid => guid_w,
				Blob => blob_w,
				Table(tid) => {
					if rows[tid as usize] < 0x10000 {
						2
					} else {
						4
					}
				}
				Cd(cd) => {
					let (bits, tables) = cd.def();
					let mut max = 0;
					for &tid in tables {
						if tid != NONE {
							max = max.max(rows[tid as usize]);
						}
					}
					if max < (1 << (16 - bits)) { 2 } else { 4 }
				}
			}
		};
		let mut off = start + p;
		for tid in 0..64u8 {
			if (valid >> tid) & 1 == 0 {
				continue;
			}
			let Some(sch) = schema(tid) else { return err(format!("unknown metadata table 0x{tid:x}")) };
			let mut info = TableInfo { off, rows: rows[tid as usize], row_size: 0, col_off: [0; 9], col_w: [0; 9], coded: [None; 9], ncols: sch.len() as u8 };
			let mut o = 0u8;
			for (c, &kind) in sch.iter().enumerate() {
				let w = width(kind);
				info.col_off[c] = o;
				info.col_w[c] = w;
				if let Cd(cd) = kind {
					info.coded[c] = Some(cd);
				}
				o += w;
			}
			info.row_size = o as u32;
			off += info.row_size as usize * info.rows as usize;
			self.tables[tid as usize] = info;
		}
		if off > b.len() {
			return err("metadata tables run past the end of the image");
		}
		Ok(())
	}

	#[inline]
	pub fn count(&self, table: u8) -> u32 {
		self.tables[table as usize].rows
	}

	// raw column value; coded indexes come back as full tokens (table << 24 | row)
	#[inline]
	pub fn get(&self, table: u8, rid: u32, c: usize) -> u32 {
		let ti = &self.tables[table as usize];
		if rid == 0 || rid > ti.rows || c >= ti.ncols as usize {
			return 0;
		}
		let o = ti.off + (rid - 1) as usize * ti.row_size as usize + ti.col_off[c] as usize;
		let b = self.view.bytes();
		let v = if ti.col_w[c] == 2 { rd16(b, o) as u32 } else { rd32(b, o) };
		match ti.coded[c] {
			Some(cd) => decode_coded(cd, v),
			None => v,
		}
	}

	pub fn has_row(&self, table: u8, rid: u32) -> bool {
		rid >= 1 && rid <= self.tables[table as usize].rows
	}

	pub fn str(&self, idx: u32) -> Rc<str> {
		if idx == 0 {
			return Rc::from("");
		}
		if let Some(s) = self.string_cache.borrow().get(&idx) {
			return s.clone();
		}
		let b = self.view.bytes();
		let (s0, n) = self.strings;
		let start = s0 + idx as usize;
		let lim = s0 + n;
		let mut end = start;
		while end < lim && b[end] != 0 {
			end += 1;
		}
		let s: Rc<str> = if start < lim { Rc::from(String::from_utf8_lossy(&b[start..end]).as_ref()) } else { Rc::from("") };
		self.string_cache.borrow_mut().insert(idx, s.clone());
		s
	}

	pub fn blob(&self, idx: u32) -> &[u8] {
		let (s0, n) = self.blobs;
		if idx == 0 || idx as usize >= n {
			return &[];
		}
		let heap = &self.view.bytes()[s0..s0 + n];
		let mut r = BlobReader { b: heap, pos: idx as usize };
		let Ok(len) = r.compressed() else { return &[] };
		let e = (r.pos + len as usize).min(heap.len());
		&heap[r.pos..e]
	}

	pub fn user_string(&self, idx: u32) -> Vec<u16> {
		let (s0, n) = self.us;
		if idx as usize >= n {
			return Vec::new();
		}
		let heap = &self.view.bytes()[s0..s0 + n];
		let mut r = BlobReader { b: heap, pos: idx as usize };
		let Ok(len) = r.compressed() else { return Vec::new() };
		let nbytes = if len > 0 { (len - 1) as usize & !1 } else { 0 };
		let end = (r.pos + nbytes).min(heap.len());
		heap[r.pos..end].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect()
	}

	pub fn guid(&self, idx: u32) -> [u8; 16] {
		let mut out = [0u8; 16];
		if idx == 0 {
			return out;
		}
		let (s0, n) = self.guids;
		let o = (idx as usize - 1) * 16;
		if o + 16 <= n {
			out.copy_from_slice(&self.view.bytes()[s0 + o..s0 + o + 16]);
		}
		out
	}

	// [start, end) of a list column (TypeDef field/method lists, EventMap, PropertyMap)
	pub fn list_range(&self, table: u8, rid: u32, c: usize, target: u8) -> (u32, u32) {
		let start = self.get(table, rid, c);
		let end = if rid < self.count(table) { self.get(table, rid + 1, c) } else { self.count(target) + 1 };
		(start, end.max(start))
	}

	// rows of a table whose column equals a value (an index built once per column)
	pub fn rows_where(&self, table: u8, c: usize, value: u32) -> Vec<u32> {
		let key = (table, c as u8);
		let idx = {
			let cache = self.sorted_index.borrow();
			cache.get(&key).cloned()
		};
		let idx = match idx {
			Some(i) => i,
			None => {
				let mut m: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
				for rid in 1..=self.count(table) {
					m.entry(self.get(table, rid, c)).or_default().push(rid);
				}
				let m = Rc::new(m);
				self.sorted_index.borrow_mut().insert(key, m.clone());
				m
			}
		};
		idx.get(&value).cloned().unwrap_or_default()
	}

	pub fn method_body(&self, rva: u32) -> Result<MethodBody<'_>, MdError> {
		let Some((o, avail)) = self.view.rva_to_off(rva) else { return err(format!("method body RVA 0x{rva:x} is outside the image")) };
		let b = &self.view.bytes()[o..o + avail];
		let first = b[0];
		if first & 3 == 2 {
			let size = (first >> 2) as usize;
			let code = &b[1..(1 + size).min(b.len())];
			return Ok(MethodBody { max_stack: 8, init_locals: false, local_var_sig_tok: 0, code, clauses: Vec::new() });
		}
		let flags_size = rd16(b, 0);
		let flags = flags_size & 0x0fff;
		let header_size = ((flags_size >> 12) as usize) * 4;
		let max_stack = rd16(b, 2);
		let code_size = rd32(b, 4) as usize;
		let local_var_sig_tok = rd32(b, 8);
		let code_end = (header_size + code_size).min(b.len());
		let code = &b[header_size.min(code_end)..code_end];
		let mut clauses = Vec::new();
		if flags & 0x8 != 0 {
			let mut p = (header_size + code_size + 3) & !3;
			loop {
				if p >= b.len() {
					break;
				}
				let kind = b[p];
				let fat = kind & 0x40 != 0;
				let data_size = if fat { (b[p + 1] as usize) | ((b[p + 2] as usize) << 8) | ((b[p + 3] as usize) << 16) } else { b[p + 1] as usize };
				if kind & 0x1 != 0 {
					let n = if fat { data_size.saturating_sub(4) / 24 } else { data_size.saturating_sub(4) / 12 };
					let mut q = p + 4;
					for _ in 0..n {
						let (cflags, try_offset, try_length, handler_offset, handler_length, extra);
						if fat {
							cflags = rd32(b, q);
							try_offset = rd32(b, q + 4);
							try_length = rd32(b, q + 8);
							handler_offset = rd32(b, q + 12);
							handler_length = rd32(b, q + 16);
							extra = rd32(b, q + 20);
							q += 24;
						} else {
							cflags = rd16(b, q) as u32;
							try_offset = rd16(b, q + 2) as u32;
							try_length = b[q + 4] as u32;
							handler_offset = rd16(b, q + 5) as u32;
							handler_length = b[q + 7] as u32;
							extra = rd32(b, q + 8);
							q += 12;
						}
						let filter = cflags == eh::FILTER;
						clauses.push(ExceptionClause {
							flags: cflags,
							try_offset,
							try_length,
							handler_offset,
							handler_length,
							class_token: if filter { 0 } else { extra },
							filter_offset: if filter { extra } else { 0 },
						});
					}
				}
				if kind & 0x80 == 0 {
					break;
				}
				p = (p + data_size + 3) & !3;
			}
		}
		Ok(MethodBody { max_stack, init_locals: flags & 0x10 != 0, local_var_sig_tok, code, clauses })
	}

	// raw bytes at an RVA (FieldRVA initial data for RuntimeHelpers.InitializeArray)
	pub fn rva_bytes(&self, rva: u32, size: usize) -> &[u8] {
		self.view.slice_rva(rva, size).unwrap_or(&[])
	}

	// managed resource blob by offset into the CLI resources directory
	pub fn resource_data(&self, offset: u32) -> Option<&[u8]> {
		if self.cli.resources_rva == 0 {
			return None;
		}
		let base = self.cli.resources_rva + offset;
		let len = rd32(self.view.slice_rva(base, 4)?, 0) as usize;
		self.view.slice_rva(base + 4, len)
	}
}

fn decode_coded(cd: Coded, v: u32) -> u32 {
	let (bits, tables) = cd.def();
	let tag = (v & ((1 << bits) - 1)) as usize;
	let idx = v >> bits;
	match tables.get(tag) {
		Some(&tid) if tid != NONE => ((tid as u32) << 24) | idx,
		_ => 0,
	}
}

#[inline]
pub fn token_table(tok: u32) -> u8 {
	(tok >> 24) as u8
}

#[inline]
pub fn token_rid(tok: u32) -> u32 {
	tok & 0xffffff
}

pub fn token(table: u8, rid: u32) -> u32 {
	((table as u32) << 24) | rid
}
