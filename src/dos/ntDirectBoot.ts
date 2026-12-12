// TypeScript Direct NT Kernel Boot Loader (JS NTLDR / winload.exe bypass).
// Loads ntoskrnl.exe, hal.dll, kdcom.dll, bootvid.dll, SYSTEM hive, NLS tables,
// and Start=0 boot drivers directly into guest KSEG0 RAM, resolves PE relocations
// and kernel/HAL imports, builds 32-bit recursive page tables + GDT + KPCR +
// LOADER_PARAMETER_BLOCK, and transfers control straight to KiSystemStartup
// with zero 16-bit BIOS/MBR/VBR/NTLDR/BOOTMGR/INT 13h execution.

import { parsePeImage, rvaToFileOffset } from '../nt/pe';
import { parseRegfHive } from '../nt/regfParser';
import type { VibeDosMachine } from './vibeDos';

export const KSEG0_BASE = 0x80000000;
export const KPCR_VA = 0xffdff000;
export const PTE_BASE = 0xc0000000;
export const PAGE_SIZE = 0x1000;

export const KGDT_R0_CODE = 0x08;
export const KGDT_R0_DATA = 0x10;
export const KGDT_R3_CODE = 0x18;
export const KGDT_R3_DATA = 0x20;
export const KGDT_TSS = 0x28;
export const KGDT_R0_PCR = 0x30;
export const KGDT_R3_TEB = 0x38;

// NT TYPE_OF_MEMORY values for MEMORY_ALLOCATION_DESCRIPTOR
export const LoaderFree = 2;
export const LoaderFirmwarePermanent = 6;
export const LoaderOsloaderHeap = 7;
export const LoaderSystemCode = 9;
export const LoaderHalCode = 10;
export const LoaderBootDriver = 11;
export const LoaderRegistryData = 16;
export const LoaderMemoryData = 17;
export const LoaderNlsData = 18;

export interface NtDirectBootModuleInput {
	name: string;
	fullDllPath: string;
	bytes: Uint8Array;
	memoryType?: number;
}

export interface NtDirectBootDriverSpec {
	serviceName: string;
	imagePath: string;
	group: string;
	tag: number;
	registryPath: string;
}

export interface NtDirectBootConfig {
	majorVersion?: number;
	minorVersion?: number;
	arcBootDevice?: string;
	arcHalDevice?: string;
	ntBootPath?: string;
	ntHalPath?: string;
	loadOptions?: string;
	kernel: NtDirectBootModuleInput;
	hal: NtDirectBootModuleInput;
	extraModules?: NtDirectBootModuleInput[];
	systemHive?: Uint8Array;
	ansiCodePage?: Uint8Array;
	oemCodePage?: Uint8Array;
	unicodeCaseTable?: Uint8Array;
}

export interface LoadedKernelModule {
	name: string;
	fullDllPath: string;
	physBase: number;
	vaBase: number;
	sizeOfImage: number;
	entryPointVa: number;
	checkSum: number;
	timeDateStamp: number;
	exports: Map<string, number>;
	exportsByOrdinal: Map<number, number>;
	ldrEntryVa: number;
}

export interface NtDirectBootResult {
	entryPointVa: number;
	lpbVa: number;
	pageDirPhys: number;
	gdtBaseVa: number;
	kpcrPhys: number;
	stackTopVa: number;
	modules: LoadedKernelModule[];
	bootDrivers: NtDirectBootDriverSpec[];
	totalAllocatedPhys: number;
	elapsedMs: number;
}

function alignUp(value: number, alignment: number): number {
	const mask = alignment - 1;
	return ((value + mask) & ~mask) >>> 0;
}

class GuestKsegAllocator {
	private cursor: number;
	readonly limit: number;
	readonly ram: Uint8Array;
	readonly view: DataView;

	constructor(ram: Uint8Array, startPhys: number, limitPhys?: number) {
		this.ram = ram;
		this.view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
		this.cursor = alignUp(startPhys, PAGE_SIZE);
		this.limit = Math.min(ram.byteLength, limitPhys ?? ram.byteLength);
	}

	get currentPhys(): number {
		return this.cursor;
	}

	alloc(size: number, alignment = 16): { phys: number; va: number } {
		const phys = alignUp(this.cursor, alignment);
		const end = phys + size;
		if (end > this.limit) {
			throw new Error(`NtDirectBootLoader OOM: need ${size} bytes at 0x${phys.toString(16)}, limit 0x${this.limit.toString(16)}`);
		}
		this.ram.fill(0, phys, end);
		this.cursor = end;
		return { phys, va: (KSEG0_BASE + phys) >>> 0 };
	}

	allocPages(byteLength: number): { phys: number; va: number; pageCount: number } {
		const aligned = alignUp(Math.max(PAGE_SIZE, byteLength), PAGE_SIZE);
		const slot = this.alloc(aligned, PAGE_SIZE);
		return { ...slot, pageCount: aligned >>> 12 };
	}

	writeU8(phys: number, value: number): void {
		this.ram[phys] = value & 0xff;
	}

	writeU16(phys: number, value: number): void {
		this.view.setUint16(phys, value & 0xffff, true);
	}

	writeU32(phys: number, value: number): void {
		this.view.setUint32(phys, value >>> 0, true);
	}

	writeAsciiZ(text: string): { phys: number; va: number } {
		const slot = this.alloc(text.length + 1, 4);
		for (let i = 0; i < text.length; i++) {
			this.ram[slot.phys + i] = text.charCodeAt(i) & 0xff;
		}
		this.ram[slot.phys + text.length] = 0;
		return slot;
	}

	writeUnicodeBuffer(text: string): { phys: number; va: number; lengthBytes: number; maxLengthBytes: number } {
		const lengthBytes = text.length * 2;
		const maxLengthBytes = lengthBytes + 2;
		const slot = this.alloc(maxLengthBytes, 4);
		for (let i = 0; i < text.length; i++) {
			this.view.setUint16(slot.phys + i * 2, text.charCodeAt(i), true);
		}
		this.view.setUint16(slot.phys + lengthBytes, 0, true);
		return { ...slot, lengthBytes, maxLengthBytes };
	}

	writeUnicodeStringAt(phys: number, text: string): void {
		const buf = this.writeUnicodeBuffer(text);
		this.writeU16(phys, buf.lengthBytes);
		this.writeU16(phys + 2, buf.maxLengthBytes);
		this.writeU32(phys + 4, buf.va);
	}
}

function readCString(ram: Uint8Array, offset: number, maxLen = 256): string {
	let out = '';
	const limit = Math.min(ram.byteLength, offset + maxLen);
	for (let i = offset; i < limit; i++) {
		const b = ram[i];
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out;
}

// Parse SYSTEM hive to discover all Start=0 (SERVICE_BOOT_START) drivers sorted by GroupOrder + Tag.
export function discoverBootStartDrivers(systemHiveBytes: Uint8Array): NtDirectBootDriverSpec[] {
	const hive = parseRegfHive(systemHiveBytes);
	const root = hive.root;

	const findChild = (node: typeof root, name: string) => {
		const low = name.toLowerCase();
		return node.subkeys.find((k) => k.name.toLowerCase() === low) ?? null;
	};
	const findVal = (node: typeof root, name: string) => {
		const low = name.toLowerCase();
		return node.values.find((v) => v.name.toLowerCase() === low) ?? null;
	};

	let currentSet = 1;
	const selectKey = findChild(root, 'Select');
	if (selectKey) {
		const curVal = findVal(selectKey, 'Current');
		if (curVal && curVal.value.type === 4 && curVal.value.data >= 1 && curVal.value.data <= 999) {
			currentSet = curVal.value.data as number;
		}
	}

	const csName = `ControlSet${String(currentSet).padStart(3, '0')}`;
	const csKey = findChild(root, csName) ?? findChild(root, 'ControlSet001');
	if (!csKey) return [];

	const groupOrder = new Map<string, number>();
	const controlKey = findChild(csKey, 'Control');
	const sgoKey = controlKey ? findChild(controlKey, 'ServiceGroupOrder') : null;
	const listVal = sgoKey ? findVal(sgoKey, 'List') : null;
	if (listVal && 'data' in listVal.value && Array.isArray(listVal.value.data)) {
		(listVal.value.data as string[]).forEach((g, idx) => {
			if (typeof g === 'string' && g.length > 0) {
				groupOrder.set(g.toLowerCase(), idx);
			}
		});
	}

	const servicesKey = findChild(csKey, 'Services');
	if (!servicesKey) return [];

	const drivers: NtDirectBootDriverSpec[] = [];
	for (const svc of servicesKey.subkeys) {
		const startVal = findVal(svc, 'Start');
		if (!startVal || startVal.value.type !== 4 || startVal.value.data !== 0) continue; // REG_DWORD, SERVICE_BOOT_START // 0 = SERVICE_BOOT_START
		const imageVal = findVal(svc, 'ImagePath');
		const groupVal = findVal(svc, 'Group');
		const tagVal = findVal(svc, 'Tag');
		const imagePath =
			imageVal && imageVal.value.type === 1 && typeof imageVal.value.data === 'string' && imageVal.value.data.length > 0
				? imageVal.value.data
				: `System32\\Drivers\\${svc.name}.sys`;
		const group = groupVal && 'data' in groupVal.value && typeof groupVal.value.data === 'string' ? groupVal.value.data : '';
		const tag = tagVal && 'data' in tagVal.value && typeof tagVal.value.data === 'number' ? (tagVal.value.data as number) >>> 0 : 0xffffffff;
		drivers.push({
			serviceName: svc.name,
			imagePath,
			group,
			tag,
			registryPath: `\\Registry\\Machine\\System\\CurrentControlSet\\Services\\${svc.name}`,
		});
	}

	drivers.sort((a, b) => {
		const ga = groupOrder.get(a.group.toLowerCase()) ?? 9999;
		const gb = groupOrder.get(b.group.toLowerCase()) ?? 9999;
		if (ga !== gb) return ga - gb;
		if (a.tag !== b.tag) return a.tag - b.tag;
		return a.serviceName.localeCompare(b.serviceName);
	});

	return drivers;
}

function mapPeIntoGuestKseg0(
	alloc: GuestKsegAllocator,
	mod: NtDirectBootModuleInput
): LoadedKernelModule {
	const info = parsePeImage(mod.bytes);
	const sizeOfImage = alignUp(info.sizeOfImage, PAGE_SIZE);
	const slot = alloc.allocPages(sizeOfImage);
	const { phys: physBase, va: vaBase } = slot;

	// Copy PE headers
	const hdrLen = Math.min(info.sizeOfHeaders, mod.bytes.byteLength, sizeOfImage);
	alloc.ram.set(mod.bytes.subarray(0, hdrLen), physBase);

	// Copy sections
	for (const sec of info.sections) {
		if (sec.sizeOfRawData > 0 && sec.pointerToRawData > 0 && sec.pointerToRawData < mod.bytes.byteLength) {
			const maxDest = Math.max(0, sizeOfImage - sec.virtualAddress);
			const copyLen = Math.min(
				sec.sizeOfRawData,
				mod.bytes.byteLength - sec.pointerToRawData,
				sec.virtualSize > 0 ? Math.min(sec.virtualSize, maxDest) : maxDest
			);
			if (copyLen > 0) {
				alloc.ram.set(
					mod.bytes.subarray(sec.pointerToRawData, sec.pointerToRawData + copyLen),
					physBase + sec.virtualAddress
				);
			}
		}
	}

	// Apply base relocations (IMAGE_DIRECTORY_ENTRY_BASERELOC = 5)
	const preferredBase = Number(info.imageBase) >>> 0;
	const delta = (vaBase - preferredBase) | 0;
	const relocDir = info.dataDirectories[5];
	if (delta !== 0 && relocDir && relocDir.virtualAddress > 0 && relocDir.size > 0) {
		let relOff = relocDir.virtualAddress;
		const relEnd = relOff + relocDir.size;
		while (relOff + 8 <= relEnd && relOff + 8 <= sizeOfImage) {
			const pageRva = alloc.view.getUint32(physBase + relOff, true);
			const blockSize = alloc.view.getUint32(physBase + relOff + 4, true);
			if (blockSize < 8) break;
			const count = (blockSize - 8) >>> 1;
			for (let i = 0; i < count; i++) {
				const entry = alloc.view.getUint16(physBase + relOff + 8 + i * 2, true);
				const type = entry >>> 12;
				const off = entry & 0x0fff;
				const target = physBase + pageRva + off;
				if (type === 3 && target + 4 <= physBase + sizeOfImage) {
					// IMAGE_REL_BASED_HIGHLOW
					const orig = alloc.view.getUint32(target, true);
					alloc.view.setUint32(target, (orig + delta) >>> 0, true);
				}
			}
			relOff += blockSize;
		}
	}

	// Parse export directory (IMAGE_DIRECTORY_ENTRY_EXPORT = 0)
	const exports = new Map<string, number>();
	const exportsByOrdinal = new Map<number, number>();
	const expDir = info.dataDirectories[0];
	if (expDir && expDir.virtualAddress > 0 && expDir.size >= 40 && expDir.virtualAddress + 40 <= sizeOfImage) {
		const expPhys = physBase + expDir.virtualAddress;
		const ordinalBase = alloc.view.getUint32(expPhys + 16, true);
		const numFuncs = alloc.view.getUint32(expPhys + 20, true);
		const numNames = alloc.view.getUint32(expPhys + 24, true);
		const addrFuncsRva = alloc.view.getUint32(expPhys + 28, true);
		const addrNamesRva = alloc.view.getUint32(expPhys + 32, true);
		const addrOrdsRva = alloc.view.getUint32(expPhys + 36, true);

		for (let i = 0; i < numFuncs; i++) {
			const rvaOff = physBase + addrFuncsRva + i * 4;
			if (rvaOff + 4 > physBase + sizeOfImage) break;
			const fnRva = alloc.view.getUint32(rvaOff, true);
			if (fnRva > 0) {
				exportsByOrdinal.set(ordinalBase + i, (vaBase + fnRva) >>> 0);
			}
		}
		for (let i = 0; i < numNames; i++) {
			const nameRvaOff = physBase + addrNamesRva + i * 4;
			const ordOff = physBase + addrOrdsRva + i * 2;
			if (nameRvaOff + 4 > physBase + sizeOfImage || ordOff + 2 > physBase + sizeOfImage) break;
			const nameRva = alloc.view.getUint32(nameRvaOff, true);
			const ordIdx = alloc.view.getUint16(ordOff, true);
			const fnAddr = exportsByOrdinal.get(ordinalBase + ordIdx);
			if (fnAddr !== undefined && nameRva < sizeOfImage) {
				const sym = readCString(alloc.ram, physBase + nameRva, 128);
				if (sym) exports.set(sym, fnAddr);
			}
		}
	}

	// Read PE TimeDateStamp & CheckSum from header
	const peOff = new DataView(mod.bytes.buffer, mod.bytes.byteOffset, mod.bytes.byteLength).getUint32(0x3c, true);
	const timeDateStamp =
		peOff + 12 <= mod.bytes.byteLength
			? new DataView(mod.bytes.buffer, mod.bytes.byteOffset, mod.bytes.byteLength).getUint32(peOff + 8, true)
			: 0;
	const checkSum =
		peOff + 92 <= mod.bytes.byteLength
			? new DataView(mod.bytes.buffer, mod.bytes.byteOffset, mod.bytes.byteLength).getUint32(peOff + 88, true)
			: 0;

	return {
		name: mod.name,
		fullDllPath: mod.fullDllPath,
		physBase,
		vaBase,
		sizeOfImage,
		entryPointVa: (vaBase + info.entryPointRva) >>> 0,
		checkSum,
		timeDateStamp,
		exports,
		exportsByOrdinal,
		ldrEntryVa: 0,
	};
}

function resolveKernelImports(alloc: GuestKsegAllocator, modules: LoadedKernelModule[]): void {
	const byName = new Map<string, LoadedKernelModule>();
	for (const m of modules) {
		byName.set(m.name.toLowerCase(), m);
	}
	// Alias hal.dll <-> halacpi.dll / halapic.dll / halmacpi.dll
	const halMod = modules.find((m) => m.name.toLowerCase().startsWith('hal'));
	if (halMod) byName.set('hal.dll', halMod);

	for (const mod of modules) {
		const peOff = alloc.view.getUint32(mod.physBase + 0x3c, true);
		const impRva = alloc.view.getUint32(mod.physBase + peOff + 24 + 96 + 8, true); // Dir[1] = IMPORT
		const impSize = alloc.view.getUint32(mod.physBase + peOff + 24 + 96 + 12, true);
		if (!impRva || !impSize || impRva + 20 > mod.sizeOfImage) continue;

		let descOff = mod.physBase + impRva;
		const descEnd = mod.physBase + Math.min(mod.sizeOfImage, impRva + impSize);
		while (descOff + 20 <= descEnd) {
			const origFirstThunk = alloc.view.getUint32(descOff, true);
			const nameRva = alloc.view.getUint32(descOff + 12, true);
			const firstThunk = alloc.view.getUint32(descOff + 16, true);
			if (!origFirstThunk && !nameRva && !firstThunk) break;

			const dllName = readCString(alloc.ram, mod.physBase + nameRva, 128).toLowerCase();
			const targetMod = byName.get(dllName);
			if (targetMod && firstThunk > 0 && firstThunk < mod.sizeOfImage) {
				let iltOff = mod.physBase + (origFirstThunk || firstThunk);
				let iatOff = mod.physBase + firstThunk;
				while (iltOff + 4 <= mod.physBase + mod.sizeOfImage && iatOff + 4 <= mod.physBase + mod.sizeOfImage) {
					const entry = alloc.view.getUint32(iltOff, true);
					if (entry === 0) break;
					let resolved: number | undefined;
					if ((entry & 0x80000000) !== 0) {
						resolved = targetMod.exportsByOrdinal.get(entry & 0xffff);
					} else if (entry + 2 < mod.sizeOfImage) {
						const sym = readCString(alloc.ram, mod.physBase + entry + 2, 128);
						resolved = targetMod.exports.get(sym);
					}
					if (resolved !== undefined) {
						alloc.view.setUint32(iatOff, resolved >>> 0, true);
					}
					iltOff += 4;
					iatOff += 4;
				}
			}
			descOff += 20;
		}
	}
}

function initListHead(alloc: GuestKsegAllocator, headPhys: number, headVa: number): void {
	alloc.writeU32(headPhys, headVa);
	alloc.writeU32(headPhys + 4, headVa);
}

function appendListEntry(
	alloc: GuestKsegAllocator,
	headPhys: number,
	headVa: number,
	entryPhys: number,
	entryVa: number
): void {
	const oldBlinkVa = alloc.view.getUint32(headPhys + 4, true);
	const oldBlinkPhys = (oldBlinkVa - KSEG0_BASE) >>> 0;
	alloc.writeU32(entryPhys, headVa); // entry->Flink = head
	alloc.writeU32(entryPhys + 4, oldBlinkVa); // entry->Blink = oldBlink
	alloc.writeU32(oldBlinkPhys, entryVa); // oldBlink->Flink = entry
	alloc.writeU32(headPhys + 4, entryVa); // head->Blink = entry
}

function writeGdtDescriptor(
	alloc: GuestKsegAllocator,
	gdtPhys: number,
	selector: number,
	base: number,
	limit: number,
	access: number,
	gran: number
): void {
	const off = gdtPhys + (selector & ~7);
	alloc.writeU16(off, limit & 0xffff);
	alloc.writeU16(off + 2, base & 0xffff);
	alloc.writeU8(off + 4, (base >>> 16) & 0xff);
	alloc.writeU8(off + 5, access & 0xff);
	alloc.writeU8(off + 6, ((limit >>> 16) & 0x0f) | (gran & 0xf0));
	alloc.writeU8(off + 7, (base >>> 24) & 0xff);
}

// Build 32-bit identity + KSEG0 (0x80000000) + recursive PTE (0xC0000000) + KPCR (0xFFDFF000) page tables.
function buildNt32PageTables(
	alloc: GuestKsegAllocator,
	mapBytes: number,
	kpcrPhys: number
): number {
	const pd = alloc.allocPages(PAGE_SIZE);
	const totalPages = Math.min(mapBytes >>> 12, 0x10000); // up to 256 MiB direct map
	const ptCount = Math.ceil(totalPages / 1024);

	for (let pdi = 0; pdi < ptCount; pdi++) {
		const pt = alloc.allocPages(PAGE_SIZE);
		const pdeVal = (pt.phys | 0x03) >>> 0; // Present | Writable
		// Identity map [0x00000000..] and KSEG0 [0x80000000..]
		alloc.writeU32(pd.phys + pdi * 4, pdeVal);
		alloc.writeU32(pd.phys + (0x200 + pdi) * 4, pdeVal);
		for (let pti = 0; pti < 1024; pti++) {
			const pageIdx = pdi * 1024 + pti;
			if (pageIdx >= totalPages) break;
			alloc.writeU32(pt.phys + pti * 4, ((pageIdx << 12) | 0x03) >>> 0);
		}
	}

	// Recursive page directory mapping at 0xC0000000 (PDE index 0x300)
	alloc.writeU32(pd.phys + 0x300 * 4, (pd.phys | 0x03) >>> 0);

	// Map KPCR at 0xFFDFF000 (PDE 0x3FF, PTE 0x1FF)
	const highPt = alloc.allocPages(PAGE_SIZE);
	alloc.writeU32(pd.phys + 0x3ff * 4, (highPt.phys | 0x03) >>> 0);
	alloc.writeU32(highPt.phys + 0x1ff * 4, (kpcrPhys | 0x03) >>> 0);

	return pd.phys;
}

// Execute Direct NT Kernel Boot into VibeDosMachine (NT 5.1 / 32-bit KSEG0 path).
export function bootNtKernelDirect(
	machine: VibeDosMachine,
	config: NtDirectBootConfig
): NtDirectBootResult {
	const t0 = performance.now();
	const ram = machine.memory.ram;
	const alloc = new GuestKsegAllocator(ram, 0x00400000); // Start kernel allocation at 4 MiB (0x80400000)

	// 1. Map kernel, HAL, and any extra boot modules into KSEG0
	const moduleInputs: NtDirectBootModuleInput[] = [
		config.kernel,
		config.hal,
		...(config.extraModules ?? []),
	];
	const modules = moduleInputs.map((m) => mapPeIntoGuestKseg0(alloc, m));
	resolveKernelImports(alloc, modules);

	// 2. Map SYSTEM registry hive and discover Start=0 boot drivers
	let registryVa = 0;
	let registryLen = 0;
	let bootDrivers: NtDirectBootDriverSpec[] = [];
	if (config.systemHive && config.systemHive.byteLength > 0) {
		const hiveSlot = alloc.allocPages(config.systemHive.byteLength);
		ram.set(config.systemHive, hiveSlot.phys);
		registryVa = hiveSlot.va;
		registryLen = config.systemHive.byteLength;
		try {
			bootDrivers = discoverBootStartDrivers(config.systemHive);
		} catch {
			bootDrivers = [];
		}
	}

	// 3. Map NLS tables if provided
	const nlsBlock = alloc.alloc(16, 16);
	const mapOptBlob = (blob?: Uint8Array): number => {
		if (!blob || blob.byteLength === 0) return 0;
		const slot = alloc.allocPages(blob.byteLength);
		ram.set(blob, slot.phys);
		return slot.va;
	};
	alloc.writeU32(nlsBlock.phys + 0, mapOptBlob(config.ansiCodePage));
	alloc.writeU32(nlsBlock.phys + 4, mapOptBlob(config.oemCodePage));
	alloc.writeU32(nlsBlock.phys + 8, mapOptBlob(config.unicodeCaseTable));

	// 4. Allocate LOADER_PARAMETER_BLOCK (0x90 bytes) & LOADER_PARAMETER_EXTENSION (0x70 bytes)
	const lpb = alloc.alloc(0x90, 16);
	const ext = alloc.alloc(0x70, 16);
	const arcDisk = alloc.alloc(16, 16);

	initListHead(alloc, lpb.phys + 0x00, (lpb.va + 0x00) >>> 0); // LoadOrderListHead
	initListHead(alloc, lpb.phys + 0x08, (lpb.va + 0x08) >>> 0); // MemoryDescriptorListHead
	initListHead(alloc, lpb.phys + 0x10, (lpb.va + 0x10) >>> 0); // BootDriverListHead
	initListHead(alloc, arcDisk.phys + 0x00, arcDisk.va);

	// Populate KLDR_DATA_TABLE_ENTRY (0x54 bytes) for each loaded module
	for (const mod of modules) {
		const ldr = alloc.alloc(0x54, 16);
		mod.ldrEntryVa = ldr.va;
		appendListEntry(alloc, lpb.phys + 0x00, lpb.va, ldr.phys, ldr.va);
		alloc.writeU32(ldr.phys + 0x18, mod.vaBase); // DllBase
		alloc.writeU32(ldr.phys + 0x1c, mod.entryPointVa); // EntryPoint
		alloc.writeU32(ldr.phys + 0x20, mod.sizeOfImage); // SizeOfImage
		alloc.writeUnicodeStringAt(ldr.phys + 0x24, mod.fullDllPath); // FullDllName
		alloc.writeUnicodeStringAt(ldr.phys + 0x2c, mod.name); // BaseDllName
		alloc.writeU32(ldr.phys + 0x34, 0x00004000); // Flags = LDRP_ENTRY_PROCESSED
		alloc.writeU16(ldr.phys + 0x38, 1); // LoadCount
		alloc.writeU32(ldr.phys + 0x40, mod.checkSum);
		alloc.writeU32(ldr.phys + 0x44, mod.timeDateStamp);
	}

	// Populate MEMORY_ALLOCATION_DESCRIPTOR nodes (0x14 bytes each)
	const addMemDesc = (type: number, basePage: number, pageCount: number): void => {
		if (pageCount <= 0) return;
		const desc = alloc.alloc(0x14, 16);
		appendListEntry(alloc, lpb.phys + 0x08, (lpb.va + 0x08) >>> 0, desc.phys, desc.va);
		alloc.writeU32(desc.phys + 0x08, type);
		alloc.writeU32(desc.phys + 0x0c, basePage >>> 0);
		alloc.writeU32(desc.phys + 0x10, pageCount >>> 0);
	};
	addMemDesc(LoaderFirmwarePermanent, 0x000, 0x0a0); // Low 640K / BIOS
	addMemDesc(LoaderFirmwarePermanent, 0x0a0, 0x060); // VGA / ROM 0xA0000-0xFFFFF
	addMemDesc(LoaderFree, 0x100, 0x300); // 1 MiB - 4 MiB free
	for (let i = 0; i < modules.length; i++) {
		const m = modules[i];
		const mType = i === 0 ? LoaderSystemCode : i === 1 ? LoaderHalCode : LoaderBootDriver;
		addMemDesc(mType, m.physBase >>> 12, m.sizeOfImage >>> 12);
	}
	if (registryLen > 0) {
		addMemDesc(LoaderRegistryData, ((registryVa - KSEG0_BASE) >>> 12), alignUp(registryLen, PAGE_SIZE) >>> 12);
	}

	// Populate KernelStack, Prcb, Process, Thread, Registry, Arc strings, Extension
	const kernelStack = alloc.allocPages(0x4000); // 16 KiB initial kernel stack
	const stackTopVa = (kernelStack.va + 0x4000 - 16) >>> 0;
	const kpcr = alloc.allocPages(PAGE_SIZE);
	const kprcb = alloc.allocPages(PAGE_SIZE);
	const idleProcess = alloc.alloc(0x300, 16);
	const idleThread = alloc.alloc(0x300, 16);

	// Minimal KPCR self-pointer at FS:[0x1C] and KPRCB at FS:[0x20]
	alloc.writeU32(kpcr.phys + 0x1c, KPCR_VA);
	alloc.writeU32(kpcr.phys + 0x20, kprcb.va);

	const arcBoot = alloc.writeAsciiZ(config.arcBootDevice ?? 'multi(0)disk(0)rdisk(0)partition(1)');
	const arcHal = alloc.writeAsciiZ(config.arcHalDevice ?? 'multi(0)disk(0)rdisk(0)partition(1)');
	const ntBoot = alloc.writeAsciiZ(config.ntBootPath ?? '\\WINDOWS\\');
	const ntHal = alloc.writeAsciiZ(config.ntHalPath ?? '\\WINDOWS\\');
	const loadOpts = alloc.writeAsciiZ(config.loadOptions ?? '/NOEXECUTE=OPTIN /FASTDETECT /NOGUIBOOT');

	alloc.writeU32(lpb.phys + 0x18, stackTopVa); // KernelStack
	alloc.writeU32(lpb.phys + 0x1c, kprcb.va); // Prcb
	alloc.writeU32(lpb.phys + 0x20, idleProcess.va); // Process
	alloc.writeU32(lpb.phys + 0x24, idleThread.va); // Thread
	alloc.writeU32(lpb.phys + 0x28, registryLen); // RegistryLength
	alloc.writeU32(lpb.phys + 0x2c, registryVa); // RegistryBase
	alloc.writeU32(lpb.phys + 0x34, arcBoot.va); // ArcBootDeviceName
	alloc.writeU32(lpb.phys + 0x38, arcHal.va); // ArcHalDeviceName
	alloc.writeU32(lpb.phys + 0x3c, ntBoot.va); // NtBootPathName
	alloc.writeU32(lpb.phys + 0x40, ntHal.va); // NtHalPathName
	alloc.writeU32(lpb.phys + 0x44, loadOpts.va); // LoadOptions
	alloc.writeU32(lpb.phys + 0x48, nlsBlock.va); // NlsData
	alloc.writeU32(lpb.phys + 0x4c, arcDisk.va); // ArcDiskInformation
	alloc.writeU32(lpb.phys + 0x58, ext.va); // Extension

	// LOADER_PARAMETER_EXTENSION (NT 5.1)
	alloc.writeU32(ext.phys + 0x00, 0x70); // Size
	alloc.writeU32(ext.phys + 0x04, config.majorVersion ?? 5);
	alloc.writeU32(ext.phys + 0x08, config.minorVersion ?? 1);

	// 5. Build GDT + TSS + Page Tables
	const gdt = alloc.allocPages(PAGE_SIZE);
	const tss = alloc.alloc(0x68, 16);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R0_CODE, 0x00000000, 0xfffff, 0x9a, 0xc0);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R0_DATA, 0x00000000, 0xfffff, 0x92, 0xc0);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R3_CODE, 0x00000000, 0xfffff, 0xfa, 0xc0);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R3_DATA, 0x00000000, 0xfffff, 0xf2, 0xc0);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_TSS, tss.va, 0x67, 0x89, 0x00);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R0_PCR, KPCR_VA, 0x0fff, 0x92, 0x40);
	writeGdtDescriptor(alloc, gdt.phys, KGDT_R3_TEB, 0x7ffde000, 0x0fff, 0xf2, 0x40);

	// Reserve remaining RAM above allocator as LoaderFree
	const usedEndPage = alignUp(alloc.currentPhys, PAGE_SIZE) >>> 12;
	const totalRamPages = ram.byteLength >>> 12;
	if (totalRamPages > usedEndPage + 4) {
		addMemDesc(LoaderFree, usedEndPage + 4, totalRamPages - (usedEndPage + 4));
	}

	const pageDirPhys = buildNt32PageTables(alloc, ram.byteLength, kpcr.phys);

	// 6. Program Cpu16 directly into 32-bit protected mode + paging at ntoskrnl!KiSystemStartup(lpbVa)
	machine.memory.a20Enabled = true;
	const cpu = machine.cpu;
	cpu.mmu.setCr3(pageDirPhys >>> 0);
	cpu.cr0 = 0x80010033 >>> 0; // PG | WP | NE | ET | MP | PE
	cpu.mmu.flushTlb(true);
	cpu.gdtr = { base: gdt.va, limit: 0x3ff };
	cpu.idtr = { base: 0, limit: 0x7ff };

	// Push LoaderBlock pointer onto initial kernel stack (stdcall / cdecl KiSystemStartup(PLOADER_PARAMETER_BLOCK))
	const spPhys = (stackTopVa - KSEG0_BASE) >>> 0;
	alloc.writeU32(spPhys, 0x00000000); // return address
	alloc.writeU32(spPhys + 4, lpb.va); // arg0 = PLOADER_PARAMETER_BLOCK

	const makeSeg = (selector: number, base: number, limit: number, access: number, gran: number) => ({
		selector,
		base: base >>> 0,
		limit: limit >>> 0,
		access,
		granularity: gran,
		is32: true,
		dpl: (access >>> 5) & 3,
		present: (access & 0x80) !== 0,
		type: access & 0x1f,
	});
	cpu.setSegmentCache(1, makeSeg(KGDT_R0_CODE, 0, 0xffffffff, 0x9a, 0xc0)); // CS
	cpu.setSegmentCache(3, makeSeg(KGDT_R0_DATA, 0, 0xffffffff, 0x92, 0xc0)); // DS
	cpu.setSegmentCache(0, makeSeg(KGDT_R0_DATA, 0, 0xffffffff, 0x92, 0xc0)); // ES
	cpu.setSegmentCache(2, makeSeg(KGDT_R0_DATA, 0, 0xffffffff, 0x92, 0xc0)); // SS
	cpu.setSegmentCache(4, makeSeg(KGDT_R0_PCR, KPCR_VA, 0x00000fff, 0x92, 0x40)); // FS
	cpu.setSegmentCache(5, makeSeg(KGDT_R0_DATA, 0, 0xffffffff, 0x92, 0xc0)); // GS

	cpu.esp = stackTopVa >>> 0;
	cpu.ebp = 0;
	cpu.eip = modules[0].entryPointVa >>> 0;
	cpu.flags = 0x00000002; // IF=0 (interrupts disabled at KiSystemStartup entry)
	cpu.halted = false;

	return {
		entryPointVa: modules[0].entryPointVa,
		lpbVa: lpb.va,
		pageDirPhys,
		gdtBaseVa: gdt.va,
		kpcrPhys: kpcr.phys,
		stackTopVa,
		modules,
		bootDrivers,
		totalAllocatedPhys: alloc.currentPhys,
		elapsedMs: performance.now() - t0,
	};
}

// =========================================================================
// 64-bit Modern Windows Direct Kernel Boot (Win7 / Win8.1 / Win10 / Win11 x64)
// Direct TypeScript replacement for bootmgr + winload.efi -> KiSystemStartup(RCX = LPB).
// =========================================================================

export const KSEG0_BASE_64 = 0xfffff80000000000n;
export const KGDT64_R0_CODE = 0x10;
export const KGDT64_R0_DATA = 0x18;

export interface LoadedKernelModule64 {
	name: string;
	fullDllPath: string;
	physBase: number;
	vaBase: bigint;
	sizeOfImage: number;
	entryPointVa: bigint;
	exports: Map<string, bigint>;
	exportsByOrdinal: Map<number, bigint>;
	ldrEntryVa: bigint;
}

export interface NtDirectBoot64Result {
	entryPointVa: bigint;
	lpbVa: bigint;
	pml4Phys: number;
	gdtBaseVa: bigint;
	kpcrVa: bigint;
	stackTopVa: bigint;
	modules: LoadedKernelModule64[];
	bootDrivers: NtDirectBootDriverSpec[];
	totalAllocatedPhys: number;
	elapsedMs: number;
}

function writeU64(view: DataView, phys: number, value: bigint): void {
	view.setBigUint64(phys, value & 0xffffffffffffffffn, true);
}

function mapPe64IntoKernelVa(
	alloc: GuestKsegAllocator,
	mod: NtDirectBootModuleInput
): LoadedKernelModule64 {
	const info = parsePeImage(mod.bytes);
	if (!info.isPe32Plus) {
		throw new Error(`bootNtKernelDirect64 expected PE32+ x64 image for ${mod.name}`);
	}
	const sizeOfImage = alignUp(info.sizeOfImage, PAGE_SIZE);
	const slot = alloc.allocPages(sizeOfImage);
	const physBase = slot.phys;
	const vaBase = KSEG0_BASE_64 + BigInt(physBase);

	const hdrLen = Math.min(info.sizeOfHeaders, mod.bytes.byteLength, sizeOfImage);
	alloc.ram.set(mod.bytes.subarray(0, hdrLen), physBase);

	for (const sec of info.sections) {
		if (sec.sizeOfRawData > 0 && sec.pointerToRawData > 0 && sec.pointerToRawData < mod.bytes.byteLength) {
			const maxDest = Math.max(0, sizeOfImage - sec.virtualAddress);
			const copyLen = Math.min(
				sec.sizeOfRawData,
				mod.bytes.byteLength - sec.pointerToRawData,
				sec.virtualSize > 0 ? Math.min(sec.virtualSize, maxDest) : maxDest
			);
			if (copyLen > 0) {
				alloc.ram.set(
					mod.bytes.subarray(sec.pointerToRawData, sec.pointerToRawData + copyLen),
					physBase + sec.virtualAddress
				);
			}
		}
	}

	// Apply 64-bit relocations (IMAGE_REL_BASED_DIR64 = 10, HIGHLOW = 3)
	const delta = vaBase - info.imageBase;
	const relocDir = info.dataDirectories[5];
	if (delta !== 0n && relocDir && relocDir.virtualAddress > 0 && relocDir.size > 0) {
		let relOff = relocDir.virtualAddress;
		const relEnd = relOff + relocDir.size;
		while (relOff + 8 <= relEnd && relOff + 8 <= sizeOfImage) {
			const pageRva = alloc.view.getUint32(physBase + relOff, true);
			const blockSize = alloc.view.getUint32(physBase + relOff + 4, true);
			if (blockSize < 8) break;
			const count = (blockSize - 8) >>> 1;
			for (let i = 0; i < count; i++) {
				const entry = alloc.view.getUint16(physBase + relOff + 8 + i * 2, true);
				const type = entry >>> 12;
				const off = entry & 0x0fff;
				const target = physBase + pageRva + off;
				if (type === 10 && target + 8 <= physBase + sizeOfImage) {
					const orig = alloc.view.getBigUint64(target, true);
					writeU64(alloc.view, target, orig + delta);
				} else if (type === 3 && target + 4 <= physBase + sizeOfImage) {
					const orig = BigInt(alloc.view.getUint32(target, true));
					alloc.view.setUint32(target, Number((orig + delta) & 0xffffffffn) >>> 0, true);
				}
			}
			relOff += blockSize;
		}
	}

	// Parse PE32+ export directory
	const exports = new Map<string, bigint>();
	const exportsByOrdinal = new Map<number, bigint>();
	const expDir = info.dataDirectories[0];
	if (expDir && expDir.virtualAddress > 0 && expDir.size >= 40 && expDir.virtualAddress + 40 <= sizeOfImage) {
		const expPhys = physBase + expDir.virtualAddress;
		const ordinalBase = alloc.view.getUint32(expPhys + 16, true);
		const numFuncs = alloc.view.getUint32(expPhys + 20, true);
		const numNames = alloc.view.getUint32(expPhys + 24, true);
		const addrFuncsRva = alloc.view.getUint32(expPhys + 28, true);
		const addrNamesRva = alloc.view.getUint32(expPhys + 32, true);
		const addrOrdsRva = alloc.view.getUint32(expPhys + 36, true);

		for (let i = 0; i < numFuncs; i++) {
			const rvaOff = physBase + addrFuncsRva + i * 4;
			if (rvaOff + 4 > physBase + sizeOfImage) break;
			const fnRva = alloc.view.getUint32(rvaOff, true);
			if (fnRva > 0) exportsByOrdinal.set(ordinalBase + i, vaBase + BigInt(fnRva));
		}
		for (let i = 0; i < numNames; i++) {
			const nameRvaOff = physBase + addrNamesRva + i * 4;
			const ordOff = physBase + addrOrdsRva + i * 2;
			if (nameRvaOff + 4 > physBase + sizeOfImage || ordOff + 2 > physBase + sizeOfImage) break;
			const nameRva = alloc.view.getUint32(nameRvaOff, true);
			const ordIdx = alloc.view.getUint16(ordOff, true);
			const fnAddr = exportsByOrdinal.get(ordinalBase + ordIdx);
			if (fnAddr !== undefined && nameRva < sizeOfImage) {
				const sym = readCString(alloc.ram, physBase + nameRva, 128);
				if (sym) exports.set(sym, fnAddr);
			}
		}
	}

	return {
		name: mod.name,
		fullDllPath: mod.fullDllPath,
		physBase,
		vaBase,
		sizeOfImage,
		entryPointVa: vaBase + BigInt(info.entryPointRva),
		exports,
		exportsByOrdinal,
		ldrEntryVa: 0n,
	};
}

function resolveKernelImports64(alloc: GuestKsegAllocator, modules: LoadedKernelModule64[]): void {
	const byName = new Map<string, LoadedKernelModule64>();
	for (const m of modules) byName.set(m.name.toLowerCase(), m);
	const halMod = modules.find((m) => m.name.toLowerCase().startsWith('hal'));
	if (halMod) byName.set('hal.dll', halMod);

	for (const mod of modules) {
		const peOff = alloc.view.getUint32(mod.physBase + 0x3c, true);
		// PE32+ Optional Header data directories start at peOff + 24 + 112; Dir[1] = IMPORT (+8)
		const impRva = alloc.view.getUint32(mod.physBase + peOff + 24 + 112 + 8, true);
		const impSize = alloc.view.getUint32(mod.physBase + peOff + 24 + 112 + 12, true);
		if (!impRva || !impSize || impRva + 20 > mod.sizeOfImage) continue;

		let descOff = mod.physBase + impRva;
		const descEnd = mod.physBase + Math.min(mod.sizeOfImage, impRva + impSize);
		while (descOff + 20 <= descEnd) {
			const origFirstThunk = alloc.view.getUint32(descOff, true);
			const nameRva = alloc.view.getUint32(descOff + 12, true);
			const firstThunk = alloc.view.getUint32(descOff + 16, true);
			if (!origFirstThunk && !nameRva && !firstThunk) break;

			const dllName = readCString(alloc.ram, mod.physBase + nameRva, 128).toLowerCase();
			const targetMod = byName.get(dllName);
			if (targetMod && firstThunk > 0 && firstThunk < mod.sizeOfImage) {
				let iltOff = mod.physBase + (origFirstThunk || firstThunk);
				let iatOff = mod.physBase + firstThunk;
				while (iltOff + 8 <= mod.physBase + mod.sizeOfImage && iatOff + 8 <= mod.physBase + mod.sizeOfImage) {
					const entry = alloc.view.getBigUint64(iltOff, true);
					if (entry === 0n) break;
					let resolved: bigint | undefined;
					if ((entry & 0x8000000000000000n) !== 0n) {
						resolved = targetMod.exportsByOrdinal.get(Number(entry & 0xffffn));
					} else {
						const hintRva = Number(entry & 0xffffffffn);
						if (hintRva + 2 < mod.sizeOfImage) {
							const sym = readCString(alloc.ram, mod.physBase + hintRva + 2, 128);
							resolved = targetMod.exports.get(sym);
						}
					}
					if (resolved !== undefined) {
						writeU64(alloc.view, iatOff, resolved);
					}
					iltOff += 8;
					iatOff += 8;
				}
			}
			descOff += 20;
		}
	}
}

// Build 4-level IA-32e PML4/PDPT/PD page tables using 2 MiB large pages mapping:
// - Identity [0x00000000_00000000 .. ramBytes]
// - High canonical kernel VA [0xFFFFF800_00000000 .. +ramBytes] (PML4[496])
function buildNt64PageTables(alloc: GuestKsegAllocator, mapBytes: number): number {
	const pml4 = alloc.allocPages(PAGE_SIZE);
	const pdpt = alloc.allocPages(PAGE_SIZE);
	const pd = alloc.allocPages(PAGE_SIZE);

	const pml4Entry = BigInt(pdpt.phys) | 0x03n; // Present | Writable
	writeU64(alloc.view, pml4.phys + 0 * 8, pml4Entry); // Identity 0x00000000...
	writeU64(alloc.view, pml4.phys + 496 * 8, pml4Entry); // Kernel 0xFFFFF800_00000000...

	// Map first 1 GiB via PDPT[0] -> PD (512 x 2 MiB pages)
	writeU64(alloc.view, pdpt.phys + 0 * 8, BigInt(pd.phys) | 0x03n);
	const largePages = Math.min(512, Math.max(1, Math.ceil(mapBytes / 0x200000)));
	for (let i = 0; i < largePages; i++) {
		writeU64(alloc.view, pd.phys + i * 8, (BigInt(i) << 21n) | 0x83n); // Present | Writable | PS (2 MiB)
	}
	return pml4.phys;
}

export function bootNtKernelDirect64(
	machine: VibeDosMachine,
	config: NtDirectBootConfig
): NtDirectBoot64Result {
	const t0 = performance.now();
	const ram = machine.memory.ram;
	const alloc = new GuestKsegAllocator(ram, 0x00400000);

	const moduleInputs: NtDirectBootModuleInput[] = [
		config.kernel,
		config.hal,
		...(config.extraModules ?? []),
	];
	const modules = moduleInputs.map((m) => mapPe64IntoKernelVa(alloc, m));
	resolveKernelImports64(alloc, modules);

	let registryVa = 0n;
	let registryLen = 0;
	let bootDrivers: NtDirectBootDriverSpec[] = [];
	if (config.systemHive && config.systemHive.byteLength > 0) {
		const hiveSlot = alloc.allocPages(config.systemHive.byteLength);
		ram.set(config.systemHive, hiveSlot.phys);
		registryVa = KSEG0_BASE_64 + BigInt(hiveSlot.phys);
		registryLen = config.systemHive.byteLength;
		try {
			bootDrivers = discoverBootStartDrivers(config.systemHive);
		} catch {
			bootDrivers = [];
		}
	}

	// 64-bit LOADER_PARAMETER_BLOCK (0x120 bytes) + LOADER_PARAMETER_EXTENSION (0xC0 bytes)
	const lpb = alloc.alloc(0x120, 16);
	const lpbVa = KSEG0_BASE_64 + BigInt(lpb.phys);
	const ext = alloc.alloc(0xc0, 16);
	const extVa = KSEG0_BASE_64 + BigInt(ext.phys);

	// NT 10.0 x64 LOADER_PARAMETER_BLOCK header: OsMajorVersion (0x00), OsMinorVersion (0x04), Length (0x08)
	alloc.writeU32(lpb.phys + 0x00, config.majorVersion ?? 10);
	alloc.writeU32(lpb.phys + 0x04, config.minorVersion ?? 0);
	alloc.writeU32(lpb.phys + 0x08, 0x120);
	// RegistryLength (0x50) / RegistryBase (0x58) / Extension (0xB0)
	alloc.writeU32(lpb.phys + 0x50, registryLen);
	writeU64(alloc.view, lpb.phys + 0x58, registryVa);
	writeU64(alloc.view, lpb.phys + 0xb0, extVa);

	// Extension header
	alloc.writeU32(ext.phys + 0x00, 0xc0);
	alloc.writeU32(ext.phys + 0x04, config.majorVersion ?? 10);
	alloc.writeU32(ext.phys + 0x08, config.minorVersion ?? 0);

	// 64-bit KPCR + KPRCB + Kernel Stack (32 KiB)
	const kpcr = alloc.allocPages(PAGE_SIZE);
	const kpcrVa = KSEG0_BASE_64 + BigInt(kpcr.phys);
	const kprcb = alloc.allocPages(PAGE_SIZE);
	const kprcbVa = KSEG0_BASE_64 + BigInt(kprcb.phys);
	writeU64(alloc.view, kpcr.phys + 0x18, kpcrVa); // KPCR.Self (GS:[0x18])
	writeU64(alloc.view, kpcr.phys + 0x20, kprcbVa); // KPCR.CurrentPrcb (GS:[0x20])

	const kernelStack = alloc.allocPages(0x8000);
	const stackTopVa = KSEG0_BASE_64 + BigInt(kernelStack.phys + 0x8000 - 0x28);

	// 64-bit GDT with L=1 64-bit kernel code segment at 0x10 and data at 0x18
	const gdt = alloc.allocPages(PAGE_SIZE);
	const gdtVa = KSEG0_BASE_64 + BigInt(gdt.phys);
	writeGdtDescriptor(alloc, gdt.phys, KGDT64_R0_CODE, 0, 0xfffff, 0x9a, 0xa0); // L=1, D=0, G=1
	writeGdtDescriptor(alloc, gdt.phys, KGDT64_R0_DATA, 0, 0xfffff, 0x92, 0xc0);

	const pml4Phys = buildNt64PageTables(alloc, ram.byteLength);

	// Program Cpu16 + X64Engine directly into IA-32e 64-bit long mode
	machine.memory.a20Enabled = true;
	const cpu = machine.cpu;
	cpu.msrBank.efer = 0x0000000000000d01n; // SCE | LME | LMA | NXE
	cpu.msrBank.gsBase = kpcrVa;
	cpu.msrBank.kernelGsBase = kpcrVa;
	cpu.gdtr = { base: gdt.phys, limit: 0x3ff };
	cpu.idtr = { base: 0, limit: 0xfff };
	cpu.cr4 = 0x00000020; // PAE
	cpu.mmu.setCr3(pml4Phys >>> 0);
	cpu.cr0 = 0x80010033 >>> 0; // PG | WP | NE | ET | MP | PE (sets EFER.LMA)
	cpu.setSegmentCache(1, {
		selector: KGDT64_R0_CODE,
		base: 0,
		limit: 0xffffffff,
		access: 0x9a,
		granularity: 0xa0,
		is32: false,
		isLong: true,
		dpl: 0,
		present: true,
		type: 0x1a,
	});
	const dataSeg = {
		selector: KGDT64_R0_DATA,
		base: 0,
		limit: 0xffffffff,
		access: 0x92,
		granularity: 0xc0,
		is32: true,
		isLong: false,
		dpl: 0,
		present: true,
		type: 0x12,
	};
	cpu.setSegmentCache(0, dataSeg);
	cpu.setSegmentCache(2, dataSeg);
	cpu.setSegmentCache(3, dataSeg);
	cpu.setSegmentCache(4, dataSeg);
	cpu.setSegmentCache(5, dataSeg);

	// Enter X64Engine and install 64-bit RIP, RSP, RCX (LoaderBlock), GDTR, and GS_BASE
	cpu.halted = false;
	(cpu as unknown as { checkLongMode64Transition?: () => void }).checkLongMode64Transition?.();
	const x64 = cpu.x64;
	if (x64) {
		x64.msr.efer = 0x0000000000000d01n;
		x64.msr.gsBase = kpcrVa;
		x64.msr.kernelGsBase = kpcrVa;
		x64.cr0 = 0x80010033n;
		x64.cr3 = BigInt(pml4Phys >>> 0);
		x64.cr4 = 0x20n;
		x64.gdtr = { base: gdtVa, limit: 0x3ff };
		x64.cs = KGDT64_R0_CODE;
		x64.ds = KGDT64_R0_DATA;
		x64.es = KGDT64_R0_DATA;
		x64.ss = KGDT64_R0_DATA;
		x64.fs = KGDT64_R0_DATA;
		x64.gs = KGDT64_R0_DATA;
		x64.cpl = 0;
		x64.rip = modules[0].entryPointVa;
		x64.regs[4] = stackTopVa; // RSP
		x64.regs[1] = lpbVa; // RCX = PLOADER_PARAMETER_BLOCK
		x64.rflags = 0x2n;
		x64.halted = false;
		x64.syncMmu();
		x64.mmu.flushTlb(true);
	}

	return {
		entryPointVa: modules[0].entryPointVa,
		lpbVa,
		pml4Phys,
		gdtBaseVa: gdtVa,
		kpcrVa,
		stackTopVa,
		modules,
		bootDrivers,
		totalAllocatedPhys: alloc.currentPhys,
		elapsedMs: performance.now() - t0,
	};
}
