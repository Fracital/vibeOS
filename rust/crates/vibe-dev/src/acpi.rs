//! src/dos/acpi.ts: the ACPI 2.0 tables (RSDP, RSDT, XSDT, FADT, FACS, MADT, HPET and a
//! DSDT whose AML defines \_S5, \_SB.PCI0 with _CRS and _PRT, and the ISA devices) and the
//! PIIX4-style power management device (SMI_CMD 0xB2, PM1a_EVT 0x600, PM1a_CNT 0x604,
//! PM_TMR 0x608, reset register 0xCF9).
//!
//! AcpiPmDevice callbacks:
//! - onSci(): `IrqSink::raise(9)`, which is what vibeDos does (memory.raiseIrq(ACPI_SCI_INT)
//!   and a CPU wake).
//! - onSleep(typ), onPowerOff(), onReset(): `AcpiPm::events`. vibeDos halts and terminates
//!   the CPU on power off and requests a system reset on reset.
//! - nowNs(): `ctx.now_ns` on each port access. The PM timer counts (now - base) plus the
//!   time added with advance_ns, as the TS does with performance.now() and advanceNs.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource};
use crate::hpet::{HPET_BASE, HPET_GCAP_LO};
use crate::snapshot::num;

pub const ACPI_OEM_ID: &str = "VIBEOS";
pub const ACPI_OEM_TABLE_ID: &str = "VIBEOS  ";
pub const ACPI_CREATOR_ID: &str = "VBOS";
pub const ACPI_LAPIC_ADDR: u32 = 0xFEE0_0000;
pub const ACPI_IOAPIC_ADDR: u32 = 0xFEC0_0000;
pub const ACPI_HPET_ADDR: u32 = HPET_BASE as u32;
pub const ACPI_HPET_MIN_TICK: u16 = 128;
pub const ACPI_SCI_INT: u8 = 9;
pub const ACPI_SMI_CMD_PORT: u16 = 0xB2;
pub const ACPI_ENABLE_CMD: u8 = 0xF1;
pub const ACPI_DISABLE_CMD: u8 = 0xF0;
pub const ACPI_PM1A_EVT_BLK: u16 = 0x600;
pub const ACPI_PM1A_CNT_BLK: u16 = 0x604;
pub const ACPI_PM_TMR_BLK: u16 = 0x608;
pub const ACPI_PM1_EVT_LEN: u8 = 4;
pub const ACPI_PM1_CNT_LEN: u8 = 2;
pub const ACPI_PM_TMR_LEN: u8 = 4;
pub const ACPI_RESET_REG_PORT: u16 = 0xCF9;
pub const ACPI_RESET_VALUE: u8 = 0x06;
pub const ACPI_PM_TMR_FREQ_HZ: f64 = 3_579_545.0;

pub const ACPI_PM1_CNT_SCI_EN: u32 = 1;
const PM1_CNT_SLP_TYP_SHIFT: u32 = 10;
const PM1_CNT_SLP_TYP_MASK: u32 = 7 << PM1_CNT_SLP_TYP_SHIFT;
const PM1_CNT_SLP_EN: u32 = 1 << 13;
pub const ACPI_PM1_STS_TMR_STS: u32 = 1;
pub const ACPI_PM1_STS_PWRBTN_STS: u32 = 1 << 8;
pub const ACPI_PM1_STS_WAK_STS: u32 = 1 << 15;
const ACPI_S5_SLP_TYP: u32 = 0;

/// 8-bit sum of `buf` (acpiChecksum); a valid table sums to 0.
pub fn acpi_checksum(buf: &[u8]) -> u8 {
	buf.iter().fold(0u8, |s, b| s.wrapping_add(*b))
}

fn finalize_checksum(buf: &mut [u8], at: usize, start: usize, len: usize) {
	buf[at] = 0;
	let s = acpi_checksum(&buf[start..start + len]);
	buf[at] = 0u8.wrapping_sub(s);
}

fn ascii(buf: &mut [u8], off: usize, s: &str, len: usize) {
	let b = s.as_bytes();
	for i in 0..len {
		buf[off + i] = if i < b.len() { b[i] & 0x7F } else { 0x20 };
	}
}

fn w16(buf: &mut [u8], off: usize, v: u32) {
	buf[off..off + 2].copy_from_slice(&(v as u16).to_le_bytes());
}

fn w32(buf: &mut [u8], off: usize, v: u32) {
	buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
}

fn w64(buf: &mut [u8], off: usize, v: u64) {
	buf[off..off + 8].copy_from_slice(&v.to_le_bytes());
}

fn gas(buf: &mut [u8], off: usize, space: u8, width: u8, bit_off: u8, access: u8, addr: u64) {
	buf[off] = space;
	buf[off + 1] = width;
	buf[off + 2] = bit_off;
	buf[off + 3] = access;
	w64(buf, off + 4, addr);
}

fn sdt_header(buf: &mut [u8], sig: &str, rev: u8) {
	ascii(buf, 0, sig, 4);
	let len = buf.len() as u32;
	w32(buf, 4, len);
	buf[8] = rev;
	buf[9] = 0;
	ascii(buf, 10, ACPI_OEM_ID, 6);
	ascii(buf, 16, ACPI_OEM_TABLE_ID, 8);
	w32(buf, 24, 1);
	ascii(buf, 28, ACPI_CREATOR_ID, 4);
	w32(buf, 32, 1);
}

fn align_up(v: u32, a: u32) -> u32 {
	let r = v % a;
	if r == 0 { v } else { v + (a - r) }
}

/// The 32-bit compressed form of a 7-character EISA ID such as "PNP0A03".
pub fn encode_eisa_id(id: &str) -> Result<u32, String> {
	let b = id.as_bytes();
	if b.len() != 7 {
		return Err(format!("Invalid EISAID length: {}", id));
	}
	let c0 = (b[0] as u32).wrapping_sub(0x40);
	let c1 = (b[1] as u32).wrapping_sub(0x40);
	let c2 = (b[2] as u32).wrapping_sub(0x40);
	// parseInt(id.slice(3), 16): leading hex digits, NaN (0 after the shifts) if none
	let digits: String = id[3..].chars().take_while(|c| c.is_ascii_hexdigit()).collect();
	let prod = u32::from_str_radix(&digits, 16).unwrap_or(0);
	let b0 = ((c0 & 0x1F) << 2) | ((c1 & 0x18) >> 3);
	let b1 = ((c1 & 0x07) << 5) | (c2 & 0x1F);
	let b2 = (prod >> 8) & 0xFF;
	let b3 = prod & 0xFF;
	Ok(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
}

fn eisa(id: &str) -> u32 {
	encode_eisa_id(id).expect("7-character EISA ID")
}

fn cat(parts: &[&[u8]]) -> Vec<u8> {
	parts.concat()
}

/// PkgLength (ACPI 20.2.4), which counts its own bytes.
fn pkg_length(content: usize) -> Vec<u8> {
	if content + 1 <= 0x3F {
		return vec![(content + 1) as u8];
	}
	if content + 2 <= 0xFFF {
		let l = content + 2;
		return vec![(1 << 6) | (l & 0xF) as u8, (l >> 4) as u8];
	}
	if content + 3 <= 0xF_FFFF {
		let l = content + 3;
		return vec![(2 << 6) | (l & 0xF) as u8, (l >> 4) as u8, (l >> 12) as u8];
	}
	let l = content + 4;
	vec![(3 << 6) | (l & 0xF) as u8, (l >> 4) as u8, (l >> 12) as u8, (l >> 20) as u8]
}

fn name_seg(name: &str) -> [u8; 4] {
	let b = name.as_bytes();
	let mut out = [0x5F; 4];
	for i in 0..4 {
		if i < b.len() {
			out[i] = b[i] & 0x7F;
		}
	}
	out
}

fn name_string(path: &str) -> Vec<u8> {
	let mut out = Vec::new();
	let mut rest = path;
	if let Some(r) = rest.strip_prefix('\\') {
		out.push(0x5C);
		rest = r;
	}
	let segs: Vec<&str> = rest.split('.').filter(|s| !s.is_empty()).collect();
	match segs.len() {
		0 => {}
		1 => out.extend_from_slice(&name_seg(segs[0])),
		2 => {
			out.push(0x2E);
			out.extend_from_slice(&name_seg(segs[0]));
			out.extend_from_slice(&name_seg(segs[1]));
		}
		n => {
			out.push(0x2F);
			out.push(n as u8);
			for s in segs {
				out.extend_from_slice(&name_seg(s));
			}
		}
	}
	out
}

fn aml_integer(v: u32) -> Vec<u8> {
	match v {
		0 => vec![0x00],
		1 => vec![0x01],
		2..=0xFF => vec![0x0A, v as u8],
		0x100..=0xFFFF => vec![0x0B, v as u8, (v >> 8) as u8],
		_ => aml_dword(v),
	}
}

fn aml_dword(v: u32) -> Vec<u8> {
	let mut o = vec![0x0C];
	o.extend_from_slice(&v.to_le_bytes());
	o
}

fn aml_buffer(data: &[u8]) -> Vec<u8> {
	let body = cat(&[&aml_integer(data.len() as u32), data]);
	cat(&[&[0x11], &pkg_length(body.len()), &body])
}

fn aml_package(elements: &[Vec<u8>]) -> Vec<u8> {
	let mut body = vec![elements.len() as u8];
	for e in elements {
		body.extend_from_slice(e);
	}
	cat(&[&[0x12], &pkg_length(body.len()), &body])
}

fn aml_name(name: &str, value: &[u8]) -> Vec<u8> {
	cat(&[&[0x08], &name_string(name), value])
}

fn aml_scope(name: &str, items: &[Vec<u8>]) -> Vec<u8> {
	let mut body = name_string(name);
	for i in items {
		body.extend_from_slice(i);
	}
	cat(&[&[0x10], &pkg_length(body.len()), &body])
}

fn aml_device(name: &str, items: &[Vec<u8>]) -> Vec<u8> {
	let mut body = name_string(name);
	for i in items {
		body.extend_from_slice(i);
	}
	cat(&[&[0x5B, 0x82], &pkg_length(body.len()), &body])
}

fn res_word(kind: u8, flags: u8, min: u32, max: u32) -> Vec<u8> {
	let mut b = vec![0u8; 16];
	b[0] = 0x88;
	w16(&mut b, 1, 13);
	b[3] = kind;
	b[4] = 0x0C;
	b[5] = flags;
	w16(&mut b, 6, 0);
	w16(&mut b, 8, min);
	w16(&mut b, 10, max);
	w16(&mut b, 12, 0);
	w16(&mut b, 14, max.wrapping_sub(min).wrapping_add(1));
	b
}

fn res_dword_memory(min: u32, max: u32) -> Vec<u8> {
	let mut b = vec![0u8; 26];
	b[0] = 0x87;
	w16(&mut b, 1, 23);
	b[3] = 0;
	b[4] = 0x0C;
	b[5] = 0x01;
	w32(&mut b, 10, min);
	w32(&mut b, 14, max);
	w32(&mut b, 22, max.wrapping_sub(min).wrapping_add(1));
	b
}

fn res_memory32_fixed(base: u32, len: u32) -> Vec<u8> {
	let mut b = vec![0u8; 12];
	b[0] = 0x86;
	w16(&mut b, 1, 9);
	b[3] = 0x01;
	w32(&mut b, 4, base);
	w32(&mut b, 8, len);
	b
}

fn res_io_port(base: u32, len: u8) -> Vec<u8> {
	let mut b = vec![0u8; 8];
	b[0] = 0x47;
	b[1] = 0x01;
	w16(&mut b, 2, base);
	w16(&mut b, 4, base);
	b[6] = 0x01;
	b[7] = len;
	b
}

fn res_irq(irq: u32) -> Vec<u8> {
	let m = (1u32 << (irq & 0xF)) & 0xFFFF;
	vec![0x22, m as u8, (m >> 8) as u8]
}

fn resource_template(descs: &[Vec<u8>]) -> Vec<u8> {
	let mut all = descs.concat();
	all.extend_from_slice(&[0x79, 0x00]);
	aml_buffer(&all)
}

/// The DSDT AML body (buildDsdtAml).
pub fn build_dsdt_aml(hpet_addr: u32) -> Vec<u8> {
	let s5 = aml_name("\\_S5", &aml_package(&[aml_integer(0), aml_integer(0), aml_integer(0), aml_integer(0)]));
	let pci0_crs = aml_name("_CRS", &resource_template(&[res_word(0x02, 0x00, 0, 0), res_word(0x01, 0x03, 0x0000, 0x0CF7), res_word(0x01, 0x03, 0x0D00, 0xFFFF), res_dword_memory(0xC000_0000, 0xFEBF_FFFF)]));
	// Slots 1..7 match pci.rs::populate_standard_devices (00:01.2 UHCI, 00:02.0 SVGA,
	// 00:03.0 NIC, 00:04.0 AHCI, 00:05.0 VMMDev, 00:06.0 AC97, plus slot 7 spare).
	let mut prt = Vec::new();
	for slot in 1u32..=7 {
		let adr = (slot << 16) | 0xFFFF;
		for pin in 0u32..4 {
			let gsi = match (slot, pin) {
				(1, 3) => 10, // 00:01.2 UHCI INTD#
				(3, 0) => 11, // 00:03.0 E1000/NE2000 INTA#
				(4, 0) => 11, // 00:04.0 AHCI INTA#
				(5, 0) => 9,  // 00:05.0 VMMDev INTA#
				(6, 0) => 11, // 00:06.0 AC97 INTA#
				_ => if (slot + pin) % 2 == 0 { 10 } else { 11 },
			};
			prt.push(aml_package(&[aml_dword(adr), aml_integer(pin), aml_integer(0), aml_integer(gsi)]));
		}
	}
	let pci0_prt = aml_name("_PRT", &aml_package(&prt));
	let hpet = aml_device("HPET", &[aml_name("_HID", &aml_dword(eisa("PNP0103"))), aml_name("_UID", &aml_integer(0)), aml_name("_CRS", &resource_template(&[res_memory32_fixed(hpet_addr, 0x400)]))]);
	let pic = aml_device("PIC", &[aml_name("_HID", &aml_dword(eisa("PNP0000"))), aml_name("_CRS", &resource_template(&[res_io_port(0x20, 2), res_io_port(0xA0, 2), res_irq(2)]))]);
	let timr = aml_device("TIMR", &[aml_name("_HID", &aml_dword(eisa("PNP0100"))), aml_name("_CRS", &resource_template(&[res_io_port(0x40, 4), res_irq(0)]))]);
	let rtc = aml_device("RTC", &[aml_name("_HID", &aml_dword(eisa("PNP0B00"))), aml_name("_CRS", &resource_template(&[res_io_port(0x70, 2), res_irq(8)]))]);
	let kbd = aml_device("KBD", &[aml_name("_HID", &aml_dword(eisa("PNP0303"))), aml_name("_CRS", &resource_template(&[res_io_port(0x60, 1), res_io_port(0x64, 1), res_irq(1)]))]);
	let mou = aml_device("MOU", &[aml_name("_HID", &aml_dword(eisa("PNP0F13"))), aml_name("_CRS", &resource_template(&[res_irq(12)]))]);
	let isa = aml_device("ISA", &[aml_name("_ADR", &aml_dword(0x0001_0000)), hpet, pic, timr, rtc, kbd, mou]);
	let pci0 = aml_device("PCI0", &[aml_name("_HID", &aml_dword(eisa("PNP0A03"))), aml_name("_ADR", &aml_integer(0)), aml_name("_UID", &aml_integer(0)), pci0_crs, pci0_prt, isa]);
	let sb = aml_scope("\\_SB", &[pci0]);
	cat(&[&s5, &sb])
}

fn build_facs() -> Vec<u8> {
	let mut f = vec![0u8; 64];
	ascii(&mut f, 0, "FACS", 4);
	w32(&mut f, 4, 64);
	f[32] = 1;
	f
}

fn build_dsdt(hpet_addr: u32) -> Vec<u8> {
	let aml = build_dsdt_aml(hpet_addr);
	let mut d = vec![0u8; 36 + aml.len()];
	sdt_header(&mut d, "DSDT", 2);
	d[36..].copy_from_slice(&aml);
	let n = d.len();
	finalize_checksum(&mut d, 9, 0, n);
	d
}

fn build_fadt(facs: u32, dsdt: u32) -> Vec<u8> {
	let mut f = vec![0u8; 244];
	sdt_header(&mut f, "FACP", 3);
	w32(&mut f, 36, facs);
	w32(&mut f, 40, dsdt);
	f[45] = 1; // desktop
	w16(&mut f, 46, ACPI_SCI_INT as u32);
	w32(&mut f, 48, ACPI_SMI_CMD_PORT as u32);
	f[52] = ACPI_ENABLE_CMD;
	f[53] = ACPI_DISABLE_CMD;
	w32(&mut f, 56, ACPI_PM1A_EVT_BLK as u32);
	w32(&mut f, 64, ACPI_PM1A_CNT_BLK as u32);
	w32(&mut f, 76, ACPI_PM_TMR_BLK as u32);
	f[88] = ACPI_PM1_EVT_LEN;
	f[89] = ACPI_PM1_CNT_LEN;
	f[91] = ACPI_PM_TMR_LEN;
	// C2 and C3 latencies past the limits: neither state is supported
	w16(&mut f, 96, 0x0065);
	w16(&mut f, 98, 0x03E9);
	f[108] = 0x32; // CENTURY CMOS index
	w16(&mut f, 109, 0x0003); // legacy devices and an 8042
	// WBINVD, PROC_C1, SLP_BUTTON, TMR_VAL_EXT, RESET_REG_SUP
	w32(&mut f, 112, 1 | (1 << 2) | (1 << 5) | (1 << 8) | (1 << 10));
	gas(&mut f, 116, 1, 8, 0, 1, ACPI_RESET_REG_PORT as u64);
	f[128] = ACPI_RESET_VALUE;
	w64(&mut f, 132, facs as u64);
	w64(&mut f, 140, dsdt as u64);
	gas(&mut f, 148, 1, 32, 0, 2, ACPI_PM1A_EVT_BLK as u64);
	gas(&mut f, 172, 1, 16, 0, 2, ACPI_PM1A_CNT_BLK as u64);
	gas(&mut f, 208, 1, 32, 0, 3, ACPI_PM_TMR_BLK as u64);
	finalize_checksum(&mut f, 9, 0, 244);
	f
}

fn build_madt(cpu_count: u32, io_apic_id: u32, lapic: u32, ioapic: u32) -> Vec<u8> {
	let count = cpu_count.clamp(1, 64) as usize;
	let len = 44 + count * 8 + 12 + 10 + 10 + 6;
	let mut m = vec![0u8; len];
	sdt_header(&mut m, "APIC", 2);
	w32(&mut m, 36, lapic);
	w32(&mut m, 40, 1); // PCAT_COMPAT
	let mut p = 44;
	for id in 0..count {
		m[p] = 0;
		m[p + 1] = 8;
		m[p + 2] = id as u8;
		m[p + 3] = id as u8;
		w32(&mut m, p + 4, 1);
		p += 8;
	}
	m[p] = 1;
	m[p + 1] = 12;
	m[p + 2] = io_apic_id as u8;
	w32(&mut m, p + 4, ioapic);
	w32(&mut m, p + 8, 0);
	p += 12;
	// ISA IRQ 0 is wired to GSI 2
	m[p] = 2;
	m[p + 1] = 10;
	w32(&mut m, p + 4, 2);
	p += 10;
	// SCI: ISA IRQ 9 to GSI 9, active low, level triggered
	m[p] = 2;
	m[p + 1] = 10;
	m[p + 3] = ACPI_SCI_INT;
	w32(&mut m, p + 4, ACPI_SCI_INT as u32);
	w16(&mut m, p + 8, 0x000F);
	p += 10;
	// local APIC NMI on LINT1 of every processor
	m[p] = 4;
	m[p + 1] = 6;
	m[p + 2] = 0xFF;
	w16(&mut m, p + 3, 0x0005);
	m[p + 5] = 1;
	finalize_checksum(&mut m, 9, 0, len);
	m
}

fn build_hpet_table(addr: u32) -> Vec<u8> {
	let mut h = vec![0u8; 56];
	sdt_header(&mut h, "HPET", 1);
	w32(&mut h, 36, HPET_GCAP_LO);
	gas(&mut h, 40, 0, 64, 0, 0, addr as u64);
	w16(&mut h, 53, ACPI_HPET_MIN_TICK as u32);
	finalize_checksum(&mut h, 9, 0, 56);
	h
}

fn build_rsdt(entries: &[u32]) -> Vec<u8> {
	let mut r = vec![0u8; 36 + entries.len() * 4];
	sdt_header(&mut r, "RSDT", 1);
	for (i, e) in entries.iter().enumerate() {
		w32(&mut r, 36 + i * 4, *e);
	}
	let n = r.len();
	finalize_checksum(&mut r, 9, 0, n);
	r
}

fn build_xsdt(entries: &[u32]) -> Vec<u8> {
	let mut x = vec![0u8; 36 + entries.len() * 8];
	sdt_header(&mut x, "XSDT", 1);
	for (i, e) in entries.iter().enumerate() {
		w64(&mut x, 36 + i * 8, *e as u64);
	}
	let n = x.len();
	finalize_checksum(&mut x, 9, 0, n);
	x
}

fn build_rsdp(rsdt: u32, xsdt: u32) -> Vec<u8> {
	let mut r = vec![0u8; 36];
	ascii(&mut r, 0, "RSD PTR ", 8);
	ascii(&mut r, 9, ACPI_OEM_ID, 6);
	r[15] = 2;
	w32(&mut r, 16, rsdt);
	w32(&mut r, 20, 36);
	w64(&mut r, 24, xsdt as u64);
	// byte 8 checks the ACPI 1.0 part (bytes 0-19), byte 32 the whole structure
	finalize_checksum(&mut r, 8, 0, 20);
	finalize_checksum(&mut r, 32, 0, 36);
	r
}

/// AcpiTableOptions; None takes the TS default.
#[derive(Clone, Copy, Debug, Default)]
pub struct AcpiTableOptions {
	pub acpi_base: u32,
	pub rsdp_addr: u32,
	pub cpu_count: Option<f64>,
	pub io_apic_id: Option<u32>,
	pub lapic_addr: Option<u32>,
	pub io_apic_addr: Option<u32>,
	pub hpet_addr: Option<u32>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AcpiTableAddresses {
	pub rsdp: u32,
	pub facs: u32,
	pub dsdt: u32,
	pub fadt: u32,
	pub madt: u32,
	pub hpet: u32,
	pub rsdt: u32,
	pub xsdt: u32,
}

#[derive(Clone, Debug, Default)]
pub struct AcpiTableBundle {
	pub acpi_base: u32,
	pub rsdp_addr: u32,
	pub total_size: u32,
	/// Every table but the RSDP, laid out from acpi_base (ACPI reclaimable memory).
	pub reclaim_blob: Vec<u8>,
	pub addresses: AcpiTableAddresses,
	pub rsdp: Vec<u8>,
	pub facs: Vec<u8>,
	pub dsdt: Vec<u8>,
	pub fadt: Vec<u8>,
	pub madt: Vec<u8>,
	pub hpet: Vec<u8>,
	pub rsdt: Vec<u8>,
	pub xsdt: Vec<u8>,
}

/// buildAcpiTables: the tables laid out from acpi_base, plus the RSDP for rsdp_addr.
pub fn build_acpi_tables(o: &AcpiTableOptions) -> AcpiTableBundle {
	let cpu_count = o.cpu_count.unwrap_or(1.0).floor().clamp(1.0, 64.0) as u32;
	let io_apic_id = o.io_apic_id.unwrap_or(cpu_count);
	let lapic = o.lapic_addr.unwrap_or(ACPI_LAPIC_ADDR);
	let ioapic = o.io_apic_addr.unwrap_or(ACPI_IOAPIC_ADDR);
	let hpet_addr = o.hpet_addr.unwrap_or(ACPI_HPET_ADDR);
	let facs = build_facs();
	let dsdt = build_dsdt(hpet_addr);
	let madt = build_madt(cpu_count, io_apic_id, lapic, ioapic);
	let hpet = build_hpet_table(hpet_addr);
	// the FACS must be 64-byte aligned
	let facs_addr = align_up(o.acpi_base, 64);
	let dsdt_addr = align_up(facs_addr + facs.len() as u32, 16);
	let fadt_addr = align_up(dsdt_addr + dsdt.len() as u32, 16);
	let fadt = build_fadt(facs_addr, dsdt_addr);
	let madt_addr = align_up(fadt_addr + fadt.len() as u32, 16);
	let hpet_tbl = align_up(madt_addr + madt.len() as u32, 16);
	let rsdt_addr = align_up(hpet_tbl + hpet.len() as u32, 16);
	let ptrs = [fadt_addr, madt_addr, hpet_tbl];
	let rsdt = build_rsdt(&ptrs);
	let xsdt_addr = align_up(rsdt_addr + rsdt.len() as u32, 16);
	let xsdt = build_xsdt(&ptrs);
	let total = xsdt_addr + xsdt.len() as u32 - o.acpi_base;
	let mut blob = vec![0u8; total as usize];
	for (addr, t) in [(facs_addr, &facs), (dsdt_addr, &dsdt), (fadt_addr, &fadt), (madt_addr, &madt), (hpet_tbl, &hpet), (rsdt_addr, &rsdt), (xsdt_addr, &xsdt)] {
		let off = (addr - o.acpi_base) as usize;
		blob[off..off + t.len()].copy_from_slice(t);
	}
	let rsdp = build_rsdp(rsdt_addr, xsdt_addr);
	AcpiTableBundle {
		acpi_base: o.acpi_base,
		rsdp_addr: o.rsdp_addr,
		total_size: total,
		reclaim_blob: blob,
		addresses: AcpiTableAddresses { rsdp: o.rsdp_addr, facs: facs_addr, dsdt: dsdt_addr, fadt: fadt_addr, madt: madt_addr, hpet: hpet_tbl, rsdt: rsdt_addr, xsdt: xsdt_addr },
		rsdp,
		facs,
		dsdt,
		fadt,
		madt,
		hpet,
		rsdt,
		xsdt,
	}
}

/// What the TS reported through onSleep, onPowerOff and onReset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AcpiPmEvent {
	Sleep(u32),
	PowerOff,
	Reset,
}

#[derive(Clone, Debug)]
pub struct AcpiPm {
	pub smi_cmd: u32,
	pub pm1_sts: u32,
	pub pm1_en: u32,
	pub pm1_cnt: u32,
	base_ns: f64,
	pub manual_ns: f64,
	pub last_pm_tmr: u32,
	/// The clock reading of the latest access (nowNs() in the TS).
	pub clock_ns: f64,
	/// Optional nanoseconds added on each low-register PM_TMR read so tight busy-wait
	/// calibration loops see the counter advance within a single execution slice.
	pub read_tick_ns: Option<f64>,
	pub events: Vec<AcpiPmEvent>,
	sci_asserted: bool,
}

impl AcpiPm {
	pub fn new(now_ns: f64) -> AcpiPm {
		AcpiPm { smi_cmd: 0, pm1_sts: 0, pm1_en: 0, pm1_cnt: 0, base_ns: now_ns, manual_ns: 0.0, last_pm_tmr: 0, clock_ns: now_ns, read_tick_ns: None, events: Vec::new(), sci_asserted: false }
	}

	pub fn reset(&mut self) {
		self.smi_cmd = 0;
		self.pm1_sts = 0;
		self.pm1_en = 0;
		self.pm1_cnt = 0;
		self.base_ns = self.clock_ns;
		self.manual_ns = 0.0;
		self.last_pm_tmr = 0;
		self.sci_asserted = false;
	}

	pub fn is_acpi_enabled(&self) -> bool {
		self.pm1_cnt & ACPI_PM1_CNT_SCI_EN != 0
	}

	/// Adds guest time to the PM timer (advanceNs).
	pub fn advance_ns(&mut self, irq: &mut IrqSink, delta_ns: f64) {
		if !(delta_ns > 0.0) {
			return;
		}
		self.manual_ns += delta_ns;
		self.read_pm_timer(irq);
	}

	/// Sets a PM1 status bit (power button and so on) and raises the SCI when enabled.
	pub fn raise_pm1_event(&mut self, irq: &mut IrqSink, sts: u32) {
		self.pm1_sts = (self.pm1_sts | (sts & 0xFFFF)) & 0xFFFF;
		if self.is_acpi_enabled() && self.pm1_sts & self.pm1_en != 0 {
			self.sci_asserted = true;
			irq.raise_from(IrqSource::AcpiSci, ACPI_SCI_INT);
		}
	}

	/// Lowers the level-triggered SCI line (IRQ 9 in MADT) once no enabled PM1 event
	/// remains active, or re-asserts it if SCI_EN just transitioned on with pending events.
	fn sync_sci(&mut self, irq: &mut IrqSink) {
		let active = self.is_acpi_enabled() && self.pm1_sts & self.pm1_en != 0;
		if self.sci_asserted && !active {
			self.sci_asserted = false;
			irq.lower_from(IrqSource::AcpiSci, ACPI_SCI_INT);
		} else if !self.sci_asserted && active {
			self.sci_asserted = true;
			irq.raise_from(IrqSource::AcpiSci, ACPI_SCI_INT);
		}
	}

	/// The 24/32-bit 3.579545 MHz counter; an MSB fall sets TMR_STS.
	pub fn read_pm_timer(&mut self, irq: &mut IrqSink) -> u32 {
		let elapsed_ns = ((self.clock_ns - self.base_ns).max(0.0) + self.manual_ns) as u128;
		let v = ((elapsed_ns.saturating_mul(3_579_545)) / 1_000_000_000) as u32;
		if (self.last_pm_tmr ^ v) & 0x8000_0000 != 0 && v & 0x8000_0000 == 0 {
			self.raise_pm1_event(irq, ACPI_PM1_STS_TMR_STS);
		}
		self.last_pm_tmr = v;
		v
	}

	fn write_pm1_cnt(&mut self, v: u32) {
		let v = v & 0xFFFF;
		// SLP_EN is write-only and reads back 0
		self.pm1_cnt = v & !PM1_CNT_SLP_EN;
		if v & PM1_CNT_SLP_EN != 0 {
			let typ = (v & PM1_CNT_SLP_TYP_MASK) >> PM1_CNT_SLP_TYP_SHIFT;
			self.events.push(AcpiPmEvent::Sleep(typ));
			if typ == ACPI_S5_SLP_TYP {
				self.events.push(AcpiPmEvent::PowerOff);
			}
		}
	}

	pub fn in8(&mut self, irq: &mut IrqSink, port: u16) -> u32 {
		match port {
			ACPI_SMI_CMD_PORT => self.smi_cmd & 0xFF,
			0x600 => self.pm1_sts & 0xFF,
			0x601 => (self.pm1_sts >> 8) & 0xFF,
			0x602 => self.pm1_en & 0xFF,
			0x603 => (self.pm1_en >> 8) & 0xFF,
			0x604 => self.pm1_cnt & 0xFF,
			0x605 => (self.pm1_cnt >> 8) & 0xFF,
			0x608 => {
				if let Some(d) = self.read_tick_ns {
					if d > 0.0 {
						self.manual_ns += d;
					}
				}
				self.read_pm_timer(irq) & 0xFF
			}
			0x609..=0x60B => (self.read_pm_timer(irq) >> ((port - 0x608) * 8)) & 0xFF,
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, port: u16, v: u32) {
		let v = v & 0xFF;
		match port {
			ACPI_SMI_CMD_PORT => {
				self.smi_cmd = v;
				if v == ACPI_ENABLE_CMD as u32 {
					self.pm1_cnt |= ACPI_PM1_CNT_SCI_EN;
				} else if v == ACPI_DISABLE_CMD as u32 {
					self.pm1_cnt &= !ACPI_PM1_CNT_SCI_EN;
				}
			}
			0x600 => self.pm1_sts &= !v,
			0x601 => self.pm1_sts &= !(v << 8),
			0x602 => self.pm1_en = (self.pm1_en & 0xFF00) | v,
			0x603 => self.pm1_en = (self.pm1_en & 0x00FF) | (v << 8),
			0x604 => self.write_pm1_cnt((self.pm1_cnt & 0xFF00) | v),
			0x605 => self.write_pm1_cnt((self.pm1_cnt & 0x00FF) | (v << 8)),
			ACPI_RESET_REG_PORT => {
				if v & ACPI_RESET_VALUE as u32 == ACPI_RESET_VALUE as u32 {
					self.events.push(AcpiPmEvent::Reset);
				}
			}
			_ => {}
		}
	}

	pub fn in16(&mut self, irq: &mut IrqSink, port: u16) -> u32 {
		match port {
			0x600 => self.pm1_sts & 0xFFFF,
			0x602 => self.pm1_en & 0xFFFF,
			0x604 => self.pm1_cnt & 0xFFFF,
			0x608 => {
				if let Some(d) = self.read_tick_ns {
					if d > 0.0 {
						self.manual_ns += d;
					}
				}
				self.read_pm_timer(irq) & 0xFFFF
			}
			0x60A => (self.read_pm_timer(irq) >> 16) & 0xFFFF,
			// the TS splits inside the device, not through the bus
			_ => self.in8(irq, port) | (self.in8(irq, port.wrapping_add(1)) << 8),
		}
	}

	pub fn out16(&mut self, port: u16, v: u32) {
		let v = v & 0xFFFF;
		match port {
			0x600 => self.pm1_sts &= !v,
			0x602 => self.pm1_en = v,
			0x604 => self.write_pm1_cnt(v),
			_ => {
				self.out8(port, v & 0xFF);
				self.out8(port.wrapping_add(1), v >> 8);
			}
		}
	}

	pub fn in32(&mut self, irq: &mut IrqSink, port: u16) -> u32 {
		match port {
			0x600 => (self.pm1_sts & 0xFFFF) | ((self.pm1_en & 0xFFFF) << 16),
			0x608 => {
				if let Some(d) = self.read_tick_ns {
					if d > 0.0 {
						self.manual_ns += d;
					}
				}
				self.read_pm_timer(irq)
			}
			_ => self.in16(irq, port) | (self.in16(irq, port.wrapping_add(2)) << 16),
		}
	}

	pub fn out32(&mut self, port: u16, v: u32) {
		match port {
			0x600 => {
				self.pm1_sts &= !(v & 0xFFFF);
				self.pm1_en = v >> 16;
			}
			_ => {
				self.out16(port, v & 0xFFFF);
				self.out16(port.wrapping_add(2), v >> 16);
			}
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"smiCmd": self.smi_cmd & 0xFF,
			"pm1Sts": self.pm1_sts & 0xFFFF,
			"pm1En": self.pm1_en & 0xFFFF,
			"pm1Cnt": self.pm1_cnt & 0xFFFF,
			"manualNs": self.manual_ns,
			"lastPmTmr": self.last_pm_tmr,
		})
	}

	/// importState: the timer base restarts at the current clock (`clock_ns`).
	pub fn import(&mut self, v: &Value) {
		if v.is_null() {
			self.reset();
			return;
		}
		self.smi_cmd = num(v, "smiCmd") as u32 & 0xFF;
		self.pm1_sts = num(v, "pm1Sts") as u32 & 0xFFFF;
		self.pm1_en = num(v, "pm1En") as u32 & 0xFFFF;
		self.pm1_cnt = num(v, "pm1Cnt") as u32 & 0xFFFF;
		self.base_ns = self.clock_ns;
		self.manual_ns = v["manualNs"].as_f64().filter(|x| x.is_finite()).map(|x| x.max(0.0)).unwrap_or(0.0);
		self.last_pm_tmr = num(v, "lastPmTmr") as u32;
		self.sci_asserted = self.is_acpi_enabled() && self.pm1_sts & self.pm1_en != 0;
	}
}

impl Device for AcpiPm {
	fn name(&self) -> &'static str {
		"acpiPm"
	}

	/// The ranges vibeDos registers (PM1a_EVT through PM_TMR, SMI_CMD, RESET_REG). The
	/// machine must give 0xCF9 to this device; memory.ts decodes it by registration order.
	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(ACPI_PM1A_EVT_BLK, ACPI_PM_TMR_BLK + ACPI_PM_TMR_LEN as u16 - 1), (ACPI_SMI_CMD_PORT, ACPI_SMI_CMD_PORT), (ACPI_RESET_REG_PORT, ACPI_RESET_REG_PORT)]
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		// Never rewind clock_ns if a caller passes a stale ctx.now_ns (e.g. KVM exit path).
		self.clock_ns = self.clock_ns.max(ctx.now_ns as f64);
		Some(match size {
			1 => self.in8(ctx.irq, port),
			2 => self.in16(ctx.irq, port),
			_ => self.in32(ctx.irq, port),
		})
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		self.clock_ns = self.clock_ns.max(ctx.now_ns as f64);
		match size {
			1 => self.out8(port, value),
			2 => self.out16(port, value),
			_ => self.out32(port, value),
		}
		self.sync_sci(ctx.irq);
		true
	}

	fn tick(&mut self, ctx: &mut DevCtx) {
		self.clock_ns = self.clock_ns.max(ctx.now_ns as f64);
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

/// Installs Intel MP Specification v1.4 Floating Pointer (`_MP_` at `0xFE600`) and
/// MP Configuration Table (`PCMP` at `0xFD400`) for MPS HAL guests such as `win2k-smp`.
pub fn install_mp_table(ram: &mut [u8], cpu_count: u32) {
	const PCMP_BASE: usize = 0x000F_D400;
	const MP_BASE: usize = 0x000F_E600;
	if ram.len() < 0x10_0000 {
		return;
	}
	let count = cpu_count.clamp(1, 32);
	ram[PCMP_BASE..PCMP_BASE + 0x0C00].fill(0);
	ram[MP_BASE..MP_BASE + 16].fill(0);

	let mut pcmp = vec![0u8; 44];
	let mut entry_count: u16 = 0;
	let cpu_features: u32 = 0x0000_213F | (1 << 9) | if count > 1 { 1 << 28 } else { 0 };

	// Type 0: Processor entries (20 bytes each)
	for apic_id in 0..count {
		pcmp.push(0);
		pcmp.push(apic_id as u8);
		pcmp.push(0x14);
		pcmp.push(if apic_id == 0 { 0x03 } else { 0x01 });
		pcmp.extend_from_slice(&0x0000_0543u32.to_le_bytes());
		pcmp.extend_from_slice(&cpu_features.to_le_bytes());
		pcmp.extend_from_slice(&[0u8; 8]);
		entry_count += 1;
	}
	// Type 1: Bus entries (ISA bus 0, PCI bus 1)
	pcmp.extend_from_slice(&[1, 0, b'I', b'S', b'A', b' ', b' ', b' ']);
	entry_count += 1;
	pcmp.extend_from_slice(&[1, 1, b'P', b'C', b'I', b' ', b' ', b' ']);
	entry_count += 1;
	// Type 2: I/O APIC entry
	let io_apic_id = count as u8;
	pcmp.push(2);
	pcmp.push(io_apic_id);
	pcmp.push(0x11);
	pcmp.push(0x01);
	pcmp.extend_from_slice(&0xFEC0_0000u32.to_le_bytes());
	entry_count += 1;
	// Type 3: ISA IRQ 0..15 aligned with build_madt ISOs (IRQ 0 -> INTIN 2, skip cascade IRQ 2,
	// IRQ 9 SCI -> INTIN 9 active-low level-triggered 0x000F).
	for irq in 0..16u8 {
		if irq == 2 {
			continue;
		}
		let (flags_lo, intin) = match irq {
			0 => (0x00, 2),
			9 => (0x0F, 9),
			_ => (0x00, irq),
		};
		pcmp.extend_from_slice(&[3, 0, flags_lo, 0x00, 0, irq, io_apic_id, intin]);
		entry_count += 1;
	}
	// Type 3: PCI interrupt entries (active-low, level-triggered) aligned with build_dsdt_aml _PRT
	// and the actual IOAPIC GSIs (9/10/11) asserted by vibe-dev devices (not unused INTIN 16..19).
	// Intel MP v1.4 4.3.4 encodes source_bus_irq as (device << 2) | (int_pin - 1).
	for (slot, pin_idx, gsi) in [
		(1u8, 3u8, 10u8), // 00:01.2 UHCI INTD#
		(3u8, 0u8, 11u8), // 00:03.0 E1000/NE2000 INTA#
		(4u8, 0u8, 11u8), // 00:04.0 AHCI INTA#
		(5u8, 0u8, 9u8),  // 00:05.0 VMMDev INTA#
		(6u8, 0u8, 11u8), // 00:06.0 AC97 INTA#
	] {
		let src_irq = (slot << 2) | (pin_idx & 3);
		pcmp.extend_from_slice(&[3, 0, 0x0F, 0x00, 1, src_irq, io_apic_id, gsi]);
		entry_count += 1;
	}
	// Type 4: Local interrupt entries (ExtINT on LINT0, NMI on LINT1 of all CPUs).
	pcmp.extend_from_slice(&[4, 3, 0x00, 0x00, 0, 0, 0xFF, 0]);
	entry_count += 1;
	pcmp.extend_from_slice(&[4, 1, 0x05, 0x00, 0, 0, 0xFF, 1]);
	entry_count += 1;

	let total_len = pcmp.len() as u16;
	pcmp[0..4].copy_from_slice(b"PCMP");
	pcmp[4..6].copy_from_slice(&total_len.to_le_bytes());
	pcmp[6] = 4; // Spec revision 1.4
	pcmp[7] = 0;
	pcmp[8..16].copy_from_slice(b"VIBEDOS ");
	pcmp[16..28].copy_from_slice(b"VIBEOS SMP  ");
	pcmp[34..36].copy_from_slice(&entry_count.to_le_bytes());
	pcmp[36..40].copy_from_slice(&0xFEE0_0000u32.to_le_bytes());
	let sum = pcmp.iter().fold(0u8, |a, &b| a.wrapping_add(b));
	pcmp[7] = 0u8.wrapping_sub(sum);
	ram[PCMP_BASE..PCMP_BASE + pcmp.len()].copy_from_slice(&pcmp);

	let mut mp = [0u8; 16];
	mp[0..4].copy_from_slice(b"_MP_");
	mp[4..8].copy_from_slice(&(PCMP_BASE as u32).to_le_bytes());
	mp[8] = 1; // 1 paragraph (16 bytes)
	mp[9] = 4; // Spec revision 1.4
	let mp_sum = mp.iter().fold(0u8, |a, &b| a.wrapping_add(b));
	mp[10] = 0u8.wrapping_sub(mp_sum);
	ram[MP_BASE..MP_BASE + 16].copy_from_slice(&mp);
}

/// Writes an ACPI 1.0 (116-byte, revision 1) FADT at `align_up(free_addr, 16)` and
/// redirects `RSDT` entry 0 to it while leaving `XSDT` pointing to the 244-byte ACPI 2.0
/// FADT. Windows 2000 `halaacpi.dll` copies `FADT->Length` bytes into
/// `HalpFixedAcpiDescTable` (`0x8006BBA0`), so a 244-byte FADT overflows offset `0xA0`
/// (`0x8006BC40`, `HalpMpInfoTable`) and zeroes `HalpProcessorCount` (`0x8006BC44`) with
/// `X_PM1b_EVT_BLK`, triggering `KeBugCheckEx(0x5C, 0xDEAD000A, 0, 0x8006A9C0, 0)`.
pub fn install_rsdt_fadt_v1(ram: &mut [u8], rsdt_addr: usize, facs_addr: u32, dsdt_addr: u32, free_addr: usize) {
	let fadt_addr = align_up(free_addr as u32, 16) as usize;
	if fadt_addr + 116 > 0x000F_D000 || rsdt_addr + 40 > ram.len() {
		return;
	}
	let rsdt_len = u32::from_le_bytes(ram[rsdt_addr + 4..rsdt_addr + 8].try_into().unwrap()) as usize;
	if rsdt_len < 40 || rsdt_addr + rsdt_len > ram.len() {
		return;
	}
	let mut f = vec![0u8; 116];
	sdt_header(&mut f, "FACP", 1);
	w32(&mut f, 36, facs_addr);
	w32(&mut f, 40, dsdt_addr);
	f[44] = 1; // ACPI 1.0 INT_MODEL: Multiple APIC
	w16(&mut f, 46, ACPI_SCI_INT as u32);
	w32(&mut f, 48, ACPI_SMI_CMD_PORT as u32);
	f[52] = ACPI_ENABLE_CMD;
	f[53] = ACPI_DISABLE_CMD;
	w32(&mut f, 56, ACPI_PM1A_EVT_BLK as u32);
	w32(&mut f, 64, ACPI_PM1A_CNT_BLK as u32);
	w32(&mut f, 76, ACPI_PM_TMR_BLK as u32);
	f[88] = ACPI_PM1_EVT_LEN;
	f[89] = ACPI_PM1_CNT_LEN;
	f[91] = ACPI_PM_TMR_LEN;
	w16(&mut f, 96, 0x0065);
	w16(&mut f, 98, 0x03E9);
	f[108] = 0x32; // CENTURY CMOS index
	w16(&mut f, 109, 0x0003); // legacy devices and an 8042
	// WBINVD, PROC_C1, SLP_BUTTON, TMR_VAL_EXT (no RESET_REG_SUP in 116-byte v1 FADT)
	w32(&mut f, 112, 1 | (1 << 2) | (1 << 5) | (1 << 8));
	finalize_checksum(&mut f, 9, 0, 116);
	ram[fadt_addr..fadt_addr + 116].copy_from_slice(&f);
	ram[rsdt_addr + 36..rsdt_addr + 40].copy_from_slice(&(fadt_addr as u32).to_le_bytes());
	finalize_checksum(ram, rsdt_addr + 9, rsdt_addr, rsdt_len);
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn pm_tmr_read_tick_ns_advances_busy_wait_polls() {
		let mut pm = AcpiPm::new(0.0);
		pm.read_tick_ns = Some(280.0);
		let mut irq = IrqSink::default();
		let a = pm.in32(&mut irq, ACPI_PM_TMR_BLK);
		let b = pm.in32(&mut irq, ACPI_PM_TMR_BLK);
		let c = pm.in32(&mut irq, ACPI_PM_TMR_BLK);
		assert!(b > a && c > b, "expected PM_TMR to advance on polls: {a}, {b}, {c}");
	}
}
