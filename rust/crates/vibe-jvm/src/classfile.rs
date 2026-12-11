// JVM class file parser for class versions 45 to 52 (Java 1.1 to Java 8). Method bytecode is
// not copied: a CodeAttribute keeps a range into the class bytes it was parsed from.

use std::fmt;
use std::ops::Range;
use std::sync::Arc;

pub const CLASS_MAGIC: u32 = 0xcafe_babe;

pub const ACC_PUBLIC: u16 = 0x0001;
pub const ACC_PRIVATE: u16 = 0x0002;
pub const ACC_PROTECTED: u16 = 0x0004;
pub const ACC_STATIC: u16 = 0x0008;
pub const ACC_FINAL: u16 = 0x0010;
pub const ACC_SUPER: u16 = 0x0020;
pub const ACC_SYNCHRONIZED: u16 = 0x0020;
pub const ACC_VOLATILE: u16 = 0x0040;
pub const ACC_BRIDGE: u16 = 0x0040;
pub const ACC_TRANSIENT: u16 = 0x0080;
pub const ACC_VARARGS: u16 = 0x0080;
pub const ACC_NATIVE: u16 = 0x0100;
pub const ACC_INTERFACE: u16 = 0x0200;
pub const ACC_ABSTRACT: u16 = 0x0400;
pub const ACC_STRICT: u16 = 0x0800;
pub const ACC_SYNTHETIC: u16 = 0x1000;
pub const ACC_ANNOTATION: u16 = 0x2000;
pub const ACC_ENUM: u16 = 0x4000;

pub mod tag {
	pub const UTF8: u8 = 1;
	pub const INTEGER: u8 = 3;
	pub const FLOAT: u8 = 4;
	pub const LONG: u8 = 5;
	pub const DOUBLE: u8 = 6;
	pub const CLASS: u8 = 7;
	pub const STRING: u8 = 8;
	pub const FIELDREF: u8 = 9;
	pub const METHODREF: u8 = 10;
	pub const INTERFACE_METHODREF: u8 = 11;
	pub const NAME_AND_TYPE: u8 = 12;
	pub const METHOD_HANDLE: u8 = 15;
	pub const METHOD_TYPE: u8 = 16;
	pub const INVOKE_DYNAMIC: u8 = 18;
}

pub mod handle_kind {
	pub const GET_FIELD: u8 = 1;
	pub const GET_STATIC: u8 = 2;
	pub const PUT_FIELD: u8 = 3;
	pub const PUT_STATIC: u8 = 4;
	pub const INVOKE_VIRTUAL: u8 = 5;
	pub const INVOKE_STATIC: u8 = 6;
	pub const INVOKE_SPECIAL: u8 = 7;
	pub const NEW_INVOKE_SPECIAL: u8 = 8;
	pub const INVOKE_INTERFACE: u8 = 9;
}

#[derive(Debug, Clone)]
pub enum Cp {
	Empty,
	Utf8(Arc<str>),
	Integer(i32),
	Float(f32),
	Long(i64),
	Double(f64),
	Class(u16),
	String(u16),
	Fieldref { class: u16, nat: u16 },
	Methodref { class: u16, nat: u16 },
	InterfaceMethodref { class: u16, nat: u16 },
	NameAndType { name: u16, desc: u16 },
	MethodHandle { kind: u8, reference: u16 },
	MethodType(u16),
	InvokeDynamic { bsm: u16, nat: u16 },
}

impl Cp {
	pub fn tag(&self) -> u8 {
		match self {
			Cp::Empty => 0,
			Cp::Utf8(_) => tag::UTF8,
			Cp::Integer(_) => tag::INTEGER,
			Cp::Float(_) => tag::FLOAT,
			Cp::Long(_) => tag::LONG,
			Cp::Double(_) => tag::DOUBLE,
			Cp::Class(_) => tag::CLASS,
			Cp::String(_) => tag::STRING,
			Cp::Fieldref { .. } => tag::FIELDREF,
			Cp::Methodref { .. } => tag::METHODREF,
			Cp::InterfaceMethodref { .. } => tag::INTERFACE_METHODREF,
			Cp::NameAndType { .. } => tag::NAME_AND_TYPE,
			Cp::MethodHandle { .. } => tag::METHOD_HANDLE,
			Cp::MethodType(_) => tag::METHOD_TYPE,
			Cp::InvokeDynamic { .. } => tag::INVOKE_DYNAMIC,
		}
	}
}

#[derive(Debug, Clone)]
pub struct ClassFormatError(pub String);

impl fmt::Display for ClassFormatError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.write_str(&self.0)
	}
}

impl std::error::Error for ClassFormatError {}

type Res<T> = Result<T, ClassFormatError>;

fn err<T>(msg: impl Into<String>) -> Res<T> {
	Err(ClassFormatError(msg.into()))
}

#[derive(Debug, Clone)]
pub struct ExceptionEntry {
	pub start_pc: u16,
	pub end_pc: u16,
	pub handler_pc: u16,
	pub catch_type_index: u16,
	pub catch_type: Option<Arc<str>>,
}

#[derive(Debug, Clone)]
pub struct CodeAttribute {
	pub max_stack: u16,
	pub max_locals: u16,
	pub code: Range<usize>,
	pub exception_table: Vec<ExceptionEntry>,
	pub line_numbers: Vec<(u16, u16)>,
}

#[derive(Debug, Clone)]
pub enum ElementValue {
	Const(Cp),
	ConstIndex(u16),
	Enum { type_name: Arc<str>, const_name: Arc<str> },
	Class(Arc<str>),
	Annotation(Annotation),
	Array(Vec<ElementValue>),
	Unknown,
}

#[derive(Debug, Clone)]
pub struct Annotation {
	pub type_name: Arc<str>,
	pub elements: Vec<(Arc<str>, ElementValue)>,
}

#[derive(Debug, Clone)]
pub struct FieldInfo {
	pub access_flags: u16,
	pub name: Arc<str>,
	pub descriptor: Arc<str>,
	pub signature: Option<Arc<str>>,
	pub constant_value_index: u16,
	pub annotations: Vec<Annotation>,
}

#[derive(Debug, Clone)]
pub struct MethodInfo {
	pub access_flags: u16,
	pub name: Arc<str>,
	pub descriptor: Arc<str>,
	pub signature: Option<Arc<str>>,
	pub code: Option<CodeAttribute>,
	pub exceptions: Vec<Arc<str>>,
	pub annotations: Vec<Annotation>,
}

#[derive(Debug, Clone)]
pub struct BootstrapMethod {
	pub method_ref: u16,
	pub arguments: Vec<u16>,
}

#[derive(Debug, Clone)]
pub struct InnerClass {
	pub inner_class: Option<Arc<str>>,
	pub outer_class: Option<Arc<str>>,
	pub inner_name: Option<Arc<str>>,
	pub access_flags: u16,
}

#[derive(Debug, Clone)]
pub struct EnclosingMethod {
	pub class_name: Arc<str>,
	pub method_name: Option<Arc<str>>,
	pub method_descriptor: Option<Arc<str>>,
}

#[derive(Debug, Clone)]
pub struct ClassFile {
	pub bytes: Arc<[u8]>,
	// exact UTF-16 for Utf8 entries a Rust string cannot hold (lone surrogates), by cp index
	pub utf16: std::collections::HashMap<u16, Arc<[u16]>>,
	pub minor_version: u16,
	pub major_version: u16,
	pub cp: Vec<Cp>,
	pub access_flags: u16,
	pub this_class: Arc<str>,
	pub super_class: Option<Arc<str>>,
	pub interfaces: Vec<Arc<str>>,
	pub fields: Vec<FieldInfo>,
	pub methods: Vec<MethodInfo>,
	pub source_file: Option<Arc<str>>,
	pub signature: Option<Arc<str>>,
	pub bootstrap_methods: Vec<BootstrapMethod>,
	pub inner_classes: Vec<InnerClass>,
	pub annotations: Vec<Annotation>,
	pub enclosing_method: Option<EnclosingMethod>,
}

impl ClassFile {
	pub fn code_bytes(&self, code: &CodeAttribute) -> &[u8] {
		&self.bytes[code.code.clone()]
	}

	pub fn utf8(&self, index: u16) -> Res<&Arc<str>> {
		match self.cp.get(index as usize) {
			Some(Cp::Utf8(s)) => Ok(s),
			_ => err(format!("Invalid UTF8 constant pool index {index}")),
		}
	}

	pub fn class_name(&self, index: u16) -> Res<&Arc<str>> {
		match self.cp.get(index as usize) {
			Some(Cp::Class(n)) => self.utf8(*n),
			_ => err(format!("Invalid Class constant pool index {index}")),
		}
	}

	pub fn name_and_type(&self, index: u16) -> Res<(&Arc<str>, &Arc<str>)> {
		match self.cp.get(index as usize) {
			Some(Cp::NameAndType { name, desc }) => Ok((self.utf8(*name)?, self.utf8(*desc)?)),
			_ => err(format!("Invalid NameAndType constant pool index {index}")),
		}
	}

	pub fn member_ref(&self, index: u16) -> Res<MemberRef<'_>> {
		let (t, class, nat) = match self.cp.get(index as usize) {
			Some(Cp::Fieldref { class, nat }) => (tag::FIELDREF, *class, *nat),
			Some(Cp::Methodref { class, nat }) => (tag::METHODREF, *class, *nat),
			Some(Cp::InterfaceMethodref { class, nat }) => (tag::INTERFACE_METHODREF, *class, *nat),
			_ => return err(format!("Invalid MemberRef constant pool index {index}")),
		};
		let (name, descriptor) = self.name_and_type(nat)?;
		Ok(MemberRef { tag: t, class_name: self.class_name(class)?, name, descriptor })
	}
}

pub struct MemberRef<'a> {
	pub tag: u8,
	pub class_name: &'a Arc<str>,
	pub name: &'a Arc<str>,
	pub descriptor: &'a Arc<str>,
}

// JVM modified UTF-8: CESU-8 surrogate pairs and a two-byte NUL (0xC0 0x80). Surrogate pairs
// are recombined; lone surrogates become U+FFFD because Rust strings cannot hold them.
pub fn decode_modified_utf8(bytes: &[u8]) -> String {
	if bytes.iter().all(|&b| b < 0x80 && b != 0) {
		// SAFETY: every byte is ASCII
		return unsafe { String::from_utf8_unchecked(bytes.to_vec()) };
	}
	let units = decode_modified_utf8_units(bytes);
	String::from_utf16_lossy(&units)
}

pub fn decode_modified_utf8_units(bytes: &[u8]) -> Vec<u16> {
	let mut out = Vec::with_capacity(bytes.len());
	let mut i = 0;
	let get = |i: usize| -> u16 { *bytes.get(i).unwrap_or(&0) as u16 };
	while i < bytes.len() {
		let b1 = bytes[i] as u16;
		i += 1;
		if b1 & 0x80 == 0 {
			out.push(b1);
		} else if b1 & 0xe0 == 0xc0 {
			let b2 = get(i);
			i += 1;
			out.push(((b1 & 0x1f) << 6) | (b2 & 0x3f));
		} else if b1 & 0xf0 == 0xe0 {
			let b2 = get(i);
			let b3 = get(i + 1);
			i += 2;
			out.push(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
		} else {
			out.push(b1);
		}
	}
	out
}

struct Reader<'a> {
	b: &'a [u8],
	pos: usize,
}

impl<'a> Reader<'a> {
	fn new(b: &'a [u8]) -> Self {
		Reader { b, pos: 0 }
	}
	fn need(&self, n: usize) -> Res<()> {
		if self.pos + n > self.b.len() {
			return err(format!("Truncated class file at offset {}", self.pos));
		}
		Ok(())
	}
	fn u1(&mut self) -> Res<u8> {
		self.need(1)?;
		let v = self.b[self.pos];
		self.pos += 1;
		Ok(v)
	}
	fn u2(&mut self) -> Res<u16> {
		self.need(2)?;
		let v = u16::from_be_bytes([self.b[self.pos], self.b[self.pos + 1]]);
		self.pos += 2;
		Ok(v)
	}
	fn u4(&mut self) -> Res<u32> {
		self.need(4)?;
		let v = u32::from_be_bytes(self.b[self.pos..self.pos + 4].try_into().unwrap());
		self.pos += 4;
		Ok(v)
	}
	fn u8(&mut self) -> Res<u64> {
		self.need(8)?;
		let v = u64::from_be_bytes(self.b[self.pos..self.pos + 8].try_into().unwrap());
		self.pos += 8;
		Ok(v)
	}
	fn range(&mut self, len: usize) -> Res<Range<usize>> {
		self.need(len)?;
		let r = self.pos..self.pos + len;
		self.pos += len;
		Ok(r)
	}
}

struct Ctx<'a> {
	cp: &'a [Cp],
}

impl Ctx<'_> {
	fn utf8(&self, i: u16) -> Res<Arc<str>> {
		match self.cp.get(i as usize) {
			Some(Cp::Utf8(s)) => Ok(s.clone()),
			_ => err(format!("Invalid UTF8 constant pool index {i}")),
		}
	}
	fn class(&self, i: u16) -> Res<Arc<str>> {
		match self.cp.get(i as usize) {
			Some(Cp::Class(n)) => self.utf8(*n),
			_ => err(format!("Invalid Class constant pool index {i}")),
		}
	}
}

fn read_element_value(r: &mut Reader, c: &Ctx) -> Res<ElementValue> {
	let t = r.u1()?;
	Ok(match t {
		b'B' | b'C' | b'D' | b'F' | b'I' | b'J' | b'S' | b'Z' | b's' => {
			let idx = r.u2()?;
			match c.cp.get(idx as usize) {
				Some(e @ (Cp::Utf8(_) | Cp::Integer(_) | Cp::Float(_) | Cp::Long(_) | Cp::Double(_))) => {
					ElementValue::Const(e.clone())
				}
				Some(_) => ElementValue::ConstIndex(idx),
				None => ElementValue::Unknown,
			}
		}
		b'e' => {
			let type_name = c.utf8(r.u2()?)?;
			let const_name = c.utf8(r.u2()?)?;
			ElementValue::Enum { type_name, const_name }
		}
		b'c' => ElementValue::Class(c.utf8(r.u2()?)?),
		b'@' => ElementValue::Annotation(read_annotation(r, c)?),
		b'[' => {
			let n = r.u2()?;
			let mut v = Vec::with_capacity(n as usize);
			for _ in 0..n {
				v.push(read_element_value(r, c)?);
			}
			ElementValue::Array(v)
		}
		_ => ElementValue::Unknown,
	})
}

fn read_annotation(r: &mut Reader, c: &Ctx) -> Res<Annotation> {
	let type_name = c.utf8(r.u2()?)?;
	let n = r.u2()?;
	let mut elements = Vec::with_capacity(n as usize);
	for _ in 0..n {
		let k = c.utf8(r.u2()?)?;
		elements.push((k, read_element_value(r, c)?));
	}
	Ok(Annotation { type_name, elements })
}

fn parse_annotations(data: &[u8], c: &Ctx) -> Res<Vec<Annotation>> {
	let mut r = Reader::new(data);
	let n = r.u2()?;
	let mut v = Vec::with_capacity(n as usize);
	for _ in 0..n {
		v.push(read_annotation(&mut r, c)?);
	}
	Ok(v)
}

// attributes as (name, absolute byte range in the class file)
fn read_attributes(r: &mut Reader, c: &Ctx) -> Res<Vec<(Arc<str>, Range<usize>)>> {
	let n = r.u2()?;
	let mut v = Vec::with_capacity(n as usize);
	for _ in 0..n {
		let name = c.utf8(r.u2()?)?;
		let len = r.u4()? as usize;
		v.push((name, r.range(len)?));
	}
	Ok(v)
}

fn u2_at(bytes: &[u8], range: &Range<usize>) -> Res<u16> {
	if range.len() < 2 {
		return err("Truncated attribute");
	}
	Ok(u16::from_be_bytes([bytes[range.start], bytes[range.start + 1]]))
}

fn parse_code(bytes: &[u8], range: Range<usize>, c: &Ctx) -> Res<CodeAttribute> {
	let base = range.start;
	let mut r = Reader { b: &bytes[..range.end], pos: base };
	let max_stack = r.u2()?;
	let max_locals = r.u2()?;
	let code_len = r.u4()? as usize;
	let code = r.range(code_len)?;
	let ex_len = r.u2()?;
	let mut exception_table = Vec::with_capacity(ex_len as usize);
	for _ in 0..ex_len {
		let start_pc = r.u2()?;
		let end_pc = r.u2()?;
		let handler_pc = r.u2()?;
		let catch_type_index = r.u2()?;
		let catch_type = if catch_type_index == 0 { None } else { Some(c.class(catch_type_index)?) };
		exception_table.push(ExceptionEntry { start_pc, end_pc, handler_pc, catch_type_index, catch_type });
	}
	let attrs = read_attributes(&mut r, c)?;
	let mut line_numbers = Vec::new();
	for (name, ar) in attrs {
		if &*name == "LineNumberTable" {
			let mut lr = Reader { b: &bytes[..ar.end], pos: ar.start };
			let n = lr.u2()?;
			for _ in 0..n {
				line_numbers.push((lr.u2()?, lr.u2()?));
			}
		}
	}
	Ok(CodeAttribute { max_stack, max_locals, code, exception_table, line_numbers })
}

pub fn parse_class(bytes: impl Into<Arc<[u8]>>) -> Res<ClassFile> {
	let bytes: Arc<[u8]> = bytes.into();
	let b = &bytes[..];
	let mut r = Reader::new(b);
	let magic = r.u4()?;
	if magic != CLASS_MAGIC {
		return err(format!("Invalid class file magic: 0x{magic:x}"));
	}
	let minor_version = r.u2()?;
	let major_version = r.u2()?;
	if !(45..=52).contains(&major_version) {
		return err(format!(
			"Unsupported class file version {major_version}.{minor_version} (expected 45..52 / Java 1.1..8)"
		));
	}
	let cp_count = r.u2()? as usize;
	let mut cp = vec![Cp::Empty; cp_count.max(1)];
	let mut utf16 = std::collections::HashMap::new();
	let mut i = 1;
	while i < cp_count {
		let t = r.u1()?;
		cp[i] = match t {
			tag::UTF8 => {
				let len = r.u2()? as usize;
				let rg = r.range(len)?;
				let raw = &b[rg];
				let s = decode_modified_utf8(raw);
				if raw.iter().any(|&c| c >= 0xed) {
					let units = decode_modified_utf8_units(raw);
					if units.iter().any(|&u| (0xd800..0xe000).contains(&u)) && s.encode_utf16().ne(units.iter().copied()) {
						utf16.insert(i as u16, Arc::from(units));
					}
				}
				Cp::Utf8(Arc::from(s))
			}
			tag::INTEGER => Cp::Integer(r.u4()? as i32),
			tag::FLOAT => Cp::Float(f32::from_bits(r.u4()?)),
			tag::LONG => {
				let v = r.u8()? as i64;
				cp[i] = Cp::Long(v);
				i += 2;
				continue;
			}
			tag::DOUBLE => {
				let v = f64::from_bits(r.u8()?);
				cp[i] = Cp::Double(v);
				i += 2;
				continue;
			}
			tag::CLASS => Cp::Class(r.u2()?),
			tag::STRING => Cp::String(r.u2()?),
			tag::FIELDREF => Cp::Fieldref { class: r.u2()?, nat: r.u2()? },
			tag::METHODREF => Cp::Methodref { class: r.u2()?, nat: r.u2()? },
			tag::INTERFACE_METHODREF => Cp::InterfaceMethodref { class: r.u2()?, nat: r.u2()? },
			tag::NAME_AND_TYPE => Cp::NameAndType { name: r.u2()?, desc: r.u2()? },
			tag::METHOD_HANDLE => Cp::MethodHandle { kind: r.u1()?, reference: r.u2()? },
			tag::METHOD_TYPE => Cp::MethodType(r.u2()?),
			tag::INVOKE_DYNAMIC => Cp::InvokeDynamic { bsm: r.u2()?, nat: r.u2()? },
			_ => return err(format!("Unknown constant pool tag {t} at index {i}")),
		};
		i += 1;
	}
	let c = Ctx { cp: &cp };
	let access_flags = r.u2()?;
	let this_class = c.class(r.u2()?)?;
	let super_idx = r.u2()?;
	let super_class = if super_idx == 0 { None } else { Some(c.class(super_idx)?) };
	let n = r.u2()?;
	let mut interfaces = Vec::with_capacity(n as usize);
	for _ in 0..n {
		interfaces.push(c.class(r.u2()?)?);
	}

	let n = r.u2()?;
	let mut fields = Vec::with_capacity(n as usize);
	for _ in 0..n {
		let access_flags = r.u2()?;
		let name = c.utf8(r.u2()?)?;
		let descriptor = c.utf8(r.u2()?)?;
		let mut f = FieldInfo {
			access_flags,
			name,
			descriptor,
			signature: None,
			constant_value_index: 0,
			annotations: Vec::new(),
		};
		for (an, ar) in read_attributes(&mut r, &c)? {
			match &*an {
				"ConstantValue" => f.constant_value_index = u2_at(b, &ar)?,
				"Signature" => f.signature = Some(c.utf8(u2_at(b, &ar)?)?),
				"RuntimeVisibleAnnotations" => f.annotations = parse_annotations(&b[ar], &c)?,
				_ => {}
			}
		}
		fields.push(f);
	}

	let n = r.u2()?;
	let mut methods = Vec::with_capacity(n as usize);
	for _ in 0..n {
		let access_flags = r.u2()?;
		let name = c.utf8(r.u2()?)?;
		let descriptor = c.utf8(r.u2()?)?;
		let mut m = MethodInfo {
			access_flags,
			name,
			descriptor,
			signature: None,
			code: None,
			exceptions: Vec::new(),
			annotations: Vec::new(),
		};
		for (an, ar) in read_attributes(&mut r, &c)? {
			match &*an {
				"Code" => m.code = Some(parse_code(b, ar, &c)?),
				"Signature" => m.signature = Some(c.utf8(u2_at(b, &ar)?)?),
				"Exceptions" => {
					let mut er = Reader { b: &b[..ar.end], pos: ar.start };
					let k = er.u2()?;
					for _ in 0..k {
						m.exceptions.push(c.class(er.u2()?)?);
					}
				}
				"RuntimeVisibleAnnotations" => m.annotations = parse_annotations(&b[ar], &c)?,
				_ => {}
			}
		}
		methods.push(m);
	}

	let mut cf = ClassFile {
		bytes: bytes.clone(),
		utf16,
		minor_version,
		major_version,
		cp: Vec::new(),
		access_flags,
		this_class,
		super_class,
		interfaces,
		fields,
		methods,
		source_file: None,
		signature: None,
		bootstrap_methods: Vec::new(),
		inner_classes: Vec::new(),
		annotations: Vec::new(),
		enclosing_method: None,
	};
	for (an, ar) in read_attributes(&mut r, &c)? {
		match &*an {
			"SourceFile" => cf.source_file = Some(c.utf8(u2_at(b, &ar)?)?),
			"Signature" => cf.signature = Some(c.utf8(u2_at(b, &ar)?)?),
			"BootstrapMethods" => {
				let mut br = Reader { b: &b[..ar.end], pos: ar.start };
				let k = br.u2()?;
				for _ in 0..k {
					let method_ref = br.u2()?;
					let argc = br.u2()?;
					let mut arguments = Vec::with_capacity(argc as usize);
					for _ in 0..argc {
						arguments.push(br.u2()?);
					}
					cf.bootstrap_methods.push(BootstrapMethod { method_ref, arguments });
				}
			}
			"InnerClasses" => {
				let mut ir = Reader { b: &b[..ar.end], pos: ar.start };
				let k = ir.u2()?;
				for _ in 0..k {
					let inner = ir.u2()?;
					let outer = ir.u2()?;
					let name = ir.u2()?;
					let flags = ir.u2()?;
					cf.inner_classes.push(InnerClass {
						inner_class: if inner == 0 { None } else { Some(c.class(inner)?) },
						outer_class: if outer == 0 { None } else { Some(c.class(outer)?) },
						inner_name: if name == 0 { None } else { Some(c.utf8(name)?) },
						access_flags: flags,
					});
				}
			}
			"RuntimeVisibleAnnotations" => cf.annotations = parse_annotations(&b[ar], &c)?,
			"EnclosingMethod" => {
				let mut er = Reader { b: &b[..ar.end], pos: ar.start };
				let class_name = c.class(er.u2()?)?;
				let midx = er.u2()?;
				cf.enclosing_method = Some(if midx == 0 {
					EnclosingMethod { class_name, method_name: None, method_descriptor: None }
				} else {
					let (nm, ds) = match cp.get(midx as usize) {
						Some(Cp::NameAndType { name, desc }) => (c.utf8(*name)?, c.utf8(*desc)?),
						_ => return err(format!("Invalid NameAndType constant pool index {midx}")),
					};
					EnclosingMethod { class_name, method_name: Some(nm), method_descriptor: Some(ds) }
				});
			}
			_ => {}
		}
	}
	cf.cp = cp;
	Ok(cf)
}

// One parameter or return slot of a method descriptor, reduced to what the interpreter needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
	Int,
	Long,
	Float,
	Double,
	Ref,
	Void,
	// narrower int types matter only for native argument conversion and array stores
	Boolean,
	Byte,
	Char,
	Short,
}

impl Kind {
	pub fn from_desc(d: &str) -> Kind {
		match d.as_bytes().first() {
			Some(b'I') => Kind::Int,
			Some(b'J') => Kind::Long,
			Some(b'F') => Kind::Float,
			Some(b'D') => Kind::Double,
			Some(b'Z') => Kind::Boolean,
			Some(b'B') => Kind::Byte,
			Some(b'C') => Kind::Char,
			Some(b'S') => Kind::Short,
			Some(b'V') => Kind::Void,
			_ => Kind::Ref,
		}
	}
	pub fn slots(self) -> usize {
		match self {
			Kind::Long | Kind::Double => 2,
			Kind::Void => 0,
			_ => 1,
		}
	}
	pub fn is_wide(self) -> bool {
		matches!(self, Kind::Long | Kind::Double)
	}
}

#[derive(Debug, Clone)]
pub struct MethodDescriptor {
	pub params: Vec<Arc<str>>,
	pub kinds: Vec<Kind>,
	pub ret: Arc<str>,
	pub ret_kind: Kind,
	pub param_slots: usize,
}

pub fn parse_method_descriptor(desc: &str) -> Res<MethodDescriptor> {
	let b = desc.as_bytes();
	if b.first() != Some(&b'(') {
		return err(format!("Invalid method descriptor: {desc}"));
	}
	let mut params = Vec::new();
	let mut kinds = Vec::new();
	let mut param_slots = 0;
	let mut i = 1;
	while i < b.len() && b[i] != b')' {
		let start = i;
		while i < b.len() && b[i] == b'[' {
			i += 1;
		}
		if i >= b.len() {
			return err(format!("Invalid method descriptor: {desc}"));
		}
		if b[i] == b'L' {
			match desc[i..].find(';') {
				Some(off) => i += off + 1,
				None => return err(format!("Unterminated class type in descriptor: {desc}")),
			}
		} else {
			i += 1;
		}
		let p = &desc[start..i];
		let k = Kind::from_desc(p);
		param_slots += k.slots();
		kinds.push(k);
		params.push(Arc::from(p));
	}
	let ret: Arc<str> = Arc::from(desc.get(i + 1..).unwrap_or("V"));
	let ret_kind = Kind::from_desc(&ret);
	Ok(MethodDescriptor { params, kinds, ret, ret_kind, param_slots })
}

// Instruction length at pc, used by the JIT and by bytecode walkers.
pub fn insn_length(code: &[u8], pc: usize) -> usize {
	let rd = |p: usize| -> i32 {
		i32::from_be_bytes([
			*code.get(p).unwrap_or(&0),
			*code.get(p + 1).unwrap_or(&0),
			*code.get(p + 2).unwrap_or(&0),
			*code.get(p + 3).unwrap_or(&0),
		])
	};
	let op = code[pc];
	match op {
		0xc4 => {
			if code.get(pc + 1) == Some(&0x84) {
				6
			} else {
				4
			}
		}
		0xaa => {
			let pad = (4 - ((pc + 1) & 3)) & 3;
			let base = pc + 1 + pad;
			let low = rd(base + 4);
			let high = rd(base + 8);
			base + 12 + ((high as i64 - low as i64 + 1).max(0) as usize) * 4 - pc
		}
		0xab => {
			let pad = (4 - ((pc + 1) & 3)) & 3;
			let base = pc + 1 + pad;
			let npairs = rd(base + 4).max(0) as usize;
			base + 8 + npairs * 8 - pc
		}
		0x10 | 0x12 | 0x15..=0x19 | 0x36..=0x3a | 0xa9 | 0xbc => 2,
		0x11 | 0x13 | 0x14 | 0x84 | 0x99..=0xa8 | 0xb2..=0xb8 | 0xbb | 0xbd | 0xc0 | 0xc1 | 0xc6 | 0xc7 => 3,
		0xc5 => 4,
		0xb9 | 0xba | 0xc8 | 0xc9 => 5,
		_ => 1,
	}
}
