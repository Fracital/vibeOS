// Guest boot profiler for vibeDOS: attributes retired guest instructions and host wall time
// to the PE image (exe, dll, sys) that contains the sampled EIP/RIP, and disk reads to the
// sectors they touched, so a boot or snapshot resume can be ranked by module.
//
// Sampling is one EIP/RIP read at the end of every Cpu16.run() call, weighted by the
// instructions that call retired. Images are found without any guest OS structures: the
// resolver walks back page by page from the sampled address through the side-effect-free
// page walker of guestPe.ts (no A/D bit updates, no faults) until it finds an MZ/PE header
// whose SizeOfImage covers the address, parses it with guestPe.ts, and names it from the
// export directory or, for EXEs without exports, the CodeView PDB path. The same code works
// for NT 3.1 through Windows 11, kernel and user, and for 32-bit images in a 64-bit space.

import { GuestAddressSpace, imageReaderAt, parsePeImage, type GuestPagingState, type ImageReader } from './guestPe';

export interface GuestImage {
	name: string;
	base: bigint;
	size: number;
	kernel: boolean;
	machine: number;
	// exports sorted by rva, for charging samples to the nearest preceding export
	symbols: { rva: number; name: string }[];
}

// name of the export at or before `rva`, with the offset past it
export function nearestSymbol(image: GuestImage, rva: number): string {
	const s = image.symbols;
	let lo = 0;
	let hi = s.length - 1;
	let best = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (s[mid].rva <= rva) {
			best = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best < 0 ? '(no export before)' : s[best].name;
}

export interface ProfileRow {
	module: string;
	kernel: boolean;
	insns: number;
	wallMs: number;
	samples: number;
	insnPct: number;
	wallPct: number;
	diskBytes: number;
	diskMs: number;
	// instructions by nearest preceding export, largest first (top 8)
	hot: { symbol: string; insns: number }[];
}

export interface ProcessRow {
	process: string;
	insns: number;
	wallMs: number;
	insnPct: number;
}

export interface DiskReadRecord {
	lba: number;
	count: number;
	ms: number;
}

export interface BootProfileReport {
	totalInsns: number;
	totalWallMs: number;
	idleWallMs: number;
	diskMs: number;
	diskBytes: number;
	samples: number;
	rows: ProfileRow[];
	processes: ProcessRow[];
}

// buckets that never resolve to an image
export const BUCKET_IDLE = '(idle: hlt)';
export const BUCKET_REAL = '(real mode / bios)';
export const BUCKET_KERNEL_ANON = '(kernel: no image)';
export const BUCKET_USER_ANON = '(user: no image)';

const PAGE = 0x1000;
// shell32.dll and mshtml.dll on Windows 7 to 11 are under 32 MiB; anything larger is not one image
const MAX_IMAGE_BACKSCAN_PAGES = 0x2000;
// retry an address that did not resolve once in this many hits (its header page may page in)
const NEGATIVE_RETRY_HITS = 512;

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function cString(b: Uint8Array, o: number, max: number): string {
	let s = '';
	for (let i = 0; i < max && o + i < b.length; i++) {
		const c = b[o + i];
		if (c === 0) break;
		if (c < 0x20 || c > 0x7e) return '';
		s += String.fromCharCode(c);
	}
	return s;
}

// name of an EXE (no export directory) from its CodeView NB10/RSDS pdb path
export function codeViewImageName(read: ImageReader): string | null {
	const dos = read(0, 0x40);
	if (!dos) return null;
	const nt = read(u32(dos, 0x3c), 0x18 + 0xf0);
	if (!nt) return null;
	const characteristics = nt[0x16] | (nt[0x17] << 8);
	const is64 = (nt[0x18] | (nt[0x19] << 8)) === 0x20b;
	const subsystem = nt[0x18 + 0x44] | (nt[0x18 + 0x45] << 8);
	const dd = 0x18 + (is64 ? 0x70 : 0x60);
	const numDirs = u32(nt, 0x18 + (is64 ? 0x6c : 0x5c));
	if (numDirs <= 6) return null;
	const debugRva = u32(nt, dd + 6 * 8);
	const debugSize = u32(nt, dd + 6 * 8 + 4);
	if (debugRva === 0 || debugSize < 28) return null;
	const count = Math.min(8, Math.floor(debugSize / 28));
	const dir = read(debugRva, count * 28);
	if (!dir) return null;
	for (let i = 0; i < count; i++) {
		const type = u32(dir, i * 28 + 12);
		const size = u32(dir, i * 28 + 16);
		const rva = u32(dir, i * 28 + 20);
		if (type !== 2 || size < 24 || rva === 0) continue;
		const cv = read(rva, Math.min(size, 280));
		if (!cv) continue;
		const sig = u32(cv, 0);
		const pathOff = sig === 0x53445352 ? 24 : sig === 0x3031424e ? 16 : -1;
		if (pathOff < 0) continue;
		const path = cString(cv, pathOff, cv.length - pathOff);
		const base = path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).toLowerCase();
		if (!base.endsWith('.pdb') || base.length < 6) continue;
		const ext = (characteristics & 0x2000) !== 0 ? '.dll' : subsystem === 1 ? '.sys' : '.exe';
		return base.slice(0, -4) + ext;
	}
	return null;
}

interface ImageSpan {
	start: bigint;
	end: bigint;
	image: GuestImage;
}

// per address space list of resolved images, kept sorted by start address
class SpanTable {
	spans: ImageSpan[] = [];

	find(va: bigint): GuestImage | null {
		const s = this.spans;
		let lo = 0;
		let hi = s.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const sp = s[mid];
			if (va < sp.start) hi = mid - 1;
			else if (va >= sp.end) lo = mid + 1;
			else return sp.image;
		}
		return null;
	}

	insert(image: GuestImage): void {
		const start = image.base;
		const end = image.base + BigInt(image.size);
		// a different image now occupying the range replaces the old one (process exit, unload)
		this.spans = this.spans.filter((s) => s.end <= start || s.start >= end);
		this.spans.push({ start, end, image });
		this.spans.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
	}
}

export class GuestImageResolver {
	private readonly tables = new Map<string, SpanTable>();
	private readonly negative = new Map<string, number>();
	probes = 0;

	// address space key: kernel images are global, user images are per cr3
	static spaceKey(kernel: boolean, cr3: bigint): string {
		return kernel ? 'k' : `u${cr3.toString(16)}`;
	}

	resolve(space: GuestAddressSpace, va: bigint, kernel: boolean): GuestImage | null {
		const key = GuestImageResolver.spaceKey(kernel, space.paging.cr3);
		let table = this.tables.get(key);
		if (!table) {
			table = new SpanTable();
			this.tables.set(key, table);
		}
		const hit = table.find(va);
		if (hit) return hit;
		const negKey = `${key}:${(va >> 12n).toString(16)}`;
		const neg = this.negative.get(negKey);
		if (neg !== undefined) {
			if (neg > 0) {
				this.negative.set(negKey, neg - 1);
				return null;
			}
			this.negative.delete(negKey);
		}
		const image = this.scan(space, va, kernel);
		if (image) {
			table.insert(image);
			return image;
		}
		this.negative.set(negKey, NEGATIVE_RETRY_HITS);
		return null;
	}

	// unlike guestPe.findImageContaining this accepts a 32-bit image in a 64-bit space (WOW64)
	private scan(space: GuestAddressSpace, va: bigint, kernel: boolean): GuestImage | null {
		let page = va - (va % BigInt(PAGE));
		for (let i = 0; i < MAX_IMAGE_BACKSCAN_PAGES && page >= 0n; i++, page -= BigInt(PAGE)) {
			this.probes++;
			if (space.readU16(page) !== 0x5a4d) continue;
			const read = imageReaderAt(space, page);
			const img = parsePeImage(read);
			if (!img) continue;
			if (page + BigInt(img.sizeOfImage) <= va) return null;
			let name = (img.exportName || codeViewImageName(read) || `image@${page.toString(16)}`).toLowerCase();
			// native-subsystem user images (csrss, smss, autochk) are processes, not drivers
			if (!kernel && name.endsWith('.sys')) name = `${name.slice(0, -4)}.exe`;
			const symbols = [...img.exports.values()].filter((e) => !e.forwarder).map((e) => ({ rva: e.rva, name: e.name }));
			symbols.sort((a, b) => a.rva - b.rva);
			return { name, base: page, size: img.sizeOfImage, kernel, machine: img.machine, symbols };
		}
		return null;
	}
}

// structural view of the Cpu16 fields the profiler reads; never mutated
export interface ProfiledCpu {
	run(maxInstructions: number): number;
	eip: number;
	cpl: number;
	halted: boolean;
	pmode?: boolean;
	v86?: boolean;
	segCache: readonly { base: number }[];
	mmu: { cr0: number; cr3: number; cr4: number };
	isLongModeActive(): boolean;
	isLongMode64(): boolean;
	x64: {
		rip: bigint;
		cr3: bigint;
		cpl: number;
		halted: boolean;
		msr: { fsBase: bigint; gsBase: bigint };
	};
}

export interface ProfiledDisk {
	readSectors(lba: number, count: number): Uint8Array;
}

interface Bucket {
	module: string;
	kernel: boolean;
	insns: number;
	wallMs: number;
	samples: number;
	diskMs: number;
	hot: Map<string, number>;
}

const SREG_FS = 4;

export interface BootProfilerOptions {
	// keep every disk read (lba, count, ms) for offline file attribution
	recordDiskReads?: boolean;
	now?: () => number;
}

export class BootProfiler {
	readonly phys: { ram: Uint8Array; ramSize: number };
	readonly resolver = new GuestImageResolver();
	private readonly buckets = new Map<string, Bucket>();
	private readonly procBuckets = new Map<string, { insns: number; wallMs: number }>();
	private readonly procNames = new Map<string, string>();
	private readonly now: () => number;
	private readonly unhooks: (() => void)[] = [];
	readonly diskReads: DiskReadRecord[] = [];
	private readonly recordDiskReads: boolean;
	private diskMsInRun = 0;
	totalInsns = 0;
	totalWallMs = 0;
	idleWallMs = 0;
	diskMs = 0;
	diskBytes = 0;
	samples = 0;
	enabled = true;

	constructor(ram: Uint8Array, options: BootProfilerOptions = {}) {
		this.phys = { ram, ramSize: ram.length };
		this.now = options.now ?? (() => performance.now());
		this.recordDiskReads = options.recordDiskReads ?? true;
	}

	// wrap cpu.run on each instance; the class prototype and other machines are untouched
	attachCpu(cpu: ProfiledCpu): void {
		const original = cpu.run;
		const self = this;
		const wrapped = function (this: ProfiledCpu, maxInstructions: number): number {
			if (!self.enabled) return original.call(cpu, maxInstructions);
			const diskBefore = self.diskMsInRun;
			const t0 = self.now();
			const ran = original.call(cpu, maxInstructions);
			const dt = self.now() - t0;
			const diskDuring = self.diskMsInRun - diskBefore;
			self.sample(cpu, ran, Math.max(0, dt - diskDuring), diskDuring);
			return ran;
		};
		cpu.run = wrapped;
		this.unhooks.push(() => {
			cpu.run = original;
		});
	}

	attachDisk(disk: ProfiledDisk, sectorSize = 512): void {
		const original = disk.readSectors;
		const self = this;
		disk.readSectors = function (lba: number, count: number): Uint8Array {
			if (!self.enabled) return original.call(disk, lba, count);
			const t0 = self.now();
			const out = original.call(disk, lba, count);
			const dt = self.now() - t0;
			self.diskMsInRun += dt;
			self.diskMs += dt;
			self.diskBytes += count * sectorSize;
			if (self.recordDiskReads) self.diskReads.push({ lba, count, ms: dt });
			return out;
		};
		this.unhooks.push(() => {
			disk.readSectors = original;
		});
	}

	detach(): void {
		while (this.unhooks.length > 0) this.unhooks.pop()?.();
	}

	reset(): void {
		this.buckets.clear();
		this.procBuckets.clear();
		this.diskReads.length = 0;
		this.totalInsns = 0;
		this.totalWallMs = 0;
		this.idleWallMs = 0;
		this.diskMs = 0;
		this.diskBytes = 0;
		this.samples = 0;
	}

	// account one run() slice: `ran` instructions ending at the cpu's current EIP/RIP
	sample(cpu: ProfiledCpu, ran: number, computeMs: number, diskMs: number): void {
		this.samples++;
		this.totalWallMs += computeMs + diskMs;
		this.totalInsns += ran;
		const where = this.locate(cpu);
		if (ran === 0 && where.halted) {
			this.idleWallMs += computeMs;
		}
		const bucketName = where.halted && ran === 0 ? BUCKET_IDLE : where.module;
		let b = this.buckets.get(bucketName);
		if (!b) {
			b = { module: bucketName, kernel: where.kernel, insns: 0, wallMs: 0, samples: 0, diskMs: 0, hot: new Map() };
			this.buckets.set(bucketName, b);
		}
		b.insns += ran;
		b.wallMs += computeMs + diskMs;
		b.diskMs += diskMs;
		b.samples++;
		if (where.symbol) b.hot.set(where.symbol, (b.hot.get(where.symbol) ?? 0) + ran);
		if (where.process) {
			let p = this.procBuckets.get(where.process);
			if (!p) {
				p = { insns: 0, wallMs: 0 };
				this.procBuckets.set(where.process, p);
			}
			p.insns += ran;
			p.wallMs += computeMs + diskMs;
		}
	}

	private addressSpace(cpu: ProfiledCpu): GuestAddressSpace {
		const longMode = cpu.isLongModeActive();
		const paging: GuestPagingState = {
			cr0: cpu.mmu.cr0 >>> 0,
			// compatibility mode (WOW64) keeps the 64-bit tables in x64.cr3
			cr3: longMode ? (cpu.isLongMode64() ? cpu.x64.cr3 : BigInt(cpu.mmu.cr3 >>> 0)) : BigInt(cpu.mmu.cr3 >>> 0),
			cr4: cpu.mmu.cr4 >>> 0,
			longMode,
		};
		return new GuestAddressSpace(this.phys, paging);
	}

	locate(cpu: ProfiledCpu): { module: string; kernel: boolean; halted: boolean; process: string | null; symbol: string | null } {
		const long64 = cpu.isLongMode64();
		const halted = long64 ? cpu.x64.halted || cpu.halted : cpu.halted;
		if (!long64 && (cpu.mmu.cr0 & 1) === 0) {
			return { module: BUCKET_REAL, kernel: true, halted, process: null, symbol: null };
		}
		const space = this.addressSpace(cpu);
		let va: bigint;
		let kernel: boolean;
		if (long64) {
			va = cpu.x64.rip;
			kernel = (cpu.x64.cpl & 3) === 0;
		} else {
			va = BigInt(((cpu.segCache[1]?.base ?? 0) + cpu.eip) >>> 0);
			// ring 0 covers the boot loaders too (winload/ntldr run at cpl 0 below 2 GiB)
			kernel = (cpu.cpl & 3) === 0;
		}
		const image = this.resolver.resolve(space, va, kernel);
		const module = image ? image.name : kernel ? BUCKET_KERNEL_ANON : BUCKET_USER_ANON;
		const process = kernel ? null : this.processName(cpu, space, long64);
		const symbol = image && image.symbols.length > 0 ? nearestSymbol(image, Number(va - image.base)) : null;
		return { module, kernel, halted, process, symbol };
	}

	// user mode only: TEB -> PEB -> ImageBaseAddress -> that image's name
	private processName(cpu: ProfiledCpu, space: GuestAddressSpace, long64: boolean): string | null {
		const key = space.paging.cr3.toString(16);
		const cached = this.procNames.get(key);
		if (cached !== undefined) return cached;
		let base = -1n;
		if (long64) {
			const teb = cpu.x64.msr.gsBase;
			const peb = teb > 0n ? space.readPtr(teb + 0x60n) : -1n;
			base = peb > 0n ? space.readPtr(peb + 0x10n) : -1n;
		} else {
			const teb = cpu.segCache[SREG_FS]?.base ?? 0;
			const peb = teb > 0 ? space.readU32(BigInt((teb + 0x30) >>> 0)) : -1;
			const ib = peb > 0 ? space.readU32(BigInt((peb + 8) >>> 0)) : -1;
			base = ib > 0 ? BigInt(ib) : -1n;
		}
		const name = base > 0n ? (this.resolver.resolve(space, base, false)?.name ?? null) : null;
		// only cache successes: a process that is still starting has no PEB yet
		if (name) this.procNames.set(key, name);
		return name;
	}

	// cr3 values are reused after a process exits; forget cached process names on demand
	forgetProcesses(): void {
		this.procNames.clear();
	}

	report(diskByModule?: Map<string, { bytes: number; ms: number }>): BootProfileReport {
		const rows: ProfileRow[] = [];
		const insnTotal = Math.max(1, this.totalInsns);
		const wallTotal = Math.max(1e-9, this.totalWallMs);
		for (const b of this.buckets.values()) {
			const disk = diskByModule?.get(b.module);
			rows.push({
				module: b.module,
				kernel: b.kernel,
				insns: b.insns,
				wallMs: b.wallMs,
				samples: b.samples,
				insnPct: (100 * b.insns) / insnTotal,
				wallPct: (100 * b.wallMs) / wallTotal,
				diskBytes: disk?.bytes ?? 0,
				diskMs: (disk?.ms ?? 0) + b.diskMs,
				hot: [...b.hot.entries()]
					.sort((x, y) => y[1] - x[1])
					.slice(0, 8)
					.map(([symbol, insns]) => ({ symbol, insns })),
			});
		}
		if (diskByModule) {
			for (const [module, d] of diskByModule) {
				if (this.buckets.has(module)) continue;
				rows.push({ module, kernel: false, insns: 0, wallMs: 0, samples: 0, insnPct: 0, wallPct: 0, diskBytes: d.bytes, diskMs: d.ms, hot: [] });
			}
		}
		rows.sort((a, b) => b.insns - a.insns || b.wallMs - a.wallMs || b.diskBytes - a.diskBytes);
		const processes: ProcessRow[] = [];
		for (const [process, p] of this.procBuckets) {
			processes.push({ process, insns: p.insns, wallMs: p.wallMs, insnPct: (100 * p.insns) / insnTotal });
		}
		processes.sort((a, b) => b.insns - a.insns);
		return {
			totalInsns: this.totalInsns,
			totalWallMs: this.totalWallMs,
			idleWallMs: this.idleWallMs,
			diskMs: this.diskMs,
			diskBytes: this.diskBytes,
			samples: this.samples,
			rows,
			processes,
		};
	}
}

export function formatProfileTable(report: BootProfileReport, limit = 40, describe?: (module: string) => string): string {
	const lines: string[] = [];
	const pad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
	const lpad = (s: string, n: number): string => (s.length >= n ? s : ' '.repeat(n - s.length) + s);
	lines.push(
		`${pad('module', 30)} ${lpad('guest insns', 15)} ${lpad('% insns', 8)} ${lpad('wall s', 8)} ${lpad('% wall', 7)} ${lpad('disk KiB', 9)}  what`,
	);
	for (const r of report.rows.slice(0, limit)) {
		lines.push(
			`${pad(r.module, 30)} ${lpad(r.insns.toLocaleString('en-US'), 15)} ${lpad(r.insnPct.toFixed(2), 8)} ${lpad((r.wallMs / 1000).toFixed(2), 8)} ${lpad(r.wallPct.toFixed(1), 7)} ${lpad(Math.round(r.diskBytes / 1024).toString(), 9)}  ${describe ? describe(r.module) : ''}`,
		);
	}
	return lines.join('\n');
}
