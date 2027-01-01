// ACPI 2.0 tables (RSDP, RSDT, XSDT, FADT, FACS, MADT, HPET, DSDT with AML)
// and PIIX4-compatible Power Management I/O device (SMI_CMD, PM1a_EVT, PM1a_CNT, PM_TMR).

import { HPET_BASE, HPET_GCAP_LO } from './hpet';
import type { IoPortHandler } from './memory';

export const ACPI_OEM_ID = 'VIBEOS';
export const ACPI_OEM_TABLE_ID = 'VIBEOS  ';
export const ACPI_CREATOR_ID = 'VBOS';

export const ACPI_LAPIC_ADDR = 0xFEE00000;
export const ACPI_IOAPIC_ADDR = 0xFEC00000;
export const ACPI_HPET_ADDR = HPET_BASE;
export const ACPI_HPET_MIN_TICK = 128;

export const ACPI_SCI_INT = 9;
export const ACPI_SMI_CMD_PORT = 0xB2;
export const ACPI_ENABLE_CMD = 0xF1;
export const ACPI_DISABLE_CMD = 0xF0;

export const ACPI_PM1A_EVT_BLK = 0x600;
export const ACPI_PM1A_CNT_BLK = 0x604;
export const ACPI_PM_TMR_BLK = 0x608;
export const ACPI_PM1_EVT_LEN = 4;
export const ACPI_PM1_CNT_LEN = 2;
export const ACPI_PM_TMR_LEN = 4;

export const ACPI_RESET_REG_PORT = 0xCF9;
export const ACPI_RESET_VALUE = 0x06;

// 3.579545 MHz NTSC colorburst frequency used by the ACPI PM timer.
export const ACPI_PM_TMR_FREQ_HZ = 3_579_545;

// FADT flags.
export const ACPI_FADT_WBINVD = 1 << 0;
export const ACPI_FADT_PROC_C1 = 1 << 2;
export const ACPI_FADT_SLP_BUTTON = 1 << 5;
export const ACPI_FADT_TMR_VAL_EXT = 1 << 8;
export const ACPI_FADT_RESET_REG_SUP = 1 << 10;

// PM1_CNT register bits.
export const ACPI_PM1_CNT_SCI_EN = 1 << 0;
export const ACPI_PM1_CNT_SLP_TYP_SHIFT = 10;
export const ACPI_PM1_CNT_SLP_TYP_MASK = 0x7 << ACPI_PM1_CNT_SLP_TYP_SHIFT;
export const ACPI_PM1_CNT_SLP_EN = 1 << 13;

// PM1_STS / PM1_EN bits.
export const ACPI_PM1_STS_TMR_STS = 1 << 0;
export const ACPI_PM1_STS_PWRBTN_STS = 1 << 8;
export const ACPI_PM1_STS_WAK_STS = 1 << 15;

// S5 sleep type encoded in \_S5 package [0x00, 0x00, 0x00, 0x00].
export const ACPI_S5_SLP_TYP = 0;

export interface AcpiTableOptions {
	acpiBase: number;
	rsdpAddr: number;
	cpuCount?: number;
	ioApicId?: number;
	lapicAddr?: number;
	ioApicAddr?: number;
	hpetAddr?: number;
}

export interface AcpiTableAddresses {
	rsdp: number;
	facs: number;
	dsdt: number;
	fadt: number;
	madt: number;
	hpet: number;
	rsdt: number;
	xsdt: number;
}

export interface AcpiTableBundle {
	acpiBase: number;
	rsdpAddr: number;
	totalSize: number;
	reclaimBlob: Uint8Array;
	rsdp: Uint8Array;
	addresses: AcpiTableAddresses;
	tables: {
		rsdp: Uint8Array;
		facs: Uint8Array;
		dsdt: Uint8Array;
		fadt: Uint8Array;
		madt: Uint8Array;
		hpet: Uint8Array;
		rsdt: Uint8Array;
		xsdt: Uint8Array;
	};
}

// Compute 8-bit modular checksum over buf[start .. start + length - 1].
export function acpiChecksum(buf: Uint8Array, start = 0, length = buf.length - start): number {
	let sum = 0;
	for (let i = 0; i < length; i++) {
		sum = (sum + buf[start + i]) & 0xFF;
	}
	return sum;
}

function finalizeChecksum(
	buf: Uint8Array,
	checksumOff: number,
	start = 0,
	length = buf.length - start,
): void {
	buf[checksumOff] = 0;
	const sum = acpiChecksum(buf, start, length);
	buf[checksumOff] = (256 - sum) & 0xFF;
}

function writeAscii(buf: Uint8Array, off: number, str: string, len: number): void {
	for (let i = 0; i < len; i++) {
		buf[off + i] = i < str.length ? str.charCodeAt(i) & 0x7F : 0x20;
	}
}

function writeU16(buf: Uint8Array, off: number, v: number): void {
	buf[off] = v & 0xFF;
	buf[off + 1] = (v >>> 8) & 0xFF;
}

function writeU32(buf: Uint8Array, off: number, v: number): void {
	buf[off] = v & 0xFF;
	buf[off + 1] = (v >>> 8) & 0xFF;
	buf[off + 2] = (v >>> 16) & 0xFF;
	buf[off + 3] = (v >>> 24) & 0xFF;
}

function writeU64(buf: Uint8Array, off: number, v: number | bigint): void {
	const big = typeof v === 'bigint' ? v : BigInt(v >>> 0);
	const lo = Number(big & 0xFFFFFFFFn) >>> 0;
	const hi = Number((big >> 32n) & 0xFFFFFFFFn) >>> 0;
	writeU32(buf, off, lo);
	writeU32(buf, off + 4, hi);
}

// Write a 12-byte ACPI Generic Address Structure (GAS).
function writeGas(
	buf: Uint8Array,
	off: number,
	addressSpaceId: number,
	registerBitWidth: number,
	registerBitOffset: number,
	accessSize: number,
	address: number | bigint,
): void {
	buf[off] = addressSpaceId & 0xFF;
	buf[off + 1] = registerBitWidth & 0xFF;
	buf[off + 2] = registerBitOffset & 0xFF;
	buf[off + 3] = accessSize & 0xFF;
	writeU64(buf, off + 4, address);
}

function writeSdtHeader(
	buf: Uint8Array,
	signature: string,
	revision: number,
	oemTableId = ACPI_OEM_TABLE_ID,
): void {
	writeAscii(buf, 0, signature, 4);
	writeU32(buf, 4, buf.length);
	buf[8] = revision & 0xFF;
	buf[9] = 0;
	writeAscii(buf, 10, ACPI_OEM_ID, 6);
	writeAscii(buf, 16, oemTableId, 8);
	writeU32(buf, 24, 1);
	writeAscii(buf, 28, ACPI_CREATOR_ID, 4);
	writeU32(buf, 32, 1);
}

function alignUp(value: number, align: number): number {
	const rem = value % align;
	return rem === 0 ? value : value + (align - rem);
}

// ============================================================================
// AML bytecode encoder for DSDT
// ============================================================================

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
}

// Encode a 7-character EISA ID such as "PNP0A03" into its 32-bit compressed integer.
export function encodeEisaId(id: string): number {
	if (id.length !== 7) {
		throw new Error(`Invalid EISAID length: ${id}`);
	}
	const c0 = id.charCodeAt(0) - 0x40;
	const c1 = id.charCodeAt(1) - 0x40;
	const c2 = id.charCodeAt(2) - 0x40;
	const prod = parseInt(id.slice(3), 16);
	const b0 = ((c0 & 0x1F) << 2) | ((c1 & 0x18) >>> 3);
	const b1 = ((c1 & 0x07) << 5) | (c2 & 0x1F);
	const b2 = (prod >>> 8) & 0xFF;
	const b3 = prod & 0xFF;
	return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
}

// Encode AML PkgLength (ACPI 20.2.4). The encoded length includes the PkgLength bytes themselves.
function amlPkgLength(contentLen: number): Uint8Array {
	if (contentLen + 1 <= 0x3F) {
		return new Uint8Array([contentLen + 1]);
	}
	if (contentLen + 2 <= 0xFFF) {
		const len = contentLen + 2;
		return new Uint8Array([(1 << 6) | (len & 0x0F), (len >>> 4) & 0xFF]);
	}
	if (contentLen + 3 <= 0xFFFFF) {
		const len = contentLen + 3;
		return new Uint8Array([
			(2 << 6) | (len & 0x0F),
			(len >>> 4) & 0xFF,
			(len >>> 12) & 0xFF,
		]);
	}
	const len = contentLen + 4;
	return new Uint8Array([
		(3 << 6) | (len & 0x0F),
		(len >>> 4) & 0xFF,
		(len >>> 12) & 0xFF,
		(len >>> 20) & 0xFF,
	]);
}

// Encode a 4-character AML NameSeg padded with '_'.
function amlNameSeg(name: string): Uint8Array {
	const out = new Uint8Array(4);
	for (let i = 0; i < 4; i++) {
		out[i] = i < name.length ? name.charCodeAt(i) & 0x7F : 0x5F;
	}
	return out;
}

// Encode an AML NameString (optional leading '\', single or dotted segments).
function amlNameString(path: string): Uint8Array {
	let rest = path;
	const parts: Uint8Array[] = [];
	if (rest.startsWith('\\')) {
		parts.push(new Uint8Array([0x5C]));
		rest = rest.slice(1);
	}
	const segs = rest.split('.').filter((s) => s.length > 0);
	if (segs.length === 1) {
		parts.push(amlNameSeg(segs[0]));
	} else if (segs.length === 2) {
		parts.push(new Uint8Array([0x2E]), amlNameSeg(segs[0]), amlNameSeg(segs[1]));
	} else if (segs.length > 2) {
		parts.push(new Uint8Array([0x2F, segs.length & 0xFF]));
		for (const s of segs) parts.push(amlNameSeg(s));
	}
	return concatBytes(parts);
}

function amlInteger(value: number): Uint8Array {
	const v = value >>> 0;
	if (v === 0) return new Uint8Array([0x00]); // ZeroOp
	if (v === 1) return new Uint8Array([0x01]); // OneOp
	if (v <= 0xFF) return new Uint8Array([0x0A, v]); // BytePrefix
	if (v <= 0xFFFF) return new Uint8Array([0x0B, v & 0xFF, (v >>> 8) & 0xFF]); // WordPrefix
	return new Uint8Array([
		0x0C,
		v & 0xFF,
		(v >>> 8) & 0xFF,
		(v >>> 16) & 0xFF,
		(v >>> 24) & 0xFF,
	]); // DWordPrefix
}

function amlDWord(value: number): Uint8Array {
	const v = value >>> 0;
	return new Uint8Array([
		0x0C,
		v & 0xFF,
		(v >>> 8) & 0xFF,
		(v >>> 16) & 0xFF,
		(v >>> 24) & 0xFF,
	]);
}

function amlBuffer(data: Uint8Array): Uint8Array {
	const sizeObj = amlInteger(data.length);
	const body = concatBytes([sizeObj, data]);
	return concatBytes([new Uint8Array([0x11]), amlPkgLength(body.length), body]);
}

function amlPackage(elements: readonly Uint8Array[]): Uint8Array {
	const body = concatBytes([new Uint8Array([elements.length & 0xFF]), ...elements]);
	return concatBytes([new Uint8Array([0x12]), amlPkgLength(body.length), body]);
}

function amlName(name: string, value: Uint8Array): Uint8Array {
	return concatBytes([new Uint8Array([0x08]), amlNameString(name), value]);
}

function amlScope(name: string, bodyItems: readonly Uint8Array[]): Uint8Array {
	const body = concatBytes([amlNameString(name), ...bodyItems]);
	return concatBytes([new Uint8Array([0x10]), amlPkgLength(body.length), body]);
}

function amlDevice(name: string, bodyItems: readonly Uint8Array[]): Uint8Array {
	const body = concatBytes([amlNameString(name), ...bodyItems]);
	return concatBytes([new Uint8Array([0x5B, 0x82]), amlPkgLength(body.length), body]);
}

// ACPI Resource Descriptors for _CRS buffers.
function resEndTag(): Uint8Array {
	return new Uint8Array([0x79, 0x00]);
}

function resWordBusNumber(min: number, max: number): Uint8Array {
	const buf = new Uint8Array(16);
	buf[0] = 0x88; // Word Address Space Descriptor
	writeU16(buf, 1, 13);
	buf[3] = 0x02; // Bus Number Range
	buf[4] = 0x0C; // MinFixed | MaxFixed
	buf[5] = 0x00;
	writeU16(buf, 6, 0);
	writeU16(buf, 8, min);
	writeU16(buf, 10, max);
	writeU16(buf, 12, 0);
	writeU16(buf, 14, max - min + 1);
	return buf;
}

function resWordIo(min: number, max: number): Uint8Array {
	const buf = new Uint8Array(16);
	buf[0] = 0x88; // Word Address Space Descriptor
	writeU16(buf, 1, 13);
	buf[3] = 0x01; // I/O Range
	buf[4] = 0x0C; // MinFixed | MaxFixed
	buf[5] = 0x03; // EntireRange
	writeU16(buf, 6, 0);
	writeU16(buf, 8, min);
	writeU16(buf, 10, max);
	writeU16(buf, 12, 0);
	writeU16(buf, 14, max - min + 1);
	return buf;
}

function resDWordMemory(min: number, max: number): Uint8Array {
	const buf = new Uint8Array(26);
	buf[0] = 0x87; // DWord Address Space Descriptor
	writeU16(buf, 1, 23);
	buf[3] = 0x00; // Memory Range
	buf[4] = 0x0C; // MinFixed | MaxFixed
	buf[5] = 0x01; // ReadWrite
	writeU32(buf, 6, 0);
	writeU32(buf, 10, min >>> 0);
	writeU32(buf, 14, max >>> 0);
	writeU32(buf, 18, 0);
	writeU32(buf, 22, ((max >>> 0) - (min >>> 0) + 1) >>> 0);
	return buf;
}

function resMemory32Fixed(base: number, length: number): Uint8Array {
	const buf = new Uint8Array(12);
	buf[0] = 0x86; // 32-Bit Fixed Memory Range Descriptor
	writeU16(buf, 1, 9);
	buf[3] = 0x01; // ReadWrite
	writeU32(buf, 4, base >>> 0);
	writeU32(buf, 8, length >>> 0);
	return buf;
}

function resIoPort(base: number, length: number): Uint8Array {
	const buf = new Uint8Array(8);
	buf[0] = 0x47; // Small I/O Port Descriptor (len 7)
	buf[1] = 0x01; // 16-bit decode
	writeU16(buf, 2, base);
	writeU16(buf, 4, base);
	buf[6] = 0x01; // Alignment
	buf[7] = length & 0xFF;
	return buf;
}

function resIrqNoFlags(irq: number): Uint8Array {
	const mask = (1 << (irq & 0x0F)) & 0xFFFF;
	return new Uint8Array([0x22, mask & 0xFF, (mask >>> 8) & 0xFF]);
}

function amlResourceTemplate(descriptors: readonly Uint8Array[]): Uint8Array {
	return amlBuffer(concatBytes([...descriptors, resEndTag()]));
}

// Build the DSDT AML payload defining \_S5, \_SB.PCI0 (_CRS, _PRT), and \_SB.PCI0.ISA children.
export function buildDsdtAml(hpetAddr = ACPI_HPET_ADDR): Uint8Array {
	// \_S5 package: [SLP_TYPa=0, SLP_TYPb=0, Reserved=0, Reserved=0]
	const s5Obj = amlName(
		'\\_S5',
		amlPackage([amlInteger(0), amlInteger(0), amlInteger(0), amlInteger(0)]),
	);

	// PCI0 _CRS: Bus 0, I/O 0x0000-0x0CF7 and 0x0D00-0xFFFF, MMIO 0xC0000000-0xFEBFFFFF.
	const pci0Crs = amlName(
		'_CRS',
		amlResourceTemplate([
			resWordBusNumber(0x0000, 0x0000),
			resWordIo(0x0000, 0x0CF7),
			resWordIo(0x0D00, 0xFFFF),
			resDWordMemory(0xC0000000, 0xFEBFFFFF),
		]),
	);

	// Slots 1..7 match pci.rs::populate_standard_devices (00:01.2 UHCI, 00:02.0 SVGA,
	// 00:03.0 NIC, 00:04.0 AHCI, 00:05.0 VMMDev, 00:06.0 AC97, plus slot 7 spare).
	const prtEntries: Uint8Array[] = [];
	for (let slot = 1; slot <= 7; slot++) {
		const adr = ((slot << 16) | 0xFFFF) >>> 0;
		for (let pin = 0; pin < 4; pin++) {
			let gsi: number;
			if (slot === 1 && pin === 3) {
				gsi = 10; // 00:01.2 UHCI INTD#
			} else if (slot === 3 && pin === 0) {
				gsi = 11; // 00:03.0 E1000/NE2000 INTA#
			} else if (slot === 4 && pin === 0) {
				gsi = 11; // 00:04.0 AHCI INTA#
			} else if (slot === 5 && pin === 0) {
				gsi = 9; // 00:05.0 VMMDev INTA#
			} else if (slot === 6 && pin === 0) {
				gsi = 11; // 00:06.0 AC97 INTA#
			} else {
				gsi = (slot + pin) % 2 === 0 ? 10 : 11;
			}
			prtEntries.push(
				amlPackage([
					amlDWord(adr),
					amlInteger(pin),
					amlInteger(0), // Source = 0 (direct GSI in SourceIndex)
					amlInteger(gsi),
				]),
			);
		}
	}
	const pci0Prt = amlName('_PRT', amlPackage(prtEntries));

	// ISA child devices under \_SB.PCI0.ISA (_ADR = 0x00010000).
	const hpetDev = amlDevice('HPET', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0103'))),
		amlName('_UID', amlInteger(0)),
		amlName('_CRS', amlResourceTemplate([resMemory32Fixed(hpetAddr, 0x400)])),
	]);

	const picDev = amlDevice('PIC', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0000'))),
		amlName(
			'_CRS',
			amlResourceTemplate([resIoPort(0x0020, 2), resIoPort(0x00A0, 2), resIrqNoFlags(2)]),
		),
	]);

	const timrDev = amlDevice('TIMR', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0100'))),
		amlName('_CRS', amlResourceTemplate([resIoPort(0x0040, 4), resIrqNoFlags(0)])),
	]);

	const rtcDev = amlDevice('RTC', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0B00'))),
		amlName('_CRS', amlResourceTemplate([resIoPort(0x0070, 2), resIrqNoFlags(8)])),
	]);

	const kbdDev = amlDevice('KBD', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0303'))),
		amlName(
			'_CRS',
			amlResourceTemplate([resIoPort(0x0060, 1), resIoPort(0x0064, 1), resIrqNoFlags(1)]),
		),
	]);

	const mouDev = amlDevice('MOU', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0F13'))),
		amlName('_CRS', amlResourceTemplate([resIrqNoFlags(12)])),
	]);

	const isaDev = amlDevice('ISA', [
		amlName('_ADR', amlDWord(0x00010000)),
		hpetDev,
		picDev,
		timrDev,
		rtcDev,
		kbdDev,
		mouDev,
	]);

	const pci0Dev = amlDevice('PCI0', [
		amlName('_HID', amlDWord(encodeEisaId('PNP0A03'))),
		amlName('_ADR', amlInteger(0)),
		amlName('_UID', amlInteger(0)),
		pci0Crs,
		pci0Prt,
		isaDev,
	]);

	const sbScope = amlScope('\\_SB', [pci0Dev]);

	return concatBytes([s5Obj, sbScope]);
}

// ============================================================================
// ACPI 2.0 table builders
// ============================================================================

function buildFacs(): Uint8Array {
	const facs = new Uint8Array(64);
	writeAscii(facs, 0, 'FACS', 4);
	writeU32(facs, 4, 64);
	facs[32] = 1; // ACPI 2.0 FACS version
	return facs;
}

function buildDsdt(hpetAddr: number): Uint8Array {
	const aml = buildDsdtAml(hpetAddr);
	const dsdt = new Uint8Array(36 + aml.length);
	writeSdtHeader(dsdt, 'DSDT', 2);
	dsdt.set(aml, 36);
	finalizeChecksum(dsdt, 9);
	return dsdt;
}

function buildFadt(facsAddr: number, dsdtAddr: number): Uint8Array {
	const fadt = new Uint8Array(244);
	writeSdtHeader(fadt, 'FACP', 3);

	writeU32(fadt, 36, facsAddr); // FIRMWARE_CTRL
	writeU32(fadt, 40, dsdtAddr); // DSDT
	fadt[44] = 0; // Reserved in ACPI 2.0+
	fadt[45] = 1; // Preferred_PM_Profile: Desktop
	writeU16(fadt, 46, ACPI_SCI_INT); // SCI_INT = 9
	writeU32(fadt, 48, ACPI_SMI_CMD_PORT); // SMI_CMD = 0xB2
	fadt[52] = ACPI_ENABLE_CMD; // ACPI_ENABLE = 0xF1
	fadt[53] = ACPI_DISABLE_CMD; // ACPI_DISABLE = 0xF0
	fadt[54] = 0; // S4BIOS_REQ
	fadt[55] = 0; // PSTATE_CNT

	writeU32(fadt, 56, ACPI_PM1A_EVT_BLK); // PM1a_EVT_BLK = 0x600
	writeU32(fadt, 60, 0); // PM1b_EVT_BLK
	writeU32(fadt, 64, ACPI_PM1A_CNT_BLK); // PM1a_CNT_BLK = 0x604
	writeU32(fadt, 68, 0); // PM1b_CNT_BLK
	writeU32(fadt, 72, 0); // PM2_CNT_BLK
	writeU32(fadt, 76, ACPI_PM_TMR_BLK); // PM_TMR_BLK = 0x608
	writeU32(fadt, 80, 0); // GPE0_BLK
	writeU32(fadt, 84, 0); // GPE1_BLK

	fadt[88] = ACPI_PM1_EVT_LEN; // PM1_EVT_LEN = 4
	fadt[89] = ACPI_PM1_CNT_LEN; // PM1_CNT_LEN = 2
	fadt[90] = 0; // PM2_CNT_LEN
	fadt[91] = ACPI_PM_TMR_LEN; // PM_TMR_LEN = 4
	fadt[92] = 0; // GPE0_BLK_LEN
	fadt[93] = 0; // GPE1_BLK_LEN
	fadt[94] = 0; // GPE1_BASE
	fadt[95] = 0; // CST_CNT

	writeU16(fadt, 96, 0x0065); // P_LVL2_LAT (>100 us: C2 unsupported)
	writeU16(fadt, 98, 0x03E9); // P_LVL3_LAT (>1000 us: C3 unsupported)
	writeU16(fadt, 100, 0); // FLUSH_SIZE
	writeU16(fadt, 102, 0); // FLUSH_STRIDE
	fadt[104] = 0; // DUTY_OFFSET
	fadt[105] = 0; // DUTY_WIDTH
	fadt[106] = 0; // DAY_ALRM
	fadt[107] = 0; // MON_ALRM
	fadt[108] = 0x32; // CENTURY
	writeU16(fadt, 109, 0x0003); // IAPC_BOOT_ARCH: LEGACY_DEVICES | 8042
	fadt[111] = 0; // Reserved

	const flags =
		ACPI_FADT_WBINVD |
		ACPI_FADT_PROC_C1 |
		ACPI_FADT_SLP_BUTTON |
		ACPI_FADT_TMR_VAL_EXT |
		ACPI_FADT_RESET_REG_SUP;
	writeU32(fadt, 112, flags);

	// RESET_REG: System I/O (1), 8-bit width, 0 offset, byte access (1), port 0xCF9.
	writeGas(fadt, 116, 1, 8, 0, 1, ACPI_RESET_REG_PORT);
	fadt[128] = ACPI_RESET_VALUE; // RESET_VALUE = 0x06

	// 64-bit extended pointers and GAS blocks (ACPI 2.0+).
	writeU64(fadt, 132, facsAddr); // X_FIRMWARE_CTRL
	writeU64(fadt, 140, dsdtAddr); // X_DSDT
	writeGas(fadt, 148, 1, 32, 0, 2, ACPI_PM1A_EVT_BLK); // X_PM1a_EVT_BLK
	writeGas(fadt, 172, 1, 16, 0, 2, ACPI_PM1A_CNT_BLK); // X_PM1a_CNT_BLK
	writeGas(fadt, 208, 1, 32, 0, 3, ACPI_PM_TMR_BLK); // X_PM_TMR_BLK

	finalizeChecksum(fadt, 9);
	return fadt;
}

function buildMadt(
	cpuCount: number,
	ioApicId: number,
	lapicAddr: number,
	ioApicAddr: number,
): Uint8Array {
	const count = Math.max(1, Math.min(64, Math.floor(cpuCount)));
	// 36 SDT + 8 MADT hdr + count*8 LAPIC + 12 IOAPIC + 10 ISO(IRQ0->GSI2) + 10 ISO(IRQ9->GSI9) + 6 LAPIC NMI
	const totalLen = 44 + count * 8 + 12 + 10 + 10 + 6;
	const madt = new Uint8Array(totalLen);
	writeSdtHeader(madt, 'APIC', 2);
	writeU32(madt, 36, lapicAddr >>> 0);
	writeU32(madt, 40, 0x00000001); // PCAT_COMPAT

	let pos = 44;

	// Type 0: Processor Local APIC per CPU.
	for (let apicId = 0; apicId < count; apicId++) {
		madt[pos] = 0;
		madt[pos + 1] = 8;
		madt[pos + 2] = apicId & 0xFF; // ACPI Processor UID
		madt[pos + 3] = apicId & 0xFF; // APIC ID
		writeU32(madt, pos + 4, 0x00000001); // Flags: Enabled
		pos += 8;
	}

	// Type 1: I/O APIC at 0xFEC00000.
	madt[pos] = 1;
	madt[pos + 1] = 12;
	madt[pos + 2] = ioApicId & 0xFF;
	madt[pos + 3] = 0;
	writeU32(madt, pos + 4, ioApicAddr >>> 0);
	writeU32(madt, pos + 8, 0); // Global System Interrupt Base
	pos += 12;

	// Type 2: Interrupt Source Override (ISA IRQ 0 -> GSI 2).
	madt[pos] = 2;
	madt[pos + 1] = 10;
	madt[pos + 2] = 0; // Bus: ISA
	madt[pos + 3] = 0; // Source IRQ 0
	writeU32(madt, pos + 4, 2); // GSI 2
	writeU16(madt, pos + 8, 0x0000); // Conforms to bus specification
	pos += 10;

	// Type 2: Interrupt Source Override (ISA IRQ 9 -> GSI 9, active-low level-triggered for SCI).
	madt[pos] = 2;
	madt[pos + 1] = 10;
	madt[pos + 2] = 0; // Bus: ISA
	madt[pos + 3] = ACPI_SCI_INT; // Source IRQ 9
	writeU32(madt, pos + 4, ACPI_SCI_INT); // GSI 9
	writeU16(madt, pos + 8, 0x000F); // Polarity=Active Low (3), Trigger=Level (3)
	pos += 10;

	// Type 4: Local APIC NMI (all processors, LINT1).
	madt[pos] = 4;
	madt[pos + 1] = 6;
	madt[pos + 2] = 0xFF; // All processors
	writeU16(madt, pos + 3, 0x0005); // Active High, Edge-triggered
	madt[pos + 5] = 1; // LINT1

	finalizeChecksum(madt, 9);
	return madt;
}

function buildHpetTable(hpetAddr: number): Uint8Array {
	const hpet = new Uint8Array(56);
	writeSdtHeader(hpet, 'HPET', 1);
	writeU32(hpet, 36, HPET_GCAP_LO); // Event Timer Block ID
	writeGas(hpet, 40, 0, 64, 0, 0, hpetAddr >>> 0); // System Memory base address
	hpet[52] = 0; // HPET Number
	writeU16(hpet, 53, ACPI_HPET_MIN_TICK); // Main Counter Minimum Clock_tick = 128
	hpet[55] = 0; // Page Protection and OEM Attribute
	finalizeChecksum(hpet, 9);
	return hpet;
}

function buildRsdt(entries: readonly number[]): Uint8Array {
	const rsdt = new Uint8Array(36 + entries.length * 4);
	writeSdtHeader(rsdt, 'RSDT', 1);
	for (let i = 0; i < entries.length; i++) {
		writeU32(rsdt, 36 + i * 4, entries[i] >>> 0);
	}
	finalizeChecksum(rsdt, 9);
	return rsdt;
}

function buildXsdt(entries: readonly number[]): Uint8Array {
	const xsdt = new Uint8Array(36 + entries.length * 8);
	writeSdtHeader(xsdt, 'XSDT', 1);
	for (let i = 0; i < entries.length; i++) {
		writeU64(xsdt, 36 + i * 8, entries[i] >>> 0);
	}
	finalizeChecksum(xsdt, 9);
	return xsdt;
}

function buildRsdp(rsdtAddr: number, xsdtAddr: number): Uint8Array {
	const rsdp = new Uint8Array(36);
	writeAscii(rsdp, 0, 'RSD PTR ', 8);
	writeAscii(rsdp, 9, ACPI_OEM_ID, 6);
	rsdp[15] = 2; // ACPI 2.0 revision
	writeU32(rsdp, 16, rsdtAddr >>> 0);
	writeU32(rsdp, 20, 36); // Length
	writeU64(rsdp, 24, xsdtAddr >>> 0);
	// Byte 8 is the ACPI 1.0 checksum over bytes 0..19.
	finalizeChecksum(rsdp, 8, 0, 20);
	// Byte 32 is the ACPI 2.0 extended checksum over all 36 bytes.
	finalizeChecksum(rsdp, 32, 0, 36);
	return rsdp;
}

// Build the complete set of ACPI 2.0 tables laid out from acpiBase, plus RSDP at rsdpAddr.
export function buildAcpiTables(options: AcpiTableOptions): AcpiTableBundle {
	const acpiBase = options.acpiBase >>> 0;
	const rsdpAddr = options.rsdpAddr >>> 0;
	const cpuCount = Math.max(1, Math.min(64, Math.floor(options.cpuCount ?? 1)));
	const ioApicId = options.ioApicId ?? cpuCount;
	const lapicAddr = (options.lapicAddr ?? ACPI_LAPIC_ADDR) >>> 0;
	const ioApicAddr = (options.ioApicAddr ?? ACPI_IOAPIC_ADDR) >>> 0;
	const hpetAddr = (options.hpetAddr ?? ACPI_HPET_ADDR) >>> 0;

	const facs = buildFacs();
	const dsdt = buildDsdt(hpetAddr);
	const madt = buildMadt(cpuCount, ioApicId, lapicAddr, ioApicAddr);
	const hpet = buildHpetTable(hpetAddr);

	// Lay out tables inside the ACPI Reclaimable region starting at acpiBase.
	// FACS must be 64-byte aligned per ACPI spec.
	const facsAddr = alignUp(acpiBase, 64);
	const dsdtAddr = alignUp(facsAddr + facs.length, 16);
	const fadtAddr = alignUp(dsdtAddr + dsdt.length, 16);
	const fadt = buildFadt(facsAddr, dsdtAddr);

	const madtAddr = alignUp(fadtAddr + fadt.length, 16);
	const hpetTableAddr = alignUp(madtAddr + madt.length, 16);
	const rsdtAddr = alignUp(hpetTableAddr + hpet.length, 16);

	const sdtPointers = [fadtAddr, madtAddr, hpetTableAddr];
	const rsdt = buildRsdt(sdtPointers);

	const xsdtAddr = alignUp(rsdtAddr + rsdt.length, 16);
	const xsdt = buildXsdt(sdtPointers);

	const totalSize = xsdtAddr + xsdt.length - acpiBase;
	const reclaimBlob = new Uint8Array(totalSize);
	reclaimBlob.set(facs, facsAddr - acpiBase);
	reclaimBlob.set(dsdt, dsdtAddr - acpiBase);
	reclaimBlob.set(fadt, fadtAddr - acpiBase);
	reclaimBlob.set(madt, madtAddr - acpiBase);
	reclaimBlob.set(hpet, hpetTableAddr - acpiBase);
	reclaimBlob.set(rsdt, rsdtAddr - acpiBase);
	reclaimBlob.set(xsdt, xsdtAddr - acpiBase);

	const rsdp = buildRsdp(rsdtAddr, xsdtAddr);

	return {
		acpiBase,
		rsdpAddr,
		totalSize,
		reclaimBlob,
		rsdp,
		addresses: {
			rsdp: rsdpAddr,
			facs: facsAddr,
			dsdt: dsdtAddr,
			fadt: fadtAddr,
			madt: madtAddr,
			hpet: hpetTableAddr,
			rsdt: rsdtAddr,
			xsdt: xsdtAddr,
		},
		tables: {
			rsdp,
			facs,
			dsdt,
			fadt,
			madt,
			hpet,
			rsdt,
			xsdt,
		},
	};
}

// ============================================================================
// PIIX4-compatible ACPI Power Management Device
// ============================================================================

export interface AcpiPmOptions {
	onPowerOff?: () => void;
	onSleep?: (slpTyp: number) => void;
	onReset?: () => void;
	onSci?: () => void;
	// Optional monotonic clock returning nanoseconds. Defaults to performance.now() * 1e6.
	nowNs?: () => number;
	// Optional nanoseconds added on each low-register PM_TMR read so tight busy-wait loops
	// see the counter advance within a single execution slice.
	readTickNs?: number;
}

export interface AcpiPmDeviceState {
	smiCmd: number;
	pm1Sts: number;
	pm1En: number;
	pm1Cnt: number;
	manualNs: number;
	lastPmTmr: number;
}

export class AcpiPmDevice implements IoPortHandler {
	onPowerOff?: () => void;
	onSleep?: (slpTyp: number) => void;
	onReset?: () => void;
	onSci?: () => void;

	private smiCmd = 0;
	private pm1Sts = 0;
	private pm1En = 0;
	private pm1Cnt = 0;

	private readonly nowNs: () => number;
	private baseNs: number;
	private manualNs = 0;
	private lastPmTmr = 0;
	readTickNs = 0;

	constructor(options: AcpiPmOptions = {}) {
		this.onPowerOff = options.onPowerOff;
		this.onSleep = options.onSleep;
		this.onReset = options.onReset;
		this.onSci = options.onSci;
		this.nowNs = options.nowNs ?? (() => performance.now() * 1_000_000);
		this.baseNs = this.nowNs();
		this.readTickNs = options.readTickNs && options.readTickNs > 0 ? options.readTickNs : 0;
	}

	reset(): void {
		this.smiCmd = 0;
		this.pm1Sts = 0;
		this.pm1En = 0;
		this.pm1Cnt = 0;
		this.baseNs = this.nowNs();
		this.manualNs = 0;
		this.lastPmTmr = 0;
	}

	exportState(): AcpiPmDeviceState {
		return {
			smiCmd: this.smiCmd & 0xFF,
			pm1Sts: this.pm1Sts & 0xFFFF,
			pm1En: this.pm1En & 0xFFFF,
			pm1Cnt: this.pm1Cnt & 0xFFFF,
			manualNs: this.manualNs,
			lastPmTmr: this.lastPmTmr >>> 0,
		};
	}

	importState(state: Partial<AcpiPmDeviceState> | null | undefined): void {
		if (!state) {
			this.reset();
			return;
		}
		this.smiCmd = (state.smiCmd ?? 0) & 0xFF;
		this.pm1Sts = (state.pm1Sts ?? 0) & 0xFFFF;
		this.pm1En = (state.pm1En ?? 0) & 0xFFFF;
		this.pm1Cnt = (state.pm1Cnt ?? 0) & 0xFFFF;
		this.baseNs = this.nowNs();
		this.manualNs =
			typeof state.manualNs === 'number' && Number.isFinite(state.manualNs)
				? Math.max(0, state.manualNs)
				: 0;
		this.lastPmTmr = (state.lastPmTmr ?? 0) >>> 0;
	}

	isAcpiEnabled(): boolean {
		return (this.pm1Cnt & ACPI_PM1_CNT_SCI_EN) !== 0;
	}

	getPm1Sts(): number {
		return this.pm1Sts & 0xFFFF;
	}

	getPm1En(): number {
		return this.pm1En & 0xFFFF;
	}

	getPm1Cnt(): number {
		return this.pm1Cnt & 0xFFFF;
	}

	// Manually advance PM timer time (useful for deterministic VM stepping and unit tests).
	advanceNs(deltaNs: number): void {
		if (deltaNs <= 0) return;
		this.manualNs += deltaNs;
		this.readPmTimer();
	}

	// Raise a PM1 status event (e.g. power button press) and signal SCI if enabled.
	raisePm1Event(stsBit: number): void {
		this.pm1Sts = (this.pm1Sts | (stsBit & 0xFFFF)) & 0xFFFF;
		if (this.isAcpiEnabled() && (this.pm1Sts & this.pm1En) !== 0) {
			this.onSci?.();
		}
	}

	// Read the live 32-bit 3.579545 MHz ACPI PM timer counter.
	readPmTimer(): number {
		const elapsedNs = Math.max(0, this.nowNs() - this.baseNs) + this.manualNs;
		const ticks = Math.floor((elapsedNs * ACPI_PM_TMR_FREQ_HZ) / 1_000_000_000);
		const value = ticks >>> 0;
		// Detect 32-bit MSB transition for TMR_STS overflow notification.
		if (((this.lastPmTmr ^ value) & 0x80000000) !== 0 && (value & 0x80000000) === 0) {
			this.raisePm1Event(ACPI_PM1_STS_TMR_STS);
		}
		this.lastPmTmr = value;
		return value;
	}

	private writePm1Cnt16(value: number): void {
		const v = value & 0xFFFF;
		// SLP_EN is write-only and reads back as 0.
		this.pm1Cnt = v & ~ACPI_PM1_CNT_SLP_EN;
		if ((v & ACPI_PM1_CNT_SLP_EN) !== 0) {
			const slpTyp = (v & ACPI_PM1_CNT_SLP_TYP_MASK) >>> ACPI_PM1_CNT_SLP_TYP_SHIFT;
			this.onSleep?.(slpTyp);
			if (slpTyp === ACPI_S5_SLP_TYP) {
				this.onPowerOff?.();
			}
		}
	}

	in8(port: number): number {
		const p = port & 0xFFFF;
		switch (p) {
			case ACPI_SMI_CMD_PORT:
				return this.smiCmd & 0xFF;
			case ACPI_PM1A_EVT_BLK:
				return this.pm1Sts & 0xFF;
			case ACPI_PM1A_EVT_BLK + 1:
				return (this.pm1Sts >>> 8) & 0xFF;
			case ACPI_PM1A_EVT_BLK + 2:
				return this.pm1En & 0xFF;
			case ACPI_PM1A_EVT_BLK + 3:
				return (this.pm1En >>> 8) & 0xFF;
			case ACPI_PM1A_CNT_BLK:
				return this.pm1Cnt & 0xFF;
			case ACPI_PM1A_CNT_BLK + 1:
				return (this.pm1Cnt >>> 8) & 0xFF;
			case ACPI_PM_TMR_BLK:
				if (this.readTickNs > 0) this.manualNs += this.readTickNs;
				return this.readPmTimer() & 0xFF;
			case ACPI_PM_TMR_BLK + 1:
			case ACPI_PM_TMR_BLK + 2:
			case ACPI_PM_TMR_BLK + 3: {
				const shift = (p - ACPI_PM_TMR_BLK) * 8;
				return (this.readPmTimer() >>> shift) & 0xFF;
			}
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const p = port & 0xFFFF;
		const v = value & 0xFF;
		switch (p) {
			case ACPI_SMI_CMD_PORT:
				this.smiCmd = v;
				if (v === ACPI_ENABLE_CMD) {
					this.pm1Cnt |= ACPI_PM1_CNT_SCI_EN;
				} else if (v === ACPI_DISABLE_CMD) {
					this.pm1Cnt &= ~ACPI_PM1_CNT_SCI_EN;
				}
				return;
			case ACPI_PM1A_EVT_BLK:
				this.pm1Sts &= ~v;
				return;
			case ACPI_PM1A_EVT_BLK + 1:
				this.pm1Sts &= ~(v << 8);
				return;
			case ACPI_PM1A_EVT_BLK + 2:
				this.pm1En = (this.pm1En & 0xFF00) | v;
				return;
			case ACPI_PM1A_EVT_BLK + 3:
				this.pm1En = (this.pm1En & 0x00FF) | (v << 8);
				return;
			case ACPI_PM1A_CNT_BLK:
				this.writePm1Cnt16((this.pm1Cnt & 0xFF00) | v);
				return;
			case ACPI_PM1A_CNT_BLK + 1:
				this.writePm1Cnt16((this.pm1Cnt & 0x00FF) | (v << 8));
				return;
			case ACPI_RESET_REG_PORT:
				if ((v & ACPI_RESET_VALUE) === ACPI_RESET_VALUE) {
					this.onReset?.();
				}
				return;
			default:
				return;
		}
	}

	in16(port: number): number {
		const p = port & 0xFFFF;
		switch (p) {
			case ACPI_PM1A_EVT_BLK:
				return this.pm1Sts & 0xFFFF;
			case ACPI_PM1A_EVT_BLK + 2:
				return this.pm1En & 0xFFFF;
			case ACPI_PM1A_CNT_BLK:
				return this.pm1Cnt & 0xFFFF;
			case ACPI_PM_TMR_BLK:
				if (this.readTickNs > 0) this.manualNs += this.readTickNs;
				return this.readPmTimer() & 0xFFFF;
			case ACPI_PM_TMR_BLK + 2:
				return (this.readPmTimer() >>> 16) & 0xFFFF;
			default:
				return this.in8(p) | (this.in8(p + 1) << 8);
		}
	}

	out16(port: number, value: number): void {
		const p = port & 0xFFFF;
		const v = value & 0xFFFF;
		switch (p) {
			case ACPI_PM1A_EVT_BLK:
				// Write-1-to-clear PM1_STS.
				this.pm1Sts &= ~v;
				return;
			case ACPI_PM1A_EVT_BLK + 2:
				this.pm1En = v;
				return;
			case ACPI_PM1A_CNT_BLK:
				this.writePm1Cnt16(v);
				return;
			default:
				this.out8(p, v & 0xFF);
				this.out8(p + 1, (v >>> 8) & 0xFF);
				return;
		}
	}

	in32(port: number): number {
		const p = port & 0xFFFF;
		switch (p) {
			case ACPI_PM1A_EVT_BLK:
				return ((this.pm1Sts & 0xFFFF) | ((this.pm1En & 0xFFFF) << 16)) >>> 0;
			case ACPI_PM_TMR_BLK:
				if (this.readTickNs > 0) this.manualNs += this.readTickNs;
				return this.readPmTimer() >>> 0;
			default:
				return (this.in16(p) | (this.in16(p + 2) << 16)) >>> 0;
		}
	}

	out32(port: number, value: number): void {
		const p = port & 0xFFFF;
		const v = value >>> 0;
		switch (p) {
			case ACPI_PM1A_EVT_BLK:
				this.pm1Sts &= ~(v & 0xFFFF);
				this.pm1En = (v >>> 16) & 0xFFFF;
				return;
			default:
				this.out16(p, v & 0xFFFF);
				this.out16(p + 2, (v >>> 16) & 0xFFFF);
				return;
		}
	}
}
