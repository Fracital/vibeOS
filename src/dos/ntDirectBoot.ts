// The NT boot loader, in TypeScript: does what NTLDR's OS loader does for an x86 NT kernel
// (NT 3.1 through Server 2003) without running any of its real-mode or protected-mode code.
// Lays out physical memory, maps ntoskrnl, the HAL, the boot drivers and every DLL they import
// at KSEG0, relocates and binds them, loads the SYSTEM hive, the NLS tables and the OEM HAL
// font, builds the LOADER_PARAMETER_BLOCK (load order list, memory descriptors, boot driver
// list, ARC names, hardware tree, disk signatures, the NT 5 extension), the page directory with
// the identity, KSEG0, self-map and HAL mappings, the GDT, IDT, TSS and PCR pages, and starts
// the CPU at KiSystemStartup(LoaderBlock) in flat 32-bit protected mode with paging on.

import type { VibeDosMachine } from './vibeDos';
import { loadSegmentDescriptor } from './pmode';
import type { BootDriverEntry } from './ntBootHive';
import { buildArcDiskInformation, buildConfigurationTree, type BiosDiskInfo } from './ntDetect';

export const KSEG0_BASE = 0x80000000;
export const KIP0PCRADDRESS = 0xffdff000;
export const KI_USER_SHARED_DATA = 0xffdf0000;
const PAGE = 0x1000;
const LOW_LIMIT_PAGE = 0x9f;
const IDENTITY_LIMIT_PAGE = 0x1000;

// TYPE_OF_MEMORY
const LoaderFree = 2;
const LoaderFirmwareTemporary = 5;
const LoaderFirmwarePermanent = 6;
const LoaderOsloaderHeap = 7;
const LoaderSystemCode = 9;
const LoaderHalCode = 10;
const LoaderBootDriver = 11;
const LoaderStartupPcrPage = 17;
const LoaderRegistryData = 19;
const LoaderMemoryData = 20;
const LoaderNlsData = 21;
const LoaderSpecialMemory = 22;

const KGDT_R0_CODE = 0x08;
const KGDT_R0_DATA = 0x10;
const KGDT_TSS = 0x28;
const KGDT_R0_PCR = 0x30;

// KLDR_DATA_TABLE_ENTRY.Flags
const LDRP_ENTRY_PROCESSED = 0x4000;
const LDRP_DRIVER_DEPENDENT_DLL = 0x4000000;

export interface NtLoaderFile {
	// name the module is known by (BaseDllName)
	name: string;
	// FullDllName as the loader reports it
	fullPath: string;
	bytes: Uint8Array;
}

export interface NtBootDriverInput {
	entry: BootDriverEntry;
	file: NtLoaderFile;
}

export interface NtLoaderConfig {
	ntMajor: number;
	ntMinor: number;
	arcBootDevice: string;
	arcHalDevice: string;
	// "\WINNT\" style path of the system root on the boot partition
	ntBootPath: string;
	ntHalPath: string;
	loadOptions: string;
	kernel: NtLoaderFile;
	hal: NtLoaderFile;
	bootDrivers: NtBootDriverInput[];
	// finds a DLL an image imports (kdcom.dll, SCSIPORT.SYS); null fails the boot
	resolveImport(name: string, importerIsDriver: boolean): NtLoaderFile | null;
	systemHive: Uint8Array;
	ansiCodePage: Uint8Array;
	oemCodePage: Uint8Array;
	unicodeCaseTable: Uint8Array;
	oemFont: Uint8Array | null;
	infFile: Uint8Array | null;
	driverDatabase: Uint8Array | null;
	disks: BiosDiskInfo[];
	fastDetect: boolean;
	// PAE paging for ntkrnlpa.exe (/PAE, or /NOEXECUTE on XP SP2 and later)
	pae?: boolean;
}

export interface LoadedImage {
	name: string;
	fullPath: string;
	physBase: number;
	vaBase: number;
	sizeOfImage: number;
	entryVa: number;
	checkSum: number;
	exports: Map<string, number>;
	exportsByOrdinal: Map<number, number>;
	exportDir: { rva: number; size: number };
	imports: string[];
	importers: Set<string>;
	ldrEntryVa: number;
	memoryType: number;
}

export interface NtDirectBootResult {
	entryPointVa: number;
	lpbVa: number;
	pageDirPhys: number;
	modules: LoadedImage[];
	bootDrivers: string[];
	highestPage: number;
	elapsedMs: number;
}

interface Pe32Info {
	imageBase: number;
	entryRva: number;
	sizeOfImage: number;
	sizeOfHeaders: number;
	checkSum: number;
	dirs: Array<{ rva: number; size: number }>;
	sections: Array<{ va: number; vsize: number; raw: number; rawSize: number }>;
}

function alignUp(v: number, a: number): number {
	return Math.ceil(v / a) * a;
}

function parsePe32(bytes: Uint8Array, name: string): Pe32Info {
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 0x40 || v.getUint16(0, true) !== 0x5a4d) throw new Error(`${name} is not an MZ image`);
	const pe = v.getUint32(0x3c, true);
	if (pe + 0xf8 > bytes.byteLength || v.getUint32(pe, true) !== 0x4550) throw new Error(`${name} has no PE header`);
	if (v.getUint16(pe + 4, true) !== 0x14c) throw new Error(`${name} is not an i386 image`);
	const nsec = v.getUint16(pe + 6, true);
	const optSize = v.getUint16(pe + 20, true);
	const opt = pe + 24;
	if (v.getUint16(opt, true) !== 0x10b) throw new Error(`${name} is not PE32`);
	const ndirs = Math.min(16, v.getUint32(opt + 92, true));
	const dirs: Array<{ rva: number; size: number }> = [];
	for (let i = 0; i < 16; i++) {
		dirs.push(i < ndirs ? { rva: v.getUint32(opt + 96 + i * 8, true), size: v.getUint32(opt + 100 + i * 8, true) } : { rva: 0, size: 0 });
	}
	const sections: Pe32Info['sections'] = [];
	const sec0 = opt + optSize;
	for (let i = 0; i < nsec; i++) {
		const s = sec0 + i * 40;
		sections.push({ vsize: v.getUint32(s + 8, true), va: v.getUint32(s + 12, true), rawSize: v.getUint32(s + 16, true), raw: v.getUint32(s + 20, true) });
	}
	return {
		imageBase: v.getUint32(opt + 28, true),
		entryRva: v.getUint32(opt + 16, true),
		sizeOfImage: v.getUint32(opt + 56, true),
		sizeOfHeaders: v.getUint32(opt + 60, true),
		checkSum: v.getUint32(opt + 64, true),
		dirs,
		sections,
	};
}

// operating system version an image was linked for (ntoskrnl names the NT release)
export function peOsVersion(bytes: Uint8Array): { major: number; minor: number } | null {
	try {
		const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const opt = v.getUint32(0x3c, true) + 24;
		return { major: v.getUint16(opt + 40, true), minor: v.getUint16(opt + 42, true) };
	} catch {
		return null;
	}
}

// physical page bookkeeping: one memory type per page, 0 while unassigned
class PhysicalLayout {
	readonly types: Uint8Array;
	readonly usable: Uint8Array;
	readonly pages: number;

	constructor(ramBytes: number, ebda: number) {
		this.pages = Math.floor(ramBytes / PAGE);
		this.types = new Uint8Array(this.pages);
		this.usable = new Uint8Array(this.pages);
		const ebdaPage = Math.floor(ebda / PAGE);
		for (let p = 0; p < this.pages; p++) this.usable[p] = (p < ebdaPage || p >= 0x100) && p < 0xe0000 ? 1 : 0;
		this.types[0] = LoaderFirmwarePermanent;
	}

	isFree(page: number, count: number): boolean {
		if (page < 0 || page + count > this.pages) return false;
		for (let p = page; p < page + count; p++) if (!this.usable[p] || this.types[p] !== 0) return false;
		return true;
	}

	take(page: number, count: number, type: number): number {
		for (let p = page; p < page + count; p++) this.types[p] = type;
		return page;
	}

	alloc(count: number, type: number, minPage: number, maxPage: number): number {
		for (let p = minPage; p + count <= maxPage; p++) {
			if (this.isFree(p, count)) return this.take(p, count, type);
		}
		throw new Error(`no ${count} free pages between 0x${minPage.toString(16)} and 0x${maxPage.toString(16)}`);
	}

	highestUsed(): number {
		for (let p = Math.min(this.pages, IDENTITY_LIMIT_PAGE) - 1; p > 0; p--) {
			const t = this.types[p];
			if (t !== 0 && t !== LoaderFree) return p;
		}
		return 0;
	}
}

class LoaderHeap {
	private cur = 0;
	private end = 0;
	constructor(
		private readonly layout: PhysicalLayout,
		private readonly ram: Uint8Array
	) {}

	alloc(size: number, align = 8): { phys: number; va: number } {
		let at = alignUp(this.cur, align);
		if (this.end === 0 || at + size > this.end) {
			const pages = Math.max(16, Math.ceil(size / PAGE));
			const page = this.layout.alloc(pages, LoaderOsloaderHeap, 1, LOW_LIMIT_PAGE);
			this.cur = page * PAGE;
			this.end = this.cur + pages * PAGE;
			at = this.cur;
		}
		this.cur = at + size;
		this.ram.fill(0, at, at + size);
		return { phys: at, va: (KSEG0_BASE + at) >>> 0 };
	}

	get remaining(): number {
		return this.end - this.cur;
	}
}

export function bootNtKernelDirect(machine: VibeDosMachine, cfg: NtLoaderConfig): NtDirectBootResult {
	const t0 = performance.now();
	const ram = machine.memory.ram;
	const view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	const nt5 = cfg.ntMajor >= 5;
	// XP's memory manager: it reclaims the identity map above the loader's highest page and
	// reads LoaderPagesSpanned from the larger extension; NT 4 and 2000 keep the 16 MB identity map
	const xpMm = cfg.ntMajor > 5 || (cfg.ntMajor === 5 && cfg.ntMinor >= 1);
	const ebdaSeg = ram[0x40e] | (ram[0x40f] << 8);
	const layout = new PhysicalLayout(Math.min(machine.memory.ramSize, 0xe0000000), ebdaSeg > 0 ? ebdaSeg << 4 : 0x9fc00);
	const heap = new LoaderHeap(layout, ram);
	const u32 = (phys: number, v: number) => view.setUint32(phys, v >>> 0, true);
	const u16 = (phys: number, v: number) => view.setUint16(phys, v & 0xffff, true);
	const kseg = (phys: number) => (KSEG0_BASE + phys) >>> 0;
	const physOf = (va: number) => (va - KSEG0_BASE) >>> 0;

	const asciiZ = (s: string) => {
		const a = heap.alloc(s.length + 1, 1);
		for (let i = 0; i < s.length; i++) ram[a.phys + i] = s.charCodeAt(i) & 0xff;
		return a.va;
	};
	const unicodeString = (at: number, s: string, lengthBytes = s.length * 2, maxBytes = lengthBytes + 2) => {
		const b = heap.alloc(Math.max(maxBytes, s.length * 2 + 2), 2);
		for (let i = 0; i < s.length; i++) view.setUint16(b.phys + i * 2, s.charCodeAt(i), true);
		u16(at, lengthBytes);
		u16(at + 2, maxBytes);
		u32(at + 4, b.va);
	};
	const listInit = (phys: number) => {
		u32(phys, kseg(phys));
		u32(phys + 4, kseg(phys));
	};
	const listAppend = (headPhys: number, entryPhys: number) => {
		const tail = view.getUint32(headPhys + 4, true);
		u32(entryPhys, kseg(headPhys));
		u32(entryPhys + 4, tail);
		u32(physOf(tail), kseg(entryPhys));
		u32(headPhys + 4, kseg(entryPhys));
	};

	// 1. images: the kernel and HAL at their preferred physical address when it is free, every
	// other image, the hive and the NLS tables above 1 MB
	const images: LoadedImage[] = [];
	const byName = new Map<string, LoadedImage>();
	const loadImage = (file: NtLoaderFile, type: number): LoadedImage => {
		const info = parsePe32(file.bytes, file.name);
		const pages = Math.ceil(alignUp(info.sizeOfImage, PAGE) / PAGE);
		const preferred = Math.floor(((info.imageBase & 0x7fffffff) >>> 0) / PAGE);
		const page =
			(type === LoaderSystemCode || type === LoaderHalCode) && preferred > 0 && layout.isFree(preferred, pages)
				? layout.take(preferred, pages, type)
				: layout.alloc(pages, type, 0x100, IDENTITY_LIMIT_PAGE);
		const phys = page * PAGE;
		const va = kseg(phys);
		ram.fill(0, phys, phys + pages * PAGE);
		ram.set(file.bytes.subarray(0, Math.min(info.sizeOfHeaders, file.bytes.byteLength)), phys);
		for (const s of info.sections) {
			const len = Math.min(s.rawSize, s.vsize > 0 ? s.vsize : s.rawSize, Math.max(0, file.bytes.byteLength - s.raw));
			if (len > 0 && s.raw > 0 && s.va + len <= pages * PAGE) ram.set(file.bytes.subarray(s.raw, s.raw + len), phys + s.va);
		}
		const delta = (va - info.imageBase) | 0;
		const reloc = info.dirs[5];
		if (delta !== 0 && reloc.rva > 0 && reloc.size > 0) {
			let off = reloc.rva;
			const end = reloc.rva + reloc.size;
			while (off + 8 <= end) {
				const pageRva = view.getUint32(phys + off, true);
				const blockSize = view.getUint32(phys + off + 4, true);
				if (blockSize < 8) break;
				for (let i = 0; i < (blockSize - 8) >>> 1; i++) {
					const e = view.getUint16(phys + off + 8 + i * 2, true);
					const at = phys + pageRva + (e & 0xfff);
					const kind = e >>> 12;
					if (kind === 3) u32(at, view.getUint32(at, true) + delta);
					else if (kind === 2) u16(at, view.getUint16(at, true) + delta);
					else if (kind === 1) u16(at, view.getUint16(at, true) + (delta >>> 16) + ((delta & 0x8000) ? 1 : 0));
				}
				off += blockSize;
			}
		}
		const exports = new Map<string, number>();
		const exportsByOrdinal = new Map<number, number>();
		const ed = info.dirs[0];
		if (ed.rva > 0 && ed.size >= 40) {
			const e = phys + ed.rva;
			const base = view.getUint32(e + 16, true);
			const nfun = view.getUint32(e + 20, true);
			const nnames = view.getUint32(e + 24, true);
			const funs = phys + view.getUint32(e + 28, true);
			const names = phys + view.getUint32(e + 32, true);
			const ords = phys + view.getUint32(e + 36, true);
			for (let i = 0; i < nfun; i++) {
				const rva = view.getUint32(funs + i * 4, true);
				if (rva) exportsByOrdinal.set(base + i, rva);
			}
			for (let i = 0; i < nnames; i++) {
				let n = '';
				for (let p = phys + view.getUint32(names + i * 4, true); ram[p] !== 0 && n.length < 256; p++) n += String.fromCharCode(ram[p]);
				const rva = exportsByOrdinal.get(base + view.getUint16(ords + i * 2, true));
				if (rva !== undefined) exports.set(n, rva);
			}
		}
		const imports: string[] = [];
		const id = info.dirs[1];
		if (id.rva > 0) {
			for (let d = phys + id.rva; d + 20 <= phys + pages * PAGE; d += 20) {
				const nameRva = view.getUint32(d + 12, true);
				if (nameRva === 0) break;
				let n = '';
				for (let p = phys + nameRva; ram[p] !== 0 && n.length < 64; p++) n += String.fromCharCode(ram[p]);
				imports.push(n);
			}
		}
		const img: LoadedImage = {
			name: file.name,
			fullPath: file.fullPath,
			physBase: phys,
			vaBase: va,
			sizeOfImage: info.sizeOfImage,
			entryVa: (va + info.entryRva) >>> 0,
			checkSum: info.checkSum,
			exports,
			exportsByOrdinal,
			exportDir: ed,
			imports,
			importers: new Set(),
			ldrEntryVa: 0,
			memoryType: type,
		};
		images.push(img);
		byName.set(file.name.toLowerCase(), img);
		return img;
	};
	// pulls in every DLL an image imports that is not loaded yet, right after the image
	const loadImports = (img: LoadedImage, isDriver: boolean) => {
		for (const dll of img.imports) {
			const key = dll.toLowerCase();
			if (byName.has(key)) continue;
			const file = cfg.resolveImport(dll, isDriver);
			if (!file) throw new Error(`${img.name} imports ${dll}, which is not on the boot partition`);
			const dep = loadImage(file, img.memoryType === LoaderSystemCode || img.memoryType === LoaderHalCode ? LoaderSystemCode : LoaderBootDriver);
			byName.set(key, dep);
			loadImports(dep, isDriver);
		}
	};

	const kernel = loadImage(cfg.kernel, LoaderSystemCode);
	byName.set('ntoskrnl.exe', kernel);
	const hal = loadImage(cfg.hal, LoaderHalCode);
	byName.set('hal.dll', hal);
	// the debugger transport DLL comes right after the HAL, under its own lower-case name, as
	// the loader loads it on its own before it binds the kernel
	const kd = kernel.imports.find((n) => n.toLowerCase() === 'kdcom.dll');
	if (kd) {
		const file = cfg.resolveImport('kdcom.dll', false);
		if (file) byName.set('kdcom.dll', loadImage({ ...file, name: 'kdcom.dll' }, LoaderSystemCode));
	}
	loadImports(kernel, false);
	loadImports(hal, false);
	const bootDriverImages: Array<{ entry: BootDriverEntry; img: LoadedImage }> = [];
	for (const d of cfg.bootDrivers) {
		const key = d.file.name.toLowerCase();
		const img = byName.get(key) ?? loadImage(d.file, LoaderBootDriver);
		loadImports(img, true);
		bootDriverImages.push({ entry: d.entry, img });
	}

	// 2. bind every import table now that all images are placed (the kernel and HAL import each other)
	const resolveExport = (target: LoadedImage, nameOrOrd: string | number, depth = 0): number | undefined => {
		const rva = typeof nameOrOrd === 'number' ? target.exportsByOrdinal.get(nameOrOrd) : target.exports.get(nameOrOrd);
		if (rva === undefined) return undefined;
		if (rva >= target.exportDir.rva && rva < target.exportDir.rva + target.exportDir.size && depth < 4) {
			let fwd = '';
			for (let p = target.physBase + rva; ram[p] !== 0 && fwd.length < 128; p++) fwd += String.fromCharCode(ram[p]);
			const dot = fwd.indexOf('.');
			const mod = byName.get(`${fwd.slice(0, dot)}.dll`.toLowerCase()) ?? byName.get(fwd.slice(0, dot).toLowerCase()) ?? (fwd.slice(0, dot).toLowerCase() === 'ntoskrnl' ? kernel : undefined);
			if (!mod) return undefined;
			const sym = fwd.slice(dot + 1);
			return resolveExport(mod, sym.startsWith('#') ? Number(sym.slice(1)) : sym, depth + 1);
		}
		return (target.vaBase + rva) >>> 0;
	};
	for (const img of images) {
		const info = parsePe32(ram.subarray(img.physBase, img.physBase + Math.max(PAGE, alignUp(img.sizeOfImage, PAGE))), img.name);
		const id = info.dirs[1];
		if (id.rva === 0) continue;
		for (let d = img.physBase + id.rva; ; d += 20) {
			const ilt = view.getUint32(d, true);
			const nameRva = view.getUint32(d + 12, true);
			const iat = view.getUint32(d + 16, true);
			if (nameRva === 0) break;
			let dll = '';
			for (let p = img.physBase + nameRva; ram[p] !== 0 && dll.length < 64; p++) dll += String.fromCharCode(ram[p]);
			const target = byName.get(dll.toLowerCase());
			if (!target) throw new Error(`${img.name} imports ${dll}, which is not loaded`);
			if (target !== img) target.importers.add(img.name.toLowerCase());
			for (let i = 0; ; i++) {
				const thunk = view.getUint32(img.physBase + (ilt || iat) + i * 4, true);
				if (thunk === 0) break;
				let sym: string | number;
				if (thunk & 0x80000000) sym = thunk & 0xffff;
				else {
					sym = '';
					for (let p = img.physBase + thunk + 2; ram[p] !== 0 && sym.length < 256; p++) sym += String.fromCharCode(ram[p]);
				}
				const addr = resolveExport(target, sym);
				if (addr === undefined) throw new Error(`${img.name}: ${dll}!${sym} is not exported`);
				u32(img.physBase + iat + i * 4, addr);
			}
		}
	}

	// 3. data the kernel reads from the loader: SYSTEM hive, NLS tables, OEM font, NT 5 extras
	const placeBlob = (bytes: Uint8Array, type: number, minPage = 0x100) => {
		const pages = Math.max(1, Math.ceil(bytes.byteLength / PAGE));
		const page = layout.alloc(pages, type, minPage, IDENTITY_LIMIT_PAGE);
		ram.fill(0, page * PAGE, (page + pages) * PAGE);
		ram.set(bytes, page * PAGE);
		return kseg(page * PAGE);
	};
	const hiveVa = placeBlob(cfg.systemHive, LoaderRegistryData);
	const nlsSizes = [cfg.ansiCodePage, cfg.oemCodePage, cfg.unicodeCaseTable].map((b) => alignUp(b.byteLength, PAGE));
	const nlsPage = layout.alloc((nlsSizes[0] + nlsSizes[1] + nlsSizes[2]) / PAGE, LoaderNlsData, 0x100, IDENTITY_LIMIT_PAGE);
	const nlsVa = [0, nlsSizes[0], nlsSizes[0] + nlsSizes[1]].map((o) => kseg(nlsPage * PAGE + o));
	ram.set(cfg.ansiCodePage, physOf(nlsVa[0]));
	ram.set(cfg.oemCodePage, physOf(nlsVa[1]));
	ram.set(cfg.unicodeCaseTable, physOf(nlsVa[2]));
	const infVa = nt5 && cfg.infFile ? placeBlob(cfg.infFile, LoaderRegistryData, 1) : 0;
	const drvDbVa = nt5 && cfg.driverDatabase ? placeBlob(cfg.driverDatabase, LoaderRegistryData, 1) : 0;

	// 4. processor pages: PCR and USER_SHARED_DATA (mapped high by the HAL page table), TSS, GDT
	// with the IDT behind it in the same page, the loader stack the kernel starts on
	const pcrPage = layout.alloc(2, xpMm ? LoaderMemoryData : LoaderStartupPcrPage, 1, LOW_LIMIT_PAGE);
	ram.fill(0, pcrPage * PAGE, (pcrPage + 2) * PAGE);
	// the kernel's KTSS carries the 8 KB I/O permission map past the hardware TSS, and
	// KiInitializeTSS2 fills all of it in place
	const tssPage = layout.alloc(3, LoaderMemoryData, 1, LOW_LIMIT_PAGE);
	ram.fill(0, tssPage * PAGE, (tssPage + 3) * PAGE);
	const gdtPage = layout.alloc(1, LoaderMemoryData, 1, LOW_LIMIT_PAGE);
	ram.fill(0, gdtPage * PAGE, (gdtPage + 1) * PAGE);
	const stackPage = layout.alloc(2, LoaderFirmwareTemporary, 1, LOW_LIMIT_PAGE);
	const gdtPhys = gdtPage * PAGE;
	const idtPhys = gdtPhys + 0x400;
	const gdt = (sel: number, base: number, limit: number, access: number, gran: number) => {
		const o = gdtPhys + sel;
		u16(o, limit & 0xffff);
		u16(o + 2, base & 0xffff);
		ram[o + 4] = (base >>> 16) & 0xff;
		ram[o + 5] = access;
		ram[o + 6] = ((limit >>> 16) & 0x0f) | (gran << 4);
		ram[o + 7] = (base >>> 24) & 0xff;
	};
	gdt(0x08, 0, 0xfffff, 0x9a, 0xc);
	gdt(0x10, 0, 0xfffff, 0x92, 0xc);
	gdt(0x18, 0, 0xfffff, 0xfa, 0xc);
	gdt(0x20, 0, 0xfffff, 0xf2, 0xc);
	gdt(KGDT_TSS, kseg(tssPage * PAGE), 0x77, 0x89, 0);
	gdt(KGDT_R0_PCR, KIP0PCRADDRESS, 1, 0x92, 0xc);
	gdt(0x38, 0, 0xfff, 0xf3, 0x4);
	// VDM tile (BIOS data area) used by V86 BIOS calls; the double fault and NMI TSS slots the
	// kernel fills in; the text-mode video and GDT alias selectors the HAL expects
	gdt(0x40, 0x400, 0xffff, 0xf2, 0);
	gdt(0x50, 0, 0x6f, 0x89, 0);
	gdt(0x58, 0, 0x6f, 0x89, 0);
	gdt(0x68, 0xb8000, 0x3fff, 0x92, 0);
	gdt(0x70, 0xffff7000, 0x3ff, 0x92, 0);

	// 5. LOADER_PARAMETER_BLOCK and its lists
	const lpb = heap.alloc(nt5 ? 0x68 + 0x40 : 0x68, 16);
	const lp = lpb.phys;
	listInit(lp + 0x00);
	listInit(lp + 0x08);
	listInit(lp + 0x10);
	for (const img of images) {
		const e = heap.alloc(0x50, 8);
		img.ldrEntryVa = e.va;
		listAppend(lp, e.phys);
		u32(e.phys + 0x18, img.vaBase);
		u32(e.phys + 0x1c, img.entryVa);
		u32(e.phys + 0x20, img.sizeOfImage);
		unicodeString(e.phys + 0x24, img.fullPath);
		unicodeString(e.phys + 0x2c, img === kernel ? 'ntoskrnl.exe' : img === hal ? 'hal.dll' : img.name);
		const dependent = nt5 && [...img.importers].some((n) => n !== kernel.name.toLowerCase() && n !== 'ntoskrnl.exe');
		u32(e.phys + 0x34, LDRP_ENTRY_PROCESSED | (dependent ? LDRP_DRIVER_DEPENDENT_DLL : 0));
		u16(e.phys + 0x38, 1 + img.importers.size);
		u32(e.phys + 0x40, img.checkSum);
	}
	for (const { entry, img } of bootDriverImages) {
		const e = heap.alloc(0x1c, 8);
		listAppend(lp + 0x10, e.phys);
		unicodeString(e.phys + 0x08, entry.filePath, entry.filePathBytes, entry.filePathBytes);
		unicodeString(e.phys + 0x10, entry.registryPath);
		u32(e.phys + 0x18, img.ldrEntryVa);
	}
	u32(lp + 0x28, cfg.systemHive.byteLength);
	u32(lp + 0x2c, hiveVa);
	const detectHeap = { alloc: (size: number, align = 4) => heap.alloc(size, align), view, ram };
	u32(lp + 0x30, buildConfigurationTree(machine, detectHeap, cfg.disks, { ntMajor: cfg.ntMajor, ntMinor: cfg.ntMinor, fastDetect: cfg.fastDetect }));
	u32(lp + 0x34, asciiZ(cfg.arcBootDevice));
	u32(lp + 0x38, asciiZ(cfg.arcHalDevice));
	u32(lp + 0x3c, asciiZ(cfg.ntBootPath));
	u32(lp + 0x40, asciiZ(cfg.ntHalPath));
	u32(lp + 0x44, asciiZ(cfg.loadOptions));
	const nls = heap.alloc(12, 4);
	u32(nls.phys, nlsVa[0]);
	u32(nls.phys + 4, nlsVa[1]);
	u32(nls.phys + 8, nlsVa[2]);
	u32(lp + 0x48, nls.va);
	u32(lp + 0x4c, buildArcDiskInformation(detectHeap, cfg.disks, cfg.ntMajor));
	if (cfg.oemFont) {
		const f = heap.alloc(cfg.oemFont.byteLength, 16);
		ram.set(cfg.oemFont, f.phys);
		u32(lp + 0x50, f.va);
	}

	// 6. page tables, sized now that every page the kernel keeps is placed
	let highest = layout.highestUsed();
	// a page table maps 4 MB, or 2 MB with PAE (512 eight-byte entries)
	const ptSpan = cfg.pae ? 512 : 1024;
	const identPdes = xpMm ? Math.ceil((highest + 1) / ptSpan) : Math.ceil(Math.min(layout.pages, IDENTITY_LIMIT_PAGE) / ptSpan);
	const pdPage = layout.alloc(cfg.pae ? 5 : 1, LoaderMemoryData, 1, LOW_LIMIT_PAGE);
	const halPtPage = layout.alloc(cfg.pae ? 2 : 1, LoaderMemoryData, 1, LOW_LIMIT_PAGE);
	const identPt: number[] = [];
	const ksegPt: number[] = [];
	for (let i = 0; i < identPdes; i++) {
		identPt.push(layout.alloc(1, LoaderFirmwareTemporary, 1, LOW_LIMIT_PAGE));
		ksegPt.push(layout.alloc(1, LoaderMemoryData, 1, LOW_LIMIT_PAGE));
	}
	if (nt5) {
		const ext = lp + 0x68;
		u32(ext + 0x00, xpMm ? 0x40 : 0x28);
		// PROFILE_PARAMETER_BLOCK: no docking station detected, docking state unknown
		u16(ext + 0x04, 2);
		u16(ext + 0x08, 3);
		u32(ext + 0x14, cfg.ntMajor);
		u32(ext + 0x18, cfg.ntMinor);
		u32(ext + 0x1c, infVa);
		u32(ext + 0x20, infVa ? cfg.infFile!.byteLength : 0);
		u32(ext + 0x34, drvDbVa);
		u32(ext + 0x38, drvDbVa ? cfg.driverDatabase!.byteLength : 0);
		u32(lp + 0x58, kseg(ext));
	}

	// memory descriptors cover RAM and the reserved ranges below 4 GB; reserve heap room first
	// so writing them cannot change the layout they describe
	const describe = (): Array<{ type: number; base: number; count: number }> => {
		const runs: Array<{ type: number; base: number; count: number }> = [];
		const typeAt = (p: number) => {
			const t = layout.types[p];
			if (t !== 0) return t;
			// before XP the loader hands memory above 16 MB over as firmware temporary: the
			// memory manager builds its PFN database from free memory it can reach through KSEG0
			// and takes the rest once phase 0 is done
			if (layout.usable[p]) return !xpMm && p >= IDENTITY_LIMIT_PAGE ? LoaderFirmwareTemporary : LoaderFree;
			return cfg.ntMajor >= 4 ? LoaderSpecialMemory : LoaderFirmwarePermanent;
		};
		for (let p = 0; p < layout.pages; p++) {
			const t = typeAt(p);
			const last = runs[runs.length - 1];
			if (last && last.type === t && last.base + last.count === p) last.count++;
			else runs.push({ type: t, base: p, count: 1 });
		}
		if (machine.memory.ramSize < 0xe0000000) {
			runs.push({ type: cfg.ntMajor >= 4 ? LoaderSpecialMemory : LoaderFirmwarePermanent, base: 0xe0000, count: 0x20000 });
		}
		return runs;
	};
	let runs = describe();
	if (heap.remaining < (runs.length + 8) * 0x18) {
		heap.alloc((runs.length + 8) * 0x18, 8);
		runs = describe();
	}
	for (const r of runs) {
		const d = heap.alloc(0x14, 8);
		listAppend(lp + 0x08, d.phys);
		u32(d.phys + 0x08, r.type);
		u32(d.phys + 0x0c, r.base);
		u32(d.phys + 0x10, r.count);
	}
	highest = layout.highestUsed();
	if (xpMm) u32(lp + 0x68 + 0x28, highest + 2);

	const pd = pdPage * PAGE;
	const halPt = halPtPage * PAGE;
	const keptAtKseg0 = (t: number) => t !== 0 && t !== LoaderFree && t !== LoaderFirmwareTemporary && t !== LoaderFirmwarePermanent;
	if (!cfg.pae) {
		ram.fill(0, pd, pd + PAGE);
		for (let i = 0; i < identPdes; i++) {
			const ip = identPt[i] * PAGE;
			const kp = ksegPt[i] * PAGE;
			ram.fill(0, ip, ip + PAGE);
			ram.fill(0, kp, kp + PAGE);
			u32(pd + i * 4, ip | 0x23);
			u32(pd + (0x200 + i) * 4, kp | 0x23);
			for (let j = 0; j < 1024; j++) {
				const p = i * 1024 + j;
				if (p === 0 || p >= layout.pages) continue;
				u32(ip + j * 4, (p * PAGE) | 0x03);
				if (keptAtKseg0(layout.types[p])) u32(kp + j * 4, (p * PAGE) | 0x63);
			}
		}
		u32(pd + 0x300 * 4, pd | 0x03);
		ram.fill(0, halPt, halPt + PAGE);
		u32(pd + 0x3ff * 4, halPt | 0x23);
		u32(halPt + ((KI_USER_SHARED_DATA - 0xffc00000) >>> 12) * 4, ((pcrPage + 1) * PAGE) | 0x63);
		u32(halPt + ((KIP0PCRADDRESS - 0xffc00000) >>> 12) * 4, (pcrPage * PAGE) | 0x63);
	} else {
		// PAE: the page directory pointer table in the first page, one page directory per GB
		// behind it; the four directories map themselves at 0xC0000000 (PDE_BASE 0xC0600000)
		ram.fill(0, pd, pd + 5 * PAGE);
		const dir = (gb: number) => pd + (gb + 1) * PAGE;
		for (let gb = 0; gb < 4; gb++) {
			u32(pd + gb * 8, dir(gb) | 0x01);
			u32(dir(3) + gb * 8, dir(gb) | 0x03);
		}
		for (let i = 0; i < identPdes; i++) {
			const ip = identPt[i] * PAGE;
			const kp = ksegPt[i] * PAGE;
			ram.fill(0, ip, ip + PAGE);
			ram.fill(0, kp, kp + PAGE);
			u32(dir(0) + i * 8, ip | 0x23);
			u32(dir(2) + i * 8, kp | 0x23);
			for (let j = 0; j < 512; j++) {
				const p = i * 512 + j;
				if (p === 0 || p >= layout.pages) continue;
				u32(ip + j * 8, (p * PAGE) | 0x03);
				if (keptAtKseg0(layout.types[p])) u32(kp + j * 8, (p * PAGE) | 0x63);
			}
		}
		ram.fill(0, halPt, halPt + 2 * PAGE);
		u32(dir(3) + 0x1fe * 8, halPt | 0x23);
		u32(dir(3) + 0x1ff * 8, (halPt + PAGE) | 0x23);
		u32(halPt + ((KI_USER_SHARED_DATA - 0xffc00000) >>> 12) * 8, ((pcrPage + 1) * PAGE) | 0x63);
		u32(halPt + ((KIP0PCRADDRESS - 0xffc00000) >>> 12) * 8, (pcrPage * PAGE) | 0x63);
	}

	// 7. the CPU as NTLDR leaves it: flat ring 0, paging on, interrupts off, FS on the PCR,
	// the loader block pointer as the only argument on the stack
	const cpu = machine.cpu;
	machine.memory.a20Enabled = true;
	cpu.cr4 = cfg.pae ? 0x20 : 0;
	cpu.mmu.setCr3(pd);
	cpu.cr0 = 0x80000011;
	cpu.mmu.flushTlb(true);
	cpu.gdtr = { base: kseg(gdtPhys), limit: 0x3ff };
	cpu.idtr = { base: kseg(idtPhys), limit: 0x7ff };
	cpu.cpl = 0;
	const desc = cpu.getDescriptorMemory();
	const load = (idx: number, sel: number) => cpu.setSegmentCache(idx, loadSegmentDescriptor(desc, sel, cpu.gdtr, cpu.ldtr));
	load(1, KGDT_R0_CODE);
	load(0, KGDT_R0_DATA);
	load(2, KGDT_R0_DATA);
	load(3, KGDT_R0_DATA);
	load(4, KGDT_R0_PCR);
	load(5, 0);
	// KiSystemStartup finds its TSS through the task register (str), so it must already hold
	// KGDT_TSS, marked busy as ltr leaves it
	ram[gdtPhys + KGDT_TSS + 5] = 0x8b;
	cpu.tr = { selector: KGDT_TSS, base: kseg(tssPage * PAGE), limit: 0x77, access: 0x8b, type: 0x0b, present: true, is32: true };
	cpu.ldtr = { selector: 0, base: 0, limit: 0, access: 0, type: 0, present: false, is32: false };
	const sp = (stackPage + 2) * PAGE - 0x40;
	u32(sp, 0);
	u32(sp + 4, lpb.va);
	cpu.esp = sp;
	cpu.ebp = 0;
	cpu.eax = 0;
	cpu.ebx = 0;
	cpu.ecx = 0;
	cpu.edx = 0;
	cpu.esi = 0;
	cpu.edi = 0;
	cpu.eflags = 0x46;
	cpu.eip = kernel.entryVa;
	cpu.halted = false;
	cpu.terminated = false;

	return {
		entryPointVa: kernel.entryVa,
		lpbVa: lpb.va,
		pageDirPhys: pd,
		modules: images,
		bootDrivers: bootDriverImages.map((d) => d.entry.serviceName),
		highestPage: highest,
		elapsedMs: performance.now() - t0,
	};
}
