// Side-effect-free guest page walker, PE export/import parser and Windows kernel module
// discovery over guest RAM. Used by the guest kernel HLE layer (guestKernelHle.ts) to find
// ntoskrnl.exe, hal.dll and later drivers after the guest loads them.
//
// Nothing in this file raises guest faults, sets accessed/dirty bits or touches CR2: a probe
// that hits a non-present page answers -1 or null and the caller skips that target.

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const PTE_P = 0x1;
const PTE_PS = 0x80;
const CR0_PG = 0x80000000;
const CR4_PSE = 0x10;
const CR4_PAE = 0x20;

export const IMAGE_FILE_MACHINE_I386 = 0x014C;
export const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
export const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
export const IMAGE_SCN_MEM_DISCARDABLE = 0x02000000;

export interface GuestPagingState {
	cr0: number;
	cr3: bigint;
	cr4: number;
	longMode: boolean;
}

// Physical memory the walker reads. `ram` covers [0, ramSize).
export interface GuestPhysRam {
	readonly ram: Uint8Array;
	readonly ramSize: number;
}

export class GuestAddressSpace {
	readonly is64: boolean;
	private readonly view: DataView;

	// pointerSize defaults to the paging mode; pass 4 for a 32-bit (WOW64) process under
	// long-mode paging.
	constructor(
		readonly phys: GuestPhysRam,
		readonly paging: GuestPagingState,
		pointerSize?: 4 | 8,
	) {
		this.is64 = (pointerSize ?? (paging.longMode ? 8 : 4)) === 8;
		this.view = new DataView(phys.ram.buffer, phys.ram.byteOffset, phys.ramSize);
	}

	get ptrSize(): number {
		return this.is64 ? 8 : 4;
	}

	private physU32(pa: number): number {
		if (pa < 0 || pa + 4 > this.phys.ramSize) return -1;
		return this.view.getUint32(pa, true);
	}

	private physU64(pa: number): bigint {
		if (pa < 0 || pa + 8 > this.phys.ramSize) return -1n;
		return this.view.getBigUint64(pa, true);
	}

	// Linear to physical, or -1 when unmapped, not present or outside RAM.
	translate(va: bigint): number {
		const p = this.paging;
		if (p.longMode) return this.translateLong(va & MASK64);
		const lin = Number(va & 0xFFFFFFFFn);
		if ((p.cr0 & CR0_PG) === 0) return lin < this.phys.ramSize ? lin : -1;
		if ((p.cr4 & CR4_PAE) !== 0) return this.translatePae(lin);
		const pdBase = Number(p.cr3 & 0xFFFFF000n);
		const pde = this.physU32(pdBase + ((lin >>> 22) << 2));
		if (pde === -1 || (pde & PTE_P) === 0) return -1;
		if ((pde & PTE_PS) !== 0 && (p.cr4 & CR4_PSE) !== 0) {
			return this.inRam(((pde & 0xFFC00000) >>> 0) + (lin & 0x3FFFFF));
		}
		const pte = this.physU32(((pde & 0xFFFFF000) >>> 0) + (((lin >>> 12) & 0x3FF) << 2));
		if (pte === -1 || (pte & PTE_P) === 0) return -1;
		return this.inRam(((pte & 0xFFFFF000) >>> 0) + (lin & 0xFFF));
	}

	private inRam(pa: number): number {
		return pa >= 0 && pa < this.phys.ramSize ? pa : -1;
	}

	private entryAddr(e: bigint): number {
		const a = e & 0x000FFFFFFFFFF000n;
		return a >= BigInt(this.phys.ramSize) ? -1 : Number(a);
	}

	private translatePae(lin: number): number {
		const base = Number(this.paging.cr3 & 0xFFFFFFE0n);
		const pdpte = this.physU64(base + ((lin >>> 30) << 3));
		if (pdpte === -1n || (pdpte & 1n) === 0n) return -1;
		const pd = this.entryAddr(pdpte);
		if (pd < 0) return -1;
		const pde = this.physU64(pd + (((lin >>> 21) & 0x1FF) << 3));
		if (pde === -1n || (pde & 1n) === 0n) return -1;
		if ((pde & 0x80n) !== 0n) {
			const big = Number(pde & 0x000FFFFFFFE00000n);
			return this.inRam(big + (lin & 0x1FFFFF));
		}
		const pt = this.entryAddr(pde);
		if (pt < 0) return -1;
		const pte = this.physU64(pt + (((lin >>> 12) & 0x1FF) << 3));
		if (pte === -1n || (pte & 1n) === 0n) return -1;
		const page = this.entryAddr(pte);
		return page < 0 ? -1 : this.inRam(page + (lin & 0xFFF));
	}

	private translateLong(va: bigint): number {
		// non-canonical addresses never map
		const top = va >> 47n;
		if (top !== 0n && top !== 0x1FFFFn) return -1;
		let table = this.entryAddr(this.paging.cr3);
		if (table < 0) return -1;
		const shifts = [39n, 30n, 21n, 12n];
		for (let level = 0; level < 4; level++) {
			const idx = Number((va >> shifts[level]) & 0x1FFn);
			const e = this.physU64(table + idx * 8);
			if (e === -1n || (e & 1n) === 0n) return -1;
			if (level > 0 && level < 3 && (e & 0x80n) !== 0n) {
				const sizeMask = (1n << shifts[level]) - 1n;
				const big = e & 0x000FFFFFFFFFF000n & ~sizeMask;
				const pa = big + (va & sizeMask);
				return pa >= BigInt(this.phys.ramSize) ? -1 : Number(pa);
			}
			table = this.entryAddr(e);
			if (table < 0) return -1;
		}
		return this.inRam(table + Number(va & 0xFFFn));
	}

	readBytes(va: bigint, len: number): Uint8Array | null {
		const out = new Uint8Array(len);
		let done = 0;
		while (done < len) {
			const cur = (va + BigInt(done)) & (this.is64 ? MASK64 : 0xFFFFFFFFn);
			const pa = this.translate(cur);
			if (pa < 0) return null;
			const inPage = 0x1000 - Number(cur & 0xFFFn);
			const n = Math.min(inPage, len - done);
			if (pa + n > this.phys.ramSize) return null;
			out.set(this.phys.ram.subarray(pa, pa + n), done);
			done += n;
		}
		return out;
	}

	readU16(va: bigint): number {
		const b = this.readBytes(va, 2);
		return b === null ? -1 : b[0] | (b[1] << 8);
	}

	readU32(va: bigint): number {
		const b = this.readBytes(va, 4);
		return b === null ? -1 : (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
	}

	// Pointer-sized read. Answers -1n when unmapped.
	readPtr(va: bigint): bigint {
		const b = this.readBytes(va, this.ptrSize);
		if (b === null) return -1n;
		const dv = new DataView(b.buffer);
		return this.is64 ? dv.getBigUint64(0, true) : BigInt(dv.getUint32(0, true));
	}
}

export interface PeSection {
	name: string;
	rva: number;
	size: number;
	characteristics: number;
}

export interface PeExport {
	name: string;
	ordinal: number;
	rva: number;
	forwarder: boolean;
}

export interface PeImage {
	machine: number;
	is64: boolean;
	sizeOfImage: number;
	exportName: string;
	exports: Map<string, PeExport>;
	sections: PeSection[];
	importRva: number;
	importSize: number;
}

// Reads `len` bytes at image-relative `rva`, or null when any byte is not readable.
export type ImageReader = (rva: number, len: number) => Uint8Array | null;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function readCString(read: ImageReader, rva: number, max = 256): string | null {
	let s = '';
	for (let i = 0; i < max; i += 16) {
		const chunk = read(rva + i, 16) ?? read(rva + i, 1);
		if (chunk === null) return null;
		for (let k = 0; k < chunk.length; k++) {
			if (chunk[k] === 0) return s;
			s += String.fromCharCode(chunk[k]);
		}
	}
	return null;
}

// Parses headers, sections and the export directory. Answers null for anything that is not
// a well-formed PE32/PE32+ image, so random kernel data that starts with "MZ" is rejected.
export function parsePeImage(read: ImageReader): PeImage | null {
	const dos = read(0, 0x40);
	if (dos === null || dos[0] !== 0x4D || dos[1] !== 0x5A) return null;
	const lfanew = u32(dos, 0x3C);
	if (lfanew < 0x40 || lfanew > 0x800) return null;
	const nt = read(lfanew, 0x18 + 0xF0);
	if (nt === null || u32(nt, 0) !== 0x00004550) return null;
	const machine = u16(nt, 4);
	const numSections = u16(nt, 6);
	const optSize = u16(nt, 20);
	const opt = 0x18;
	const magic = u16(nt, opt);
	let is64: boolean;
	if (magic === 0x10B && machine === IMAGE_FILE_MACHINE_I386) is64 = false;
	else if (magic === 0x20B && machine === IMAGE_FILE_MACHINE_AMD64) is64 = true;
	else return null;
	if (numSections === 0 || numSections > 96) return null;
	const sizeOfImage = u32(nt, opt + 56);
	if (sizeOfImage < 0x1000 || sizeOfImage > 0x10000000) return null;
	const dd = opt + (is64 ? 112 : 96);
	const numDirs = u32(nt, opt + (is64 ? 108 : 92));
	const exportRva = numDirs > 0 ? u32(nt, dd) : 0;
	const exportSize = numDirs > 0 ? u32(nt, dd + 4) : 0;
	const importRva = numDirs > 1 ? u32(nt, dd + 8) : 0;
	const importSize = numDirs > 1 ? u32(nt, dd + 12) : 0;

	const sections: PeSection[] = [];
	const secTable = read(lfanew + 0x18 + optSize, numSections * 40);
	if (secTable === null) return null;
	for (let i = 0; i < numSections; i++) {
		const o = i * 40;
		let name = '';
		for (let k = 0; k < 8 && secTable[o + k] !== 0; k++) name += String.fromCharCode(secTable[o + k]);
		sections.push({
			name,
			size: u32(secTable, o + 8),
			rva: u32(secTable, o + 12),
			characteristics: u32(secTable, o + 36),
		});
	}

	const exports = new Map<string, PeExport>();
	let exportName = '';
	if (exportRva !== 0 && exportSize >= 40 && exportRva < sizeOfImage) {
		const ed = read(exportRva, 40);
		if (ed !== null) {
			exportName = readCString(read, u32(ed, 12)) ?? '';
			const base = u32(ed, 16);
			const numFuncs = u32(ed, 20);
			const numNames = u32(ed, 24);
			const funcsRva = u32(ed, 28);
			const namesRva = u32(ed, 32);
			const ordsRva = u32(ed, 36);
			if (numFuncs <= 0x10000 && numNames <= numFuncs) {
				const funcs = read(funcsRva, numFuncs * 4);
				const names = read(namesRva, numNames * 4);
				const ords = read(ordsRva, numNames * 2);
				if (funcs !== null && names !== null && ords !== null) {
					for (let i = 0; i < numNames; i++) {
						const idx = u16(ords, i * 2);
						if (idx >= numFuncs) continue;
						const name = readCString(read, u32(names, i * 4));
						if (name === null || name === '') continue;
						const rva = u32(funcs, idx * 4);
						exports.set(name, {
							name,
							ordinal: base + idx,
							rva,
							forwarder: rva >= exportRva && rva < exportRva + exportSize,
						});
					}
				}
			}
		}
	}
	return { machine, is64, sizeOfImage, exportName, exports, sections, importRva, importSize };
}

export function sectionForRva(img: PeImage, rva: number): PeSection | null {
	for (const s of img.sections) {
		const span = Math.max(s.size, 1);
		if (rva >= s.rva && rva < s.rva + span) return s;
	}
	return null;
}

// Import descriptors: DLL name and the first resolved IAT slot value (an address inside that
// DLL once the loader bound it).
export function readImportedModules(
	read: ImageReader,
	img: PeImage,
	readPtrAt: (rva: number) => bigint,
): { dll: string; firstThunk: bigint }[] {
	const out: { dll: string; firstThunk: bigint }[] = [];
	if (img.importRva === 0) return out;
	for (let i = 0; i < 128; i++) {
		const d = read(img.importRva + i * 20, 20);
		if (d === null) break;
		const nameRva = u32(d, 12);
		const iatRva = u32(d, 16);
		if (nameRva === 0 && iatRva === 0) break;
		const dll = readCString(read, nameRva);
		if (dll === null) continue;
		out.push({ dll, firstThunk: iatRva !== 0 ? readPtrAt(iatRva) : -1n });
	}
	return out;
}

export interface GuestModule {
	name: string;
	base: bigint;
	image: PeImage;
}

export function imageReaderAt(space: GuestAddressSpace, base: bigint): ImageReader {
	return (rva, len) => space.readBytes(base + BigInt(rva >>> 0), len);
}

export function loadModuleAt(space: GuestAddressSpace, base: bigint, name?: string): GuestModule | null {
	const image = parsePeImage(imageReaderAt(space, base));
	if (image === null || image.is64 !== space.is64) return null;
	return { name: (name ?? image.exportName).toLowerCase(), base, image };
}

// Scans backwards page by page from an address known to lie inside an image (an IDT handler,
// an IAT target) for the image's MZ header. Holes from paged-out sections are skipped.
export function findImageContaining(
	space: GuestAddressSpace,
	addr: bigint,
	maxBytes = 0x2000000,
): GuestModule | null {
	const start = addr & ~0xFFFn;
	for (let off = 0n; off <= BigInt(maxBytes); off += 0x1000n) {
		const page = start - off;
		if (page < 0n) break;
		if (space.readU16(page) !== 0x5A4D) continue;
		const mod = loadModuleAt(space, page);
		if (mod === null) continue;
		if (addr < page + BigInt(mod.image.sizeOfImage)) return mod;
	}
	return null;
}

// Address of an IDT vector's handler, or -1n when the gate is absent.
export function readIdtHandler(space: GuestAddressSpace, idtBase: bigint, vector: number): bigint {
	if (space.is64) {
		const g = space.readBytes(idtBase + BigInt(vector * 16), 16);
		if (g === null || (g[5] & 0x80) === 0) return -1n;
		return BigInt(u16(g, 0)) | (BigInt(u16(g, 6)) << 16n) | (BigInt(u32(g, 8)) << 32n);
	}
	const g = space.readBytes(idtBase + BigInt(vector * 8), 8);
	if (g === null || (g[5] & 0x80) === 0) return -1n;
	return BigInt((u16(g, 0) | (u16(g, 6) << 16)) >>> 0);
}

const KERNEL_EXPORT_NAMES = new Set(['ntoskrnl.exe', 'ntkrnlpa.exe', 'ntkrnlmp.exe', 'ntkrpamp.exe']);

export function isKernelImage(mod: GuestModule): boolean {
	return KERNEL_EXPORT_NAMES.has(mod.image.exportName.toLowerCase()) || mod.image.exports.has('KeBugCheckEx');
}

// ntoskrnl from the page fault (0x0E) or divide error (0x00) handler.
export function findKernelFromIdt(space: GuestAddressSpace, idtBase: bigint): GuestModule | null {
	for (const vec of [0x0E, 0x00, 0x2E]) {
		const h = readIdtHandler(space, idtBase, vec);
		if (h <= 0n) continue;
		const mod = findImageContaining(space, h);
		if (mod !== null && isKernelImage(mod)) {
			mod.name = 'ntoskrnl.exe';
			return mod;
		}
	}
	return null;
}

function readUnicodeString(space: GuestAddressSpace, us: bigint): string | null {
	const len = space.readU16(us);
	if (len < 0 || len > 512 || (len & 1) !== 0) return null;
	const buf = space.readPtr(us + (space.is64 ? 8n : 4n));
	if (buf <= 0n) return null;
	const raw = space.readBytes(buf, len);
	if (raw === null) return null;
	let s = '';
	for (let i = 0; i < len; i += 2) s += String.fromCharCode(raw[i] | (raw[i + 1] << 8));
	return s;
}

// Walks PsLoadedModuleList (KLDR_DATA_TABLE_ENTRY chain). Entries whose header is not mapped
// are skipped.
export function walkLoadedModuleList(space: GuestAddressSpace, listHead: bigint, limit = 512): GuestModule[] {
	const out: GuestModule[] = [];
	const offBase = space.is64 ? 0x30n : 0x18n;
	const offBaseName = space.is64 ? 0x58n : 0x2Cn;
	let entry = space.readPtr(listHead);
	for (let i = 0; i < limit && entry > 0n && entry !== listHead; i++) {
		const base = space.readPtr(entry + offBase);
		const name = readUnicodeString(space, entry + offBaseName);
		if (base > 0n && name !== null) {
			const mod = loadModuleAt(space, base, name);
			if (mod !== null) out.push(mod);
		}
		entry = space.readPtr(entry);
	}
	return out;
}

// Every module the HLE layer can see: ntoskrnl from the IDT, the rest from PsLoadedModuleList
// (Windows 2000 and later) or, on NT 4.0, hal.dll through ntoskrnl's import table.
export function discoverKernelModules(space: GuestAddressSpace, idtBase: bigint): GuestModule[] {
	const nt = findKernelFromIdt(space, idtBase);
	if (nt === null) return [];
	const mods = new Map<string, GuestModule>();
	mods.set('ntoskrnl.exe', nt);
	const list = nt.image.exports.get('PsLoadedModuleList');
	if (list !== undefined && !list.forwarder) {
		for (const m of walkLoadedModuleList(space, nt.base + BigInt(list.rva))) {
			if (m.base === nt.base) continue;
			if (!mods.has(m.name)) mods.set(m.name, m);
		}
	}
	if (!mods.has('hal.dll')) {
		const read = imageReaderAt(space, nt.base);
		const imports = readImportedModules(read, nt.image, (rva) => space.readPtr(nt.base + BigInt(rva)));
		for (const imp of imports) {
			if (imp.dll.toLowerCase() !== 'hal.dll' || imp.firstThunk <= 0n) continue;
			const hal = findImageContaining(space, imp.firstThunk, 0x400000);
			if (hal !== null) {
				hal.name = 'hal.dll';
				mods.set('hal.dll', hal);
			}
		}
	}
	return [...mods.values()];
}
