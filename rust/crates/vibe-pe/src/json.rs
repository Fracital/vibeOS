//! JSON encoding of parse results, for the wasm32 module (src/nt/vibePe.ts) and the
//! differential test (tooling/vibe-pe-diff.mjs).
//!
//! Conventions: keys are camelCase and match the TypeScript parsers (src/nt/pe.ts,
//! src/nt/win16/neLoader.ts) where both have the field. Integers up to 32 bits are JSON
//! numbers; 64-bit fields (image base, VAs, PE32+ sizes) are hex strings ("0x140000000")
//! so they survive JSON.parse without rounding. Strings are emitted as pure ASCII with
//! \u escapes per UTF-16 code unit, so unpaired surrogates and Latin-1 bytes round-trip
//! into JavaScript strings exactly. No serde: the crate stays dependency-free.

use crate::le::LeImage;
use crate::mz::{DosHeader, MzImage, RichHeader};
use crate::ne::{NeEntryKind, NeImage, NeRelocTarget};
use crate::pe::{self, PeImage};
use crate::resource::{self, Decoded, Layout, SzOrOrd};
use crate::{Error, Image, ResId, WStr};

/// A small streaming JSON writer. Commas are inserted automatically.
pub struct Writer {
	pub out: String,
	need_comma: Vec<bool>,
	after_key: bool,
}

impl Default for Writer {
	fn default() -> Self {
		Self::new()
	}
}

impl Writer {
	pub fn new() -> Writer {
		Writer { out: String::with_capacity(4096), need_comma: vec![false], after_key: false }
	}

	fn sep(&mut self) {
		if let Some(last) = self.need_comma.last_mut() {
			if *last {
				self.out.push(',');
			}
			*last = true;
		}
	}

	fn value_prefix(&mut self) {
		if self.after_key {
			self.after_key = false;
		} else {
			self.sep();
		}
	}

	pub fn begin_obj(&mut self) {
		self.value_prefix();
		self.out.push('{');
		self.need_comma.push(false);
	}
	pub fn end_obj(&mut self) {
		self.out.push('}');
		self.need_comma.pop();
	}
	pub fn begin_arr(&mut self) {
		self.value_prefix();
		self.out.push('[');
		self.need_comma.push(false);
	}
	pub fn end_arr(&mut self) {
		self.out.push(']');
		self.need_comma.pop();
	}

	/// Writes `"key":`; the next value call supplies the value.
	pub fn key(&mut self, k: &str) {
		self.sep();
		push_str_units(&mut self.out, k.encode_utf16());
		self.out.push(':');
		self.after_key = true;
	}

	pub fn null(&mut self) {
		self.value_prefix();
		self.out.push_str("null");
	}
	pub fn bool(&mut self, v: bool) {
		self.value_prefix();
		self.out.push_str(if v { "true" } else { "false" });
	}
	pub fn num(&mut self, v: impl Into<i64>) {
		self.value_prefix();
		self.out.push_str(&v.into().to_string());
	}
	/// 64-bit value as a "0x..." string.
	pub fn hex64(&mut self, v: u64) {
		self.value_prefix();
		self.out.push_str(&format!("\"0x{v:x}\""));
	}
	pub fn str(&mut self, s: &str) {
		self.value_prefix();
		push_str_units(&mut self.out, s.encode_utf16());
	}
	pub fn wstr(&mut self, s: &WStr) {
		self.value_prefix();
		push_str_units(&mut self.out, s.0.iter().copied());
	}
	pub fn res_id(&mut self, id: &ResId) {
		match id {
			ResId::Id(v) => self.num(*v),
			ResId::Name(w) => self.wstr(w),
		}
	}

	pub fn kn(&mut self, k: &str, v: impl Into<i64>) {
		self.key(k);
		self.num(v);
	}
	pub fn kh(&mut self, k: &str, v: u64) {
		self.key(k);
		self.hex64(v);
	}
	pub fn ks(&mut self, k: &str, v: &str) {
		self.key(k);
		self.str(v);
	}
	pub fn kw(&mut self, k: &str, v: &WStr) {
		self.key(k);
		self.wstr(v);
	}
	pub fn kb(&mut self, k: &str, v: bool) {
		self.key(k);
		self.bool(v);
	}
	pub fn ko(&mut self, k: &str) {
		self.key(k);
		self.begin_obj();
	}
	pub fn ka(&mut self, k: &str) {
		self.key(k);
		self.begin_arr();
	}
	pub fn finish(self) -> String {
		self.out
	}
}

fn push_str_units(out: &mut String, units: impl Iterator<Item = u16>) {
	out.push('"');
	for u in units {
		match u {
			0x22 => out.push_str("\\\""),
			0x5c => out.push_str("\\\\"),
			0x0a => out.push_str("\\n"),
			0x0d => out.push_str("\\r"),
			0x09 => out.push_str("\\t"),
			0x20..=0x7e => out.push(u as u8 as char),
			_ => out.push_str(&format!("\\u{u:04x}")),
		}
	}
	out.push('"');
}

/// Decoded resources stop being embedded once the output passes this size: templates
/// can repeat (shared data, overlapping NE resources), and a corrupt image must not turn
/// into gigabytes of JSON.
const MAX_JSON_WITH_DECODES: usize = 256 << 20;

// ---- encoders ----------------------------------------------------------------------

/// Options for [`image_to_json`].
#[derive(Debug, Clone, Copy)]
pub struct JsonOptions {
	pub pe: pe::ParseOptions,
	/// Decode every resource leaf with [`resource::decode`] and embed the result.
	pub decode_resources: bool,
	/// Emit NE segment relocations (large for big 16-bit programs).
	pub ne_relocations: bool,
}

impl Default for JsonOptions {
	fn default() -> Self {
		JsonOptions { pe: pe::ParseOptions::ALL, decode_resources: false, ne_relocations: true }
	}
}

/// Detects the format, parses with `opts` and encodes the result, or an `{"error":...}`
/// object when the headers are unusable.
pub fn image_to_json(data: &[u8], opts: &JsonOptions) -> String {
	let mut w = Writer::new();
	let parsed = match crate::detect(data) {
		crate::Format::Pe => PeImage::parse_with(data, &opts.pe).map(Image::Pe),
		_ => crate::parse(data),
	};
	match parsed {
		Ok(Image::Pe(img)) => pe_json(&mut w, &img, opts),
		Ok(Image::Ne(img)) => ne_json(&mut w, data, &img, opts),
		Ok(Image::Le(img)) => le_json(&mut w, &img),
		Ok(Image::Mz(img)) => mz_json(&mut w, &img),
		Err(e) => error_json(&mut w, &e),
	}
	w.finish()
}

pub fn error_json(w: &mut Writer, e: &Error) {
	w.begin_obj();
	w.ko("error");
	w.ks("kind", &format!("{:?}", e.kind));
	w.ks("message", &e.message);
	w.end_obj();
	w.end_obj();
}

fn dos_json(w: &mut Writer, d: &DosHeader) {
	w.ko("dos");
	w.kn("eMagic", d.e_magic);
	w.kn("eCblp", d.e_cblp);
	w.kn("eCp", d.e_cp);
	w.kn("eCrlc", d.e_crlc);
	w.kn("eCparhdr", d.e_cparhdr);
	w.kn("eMinalloc", d.e_minalloc);
	w.kn("eMaxalloc", d.e_maxalloc);
	w.kn("eSs", d.e_ss);
	w.kn("eSp", d.e_sp);
	w.kn("eCsum", d.e_csum);
	w.kn("eIp", d.e_ip);
	w.kn("eCs", d.e_cs);
	w.kn("eLfarlc", d.e_lfarlc);
	w.kn("eOvno", d.e_ovno);
	w.kn("eLfanew", d.e_lfanew);
	w.end_obj();
}

pub fn mz_json(w: &mut Writer, img: &MzImage) {
	w.begin_obj();
	w.ks("format", "mz");
	dos_json(w, &img.header);
	w.kn("imageOffset", img.image_offset);
	w.kn("imageSize", img.image_size);
	w.ka("relocations");
	for r in &img.relocations {
		w.begin_arr();
		w.num(r.segment);
		w.num(r.offset);
		w.end_arr();
	}
	w.end_arr();
	w.end_obj();
}

fn rich_json(w: &mut Writer, r: &RichHeader) {
	w.ko("rich");
	w.kn("offset", r.offset);
	w.kn("key", r.key);
	w.ka("entries");
	for e in &r.entries {
		w.begin_obj();
		w.kn("productId", e.product_id);
		w.kn("build", e.build);
		w.kn("count", e.count);
		w.end_obj();
	}
	w.end_arr();
	w.end_obj();
}

fn import_fns_json(w: &mut Writer, fns: &[pe::imports::ImportFunction]) {
	w.ka("functions");
	for f in fns {
		w.begin_obj();
		match (&f.name, f.ordinal) {
			(_, Some(o)) => w.kn("ordinal", o),
			(Some(n), None) => {
				w.ks("name", n);
				w.kn("hint", f.hint);
			}
			(None, None) => {
				w.key("name");
				w.null();
			}
		}
		w.kn("iatRva", f.iat_rva);
		w.end_obj();
	}
	w.end_arr();
}

fn guard_json(w: &mut Writer, k: &str, list: &[pe::loadconfig::GuardEntry]) {
	w.ka(k);
	for g in list {
		w.num(g.rva);
	}
	w.end_arr();
}

fn rf_json(w: &mut Writer, f: &pe::exception::RuntimeFunction) {
	w.begin_arr();
	w.num(f.begin);
	w.num(f.end);
	w.num(f.unwind);
	w.end_arr();
}

pub fn pe_json(w: &mut Writer, img: &PeImage<'_>, opts: &JsonOptions) {
	let o = &img.optional;
	let c = &img.coff;
	w.begin_obj();
	w.ks("format", "pe");
	dos_json(w, &img.dos);
	w.kn("eLfanew", img.e_lfanew);
	w.kn("machine", c.machine);
	w.ks("machineName", pe::machine_name(c.machine));
	w.kn("numberOfSections", c.number_of_sections);
	w.kn("timeDateStamp", c.time_date_stamp);
	w.kn("pointerToSymbolTable", c.pointer_to_symbol_table);
	w.kn("numberOfSymbols", c.number_of_symbols);
	w.kn("sizeOfOptionalHeader", c.size_of_optional_header);
	w.kn("characteristics", c.characteristics);
	w.kb("isDll", img.is_dll());
	w.kb("isExecutable", img.is_executable());
	w.kb("isPe32Plus", img.is_pe32_plus());
	w.kn("magic", o.magic);
	w.kn("majorLinkerVersion", o.major_linker_version);
	w.kn("minorLinkerVersion", o.minor_linker_version);
	w.kn("sizeOfCode", o.size_of_code);
	w.kn("sizeOfInitializedData", o.size_of_initialized_data);
	w.kn("sizeOfUninitializedData", o.size_of_uninitialized_data);
	w.kn("entryPointRva", o.address_of_entry_point);
	w.kn("baseOfCode", o.base_of_code);
	w.kn("baseOfData", o.base_of_data);
	w.kh("imageBase", o.image_base);
	w.kn("sectionAlignment", o.section_alignment);
	w.kn("fileAlignment", o.file_alignment);
	w.kn("majorOsVersion", o.major_operating_system_version);
	w.kn("minorOsVersion", o.minor_operating_system_version);
	w.kn("majorImageVersion", o.major_image_version);
	w.kn("minorImageVersion", o.minor_image_version);
	w.kn("majorSubsystemVersion", o.major_subsystem_version);
	w.kn("minorSubsystemVersion", o.minor_subsystem_version);
	w.kn("win32VersionValue", o.win32_version_value);
	w.kn("sizeOfImage", o.size_of_image);
	w.kn("sizeOfHeaders", o.size_of_headers);
	w.kn("checkSum", o.check_sum);
	w.kn("subsystem", o.subsystem);
	w.kn("dllCharacteristics", o.dll_characteristics);
	w.kh("sizeOfStackReserve", o.size_of_stack_reserve);
	w.kh("sizeOfStackCommit", o.size_of_stack_commit);
	w.kh("sizeOfHeapReserve", o.size_of_heap_reserve);
	w.kh("sizeOfHeapCommit", o.size_of_heap_commit);
	w.kn("loaderFlags", o.loader_flags);
	w.kn("numberOfRvaAndSizes", o.number_of_rva_and_sizes);
	w.ka("dataDirectories");
	for d in &img.data_directories {
		w.begin_obj();
		w.kn("virtualAddress", d.virtual_address);
		w.kn("size", d.size);
		w.end_obj();
	}
	w.end_arr();
	w.ka("sections");
	for s in &img.sections {
		w.begin_obj();
		w.ks("name", &s.name);
		w.kn("virtualSize", s.virtual_size);
		w.kn("virtualAddress", s.virtual_address);
		w.kn("sizeOfRawData", s.size_of_raw_data);
		w.kn("pointerToRawData", s.pointer_to_raw_data);
		w.kn("pointerToRelocations", s.pointer_to_relocations);
		w.kn("pointerToLinenumbers", s.pointer_to_linenumbers);
		w.kn("numberOfRelocations", s.number_of_relocations);
		w.kn("numberOfLinenumbers", s.number_of_linenumbers);
		w.kn("characteristics", s.characteristics);
		w.end_obj();
	}
	w.end_arr();
	if let Some(r) = &img.rich {
		rich_json(w, r);
	}
	if let Some((off, size)) = img.overlay {
		w.ko("overlay");
		w.kn("offset", off);
		w.kn("size", size);
		w.end_obj();
	}
	if opts.pe.imports {
		w.ka("imports");
		for d in &img.imports {
			w.begin_obj();
			w.ks("dllName", &d.dll_name);
			w.kn("originalFirstThunk", d.original_first_thunk);
			w.kn("timeDateStamp", d.time_date_stamp);
			w.kn("forwarderChain", d.forwarder_chain);
			w.kn("firstThunk", d.first_thunk);
			w.kb("truncated", d.truncated);
			import_fns_json(w, &d.functions);
			w.end_obj();
		}
		w.end_arr();
		w.ka("delayImports");
		for d in &img.delay_imports {
			w.begin_obj();
			w.ks("dllName", &d.dll_name);
			w.kn("attributes", d.attributes);
			w.kb("rvaBased", d.rva_based);
			w.kn("moduleHandleRva", d.module_handle_rva);
			w.kn("iatRva", d.iat_rva);
			w.kn("intRva", d.int_rva);
			w.kn("boundIatRva", d.bound_iat_rva);
			w.kn("unloadIatRva", d.unload_iat_rva);
			w.kn("timeDateStamp", d.time_date_stamp);
			w.kb("truncated", d.truncated);
			import_fns_json(w, &d.functions);
			w.end_obj();
		}
		w.end_arr();
		w.ka("boundImports");
		for b in &img.bound_imports {
			w.begin_obj();
			w.ks("name", &b.name);
			w.kn("timeDateStamp", b.time_date_stamp);
			w.ka("forwarders");
			for f in &b.forwarders {
				w.begin_obj();
				w.ks("name", &f.name);
				w.kn("timeDateStamp", f.time_date_stamp);
				w.end_obj();
			}
			w.end_arr();
			w.end_obj();
		}
		w.end_arr();
	}
	if let Some(e) = &img.exports {
		w.ko("exports");
		w.ks("dllName", &e.dll_name);
		w.kn("characteristics", e.characteristics);
		w.kn("timeDateStamp", e.time_date_stamp);
		w.kn("majorVersion", e.major_version);
		w.kn("minorVersion", e.minor_version);
		w.kn("ordinalBase", e.ordinal_base);
		w.kn("numberOfFunctions", e.number_of_functions);
		w.kn("numberOfNames", e.number_of_names);
		w.ka("functions");
		for f in &e.functions {
			w.begin_obj();
			w.kn("ordinal", f.ordinal);
			w.kn("rva", f.rva);
			if let Some(fw) = &f.forwarder {
				w.ks("forwarder", fw);
			}
			w.end_obj();
		}
		w.end_arr();
		w.ka("names");
		for n in &e.names {
			w.begin_arr();
			w.str(&n.name);
			w.num(n.ordinal);
			w.end_arr();
		}
		w.end_arr();
		w.end_obj();
	}
	if opts.pe.relocations {
		let total: usize = img.relocations.iter().map(|b| b.entries.len()).sum();
		w.ko("relocations");
		w.kn("blocks", img.relocations.len() as i64);
		w.kn("entries", total as i64);
		w.ka("pages");
		for b in &img.relocations {
			w.begin_arr();
			w.num(b.page_rva);
			w.begin_arr();
			for r in &b.entries {
				w.num(((r.kind as u32) << 12 | r.offset as u32) as i64);
			}
			w.end_arr();
			w.end_arr();
		}
		w.end_arr();
		w.end_obj();
	}
	if let Some(t) = &img.tls {
		w.ko("tls");
		w.kh("startAddressOfRawData", t.start_address_of_raw_data);
		w.kh("endAddressOfRawData", t.end_address_of_raw_data);
		w.kh("addressOfIndex", t.address_of_index);
		w.kh("addressOfCallbacks", t.address_of_callbacks);
		w.kn("sizeOfZeroFill", t.size_of_zero_fill);
		w.kn("characteristics", t.characteristics);
		w.ka("callbacks");
		for cb in &t.callbacks {
			w.hex64(*cb);
		}
		w.end_arr();
		w.kb("callbacksTruncated", t.callbacks_truncated);
		w.end_obj();
	}
	if let Some(lc) = &img.load_config {
		w.ko("loadConfig");
		w.kn("size", lc.size);
		w.ko("fields");
		for (k, v) in &lc.fields {
			w.kh(k, *v);
		}
		w.end_obj();
		w.kn("guardFlags", lc.guard_flags);
		w.ka("seHandlers");
		for h in &lc.se_handlers {
			w.num(*h);
		}
		w.end_arr();
		guard_json(w, "guardCfFunctions", &lc.guard_cf_functions);
		guard_json(w, "guardAddressTakenIat", &lc.guard_address_taken_iat);
		guard_json(w, "guardLongJumpTargets", &lc.guard_long_jump_targets);
		guard_json(w, "guardEhContinuations", &lc.guard_eh_continuations);
		w.kn("dynamicRelocVersion", lc.dynamic_reloc_version);
		w.ka("dynamicRelocations");
		for d in &lc.dynamic_relocations {
			w.begin_obj();
			w.kh("symbol", d.symbol);
			w.kn("size", d.size);
			w.end_obj();
		}
		w.end_arr();
		w.end_obj();
	}
	if let Some(h) = img.hybrid {
		w.ks("hybrid", h.name());
	}
	if let Some(ch) = &img.chpe {
		w.ko("chpe");
		w.kn("rva", ch.rva);
		w.kn("version", ch.version);
		w.kb("arm64ec", ch.arm64ec);
		w.ka("codeRanges");
		for r in &ch.code_ranges {
			w.begin_arr();
			w.num(r.start_rva);
			w.num(r.length);
			w.str(r.code_type.name());
			w.end_arr();
		}
		w.end_arr();
		w.kn("alternateEntryPoint", ch.alternate_entry_point);
		w.kn("auxiliaryIat", ch.auxiliary_iat);
		w.kn("extraRfeTable", ch.extra_rfe_table);
		w.kn("extraRfeTableSize", ch.extra_rfe_table_size);
		w.end_obj();
	}
	if let Some(ex) = &img.exceptions {
		w.ko("exceptions");
		if let Some(f) = ex.format {
			w.ks("format", f.name());
		}
		w.ka("functions");
		for f in &ex.functions {
			rf_json(w, f);
		}
		w.end_arr();
		w.ka("extraX64");
		for f in &ex.extra_x64 {
			rf_json(w, f);
		}
		w.end_arr();
		w.ka("unwind");
		for u in &ex.unwind {
			w.begin_obj();
			w.kn("rva", u.rva);
			w.kn("version", u.version);
			w.kn("flags", u.flags);
			w.kn("sizeOfProlog", u.size_of_prolog);
			w.kn("frameRegister", u.frame_register);
			w.kn("frameOffset", u.frame_offset);
			w.ka("codes");
			for cd in &u.codes {
				w.begin_arr();
				w.num(cd.code_offset);
				w.num(cd.op);
				w.num(cd.op_info);
				w.num(cd.value);
				w.end_arr();
			}
			w.end_arr();
			if let Some(hd) = u.handler {
				w.kn("handler", hd);
			}
			if let Some(ch) = &u.chained {
				w.key("chained");
				rf_json(w, ch);
			}
			w.kb("truncated", u.truncated);
			w.end_obj();
		}
		w.end_arr();
		w.end_obj();
	}
	if opts.pe.debug {
		w.ka("debug");
		for d in &img.debug {
			w.begin_obj();
			w.kn("type", d.debug_type);
			w.ks("typeName", pe::debug::debug_type_name(d.debug_type));
			w.kn("timeDateStamp", d.time_date_stamp);
			w.kn("sizeOfData", d.size_of_data);
			w.kn("addressOfRawData", d.address_of_raw_data);
			w.kn("pointerToRawData", d.pointer_to_raw_data);
			if let Some(cv) = &d.codeview {
				w.ko("codeview");
				w.ks("signature", &cv.signature);
				w.ks("guid", &cv.guid);
				w.kn("age", cv.age);
				w.ks("pdbPath", &cv.pdb_path);
				w.end_obj();
			}
			if let Some(x) = d.ex_dll_characteristics {
				w.kn("exDllCharacteristics", x);
			}
			w.end_obj();
		}
		w.end_arr();
	}
	if let Some(clr) = &img.clr {
		w.ko("clr");
		w.kn("majorRuntimeVersion", clr.major_runtime_version);
		w.kn("minorRuntimeVersion", clr.minor_runtime_version);
		w.kn("flags", clr.flags);
		w.kn("entryPoint", clr.entry_point);
		w.ka("metadata");
		w.num(clr.metadata.virtual_address);
		w.num(clr.metadata.size);
		w.end_arr();
		if let Some(v) = &clr.metadata_version {
			w.ks("metadataVersion", v);
		}
		w.ka("streams");
		for s in &clr.streams {
			w.begin_obj();
			w.ks("name", &s.name);
			w.kn("offset", s.offset);
			w.kn("size", s.size);
			w.end_obj();
		}
		w.end_arr();
		if let Some(t) = &clr.tables {
			w.ka("tableRows");
			for (i, n) in &t.row_counts {
				w.begin_arr();
				w.num(*i);
				w.num(*n);
				w.end_arr();
			}
			w.end_arr();
		}
		w.ka("vtableFixups");
		for f in &clr.fixups {
			w.begin_arr();
			w.num(f.rva);
			w.num(f.count);
			w.num(f.kind);
			w.end_arr();
		}
		w.end_arr();
		w.end_obj();
	}
	if opts.pe.resources {
		// leaves can claim up to 4 GiB of zero-fill each; decoders read headers and small
		// templates, so bound the bytes copied out for decoding per image
		let mut decode_budget: u64 = 256 << 20;
		w.ka("resources");
		for (i, r) in img.resources.iter().enumerate() {
			w.begin_obj();
			w.kn("index", i as i64);
			w.key("type");
			w.res_id(&r.type_id);
			w.key("name");
			w.res_id(&r.name);
			w.kn("lang", r.lang);
			w.kn("dataRva", r.data_rva);
			w.kn("size", r.size);
			w.kn("codePage", r.code_page);
			if opts.decode_resources
				&& w.out.len() < MAX_JSON_WITH_DECODES
				&& (r.size as u64) <= decode_budget
				&& let Some(t) = r.type_id.id()
				&& resource::type_name(t).is_some()
				&& let Some(data) = {
					decode_budget -= r.size as u64;
					img.resource_data(r)
				}
				&& let Some(d) = resource::decode(t, r.name.id(), &data, Layout::Win32)
			{
				w.key("decoded");
				decoded_json(w, &d);
			}
			w.end_obj();
		}
		w.end_arr();
	}
	if let Some(s) = &img.security {
		w.ko("security");
		w.kn("offset", s.offset);
		w.kn("size", s.size);
		w.kb("truncated", s.truncated);
		w.kb("authenticode", s.is_authenticode_signed());
		w.ka("certificates");
		for cert in &s.certificates {
			w.begin_obj();
			w.kn("offset", cert.offset);
			w.kn("length", cert.length);
			w.kn("revision", cert.revision);
			w.kn("type", cert.cert_type);
			w.end_obj();
		}
		w.end_arr();
		w.end_obj();
	}
	w.ka("anomalies");
	for a in &img.anomalies {
		w.str(a);
	}
	w.end_arr();
	w.end_obj();
}

pub fn ne_json(w: &mut Writer, data: &[u8], img: &NeImage, opts: &JsonOptions) {
	let h = &img.header;
	w.begin_obj();
	w.ks("format", "ne");
	dos_json(w, &img.dos);
	w.ko("header");
	w.kn("neOffset", h.ne_offset);
	w.kn("linkerVersion", h.linker_version);
	w.kn("linkerRevision", h.linker_revision);
	w.kn("entryTableOffset", h.entry_table_offset);
	w.kn("entryTableLength", h.entry_table_length);
	w.kn("crc", h.crc);
	w.kn("programFlags", h.program_flags);
	w.kn("appFlags", h.app_flags);
	w.kb("isDll", h.is_dll());
	w.kn("autoDataSegment", h.auto_data_segment);
	w.kn("initialHeapSize", h.initial_heap_size);
	w.kn("initialStackSize", h.initial_stack_size);
	w.kn("initialIp", h.initial_ip);
	w.kn("initialCs", h.initial_cs);
	w.kn("initialSp", h.initial_sp);
	w.kn("initialSs", h.initial_ss);
	w.kn("segmentCount", h.segment_count);
	w.kn("moduleRefCount", h.module_ref_count);
	w.kn("nonResidentNameTableSize", h.non_resident_name_table_size);
	w.kn("segmentTableOffset", h.segment_table_offset);
	w.kn("resourceTableOffset", h.resource_table_offset);
	w.kn("residentNameTableOffset", h.resident_name_table_offset);
	w.kn("moduleRefTableOffset", h.module_ref_table_offset);
	w.kn("importedNamesTableOffset", h.imported_names_table_offset);
	w.kn("nonResidentNameTableFileOffset", h.non_resident_name_table_file_offset);
	w.kn("movableEntryCount", h.movable_entry_count);
	w.kn("alignShift", h.align_shift);
	w.kn("resourceSegmentCount", h.resource_segment_count);
	w.kn("targetOs", h.target_os);
	w.kn("otherFlags", h.other_flags);
	w.kn("expectedWindowsVersionMajor", h.expected_windows_version_major);
	w.kn("expectedWindowsVersionMinor", h.expected_windows_version_minor);
	w.end_obj();
	w.ks("moduleName", &img.module_name);
	w.ks("description", &img.description);
	w.ka("segments");
	for s in &img.segments {
		w.begin_obj();
		w.kn("index", s.index);
		w.kn("sectorOffset", s.sector_offset);
		w.kn("fileOffset", s.file_offset);
		w.kn("dataLength", s.data_length);
		w.kn("flags", s.flags);
		w.kn("minAllocSize", s.min_alloc_size);
		w.kb("dataPresent", s.data_present);
		w.kn("relocationCount", s.relocations.len() as i64);
		if opts.ne_relocations {
			w.ka("relocations");
			for r in &s.relocations {
				w.begin_obj();
				w.kn("sourceType", r.source_type);
				w.kn("targetType", r.flags & 3);
				w.kb("additive", r.additive);
				w.kn("offset", r.offset);
				match &r.target {
					NeRelocTarget::Internal { segment, offset } => {
						w.kn("segmentNumber", *segment);
						w.kn("targetOffset", *offset);
					}
					NeRelocTarget::ImportOrdinal { module_index, ordinal } => {
						w.kn("moduleIndex", *module_index);
						w.kn("ordinal", *ordinal);
					}
					NeRelocTarget::ImportName { module_index, name, .. } => {
						w.kn("moduleIndex", *module_index);
						w.ks("procName", name);
					}
					NeRelocTarget::OsFixup { fixup_type } => w.kn("osFixupType", *fixup_type),
				}
				w.end_obj();
			}
			w.end_arr();
		}
		w.end_obj();
	}
	w.end_arr();
	w.ka("entries");
	for e in &img.entries {
		w.begin_obj();
		w.kn("ordinal", e.ordinal);
		w.ks(
			"kind",
			match e.kind {
				NeEntryKind::Fixed => "fixed",
				NeEntryKind::Movable => "movable",
				NeEntryKind::Constant => "constant",
			},
		);
		w.kn("flags", e.flags);
		w.kn("segmentNumber", e.segment);
		w.kn("offset", e.offset);
		w.end_obj();
	}
	w.end_arr();
	for (k, list) in [("residentNames", &img.resident_names), ("nonResidentNames", &img.non_resident_names)] {
		w.ka(k);
		for n in list.iter() {
			w.begin_obj();
			w.ks("name", &n.name);
			w.kn("ordinal", n.ordinal);
			w.end_obj();
		}
		w.end_arr();
	}
	w.ka("moduleRefs");
	for m in &img.module_refs {
		w.str(m);
	}
	w.end_arr();
	w.kn("resourceAlignShift", img.resource_align_shift);
	let mut decode_budget: u64 = 256 << 20;
	w.ka("resources");
	for g in &img.resources {
		w.begin_obj();
		w.key("typeId");
		w.res_id(&g.type_id);
		w.ka("entries");
		for r in &g.resources {
			w.begin_obj();
			w.key("id");
			w.res_id(&r.id);
			w.kn("fileOffset", r.file_offset);
			w.kn("length", r.length);
			w.kn("flags", r.flags);
			w.kb("dataPresent", r.data_present);
			if opts.decode_resources
				&& w.out.len() < MAX_JSON_WITH_DECODES
				&& (r.length as u64) <= decode_budget
				&& let Some(t) = g.type_id.id()
				&& resource::type_name(t).is_some()
				&& let Some(bytes) = {
					decode_budget -= r.length as u64;
					img.resource_data(data, r)
				}
				&& let Some(d) = resource::decode(t, r.id.id(), bytes, Layout::Ne)
			{
				w.key("decoded");
				decoded_json(w, &d);
			}
			w.end_obj();
		}
		w.end_arr();
		w.end_obj();
	}
	w.end_arr();
	w.end_obj();
}

pub fn le_json(w: &mut Writer, img: &LeImage) {
	let h = &img.header;
	w.begin_obj();
	w.ks("format", if h.is_lx { "lx" } else { "le" });
	dos_json(w, &img.dos);
	w.ko("header");
	w.kn("offset", h.offset);
	w.kn("cpuType", h.cpu_type);
	w.kn("osType", h.os_type);
	w.kn("moduleVersion", h.module_version);
	w.kn("moduleFlags", h.module_flags);
	w.kn("moduleType", h.module_type());
	w.kn("pageCount", h.page_count);
	w.kn("eipObject", h.eip_object);
	w.kn("eip", h.eip);
	w.kn("espObject", h.esp_object);
	w.kn("esp", h.esp);
	w.kn("pageSize", h.page_size);
	w.kn("objectCount", h.object_count);
	w.kn("importModuleCount", h.import_module_count);
	w.end_obj();
	w.ks("moduleName", &img.module_name);
	w.ks("description", &img.description);
	w.ka("objects");
	for o in &img.objects {
		w.begin_obj();
		w.kn("virtualSize", o.virtual_size);
		w.kn("relocationBase", o.relocation_base);
		w.kn("flags", o.flags);
		w.kn("pageTableIndex", o.page_table_index);
		w.kn("pageCount", o.page_count);
		w.end_obj();
	}
	w.end_arr();
	for (k, list) in [("residentNames", &img.resident_names), ("nonResidentNames", &img.non_resident_names)] {
		w.ka(k);
		for n in list.iter() {
			w.begin_obj();
			w.ks("name", &n.name);
			w.kn("ordinal", n.ordinal);
			w.end_obj();
		}
		w.end_arr();
	}
	w.ka("importModules");
	for m in &img.import_modules {
		w.str(m);
	}
	w.end_arr();
	w.end_obj();
}

fn sz_or_ord(w: &mut Writer, v: &SzOrOrd) {
	match v {
		SzOrOrd::None => w.null(),
		SzOrOrd::Ordinal(o) => w.num(*o),
		SzOrOrd::Name(n) => w.wstr(n),
	}
}

fn menu_items_json(w: &mut Writer, items: &[resource::MenuItem]) {
	w.begin_arr();
	for m in items {
		w.begin_obj();
		w.kn("flags", m.flags);
		w.kn("id", m.id);
		w.kw("text", &m.text);
		if m.item_type != 0 || m.state != 0 || m.help_id != 0 {
			w.kn("type", m.item_type);
			w.kn("state", m.state);
			w.kn("helpId", m.help_id);
		}
		if !m.children.is_empty() {
			w.key("children");
			menu_items_json(w, &m.children);
		}
		w.end_obj();
	}
	w.end_arr();
}

/// A decoded resource as `{"kind": ..., ...}`.
pub fn decoded_json(w: &mut Writer, d: &Decoded) {
	w.begin_obj();
	match d {
		Decoded::GroupIcon(g) => {
			w.ks("kind", "groupIcon");
			w.kn("type", g.kind);
			w.ka("entries");
			for e in &g.entries {
				w.begin_obj();
				w.kn("width", e.width);
				w.kn("height", e.height);
				w.kn("colorCount", e.color_count);
				w.kn("planes", e.planes);
				w.kn("bitCount", e.bit_count);
				w.kn("bytesInRes", e.bytes_in_res);
				w.kn("id", e.id);
				w.end_obj();
			}
			w.end_arr();
		}
		Decoded::Icon(i) => {
			w.ks("kind", "icon");
			w.kb("png", i.png);
			w.kn("width", i.width);
			w.kn("height", i.height);
			w.kn("bitCount", i.bit_count);
			if let Some((x, y)) = i.hotspot {
				w.ka("hotspot");
				w.num(x);
				w.num(y);
				w.end_arr();
			}
		}
		Decoded::Bitmap(b) => {
			w.ks("kind", "bitmap");
			w.kn("headerSize", b.header_size);
			w.kn("width", b.width);
			w.kn("height", b.height);
			w.kn("planes", b.planes);
			w.kn("bitCount", b.bit_count);
			w.kn("compression", b.compression);
			w.kn("sizeImage", b.size_image);
			w.kn("colorsUsed", b.colors_used);
			w.kn("bitsOffset", b.bits_offset);
		}
		Decoded::Strings(list) => {
			w.ks("kind", "strings");
			w.ka("strings");
			for (id, s) in list {
				w.begin_arr();
				w.num(*id);
				w.wstr(s);
				w.end_arr();
			}
			w.end_arr();
		}
		Decoded::Version(v) => {
			w.ks("kind", "version");
			if let Some(f) = &v.fixed {
				let fv = f.file_version();
				let pv = f.product_version();
				w.ks("fileVersion", &format!("{}.{}.{}.{}", fv[0], fv[1], fv[2], fv[3]));
				w.ks("productVersion", &format!("{}.{}.{}.{}", pv[0], pv[1], pv[2], pv[3]));
				w.kn("fileFlags", f.file_flags);
				w.kn("fileOs", f.file_os);
				w.kn("fileType", f.file_type);
				w.kn("fileSubtype", f.file_subtype);
			}
			w.ka("stringTables");
			for t in &v.string_tables {
				w.begin_obj();
				w.kw("key", &t.key);
				w.ka("values");
				for (k, val) in &t.values {
					w.begin_arr();
					w.wstr(k);
					w.wstr(val);
					w.end_arr();
				}
				w.end_arr();
				w.end_obj();
			}
			w.end_arr();
			w.ka("translations");
			for (l, cp) in &v.translations {
				w.begin_arr();
				w.num(*l);
				w.num(*cp);
				w.end_arr();
			}
			w.end_arr();
		}
		Decoded::Accelerators(list) => {
			w.ks("kind", "accelerators");
			w.ka("entries");
			for a in list {
				w.begin_arr();
				w.num(a.flags);
				w.num(a.key);
				w.num(a.id);
				w.end_arr();
			}
			w.end_arr();
		}
		Decoded::Menu(m) => {
			w.ks("kind", "menu");
			w.kb("extended", m.extended);
			w.key("items");
			menu_items_json(w, &m.items);
		}
		Decoded::Dialog(d) => {
			w.ks("kind", "dialog");
			w.kb("extended", d.extended);
			w.kn("helpId", d.help_id);
			w.kn("exStyle", d.ex_style);
			w.kn("style", d.style);
			w.ka("rect");
			w.num(d.x);
			w.num(d.y);
			w.num(d.cx);
			w.num(d.cy);
			w.end_arr();
			w.key("menu");
			sz_or_ord(w, &d.menu);
			w.key("class");
			sz_or_ord(w, &d.class);
			w.kw("title", &d.title);
			if let Some(f) = &d.font {
				w.ko("font");
				w.kn("pointSize", f.point_size);
				w.kn("weight", f.weight);
				w.kn("italic", f.italic);
				w.kn("charset", f.charset);
				w.kw("face", &f.face);
				w.end_obj();
			}
			w.kn("declaredItems", d.declared_items);
			w.ka("items");
			for it in &d.items {
				w.begin_obj();
				w.kn("id", it.id);
				w.kn("style", it.style);
				w.kn("exStyle", it.ex_style);
				w.kn("helpId", it.help_id);
				w.ka("rect");
				w.num(it.x);
				w.num(it.y);
				w.num(it.cx);
				w.num(it.cy);
				w.end_arr();
				w.key("class");
				sz_or_ord(w, &it.class);
				w.key("title");
				sz_or_ord(w, &it.title);
				w.kn("extraLength", it.extra.len() as i64);
				w.end_obj();
			}
			w.end_arr();
		}
		Decoded::Messages(list) => {
			w.ks("kind", "messages");
			w.ka("messages");
			for m in list {
				w.begin_arr();
				w.num(m.id);
				w.wstr(&m.text);
				w.end_arr();
			}
			w.end_arr();
		}
		Decoded::Text(t) => {
			w.ks("kind", "text");
			w.ks("text", t);
		}
	}
	w.end_obj();
}
