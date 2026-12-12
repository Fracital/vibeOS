// 64-bit Live In-VM Windows 11 HLE Trap Bridge.
//
// Provides a 4-level x86-64 page-table walker (4 KiB, 2 MiB, 1 GiB pages), a PE32+ (0x020B)
// export table resolver, a Microsoft x64 calling convention helper, and a trap table that
// patches guest function prologues with a 2-byte trap opcode (default 0x0F 0x0B) and dispatches
// fast-path host handlers for hot Windows 11 boot and shell routines.

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const CANONICAL_HIGH_MASK = 0xFFFF800000000000n;
const PTE_PRESENT = 0x1n;
const PTE_WRITABLE = 0x2n;
const PTE_USER = 0x4n;
const PTE_PAGE_SIZE = 0x80n;

const PHYS_MASK_4K = 0x000FFFFFFFFFF000n;
const PHYS_MASK_2M = 0x000FFFFFFFE00000n;
const PHYS_MASK_1G = 0x000FFFFFC0000000n;

export const PAGE_SIZE_4K = 0x1000;
export const PAGE_SIZE_2M = 0x200000;
export const PAGE_SIZE_1G = 0x40000000;

export const IMAGE_DOS_SIGNATURE = 0x5A4D;
export const IMAGE_NT_SIGNATURE = 0x00004550;
export const IMAGE_NT_OPTIONAL_HDR64_MAGIC = 0x020B;
export const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
export const IMAGE_SCN_MEM_DISCARDABLE = 0x02000000;

export const STATUS_SUCCESS = 0n;
export const DEFAULT_QPC_FREQUENCY_HZ = 10_000_000n;
export const DEFAULT_QPC_STEP_TICKS = 100n;

export const TRAP_OPCODE_UD2 = new Uint8Array([0x0F, 0x0B]);
export const TRAP_OPCODE_INT3_NOP = new Uint8Array([0xCC, 0x90]);

export const REG64 = {
	RAX: 0,
	RCX: 1,
	RDX: 2,
	RBX: 3,
	RSP: 4,
	RBP: 5,
	RSI: 6,
	RDI: 7,
	R8: 8,
	R9: 9,
	R10: 10,
	R11: 11,
	R12: 12,
	R13: 13,
	R14: 14,
	R15: 15,
} as const;

export type Reg64Id = (typeof REG64)[keyof typeof REG64];

export const KNOWN_WIN11_MODULES = [
	'ntoskrnl.exe',
	'hal.dll',
	'ci.dll',
	'win32kfull.sys',
	'newdev.dll',
	'combase.dll',
	'StateRepository',
	'dxgkrnl.sys',
	'kernel32.dll',
	'kernelbase.dll',
	'ntdll.dll',
] as const;

export interface GuestPhysMemory64 {
	readonly size: number;
	readPhysBytes(pa: bigint, out: Uint8Array): boolean;
	writePhysBytes(pa: bigint, data: Uint8Array): boolean;
	noteCodeWrite?(pa: bigint, len: number): void;
}

export class FlatGuestRam64 implements GuestPhysMemory64 {
	readonly ram: Uint8Array;
	readonly view: DataView;
	readonly size: number;
	codeWriteCount = 0;

	constructor(sizeOrBuffer: number | Uint8Array) {
		this.ram = typeof sizeOrBuffer === 'number' ? new Uint8Array(sizeOrBuffer) : sizeOrBuffer;
		this.view = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
		this.size = this.ram.byteLength;
	}

	readPhysBytes(pa: bigint, out: Uint8Array): boolean {
		const start = Number(pa);
		if (pa < 0n || !Number.isSafeInteger(start) || start + out.length > this.size) {
			return false;
		}
		out.set(this.ram.subarray(start, start + out.length));
		return true;
	}

	writePhysBytes(pa: bigint, data: Uint8Array): boolean {
		const start = Number(pa);
		if (pa < 0n || !Number.isSafeInteger(start) || start + data.length > this.size) {
			return false;
		}
		this.ram.set(data, start);
		return true;
	}

	noteCodeWrite(_pa: bigint, _len: number): void {
		this.codeWriteCount += 1;
	}
}

export interface TranslateOptions64 {
	write?: boolean;
	user?: boolean;
}

export interface TranslationResult64 {
	readonly pa: bigint;
	readonly pageSize: number;
	readonly writable: boolean;
	readonly user: boolean;
}

export function isCanonicalAddress64(va: bigint): boolean {
	const masked = va & MASK64;
	const bit47 = (masked >> 47n) & 1n;
	const high = masked & CANONICAL_HIGH_MASK;
	return bit47 === 0n ? high === 0n : high === CANONICAL_HIGH_MASK;
}

export class GuestPageWalker64 {
	readonly phys: GuestPhysMemory64;
	readonly cr3: bigint;
	private readonly scratch8 = new Uint8Array(8);
	private readonly scratchView = new DataView(this.scratch8.buffer);

	constructor(phys: GuestPhysMemory64, cr3: bigint) {
		this.phys = phys;
		this.cr3 = cr3 & PHYS_MASK_4K;
	}

	private readPhysU64(pa: bigint): bigint | null {
		if (!this.phys.readPhysBytes(pa, this.scratch8)) {
			return null;
		}
		return this.scratchView.getBigUint64(0, true);
	}

	translateDetailed(va: bigint, options: TranslateOptions64 = {}): TranslationResult64 | null {
		const addr = va & MASK64;
		if (!isCanonicalAddress64(addr)) {
			return null;
		}
		const requireWrite = options.write === true;
		const requireUser = options.user === true;

		const pml4Idx = (addr >> 39n) & 0x1FFn;
		const pdptIdx = (addr >> 30n) & 0x1FFn;
		const pdIdx = (addr >> 21n) & 0x1FFn;
		const ptIdx = (addr >> 12n) & 0x1FFn;

		const pml4e = this.readPhysU64(this.cr3 + pml4Idx * 8n);
		if (pml4e === null || (pml4e & PTE_PRESENT) === 0n) {
			return null;
		}
		let writable = (pml4e & PTE_WRITABLE) !== 0n;
		let user = (pml4e & PTE_USER) !== 0n;

		const pdptBase = pml4e & PHYS_MASK_4K;
		const pdpte = this.readPhysU64(pdptBase + pdptIdx * 8n);
		if (pdpte === null || (pdpte & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pdpte & PTE_WRITABLE) !== 0n;
		user = user && (pdpte & PTE_USER) !== 0n;

		// 1 GiB huge page when PDPTE.PS (bit 7) is set.
		if ((pdpte & PTE_PAGE_SIZE) !== 0n) {
			if ((requireWrite && !writable) || (requireUser && !user)) {
				return null;
			}
			const pa = (pdpte & PHYS_MASK_1G) | (addr & 0x3FFFFFFFn);
			return { pa, pageSize: PAGE_SIZE_1G, writable, user };
		}

		const pdBase = pdpte & PHYS_MASK_4K;
		const pde = this.readPhysU64(pdBase + pdIdx * 8n);
		if (pde === null || (pde & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pde & PTE_WRITABLE) !== 0n;
		user = user && (pde & PTE_USER) !== 0n;

		// 2 MiB large page when PDE.PS (bit 7) is set.
		if ((pde & PTE_PAGE_SIZE) !== 0n) {
			if ((requireWrite && !writable) || (requireUser && !user)) {
				return null;
			}
			const pa = (pde & PHYS_MASK_2M) | (addr & 0x1FFFFFn);
			return { pa, pageSize: PAGE_SIZE_2M, writable, user };
		}

		const ptBase = pde & PHYS_MASK_4K;
		const pte = this.readPhysU64(ptBase + ptIdx * 8n);
		if (pte === null || (pte & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pte & PTE_WRITABLE) !== 0n;
		user = user && (pte & PTE_USER) !== 0n;
		if ((requireWrite && !writable) || (requireUser && !user)) {
			return null;
		}
		const pa = (pte & PHYS_MASK_4K) | (addr & 0xFFFn);
		return { pa, pageSize: PAGE_SIZE_4K, writable, user };
	}

	translate(va: bigint, options: TranslateOptions64 = {}): bigint | null {
		const res = this.translateDetailed(va, options);
		return res === null ? null : res.pa;
	}

	readBytes(va: bigint, len: number, options: TranslateOptions64 = {}): Uint8Array | null {
		if (len < 0) return null;
		if (len === 0) return new Uint8Array(0);
		const out = new Uint8Array(len);
		let offset = 0;
		let curVa = va & MASK64;

		while (offset < len) {
			const xlat = this.translateDetailed(curVa, options);
			if (xlat === null) return null;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curVa & pageMask);
			const chunk = Math.min(len - offset, xlat.pageSize - inPage);
			const slice = out.subarray(offset, offset + chunk);
			if (!this.phys.readPhysBytes(xlat.pa, slice)) {
				return null;
			}
			offset += chunk;
			curVa = (curVa + BigInt(chunk)) & MASK64;
		}
		return out;
	}

	// Probes every destination page before writing so a missing page leaves guest RAM untouched.
	writeBytes(va: bigint, data: Uint8Array, options: TranslateOptions64 = {}): boolean {
		if (data.length === 0) return true;
		const spans: Array<{ pa: bigint; offset: number; len: number }> = [];
		let offset = 0;
		let curVa = va & MASK64;

		while (offset < data.length) {
			const xlat = this.translateDetailed(curVa, options);
			if (xlat === null) return false;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curVa & pageMask);
			const chunk = Math.min(data.length - offset, xlat.pageSize - inPage);
			if (xlat.pa + BigInt(chunk) > BigInt(this.phys.size)) {
				return false;
			}
			spans.push({ pa: xlat.pa, offset, len: chunk });
			offset += chunk;
			curVa = (curVa + BigInt(chunk)) & MASK64;
		}

		for (const span of spans) {
			if (!this.phys.writePhysBytes(span.pa, data.subarray(span.offset, span.offset + span.len))) {
				return false;
			}
		}
		return true;
	}

	readU8(va: bigint): number | null {
		const b = this.readBytes(va, 1);
		return b === null ? null : b[0];
	}

	readU16(va: bigint): number | null {
		const b = this.readBytes(va, 2);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 2).getUint16(0, true);
	}

	readU32(va: bigint): number | null {
		const b = this.readBytes(va, 4);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
	}

	readU64(va: bigint): bigint | null {
		const b = this.readBytes(va, 8);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
	}

	readI64(va: bigint): bigint | null {
		const b = this.readBytes(va, 8);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true);
	}

	writeU32(va: bigint, value: number, options: TranslateOptions64 = {}): boolean {
		const buf = new Uint8Array(4);
		new DataView(buf.buffer).setUint32(0, value >>> 0, true);
		return this.writeBytes(va, buf, options);
	}

	writeU64(va: bigint, value: bigint, options: TranslateOptions64 = {}): boolean {
		const buf = new Uint8Array(8);
		new DataView(buf.buffer).setBigUint64(0, value & MASK64, true);
		return this.writeBytes(va, buf, options);
	}

	readCString(va: bigint, maxLen = 256): string | null {
		if (va === 0n) return null;
		const chars: number[] = [];
		for (let i = 0; i < maxLen; i++) {
			const b = this.readU8((va + BigInt(i)) & MASK64);
			if (b === null) {
				return chars.length > 0 ? String.fromCharCode(...chars) : null;
			}
			if (b === 0) break;
			chars.push(b);
		}
		return String.fromCharCode(...chars);
	}
}

export interface Pe64Section {
	readonly name: string;
	readonly virtualSize: number;
	readonly virtualAddress: number;
	readonly rawSize: number;
	readonly rawAddress: number;
	readonly characteristics: number;
}

export interface Pe64Header {
	readonly imageBase: bigint;
	readonly sizeOfImage: number;
	readonly exportDirRva: number;
	readonly exportDirSize: number;
	readonly sections: readonly Pe64Section[];
}

export interface Pe64Export {
	readonly name: string;
	readonly ordinal: number;
	readonly rva: number;
	readonly va: bigint;
	readonly forwarded: boolean;
	readonly forwarder: string | null;
}

export interface Pe64ExportTable {
	readonly moduleName: string;
	readonly imageBase: bigint;
	readonly exportsByName: ReadonlyMap<string, Pe64Export>;
	readonly exports: readonly Pe64Export[];
}

export function parsePe64Header(mem: GuestPageWalker64, imageBase: bigint): Pe64Header | null {
	const dosMagic = mem.readU16(imageBase);
	if (dosMagic !== IMAGE_DOS_SIGNATURE) return null;

	const eLfanew = mem.readU32(imageBase + 0x3Cn);
	if (eLfanew === null || eLfanew < 0x40 || eLfanew > 0x4000) return null;

	const ntBase = (imageBase + BigInt(eLfanew)) & MASK64;
	const ntSig = mem.readU32(ntBase);
	if (ntSig !== IMAGE_NT_SIGNATURE) return null;

	const numberOfSections = mem.readU16(ntBase + 6n);
	const sizeOfOptionalHeader = mem.readU16(ntBase + 20n);
	if (numberOfSections === null || sizeOfOptionalHeader === null || sizeOfOptionalHeader < 0x78) {
		return null;
	}

	const optBase = (ntBase + 24n) & MASK64;
	const optMagic = mem.readU16(optBase);
	if (optMagic !== IMAGE_NT_OPTIONAL_HDR64_MAGIC) return null;

	const sizeOfImage = mem.readU32(optBase + 56n);
	const numRvaAndSizes = mem.readU32(optBase + 108n);
	if (sizeOfImage === null || numRvaAndSizes === null) return null;

	let exportDirRva = 0;
	let exportDirSize = 0;
	if (numRvaAndSizes >= 1 && sizeOfOptionalHeader >= 0x78) {
		const rva = mem.readU32(optBase + 112n);
		const size = mem.readU32(optBase + 116n);
		if (rva === null || size === null) return null;
		exportDirRva = rva;
		exportDirSize = size;
	}

	const sections: Pe64Section[] = [];
	const secTableBase = (optBase + BigInt(sizeOfOptionalHeader)) & MASK64;
	const clampedSections = Math.min(numberOfSections, 96);
	for (let i = 0; i < clampedSections; i++) {
		const raw = mem.readBytes((secTableBase + BigInt(i * 40)) & MASK64, 40);
		if (raw === null) break;
		const view = new DataView(raw.buffer, raw.byteOffset, 40);
		let name = '';
		for (let j = 0; j < 8; j++) {
			if (raw[j] === 0) break;
			name += String.fromCharCode(raw[j]);
		}
		sections.push({
			name,
			virtualSize: view.getUint32(8, true),
			virtualAddress: view.getUint32(12, true),
			rawSize: view.getUint32(16, true),
			rawAddress: view.getUint32(20, true),
			characteristics: view.getUint32(36, true),
		});
	}

	return {
		imageBase: imageBase & MASK64,
		sizeOfImage,
		exportDirRva,
		exportDirSize,
		sections,
	};
}

export function isExecutableSectionRva(header: Pe64Header, rva: number): boolean {
	if (header.sections.length === 0) return true;
	for (const sec of header.sections) {
		const span = Math.max(sec.virtualSize, sec.rawSize);
		if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
			const exec = (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) !== 0;
			const discardable = (sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0;
			return exec && !discardable;
		}
	}
	return false;
}

export function resolvePe64Exports(mem: GuestPageWalker64, imageBase: bigint): Pe64ExportTable | null {
	const header = parsePe64Header(mem, imageBase);
	if (header === null || header.exportDirRva === 0 || header.exportDirSize === 0) {
		return null;
	}

	const expVa = (header.imageBase + BigInt(header.exportDirRva)) & MASK64;
	const dirBytes = mem.readBytes(expVa, 40);
	if (dirBytes === null) return null;
	const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, 40);

	const nameRva = dirView.getUint32(12, true);
	const ordinalBase = dirView.getUint32(16, true);
	const numberOfFunctions = dirView.getUint32(20, true);
	const numberOfNames = dirView.getUint32(24, true);
	const addressOfFunctions = dirView.getUint32(28, true);
	const addressOfNames = dirView.getUint32(32, true);
	const addressOfNameOrdinals = dirView.getUint32(36, true);

	if (numberOfNames > 65536 || numberOfFunctions > 65536) {
		return null;
	}

	const moduleName = nameRva !== 0
		? (mem.readCString((header.imageBase + BigInt(nameRva)) & MASK64, 128) ?? '')
		: '';

	const exportsByName = new Map<string, Pe64Export>();
	const exportsList: Pe64Export[] = [];
	const expStart = header.exportDirRva;
	const expEnd = header.exportDirRva + header.exportDirSize;

	const namesBase = (header.imageBase + BigInt(addressOfNames)) & MASK64;
	const ordsBase = (header.imageBase + BigInt(addressOfNameOrdinals)) & MASK64;
	const funcsBase = (header.imageBase + BigInt(addressOfFunctions)) & MASK64;

	for (let i = 0; i < numberOfNames; i++) {
		const fnNameRva = mem.readU32((namesBase + BigInt(i * 4)) & MASK64);
		const ordIndex = mem.readU16((ordsBase + BigInt(i * 2)) & MASK64);
		if (fnNameRva === null || ordIndex === null || ordIndex >= numberOfFunctions) {
			continue;
		}
		const fnName = mem.readCString((header.imageBase + BigInt(fnNameRva)) & MASK64, 256);
		if (fnName === null || fnName.length === 0) continue;

		const fnRva = mem.readU32((funcsBase + BigInt(ordIndex * 4)) & MASK64);
		if (fnRva === null || fnRva === 0) continue;

		const forwarded = fnRva >= expStart && fnRva < expEnd;
		const forwarder = forwarded
			? mem.readCString((header.imageBase + BigInt(fnRva)) & MASK64, 256)
			: null;
		const entry: Pe64Export = {
			name: fnName,
			ordinal: ordinalBase + ordIndex,
			rva: fnRva,
			va: (header.imageBase + BigInt(fnRva)) & MASK64,
			forwarded,
			forwarder,
		};
		exportsByName.set(fnName, entry);
		exportsList.push(entry);
	}

	return {
		moduleName,
		imageBase: header.imageBase,
		exportsByName,
		exports: exportsList,
	};
}

export function resolvePe64Export(
	mem: GuestPageWalker64,
	imageBase: bigint,
	exportName: string,
): Pe64Export | null {
	const table = resolvePe64Exports(mem, imageBase);
	if (table === null) return null;
	return table.exportsByName.get(exportName) ?? null;
}

export interface GuestCpu64 {
	getReg(id: Reg64Id): bigint;
	setReg(id: Reg64Id, value: bigint): void;
	getRip(): bigint;
	setRip(value: bigint): void;
	getCr3(): bigint;
	getCpl(): number;
}

export class MockCpu64 implements GuestCpu64 {
	readonly regs = new BigUint64Array(16);
	rip = 0n;
	cr3 = 0n;
	cpl = 0;

	getReg(id: Reg64Id): bigint {
		return this.regs[id];
	}

	setReg(id: Reg64Id, value: bigint): void {
		this.regs[id] = value & MASK64;
	}

	getRip(): bigint {
		return this.rip;
	}

	setRip(value: bigint): void {
		this.rip = value & MASK64;
	}

	getCr3(): bigint {
		return this.cr3;
	}

	getCpl(): number {
		return this.cpl;
	}
}

export type Hle64Action =
	| { readonly kind: 'return'; readonly value?: bigint }
	| { readonly kind: 'decline' }
	| { readonly kind: 'retry' };

export class Hle64CallContext {
	readonly cpu: GuestCpu64;
	readonly mem: GuestPageWalker64;
	readonly trap: InstalledTrap64;
	private savedUsThisCall = 0;

	constructor(cpu: GuestCpu64, mem: GuestPageWalker64, trap: InstalledTrap64) {
		this.cpu = cpu;
		this.mem = mem;
		this.trap = trap;
	}

	// Microsoft x64 ABI: RCX, RDX, R8, R9, then [RSP + 0x28 + (index - 4) * 8].
	readArg(index: number): bigint | null {
		if (index < 0) return null;
		if (index === 0) return this.cpu.getReg(REG64.RCX);
		if (index === 1) return this.cpu.getReg(REG64.RDX);
		if (index === 2) return this.cpu.getReg(REG64.R8);
		if (index === 3) return this.cpu.getReg(REG64.R9);
		const rsp = this.cpu.getReg(REG64.RSP);
		const stackAddr = (rsp + 0x28n + BigInt((index - 4) * 8)) & MASK64;
		return this.mem.readU64(stackAddr);
	}

	readArg32(index: number): number | null {
		const v = this.readArg(index);
		return v === null ? null : Number(v & 0xFFFFFFFFn);
	}

	setReturnValue(value: bigint): void {
		this.cpu.setReg(REG64.RAX, value & MASK64);
	}

	// Pops return RIP from [RSP], advances RSP by 8, and optionally sets RAX.
	returnToCaller(returnValue?: bigint): boolean {
		const rsp = this.cpu.getReg(REG64.RSP);
		const returnRip = this.mem.readU64(rsp);
		if (returnRip === null) {
			return false;
		}
		if (returnValue !== undefined) {
			this.cpu.setReg(REG64.RAX, returnValue & MASK64);
		}
		this.cpu.setRip(returnRip);
		this.cpu.setReg(REG64.RSP, (rsp + 8n) & MASK64);
		return true;
	}

	recordSavedUs(us: number): void {
		if (us > 0 && Number.isFinite(us)) {
			this.savedUsThisCall += us;
		}
	}

	consumeSavedUs(): number {
		const v = this.savedUsThisCall;
		this.savedUsThisCall = 0;
		return v;
	}
}

export type Hle64Handler = (ctx: Hle64CallContext) => Hle64Action;

export interface Hle64TrapSpec {
	readonly moduleName: string;
	readonly exportName: string;
	readonly handler: Hle64Handler;
	readonly userMode?: boolean;
}

export interface Hle64TrapStats {
	hits: number;
	declines: number;
	retries: number;
	savedUs: number;
}

export interface InstalledTrap64 {
	readonly key: string;
	readonly moduleName: string;
	readonly exportName: string;
	readonly va: bigint;
	readonly pa: bigint;
	readonly cr3: bigint;
	readonly originalBytes: Uint8Array;
	readonly trapBytes: Uint8Array;
	readonly userMode: boolean;
	readonly handler: Hle64Handler;
	readonly stats: Hle64TrapStats;
	active: boolean;
}

export interface Hle64Telemetry {
	readonly totalHits: number;
	readonly totalDeclines: number;
	readonly totalRetries: number;
	readonly totalSavedUs: number;
	readonly perTrap: Record<string, Hle64TrapStats>;
}

export interface GuestKernelHle64Options {
	readonly trapOpcode?: Uint8Array;
	readonly qpcFrequencyHz?: bigint;
	readonly qpcInitialTicks?: bigint;
	readonly qpcStepTicks?: bigint;
	readonly maxBootSleepMs?: number;
	readonly maxDebugLogEntries?: number;
	readonly registerDefaultWin11Traps?: boolean;
}

export interface DebugPrintRecord64 {
	readonly componentId: number;
	readonly level: number;
	readonly format: string;
}

function normalizeModuleName(name: string): string {
	return name.trim().toLowerCase();
}

export class GuestKernelHle64 {
	readonly phys: GuestPhysMemory64;
	readonly trapOpcode: Uint8Array;
	readonly qpcFrequencyHz: bigint;
	readonly qpcStepTicks: bigint;
	readonly maxBootSleepMs: number;
	readonly maxDebugLogEntries: number;

	private qpcCounter: bigint;
	private activeTrapCount = 0;
	private readonly specs = new Map<string, Hle64TrapSpec>();
	private readonly trapsByVa = new Map<bigint, InstalledTrap64>();
	private readonly debugLog: DebugPrintRecord64[] = [];

	constructor(phys: GuestPhysMemory64, options: GuestKernelHle64Options = {}) {
		this.phys = phys;
		const opcode = options.trapOpcode ?? TRAP_OPCODE_UD2;
		if (opcode.length === 0) {
			throw new Error('trapOpcode must contain at least 1 byte');
		}
		this.trapOpcode = new Uint8Array(opcode);
		this.qpcFrequencyHz = options.qpcFrequencyHz ?? DEFAULT_QPC_FREQUENCY_HZ;
		this.qpcCounter = options.qpcInitialTicks ?? 1000n;
		this.qpcStepTicks = options.qpcStepTicks ?? DEFAULT_QPC_STEP_TICKS;
		this.maxBootSleepMs = options.maxBootSleepMs ?? 5000;
		this.maxDebugLogEntries = options.maxDebugLogEntries ?? 256;

		if (options.registerDefaultWin11Traps !== false) {
			this.registerDefaultWin11Traps();
		}
	}

	static trapKey(moduleName: string, exportName: string): string {
		return `${normalizeModuleName(moduleName)}!${exportName}`;
	}

	registerSpec(spec: Hle64TrapSpec): void {
		const key = GuestKernelHle64.trapKey(spec.moduleName, spec.exportName);
		this.specs.set(key, spec);
	}

	getSpec(moduleName: string, exportName: string): Hle64TrapSpec | undefined {
		return this.specs.get(GuestKernelHle64.trapKey(moduleName, exportName));
	}

	isActive(): boolean {
		return this.activeTrapCount > 0;
	}

	onReset(): void {
		this.trapsByVa.clear();
		this.activeTrapCount = 0;
		this.debugLog.length = 0;
	}

	onRestore(): void {
		this.trapsByVa.clear();
		this.activeTrapCount = 0;
		this.debugLog.length = 0;
	}

	getDebugLog(): readonly DebugPrintRecord64[] {
		return this.debugLog;
	}

	clearDebugLog(): void {
		this.debugLog.length = 0;
	}

	advanceQpc(ticks = this.qpcStepTicks): bigint {
		this.qpcCounter = (this.qpcCounter + ticks) & MASK64;
		return this.qpcCounter;
	}

	registerDefaultWin11Traps(): void {
		const stallHandler: Hle64Handler = (ctx) => {
			const us = ctx.readArg32(0) ?? 0;
			ctx.recordSavedUs(us);
			return { kind: 'return', value: 0n };
		};

		const qpcHandler: Hle64Handler = (ctx) => {
			const freqPtr = ctx.readArg(0);
			if (freqPtr !== null && freqPtr !== 0n) {
				if (!ctx.mem.writeU64(freqPtr, this.qpcFrequencyHz, { write: true })) {
					return { kind: 'decline' };
				}
			}
			const now = this.advanceQpc();
			return { kind: 'return', value: now };
		};

		const ciSuccessHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(250);
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		const newdevSilentTrueHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(50_000);
			return { kind: 'return', value: 1n };
		};

		const dbgPrintExHandler: Hle64Handler = (ctx) => {
			const componentId = ctx.readArg32(0) ?? 0;
			const level = ctx.readArg32(1) ?? 0;
			const fmtPtr = ctx.readArg(2) ?? 0n;
			const format = fmtPtr !== 0n ? (ctx.mem.readCString(fmtPtr, 256) ?? '') : '';
			if (this.debugLog.length >= this.maxDebugLogEntries) {
				this.debugLog.shift();
			}
			this.debugLog.push({ componentId, level, format });
			ctx.recordSavedUs(5);
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		const kdNotPresentHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(10);
			return { kind: 'return', value: 1n };
		};

		const sleepHandler: Hle64Handler = (ctx) => {
			const ms = ctx.readArg32(0) ?? 0;
			const boundedMs = Math.min(ms, this.maxBootSleepMs);
			ctx.recordSavedUs(boundedMs * 1000);
			return { kind: 'return', value: 0n };
		};

		const ntDelayExecutionHandler: Hle64Handler = (ctx) => {
			const intervalPtr = ctx.readArg(1);
			if (intervalPtr === null || intervalPtr === 0n) {
				return { kind: 'decline' };
			}
			const interval = ctx.mem.readI64(intervalPtr);
			if (interval === null) {
				return { kind: 'decline' };
			}
			// Negative NT interval is a relative delay in 100-nanosecond ticks.
			if (interval < 0n) {
				const us = Number(-interval / 10n);
				const cappedUs = Math.min(us, this.maxBootSleepMs * 1000);
				ctx.recordSavedUs(cappedUs);
			}
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KeStallExecutionProcessor',
			handler: stallHandler,
		});
		this.registerSpec({
			moduleName: 'hal.dll',
			exportName: 'KeStallExecutionProcessor',
			handler: stallHandler,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KeQueryPerformanceCounter',
			handler: qpcHandler,
		});
		this.registerSpec({
			moduleName: 'ci.dll',
			exportName: 'CiValidateImageHeader',
			handler: ciSuccessHandler,
		});
		this.registerSpec({
			moduleName: 'ci.dll',
			exportName: 'CiCheckSignedFile',
			handler: ciSuccessHandler,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'ClientSideInstall',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'InstallNewDevice',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'DiInstallDevice',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'DbgPrintEx',
			handler: dbgPrintExHandler,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KdRefreshDebuggerNotPresent',
			handler: kdNotPresentHandler,
		});
		this.registerSpec({
			moduleName: 'kernelbase.dll',
			exportName: 'Sleep',
			handler: sleepHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'kernel32.dll',
			exportName: 'Sleep',
			handler: sleepHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'ntdll.dll',
			exportName: 'NtDelayExecution',
			handler: ntDelayExecutionHandler,
			userMode: true,
		});
	}

	installTrapAtVa(
		va: bigint,
		cr3: bigint,
		spec: Hle64TrapSpec,
		opcodeOverride?: Uint8Array,
	): InstalledTrap64 | null {
		const targetVa = va & MASK64;
		if (this.trapsByVa.has(targetVa)) {
			return this.trapsByVa.get(targetVa) ?? null;
		}
		const trapBytes = opcodeOverride ? new Uint8Array(opcodeOverride) : new Uint8Array(this.trapOpcode);
		if (trapBytes.length === 0) return null;

		const walker = new GuestPageWalker64(this.phys, cr3);
		const pa = walker.translate(targetVa);
		if (pa === null) return null;

		// Ensure the entire trap sequence stays in the same physical page so patching is atomic.
		const endPa = walker.translate((targetVa + BigInt(trapBytes.length - 1)) & MASK64);
		if (endPa === null || endPa !== pa + BigInt(trapBytes.length - 1)) {
			return null;
		}

		const originalBytes = new Uint8Array(trapBytes.length);
		if (!this.phys.readPhysBytes(pa, originalBytes)) {
			return null;
		}
		if (!this.phys.writePhysBytes(pa, trapBytes)) {
			return null;
		}
		this.phys.noteCodeWrite?.(pa, trapBytes.length);

		const installed: InstalledTrap64 = {
			key: GuestKernelHle64.trapKey(spec.moduleName, spec.exportName),
			moduleName: normalizeModuleName(spec.moduleName),
			exportName: spec.exportName,
			va: targetVa,
			pa,
			cr3: cr3 & PHYS_MASK_4K,
			originalBytes,
			trapBytes,
			userMode: spec.userMode === true,
			handler: spec.handler,
			stats: { hits: 0, declines: 0, retries: 0, savedUs: 0 },
			active: true,
		};
		this.trapsByVa.set(targetVa, installed);
		this.activeTrapCount += 1;
		return installed;
	}

	installModuleTraps(moduleName: string, imageBase: bigint, cr3: bigint): InstalledTrap64[] {
		const walker = new GuestPageWalker64(this.phys, cr3);
		const header = parsePe64Header(walker, imageBase);
		if (header === null) return [];
		const table = resolvePe64Exports(walker, imageBase);
		if (table === null) return [];

		const normMod = normalizeModuleName(moduleName || table.moduleName);
		const installed: InstalledTrap64[] = [];

		for (const exp of table.exports) {
			if (exp.forwarded) continue;
			if (!isExecutableSectionRva(header, exp.rva)) continue;
			const spec = this.specs.get(GuestKernelHle64.trapKey(normMod, exp.name));
			if (!spec) continue;
			const trap = this.installTrapAtVa(exp.va, cr3, spec);
			if (trap !== null) {
				installed.push(trap);
			}
		}
		return installed;
	}

	uninstallTrap(va: bigint): boolean {
		const targetVa = va & MASK64;
		const trap = this.trapsByVa.get(targetVa);
		if (!trap) return false;
		if (trap.active) {
			this.phys.writePhysBytes(trap.pa, trap.originalBytes);
			this.phys.noteCodeWrite?.(trap.pa, trap.originalBytes.length);
			trap.active = false;
			this.activeTrapCount = Math.max(0, this.activeTrapCount - 1);
		}
		this.trapsByVa.delete(targetVa);
		return true;
	}

	detachAll(): number {
		let count = 0;
		for (const va of Array.from(this.trapsByVa.keys())) {
			if (this.uninstallTrap(va)) {
				count += 1;
			}
		}
		return count;
	}

	withUnpatched<T>(fn: () => T): T {
		const activeTraps: InstalledTrap64[] = [];
		for (const trap of this.trapsByVa.values()) {
			if (trap.active) {
				this.phys.writePhysBytes(trap.pa, trap.originalBytes);
				this.phys.noteCodeWrite?.(trap.pa, trap.originalBytes.length);
				trap.active = false;
				this.activeTrapCount = Math.max(0, this.activeTrapCount - 1);
				activeTraps.push(trap);
			}
		}
		try {
			return fn();
		} finally {
			for (const trap of activeTraps) {
				this.phys.writePhysBytes(trap.pa, trap.trapBytes);
				this.phys.noteCodeWrite?.(trap.pa, trap.trapBytes.length);
				trap.active = true;
				this.activeTrapCount += 1;
			}
		}
	}

	findTrapForRip(rip: bigint): InstalledTrap64 | null {
		const addr = rip & MASK64;
		const direct = this.trapsByVa.get(addr);
		if (direct && direct.active) {
			return direct;
		}
		// INT3 / post-trap RIP may point right after the trap opcode (or 1 byte after 0xCC).
		const afterTrap = this.trapsByVa.get((addr - BigInt(this.trapOpcode.length)) & MASK64);
		if (afterTrap && afterTrap.active && addr === ((afterTrap.va + BigInt(afterTrap.trapBytes.length)) & MASK64)) {
			return afterTrap;
		}
		const afterInt3 = this.trapsByVa.get((addr - 1n) & MASK64);
		if (afterInt3 && afterInt3.active && afterInt3.trapBytes[0] === 0xCC) {
			return afterInt3;
		}
		return null;
	}

	// Dispatches a live trap hit from the CPU. Returns true if the trap was handled.
	handleTrap(cpu: GuestCpu64): boolean {
		const trap = this.findTrapForRip(cpu.getRip());
		if (trap === null) return false;
		if (!trap.userMode && cpu.getCpl() !== 0) {
			trap.stats.declines += 1;
			return false;
		}

		const walker = new GuestPageWalker64(this.phys, cpu.getCr3());
		const ctx = new Hle64CallContext(cpu, walker, trap);
		const action = trap.handler(ctx);

		if (action.kind === 'return') {
			if (!ctx.returnToCaller(action.value)) {
				trap.stats.declines += 1;
				return false;
			}
			trap.stats.hits += 1;
			trap.stats.savedUs += ctx.consumeSavedUs();
			return true;
		}
		if (action.kind === 'retry') {
			cpu.setRip(trap.va);
			trap.stats.retries += 1;
			return true;
		}
		trap.stats.declines += 1;
		return false;
	}

	getInstalledTraps(): readonly InstalledTrap64[] {
		return Array.from(this.trapsByVa.values());
	}

	getTelemetry(): Hle64Telemetry {
		let totalHits = 0;
		let totalDeclines = 0;
		let totalRetries = 0;
		let totalSavedUs = 0;
		const perTrap: Record<string, Hle64TrapStats> = {};

		for (const trap of this.trapsByVa.values()) {
			totalHits += trap.stats.hits;
			totalDeclines += trap.stats.declines;
			totalRetries += trap.stats.retries;
			totalSavedUs += trap.stats.savedUs;
			perTrap[trap.key] = { ...trap.stats };
		}

		return {
			totalHits,
			totalDeclines,
			totalRetries,
			totalSavedUs,
			perTrap,
		};
	}
}
