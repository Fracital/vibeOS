// vibeDOS PC BIOS interrupts (INT 08h/09h/10h/11h/12h/13h/15h/16h/1Ah/1Ch/33h) via DOSBox callbacks.

import {
	ACPI_DISABLE_CMD,
	ACPI_ENABLE_CMD,
	ACPI_PM1A_CNT_BLK,
	ACPI_PM1A_EVT_BLK,
	ACPI_PM1_CNT_LEN,
	ACPI_PM1_EVT_LEN,
	ACPI_PM_TMR_BLK,
	ACPI_PM_TMR_LEN,
	ACPI_SCI_INT,
	ACPI_SMI_CMD_PORT,
	buildAcpiTables,
	type AcpiTableBundle,
} from './acpi';
import { Cpu16, REG_EDI, SREG_ES } from './cpu16';
import type { DosExtenders } from './dosExtenders';
import { MemoryIdeBlockDevice, type DirtySectorEntry, type IdeBlockDevice } from './ide';
import type { PciIrqRouting } from './pci';
import {
	BochsSvga,
	VBE_DEFAULT_PREFERRED_HEIGHT,
	VBE_DEFAULT_PREFERRED_WIDTH,
	VBE_DISPI_DISABLED,
	VBE_DISPI_ENABLED,
	VBE_DISPI_INDEX_BANK,
	VBE_DISPI_INDEX_BPP,
	VBE_DISPI_INDEX_ENABLE,
	VBE_DISPI_INDEX_XRES,
	VBE_DISPI_INDEX_YRES,
	VBE_DISPI_IOPORT_DATA,
	VBE_DISPI_IOPORT_INDEX,
	VBE_DISPI_LFB_ENABLED,
	VBE_DISPI_NOCLEARMEM,
	VBE_DYNAMIC_MODE_16BPP,
	VBE_DYNAMIC_MODE_32BPP,
	VBE_DYNAMIC_MODE_32BPP_ALT,
} from './svga';
import {
	BDA_ACTIVE_PAGE,
	BDA_CURSOR_POS,
	BDA_CURSOR_SHAPE,
	BDA_EBDA_SEG,
	BDA_EQUIPMENT,
	BDA_HD_COUNT,
	BDA_KBD_BUF_PTR_END,
	BDA_KBD_BUF_PTR_START,
	BDA_KBD_HEAD,
	BDA_KBD_SHIFT1,
	BDA_KBD_SHIFT2,
	BDA_KBD_TAIL,
	BDA_MEM_KB,
	BDA_TIMER_MIDNIGHT,
	BDA_TIMER_TICKS,
	BDA_VIDEO_COLS,
	BDA_VIDEO_MODE,
	BIOS_ROM_SEG,
	DosMemory,
	EBDA_PHYS,
	EBDA_SEG,
	EBDA_SIZE_KB,
} from './memory';
import { VgaController } from './vga';

export interface DiskGeometry {
	cylinders: number;
	heads: number;
	sectorsPerTrack: number;
	driveType: number; // CMOS/INT 13h/08h floppy type (4 = 1.44M, 0 = HDD)
}

export const EL_TORITO_SECTOR_SIZE = 2048;

export interface ElToritoBootInfo {
	bootCatalogLba: number;
	platformId: number;
	bootIndicator: number;
	mediaType: number; // 0 = No Emulation, 1 = 1.2M, 2 = 1.44M, 3 = 2.88M, 4 = HDD
	loadSegment: number; // Defaults to 0x07C0 when catalog entry has 0
	systemType: number;
	sectorCount: number; // Number of 512-byte virtual sectors to load
	loadRba: number; // Starting 2048-byte ISO LBA of boot image
}

export interface ElToritoSpecPacket {
	mediaType: number;
	driveNumber: number;
	controllerIndex: number;
	bootCatalogLba: number;
	loadRba: number;
	loadSegment: number;
	sectorCount: number;
}

export interface DiskImage {
	data: Uint8Array;
	blockDevice: IdeBlockDevice;
	sizeBytes: number;
	sectorSize: number;
	geometry: DiskGeometry;
	readOnly: boolean;
}

export interface MouseState {
	x: number;
	y: number;
	buttons: number;
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	cursorVisible: number;
	mickeyX: number;
	mickeyY: number;
	userMask: number;
	userSeg: number;
	userOff: number;
	pressCount: [number, number, number];
	releaseCount: [number, number, number];
	lastPressX: [number, number, number];
	lastPressY: [number, number, number];
	lastReleaseX: [number, number, number];
	lastReleaseY: [number, number, number];
}

// Callback IDs in BIOS ROM (0x00..0x3F reserved for BIOS, 0x40..0x7F reserved for DOS)
export const CB_INT08 = 0x08;
export const CB_INT09 = 0x09;
export const CB_INT10 = 0x10;
export const CB_INT11 = 0x11;
export const CB_INT12 = 0x12;
export const CB_INT13 = 0x13;
export const CB_INT15 = 0x15;
export const CB_INT16 = 0x16;
export const CB_INT1A = 0x1A;
export const CB_INT1C = 0x1C;
export const CB_INT2F_BIOS = 0x2F;
export const CB_INT33 = 0x33;
export const CB_INT74 = 0x34;
export const CB_DEFAULT_IRET = 0x3F;

// Standard XT Set 1 scancode -> ASCII (unshifted)
const SCANCODE_TO_ASCII: Record<number, number> = {
	0x01: 0x1B, 0x02: 0x31, 0x03: 0x32, 0x04: 0x33, 0x05: 0x34, 0x06: 0x35,
	0x07: 0x36, 0x08: 0x37, 0x09: 0x38, 0x0A: 0x39, 0x0B: 0x30, 0x0C: 0x2D,
	0x0D: 0x3D, 0x0E: 0x08, 0x0F: 0x09, 0x10: 0x71, 0x11: 0x77, 0x12: 0x65,
	0x13: 0x72, 0x14: 0x74, 0x15: 0x79, 0x16: 0x75, 0x17: 0x69, 0x18: 0x6F,
	0x19: 0x70, 0x1A: 0x5B, 0x1B: 0x5D, 0x1C: 0x0D, 0x1E: 0x61, 0x1F: 0x73,
	0x20: 0x64, 0x21: 0x66, 0x22: 0x67, 0x23: 0x68, 0x24: 0x6A, 0x25: 0x6B,
	0x26: 0x6C, 0x27: 0x3B, 0x28: 0x27, 0x29: 0x60, 0x2B: 0x5C, 0x2C: 0x7A,
	0x2D: 0x78, 0x2E: 0x63, 0x2F: 0x76, 0x30: 0x62, 0x31: 0x6E, 0x32: 0x6D,
	0x33: 0x2C, 0x34: 0x2E, 0x35: 0x2F, 0x37: 0x2A, 0x39: 0x20, 0x4A: 0x2D,
	0x4E: 0x2B,
};

// Standard XT Set 1 scancode -> ASCII (shifted)
const SCANCODE_TO_ASCII_SHIFTED: Record<number, number> = {
	0x01: 0x1B, 0x02: 0x21, 0x03: 0x40, 0x04: 0x23, 0x05: 0x24, 0x06: 0x25,
	0x07: 0x5E, 0x08: 0x26, 0x09: 0x2A, 0x0A: 0x28, 0x0B: 0x29, 0x0C: 0x5F,
	0x0D: 0x2B, 0x0E: 0x08, 0x0F: 0x00, 0x10: 0x51, 0x11: 0x57, 0x12: 0x45,
	0x13: 0x52, 0x14: 0x54, 0x15: 0x59, 0x16: 0x55, 0x17: 0x49, 0x18: 0x4F,
	0x19: 0x50, 0x1A: 0x7B, 0x1B: 0x7D, 0x1C: 0x0D, 0x1E: 0x41, 0x1F: 0x53,
	0x20: 0x44, 0x21: 0x46, 0x22: 0x47, 0x23: 0x48, 0x24: 0x4A, 0x25: 0x4B,
	0x26: 0x4C, 0x27: 0x3A, 0x28: 0x22, 0x29: 0x7E, 0x2B: 0x7C, 0x2C: 0x5A,
	0x2D: 0x58, 0x2E: 0x43, 0x2F: 0x56, 0x30: 0x42, 0x31: 0x4E, 0x32: 0x4D,
	0x33: 0x3C, 0x34: 0x3E, 0x35: 0x3F, 0x37: 0x2A, 0x39: 0x20, 0x4A: 0x2D,
	0x4E: 0x2B,
};

function toBcd(n: number): number {
	return (((Math.floor(n / 10) % 10) << 4) | (n % 10)) & 0xFF;
}

function readIsoSector(source: Uint8Array | IdeBlockDevice, isoLba: number): Uint8Array | null {
	const byteOff = isoLba * EL_TORITO_SECTOR_SIZE;
	if (source instanceof Uint8Array) {
		if (byteOff < 0 || byteOff + EL_TORITO_SECTOR_SIZE > source.byteLength) return null;
		return source.subarray(byteOff, byteOff + EL_TORITO_SECTOR_SIZE);
	}
	if (byteOff < 0 || byteOff + EL_TORITO_SECTOR_SIZE > source.sizeBytes) return null;
	const sector = source.readSectors(isoLba * 4, 4);
	return sector.byteLength >= EL_TORITO_SECTOR_SIZE ? sector : null;
}

function readU16Le(buf: Uint8Array, off: number): number {
	return (buf[off] | (buf[off + 1] << 8)) & 0xFFFF;
}

function readU32Le(buf: Uint8Array, off: number): number {
	return (
		(buf[off] |
			(buf[off + 1] << 8) |
			(buf[off + 2] << 16) |
			(buf[off + 3] << 24)) >>>
		0
	);
}

const EL_TORITO_SIG = 'EL TORITO SPECIFICATION';

export function parseElToritoBootInfo(source: Uint8Array | IdeBlockDevice): ElToritoBootInfo | null {
	const sizeBytes = source instanceof Uint8Array ? source.byteLength : source.sizeBytes;
	if (sizeBytes < 18 * EL_TORITO_SECTOR_SIZE) return null;

	// Scan ISO 9660 Volume Descriptors starting at LBA 17 for the El Torito Boot Record.
	let bootCatalogLba = -1;
	for (let lba = 17; lba < 32; lba++) {
		const vd = readIsoSector(source, lba);
		if (!vd) break;
		// Verify "CD001" identifier at bytes 1..5
		if (
			vd[1] !== 0x43 ||
			vd[2] !== 0x44 ||
			vd[3] !== 0x30 ||
			vd[4] !== 0x30 ||
			vd[5] !== 0x31
		) {
			break;
		}
		const vdType = vd[0];
		if (vdType === 0xFF) break; // Volume Descriptor Set Terminator
		if (vdType !== 0x00 || vd[6] !== 0x01) continue;

		let sigMatch = true;
		for (let i = 0; i < EL_TORITO_SIG.length; i++) {
			if (vd[7 + i] !== EL_TORITO_SIG.charCodeAt(i)) {
				sigMatch = false;
				break;
			}
		}
		if (sigMatch) {
			bootCatalogLba = readU32Le(vd, 71);
			break;
		}
	}
	if (bootCatalogLba <= 0) return null;

	const catalog = readIsoSector(source, bootCatalogLba);
	if (!catalog) return null;

	// Validation Entry (bytes 0..31): Header ID = 0x01, key bytes = 0x55, 0xAA, 16-bit word sum = 0.
	if (catalog[0] !== 0x01 || catalog[30] !== 0x55 || catalog[31] !== 0xAA) return null;
	let wordSum = 0;
	for (let i = 0; i < 32; i += 2) {
		wordSum = (wordSum + readU16Le(catalog, i)) & 0xFFFF;
	}
	if (wordSum !== 0) return null;

	// Initial/Default Entry (bytes 32..63)
	const bootIndicator = catalog[32];
	if (bootIndicator !== 0x88) return null;
	const mediaType = catalog[33] & 0x0F;
	const rawLoadSeg = readU16Le(catalog, 34);
	const loadSegment = rawLoadSeg === 0 ? 0x07C0 : rawLoadSeg;
	const systemType = catalog[36];
	const rawSectorCount = readU16Le(catalog, 38);
	const sectorCount = rawSectorCount === 0 ? (mediaType === 0 ? 4 : 1) : rawSectorCount;
	const loadRba = readU32Le(catalog, 40);
	if (loadRba * EL_TORITO_SECTOR_SIZE >= sizeBytes) return null;

	return {
		bootCatalogLba,
		platformId: catalog[1],
		bootIndicator,
		mediaType,
		loadSegment,
		systemType,
		sectorCount,
		loadRba,
	};
}

export function detectDiskGeometry(byteLength: number, drive: number): DiskGeometry {
	if (drive < 0x80) {
		switch (byteLength) {
			case 163840: return { cylinders: 40, heads: 1, sectorsPerTrack: 8, driveType: 1 };
			case 184320: return { cylinders: 40, heads: 1, sectorsPerTrack: 9, driveType: 1 };
			case 327680: return { cylinders: 40, heads: 2, sectorsPerTrack: 8, driveType: 1 };
			case 368640: return { cylinders: 40, heads: 2, sectorsPerTrack: 9, driveType: 1 };
			case 737280: return { cylinders: 80, heads: 2, sectorsPerTrack: 9, driveType: 3 };
			case 1228800: return { cylinders: 80, heads: 2, sectorsPerTrack: 15, driveType: 2 };
			case 1474560: return { cylinders: 80, heads: 2, sectorsPerTrack: 18, driveType: 4 };
			case 2949120: return { cylinders: 80, heads: 2, sectorsPerTrack: 36, driveType: 6 };
			default: {
				const totalSectors = Math.max(1, Math.ceil(byteLength / 512));
				const spt = 18;
				const heads = 2;
				const cyls = Math.max(1, Math.ceil(totalSectors / (heads * spt)));
				return { cylinders: cyls, heads, sectorsPerTrack: spt, driveType: 4 };
			}
		}
	}
	const totalSectors = Math.max(1, Math.ceil(byteLength / 512));
	const spt = 63;
	let heads = 16;
	while (heads < 128 && Math.ceil(totalSectors / (heads * spt)) > 1024) {
		heads *= 2;
	}
	if (Math.ceil(totalSectors / (heads * spt)) > 1024) {
		heads = 255;
	}
	const cyls = Math.max(1, Math.min(1024, Math.ceil(totalSectors / (heads * spt))));
	return { cylinders: cyls, heads, sectorsPerTrack: spt, driveType: 0 };
}

// Standard IBM PC BIOS ROM entry points for hardware IRQ / disk / video stubs
const INT08_ROM_OFF = 0xFEA5;
const INT09_ROM_OFF = 0xE987;
const INT10_ROM_OFF = 0xF065;
const INT10_PORT_TABLE_OFF = 0xF100;
const INT13_ROM_OFF = 0xEC59;
const INT74_ROM_OFF = 0xEF40;
const INT74_CB_PTR_OFF = 0xEF80;
// Default handlers for hardware IRQs no BIOS service owns (IRQ 2-7 and 8-15 except 12),
// 16 bytes per IRQ number. F400..F4FF is zero in a fresh ROM and in every shipped .vds.br.
const HWIRQ_DEFAULT_ROM_OFF = 0xF400;
const HWIRQ_DEFAULT_STUB_SIZE = 16;
const HWIRQ_DEFAULT_IRQS: readonly number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15];

// Real x86 specific-EOI stub for one hardware IRQ. The EOI goes through OUT so a V86
// monitor (EMM386/JEMM, Windows VPICD) traps it like any guest EOI; a specific EOI is a
// no-op for a spurious IRQ 7/15 whose ISR bit was never set.
function hwIrqDefaultStub(irq: number): number[] {
	if (irq < 8) {
		return [
			0x50,               // push ax
			0xB0, 0x60 | irq,   // mov al, 0x60 | irq (specific EOI)
			0xE6, 0x20,         // out 0x20, al
			0x58,               // pop ax
			0xCF,               // iret
		];
	}
	return [
		0x50,                       // push ax
		0xB0, 0x60 | (irq - 8),     // mov al, 0x60 | (irq - 8)
		0xE6, 0xA0,                 // out 0xA0, al (slave specific EOI)
		0xB0, 0x62,                 // mov al, 0x62
		0xE6, 0x20,                 // out 0x20, al (master specific EOI for the IRQ 2 cascade)
		0x58,                       // pop ax
		0xCF,                       // iret
	];
}

function hwIrqVector(irq: number): number {
	return irq < 8 ? 0x08 + irq : 0x70 + (irq - 8);
}

// ACPI 1.0 RSDP/RSDT/MADT/FADT/FACS/DSDT tables in BIOS ROM.
// MADT sits at 0xFD000 (1 KiB window) so up to 32 Local APIC entries fit without overlapping FADT/FACS/DSDT.
export const ACPI_RSDP_ROM_OFF = 0xE100;
export const ACPI_RSDT_ROM_OFF = 0xE140;
export const ACPI_MADT_ROM_OFF = 0xD000;
export const ACPI_FADT_ROM_OFF = 0xE200;
export const ACPI_FACS_ROM_OFF = 0xE280;
export const ACPI_DSDT_ROM_OFF = 0xE2C0;
export const ACPI_RSDP_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_RSDP_ROM_OFF;
export const ACPI_RSDT_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_RSDT_ROM_OFF;
export const ACPI_MADT_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_MADT_ROM_OFF;
export const ACPI_FADT_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_FADT_ROM_OFF;
export const ACPI_FACS_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_FACS_ROM_OFF;
export const ACPI_DSDT_ROM_PHYS = (BIOS_ROM_SEG << 4) + ACPI_DSDT_ROM_OFF;

// Full ACPI 2.0 RSDP/RSDT/XSDT/FADT/MADT/HPET/FACS/DSDT tables in 0xFA000..0xFCFFF BIOS ROM,
// plus a writable copy of the RSDP inside the 1 KiB EBDA at 0x9FC10 for bootloaders like grldr.
export const ACPI2_RSDP_ROM_PHYS = 0x000FA000;
export const ACPI2_TABLES_ROM_PHYS = 0x000FA100;
export const ACPI2_RSDP_EBDA_PHYS = EBDA_PHYS + 0x10;

// Intel MP Specification v1.4 tables in BIOS ROM (PCMP at 0xFD400 fits up to 32 CPUs well below PCI at 0xFE000)
export const MP_CONFIG_ROM_OFF = 0xD400;
export const MP_FLOATING_ROM_OFF = 0xE600;
export const MP_CONFIG_ROM_PHYS = (BIOS_ROM_SEG << 4) + MP_CONFIG_ROM_OFF;
export const MP_FLOATING_ROM_PHYS = (BIOS_ROM_SEG << 4) + MP_FLOATING_ROM_OFF;

// PCI IRQ routing table ($PIR) at F000:E400, between the ACPI 1.0 tables (E100..E3FF) and the MP
// floating pointer (E600); 16-byte aligned as the specification requires for its F0000 scan
export const PIR_ROM_PHYS = (BIOS_ROM_SEG << 4) + 0xE400;
const PIR_ROM_MAX = 0x200;

// VBE 2.0 VGA Option ROM tables at C000:0100 (OEM string) and C000:0140 (mode list)
const VBE_ROM_SEG = 0xC000;
const VBE_OEM_STR_OFF = 0x0100;
const VBE_MODE_LIST_OFF = 0x0140;
const VBE_OEM_STR_PTR = ((VBE_ROM_SEG << 16) | VBE_OEM_STR_OFF) >>> 0;
const VBE_MODE_LIST_PTR = ((VBE_ROM_SEG << 16) | VBE_MODE_LIST_OFF) >>> 0;

export interface VbeModeEntry {
	mode: number;
	width: number;
	height: number;
	bpp: number;
}

export const VBE_MODES: ReadonlyArray<VbeModeEntry> = [
	{ mode: 0x0101, width: 640, height: 480, bpp: 8 },
	{ mode: 0x0103, width: 800, height: 600, bpp: 8 },
	{ mode: 0x0105, width: 1024, height: 768, bpp: 8 },
	{ mode: 0x0107, width: 1280, height: 1024, bpp: 8 },
	{ mode: 0x0111, width: 640, height: 480, bpp: 16 },
	{ mode: 0x0112, width: 640, height: 480, bpp: 24 },
	{ mode: 0x0114, width: 800, height: 600, bpp: 16 },
	{ mode: 0x0115, width: 800, height: 600, bpp: 24 },
	{ mode: 0x0117, width: 1024, height: 768, bpp: 16 },
	{ mode: 0x0118, width: 1024, height: 768, bpp: 24 },
	{ mode: 0x011A, width: 1280, height: 1024, bpp: 16 },
	{ mode: 0x011B, width: 1280, height: 1024, bpp: 24 },
	{ mode: 0x0140, width: 640, height: 480, bpp: 32 },
	{ mode: 0x0141, width: 800, height: 600, bpp: 32 },
	{ mode: 0x0142, width: 1024, height: 768, bpp: 32 },
	{ mode: 0x0143, width: 1280, height: 1024, bpp: 32 },
	// Standard widescreen, HD, Full HD, and QHD VBE modes
	{ mode: 0x0144, width: 1280, height: 720, bpp: 16 },
	{ mode: 0x0145, width: 1280, height: 720, bpp: 32 },
	{ mode: 0x0146, width: 1280, height: 800, bpp: 16 },
	{ mode: 0x0147, width: 1280, height: 800, bpp: 32 },
	{ mode: 0x0148, width: 1366, height: 768, bpp: 16 },
	{ mode: 0x0149, width: 1366, height: 768, bpp: 32 },
	{ mode: 0x014A, width: 1440, height: 900, bpp: 16 },
	{ mode: 0x014B, width: 1440, height: 900, bpp: 32 },
	{ mode: 0x014C, width: 1600, height: 900, bpp: 16 },
	{ mode: 0x014D, width: 1600, height: 900, bpp: 32 },
	{ mode: 0x014E, width: 1680, height: 1050, bpp: 16 },
	{ mode: 0x014F, width: 1680, height: 1050, bpp: 32 },
	{ mode: 0x0150, width: 1920, height: 1080, bpp: 16 },
	{ mode: 0x0151, width: 1920, height: 1080, bpp: 32 },
	{ mode: 0x0152, width: 2560, height: 1440, bpp: 32 },
	// Dynamic host-preferred display size slots (updated live via svga.setPreferredDisplaySize)
	{ mode: VBE_DYNAMIC_MODE_16BPP, width: VBE_DEFAULT_PREFERRED_WIDTH, height: VBE_DEFAULT_PREFERRED_HEIGHT, bpp: 16 },
	{ mode: VBE_DYNAMIC_MODE_32BPP, width: VBE_DEFAULT_PREFERRED_WIDTH, height: VBE_DEFAULT_PREFERRED_HEIGHT, bpp: 32 },
	{ mode: VBE_DYNAMIC_MODE_32BPP_ALT, width: VBE_DEFAULT_PREFERRED_WIDTH, height: VBE_DEFAULT_PREFERRED_HEIGHT, bpp: 32 },
];

export class PcBios {
	readonly memory: DosMemory;
	readonly vga: VgaController;
	readonly disks = new Map<number, DiskImage>();
	dosExtenders: DosExtenders | null = null;
	private svga: BochsSvga | null = null;
	private currentVbeMode = 0x0003;
	private lastDiskStatus = 0;
	private elToritoSpec: ElToritoSpecPacket | null = null;

	consoleOutput = '';

	private mouseCustomBounds = false;
	hostDomCursorActive = true;
	private cursorDrawn = false;
	private cursorDrawnCell = -1;
	private cursorSavedAttr = 0;

	readonly mouse: MouseState = {
		x: 0,
		y: 0,
		buttons: 0,
		minX: 0,
		maxX: 639,
		minY: 0,
		maxY: 199,
		cursorVisible: -1,
		mickeyX: 0,
		mickeyY: 0,
		userMask: 0,
		userSeg: 0,
		userOff: 0,
		pressCount: [0, 0, 0],
		releaseCount: [0, 0, 0],
		lastPressX: [0, 0, 0],
		lastPressY: [0, 0, 0],
		lastReleaseX: [0, 0, 0],
		lastReleaseY: [0, 0, 0],
	};

	// BIOS system config table in ROM at F000:E6F5
	private readonly sysConfigOff = 0xE6F5;
	private pirRouting: PciIrqRouting | null = null;
	private ps2HandlerSeg = 0;
	private ps2HandlerOff = 0;
	private ps2PacketSize = 3;
	private ps2PacketBuf: number[] = [];

	constructor(memory: DosMemory, vga: VgaController) {
		this.memory = memory;
		this.vga = vga;
		this.installRomTables();
		this.installInterrupts();
	}

	private installRomTables(): void {
		// System configuration table for INT 15h/C0h
		const base = (BIOS_ROM_SEG << 4) + this.sysConfigOff;
		const cfg = [0x08, 0x00, 0xFC, 0x01, 0x00, 0x70, 0x00, 0x00, 0x00, 0x00];
		for (let i = 0; i < cfg.length; i++) {
			this.memory.writeRom8(base + i, cfg[i]);
		}
		// ROM date at F000:FFF5 ("01/01/92") and model byte at F000:FFFE (0xFC = AT)
		const dateStr = '01/01/92';
		for (let i = 0; i < dateStr.length; i++) {
			this.memory.writeRom8(0xFFFF5 + i, dateStr.charCodeAt(i));
		}
		this.memory.writeRom8(0xFFFFE, 0xFC);

		// PCI BIOS ROM signature ("PCI ") in F000:E000 so NTDETECT.COM (Win2k/WinXP)
		// detects the PCI bus and invokes INT 1Ah / AX=B101h.
		const pciSig = 'PCI ';
		for (let i = 0; i < pciSig.length; i++) {
			this.memory.writeRom8(0xFE000 + i, pciSig.charCodeAt(i));
		}

		// VGA Option ROM header at C000:0000 so NT4 videoprt/VBEMP trusts VideoModePtr in C000 segment.
		this.memory.writeRom8(0xC0000, 0x55);
		this.memory.writeRom8(0xC0001, 0xAA);
		this.memory.writeRom8(0xC0002, 0x40); // 32 KiB VGA Option ROM
		this.memory.writeRom8(0xC0003, 0xCB); // RETF

		// VBE 2.0 OEM string at C000:0100 and uint16 mode list at C000:0140.
		const vbeOemBase = (VBE_ROM_SEG << 4) + VBE_OEM_STR_OFF;
		const vbeOemStr = 'vibeDOS VBE 2.0\0';
		for (let i = 0; i < vbeOemStr.length; i++) {
			this.memory.writeRom8(vbeOemBase + i, vbeOemStr.charCodeAt(i));
		}
		const vbeListBase = (VBE_ROM_SEG << 4) + VBE_MODE_LIST_OFF;
		for (let i = 0; i < VBE_MODES.length; i++) {
			const m = VBE_MODES[i].mode;
			this.memory.writeRom8(vbeListBase + i * 2, m & 0xFF);
			this.memory.writeRom8(vbeListBase + i * 2 + 1, (m >> 8) & 0xFF);
		}
		const termOff = vbeListBase + VBE_MODES.length * 2;
		this.memory.writeRom8(termOff, 0xFF);
		this.memory.writeRom8(termOff + 1, 0xFF);
	}

	setSvga(svga: BochsSvga): void {
		this.svga = svga;
	}

	// Install Intel MP Specification v1.4 Floating Pointer Structure (_MP_) at F000:E600
	// and MP Configuration Table (PCMP) at F000:D400.
	installMpTable(cpuCount: number): void {
		const count = Math.max(1, Math.min(32, Math.floor(cpuCount)));
		const pcmpBase = MP_CONFIG_ROM_PHYS;
		const mpBase = MP_FLOATING_ROM_PHYS;

		// Clear target ROM regions (0xFD400..0xFDFFF and 0xFE600..0xFE60F) before writing fresh tables.
		for (let addr = pcmpBase; addr < pcmpBase + 0x0C00; addr++) {
			this.memory.writeRom8(addr, 0);
		}
		for (let addr = mpBase; addr < mpBase + 16; addr++) {
			this.memory.writeRom8(addr, 0);
		}

		const pcmpBytes: number[] = [];
		const pushU8 = (v: number): void => {
			pcmpBytes.push(v & 0xFF);
		};
		const pushU16 = (v: number): void => {
			pcmpBytes.push(v & 0xFF, (v >>> 8) & 0xFF);
		};
		const pushU32 = (v: number): void => {
			pcmpBytes.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF);
		};
		const pushAscii = (str: string, len: number): void => {
			for (let i = 0; i < len; i++) {
				pcmpBytes.push(i < str.length ? str.charCodeAt(i) & 0x7F : 0x20);
			}
		};

		// Reserve 44-byte PCMP header (filled once entry count and length are known).
		for (let i = 0; i < 44; i++) pcmpBytes.push(0);

		let entryCount = 0;
		const cpuFeatures = (0x0000213F | (1 << 9) | (count > 1 ? 1 << 28 : 0)) >>> 0;

		// Type 0: Processor entries (20 bytes each)
		for (let apicId = 0; apicId < count; apicId++) {
			pushU8(0); // Entry Type = Processor
			pushU8(apicId); // Local APIC ID
			pushU8(0x14); // Local APIC Version
			pushU8(apicId === 0 ? 0x03 : 0x01); // Bit 0 = Enabled, Bit 1 = BSP
			pushU32(0x00000543); // CPU signature (Family 5, Model 4, Stepping 3)
			pushU32(cpuFeatures); // Feature flags
			pushU32(0); // Reserved
			pushU32(0); // Reserved
			entryCount++;
		}

		// Type 1: Bus entries (8 bytes each): ISA (bus 0) and PCI (bus 1)
		pushU8(1);
		pushU8(0);
		pushAscii('ISA', 6);
		entryCount++;

		pushU8(1);
		pushU8(1);
		pushAscii('PCI', 6);
		entryCount++;

		// Type 2: I/O APIC entry (8 bytes)
		const ioApicId = count;
		pushU8(2); // Entry Type = I/O APIC
		pushU8(ioApicId); // I/O APIC ID
		pushU8(0x11); // I/O APIC Version
		pushU8(0x01); // Flags: Enabled
		pushU32(0xFEC00000); // I/O APIC physical address
		entryCount++;

		// Type 3: ISA IRQ 0..15 aligned with buildMadt ISOs (IRQ 0 -> INTIN 2, skip cascade IRQ 2,
		// IRQ 9 SCI -> INTIN 9 active-low level-triggered 0x000F).
		for (let irq = 0; irq < 16; irq++) {
			if (irq === 2) continue;
			const flags = irq === 9 ? 0x000F : 0x0000;
			const intin = irq === 0 ? 2 : irq;
			pushU8(3); // Entry Type = I/O Interrupt Assignment
			pushU8(0); // Interrupt Type = INT
			pushU16(flags);
			pushU8(0); // Source Bus ID = 0 (ISA)
			pushU8(irq); // Source Bus IRQ
			pushU8(ioApicId); // Destination I/O APIC ID
			pushU8(intin); // Destination I/O APIC INTIN#
			entryCount++;
		}

		// Type 3: PCI interrupt entries aligned with DSDT _PRT and actual IOAPIC GSIs (9/10/11).
		// Intel MP v1.4 4.3.4 encodes source_bus_irq as (slot << 2) | (int_pin - 1).
		for (const [slot, pinIdx, gsi] of [
			[1, 3, 10], // 00:01.2 UHCI INTD#
			[3, 0, 11], // 00:03.0 NE2000/E1000 INTA#
			[4, 0, 11], // 00:04.0 AHCI INTA#
			[5, 0, 9], // 00:05.0 VMMDev INTA#
			[6, 0, 11], // 00:06.0 AC97 INTA#
		] as const) {
			pushU8(3); // Entry Type = I/O Interrupt Assignment
			pushU8(0); // Interrupt Type = INT
			pushU16(0x000F); // Active-low, level-triggered
			pushU8(1); // Source Bus ID = 1 (PCI)
			pushU8((slot << 2) | (pinIdx & 3));
			pushU8(ioApicId); // Destination I/O APIC ID
			pushU8(gsi); // Destination I/O APIC INTIN#
			entryCount++;
		}

		// Type 4: Local Interrupt Assignment entries (ExtINT -> LINT0, NMI -> LINT1 on all CPUs).
		pushU8(4); pushU8(3); pushU16(0x0000); pushU8(0); pushU8(0); pushU8(0xFF); pushU8(0);
		entryCount++;
		pushU8(4); pushU8(1); pushU16(0x0005); pushU8(0); pushU8(0); pushU8(0xFF); pushU8(1);
		entryCount++;

		// Fill 44-byte PCMP header
		const totalLen = pcmpBytes.length;
		const writeHdrU16 = (off: number, v: number): void => {
			pcmpBytes[off] = v & 0xFF;
			pcmpBytes[off + 1] = (v >>> 8) & 0xFF;
		};
		const writeHdrU32 = (off: number, v: number): void => {
			pcmpBytes[off] = v & 0xFF;
			pcmpBytes[off + 1] = (v >>> 8) & 0xFF;
			pcmpBytes[off + 2] = (v >>> 16) & 0xFF;
			pcmpBytes[off + 3] = (v >>> 24) & 0xFF;
		};
		const writeHdrAscii = (off: number, str: string, len: number): void => {
			for (let i = 0; i < len; i++) {
				pcmpBytes[off + i] = i < str.length ? str.charCodeAt(i) & 0x7F : 0x20;
			}
		};

		writeHdrAscii(0, 'PCMP', 4);
		writeHdrU16(4, totalLen);
		pcmpBytes[6] = 4; // Spec revision 1.4
		pcmpBytes[7] = 0; // Checksum placeholder
		writeHdrAscii(8, 'VIBEDOS ', 8);
		writeHdrAscii(16, 'VIBEOS SMP  ', 12);
		writeHdrU32(28, 0); // OEM table pointer
		writeHdrU16(32, 0); // OEM table size
		writeHdrU16(34, entryCount);
		writeHdrU32(36, 0xFEE00000); // Local APIC base address
		writeHdrU16(40, 0); // Extended table length
		pcmpBytes[42] = 0; // Extended table checksum
		pcmpBytes[43] = 0; // Reserved

		let pcmpSum = 0;
		for (let i = 0; i < totalLen; i++) {
			pcmpSum = (pcmpSum + pcmpBytes[i]) & 0xFF;
		}
		pcmpBytes[7] = (256 - pcmpSum) & 0xFF;

		for (let i = 0; i < totalLen; i++) {
			this.memory.writeRom8(pcmpBase + i, pcmpBytes[i]);
		}

		// Build 16-byte MP Floating Pointer Structure (_MP_) at F000:E600
		const mpBytes = new Uint8Array(16);
		mpBytes[0] = 0x5F; // '_'
		mpBytes[1] = 0x4D; // 'M'
		mpBytes[2] = 0x50; // 'P'
		mpBytes[3] = 0x5F; // '_'
		mpBytes[4] = pcmpBase & 0xFF;
		mpBytes[5] = (pcmpBase >>> 8) & 0xFF;
		mpBytes[6] = (pcmpBase >>> 16) & 0xFF;
		mpBytes[7] = (pcmpBase >>> 24) & 0xFF;
		mpBytes[8] = 1; // Length = 1 paragraph (16 bytes)
		mpBytes[9] = 4; // Spec revision 1.4
		mpBytes[10] = 0; // Checksum placeholder
		mpBytes[11] = 0; // MP Feature Byte 1 (0 = MP config table present)
		mpBytes[12] = 0; // MP Feature Byte 2 (PIC mode)
		mpBytes[13] = 0;
		mpBytes[14] = 0;
		mpBytes[15] = 0;

		let mpSum = 0;
		for (let i = 0; i < 16; i++) {
			mpSum = (mpSum + mpBytes[i]) & 0xFF;
		}
		mpBytes[10] = (256 - mpSum) & 0xFF;

		for (let i = 0; i < 16; i++) {
			this.memory.writeRom8(mpBase + i, mpBytes[i]);
		}
	}

	// Install ACPI 1.0 RSDP ("RSD PTR "), RSDT, and MADT ("APIC") in BIOS ROM
	// so ACPI-aware SMP kernels (Win2k/XP halmacpi.dll, Linux ACPI) enumerate all CPUs and the I/O APIC.
	installAcpiTables(cpuCount: number): void {
		const count = Math.max(1, Math.min(32, Math.floor(cpuCount)));
		const rsdpBase = ACPI_RSDP_ROM_PHYS;
		const rsdtBase = ACPI_RSDT_ROM_PHYS;
		const madtBase = ACPI_MADT_ROM_PHYS;
		const fadtBase = ACPI_FADT_ROM_PHYS;
		const facsBase = ACPI_FACS_ROM_PHYS;
		const dsdtBase = ACPI_DSDT_ROM_PHYS;

		// Clear target ROM regions (0xFD000..0xFD3FF for MADT and 0xFE100..0xFE3FF for RSDP/RSDT/FADT/FACS/DSDT).
		for (let addr = madtBase; addr < madtBase + 0x0400; addr++) {
			this.memory.writeRom8(addr, 0);
		}
		for (let addr = rsdpBase; addr < 0xFE400; addr++) {
			this.memory.writeRom8(addr, 0);
		}

		const writeU32 = (buf: Uint8Array, off: number, v: number): void => {
			buf[off] = v & 0xFF;
			buf[off + 1] = (v >>> 8) & 0xFF;
			buf[off + 2] = (v >>> 16) & 0xFF;
			buf[off + 3] = (v >>> 24) & 0xFF;
		};
		const writeAscii = (buf: Uint8Array, off: number, str: string, len: number): void => {
			for (let i = 0; i < len; i++) {
				buf[off + i] = i < str.length ? str.charCodeAt(i) & 0x7F : 0x20;
			}
		};
		const finalizeChecksum = (buf: Uint8Array, checksumOff: number): void => {
			buf[checksumOff] = 0;
			let sum = 0;
			for (let i = 0; i < buf.length; i++) {
				sum = (sum + buf[i]) & 0xFF;
			}
			buf[checksumOff] = (256 - sum) & 0xFF;
		};

		// 1. MADT ("APIC"): 36-byte SDT header + 8-byte MADT header + 8*count Local APICs + 12-byte I/O APIC
		const madtLen = 44 + count * 8 + 12;
		const madt = new Uint8Array(madtLen);
		writeAscii(madt, 0, 'APIC', 4);
		writeU32(madt, 4, madtLen);
		madt[8] = 1; // ACPI 1.0 MADT revision
		writeAscii(madt, 10, 'VIBDOS', 6);
		writeAscii(madt, 16, 'VIBEOS  ', 8);
		writeU32(madt, 24, 1); // OEM Revision
		writeAscii(madt, 28, 'VBOS', 4);
		writeU32(madt, 32, 1); // Creator Revision
		writeU32(madt, 36, 0xFEE00000); // Local Interrupt Controller Address
		writeU32(madt, 40, 0x00000001); // Flags: PCAT_COMPAT (dual 8259 PICs present)

		let pos = 44;
		for (let apicId = 0; apicId < count; apicId++) {
			madt[pos] = 0; // Type 0: Processor Local APIC
			madt[pos + 1] = 8; // Length
			madt[pos + 2] = apicId; // ACPI Processor UID
			madt[pos + 3] = apicId; // APIC ID
			writeU32(madt, pos + 4, 0x00000001); // Flags: Enabled
			pos += 8;
		}
		// Type 1: I/O APIC (12 bytes)
		madt[pos] = 1; // Type 1: I/O APIC
		madt[pos + 1] = 12; // Length
		madt[pos + 2] = count; // I/O APIC ID (matches IoApic(cpuCount) and MP table)
		madt[pos + 3] = 0; // Reserved
		writeU32(madt, pos + 4, 0xFEC00000); // I/O APIC Address
		writeU32(madt, pos + 8, 0); // Global System Interrupt Base
		finalizeChecksum(madt, 9);

		for (let i = 0; i < madt.length; i++) {
			this.memory.writeRom8(madtBase + i, madt[i]);
		}

		// 1b. FACS ("FACS", 64 bytes)
		const facs = new Uint8Array(64);
		writeAscii(facs, 0, 'FACS', 4);
		writeU32(facs, 4, facs.length);
		for (let i = 0; i < facs.length; i++) {
			this.memory.writeRom8(facsBase + i, facs[i]);
		}

		// 1c. Minimal DSDT ("DSDT", 36-byte header + \_SB_.PCI0 with _HID, _ADR, _BBN, _CRS)
		const encodePkgLen = (payloadLen: number): number[] => {
			if (payloadLen + 1 < 64) return [payloadLen + 1];
			const total = payloadLen + 2;
			return [0x40 | (total & 0x0F), (total >>> 4) & 0xFF];
		};
		const u16le = (v: number): number[] => [v & 0xFF, (v >>> 8) & 0xFF];
		const u32le = (v: number): number[] => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
		const wordDesc = (resType: number, tFlags: number, min: number, max: number, len: number): number[] => [
			0x88, 0x0D, 0x00, resType, 0x0C, tFlags,
			...u16le(0), ...u16le(min), ...u16le(max), ...u16le(0), ...u16le(len),
		];
		const dwordMemDesc = (min: number, max: number, len: number): number[] => [
			0x87, 0x17, 0x00, 0x00, 0x0C, 0x01,
			...u32le(0), ...u32le(min), ...u32le(max), ...u32le(0), ...u32le(len),
		];
		const crsData = [
			...wordDesc(0x02, 0x00, 0x0000, 0x00FF, 0x0100), // Bus 0..255
			...wordDesc(0x01, 0x03, 0x0000, 0x0CF7, 0x0CF8), // IO 0x0000..0x0CF7
			...wordDesc(0x01, 0x03, 0x0D00, 0xFFFF, 0xF300), // IO 0x0D00..0xFFFF
			...dwordMemDesc(0x000A0000, 0x000BFFFF, 0x00020000), // VGA MMIO
			...dwordMemDesc(0x20000000, 0xFEBFFFFF, 0xDEC00000), // PCI MMIO (covers SVGA LFB)
			0x79, 0x00, // EndTag
		];
		const crsBufBody = [0x0A, crsData.length & 0xFF, ...crsData]; // BytePrefix + size + bytes
		const crsBuffer = [0x11, ...encodePkgLen(crsBufBody.length), ...crsBufBody]; // BufferOp
		// _PRT: route PCI slot 4 INTA (0x0004FFFF, pin 0) -> fixed GSI 11 (AHCI)
		// Package(1) { Package(4) { 0x0004FFFF, 0, 0, 11 } }
		const prtEntryBody = [
			0x04, // NumElements = 4
			0x0C, 0xFF, 0xFF, 0x04, 0x00, // DWordPrefix 0x0004FFFF (Slot 4, any func)
			0x00, // ZeroOp (Pin 0 = INTA)
			0x00, // ZeroOp (Source = 0 -> fixed GSI)
			0x0A, 0x0B, // BytePrefix 11 (GSI 11)
		];
		const prtEntry = [0x12, ...encodePkgLen(prtEntryBody.length), ...prtEntryBody];
		const prtPkgBody = [0x01, ...prtEntry];
		const prtPkg = [0x12, ...encodePkgLen(prtPkgBody.length), ...prtPkgBody];
		const pci0Body = [
			0x50, 0x43, 0x49, 0x30, // PCI0
			0x08, 0x5F, 0x48, 0x49, 0x44, 0x0C, 0x41, 0xD0, 0x0A, 0x03, // Name(_HID, PNP0A03)
			0x08, 0x5F, 0x41, 0x44, 0x52, 0x00, // Name(_ADR, 0)
			0x08, 0x5F, 0x42, 0x42, 0x4E, 0x00, // Name(_BBN, 0)
			0x08, 0x5F, 0x50, 0x52, 0x54, ...prtPkg, // Name(_PRT, ...)
			0x08, 0x5F, 0x43, 0x52, 0x53, ...crsBuffer, // Name(_CRS, ResourceTemplate)
		];
		const pci0Dev = [0x5B, 0x82, ...encodePkgLen(pci0Body.length), ...pci0Body];
		const sbBody = [0x5C, 0x5F, 0x53, 0x42, 0x5F, ...pci0Dev]; // \_SB_
		const dsdtAml = new Uint8Array([0x10, ...encodePkgLen(sbBody.length), ...sbBody]);
		const dsdt = new Uint8Array(36 + dsdtAml.length);
		writeAscii(dsdt, 0, 'DSDT', 4);
		writeU32(dsdt, 4, dsdt.length);
		dsdt[8] = 1; // ACPI 1.0 revision
		writeAscii(dsdt, 10, 'VIBDOS', 6);
		writeAscii(dsdt, 16, 'VIBEOS  ', 8);
		writeU32(dsdt, 24, 1);
		writeAscii(dsdt, 28, 'VBOS', 4);
		writeU32(dsdt, 32, 1);
		dsdt.set(dsdtAml, 36);
		finalizeChecksum(dsdt, 9);
		for (let i = 0; i < dsdt.length; i++) {
			this.memory.writeRom8(dsdtBase + i, dsdt[i]);
		}

		// 1d. FADT ("FACP", ACPI 1.0, 116 bytes) with PM1a_EVT=0x600, PM1a_CNT=0x604, PM_TMR=0x608
		const fadt = new Uint8Array(116);
		writeAscii(fadt, 0, 'FACP', 4);
		writeU32(fadt, 4, fadt.length);
		fadt[8] = 1; // ACPI 1.0 FADT revision
		writeAscii(fadt, 10, 'VIBDOS', 6);
		writeAscii(fadt, 16, 'VIBEOS  ', 8);
		writeU32(fadt, 24, 1);
		writeAscii(fadt, 28, 'VBOS', 4);
		writeU32(fadt, 32, 1);
		writeU32(fadt, 36, facsBase); // FIRMWARE_CTRL
		writeU32(fadt, 40, dsdtBase); // DSDT
		fadt[44] = 1; // INT_MODEL: Multiple APIC
		fadt[46] = 9; // SCI_INT = IRQ 9
		writeU32(fadt, 48, 0); // SMI_CMD = 0 (already in ACPI mode)
		writeU32(fadt, 56, 0x0600); // PM1a_EVT_BLK
		writeU32(fadt, 64, 0x0604); // PM1a_CNT_BLK
		writeU32(fadt, 76, 0x0608); // PM_TMR_BLK (24-bit 3.579545 MHz timer)
		fadt[88] = 4; // PM1_EVT_LEN
		fadt[89] = 2; // PM1_CNT_LEN
		fadt[91] = 4; // PM_TMR_LEN
		// Flags: WBINVD (bit 0) | PROC_C1 (bit 2) | PWR_BUTTON (bit 4) | SLP_BUTTON (bit 5) | FIX_RTC (bit 7)
		writeU32(fadt, 112, 0x000000B5);
		finalizeChecksum(fadt, 9);
		for (let i = 0; i < fadt.length; i++) {
			this.memory.writeRom8(fadtBase + i, fadt[i]);
		}

		// 2. RSDT (36-byte SDT header + 2 entries: FADT and MADT)
		const rsdt = new Uint8Array(44);
		writeAscii(rsdt, 0, 'RSDT', 4);
		writeU32(rsdt, 4, rsdt.length);
		rsdt[8] = 1; // Revision
		writeAscii(rsdt, 10, 'VIBDOS', 6);
		writeAscii(rsdt, 16, 'VIBEOS  ', 8);
		writeU32(rsdt, 24, 1); // OEM Revision
		writeAscii(rsdt, 28, 'VBOS', 4);
		writeU32(rsdt, 32, 1); // Creator Revision
		writeU32(rsdt, 36, fadtBase);
		writeU32(rsdt, 40, madtBase);
		finalizeChecksum(rsdt, 9);

		for (let i = 0; i < rsdt.length; i++) {
			this.memory.writeRom8(rsdtBase + i, rsdt[i]);
		}

		// 3. RSDP (ACPI 1.0, 20 bytes, 16-byte aligned at F000:E100)
		const rsdp = new Uint8Array(20);
		writeAscii(rsdp, 0, 'RSD PTR ', 8);
		writeAscii(rsdp, 9, 'VIBDOS', 6);
		rsdp[15] = 0; // ACPI 1.0 revision
		writeU32(rsdp, 16, rsdtBase);
		finalizeChecksum(rsdp, 8);

		for (let i = 0; i < rsdp.length; i++) {
			this.memory.writeRom8(rsdpBase + i, rsdp[i]);
		}

		// 4. Full ACPI 2.0 tables (RSDP/RSDT/XSDT/FADT/MADT/HPET/FACS/DSDT) in 0xFA000..0xFCFFF BIOS ROM
		// so Windows 7/8.1/10/11 and modern Linux kernels discover HPET, 1..32 vCPUs, and XSDT.
		const bundle: AcpiTableBundle = buildAcpiTables({
			acpiBase: ACPI2_TABLES_ROM_PHYS,
			rsdpAddr: ACPI2_RSDP_ROM_PHYS,
			cpuCount: count,
			ioApicId: count,
		});
		for (let i = 0; i < bundle.rsdp.length; i++) {
			this.memory.writeRom8(ACPI2_RSDP_ROM_PHYS + i, bundle.rsdp[i]);
			// Also place RSDP in writable EBDA (0x9FC10) so loaders like grldr can patch ACPI SLIC.
			this.memory.writePhys8(ACPI2_RSDP_EBDA_PHYS + i, bundle.rsdp[i]);
		}
		for (let i = 0; i < bundle.reclaimBlob.length; i++) {
			this.memory.writeRom8(ACPI2_TABLES_ROM_PHYS + i, bundle.reclaimBlob[i]);
		}
		// Windows 2000 halaacpi.dll copies RSDT FADT->Length bytes into HalpFixedAcpiDescTable
		// (0x8006BBA0). A 244-byte rev 3 FADT overflows HalpProcessorCount (0x8006BC44) to 0
		// and triggers KeBugCheckEx(0x5C, 0xDEAD000A). Point RSDT[0] at a 116-byte ACPI 1.0 FADT
		// while leaving XSDT pointing at the 244-byte ACPI 2.0 FADT (matches rust acpi.rs).
		const fadtV1Addr = (ACPI2_TABLES_ROM_PHYS + bundle.totalSize + 15) & ~15;
		if (fadtV1Addr + 116 <= 0x000FD000 && bundle.tables.rsdt.length >= 40) {
			const writeU16 = (buf: Uint8Array, off: number, val: number) => {
				buf[off] = val & 0xff;
				buf[off + 1] = (val >>> 8) & 0xff;
			};
			const f1 = new Uint8Array(116);
			writeAscii(f1, 0, 'FACP', 4);
			writeU32(f1, 4, 116);
			f1[8] = 1; // ACPI 1.0 FADT revision
			writeAscii(f1, 10, 'VIBEOS', 6);
			writeAscii(f1, 16, 'VIBEOS  ', 8);
			writeU32(f1, 24, 1);
			writeAscii(f1, 28, 'VBOS', 4);
			writeU32(f1, 32, 1);
			writeU32(f1, 36, bundle.addresses.facs);
			writeU32(f1, 40, bundle.addresses.dsdt);
			f1[44] = 1; // INT_MODEL: Multiple APIC
			writeU16(f1, 46, ACPI_SCI_INT);
			writeU32(f1, 48, ACPI_SMI_CMD_PORT);
			f1[52] = ACPI_ENABLE_CMD;
			f1[53] = ACPI_DISABLE_CMD;
			writeU32(f1, 56, ACPI_PM1A_EVT_BLK);
			writeU32(f1, 64, ACPI_PM1A_CNT_BLK);
			writeU32(f1, 76, ACPI_PM_TMR_BLK);
			f1[88] = ACPI_PM1_EVT_LEN;
			f1[89] = ACPI_PM1_CNT_LEN;
			f1[91] = ACPI_PM_TMR_LEN;
			writeU16(f1, 96, 0x0065);
			writeU16(f1, 98, 0x03E9);
			f1[108] = 0x32; // CENTURY CMOS index
			writeU16(f1, 109, 0x0003); // LEGACY_DEVICES | 8042
			// WBINVD | PROC_C1 | SLP_BUTTON | TMR_VAL_EXT (no RESET_REG_SUP in 116-byte v1 FADT)
			writeU32(f1, 112, 1 | (1 << 2) | (1 << 5) | (1 << 8));
			finalizeChecksum(f1, 9);
			for (let i = 0; i < f1.length; i++) {
				this.memory.writeRom8(fadtV1Addr + i, f1[i]);
			}
			const rsdtV1 = new Uint8Array(bundle.tables.rsdt);
			writeU32(rsdtV1, 36, fadtV1Addr);
			finalizeChecksum(rsdtV1, 9);
			for (let i = 0; i < rsdtV1.length; i++) {
				this.memory.writeRom8(bundle.addresses.rsdt + i, rsdtV1[i]);
			}
		}

		// Register ACPI PM1a_EVT (0x600..0x603), PM1a_CNT (0x604..0x605), PM_TMR (0x608..0x60B).
		let pm1Status = 0;
		let pm1Enable = 0;
		let pm1Control = 0x0001; // SCI_EN = 1 (ACPI mode active)
		const readPmTimer = (): number => {
			const ms = typeof performance !== 'undefined' ? performance.now() : Date.now();
			return Math.floor(ms * 3579.545) & 0x00FFFFFF;
		};
		this.memory.unregisterIoPortRange(0x0600, 0x060B);
		this.memory.registerIoPortRange(0x0600, 0x060B, {
			in8: (port: number): number => {
				if (port === 0x0600) return pm1Status & 0xFF;
				if (port === 0x0601) return (pm1Status >>> 8) & 0xFF;
				if (port === 0x0602) return pm1Enable & 0xFF;
				if (port === 0x0603) return (pm1Enable >>> 8) & 0xFF;
				if (port === 0x0604) return pm1Control & 0xFF;
				if (port === 0x0605) return (pm1Control >>> 8) & 0xFF;
				if (port >= 0x0608 && port <= 0x060B) {
					return (readPmTimer() >>> ((port - 0x0608) * 8)) & 0xFF;
				}
				return 0;
			},
			in16: (port: number): number => {
				if (port === 0x0600) return pm1Status & 0xFFFF;
				if (port === 0x0602) return pm1Enable & 0xFFFF;
				if (port === 0x0604) return pm1Control & 0xFFFF;
				if (port === 0x0608) return readPmTimer() & 0xFFFF;
				if (port === 0x060A) return (readPmTimer() >>> 16) & 0xFFFF;
				return 0;
			},
			in32: (port: number): number => {
				if (port === 0x0600) return ((pm1Enable << 16) | pm1Status) >>> 0;
				if (port === 0x0604) return pm1Control & 0xFFFF;
				if (port === 0x0608) return readPmTimer() >>> 0;
				return 0;
			},
			out8: (port: number, val: number): void => {
				if (port === 0x0600) pm1Status &= ~(val & 0xFF);
				else if (port === 0x0601) pm1Status &= ~((val & 0xFF) << 8);
				else if (port === 0x0602) pm1Enable = (pm1Enable & 0xFF00) | (val & 0xFF);
				else if (port === 0x0603) pm1Enable = (pm1Enable & 0x00FF) | ((val & 0xFF) << 8);
				else if (port === 0x0604) pm1Control = ((pm1Control & 0xFF00) | (val & 0xFF)) | 0x0001;
				else if (port === 0x0605) pm1Control = (pm1Control & 0x00FF) | ((val & 0xFF) << 8);
			},
			out16: (port: number, val: number): void => {
				if (port === 0x0600) pm1Status &= ~(val & 0xFFFF);
				else if (port === 0x0602) pm1Enable = val & 0xFFFF;
				else if (port === 0x0604) pm1Control = (val & 0xFFFF) | 0x0001;
			},
			out32: (port: number, val: number): void => {
				if (port === 0x0600) {
					pm1Status &= ~(val & 0xFFFF);
					pm1Enable = (val >>> 16) & 0xFFFF;
				} else if (port === 0x0604) {
					pm1Control = (val & 0xFFFF) | 0x0001;
				}
			},
		});
	}

	private writeSvgaDispi(svga: BochsSvga, index: number, value: number): void {
		svga.out16(VBE_DISPI_IOPORT_INDEX, index);
		svga.out16(VBE_DISPI_IOPORT_DATA, value);
	}

	private installHwIrqDefaultStubs(): void {
		for (const irq of HWIRQ_DEFAULT_IRQS) {
			this.installRomStub(HWIRQ_DEFAULT_ROM_OFF + irq * HWIRQ_DEFAULT_STUB_SIZE, hwIrqDefaultStub(irq));
		}
	}

	// Snapshot restore repair. Snapshots carry the ROM image and IVT of the BIOS that took them;
	// those taken before 2026-12-11 send unclaimed hardware IRQs to the plain default IRET, so the
	// first such IRQ (IDE IRQ 14 under FreeDOS) stays in service forever and blocks IRQ 3-15.
	// Writes the EOI stubs into the restored ROM when that area is still free, then points
	// every hardware IRQ vector still aimed at the default IRET at its stub. Vectors a guest
	// hooked keep their handler. Returns the number of vectors repointed.
	repairHwIrqDefaultVectors(): number {
		const romBase = (BIOS_ROM_SEG << 4) + HWIRQ_DEFAULT_ROM_OFF;
		const ram = this.memory.ram;
		for (const irq of HWIRQ_DEFAULT_IRQS) {
			const stub = hwIrqDefaultStub(irq);
			const at = romBase + irq * HWIRQ_DEFAULT_STUB_SIZE;
			for (let i = 0; i < stub.length; i++) {
				if (ram[at + i] !== 0 && ram[at + i] !== stub[i]) return 0;
			}
		}
		this.installHwIrqDefaultStubs();
		const defOff = 0x1000 + CB_DEFAULT_IRET * 8;
		let repointed = 0;
		for (const irq of HWIRQ_DEFAULT_IRQS) {
			const vec = hwIrqVector(irq);
			const cur = this.memory.getInterruptVector(vec);
			if (cur.seg !== BIOS_ROM_SEG || cur.off !== defOff) continue;
			this.memory.setInterruptVector(vec, BIOS_ROM_SEG, HWIRQ_DEFAULT_ROM_OFF + irq * HWIRQ_DEFAULT_STUB_SIZE);
			repointed++;
		}
		return repointed;
	}

	private installRomStub(off: number, bytes: ReadonlyArray<number>): void {
		const phys = (BIOS_ROM_SEG << 4) + (off & 0xFFFF);
		for (let i = 0; i < bytes.length; i++) {
			this.memory.writeRom8(phys + i, bytes[i]);
		}
	}

	private installInterrupts(): void {
		const defAddr = this.memory.registerCallback<Cpu16>(CB_DEFAULT_IRET, () => {}, 'iret');
		for (let v = 0; v < 256; v++) {
			this.memory.setInterruptVector(v, defAddr.seg, defAddr.off);
		}
		this.installHwIrqDefaultStubs();
		for (const irq of HWIRQ_DEFAULT_IRQS) {
			this.memory.setInterruptVector(hwIrqVector(irq), BIOS_ROM_SEG, HWIRQ_DEFAULT_ROM_OFF + irq * HWIRQ_DEFAULT_STUB_SIZE);
		}

		// INT 08h (IRQ 0): HRT tick update, real x86 EOI (so V86 VPICD traps port 0x20), INT 1Ch, IRET.
		this.memory.registerCallback<Cpu16>(CB_INT08, (cpu) => this.handleInt08(cpu));
		this.installRomStub(INT08_ROM_OFF, [
			0xFE, 0x38, CB_INT08, // HRT callback: BDA 0x46C/0x470 update
			0x50,                 // push ax
			0xB0, 0x20,           // mov al, 0x20
			0xE6, 0x20,           // out 0x20, al
			0x58,                 // pop ax
			0xCD, 0x1C,           // int 1Ch
			0xCF,                 // iret
		]);
		this.memory.setInterruptVector(0x08, BIOS_ROM_SEG, INT08_ROM_OFF);

		// INT 09h (IRQ 1): HRT scancode translate/enqueue, real x86 EOI, IRET.
		this.memory.registerCallback<Cpu16>(CB_INT09, (cpu) => this.handleInt09(cpu));
		this.installRomStub(INT09_ROM_OFF, [
			0xFE, 0x38, CB_INT09, // HRT callback: key translation/enqueue
			0x50,                 // push ax
			0xB0, 0x20,           // mov al, 0x20
			0xE6, 0x20,           // out 0x20, al
			0x58,                 // pop ax
			0xCF,                 // iret
		]);
		this.memory.setInterruptVector(0x09, BIOS_ROM_SEG, INT09_ROM_OFF);
		// INT 10h: HRT video BIOS, followed by real x86 OUT DX, AX loop for AH=00h mode sets
		// so Windows 9x/ME VDD.VXD traps CRTC/SEQ/GC register programming in V86 mode.
		this.memory.registerCallback<Cpu16>(CB_INT10, (cpu) => this.handleInt10(cpu));
		this.installRomStub(INT10_ROM_OFF, [
			0xFE, 0x38, CB_INT10,               // HRT callback: INT 10h
			0x2E, 0x83, 0x3E, 0x00, 0xF1, 0x00, // cmp word ptr cs:[0xF100], 0
			0x74, 0x1A,                         // jz done (+26 -> 0x25)
			0x50, 0x52, 0x56,                   // push ax; push dx; push si
			0xBE, 0x00, 0xF1,                   // mov si, 0xF100
			// loop (0x11):
			0x2E, 0x8B, 0x14,                   // mov dx, word ptr cs:[si]
			0x85, 0xD2,                         // test dx, dx
			0x74, 0x0A,                         // jz end_loop (+10 -> 0x22)
			0x2E, 0x8B, 0x44, 0x02,             // mov ax, word ptr cs:[si+2] (al=idx, ah=val)
			0xEF,                               // out dx, ax
			0x83, 0xC6, 0x04,                   // add si, 4
			0xEB, 0xEF,                         // jmp short loop (-17 -> 0x11)
			// end_loop (0x22):
			0x5E, 0x5A, 0x58,                   // pop si; pop dx; pop ax
			// done (0x25):
			0xCF,                               // iret
		]);
		this.memory.writeRom8((BIOS_ROM_SEG << 4) + INT10_PORT_TABLE_OFF, 0);
		this.memory.writeRom8((BIOS_ROM_SEG << 4) + INT10_PORT_TABLE_OFF + 1, 0);
		this.memory.setInterruptVector(0x10, BIOS_ROM_SEG, INT10_ROM_OFF);
		this.memory.installInterruptCallback<Cpu16>(0x11, CB_INT11, (cpu) => {
			cpu.ax = this.memory.read16(BDA_EQUIPMENT);
		});
		this.memory.installInterruptCallback<Cpu16>(0x12, CB_INT12, (cpu) => {
			cpu.ax = this.memory.read16(BDA_MEM_KB);
		});
		// INT 13h: execute real x86 OUT 0x3F2, 0x1C for floppy DL=0 so Win98 HSFLOP.PDR DOR trap maps drive 0.
		this.memory.registerCallback<Cpu16>(CB_INT13, (cpu) => this.handleInt13(cpu));
		this.installRomStub(INT13_ROM_OFF, [
			0xF6, 0xC2, 0x80,       // test dl, 0x80
			0x75, 0x0F,             // jnz +15 (skip FDC DOR write for HDD)
			0x80, 0xFA, 0x00,       // cmp dl, 0
			0x75, 0x0A,             // jne +10
			0x50,                   // push ax
			0x52,                   // push dx
			0xB0, 0x1C,             // mov al, 0x1C (motor A + DMA/IRQ + normal)
			0xBA, 0xF2, 0x03,       // mov dx, 0x03F2
			0xEE,                   // out dx, al
			0x5A,                   // pop dx
			0x58,                   // pop ax
			0xFE, 0x38, CB_INT13,   // HRT callback: INT 13h
			0xCF,                   // iret
		]);
		this.memory.setInterruptVector(0x13, BIOS_ROM_SEG, INT13_ROM_OFF);
		this.memory.installInterruptCallback<Cpu16>(0x15, CB_INT15, (cpu) => this.handleInt15(cpu));
		this.memory.installInterruptCallback<Cpu16>(0x16, CB_INT16, (cpu) => this.handleInt16(cpu));
		this.memory.installInterruptCallback<Cpu16>(0x1A, CB_INT1A, (cpu) => this.handleInt1A(cpu));
		this.memory.installInterruptCallback<Cpu16>(0x1C, CB_INT1C, () => {});
		this.memory.installInterruptCallback<Cpu16>(0x33, CB_INT33, (cpu) => this.handleInt33(cpu));

		// INT 74h (IRQ 12): IBM PS/2 Pointing Device BIOS handler.
		// Executes real x86 IN AL, 0x64 / IN AL, 0x60 BEFORE sending PIC EOI so Win9x VMOUSE.VXD
		// V86 I/O traps (which only serve the virtualized 8042 mouse ring buffer while virtual
		// IRQ 12 is in-service) deliver the buffered bytes, then sends EOI and invokes the far
		// callback registered via INT 15h AH=C2h AL=07h.
		this.memory.registerCallback<Cpu16>(CB_INT74, (cpu) => this.handleInt74(cpu));
		this.installInt74RomStub();
		this.memory.setInterruptVector(0x74, BIOS_ROM_SEG, INT74_ROM_OFF);
	}

	private installInt74RomStub(): void {
		this.installRomStub(INT74_ROM_OFF, [
			0x50, 0x53, 0x51, 0x52, // 00: push ax, bx, cx, dx
			0x56, 0x57, 0x55,       // 04: push si, di, bp
			0x1E, 0x06,             // 07: push ds, es
			0xE4, 0x64,             // 09: in al, 0x64
			0x24, 0x21,             // 0B: and al, 0x21 (OBF + AUX)
			0x3C, 0x21,             // 0D: cmp al, 0x21
			0x75, 0x1D,             // 0F: jne eoi_only (+29 -> 0x2E)
			0xE4, 0x60,             // 11: in al, 0x60 (byte in AL)
			0x50,                   // 13: push ax (preserve mouse byte across EOI)
			0xB0, 0x20,             // 14: mov al, 0x20
			0xE6, 0xA0,             // 16: out 0xA0, al (slave PIC EOI after 8042 read)
			0xE6, 0x20,             // 18: out 0x20, al (master PIC EOI)
			0x58,                   // 1A: pop ax (restore mouse byte in AL)
			0xFE, 0x38, CB_INT74,   // 1B: HRT callback: consumes AL; CF=1 if full packet + handler ready
			0x73, 0x14,             // 1E: jnc done (+20 -> 0x34)
			0x50, 0x53, 0x51, 0x52, // 20: push status, dx, dy, z (IBM PS/2 BIOS convention)
			0x2E, 0xFF, 0x1E, INT74_CB_PTR_OFF & 0xFF, (INT74_CB_PTR_OFF >> 8) & 0xFF, // 24: call far cs:[0xEF80]
			0x83, 0xC4, 0x08,       // 29: add sp, 8 (caller cleans args; handler returns with RETF)
			0xEB, 0x06,             // 2C: jmp short done (+6 -> 0x34)
			// eoi_only (0x2E):
			0xB0, 0x20,             // 2E: mov al, 0x20
			0xE6, 0xA0,             // 30: out 0xA0, al
			0xE6, 0x20,             // 32: out 0x20, al
			// done (0x34):
			0x07, 0x1F,             // 34: pop es, ds
			0x5D, 0x5F, 0x5E,       // 36: pop bp, di, si
			0x5A, 0x59, 0x5B, 0x58, // 39: pop dx, cx, bx, ax
			0xCF,                   // 3D: iret
		]);
	}

	attachDosExtenders(extenders: DosExtenders): void {
		this.dosExtenders = extenders;
		extenders.install();
		// If INT 2Fh has not yet been claimed (e.g. standalone PcBios without DosKernel),
		// install a BIOS INT 2Fh handler that delegates to DosExtenders.
		const cur = this.memory.getInterruptVector(0x2F);
		const defOff = 0x1000 + CB_DEFAULT_IRET * 8;
		if (cur.seg === BIOS_ROM_SEG && cur.off === defOff) {
			this.memory.installInterruptCallback<Cpu16>(0x2F, CB_INT2F_BIOS, (cpu) => {
				this.dosExtenders?.handleInt2F(cpu);
			});
		}
	}

	getDisk(drive: number): DiskImage | undefined {
		return this.disks.get(drive & 0xFF);
	}

	setElToritoSpec(spec: ElToritoSpecPacket | null): void {
		this.elToritoSpec = spec ? { ...spec } : null;
	}

	getElToritoSpec(): ElToritoSpecPacket | null {
		return this.elToritoSpec ? { ...this.elToritoSpec } : null;
	}

	attachDisk(
		drive: number,
		imageBytes: Uint8Array,
		readOnly = false,
		sectorSize?: number
	): DiskImage {
		const d = drive & 0xFF;
		const resolvedSectorSize = sectorSize ?? (d === 0xE0 ? EL_TORITO_SECTOR_SIZE : 512);
		const copy = new Uint8Array(imageBytes.length);
		copy.set(imageBytes);
		const blockDevice = new MemoryIdeBlockDevice(copy, readOnly);
		const disk: DiskImage = {
			data: copy,
			blockDevice,
			sizeBytes: copy.byteLength,
			sectorSize: resolvedSectorSize,
			geometry: detectDiskGeometry(copy.length, d),
			readOnly,
		};
		this.disks.set(d, disk);
		this.updateBdaHdCount();
		return disk;
	}

	attachBlockDevice(
		drive: number,
		device: IdeBlockDevice,
		readOnly = false,
		sectorSize?: number
	): DiskImage {
		const d = drive & 0xFF;
		const resolvedSectorSize = sectorSize ?? (d === 0xE0 ? EL_TORITO_SECTOR_SIZE : 512);
		const ro = readOnly || (device.readOnly ?? false) || typeof device.writeSectors !== 'function';
		const disk: DiskImage = {
			data: device instanceof MemoryIdeBlockDevice ? device.data : new Uint8Array(0),
			blockDevice: device,
			sizeBytes: device.sizeBytes,
			sectorSize: resolvedSectorSize,
			geometry: detectDiskGeometry(device.sizeBytes, d),
			readOnly: ro,
		};
		this.disks.set(d, disk);
		this.updateBdaHdCount();
		return disk;
	}

	private updateBdaHdCount(): void {
		let count = 0;
		for (const d of this.disks.keys()) {
			if (d >= 0x80 && d < 0x90) count++;
		}
		this.memory.write8(BDA_HD_COUNT, count);
	}

	// Push a key (scancode, ascii) directly into the BDA keyboard circular buffer.
	enqueueBiosKey(scancode: number, ascii: number): boolean {
		const start = this.memory.read16(BDA_KBD_BUF_PTR_START);
		const end = this.memory.read16(BDA_KBD_BUF_PTR_END);
		const head = this.memory.read16(BDA_KBD_HEAD);
		const tail = this.memory.read16(BDA_KBD_TAIL);
		let nextTail = tail + 2;
		if (nextTail >= end) nextTail = start;
		if (nextTail === head) return false; // Buffer full
		const word = ((scancode & 0xFF) << 8) | (ascii & 0xFF);
		this.memory.write16(0x0400 + tail, word);
		this.memory.write16(BDA_KBD_TAIL, nextTail);
		return true;
	}

	peekBiosKey(): number | null {
		const head = this.memory.read16(BDA_KBD_HEAD);
		const tail = this.memory.read16(BDA_KBD_TAIL);
		if (head === tail) return null;
		return this.memory.read16(0x0400 + head);
	}

	popBiosKey(): number | null {
		const start = this.memory.read16(BDA_KBD_BUF_PTR_START);
		const end = this.memory.read16(BDA_KBD_BUF_PTR_END);
		const head = this.memory.read16(BDA_KBD_HEAD);
		const tail = this.memory.read16(BDA_KBD_TAIL);
		if (head === tail) return null;
		const word = this.memory.read16(0x0400 + head);
		let nextHead = head + 2;
		if (nextHead >= end) nextHead = start;
		this.memory.write16(BDA_KBD_HEAD, nextHead);
		return word;
	}

	setMouseState(x: number, y: number, buttons: number, cpu?: Cpu16): void {
		this.updateMouse(x, y, buttons, cpu);
	}

	private syncMouseBoundsToVideoMode(): void {
		const m = this.mouse;
		m.minX = 0;
		m.minY = 0;
		if (!this.svga?.isEnabled() && this.vga.isTextMode()) {
			m.maxX = Math.max(639, Math.max(1, this.vga.textCols || 80) * 8 - 1);
			m.maxY = Math.max(199, Math.max(1, this.vga.textRows || 25) * 8 - 1);
		} else {
			const screenW = this.svga?.isEnabled() ? this.svga.getMode().width : this.vga.width;
			const screenH = this.svga?.isEnabled() ? this.svga.getMode().height : this.vga.height;
			m.maxX = Math.max(639, screenW - 1);
			m.maxY = Math.max(199, screenH - 1);
		}
		m.x = Math.max(m.minX, Math.min(m.maxX, m.x));
		m.y = Math.max(m.minY, Math.min(m.maxY, m.y));
	}

	setHostDomCursorActive(active: boolean): void {
		const next = Boolean(active);
		if (this.hostDomCursorActive === next) return;
		this.hostDomCursorActive = next;
		if (next) {
			this.eraseCursor();
		} else if (this.mouse.cursorVisible >= 0) {
			this.drawCursor();
		}
	}

	isHostDomCursorActive(): boolean {
		return this.hostDomCursorActive;
	}

	isCursorDrawnByGuest(): boolean {
		return !this.hostDomCursorActive && this.mouse.cursorVisible >= 0;
	}

	isGuestCursorHidden(): boolean {
		return this.mouse.cursorVisible < 0;
	}

	eraseCursor(): void {
		if (!this.cursorDrawn || this.cursorDrawnCell < 0) return;
		const attrAddr = 0xB8000 + this.cursorDrawnCell * 2 + 1;
		if (attrAddr < this.memory.ram.length) {
			this.memory.ram[attrAddr] = this.cursorSavedAttr & 0xFF;
			this.vga.dirty = true;
		}
		this.cursorDrawn = false;
		this.cursorDrawnCell = -1;
	}

	drawCursor(): void {
		if (this.hostDomCursorActive || this.mouse.cursorVisible < 0) {
			this.eraseCursor();
			return;
		}
		if (this.svga?.isEnabled() || !this.vga.isTextMode()) {
			this.eraseCursor();
			return;
		}
		const cols = Math.max(1, this.vga.textCols || 80);
		const rows = Math.max(1, this.vga.textRows || 25);
		const col = Math.max(0, Math.min(cols - 1, Math.floor(this.mouse.x / 8)));
		const row = Math.max(0, Math.min(rows - 1, Math.floor(this.mouse.y / 8)));
		const cell = row * cols + col;
		if (this.cursorDrawn && this.cursorDrawnCell === cell) return;
		this.eraseCursor();
		const attrAddr = 0xB8000 + cell * 2 + 1;
		if (attrAddr < this.memory.ram.length) {
			this.cursorSavedAttr = this.memory.ram[attrAddr];
			this.memory.ram[attrAddr] = (this.cursorSavedAttr ^ 0x77) & 0xFF;
			this.cursorDrawn = true;
			this.cursorDrawnCell = cell;
			this.vga.dirty = true;
		}
	}

	// Update mouse state and optionally dispatch installed INT 33h/0Ch user callback.
	updateMouse(x: number, y: number, buttons: number, cpu?: Cpu16): void {
		const m = this.mouse;
		if (!this.mouseCustomBounds) {
			this.syncMouseBoundsToVideoMode();
		}
		const clampedX = Math.max(m.minX, Math.min(m.maxX, Math.round(x)));
		const clampedY = Math.max(m.minY, Math.min(m.maxY, Math.round(y)));
		const newButtons = buttons & 0x07;

		m.mickeyX += clampedX - m.x;
		m.mickeyY += clampedY - m.y;

		let eventMask = 0;
		if (clampedX !== m.x || clampedY !== m.y) eventMask |= 0x01;

		for (let b = 0; b < 3; b++) {
			const bit = 1 << b;
			const wasDown = (m.buttons & bit) !== 0;
			const isDown = (newButtons & bit) !== 0;
			if (!wasDown && isDown) {
				m.pressCount[b]++;
				m.lastPressX[b] = clampedX;
				m.lastPressY[b] = clampedY;
				eventMask |= b === 0 ? 0x02 : b === 1 ? 0x08 : 0x20;
			} else if (wasDown && !isDown) {
				m.releaseCount[b]++;
				m.lastReleaseX[b] = clampedX;
				m.lastReleaseY[b] = clampedY;
				eventMask |= b === 0 ? 0x04 : b === 1 ? 0x10 : 0x40;
			}
		}

		m.x = clampedX;
		m.y = clampedY;
		m.buttons = newButtons;
		this.drawCursor();

		if (cpu && m.userSeg !== 0 && (eventMask & m.userMask) !== 0) {
			this.invokeMouseHandler(cpu, eventMask);
		}
	}

	private invokeMouseHandler(cpu: Cpu16, eventMask: number): void {
		// Save guest registers, execute the far callback with Microsoft Mouse ABI, then restore.
		const savedRegs = new Uint16Array(cpu.regs);
		const savedSregs = new Uint16Array(cpu.sregs);
		const savedIp = cpu.ip;
		const savedFlags = cpu.flags;
		const savedHalted = cpu.halted;

		const sentinelAddr = this.memory.registerCallback<Cpu16>(0x3E, () => {}, 'retf');
		cpu.push16(sentinelAddr.seg);
		cpu.push16(sentinelAddr.off);
		cpu.cs = this.mouse.userSeg;
		cpu.ip = this.mouse.userOff;
		cpu.ax = eventMask;
		cpu.bx = this.mouse.buttons;
		cpu.cx = this.mouse.x;
		cpu.dx = this.mouse.y;
		cpu.si = 0;
		cpu.di = 0;
		cpu.halted = false;

		let guard = 0;
		while (guard < 10000 && !cpu.terminated) {
			if (cpu.cs === sentinelAddr.seg && cpu.ip === sentinelAddr.off) break;
			if (!cpu.step()) break;
			guard++;
		}

		cpu.regs.set(savedRegs);
		cpu.sregs.set(savedSregs);
		cpu.ip = savedIp;
		cpu.flags = savedFlags;
		cpu.halted = savedHalted;
	}

	// INT 08h: System Timer (IRQ 0, 18.2 Hz) - BDA tick update only; EOI & INT 1Ch run in ROM stub.
	private handleInt08(_cpu: Cpu16): void {
		let ticks = (this.memory.read32(BDA_TIMER_TICKS) + 1) >>> 0;
		if (ticks >= 0x1800B0) {
			ticks = 0;
			this.memory.write8(BDA_TIMER_MIDNIGHT, 1);
		}
		this.memory.write32(BDA_TIMER_TICKS, ticks);
	}

	// INT 09h: Hardware Keyboard (IRQ 1) - key translation/enqueue only; EOI runs in ROM stub.
	private handleInt09(_cpu: Cpu16): void {
		const scancode = this.memory.in8(0x60);
		if (scancode === 0xE0 || scancode === 0xE1) {
			return;
		}
		let shift1 = this.memory.read8(BDA_KBD_SHIFT1);
		let shift2 = this.memory.read8(BDA_KBD_SHIFT2);
		if (scancode === 0x2A) {
			shift1 |= 0x02;
		} else if (scancode === 0xAA) {
			shift1 &= ~0x02;
		} else if (scancode === 0x36) {
			shift1 |= 0x01;
		} else if (scancode === 0xB6) {
			shift1 &= ~0x01;
		} else if (scancode === 0x1D) {
			shift1 |= 0x04;
			shift2 |= 0x01;
		} else if (scancode === 0x9D) {
			shift1 &= ~0x04;
			shift2 &= ~0x01;
		} else if (scancode === 0x38) {
			shift1 |= 0x08;
			shift2 |= 0x02;
		} else if (scancode === 0xB8) {
			shift1 &= ~0x08;
			shift2 &= ~0x02;
		} else if (scancode === 0x3A) {
			if ((shift2 & 0x40) === 0) shift1 ^= 0x40;
			shift2 |= 0x40;
		} else if (scancode === 0xBA) {
			shift2 &= ~0x40;
		} else if (scancode === 0x45) {
			if ((shift2 & 0x20) === 0) shift1 ^= 0x20;
			shift2 |= 0x20;
		} else if (scancode === 0xC5) {
			shift2 &= ~0x20;
		} else if (scancode === 0x46) {
			if ((shift2 & 0x10) === 0) shift1 ^= 0x10;
			shift2 |= 0x10;
		} else if (scancode === 0xC6) {
			shift2 &= ~0x10;
		} else if (scancode === 0xD2) {
			shift2 &= ~0x80;
		} else if ((scancode & 0x80) === 0) {
			if (scancode === 0x52) {
				if ((shift2 & 0x80) === 0) shift1 ^= 0x80;
				shift2 |= 0x80;
			}
			const shifted = (shift1 & 0x03) !== 0;
			const ctrl = (shift1 & 0x04) !== 0;
			const alt = (shift1 & 0x08) !== 0;
			const caps = (shift1 & 0x40) !== 0;
			const unshifted = SCANCODE_TO_ASCII[scancode] ?? 0;
			let ascii = 0;
			if (alt) {
				ascii = 0;
			} else if (ctrl) {
				if (unshifted >= 0x61 && unshifted <= 0x7A) {
					ascii = unshifted - 0x60;
				} else if (scancode === 0x1C) {
					ascii = 0x0A;
				} else if (scancode === 0x0E) {
					ascii = 0x7F;
				} else if (scancode === 0x1A) {
					ascii = 0x1B;
				} else if (scancode === 0x2B) {
					ascii = 0x1C;
				} else if (scancode === 0x1B) {
					ascii = 0x1D;
				}
			} else {
				const isLetter = unshifted >= 0x61 && unshifted <= 0x7A;
				const useShift = isLetter ? (shifted !== caps) : shifted;
				ascii = useShift ? (SCANCODE_TO_ASCII_SHIFTED[scancode] ?? unshifted) : unshifted;
			}
			this.enqueueBiosKey(scancode, ascii);
		}
		this.memory.write8(BDA_KBD_SHIFT1, shift1);
		this.memory.write8(BDA_KBD_SHIFT2, shift2);
	}

	// INT 10h: Video BIOS
	private handleInt10(cpu: Cpu16): void {
		const ah = cpu.ah;
		const cols = this.vga.textCols;
		const rows = this.vga.textRows;
		const tblBase = (BIOS_ROM_SEG << 4) + INT10_PORT_TABLE_OFF;
		this.memory.writeRom8(tblBase, 0);
		this.memory.writeRom8(tblBase + 1, 0);
		// The handlers below write text cells, scroll and move the cursor straight into RAM and
		// the BDA, bypassing VgaController.writeMem; without this the worker never sees the text
		// screen change and the display stays frozen on the restored frame (DOS prompt typing).
		this.vga.dirty = true;

		switch (ah) {
			case 0x00: { // Set video mode
				if (this.svga?.isEnabled()) {
					this.writeSvgaDispi(this.svga, VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
				}
				this.vga.setMode(cpu.al);
				this.currentVbeMode = cpu.al & 0x7F;
				// Populate the INT 10h ROM OUT DX, AX table so V86 VDD.VXD traps CRTC/SEQ/GC registers.
				let off = tblBase;
				const emit = (port: number, idx: number, val: number): void => {
					this.memory.writeRom8(off++, port & 0xFF);
					this.memory.writeRom8(off++, (port >>> 8) & 0xFF);
					this.memory.writeRom8(off++, idx & 0xFF);
					this.memory.writeRom8(off++, val & 0xFF);
				};
				for (let i = 0; i < 5; i++) emit(0x03C4, i, this.vga.seqRegs[i]);
				for (let i = 0; i < 9; i++) emit(0x03CE, i, this.vga.gcRegs[i]);
				for (let i = 0; i < 25; i++) emit(0x03D4, i, this.vga.crtcRegs[i]);
				this.memory.writeRom8(off++, 0);
				this.memory.writeRom8(off++, 0);
				return;
			}
			case 0x01: { // Set cursor shape
				this.memory.write8(BDA_CURSOR_SHAPE, cpu.cl);
				this.memory.write8(BDA_CURSOR_SHAPE + 1, cpu.ch);
				return;
			}
			case 0x02: { // Set cursor position (BH=page, DH=row, DL=col)
				const page = cpu.bh & 7;
				this.memory.write8(BDA_CURSOR_POS + page * 2, cpu.dl);
				this.memory.write8(BDA_CURSOR_POS + page * 2 + 1, cpu.dh);
				return;
			}
			case 0x03: { // Get cursor position and shape
				const page = cpu.bh & 7;
				cpu.dl = this.memory.read8(BDA_CURSOR_POS + page * 2);
				cpu.dh = this.memory.read8(BDA_CURSOR_POS + page * 2 + 1);
				cpu.cl = this.memory.read8(BDA_CURSOR_SHAPE);
				cpu.ch = this.memory.read8(BDA_CURSOR_SHAPE + 1);
				return;
			}
			case 0x05: { // Select active page
				this.memory.write8(BDA_ACTIVE_PAGE, cpu.al & 7);
				return;
			}
			case 0x06: // Scroll up window
			case 0x07: { // Scroll down window
				const lines = cpu.al;
				const attr = cpu.bh;
				const top = Math.min(rows - 1, cpu.ch);
				const left = Math.min(cols - 1, cpu.cl);
				const bottom = Math.min(rows - 1, cpu.dh);
				const right = Math.min(cols - 1, cpu.dl);
				this.scrollWindow(ah === 0x06, lines, attr, top, left, bottom, right);
				return;
			}
			case 0x08: { // Read char & attr at cursor
				const page = cpu.bh & 7;
				const col = this.memory.read8(BDA_CURSOR_POS + page * 2);
				const row = this.memory.read8(BDA_CURSOR_POS + page * 2 + 1);
				const addr = 0xB8000 + (row * cols + col) * 2;
				cpu.al = this.memory.ram[addr];
				cpu.ah = this.memory.ram[addr + 1];
				return;
			}
			case 0x09: // Write char & attr at cursor
			case 0x0A: { // Write char only at cursor
				const page = cpu.bh & 7;
				const col = this.memory.read8(BDA_CURSOR_POS + page * 2);
				const row = this.memory.read8(BDA_CURSOR_POS + page * 2 + 1);
				const count = cpu.cx;
				const ch = cpu.al;
				const attr = cpu.bl;
				for (let i = 0; i < count; i++) {
					const idx = row * cols + col + i;
					if (idx >= cols * rows) break;
					const addr = 0xB8000 + idx * 2;
					this.memory.ram[addr] = ch;
					if (ah === 0x09) this.memory.ram[addr + 1] = attr;
				}
				return;
			}
			case 0x0B: { // Set CGA palette / background
				this.vga.setCgaPalette(cpu.bh, cpu.bl);
				return;
			}
			case 0x0C: { // Write pixel (AL=color, CX=x, DX=y)
				this.vga.plotPixel(cpu.cx, cpu.dx, cpu.al);
				return;
			}
			case 0x0D: { // Read pixel (CX=x, DX=y -> AL=color)
				cpu.al = this.vga.readPixel(cpu.cx, cpu.dx);
				return;
			}
			case 0x0E: { // Teletype output (AL=char)
				this.teletypeChar(cpu.al);
				return;
			}
			case 0x0F: { // Get current video mode
				cpu.al = this.memory.read8(BDA_VIDEO_MODE);
				cpu.ah = this.memory.read16(BDA_VIDEO_COLS) & 0xFF;
				cpu.bh = this.memory.read8(BDA_ACTIVE_PAGE);
				return;
			}
			case 0x10: { // Palette & DAC services
				const al = cpu.al;
				if (al === 0x00) {
					// Set single EGA/VGA attribute palette register (BL=reg 0..15, BH=color)
					this.vga.setAttrPalette(cpu.bl & 0x0F, cpu.bh & 0x3F);
				} else if (al === 0x01) {
					// Set overscan (border) color register (BH=color)
					this.vga.setOverscanColor(cpu.bh);
				} else if (al === 0x02) {
					// Set all 16 attribute palette registers + overscan from ES:DX (17 bytes)
					const esBase = cpu.segCache[SREG_ES].base;
					const dx = cpu.dx & 0xFFFF;
					for (let i = 0; i < 16; i++) {
						const addr = (esBase + ((dx + i) & 0xFFFF)) >>> 0;
						this.vga.setAttrPalette(i, cpu.mmu.readLinear8(addr, false));
					}
					const overscanAddr = (esBase + ((dx + 16) & 0xFFFF)) >>> 0;
					this.vga.setOverscanColor(cpu.mmu.readLinear8(overscanAddr, false));
				} else if (al === 0x07) {
					// Read single EGA/VGA attribute palette register (BL=reg -> BH=color)
					cpu.bh = this.vga.getAttrPalette(cpu.bl & 0x0F);
				} else if (al === 0x08) {
					// Read overscan color register (-> BH=color)
					cpu.bh = this.vga.getOverscanColor();
				} else if (al === 0x09) {
					// Read all 16 attribute palette registers + overscan into ES:DX (17 bytes)
					const esBase = cpu.segCache[SREG_ES].base;
					const dx = cpu.dx & 0xFFFF;
					for (let i = 0; i < 16; i++) {
						const addr = (esBase + ((dx + i) & 0xFFFF)) >>> 0;
						cpu.mmu.writeLinear8(addr, this.vga.getAttrPalette(i), false);
					}
					const overscanAddr = (esBase + ((dx + 16) & 0xFFFF)) >>> 0;
					cpu.mmu.writeLinear8(overscanAddr, this.vga.getOverscanColor(), false);
				} else if (al === 0x10) {
					// Set individual DAC register (BX=reg, DH=R, CH=G, CL=B)
					const idx = cpu.bx & 0xFF;
					this.vga.dac[idx * 3] = cpu.dh & 0x3F;
					this.vga.dac[idx * 3 + 1] = cpu.ch & 0x3F;
					this.vga.dac[idx * 3 + 2] = cpu.cl & 0x3F;
				} else if (al === 0x12) {
					// Set block of DAC registers (BX=start, CX=count, ES:DX=table)
					const start = cpu.bx & 0xFF;
					const count = cpu.cx;
					for (let i = 0; i < count; i++) {
						const idx = (start + i) & 0xFF;
						const off = (cpu.dx + i * 3) & 0xFFFF;
						this.vga.dac[idx * 3] = this.memory.readSeg8(cpu.es, off) & 0x3F;
						this.vga.dac[idx * 3 + 1] = this.memory.readSeg8(cpu.es, (off + 1) & 0xFFFF) & 0x3F;
						this.vga.dac[idx * 3 + 2] = this.memory.readSeg8(cpu.es, (off + 2) & 0xFFFF) & 0x3F;
					}
				} else if (al === 0x15) {
					// Read individual DAC register
					const idx = cpu.bx & 0xFF;
					cpu.dh = this.vga.dac[idx * 3];
					cpu.ch = this.vga.dac[idx * 3 + 1];
					cpu.cl = this.vga.dac[idx * 3 + 2];
				} else if (al === 0x17) {
					// Read block of DAC registers
					const start = cpu.bx & 0xFF;
					const count = cpu.cx;
					for (let i = 0; i < count; i++) {
						const idx = (start + i) & 0xFF;
						const off = (cpu.dx + i * 3) & 0xFFFF;
						this.memory.writeSeg8(cpu.es, off, this.vga.dac[idx * 3]);
						this.memory.writeSeg8(cpu.es, (off + 1) & 0xFFFF, this.vga.dac[idx * 3 + 1]);
						this.memory.writeSeg8(cpu.es, (off + 2) & 0xFFFF, this.vga.dac[idx * 3 + 2]);
					}
				}
				return;
			}
			case 0x11: { // Character generator / font info
				if (cpu.al === 0x30) {
					cpu.cx = 16;
					cpu.dl = rows - 1;
					cpu.es = BIOS_ROM_SEG;
					cpu.bp = 0xFA6E;
				}
				return;
			}
			case 0x12: { // Alternate select (EGA/VGA info)
				if (cpu.bl === 0x10) {
					cpu.bh = 0; // Color mode
					cpu.bl = 3; // 256 KB EGA/VGA RAM
					cpu.ch = 0;
					cpu.cl = 9; // EGA switch settings
				}
				return;
			}
			case 0x13: { // Write string (ES:BP=str, CX=len, DH=row, DL=col, BL=attr, AL=mode)
				const page = cpu.bh & 7;
				const writeMode = cpu.al;
				const savedCol = this.memory.read8(BDA_CURSOR_POS + page * 2);
				const savedRow = this.memory.read8(BDA_CURSOR_POS + page * 2 + 1);
				this.memory.write8(BDA_CURSOR_POS + page * 2, cpu.dl);
				this.memory.write8(BDA_CURSOR_POS + page * 2 + 1, cpu.dh);
				const len = cpu.cx;
				let off = cpu.bp;
				for (let i = 0; i < len; i++) {
					const ch = this.memory.readSeg8(cpu.es, off);
					off = (off + 1) & 0xFFFF;
					if (writeMode & 2) off = (off + 1) & 0xFFFF;
					this.teletypeChar(ch);
				}
				if ((writeMode & 1) === 0) {
					this.memory.write8(BDA_CURSOR_POS + page * 2, savedCol);
					this.memory.write8(BDA_CURSOR_POS + page * 2 + 1, savedRow);
				}
				return;
			}
			case 0x1A: { // Display combination code
				if (cpu.al === 0x00) {
					cpu.al = 0x1A;
					cpu.bl = 0x08; // VGA with analog color display
					cpu.bh = 0x00;
				}
				return;
			}
			case 0x4F: { // VESA BIOS Extensions (VBE 2.0)
				this.handleVbe(cpu);
				return;
			}
		}
	}

	private resolveVbeMode(modeNum: number): VbeModeEntry | null {
		if (
			modeNum === VBE_DYNAMIC_MODE_16BPP ||
			modeNum === VBE_DYNAMIC_MODE_32BPP ||
			modeNum === VBE_DYNAMIC_MODE_32BPP_ALT
		) {
			const pref = this.svga
				? this.svga.getPreferredDisplaySize()
				: { width: VBE_DEFAULT_PREFERRED_WIDTH, height: VBE_DEFAULT_PREFERRED_HEIGHT };
			return {
				mode: modeNum,
				width: pref.width,
				height: pref.height,
				bpp: modeNum === VBE_DYNAMIC_MODE_16BPP ? 16 : 32,
			};
		}
		return VBE_MODES.find((m) => m.mode === modeNum) ?? null;
	}

	private handleVbe(cpu: Cpu16): void {
		const svga = this.svga;
		if (!svga) {
			cpu.ax = 0x014F;
			return;
		}
		const al = cpu.al;
		const esBase = cpu.segCache[SREG_ES].base;
		const di = cpu.regs[REG_EDI] & 0xFFFF;

		switch (al) {
			case 0x00: { // Get VBE Controller Information -> ES:DI
				const buf = (esBase + di) >>> 0;
				const isVbe2 =
					cpu.mmu.readLinear8(buf, false) === 0x56 &&
					cpu.mmu.readLinear8((buf + 1) >>> 0, false) === 0x42 &&
					cpu.mmu.readLinear8((buf + 2) >>> 0, false) === 0x45 &&
					cpu.mmu.readLinear8((buf + 3) >>> 0, false) === 0x32;
				const clearLen = isVbe2 ? 512 : 256;
				for (let i = 0; i < clearLen; i++) {
					cpu.mmu.writeLinear8((buf + i) >>> 0, 0, false);
				}
				// Signature "VESA"
				cpu.mmu.writeLinear8(buf, 0x56, false);
				cpu.mmu.writeLinear8((buf + 1) >>> 0, 0x45, false);
				cpu.mmu.writeLinear8((buf + 2) >>> 0, 0x53, false);
				cpu.mmu.writeLinear8((buf + 3) >>> 0, 0x41, false);
				// VbeVersion = 0x0200
				cpu.mmu.writeLinear16((buf + 0x04) >>> 0, 0x0200, false);
				// OemStringPtr = C000:0100
				cpu.mmu.writeLinear32((buf + 0x06) >>> 0, VBE_OEM_STR_PTR, false);
				// Capabilities = 0
				cpu.mmu.writeLinear32((buf + 0x0A) >>> 0, 0, false);
				// VideoModePtr = C000:0140
				cpu.mmu.writeLinear32((buf + 0x0E) >>> 0, VBE_MODE_LIST_PTR, false);
				// TotalMemory in 64 KiB blocks
				cpu.mmu.writeLinear16((buf + 0x12) >>> 0, (svga.vramSize >>> 16) & 0xFFFF, false);
				if (isVbe2) {
					cpu.mmu.writeLinear16((buf + 0x14) >>> 0, 0x0200, false);
					cpu.mmu.writeLinear32((buf + 0x16) >>> 0, VBE_OEM_STR_PTR, false);
					cpu.mmu.writeLinear32((buf + 0x1A) >>> 0, VBE_OEM_STR_PTR, false);
					cpu.mmu.writeLinear32((buf + 0x1E) >>> 0, VBE_OEM_STR_PTR, false);
				}
				cpu.ax = 0x004F;
				return;
			}
			case 0x01: { // Get VBE Mode Information (CX=mode) -> ES:DI (256 bytes)
				const modeNum = cpu.cx & 0x3FFF;
				const entry = this.resolveVbeMode(modeNum);
				if (!entry) {
					cpu.ax = 0x014F;
					return;
				}
				const buf = (esBase + di) >>> 0;
				for (let i = 0; i < 256; i++) {
					cpu.mmu.writeLinear8((buf + i) >>> 0, 0, false);
				}
				const bytesPerPixel = entry.bpp >> 3;
				const bytesPerScanLine = entry.width * bytesPerPixel;
				const frameBytes = bytesPerScanLine * entry.height;
				const imagePages = frameBytes > 0
					? Math.max(0, Math.min(255, Math.floor(svga.vramSize / frameBytes) - 1))
					: 0;

				cpu.mmu.writeLinear16((buf + 0x00) >>> 0, 0x009B, false); // ModeAttributes (supported+color+graphics+LFB)
				cpu.mmu.writeLinear8((buf + 0x02) >>> 0, 0x07, false);    // WinAAttributes
				cpu.mmu.writeLinear8((buf + 0x03) >>> 0, 0x00, false);    // WinBAttributes
				cpu.mmu.writeLinear16((buf + 0x04) >>> 0, 64, false);     // WinGranularity (64 KiB)
				cpu.mmu.writeLinear16((buf + 0x06) >>> 0, 64, false);     // WinSize (64 KiB)
				cpu.mmu.writeLinear16((buf + 0x08) >>> 0, 0xA000, false); // WinASegment
				cpu.mmu.writeLinear16((buf + 0x0A) >>> 0, 0x0000, false); // WinBSegment
				cpu.mmu.writeLinear32((buf + 0x0C) >>> 0, 0, false);      // WinFuncPtr
				cpu.mmu.writeLinear16((buf + 0x10) >>> 0, bytesPerScanLine, false);
				cpu.mmu.writeLinear16((buf + 0x12) >>> 0, entry.width, false);
				cpu.mmu.writeLinear16((buf + 0x14) >>> 0, entry.height, false);
				cpu.mmu.writeLinear8((buf + 0x16) >>> 0, 8, false);       // XCharSize
				cpu.mmu.writeLinear8((buf + 0x17) >>> 0, 16, false);      // YCharSize
				cpu.mmu.writeLinear8((buf + 0x18) >>> 0, 1, false);       // NumberOfPlanes
				cpu.mmu.writeLinear8((buf + 0x19) >>> 0, entry.bpp, false);
				cpu.mmu.writeLinear8((buf + 0x1A) >>> 0, 1, false);       // NumberOfBanks
				cpu.mmu.writeLinear8((buf + 0x1B) >>> 0, entry.bpp === 8 ? 4 : 6, false); // MemoryModel
				cpu.mmu.writeLinear8((buf + 0x1C) >>> 0, 0, false);       // BankSize
				cpu.mmu.writeLinear8((buf + 0x1D) >>> 0, imagePages, false);
				cpu.mmu.writeLinear8((buf + 0x1E) >>> 0, 1, false);       // Reserved_page

				if (entry.bpp === 16) {
					cpu.mmu.writeLinear8((buf + 0x1F) >>> 0, 5, false);  // RedMaskSize
					cpu.mmu.writeLinear8((buf + 0x20) >>> 0, 11, false); // RedFieldPosition
					cpu.mmu.writeLinear8((buf + 0x21) >>> 0, 6, false);  // GreenMaskSize
					cpu.mmu.writeLinear8((buf + 0x22) >>> 0, 5, false);  // GreenFieldPosition
					cpu.mmu.writeLinear8((buf + 0x23) >>> 0, 5, false);  // BlueMaskSize
					cpu.mmu.writeLinear8((buf + 0x24) >>> 0, 0, false);  // BlueFieldPosition
					cpu.mmu.writeLinear8((buf + 0x25) >>> 0, 0, false);  // RsvdMaskSize
					cpu.mmu.writeLinear8((buf + 0x26) >>> 0, 0, false);  // RsvdFieldPosition
				} else if (entry.bpp === 24 || entry.bpp === 32) {
					cpu.mmu.writeLinear8((buf + 0x1F) >>> 0, 8, false);  // RedMaskSize
					cpu.mmu.writeLinear8((buf + 0x20) >>> 0, 16, false); // RedFieldPosition
					cpu.mmu.writeLinear8((buf + 0x21) >>> 0, 8, false);  // GreenMaskSize
					cpu.mmu.writeLinear8((buf + 0x22) >>> 0, 8, false);  // GreenFieldPosition
					cpu.mmu.writeLinear8((buf + 0x23) >>> 0, 8, false);  // BlueMaskSize
					cpu.mmu.writeLinear8((buf + 0x24) >>> 0, 0, false);  // BlueFieldPosition
					cpu.mmu.writeLinear8((buf + 0x25) >>> 0, entry.bpp === 32 ? 8 : 0, false);
					cpu.mmu.writeLinear8((buf + 0x26) >>> 0, entry.bpp === 32 ? 24 : 0, false);
				}

				cpu.mmu.writeLinear32((buf + 0x28) >>> 0, svga.lfbBase >>> 0, false); // PhysBasePtr
				cpu.mmu.writeLinear16((buf + 0x32) >>> 0, bytesPerScanLine, false); // LinBytesPerScanLine
				cpu.ax = 0x004F;
				return;
			}
			case 0x02: { // Set VBE Mode (BX)
				const bx = cpu.bx;
				const modeNum = bx & 0x3FFF;
				const noClear = (bx & 0x8000) !== 0;
				if (modeNum === 0x0003) {
					this.writeSvgaDispi(svga, VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
					this.vga.setMode(noClear ? 0x83 : 0x03);
					this.currentVbeMode = 0x0003;
					cpu.ax = 0x004F;
					return;
				}
				const entry = this.resolveVbeMode(modeNum);
				if (!entry) {
					cpu.ax = 0x014F;
					return;
				}
				this.writeSvgaDispi(svga, VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
				this.writeSvgaDispi(svga, VBE_DISPI_INDEX_XRES, entry.width);
				this.writeSvgaDispi(svga, VBE_DISPI_INDEX_YRES, entry.height);
				this.writeSvgaDispi(svga, VBE_DISPI_INDEX_BPP, entry.bpp);
				const enableFlags =
					VBE_DISPI_ENABLED |
					VBE_DISPI_LFB_ENABLED |
					(noClear ? VBE_DISPI_NOCLEARMEM : 0);
				this.writeSvgaDispi(svga, VBE_DISPI_INDEX_ENABLE, enableFlags);
				this.currentVbeMode = modeNum;
				cpu.ax = 0x004F;
				return;
			}
			case 0x03: { // Get Current VBE Mode
				cpu.bx = this.currentVbeMode;
				cpu.ax = 0x004F;
				return;
			}
			case 0x05: { // Display Window Control (bank switching)
				const bh = (cpu.bx >>> 8) & 0xFF;
				const bl = cpu.bx & 0xFF;
				if (bl !== 0) {
					cpu.ax = 0x014F;
					return;
				}
				if (bh === 0) {
					this.writeSvgaDispi(svga, VBE_DISPI_INDEX_BANK, cpu.dx & 0xFFFF);
					cpu.ax = 0x004F;
					return;
				}
				if (bh === 1) {
					svga.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_BANK);
					cpu.dx = svga.in16(VBE_DISPI_IOPORT_DATA) & 0xFFFF;
					cpu.ax = 0x004F;
					return;
				}
				cpu.ax = 0x014F;
				return;
			}
			case 0x09: { // Set/Get Palette Data (BL=0x00/0x80 Set, BL=0x01 Get; CX=count, DX=start, ES:DI=buffer of [B,G,R,A])
				const bl = cpu.bx & 0xFF;
				const count = cpu.cx & 0xFFFF;
				const start = cpu.dx & 0xFFFF;
				const buf = (cpu.segCache[SREG_ES].base + (cpu.regs[REG_EDI] & 0xFFFF)) >>> 0;
				if (bl === 0x00 || bl === 0x80) {
					for (let i = 0; i < count && start + i < 256; i++) {
						const entryOff = (buf + i * 4) >>> 0;
						const b6 = cpu.mmu.readLinear8(entryOff, false) & 0x3F;
						const g6 = cpu.mmu.readLinear8((entryOff + 1) >>> 0, false) & 0x3F;
						const r6 = cpu.mmu.readLinear8((entryOff + 2) >>> 0, false) & 0x3F;
						const idx = start + i;
						this.vga.dac[idx * 3] = r6;
						this.vga.dac[idx * 3 + 1] = g6;
						this.vga.dac[idx * 3 + 2] = b6;
						svga.setPaletteEntry(
							idx,
							(r6 << 2) | (r6 >>> 4),
							(g6 << 2) | (g6 >>> 4),
							(b6 << 2) | (b6 >>> 4),
						);
					}
					this.vga.dacDirty = false;
					cpu.ax = 0x004F;
					return;
				}
				if (bl === 0x01) {
					for (let i = 0; i < count && start + i < 256; i++) {
						const entryOff = (buf + i * 4) >>> 0;
						const idx = start + i;
						cpu.mmu.writeLinear8(entryOff, this.vga.dac[idx * 3 + 2] & 0x3F, false);
						cpu.mmu.writeLinear8((entryOff + 1) >>> 0, this.vga.dac[idx * 3 + 1] & 0x3F, false);
						cpu.mmu.writeLinear8((entryOff + 2) >>> 0, this.vga.dac[idx * 3] & 0x3F, false);
						cpu.mmu.writeLinear8((entryOff + 3) >>> 0, 0, false);
					}
					cpu.ax = 0x004F;
					return;
				}
				cpu.ax = 0x014F;
				return;
			}
			case 0x15: { // VBE/DDC1+2 (EDID)
				const bl = cpu.bx & 0xFF;
				if (bl === 0x00) {
					// Report DDC capabilities: BH = 1s transfer time, BL = 1 (DDC1 supported)
					cpu.bx = 0x0101;
					cpu.ax = 0x004F;
					return;
				}
				if (bl === 0x01) {
					// Read EDID block 0 -> ES:DI (128 bytes)
					if ((cpu.dx & 0xFFFF) !== 0) {
						cpu.ax = 0x014F;
						return;
					}
					const edid = svga.getEdid();
					const buf = (esBase + di) >>> 0;
					for (let i = 0; i < edid.length; i++) {
						cpu.mmu.writeLinear8((buf + i) >>> 0, edid[i], false);
					}
					cpu.ax = 0x004F;
					return;
				}
				cpu.ax = 0x014F;
				return;
			}
			default: {
				cpu.ax = 0x014F;
				return;
			}
		}
	}

	teletypeChar(byte: number): void {
		const ch = byte & 0xFF;
		this.consoleOutput += String.fromCharCode(ch);
		// direct RAM writes below bypass VgaController.writeMem (INT 21h/29h console output)
		this.vga.dirty = true;

		const cols = this.vga.textCols;
		const rows = this.vga.textRows;
		const page = this.memory.read8(BDA_ACTIVE_PAGE) & 7;
		let col = this.memory.read8(BDA_CURSOR_POS + page * 2);
		let row = this.memory.read8(BDA_CURSOR_POS + page * 2 + 1);

		if (ch === 0x0D) {
			col = 0;
		} else if (ch === 0x0A) {
			row++;
		} else if (ch === 0x08) {
			if (col > 0) col--;
		} else if (ch === 0x07) {
			// Bell
		} else {
			if (this.vga.mode <= 0x03 || this.vga.mode === 0x07) {
				const addr = 0xB8000 + (row * cols + col) * 2;
				this.memory.ram[addr] = ch;
			}
			col++;
			if (col >= cols) {
				col = 0;
				row++;
			}
		}

		if (row >= rows) {
			this.scrollWindow(true, 1, 0x07, 0, 0, rows - 1, cols - 1);
			row = rows - 1;
		}

		this.memory.write8(BDA_CURSOR_POS + page * 2, col);
		this.memory.write8(BDA_CURSOR_POS + page * 2 + 1, row);
	}

	private scrollWindow(
		up: boolean,
		lines: number,
		attr: number,
		top: number,
		left: number,
		bottom: number,
		right: number,
	): void {
		const cols = this.vga.textCols;
		const height = bottom - top + 1;
		if (lines === 0 || lines >= height) {
			for (let r = top; r <= bottom; r++) {
				for (let c = left; c <= right; c++) {
					const a = 0xB8000 + (r * cols + c) * 2;
					this.memory.ram[a] = 0x20;
					this.memory.ram[a + 1] = attr;
				}
			}
			return;
		}
		if (up) {
			for (let r = top; r <= bottom - lines; r++) {
				for (let c = left; c <= right; c++) {
					const dst = 0xB8000 + (r * cols + c) * 2;
					const src = 0xB8000 + ((r + lines) * cols + c) * 2;
					this.memory.ram[dst] = this.memory.ram[src];
					this.memory.ram[dst + 1] = this.memory.ram[src + 1];
				}
			}
			for (let r = bottom - lines + 1; r <= bottom; r++) {
				for (let c = left; c <= right; c++) {
					const dst = 0xB8000 + (r * cols + c) * 2;
					this.memory.ram[dst] = 0x20;
					this.memory.ram[dst + 1] = attr;
				}
			}
		} else {
			for (let r = bottom; r >= top + lines; r--) {
				for (let c = left; c <= right; c++) {
					const dst = 0xB8000 + (r * cols + c) * 2;
					const src = 0xB8000 + ((r - lines) * cols + c) * 2;
					this.memory.ram[dst] = this.memory.ram[src];
					this.memory.ram[dst + 1] = this.memory.ram[src + 1];
				}
			}
			for (let r = top; r < top + lines; r++) {
				for (let c = left; c <= right; c++) {
					const dst = 0xB8000 + (r * cols + c) * 2;
					this.memory.ram[dst] = 0x20;
					this.memory.ram[dst + 1] = attr;
				}
			}
		}
	}

	// Fast contiguous linear-memory write for INT 13h multi-sector reads.
	// Uses a single TypedArray.set() in unpaged plain RAM or 4 KiB page chunks when paging is active.
	private writeLinearBytes(cpu: Cpu16, linBase: number, src: Uint8Array, byteLen: number): void {
		if (byteLen <= 0) return;
		const mem = this.memory;
		const ram = mem.ram;
		if (!cpu.mmu.pagingActive && !mem.hasLowMmio) {
			const start = linBase >>> 0;
			const end = start + byteLen;
			if (end <= 0xA0000 || (mem.a20Enabled && start >= 0x100000 && end <= mem.ramSize)) {
				if (src.byteLength >= byteLen) {
					ram.set(src.subarray(0, byteLen), start);
				} else {
					ram.set(src, start);
					ram.fill(0, start + src.byteLength, end);
				}
				return;
			}
		}
		if (cpu.mmu.pagingActive && !mem.hasLowMmio) {
			let off = 0;
			while (off < byteLen) {
				const lin = (linBase + off) >>> 0;
				const pageRem = 0x1000 - (lin & 0xFFF);
				const chunk = Math.min(pageRem, byteLen - off);
				const phys = cpu.mmu.translateLinear(lin, true, false);
				const p = mem.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
				if (p + chunk <= 0xA0000 || (p >= 0x100000 && p + chunk <= mem.ramSize)) {
					const avail = Math.max(0, Math.min(chunk, src.byteLength - off));
					if (avail > 0) {
						ram.set(src.subarray(off, off + avail), p);
					}
					if (avail < chunk) {
						ram.fill(0, p + avail, p + chunk);
					}
				} else {
					for (let i = 0; i < chunk; i++) {
						cpu.mmu.writeLinear8((lin + i) >>> 0, src[off + i] ?? 0, false);
					}
				}
				off += chunk;
			}
			return;
		}
		for (let i = 0; i < byteLen; i++) {
			cpu.mmu.writeLinear8((linBase + i) >>> 0, src[i] ?? 0, false);
		}
	}

	// Fast contiguous linear-memory read for INT 13h multi-sector writes.
	private readLinearBytes(cpu: Cpu16, linBase: number, byteLen: number): Uint8Array {
		const mem = this.memory;
		const ram = mem.ram;
		if (byteLen <= 0) return new Uint8Array(0);
		if (!cpu.mmu.pagingActive && !mem.hasLowMmio) {
			const start = linBase >>> 0;
			const end = start + byteLen;
			if (end <= 0xA0000 || (mem.a20Enabled && start >= 0x100000 && end <= mem.ramSize)) {
				return ram.slice(start, end);
			}
		}
		const buf = new Uint8Array(byteLen);
		if (cpu.mmu.pagingActive && !mem.hasLowMmio) {
			let off = 0;
			while (off < byteLen) {
				const lin = (linBase + off) >>> 0;
				const pageRem = 0x1000 - (lin & 0xFFF);
				const chunk = Math.min(pageRem, byteLen - off);
				const phys = cpu.mmu.translateLinear(lin, false, false);
				const p = mem.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
				if (p + chunk <= 0xA0000 || (p >= 0x100000 && p + chunk <= mem.ramSize)) {
					buf.set(ram.subarray(p, p + chunk), off);
				} else {
					for (let i = 0; i < chunk; i++) {
						buf[off + i] = cpu.mmu.readLinear8((lin + i) >>> 0, false);
					}
				}
				off += chunk;
			}
			return buf;
		}
		for (let i = 0; i < byteLen; i++) {
			buf[i] = cpu.mmu.readLinear8((linBase + i) >>> 0, false);
		}
		return buf;
	}

	// INT 13h: Disk BIOS (CHS floppy & HDD images)
	private handleInt13(cpu: Cpu16): void {
		const ah = cpu.ah;
		const drive = cpu.dl;

		if (ah === 0x00) { // Reset disk system
			this.lastDiskStatus = 0;
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0x01) { // Get status of last operation
			cpu.al = this.lastDiskStatus;
			cpu.ah = 0;
			cpu.setInterruptCarry(this.lastDiskStatus !== 0);
			return;
		}

		// INT 13h AH=4Bh: El Torito Terminate Disk Emulation (AL=00h) / Get Status (AL=01h)
		if (ah === 0x4B) {
			const al = cpu.al;
			const spec = this.elToritoSpec;
			if (
				(al === 0x00 || al === 0x01) &&
				spec &&
				(drive === 0x7F || drive === spec.driveNumber || drive === 0xE0)
			) {
				const pktBase = ((cpu.ds << 4) + cpu.si) >>> 0;
				// 19-byte El Torito Specification Packet (El Torito 1.0 section 5.1)
				cpu.mmu.writeLinear8((pktBase + 0) >>> 0, 0x13, false); // Packet size = 19 bytes
				cpu.mmu.writeLinear8((pktBase + 1) >>> 0, spec.mediaType & 0x0F, false);
				cpu.mmu.writeLinear8((pktBase + 2) >>> 0, spec.driveNumber & 0xFF, false);
				cpu.mmu.writeLinear8((pktBase + 3) >>> 0, spec.controllerIndex & 0xFF, false);
				cpu.mmu.writeLinear32((pktBase + 4) >>> 0, spec.loadRba >>> 0, false);
				cpu.mmu.writeLinear16((pktBase + 8) >>> 0, 0x0000, false); // Device specification
				cpu.mmu.writeLinear16((pktBase + 10) >>> 0, 0x0000, false); // User buffer segment
				cpu.mmu.writeLinear16((pktBase + 12) >>> 0, spec.loadSegment & 0xFFFF, false);
				cpu.mmu.writeLinear16((pktBase + 14) >>> 0, spec.sectorCount & 0xFFFF, false);
				cpu.mmu.writeLinear8((pktBase + 16) >>> 0, 0, false); // Cylinders low
				cpu.mmu.writeLinear8((pktBase + 17) >>> 0, 0, false); // Sector count / cyl high
				cpu.mmu.writeLinear8((pktBase + 18) >>> 0, 0, false); // Head count
				this.lastDiskStatus = 0;
				cpu.ah = 0;
				cpu.setInterruptCarry(false);
				return;
			}
			this.lastDiskStatus = 0x01;
			cpu.ah = 0x01;
			cpu.setInterruptCarry(true);
			return;
		}

		const disk = this.disks.get(drive);
		if (!disk) {
			// Advertised empty 1.44 MB floppy A: (matches CMOS 0x10=0x40 and BDA_EQUIPMENT)
			if (drive === 0x00) {
				if (ah === 0x08) {
					cpu.ah = 0;
					cpu.bl = 0x04; // 1.44 MB 3.5"
					cpu.ch = 79;
					cpu.cl = 18;
					cpu.dh = 1;
					cpu.dl = 1;
					this.lastDiskStatus = 0;
					cpu.setInterruptCarry(false);
					return;
				}
				if (ah === 0x15) {
					cpu.ah = 0x02; // Floppy with change-line support
					cpu.setInterruptCarry(false);
					return;
				}
				this.lastDiskStatus = 0x80; // Drive not ready / no disk
				cpu.ah = 0x80;
				cpu.setInterruptCarry(true);
				return;
			}
			if (ah === 0x15) {
				cpu.ah = 0x00; // No such drive
				cpu.setInterruptCarry(false);
				return;
			}
			this.lastDiskStatus = 0x01; // Bad command / no drive
			cpu.ah = 0x01;
			cpu.setInterruptCarry(true);
			return;
		}

		if (ah === 0x02 || ah === 0x03 || ah === 0x04) {
			const count = cpu.al;
			if (count === 0) {
				this.lastDiskStatus = 0;
				cpu.ah = 0;
				cpu.al = 0;
				cpu.setInterruptCarry(false);
				return;
			}
			const cyl = cpu.ch | ((cpu.cl & 0xC0) << 2);
			const sector = cpu.cl & 0x3F;
			const head = cpu.dh;
			const g = disk.geometry;

			if (sector < 1 || sector > g.sectorsPerTrack || head >= g.heads || cyl >= g.cylinders) {
				this.lastDiskStatus = 0x04; // Sector not found
				cpu.ah = 0x04;
				cpu.al = 0;
				cpu.setInterruptCarry(true);
				return;
			}

			const lba = (cyl * g.heads + head) * g.sectorsPerTrack + (sector - 1);
			const byteOff = lba * 512;
			const byteLen = count * 512;

			if (byteOff + byteLen > disk.sizeBytes) {
				this.lastDiskStatus = 0x04;
				cpu.ah = 0x04;
				cpu.al = 0;
				cpu.setInterruptCarry(true);
				return;
			}

			if (ah === 0x02) { // Read sectors -> ES:BX (contiguous fast path + V86 paged support)
				const sectors = disk.blockDevice.readSectors(lba, count);
				const dstBase = ((cpu.es << 4) + cpu.bx) >>> 0;
				this.writeLinearBytes(cpu, dstBase, sectors, byteLen);
			} else if (ah === 0x03) { // Write sectors <- ES:BX
				if (disk.readOnly || !disk.blockDevice.writeSectors) {
					this.lastDiskStatus = 0x03; // Write protected
					cpu.ah = 0x03;
					cpu.al = 0;
					cpu.setInterruptCarry(true);
					return;
				}
				const srcBase = ((cpu.es << 4) + cpu.bx) >>> 0;
				const buf = this.readLinearBytes(cpu, srcBase, byteLen);
				disk.blockDevice.writeSectors(lba, buf);
			}
			// ah === 0x04 verify succeeds if within image bounds
			this.lastDiskStatus = 0;
			cpu.ah = 0;
			cpu.al = count;
			cpu.setInterruptCarry(false);
			return;
		}

		if (ah === 0x08) { // Get drive parameters
			const g = disk.geometry;
			const maxCyl = Math.max(0, g.cylinders - 1);
			cpu.ah = 0;
			cpu.bl = g.driveType;
			cpu.ch = maxCyl & 0xFF;
			cpu.cl = (g.sectorsPerTrack & 0x3F) | ((maxCyl >> 2) & 0xC0);
			cpu.dh = Math.max(0, g.heads - 1);
			let driveCount = 0;
			for (const d of this.disks.keys()) {
				if ((drive < 0x80 && d < 0x80) || (drive >= 0x80 && drive < 0x90 && d >= 0x80 && d < 0x90)) {
					driveCount++;
				}
			}
			cpu.dl = Math.max(1, driveCount);
			this.lastDiskStatus = 0;
			cpu.setInterruptCarry(false);
			return;
		}

		if (ah === 0x10) { // Test drive ready
			this.lastDiskStatus = 0;
			cpu.ah = 0x00;
			cpu.setInterruptCarry(false);
			return;
		}

		if (ah === 0x15) { // Get disk type
			if (drive < 0x80) {
				cpu.ah = 0x02; // Floppy with change-line support
			} else {
				const totalSectors = Math.floor(disk.sizeBytes / 512);
				cpu.ah = 0x03; // Fixed disk
				cpu.cx = (totalSectors >>> 16) & 0xFFFF;
				cpu.dx = totalSectors & 0xFFFF;
			}
			cpu.setInterruptCarry(false);
			return;
		}

		if (ah === 0x16) { // Detect floppy disk change
			if (drive < 0x80) {
				this.lastDiskStatus = 0;
				cpu.ah = 0x00; // Disk not changed
				cpu.setInterruptCarry(false);
			} else {
				this.lastDiskStatus = 0x01;
				cpu.ah = 0x01;
				cpu.setInterruptCarry(true);
			}
			return;
		}

		// INT 13h LBA Extensions (HDD 0x80+ and El Torito CD-ROM 0xE0)
		if (drive >= 0x80 && ah === 0x41) { // Check Extensions Present
			if (cpu.bx !== 0x55AA) {
				this.lastDiskStatus = 0x01;
				cpu.ah = 0x01;
				cpu.setInterruptCarry(true);
				return;
			}
			const isCdrom = drive === 0xE0 || disk.sectorSize === EL_TORITO_SECTOR_SIZE;
			cpu.bx = 0xAA55;
			cpu.ah = isCdrom ? 0x30 : 0x21; // EDD 3.0 for CD-ROM, EDD 1.1 / 2.1 for HDD
			cpu.cx = isCdrom ? 0x0007 : 0x0001; // Bit 0: DAP, Bit 1: lock/eject, Bit 2: EDD
			this.lastDiskStatus = 0;
			cpu.setInterruptCarry(false);
			return;
		}

		if (drive >= 0x80 && (ah === 0x42 || ah === 0x43)) { // Extended Read / Write via DAP at DS:SI
			const dapBase = ((cpu.ds << 4) + cpu.si) >>> 0;
			const dapSize = cpu.mmu.readLinear8(dapBase, false);
			if (dapSize < 16) {
				this.lastDiskStatus = 0x01;
				cpu.ah = 0x01;
				cpu.setInterruptCarry(true);
				return;
			}
			const count = cpu.mmu.readLinear16((dapBase + 2) >>> 0, false);
			const bufOff = cpu.mmu.readLinear16((dapBase + 4) >>> 0, false);
			const bufSeg = cpu.mmu.readLinear16((dapBase + 6) >>> 0, false);
			const lbaLo = cpu.mmu.readLinear32((dapBase + 8) >>> 0, false) >>> 0;
			const lbaHi = cpu.mmu.readLinear32((dapBase + 12) >>> 0, false) >>> 0;
			const lba = lbaLo + lbaHi * 0x100000000;
			const sectorSize = disk.sectorSize || 512;
			const subSectorsPerUnit = Math.max(1, Math.floor(sectorSize / 512));
			const totalSectors = Math.ceil(disk.sizeBytes / sectorSize);

			if (count === 0) {
				this.lastDiskStatus = 0;
				cpu.ah = 0;
				cpu.setInterruptCarry(false);
				return;
			}

			if (lba < 0 || lba + count > totalSectors) {
				this.lastDiskStatus = 0x04;
				cpu.ah = 0x04;
				cpu.setInterruptCarry(true);
				return;
			}

			let linBase = ((bufSeg << 4) + bufOff) >>> 0;
			if (bufSeg === 0xFFFF && bufOff === 0xFFFF && dapSize >= 24) {
				linBase = cpu.mmu.readLinear32((dapBase + 16) >>> 0, false) >>> 0;
			}
			const byteLen = count * sectorSize;

			if (ah === 0x42) {
				const sectors = disk.blockDevice.readSectors(
					lba * subSectorsPerUnit,
					count * subSectorsPerUnit
				);
				this.writeLinearBytes(cpu, linBase, sectors, byteLen);
			} else {
				if (disk.readOnly || !disk.blockDevice.writeSectors) {
					this.lastDiskStatus = 0x03;
					cpu.ah = 0x03;
					cpu.setInterruptCarry(true);
					return;
				}
				const buf = this.readLinearBytes(cpu, linBase, byteLen);
				disk.blockDevice.writeSectors(lba * subSectorsPerUnit, buf);
			}

			this.lastDiskStatus = 0;
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}

		if (drive >= 0x80 && ah === 0x48) { // Get Extended Drive Parameters -> DS:SI
			const base = ((cpu.ds << 4) + cpu.si) >>> 0;
			const bufSize = cpu.mmu.readLinear16(base, false);
			if (bufSize < 0x1A) {
				this.lastDiskStatus = 0x01;
				cpu.ah = 0x01;
				cpu.setInterruptCarry(true);
				return;
			}
			const g = disk.geometry;
			const sectorSize = disk.sectorSize || 512;
			const isCdrom = drive === 0xE0 || sectorSize === EL_TORITO_SECTOR_SIZE;
			const totalSectors = Math.floor(disk.sizeBytes / sectorSize);
			const totalLo = totalSectors >>> 0;
			const totalHi = Math.floor(totalSectors / 0x100000000) >>> 0;
			cpu.mmu.writeLinear16((base + 0) >>> 0, 0x001A, false);
			cpu.mmu.writeLinear16((base + 2) >>> 0, isCdrom ? 0x0004 : 0x0002, false); // Removable for CD-ROM, CHS valid for HDD
			cpu.mmu.writeLinear32((base + 4) >>> 0, isCdrom ? 0 : g.cylinders >>> 0, false);
			cpu.mmu.writeLinear32((base + 8) >>> 0, isCdrom ? 0 : g.heads >>> 0, false);
			cpu.mmu.writeLinear32((base + 12) >>> 0, isCdrom ? 0 : g.sectorsPerTrack >>> 0, false);
			cpu.mmu.writeLinear32((base + 16) >>> 0, totalLo, false);
			cpu.mmu.writeLinear32((base + 20) >>> 0, totalHi, false);
			cpu.mmu.writeLinear16((base + 24) >>> 0, sectorSize & 0xFFFF, false);
			this.lastDiskStatus = 0;
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}

		this.lastDiskStatus = 0x01;
		cpu.ah = 0x01;
		cpu.setInterruptCarry(true);
	}

	// INT 15h: System services
	private handleInt15(cpu: Cpu16): void {
		const ax = cpu.ax;
		const ah = cpu.ah;

		if (ah === 0x87) { // Copy Extended Memory (CX = word count, ES:SI = 48-byte GDT)
			const wordCount = cpu.cx & 0xFFFF;
			const byteCount = wordCount * 2;
			if (byteCount > 0) {
				const gdtPhys = this.memory.physAddr(cpu.es, cpu.si);
				// GDT+0x10 = source descriptor, GDT+0x18 = destination descriptor.
				// Bytes 2..4 hold base[23:0]; byte 7 holds base[31:24] on 386+ (0 on 286).
				const srcBase =
					((this.memory.readPhys8(gdtPhys + 0x12) |
						(this.memory.readPhys8(gdtPhys + 0x13) << 8) |
						(this.memory.readPhys8(gdtPhys + 0x14) << 16) |
						(this.memory.readPhys8(gdtPhys + 0x17) << 24)) >>>
						0);
				const dstBase =
					((this.memory.readPhys8(gdtPhys + 0x1A) |
						(this.memory.readPhys8(gdtPhys + 0x1B) << 8) |
						(this.memory.readPhys8(gdtPhys + 0x1C) << 16) |
						(this.memory.readPhys8(gdtPhys + 0x1F) << 24)) >>>
						0);
				const prevA20 = this.memory.a20Enabled;
				this.memory.a20Enabled = true;
				try {
					const tmp = new Uint8Array(byteCount);
					for (let i = 0; i < byteCount; i++) {
						tmp[i] = this.memory.readPhys8((srcBase + i) >>> 0);
					}
					for (let i = 0; i < byteCount; i++) {
						this.memory.writePhys8((dstBase + i) >>> 0, tmp[i]);
					}
				} finally {
					this.memory.a20Enabled = prevA20;
				}
			}
			cpu.ah = 0x00;
			cpu.setInterruptCarry(false);
			cpu.setInterruptZero(true);
			return;
		}
		if (ah === 0x88) { // Extended memory size in KiB above 1 MiB (capped at 0xFC00)
			const extKb = Math.max(0, Math.floor((this.memory.ramSize - 0x100000) / 1024));
			cpu.ax = Math.min(0xFC00, extKb);
			cpu.setInterruptCarry(false);
			return;
		}
		if (ax === 0xE801) { // Get memory size for >64M configurations
			const totalExtKb = Math.max(0, Math.floor((this.memory.ramSize - 0x100000) / 1024));
			const mem1to16Kb = Math.min(15 * 1024, totalExtKb);
			const above16Bytes = Math.max(0, this.memory.ramSize - 16 * 1024 * 1024);
			const blocks64k = Math.min(0xFFFF, Math.floor(above16Bytes / 65536));
			cpu.ax = mem1to16Kb;
			cpu.bx = blocks64k;
			cpu.cx = mem1to16Kb;
			cpu.dx = blocks64k;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ax === 0xE820) { // Query System Address Map (SMAP)
			const SMAP = 0x534D4150;
			if ((cpu.edx >>> 0) !== SMAP || (cpu.ecx >>> 0) < 20) {
				cpu.ah = 0x86;
				cpu.setInterruptCarry(true);
				return;
			}
			const PCI_MMIO_HOLE_BASE = 0xE0000000;
			const usableHighEnd = Math.min(this.memory.ramSize >>> 0, PCI_MMIO_HOLE_BASE);
			const ebdaBytes = EBDA_SIZE_KB * 1024;
			const entries: Array<{ base: number; length: number; type: number }> = [
				{ base: 0x00000000, length: EBDA_PHYS, type: 1 }, // 0..639 KiB usable
				{ base: EBDA_PHYS, length: ebdaBytes, type: 2 }, // 639..640 KiB reserved EBDA
				{ base: 0x000A0000, length: 0x00060000, type: 2 }, // 640 KiB..1 MiB reserved
			];
			if (usableHighEnd > 0x100000) {
				entries.push({
					base: 0x00100000,
					length: (usableHighEnd - 0x100000) >>> 0,
					type: 1, // 1 MiB..ramSize usable (below 0xE0000000 PCI MMIO hole)
				});
			}
			entries.push({
				base: PCI_MMIO_HOLE_BASE,
				length: 0x20000000,
				type: 2, // 0xE0000000..0xFFFFFFFF reserved PCI MMIO / APIC / BIOS ROM hole
			});
			// RAM past the 3584 MB that fits below the hole is remapped to 4 GiB and up; PAE and
			// x64 guests find it only here, since INT 15h E801h and 88h stop below 4 GiB by design
			const highRam = Math.max(0, Math.floor(this.memory.highRamSize / 4096) * 4096);
			if (highRam > 0) {
				entries.push({ base: 0x100000000, length: highRam, type: 1 });
			}
			const idx = cpu.ebx >>> 0;
			if (idx >= entries.length) {
				cpu.setInterruptCarry(true);
				return;
			}
			const entry = entries[idx];
			const dst = this.memory.physAddr(cpu.es, cpu.di);
			const baseLo = entry.base >>> 0;
			const baseHi = Math.floor(entry.base / 0x100000000) >>> 0;
			const lenLo = entry.length >>> 0;
			const lenHi = Math.floor(entry.length / 0x100000000) >>> 0;
			this.memory.writePhys32(dst + 0, baseLo);
			this.memory.writePhys32(dst + 4, baseHi);
			this.memory.writePhys32(dst + 8, lenLo);
			this.memory.writePhys32(dst + 12, lenHi);
			this.memory.writePhys32(dst + 16, entry.type >>> 0);

			cpu.eax = SMAP;
			cpu.ecx = 20;
			cpu.ebx = idx + 1 < entries.length ? idx + 1 : 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0xC0) { // System configuration table
			cpu.es = BIOS_ROM_SEG;
			cpu.bx = this.sysConfigOff;
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0xC1) { // Return Extended BIOS Data Area segment
			cpu.es = this.memory.read16(BDA_EBDA_SEG) || EBDA_SEG;
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0xC2) { // PS/2 Pointing Device BIOS (used by Win3.1 MOUSE.DRV, Win95/98/ME VMOUSE.VXD, DOS drivers)
			const al = cpu.al;
			if (al === 0x00) { // Enable/Disable pointing device (BH=00 disable, BH=01 enable)
				if (cpu.bh === 0x01) {
					this.ps2PacketBuf.length = 0;
					this.memory.enablePs2AuxMouse();
				} else if (cpu.bh === 0x00) {
					this.ps2PacketBuf.length = 0;
					this.memory.setPs2AuxState(this.memory.isAuxEnabled(), false);
				}
			} else if (al === 0x01) { // Reset pointing device
				this.ps2PacketBuf.length = 0;
				this.ps2HandlerSeg = 0;
				this.ps2HandlerOff = 0;
				this.ps2PacketSize = 3;
				this.memory.setPs2AuxState(true, false);
				cpu.bh = 0xAA;
				cpu.bl = 0x00;
			} else if (al === 0x04) { // Get device type
				cpu.bh = 0x00; // Standard PS/2 mouse
			} else if (al === 0x05) { // Initialize pointing device (BH = packet size, 1..8)
				this.ps2PacketSize = Math.max(1, Math.min(8, cpu.bh || 3));
				this.ps2PacketBuf.length = 0;
				this.memory.setPs2AuxState(true, this.memory.isAuxReporting(), true);
			} else if (al === 0x07) { // Set pointing device handler address (ES:BX)
				this.ps2HandlerSeg = cpu.es & 0xFFFF;
				this.ps2HandlerOff = cpu.bx & 0xFFFF;
				this.ps2PacketBuf.length = 0;
				this.memory.setPs2AuxState(true, this.memory.isAuxReporting(), true);
			}
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0x83) { // User Event Wait Interval (AL=00h set, AL=01h cancel)
			const al = cpu.al;
			if (al === 0x00) {
				const us = (((cpu.cx & 0xFFFF) << 16) | (cpu.dx & 0xFFFF)) >>> 0;
				this.advanceVirtualWait(cpu, us);
				const flagLin = (cpu.segCache[SREG_ES].base + (cpu.bx & 0xFFFF)) >>> 0;
				const prev = cpu.mmu.readLinear8(flagLin, false);
				cpu.mmu.writeLinear8(flagLin, (prev | 0x80) & 0xFF, false);
				cpu.ah = 0;
				cpu.setInterruptCarry(false);
				return;
			}
			if (al === 0x01) {
				cpu.ah = 0;
				cpu.setInterruptCarry(false);
				return;
			}
			cpu.ah = 0x86;
			cpu.setInterruptCarry(true);
			return;
		}
		if (ah === 0x86) { // BIOS Microsecond Wait (CX:DX us): advance virtual time immediately
			const us = (((cpu.cx & 0xFFFF) << 16) | (cpu.dx & 0xFFFF)) >>> 0;
			this.advanceVirtualWait(cpu, us);
			cpu.ah = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		cpu.ah = 0x86;
		cpu.setInterruptCarry(true);
	}

	private advanceVirtualWait(cpu: Cpu16, us: number): void {
		const cappedUs = Math.min(us >>> 0, 10_000_000);
		if (cappedUs <= 0) return;
		cpu.cycles += Math.floor(cappedUs * 100);
		const bdaTicks = Math.floor(cappedUs / 54_925);
		if (bdaTicks > 0) {
			let ticks = (this.memory.read32(BDA_TIMER_TICKS) + bdaTicks) >>> 0;
			if (ticks >= 0x1800B0) {
				ticks %= 0x1800B0;
				this.memory.write8(BDA_TIMER_MIDNIGHT, 1);
			}
			this.memory.write32(BDA_TIMER_TICKS, ticks);
		}
	}

	// INT 74h (IRQ 12): Consume the PS/2 auxiliary byte already read into AL by the ROM stub
	// (so V86 I/O port traps on 0x64/0x60 fire normally) and prepare BIOS callback invocation.
	private handleInt74(cpu: Cpu16): void {
		const byte = cpu.al & 0xFF;
		// Standard PS/2 packet byte 0 always has bit 3 set; drop out-of-sync leading bytes.
		if (this.ps2PacketBuf.length === 0 && (byte & 0x08) === 0) {
			cpu.setFlag(1, false);
			return;
		}
		this.ps2PacketBuf.push(byte);
		if (this.ps2PacketBuf.length < this.ps2PacketSize) {
			cpu.setFlag(1, false);
			return;
		}
		const b0 = this.ps2PacketBuf[0] ?? 0;
		const b1 = this.ps2PacketBuf[1] ?? 0;
		const b2 = this.ps2PacketBuf[2] ?? 0;
		const b3 = this.ps2PacketBuf[3] ?? 0;
		this.ps2PacketBuf.length = 0;

		if (this.ps2HandlerSeg === 0 && this.ps2HandlerOff === 0) {
			cpu.setFlag(1, false);
			return;
		}

		const ptrPhys = (BIOS_ROM_SEG << 4) + INT74_CB_PTR_OFF;
		this.memory.writeRom8(ptrPhys, this.ps2HandlerOff & 0xFF);
		this.memory.writeRom8(ptrPhys + 1, (this.ps2HandlerOff >> 8) & 0xFF);
		this.memory.writeRom8(ptrPhys + 2, this.ps2HandlerSeg & 0xFF);
		this.memory.writeRom8(ptrPhys + 3, (this.ps2HandlerSeg >> 8) & 0xFF);

		cpu.ax = b0 & 0xFF;
		cpu.bx = b1 & 0xFF;
		cpu.cx = b2 & 0xFF;
		cpu.dx = b3 & 0xFF;
		cpu.setFlag(1, true);
	}

	// INT 16h: Keyboard BIOS
	private handleInt16(cpu: Cpu16): void {
		const ah = cpu.ah;
		if (ah === 0x00 || ah === 0x10) {
			const key = this.popBiosKey();
			if (key === null) {
				// Rewind IP back to 0xFE 0x38 <id>, enable interrupts so IRQ 1 (INT 09h) can deliver keys, and halt.
				cpu.ip = (cpu.ip - 3) & 0xFFFF;
				cpu.flags |= 0x0200;
				cpu.halted = true;
				return;
			}
			cpu.ax = key;
			return;
		}
		if (ah === 0x01 || ah === 0x11) {
			const key = this.peekBiosKey();
			if (key === null) {
				cpu.setInterruptZero(true);
			} else {
				cpu.ax = key;
				cpu.setInterruptZero(false);
			}
			return;
		}
		if (ah === 0x02 || ah === 0x12) {
			cpu.al = this.memory.read8(BDA_KBD_SHIFT1);
			if (ah === 0x12) cpu.ah = this.memory.read8(BDA_KBD_SHIFT1 + 1);
			return;
		}
		if (ah === 0x05) { // Push key into keyboard buffer (CH=scan, CL=ascii)
			const ok = this.enqueueBiosKey(cpu.ch, cpu.cl);
			cpu.al = ok ? 0 : 1;
			return;
		}
	}

	// INT 1Ah: Time of day & RTC
	private handleInt1A(cpu: Cpu16): void {
		const ah = cpu.ah;
		if (ah === 0x00) {
			const ticks = this.memory.read32(BDA_TIMER_TICKS);
			cpu.cx = (ticks >>> 16) & 0xFFFF;
			cpu.dx = ticks & 0xFFFF;
			cpu.al = this.memory.read8(BDA_TIMER_MIDNIGHT);
			this.memory.write8(BDA_TIMER_MIDNIGHT, 0);
			return;
		}
		if (ah === 0x01) {
			const ticks = ((cpu.cx << 16) >>> 0) | cpu.dx;
			this.memory.write32(BDA_TIMER_TICKS, ticks);
			return;
		}
		const now = new Date();
		if (ah === 0x02) { // Read RTC time
			cpu.ch = toBcd(now.getHours());
			cpu.cl = toBcd(now.getMinutes());
			cpu.dh = toBcd(now.getSeconds());
			cpu.dl = 0;
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0x04) { // Read RTC date
			cpu.ch = toBcd(Math.floor(now.getFullYear() / 100));
			cpu.cl = toBcd(now.getFullYear() % 100);
			cpu.dh = toBcd(now.getMonth() + 1);
			cpu.dl = toBcd(now.getDate());
			cpu.setInterruptCarry(false);
			return;
		}
		if (ah === 0xB1) {
			this.handlePciBios(cpu);
			return;
		}
		cpu.setInterruptCarry(true);
	}

	// Writes the $PIR table into ROM and keeps its entries for INT 1Ah AX=B10Eh.
	installPirTable(routing: PciIrqRouting): void {
		for (let i = 0; i < PIR_ROM_MAX; i++) this.memory.writeRom8(PIR_ROM_PHYS + i, 0);
		if (routing.table.byteLength > PIR_ROM_MAX) return;
		for (let i = 0; i < routing.table.byteLength; i++) this.memory.writeRom8(PIR_ROM_PHYS + i, routing.table[i]);
		this.pirRouting = routing;
	}

	// INT 1Ah / AH=B1h: PCI BIOS 2.10 (Mechanism #1 via 0xCF8/0xCFC)
	private handlePciBios(cpu: Cpu16): void {
		const al = cpu.al;
		const pciAddr = (bus: number, devFunc: number, reg: number): number =>
			(0x80000000 | ((bus & 0xFF) << 16) | ((devFunc & 0xFF) << 8) | (reg & 0xFC)) >>> 0;

		switch (al) {
			case 0x01: // PCI BIOS Installation Check
				cpu.edx = 0x20494350; // "PCI "
				cpu.ah = 0x00;        // Present
				cpu.al = 0x01;        // Configuration Mechanism #1 supported
				cpu.bx = 0x0210;      // PCI version 2.10
				cpu.cl = 0x00;        // Last PCI bus number = 0
				cpu.setInterruptCarry(false);
				return;

			case 0x02: { // Find PCI Device (CX=deviceId, DX=vendorId, SI=index)
				const wantVendor = cpu.dx & 0xFFFF;
				const wantDevice = cpu.cx & 0xFFFF;
				let idx = cpu.si & 0xFFFF;
				if (wantVendor === 0xFFFF) {
					cpu.ah = 0x83; // Bad vendor ID
					cpu.setInterruptCarry(true);
					return;
				}
				for (let dev = 0; dev < 32; dev++) {
					for (let fn = 0; fn < 8; fn++) {
						const df = (dev << 3) | fn;
						this.memory.out32(0xCF8, pciAddr(0, df, 0));
						const id = this.memory.in32(0xCFC);
						if ((id & 0xFFFF) === 0xFFFF) {
							if (fn === 0) break;
							continue;
						}
						if ((id & 0xFFFF) === wantVendor && ((id >>> 16) & 0xFFFF) === wantDevice) {
							if (idx === 0) {
								cpu.bh = 0;
								cpu.bl = df;
								cpu.ah = 0x00;
								cpu.setInterruptCarry(false);
								return;
							}
							idx--;
						}
						if (fn === 0) {
							this.memory.out32(0xCF8, pciAddr(0, df, 0x0C));
							const hdr = (this.memory.in32(0xCFC) >>> 16) & 0xFF;
							if ((hdr & 0x80) === 0) break;
						}
					}
				}
				cpu.ah = 0x86; // Device not found
				cpu.setInterruptCarry(true);
				return;
			}

			case 0x03: { // Find PCI Class Code (ECX=classCode 24-bit, SI=index)
				const wantClass = cpu.ecx & 0xFFFFFF;
				let idx = cpu.si & 0xFFFF;
				for (let dev = 0; dev < 32; dev++) {
					for (let fn = 0; fn < 8; fn++) {
						const df = (dev << 3) | fn;
						this.memory.out32(0xCF8, pciAddr(0, df, 0));
						const id = this.memory.in32(0xCFC);
						if ((id & 0xFFFF) === 0xFFFF) {
							if (fn === 0) break;
							continue;
						}
						this.memory.out32(0xCF8, pciAddr(0, df, 0x08));
						const cc = (this.memory.in32(0xCFC) >>> 8) & 0xFFFFFF;
						if (cc === wantClass) {
							if (idx === 0) {
								cpu.bh = 0;
								cpu.bl = df;
								cpu.ah = 0x00;
								cpu.setInterruptCarry(false);
								return;
							}
							idx--;
						}
						if (fn === 0) {
							this.memory.out32(0xCF8, pciAddr(0, df, 0x0C));
							const hdr = (this.memory.in32(0xCFC) >>> 16) & 0xFF;
							if ((hdr & 0x80) === 0) break;
						}
					}
				}
				cpu.ah = 0x86;
				cpu.setInterruptCarry(true);
				return;
			}

			case 0x08: { // Read Configuration Byte
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				cpu.cl = this.memory.in8(0xCFC + (reg & 3));
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x09: { // Read Configuration Word
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				cpu.cx = this.memory.in16(0xCFC + (reg & 2));
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x0A: { // Read Configuration Dword
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				cpu.ecx = this.memory.in32(0xCFC);
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x0B: { // Write Configuration Byte
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				this.memory.out8(0xCFC + (reg & 3), cpu.cl);
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x0C: { // Write Configuration Word
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				this.memory.out16(0xCFC + (reg & 2), cpu.cx);
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x0D: { // Write Configuration Dword
				const reg = cpu.di & 0xFF;
				this.memory.out32(0xCF8, pciAddr(cpu.bh, cpu.bl, reg));
				this.memory.out32(0xCFC, cpu.ecx);
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			case 0x0E: { // Get PCI Interrupt Routing Options (ES:DI -> { WORD size; WORD off, seg })
				const r = this.pirRouting;
				if (r === null) {
					cpu.ah = 0x81;
					cpu.setInterruptCarry(true);
					return;
				}
				const hdr = this.memory.physAddr(cpu.es, cpu.di);
				const size = this.memory.read16(hdr);
				const need = r.entries.byteLength;
				this.memory.write16(hdr, need);
				if (size < need) {
					cpu.ah = 0x89; // BUFFER_TOO_SMALL, size updated
					cpu.setInterruptCarry(true);
					return;
				}
				const dst = this.memory.physAddr(this.memory.read16(hdr + 4), this.memory.read16(hdr + 2));
				for (let i = 0; i < need; i++) this.memory.write8(dst + i, r.entries[i]);
				// no IRQ is reserved for PCI alone: the ISA devices keep theirs
				cpu.bx = 0;
				cpu.ah = 0x00;
				cpu.setInterruptCarry(false);
				return;
			}

			default:
				cpu.ah = 0x81; // Function not supported
				cpu.setInterruptCarry(true);
				return;
		}
	}

	// INT 33h: Microsoft Mouse Driver
	private handleInt33(cpu: Cpu16): void {
		const m = this.mouse;
		switch (cpu.ax) {
			case 0x0000: // Reset mouse driver
				this.mouseCustomBounds = false;
				this.syncMouseBoundsToVideoMode();
				this.eraseCursor();
				m.cursorVisible = -1;
				m.mickeyX = 0;
				m.mickeyY = 0;
				m.userMask = 0;
				m.userSeg = 0;
				m.userOff = 0;
				cpu.ax = 0xFFFF; // Driver installed
				cpu.bx = 2;      // 2-button Microsoft mouse
				return;
			case 0x0001: // Show cursor
				m.cursorVisible = Math.min(0, m.cursorVisible + 1);
				this.drawCursor();
				return;
			case 0x0002: // Hide cursor
				m.cursorVisible--;
				this.eraseCursor();
				return;
			case 0x0003: // Get position and button status
				cpu.bx = m.buttons;
				cpu.cx = m.x & 0xFFFF;
				cpu.dx = m.y & 0xFFFF;
				return;
			case 0x0004: // Set mouse position
				m.x = Math.max(m.minX, Math.min(m.maxX, cpu.cx));
				m.y = Math.max(m.minY, Math.min(m.maxY, cpu.dx));
				this.drawCursor();
				return;
			case 0x0005: { // Get button press info
				const b = Math.min(2, cpu.bx);
				cpu.ax = m.buttons;
				cpu.bx = m.pressCount[b];
				cpu.cx = m.lastPressX[b];
				cpu.dx = m.lastPressY[b];
				m.pressCount[b] = 0;
				return;
			}
			case 0x0006: { // Get button release info
				const b = Math.min(2, cpu.bx);
				cpu.ax = m.buttons;
				cpu.bx = m.releaseCount[b];
				cpu.cx = m.lastReleaseX[b];
				cpu.dx = m.lastReleaseY[b];
				m.releaseCount[b] = 0;
				return;
			}
			case 0x0007: // Set horizontal min/max
				this.mouseCustomBounds = true;
				m.minX = Math.min(cpu.cx, cpu.dx);
				m.maxX = Math.max(cpu.cx, cpu.dx);
				m.x = Math.max(m.minX, Math.min(m.maxX, m.x));
				return;
			case 0x0008: // Set vertical min/max
				this.mouseCustomBounds = true;
				m.minY = Math.min(cpu.cx, cpu.dx);
				m.maxY = Math.max(cpu.cx, cpu.dx);
				m.y = Math.max(m.minY, Math.min(m.maxY, m.y));
				return;
			case 0x000B: // Read motion counters (signed 16-bit mickeys since last call)
				cpu.cx = Math.max(-32768, Math.min(32767, m.mickeyX)) & 0xFFFF;
				cpu.dx = Math.max(-32768, Math.min(32767, m.mickeyY)) & 0xFFFF;
				m.mickeyX = 0;
				m.mickeyY = 0;
				return;
			case 0x000C: // Install user event handler (CX=mask, ES:DX=handler)
				m.userMask = cpu.cx;
				m.userSeg = cpu.es;
				m.userOff = cpu.dx;
				return;
			case 0x0014: { // Swap user event handlers
				const oldMask = m.userMask;
				const oldSeg = m.userSeg;
				const oldOff = m.userOff;
				m.userMask = cpu.cx;
				m.userSeg = cpu.es;
				m.userOff = cpu.dx;
				cpu.cx = oldMask;
				cpu.es = oldSeg;
				cpu.dx = oldOff;
				return;
			}
			case 0x0024: // Get software version, mouse type, IRQ
				cpu.bx = 0x0800; // Version 8.00
				cpu.ch = 0x04;   // PS/2 / bus mouse
				cpu.cl = 0x00;
				return;
		}
	}

	exportState(): {
		lastDiskStatus: number;
		currentVbeMode: number;
		consoleOutput: string;
		mouse: MouseState;
		ps2HandlerSeg?: number;
		ps2HandlerOff?: number;
		ps2PacketSize?: number;
		ps2PacketBuf?: number[];
		extraDiskDirtySectors: Array<{ drive: number; sectors: DirtySectorEntry[] }>;
	} {
		const extraDiskDirtySectors: Array<{ drive: number; sectors: DirtySectorEntry[] }> = [];
		const drives = Array.from(this.disks.keys()).sort((a, b) => a - b);
		for (const drive of drives) {
			// Drives 0x80 and 0x81 are serialized via IdeController to avoid duplicate entries.
			if (drive === 0x80 || drive === 0x81) continue;
			const disk = this.disks.get(drive);
			if (!disk || !disk.blockDevice.exportDirtySectors) continue;
			const sectors = disk.blockDevice.exportDirtySectors();
			if (sectors.length > 0) {
				extraDiskDirtySectors.push({
					drive,
					sectors: sectors.map((e) => ({ lba: e.lba, data: new Uint8Array(e.data) })),
				});
			}
		}
		return {
			lastDiskStatus: this.lastDiskStatus & 0xFF,
			currentVbeMode: this.currentVbeMode & 0xFFFF,
			consoleOutput: this.consoleOutput,
			mouse: {
				...this.mouse,
				pressCount: [...this.mouse.pressCount] as [number, number, number],
				releaseCount: [...this.mouse.releaseCount] as [number, number, number],
				lastPressX: [...this.mouse.lastPressX] as [number, number, number],
				lastPressY: [...this.mouse.lastPressY] as [number, number, number],
				lastReleaseX: [...this.mouse.lastReleaseX] as [number, number, number],
				lastReleaseY: [...this.mouse.lastReleaseY] as [number, number, number],
			},
			ps2HandlerSeg: this.ps2HandlerSeg & 0xFFFF,
			ps2HandlerOff: this.ps2HandlerOff & 0xFFFF,
			ps2PacketSize: this.ps2PacketSize,
			ps2PacketBuf: [...this.ps2PacketBuf],
			extraDiskDirtySectors,
		};
	}

	importState(state: ReturnType<PcBios['exportState']>): void {
		this.lastDiskStatus = state.lastDiskStatus & 0xFF;
		this.currentVbeMode = state.currentVbeMode & 0xFFFF;
		this.consoleOutput = state.consoleOutput ?? '';
		this.ps2HandlerSeg = (state.ps2HandlerSeg ?? 0) & 0xFFFF;
		this.ps2HandlerOff = (state.ps2HandlerOff ?? 0) & 0xFFFF;
		this.ps2PacketSize = Math.max(1, Math.min(8, state.ps2PacketSize ?? 3));
		this.ps2PacketBuf = Array.isArray(state.ps2PacketBuf) ? [...state.ps2PacketBuf] : [];
		// Refresh INT 74h ROM stub on restore so snapshots saved before the EOI-ordering fix
		// read 0x64/0x60 before sending PIC EOI (required by Win9x VMOUSE.VXD V86 I/O traps).
		this.installInt74RomStub();
		if (state.mouse) {
			const m = this.mouse;
			const s = state.mouse;
			m.x = s.x ?? 0;
			m.y = s.y ?? 0;
			m.buttons = s.buttons ?? 0;
			m.minX = s.minX ?? 0;
			m.maxX = s.maxX ?? 639;
			m.minY = s.minY ?? 0;
			m.maxY = s.maxY ?? 199;
			m.cursorVisible = s.cursorVisible ?? 0;
			m.mickeyX = s.mickeyX ?? 0;
			m.mickeyY = s.mickeyY ?? 0;
			m.userMask = s.userMask ?? 0;
			m.userSeg = s.userSeg ?? 0;
			m.userOff = s.userOff ?? 0;
			for (let i = 0; i < 3; i++) {
				m.pressCount[i] = s.pressCount?.[i] ?? 0;
				m.releaseCount[i] = s.releaseCount?.[i] ?? 0;
				m.lastPressX[i] = s.lastPressX?.[i] ?? 0;
				m.lastPressY[i] = s.lastPressY?.[i] ?? 0;
				m.lastReleaseX[i] = s.lastReleaseX?.[i] ?? 0;
				m.lastReleaseY[i] = s.lastReleaseY?.[i] ?? 0;
			}
		}
		if (state.extraDiskDirtySectors) {
			for (const entry of state.extraDiskDirtySectors) {
				const disk = this.disks.get(entry.drive);
				if (!disk) continue;
				disk.blockDevice.clearDirtySectors?.();
				if (disk.blockDevice.importDirtySectors) {
					disk.blockDevice.importDirtySectors(entry.sectors);
				} else if (!disk.readOnly && disk.blockDevice.writeSectors) {
					for (const sec of entry.sectors) {
						disk.blockDevice.writeSectors(sec.lba, sec.data);
					}
				}
			}
		}
	}
}
