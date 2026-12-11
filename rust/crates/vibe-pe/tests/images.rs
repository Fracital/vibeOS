//! Hand-built MZ, NE, PE32 and PE32+ images with every directory vibe-pe decodes, checked
//! field by field, plus truncation and JSON well-formedness checks.

use vibe_pe::json::{image_to_json, JsonOptions};
use vibe_pe::ne::{NeEntryKind, NeImage, NeRelocTarget};
use vibe_pe::pe::{relocs, Mapped, PeImage};
use vibe_pe::resource::{self, Layout};
use vibe_pe::{detect, parse, Format, Image, ResId};

struct Buf(Vec<u8>);

impl Buf {
	fn new(len: usize) -> Buf {
		Buf(vec![0; len])
	}
	fn u8(&mut self, o: usize, v: u8) {
		self.0[o] = v;
	}
	fn u16(&mut self, o: usize, v: u16) {
		self.0[o..o + 2].copy_from_slice(&v.to_le_bytes());
	}
	fn u32(&mut self, o: usize, v: u32) {
		self.0[o..o + 4].copy_from_slice(&v.to_le_bytes());
	}
	fn u64(&mut self, o: usize, v: u64) {
		self.0[o..o + 8].copy_from_slice(&v.to_le_bytes());
	}
	fn bytes(&mut self, o: usize, b: &[u8]) {
		self.0[o..o + b.len()].copy_from_slice(b);
	}
}

/// .rdata RVA 0x2000 lives at file offset 0x400.
fn rd(rva: u32) -> usize {
	(rva - 0x2000 + 0x400) as usize
}

fn build_pe(plus: bool) -> Vec<u8> {
	let mut b = Buf::new(0xa00);
	b.bytes(0, b"MZ");
	b.u16(2, 0x90);
	b.u16(4, 3);
	b.u16(8, 4);
	b.u32(0x3c, 0x80);
	b.bytes(0x80, b"PE\0\0");
	let c = 0x84;
	b.u16(c, if plus { 0x8664 } else { 0x14c });
	b.u16(c + 2, 2);
	b.u32(c + 4, 0x5f5e_1000);
	let opt_size: u16 = if plus { 240 } else { 224 };
	b.u16(c + 16, opt_size);
	b.u16(c + 18, 0x2102);
	let o = c + 20;
	b.u16(o, if plus { 0x20b } else { 0x10b });
	b.u8(o + 2, 14);
	b.u32(o + 16, 0x1000);
	b.u32(o + 20, 0x1000);
	if plus {
		b.u64(o + 24, 0x1_4000_0000);
	} else {
		b.u32(o + 24, 0x2000);
		b.u32(o + 28, 0x40_0000);
	}
	b.u32(o + 32, 0x1000);
	b.u32(o + 36, 0x200);
	b.u16(o + 40, 6);
	b.u16(o + 48, 6);
	b.u32(o + 56, 0x3000);
	b.u32(o + 60, 0x200);
	b.u16(o + 68, 2);
	b.u16(o + 70, 0x8160);
	let dirs = if plus {
		b.u64(o + 72, 0x10_0000);
		b.u64(o + 80, 0x1000);
		b.u32(o + 108, 16);
		o + 112
	} else {
		b.u32(o + 72, 0x10_0000);
		b.u32(o + 76, 0x1000);
		b.u32(o + 92, 16);
		o + 96
	};
	let dir = |b: &mut Buf, i: usize, rva: u32, size: u32| {
		b.u32(dirs + i * 8, rva);
		b.u32(dirs + i * 8 + 4, size);
	};
	dir(&mut b, 0, 0x2100, 0x100);
	dir(&mut b, 1, 0x2000, 40);
	dir(&mut b, 5, 0x2200, 12);
	dir(&mut b, 9, 0x2300, if plus { 40 } else { 24 });
	let s = o + opt_size as usize;
	b.bytes(s, b".text");
	b.u32(s + 8, 0x100);
	b.u32(s + 12, 0x1000);
	b.u32(s + 16, 0x200);
	b.u32(s + 20, 0x200);
	b.u32(s + 36, 0x6000_0020);
	b.bytes(s + 40, b".rdata");
	b.u32(s + 48, 0x600);
	b.u32(s + 52, 0x2000);
	b.u32(s + 56, 0x600);
	b.u32(s + 60, 0x400);
	b.u32(s + 76, 0x4000_0040);
	b.bytes(0x200, &[0x55, 0x8b, 0xec, 0xc3]);

	// imports: KERNEL32.dll!ExitProcess by name, ordinal 5
	b.u32(rd(0x2000), 0x2040);
	b.u32(rd(0x2000) + 12, 0x2080);
	b.u32(rd(0x2000) + 16, 0x2060);
	for table in [0x2040u32, 0x2060] {
		if plus {
			b.u64(rd(table), 0x20a0);
			b.u64(rd(table) + 8, 0x8000_0000_0000_0005);
		} else {
			b.u32(rd(table), 0x20a0);
			b.u32(rd(table) + 4, 0x8000_0005);
		}
	}
	b.bytes(rd(0x2080), b"KERNEL32.dll\0");
	b.u16(rd(0x20a0), 0x42);
	b.bytes(rd(0x20a2), b"ExitProcess\0");

	// exports: Alpha (code), Beta (forwarded to NTDLL.RtlBeta)
	let e = rd(0x2100);
	b.u32(e + 12, 0x2180);
	b.u32(e + 16, 1);
	b.u32(e + 20, 2);
	b.u32(e + 24, 2);
	b.u32(e + 28, 0x2140);
	b.u32(e + 32, 0x2150);
	b.u32(e + 36, 0x2160);
	b.u32(rd(0x2140), 0x1010);
	b.u32(rd(0x2144), 0x21a0);
	b.u32(rd(0x2150), 0x2190);
	b.u32(rd(0x2154), 0x2198);
	b.u16(rd(0x2160), 0);
	b.u16(rd(0x2162), 1);
	b.bytes(rd(0x2180), b"test.dll\0");
	b.bytes(rd(0x2190), b"Alpha\0");
	b.bytes(rd(0x2198), b"Beta\0");
	b.bytes(rd(0x21a0), b"NTDLL.RtlBeta\0");

	// one relocation block: HIGHLOW (or DIR64) at 0x1004 plus ABSOLUTE padding
	b.u32(rd(0x2200), 0x1000);
	b.u32(rd(0x2200) + 4, 12);
	b.u16(rd(0x2200) + 8, if plus { 0xa004 } else { 0x3004 });

	// TLS with one callback
	let base: u64 = if plus { 0x1_4000_0000 } else { 0x40_0000 };
	let t = rd(0x2300);
	if plus {
		b.u64(t, base + 0x2400);
		b.u64(t + 8, base + 0x2404);
		b.u64(t + 16, base + 0x2408);
		b.u64(t + 24, base + 0x2410);
		b.u32(t + 36, 0x0030_0000);
		b.u64(rd(0x2410), base + 0x1020);
	} else {
		b.u32(t, (base + 0x2400) as u32);
		b.u32(t + 4, (base + 0x2404) as u32);
		b.u32(t + 8, (base + 0x2408) as u32);
		b.u32(t + 12, (base + 0x2410) as u32);
		b.u32(t + 20, 0x0030_0000);
		b.u32(rd(0x2410), (base + 0x1020) as u32);
	}
	b.0
}

fn check_pe(data: &[u8], plus: bool) {
	assert_eq!(detect(data), Format::Pe);
	let img = PeImage::parse(data).expect("parse");
	assert_eq!(img.is_pe32_plus(), plus);
	assert!(img.is_dll());
	assert_eq!(img.coff.number_of_sections, 2);
	assert_eq!(img.sections[1].name, ".rdata");
	assert_eq!(img.optional.address_of_entry_point, 0x1000);
	assert_eq!(img.image_base(), if plus { 0x1_4000_0000 } else { 0x40_0000 });
	assert_eq!(img.optional.size_of_stack_reserve, 0x10_0000);
	assert_eq!(img.data_directories.len(), 16);

	assert_eq!(img.imports.len(), 1);
	let k = &img.imports[0];
	assert_eq!(k.dll_name, "KERNEL32.dll");
	assert!(!k.truncated);
	assert_eq!(k.functions.len(), 2);
	assert_eq!(k.functions[0].name.as_deref(), Some("ExitProcess"));
	assert_eq!(k.functions[0].hint, 0x42);
	assert_eq!(k.functions[0].iat_rva, 0x2060);
	assert_eq!(k.functions[1].ordinal, Some(5));
	assert_eq!(k.functions[1].iat_rva, if plus { 0x2068 } else { 0x2064 });

	let ex = img.exports.as_ref().expect("exports");
	assert_eq!(ex.dll_name, "test.dll");
	assert_eq!(ex.by_name("Alpha").map(|f| f.rva), Some(0x1010));
	assert_eq!(ex.by_name("Beta").and_then(|f| f.forwarder.clone()).as_deref(), Some("NTDLL.RtlBeta"));
	assert_eq!(ex.by_ordinal(2).map(|f| f.rva), Some(0x21a0));

	assert_eq!(img.relocations.len(), 1);
	let targets: Vec<_> = img.relocations[0].targets().collect();
	assert_eq!(targets, vec![(if plus { relocs::REL_DIR64 } else { relocs::REL_HIGHLOW }, 0x1004)]);

	let tls = img.tls.as_ref().expect("tls");
	let base = img.image_base();
	assert_eq!(tls.callbacks, vec![base + 0x1020]);
	assert!(!tls.callbacks_truncated);
	assert_eq!(tls.alignment(), 4);

	// mapping: header bytes, file-backed section bytes, zero-fill past raw data, unmapped
	assert_eq!(img.map_rva(0x10), Mapped::File { offset: 0x10, len: 0x200 - 0x10 });
	assert_eq!(img.rva_to_offset(0x1002), Some(0x202));
	assert!(matches!(img.map_rva(0x2500), Mapped::File { .. }));
	assert_eq!(img.map_rva(0x5000), Mapped::Unmapped);
	assert_eq!(img.read_u32(0x1000), Some(0xc3ec_8b55));
	assert!(img.anomalies.is_empty(), "{:?}", img.anomalies);
}

#[test]
fn pe32_all_directories() {
	check_pe(&build_pe(false), false);
}

#[test]
fn pe32_plus_all_directories() {
	check_pe(&build_pe(true), true);
}

#[test]
fn pe_zero_fill_maps_to_zero() {
	let mut d = build_pe(false);
	// .text VirtualSize 0x1800 with 0x200 raw bytes: RVA 0x1400 is zero-fill
	d[0x178 + 8..0x178 + 12].copy_from_slice(&0x1800u32.to_le_bytes());
	let img = PeImage::parse(&d).unwrap();
	assert!(matches!(img.map_rva(0x1400), Mapped::Zero { .. }));
	assert_eq!(img.read_u32(0x1400), Some(0));
	assert_eq!(img.rva_to_offset_ts(0x1400), None);
}

#[test]
fn pe_header_errors_match_ts_messages() {
	let d = build_pe(false);
	assert_eq!(PeImage::parse(&d[..0x20]).unwrap_err().message, "File too small to contain a valid DOS header");
	let mut bad = d.clone();
	bad[0x80] = b'X';
	assert!(PeImage::parse(&bad).unwrap_err().message.starts_with("Invalid PE signature at 0x80"));
	let mut opt = d.clone();
	opt[0x98] = 0x07;
	opt[0x99] = 0x01;
	assert_eq!(PeImage::parse(&opt).unwrap_err().message, "Unsupported Optional Header magic: 0x107");
	// a section table cut off mid-entry
	assert!(PeImage::parse(&d[..0x1a0]).unwrap_err().message.starts_with("Truncated section header 1"));
}

#[test]
fn pe_every_prefix_parses_without_panic() {
	for plus in [false, true] {
		let d = build_pe(plus);
		for n in 0..=d.len() {
			let _ = parse(&d[..n]);
			let _ = image_to_json(&d[..n], &JsonOptions { decode_resources: true, ..Default::default() });
		}
	}
}

#[test]
fn pe_json_is_valid_and_carries_fields() {
	let d = build_pe(true);
	let j = image_to_json(&d, &JsonOptions::default());
	json_check(&j);
	assert!(j.contains("\"imageBase\":\"0x140000000\""));
	assert!(j.contains("\"dllName\":\"KERNEL32.dll\""));
	assert!(j.contains("\"forwarder\":\"NTDLL.RtlBeta\""));
	let e = image_to_json(b"not an exe", &JsonOptions::default());
	json_check(&e);
	assert!(e.starts_with("{\"error\":"));
}

// ---- NE ----------------------------------------------------------------------------

fn build_ne() -> Vec<u8> {
	let mut b = Buf::new(0x160);
	b.bytes(0, b"MZ");
	b.u32(0x3c, 0x40);
	let n = 0x40;
	b.bytes(n, b"NE");
	b.u8(n + 2, 5);
	b.u8(n + 3, 10);
	b.u16(n + 0x04, 0x81);
	b.u16(n + 0x06, 7);
	b.u8(n + 0x0c, 0x02);
	b.u16(n + 0x0e, 0);
	b.u16(n + 0x14, 0x10);
	b.u16(n + 0x16, 1);
	b.u16(n + 0x1c, 1);
	b.u16(n + 0x1e, 1);
	b.u16(n + 0x20, 12);
	b.u16(n + 0x22, 0x40);
	b.u16(n + 0x24, 0x48);
	b.u16(n + 0x26, 0x60);
	b.u16(n + 0x28, 0x70);
	b.u16(n + 0x2a, 0x72);
	b.u32(n + 0x2c, 0xc8);
	b.u16(n + 0x32, 4);
	b.u8(n + 0x36, 2);
	b.u8(n + 0x3e, 10);
	b.u8(n + 0x3f, 3);
	// segment table: one code segment at sector 0x10 (file 0x100), 0x20 bytes, relocations
	b.u16(n + 0x40, 0x10);
	b.u16(n + 0x42, 0x20);
	b.u16(n + 0x44, 0x0100);
	b.u16(n + 0x46, 0x20);
	// resource table: shift 4, RT_STRING block 1 at 0x140, 32 bytes
	b.u16(n + 0x48, 4);
	b.u16(n + 0x4a, 0x8006);
	b.u16(n + 0x4c, 1);
	b.u16(n + 0x52, 0x14);
	b.u16(n + 0x54, 2);
	b.u16(n + 0x56, 0x30);
	b.u16(n + 0x58, 0x8001);
	// resident names
	b.bytes(n + 0x60, b"\x04TEST\0\0\x05ALPHA\x01\0\0");
	// module refs and imported names
	b.u16(n + 0x70, 1);
	b.bytes(n + 0x72, b"\0\x06KERNEL\x06FOOBAR");
	// entry table: one fixed entry in segment 1 at 0x10
	b.bytes(n + 0x81, &[1, 1, 1, 0x10, 0, 0, 0]);
	// nonresident names
	b.bytes(0xc8, b"\x08TEST APP\0\0\0");
	// segment relocations at 0x120
	b.u16(0x120, 2);
	b.bytes(0x122, &[3, 1, 4, 0, 1, 0, 5, 0]);
	b.bytes(0x12a, &[3, 2, 8, 0, 1, 0, 8, 0]);
	// string block 1: "Hello" then 15 empty strings
	b.bytes(0x140, b"\x05Hello");
	b.0
}

#[test]
fn ne_all_tables() {
	let d = build_ne();
	assert_eq!(detect(&d), Format::Ne);
	let img = NeImage::parse(&d).unwrap();
	assert_eq!(img.module_name, "TEST");
	assert_eq!(img.description, "TEST APP");
	assert_eq!(img.module_refs, vec!["KERNEL".to_string()]);
	assert_eq!(img.header.align_shift, 4);
	assert_eq!(img.header.expected_windows_version_major, 3);
	assert_eq!(img.header.expected_windows_version_minor, 10);
	let s = &img.segments[0];
	assert_eq!((s.file_offset, s.data_length, s.data_present), (0x100, 0x20, true));
	assert_eq!(s.relocations.len(), 2);
	assert_eq!(s.relocations[0].target, NeRelocTarget::ImportOrdinal { module_index: 1, ordinal: 5 });
	assert!(matches!(&s.relocations[1].target, NeRelocTarget::ImportName { name, .. } if name == "FOOBAR"));
	assert_eq!(img.entries.len(), 1);
	assert_eq!((img.entries[0].kind, img.entries[0].segment, img.entries[0].offset), (NeEntryKind::Fixed, 1, 0x10));
	assert_eq!(img.resident_names[1].name, "ALPHA");
	let res: Vec<_> = img.resources_of_type(6).collect();
	assert_eq!(res.len(), 1);
	assert_eq!((res[0].file_offset, res[0].length, res[0].id.clone()), (0x140, 0x20, ResId::Id(1)));
	let data = img.resource_data(&d, res[0]).unwrap();
	let strings = resource::parse_string_table(data, 1, Layout::Ne);
	assert_eq!(strings.len(), 1);
	assert_eq!((strings[0].0, strings[0].1.to_string_lossy()), (0, "Hello".to_string()));
	let j = image_to_json(&d, &JsonOptions { decode_resources: true, ..Default::default() });
	json_check(&j);
	assert!(j.contains("\"procName\":\"FOOBAR\""));
	assert!(j.contains("\"kind\":\"strings\""));
	for n in 0..=d.len() {
		let _ = image_to_json(&d[..n], &JsonOptions { decode_resources: true, ..Default::default() });
	}
}

#[test]
fn mz_plain_dos() {
	let mut b = Buf::new(0x60);
	b.bytes(0, b"MZ");
	b.u16(2, 0x60);
	b.u16(4, 1);
	b.u16(6, 1);
	b.u16(8, 2);
	b.u16(0x18, 0x1c);
	b.u16(0x1c, 0x0003);
	b.u16(0x1e, 0x0000);
	let d = b.0;
	assert_eq!(detect(&d), Format::Mz);
	let Ok(Image::Mz(m)) = parse(&d) else { panic!("not mz") };
	assert_eq!(m.relocations.len(), 1);
	assert_eq!(m.relocations[0].offset, 3);
	assert_eq!(m.image_offset, 32);
	assert_eq!(m.image_size, 0x60 - 32);
}

// ---- resources ---------------------------------------------------------------------

fn w16(s: &str) -> Vec<u8> {
	let mut v: Vec<u8> = s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
	v.extend_from_slice(&[0, 0]);
	v
}

fn pad4(v: &mut Vec<u8>) {
	while v.len() % 4 != 0 {
		v.push(0);
	}
}

#[test]
fn win32_string_table() {
	let mut d = Vec::new();
	d.extend_from_slice(&0u16.to_le_bytes());
	d.extend_from_slice(&3u16.to_le_bytes());
	d.extend(w16("Abc")[..6].iter());
	for _ in 0..14 {
		d.extend_from_slice(&0u16.to_le_bytes());
	}
	let s = resource::parse_string_table(&d, 2, Layout::Win32);
	assert_eq!(s.len(), 1);
	assert_eq!(s[0].0, 17);
	assert_eq!(s[0].1.to_string_lossy(), "Abc");
}

#[test]
fn win32_menus_standard_and_extended() {
	let mut d = vec![0, 0, 0, 0];
	d.extend_from_slice(&0x10u16.to_le_bytes());
	d.extend(w16("&File"));
	d.extend_from_slice(&0u16.to_le_bytes());
	d.extend_from_slice(&100u16.to_le_bytes());
	d.extend(w16("&Open"));
	d.extend_from_slice(&0x80u16.to_le_bytes());
	d.extend_from_slice(&101u16.to_le_bytes());
	d.extend(w16("E&xit"));
	d.extend_from_slice(&0x90u16.to_le_bytes());
	d.extend(w16("&Help"));
	d.extend_from_slice(&0x80u16.to_le_bytes());
	d.extend_from_slice(&200u16.to_le_bytes());
	d.extend(w16("&About"));
	let m = resource::parse_menu(&d, Layout::Win32).unwrap();
	assert!(!m.extended);
	assert_eq!(m.items.len(), 2);
	assert_eq!(m.items[0].children.len(), 2);
	assert_eq!(m.items[0].children[1].id, 101);
	assert_eq!(m.items[1].children[0].text.to_string_lossy(), "&About");

	let mut x = vec![1, 0, 4, 0, 0, 0, 0, 0];
	let item = |x: &mut Vec<u8>, id: u32, res: u16, text: &str| {
		x.extend_from_slice(&0u32.to_le_bytes());
		x.extend_from_slice(&0u32.to_le_bytes());
		x.extend_from_slice(&id.to_le_bytes());
		x.extend_from_slice(&res.to_le_bytes());
		x.extend(w16(text));
		pad4(x);
	};
	item(&mut x, 0, 0x01, "&View");
	x.extend_from_slice(&7u32.to_le_bytes());
	item(&mut x, 300, 0x80, "&Zoom");
	item(&mut x, 400, 0x80, "&Last");
	let m = resource::parse_menu(&x, Layout::Win32).unwrap();
	assert!(m.extended);
	assert_eq!(m.items.len(), 2);
	assert_eq!(m.items[0].help_id, 7);
	assert_eq!(m.items[0].children[0].id, 300);
	assert_eq!(m.items[1].id, 400);
}

#[test]
fn win32_dialog_classic_and_ex() {
	let mut d = Vec::new();
	d.extend_from_slice(&(0x80c8_0000u32 | 0x40).to_le_bytes());
	d.extend_from_slice(&0u32.to_le_bytes());
	d.extend_from_slice(&1u16.to_le_bytes());
	for v in [10i16, 20, 200, 100] {
		d.extend_from_slice(&v.to_le_bytes());
	}
	d.extend_from_slice(&[0, 0, 0, 0]);
	d.extend(w16("About"));
	d.extend_from_slice(&8u16.to_le_bytes());
	d.extend(w16("MS Sans Serif"));
	pad4(&mut d);
	d.extend_from_slice(&0x5001_0001u32.to_le_bytes());
	d.extend_from_slice(&0u32.to_le_bytes());
	for v in [5i16, 6, 50, 14] {
		d.extend_from_slice(&v.to_le_bytes());
	}
	d.extend_from_slice(&1u16.to_le_bytes());
	d.extend_from_slice(&[0xff, 0xff, 0x80, 0x00]);
	d.extend(w16("OK"));
	d.extend_from_slice(&0u16.to_le_bytes());
	let dlg = resource::parse_dialog(&d, Layout::Win32).unwrap();
	assert!(!dlg.extended);
	assert_eq!(dlg.title.to_string_lossy(), "About");
	assert_eq!(dlg.font.as_ref().unwrap().face.to_string_lossy(), "MS Sans Serif");
	assert_eq!(dlg.items.len(), 1);
	assert_eq!(dlg.items[0].class, resource::SzOrOrd::Ordinal(0x80));
	assert_eq!(dlg.items[0].id, 1);

	let mut x = vec![1, 0, 0xff, 0xff];
	x.extend_from_slice(&0u32.to_le_bytes());
	x.extend_from_slice(&0u32.to_le_bytes());
	x.extend_from_slice(&0x48u32.to_le_bytes());
	x.extend_from_slice(&1u16.to_le_bytes());
	for v in [0i16, 0, 100, 50] {
		x.extend_from_slice(&v.to_le_bytes());
	}
	x.extend_from_slice(&[0, 0, 0, 0]);
	x.extend(w16("Ex"));
	x.extend_from_slice(&9u16.to_le_bytes());
	x.extend_from_slice(&400u16.to_le_bytes());
	x.extend_from_slice(&[0, 1]);
	x.extend(w16("Segoe UI"));
	pad4(&mut x);
	x.extend_from_slice(&0u32.to_le_bytes());
	x.extend_from_slice(&0u32.to_le_bytes());
	x.extend_from_slice(&0x5000_0000u32.to_le_bytes());
	for v in [1i16, 2, 3, 4] {
		x.extend_from_slice(&v.to_le_bytes());
	}
	x.extend_from_slice(&1000u32.to_le_bytes());
	x.extend(w16("SysListView32"));
	x.extend_from_slice(&[0, 0]);
	x.extend_from_slice(&0u16.to_le_bytes());
	let dlg = resource::parse_dialog(&x, Layout::Win32).unwrap();
	assert!(dlg.extended);
	let f = dlg.font.as_ref().unwrap();
	assert_eq!((f.point_size, f.weight, f.charset), (9, 400, 1));
	assert_eq!(dlg.items[0].id, 1000);
	assert_eq!(dlg.items[0].class, resource::SzOrOrd::Name(vibe_pe::WStr("SysListView32".encode_utf16().collect())));
	assert_eq!(dlg.items[0].title, resource::SzOrOrd::None);
}

#[test]
fn ne_dialog_and_menu() {
	let mut d = Vec::new();
	d.extend_from_slice(&0x80c8_0040u32.to_le_bytes());
	d.push(1);
	for v in [1i16, 2, 120, 60] {
		d.extend_from_slice(&v.to_le_bytes());
	}
	d.push(0);
	d.push(0);
	d.extend_from_slice(b"Title\0");
	d.extend_from_slice(&8u16.to_le_bytes());
	d.extend_from_slice(b"Helv\0");
	for v in [4i16, 5, 40, 12] {
		d.extend_from_slice(&v.to_le_bytes());
	}
	d.extend_from_slice(&2u16.to_le_bytes());
	d.extend_from_slice(&0x5001_0000u32.to_le_bytes());
	d.push(0x80);
	d.extend_from_slice(b"Cancel\0");
	d.push(0);
	let dlg = resource::parse_dialog(&d, Layout::Ne).unwrap();
	assert_eq!(dlg.title.to_string_lossy(), "Title");
	assert_eq!(dlg.items.len(), 1);
	assert_eq!(dlg.items[0].id, 2);
	assert_eq!(dlg.items[0].title, resource::SzOrOrd::Name(vibe_pe::WStr::from_latin1(b"Cancel")));

	let mut m = vec![0, 0, 0, 0];
	m.extend_from_slice(&0x90u16.to_le_bytes());
	m.extend_from_slice(b"&Game\0");
	m.extend_from_slice(&0x80u16.to_le_bytes());
	m.extend_from_slice(&5u16.to_le_bytes());
	m.extend_from_slice(b"&New\0");
	let menu = resource::parse_menu(&m, Layout::Ne).unwrap();
	assert_eq!(menu.items[0].children[0].id, 5);
}

#[test]
fn win32_version_info() {
	fn node(key: &str, value: &[u8], text: bool, children: &[Vec<u8>]) -> Vec<u8> {
		let mut v = vec![0, 0, 0, 0];
		let vlen = if text { value.len() / 2 } else { value.len() };
		v[2..4].copy_from_slice(&(vlen as u16).to_le_bytes());
		v.extend_from_slice(&(text as u16).to_le_bytes());
		v.extend(w16(key));
		pad4(&mut v);
		v.extend_from_slice(value);
		pad4(&mut v);
		for c in children {
			v.extend_from_slice(c);
			pad4(&mut v);
		}
		let n = v.len() as u16;
		v[0..2].copy_from_slice(&n.to_le_bytes());
		v
	}
	let mut fixed = vec![0u8; 52];
	fixed[0..4].copy_from_slice(&0xfeef_04bdu32.to_le_bytes());
	fixed[8..12].copy_from_slice(&0x0005_0001u32.to_le_bytes());
	fixed[12..16].copy_from_slice(&0x0A28_0000u32.to_le_bytes());
	let s = node("FileDescription", &w16("Notepad"), true, &[]);
	let table = node("040904B0", &[], true, &[s]);
	let sfi = node("StringFileInfo", &[], true, &[table]);
	let tr = node("Translation", &[0x09, 0x04, 0xb0, 0x04], false, &[]);
	let vfi = node("VarFileInfo", &[], true, &[tr]);
	let root = node("VS_VERSION_INFO", &fixed, false, &[sfi, vfi]);
	let v = resource::parse_version(&root, Layout::Win32).unwrap();
	assert_eq!(v.fixed.unwrap().file_version(), [5, 1, 2600, 0]);
	assert_eq!(v.string("FileDescription").as_deref(), Some("Notepad"));
	assert_eq!(v.translations, vec![(0x409, 0x4b0)]);
	for n in 0..root.len() {
		let _ = resource::parse_version(&root[..n], Layout::Win32);
	}
}

#[test]
fn accelerators_messages_groups() {
	let mut a = Vec::new();
	for (f, k, id) in [(0x09u16, 0x4fu16, 100u16), (0x89, 0x53, 101)] {
		a.extend_from_slice(&f.to_le_bytes());
		a.extend_from_slice(&k.to_le_bytes());
		a.extend_from_slice(&id.to_le_bytes());
		a.extend_from_slice(&0u16.to_le_bytes());
	}
	a.extend_from_slice(&[0xff; 8]);
	let acc = resource::parse_accelerators(&a, Layout::Win32);
	assert_eq!(acc.len(), 2);
	assert_eq!(acc[1].id, 101);

	let mut m = Vec::new();
	m.extend_from_slice(&1u32.to_le_bytes());
	m.extend_from_slice(&0x10u32.to_le_bytes());
	m.extend_from_slice(&0x11u32.to_le_bytes());
	m.extend_from_slice(&16u32.to_le_bytes());
	m.extend_from_slice(&12u16.to_le_bytes());
	m.extend_from_slice(&0u16.to_le_bytes());
	m.extend_from_slice(b"Hi!\0\0\0\0\0");
	let mut u = w16("Ok");
	u.extend_from_slice(&[0, 0]);
	m.extend_from_slice(&((u.len() + 4) as u16).to_le_bytes());
	m.extend_from_slice(&1u16.to_le_bytes());
	m.extend(u);
	let msgs = resource::parse_message_table(&m);
	assert_eq!(msgs.len(), 2);
	assert_eq!((msgs[0].id, msgs[0].text.to_string_lossy()), (0x10, "Hi!".to_string()));
	assert_eq!((msgs[1].id, msgs[1].unicode, msgs[1].text.to_string_lossy()), (0x11, true, "Ok".to_string()));

	let mut g = vec![0, 0, 1, 0, 1, 0];
	g.extend_from_slice(&[32, 32, 16, 0, 1, 0, 4, 0, 0xe8, 2, 0, 0, 7, 0]);
	let grp = resource::parse_group_icon(&g).unwrap();
	assert_eq!(grp.entries[0].id, 7);
	assert_eq!(grp.entries[0].bytes_in_res, 0x2e8);

	let mut dib = vec![0u8; 40];
	dib[0] = 40;
	dib[4] = 32;
	dib[8] = 64;
	dib[12] = 1;
	dib[14] = 4;
	let icon = resource::parse_icon_image(&dib, false).unwrap();
	assert_eq!((icon.width, icon.height, icon.bit_count), (32, 32, 4));
	assert_eq!(icon.bitmap.unwrap().bits_offset, 40 + 64);
}

#[test]
fn json_escapes_round_trip_units() {
	let mut w = vibe_pe::json::Writer::new();
	w.begin_obj();
	w.kw("s", &vibe_pe::WStr(vec![0x41, 0x22, 0x5c, 0xd800, 0xe9, 0x0a]));
	w.ka("a");
	w.num(1);
	w.hex64(u64::MAX);
	w.null();
	w.end_arr();
	w.end_obj();
	let s = w.finish();
	assert_eq!(s, "{\"s\":\"A\\\"\\\\\\ud800\\u00e9\\n\",\"a\":[1,\"0xffffffffffffffff\",null]}");
	json_check(&s);
}

// ---- a strict JSON syntax check (no serde in this crate) ---------------------------

fn json_check(s: &str) {
	let b = s.as_bytes();
	let end = value(b, ws(b, 0)).unwrap_or_else(|| panic!("invalid JSON: {s}"));
	assert_eq!(ws(b, end), b.len(), "trailing data in JSON");
}

fn ws(b: &[u8], mut i: usize) -> usize {
	while i < b.len() && matches!(b[i], b' ' | b'\n' | b'\r' | b'\t') {
		i += 1;
	}
	i
}

fn value(b: &[u8], i: usize) -> Option<usize> {
	match *b.get(i)? {
		b'{' => {
			let mut i = ws(b, i + 1);
			if b.get(i) == Some(&b'}') {
				return Some(i + 1);
			}
			loop {
				i = string(b, i)?;
				i = ws(b, i);
				if b.get(i) != Some(&b':') {
					return None;
				}
				i = ws(b, value(b, ws(b, i + 1))?);
				match b.get(i)? {
					b',' => i = ws(b, i + 1),
					b'}' => return Some(i + 1),
					_ => return None,
				}
			}
		}
		b'[' => {
			let mut i = ws(b, i + 1);
			if b.get(i) == Some(&b']') {
				return Some(i + 1);
			}
			loop {
				i = ws(b, value(b, i)?);
				match b.get(i)? {
					b',' => i = ws(b, i + 1),
					b']' => return Some(i + 1),
					_ => return None,
				}
			}
		}
		b'"' => string(b, i),
		b't' => b[i..].starts_with(b"true").then_some(i + 4),
		b'f' => b[i..].starts_with(b"false").then_some(i + 5),
		b'n' => b[i..].starts_with(b"null").then_some(i + 4),
		b'-' | b'0'..=b'9' => {
			let mut j = i + 1;
			while j < b.len() && b[j].is_ascii_digit() {
				j += 1;
			}
			Some(j)
		}
		_ => None,
	}
}

fn string(b: &[u8], i: usize) -> Option<usize> {
	if b.get(i) != Some(&b'"') {
		return None;
	}
	let mut j = i + 1;
	loop {
		match *b.get(j)? {
			b'"' => return Some(j + 1),
			b'\\' => {
				match *b.get(j + 1)? {
					b'u' => {
						if !b.get(j + 2..j + 6)?.iter().all(|c| c.is_ascii_hexdigit()) {
							return None;
						}
						j += 6;
					}
					b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => j += 2,
					_ => return None,
				}
			}
			c if c < 0x20 || c > 0x7e => return None,
			_ => j += 1,
		}
	}
}
