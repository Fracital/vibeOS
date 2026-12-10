// vibeDOS Memory Extenders: XMS 3.0 (HIMEM.SYS), EMS 4.0 (EMM386), and DPMI 0.9 Host.

import type { DosMemory, MmioHandler } from './memory';

export const CB_XMS_ENTRY = 0x50;
export const CB_EMS_INT67 = 0x51;
export const CB_DPMI_ENTRY = 0x52;
export const CB_DPMI_INT31 = 0x53;

export const EMS_PAGE_FRAME_SEG = 0xE000;
export const EMS_PAGE_FRAME_PHYS = 0xE0000;
export const EMS_PAGE_SIZE = 16384; // 16 KiB
export const EMS_PHYS_PAGES = 4;

// Common CPU register interface compatible with Cpu16 and lightweight test harnesses.
export interface ExtenderCpu {
	ax: number;
	bx: number;
	cx: number;
	dx: number;
	si: number;
	di: number;
	bp: number;
	sp: number;
	es: number;
	ds: number;
	cs: number;
	ss: number;
	fs?: number;
	gs?: number;
	eax?: number;
	ebx?: number;
	ecx?: number;
	edx?: number;
	esi?: number;
	edi?: number;
	eflags?: number;
	setInterruptCarry?(cf: boolean): void;
}

function getAl(cpu: ExtenderCpu): number {
	return cpu.ax & 0xFF;
}

function setAl(cpu: ExtenderCpu, v: number): void {
	cpu.ax = (cpu.ax & 0xFF00) | (v & 0xFF);
}

function getAh(cpu: ExtenderCpu): number {
	return (cpu.ax >>> 8) & 0xFF;
}

function setAh(cpu: ExtenderCpu, v: number): void {
	cpu.ax = (cpu.ax & 0x00FF) | ((v & 0xFF) << 8);
}

function getBl(cpu: ExtenderCpu): number {
	return cpu.bx & 0xFF;
}

function setBl(cpu: ExtenderCpu, v: number): void {
	cpu.bx = (cpu.bx & 0xFF00) | (v & 0xFF);
}

function setBh(cpu: ExtenderCpu, v: number): void {
	cpu.bx = (cpu.bx & 0x00FF) | ((v & 0xFF) << 8);
}

function setCl(cpu: ExtenderCpu, v: number): void {
	cpu.cx = (cpu.cx & 0xFF00) | (v & 0xFF);
}

function setDl(cpu: ExtenderCpu, v: number): void {
	cpu.dx = (cpu.dx & 0xFF00) | (v & 0xFF);
}

function setDh(cpu: ExtenderCpu, v: number): void {
	cpu.dx = (cpu.dx & 0x00FF) | ((v & 0xFF) << 8);
}

function getEax(cpu: ExtenderCpu): number {
	return (cpu.eax !== undefined ? cpu.eax : cpu.ax) >>> 0;
}

function setEax(cpu: ExtenderCpu, v: number): void {
	const u = v >>> 0;
	if (cpu.eax !== undefined) cpu.eax = u;
	else cpu.ax = u & 0xFFFF;
}

function getEcx(cpu: ExtenderCpu): number {
	return (cpu.ecx !== undefined ? cpu.ecx : cpu.cx) >>> 0;
}

function setEcx(cpu: ExtenderCpu, v: number): void {
	const u = v >>> 0;
	if (cpu.ecx !== undefined) cpu.ecx = u;
	else cpu.cx = u & 0xFFFF;
}

function getEdx(cpu: ExtenderCpu): number {
	return (cpu.edx !== undefined ? cpu.edx : cpu.dx) >>> 0;
}

function setEdx(cpu: ExtenderCpu, v: number): void {
	const u = v >>> 0;
	if (cpu.edx !== undefined) cpu.edx = u;
	else cpu.dx = u & 0xFFFF;
}

function getEdi(cpu: ExtenderCpu): number {
	return (cpu.edi !== undefined ? cpu.edi : cpu.di) >>> 0;
}

function setCarry(cpu: ExtenderCpu, cf: boolean): void {
	if (typeof cpu.setInterruptCarry === 'function') {
		cpu.setInterruptCarry(cf);
	}
	if (cpu.eflags !== undefined) {
		if (cf) cpu.eflags |= 0x0001;
		else cpu.eflags &= ~0x0001;
	}
}

// ---------------------------------------------------------------------------
// XMS 3.0 Manager (HIMEM.SYS)
// ---------------------------------------------------------------------------

interface XmsEmb {
	handle: number;
	basePhys: number;
	sizeBytes: number;
	lockCount: number;
}

interface UmbBlock {
	seg: number;
	paragraphs: number;
}

export interface Xms3Options {
	poolBase?: number;
	poolSize?: number;
	maxHandles?: number;
}

export class Xms3Manager {
	private readonly memory: DosMemory;
	private readonly poolBase: number;
	private readonly poolEnd: number;
	private readonly maxHandles: number;
	private readonly embs = new Map<number, XmsEmb>();
	private nextHandle = 1;

	private hmaAllocated = false;
	private globalA20 = false;
	private localA20Count = 0;

	// Upper Memory Block (UMB) pool: 0xC800..0xDC00 (80 KiB)
	private readonly umbBaseSeg = 0xC800;
	private readonly umbEndSeg = 0xDC00;
	private readonly umbs = new Map<number, UmbBlock>();

	entrySeg = 0;
	entryOff = 0;

	constructor(memory: DosMemory, options?: Xms3Options) {
		this.memory = memory;
		const defaultBase = 0x110000;
		this.poolBase = options?.poolBase ?? defaultBase;
		const maxAvail = Math.max(0, memory.ramSize - this.poolBase);
		this.poolEnd = this.poolBase + Math.min(maxAvail, options?.poolSize ?? maxAvail);
		this.maxHandles = options?.maxHandles ?? 128;
	}

	install(cbId = CB_XMS_ENTRY): { seg: number; off: number } {
		const addr = this.memory.registerCallback<ExtenderCpu>(
			cbId,
			(cpu) => this.dispatchXms(cpu),
			'retf',
		);
		this.entrySeg = addr.seg;
		this.entryOff = addr.off;
		return addr;
	}

	// Handles INT 2Fh AX=4300h (install check) and AX=4310h (get entry point).
	handleInt2F(cpu: ExtenderCpu): boolean {
		const ax = cpu.ax & 0xFFFF;
		if (ax === 0x4300) {
			setAl(cpu, 0x80);
			return true;
		}
		if (ax === 0x4310) {
			cpu.es = this.entrySeg & 0xFFFF;
			cpu.bx = this.entryOff & 0xFFFF;
			return true;
		}
		return false;
	}

	getEmb(handle: number): XmsEmb | undefined {
		return this.embs.get(handle & 0xFFFF);
	}

	private getFreeRegions(): Array<{ start: number; size: number }> {
		const allocated = Array.from(this.embs.values()).sort((a, b) => a.basePhys - b.basePhys);
		const regions: Array<{ start: number; size: number }> = [];
		let cursor = this.poolBase;
		for (const emb of allocated) {
			if (emb.basePhys > cursor) {
				regions.push({ start: cursor, size: emb.basePhys - cursor });
			}
			cursor = Math.max(cursor, emb.basePhys + emb.sizeBytes);
		}
		if (cursor < this.poolEnd) {
			regions.push({ start: cursor, size: this.poolEnd - cursor });
		}
		return regions;
	}

	private findFreeSpace(sizeBytes: number): number {
		if (sizeBytes === 0) return this.poolBase;
		const regions = this.getFreeRegions();
		for (const r of regions) {
			if (r.size >= sizeBytes) return r.start;
		}
		return -1;
	}

	private allocateHandle(): number {
		if (this.embs.size >= this.maxHandles) return 0;
		for (let i = 0; i < this.maxHandles * 2; i++) {
			const h = this.nextHandle;
			this.nextHandle = this.nextHandle >= 0xFFFE ? 1 : this.nextHandle + 1;
			if (!this.embs.has(h)) return h;
		}
		return 0;
	}

	dispatchXms(cpu: ExtenderCpu): void {
		const fn = getAh(cpu);
		switch (fn) {
			case 0x00: // Get XMS Version
				cpu.ax = 0x0300; // XMS 3.00
				cpu.bx = 0x030A; // Driver revision 3.10
				cpu.dx = 0x0001; // HMA exists
				return;

			case 0x01: // Request HMA
				if (this.hmaAllocated) {
					cpu.ax = 0;
					setBl(cpu, 0x91); // HMA already in use
					return;
				}
				this.hmaAllocated = true;
				cpu.ax = 1;
				return;

			case 0x02: // Release HMA
				if (!this.hmaAllocated) {
					cpu.ax = 0;
					setBl(cpu, 0x93); // HMA not allocated
					return;
				}
				this.hmaAllocated = false;
				cpu.ax = 1;
				return;

			case 0x03: // Global Enable A20
				this.globalA20 = true;
				this.memory.a20Enabled = true;
				cpu.ax = 1;
				return;

			case 0x04: // Global Disable A20
				this.globalA20 = false;
				if (this.localA20Count === 0) {
					this.memory.a20Enabled = false;
				}
				cpu.ax = 1;
				return;

			case 0x05: // Local Enable A20
				this.localA20Count++;
				this.memory.a20Enabled = true;
				cpu.ax = 1;
				return;

			case 0x06: // Local Disable A20
				if (this.localA20Count > 0) this.localA20Count--;
				if (this.localA20Count === 0 && !this.globalA20) {
					this.memory.a20Enabled = false;
				}
				cpu.ax = 1;
				return;

			case 0x07: // Query A20
				cpu.ax = this.memory.a20Enabled ? 1 : 0;
				setBl(cpu, 0x00);
				return;

			case 0x08: { // Query Free Extended Memory (16-bit KiB)
				const { largestKb, totalKb } = this.queryFreeKb();
				cpu.ax = Math.min(0xFFFF, largestKb);
				cpu.dx = Math.min(0xFFFF, totalKb);
				setBl(cpu, totalKb === 0 ? 0xA0 : 0x00);
				return;
			}

			case 0x88: { // Query Any Free Extended Memory (XMS 3.0, 32-bit KiB)
				const { largestKb, totalKb } = this.queryFreeKb();
				setEax(cpu, largestKb);
				setEdx(cpu, totalKb);
				setEcx(cpu, this.poolEnd > 0 ? this.poolEnd - 1 : 0);
				setBl(cpu, totalKb === 0 ? 0xA0 : 0x00);
				return;
			}

			case 0x09: // Allocate EMB (DX = KiB)
				this.handleAllocEmb(cpu, cpu.dx & 0xFFFF);
				return;

			case 0x89: // Allocate Any EMB (EDX = KiB)
				this.handleAllocEmb(cpu, getEdx(cpu));
				return;

			case 0x0A: { // Free EMB (DX = handle)
				const handle = cpu.dx & 0xFFFF;
				const emb = this.embs.get(handle);
				if (!emb) {
					cpu.ax = 0;
					setBl(cpu, 0xA2); // Invalid handle
					return;
				}
				if (emb.lockCount > 0) {
					cpu.ax = 0;
					setBl(cpu, 0xAB); // Handle is locked
					return;
				}
				this.embs.delete(handle);
				cpu.ax = 1;
				return;
			}

			case 0x0B: // Move EMB (DS:SI -> 16-byte move structure)
				this.handleMoveEmb(cpu);
				return;

			case 0x0C: { // Lock EMB (DX = handle -> DX:BX = 32-bit linear address)
				const handle = cpu.dx & 0xFFFF;
				const emb = this.embs.get(handle);
				if (!emb) {
					cpu.ax = 0;
					setBl(cpu, 0xA2);
					return;
				}
				if (emb.lockCount >= 255) {
					cpu.ax = 0;
					setBl(cpu, 0xAC); // Lock count overflow
					return;
				}
				emb.lockCount++;
				cpu.ax = 1;
				cpu.dx = (emb.basePhys >>> 16) & 0xFFFF;
				cpu.bx = emb.basePhys & 0xFFFF;
				return;
			}

			case 0x0D: { // Unlock EMB (DX = handle)
				const handle = cpu.dx & 0xFFFF;
				const emb = this.embs.get(handle);
				if (!emb) {
					cpu.ax = 0;
					setBl(cpu, 0xA2);
					return;
				}
				if (emb.lockCount === 0) {
					cpu.ax = 0;
					setBl(cpu, 0xAA); // Not locked
					return;
				}
				emb.lockCount--;
				cpu.ax = 1;
				return;
			}

			case 0x0E: { // Get EMB Handle Information (DX = handle)
				const handle = cpu.dx & 0xFFFF;
				const emb = this.embs.get(handle);
				if (!emb) {
					cpu.ax = 0;
					setBl(cpu, 0xA2);
					return;
				}
				cpu.ax = 1;
				setBh(cpu, emb.lockCount & 0xFF);
				setBl(cpu, Math.min(255, this.maxHandles - this.embs.size));
				cpu.dx = Math.min(0xFFFF, Math.floor(emb.sizeBytes / 1024));
				return;
			}

			case 0x0F: // Reallocate EMB (DX = handle, BX = new size KiB)
				this.handleReallocEmb(cpu, cpu.dx & 0xFFFF, cpu.bx & 0xFFFF);
				return;

			case 0x10: // Request UMB (DX = paragraphs)
				this.handleRequestUmb(cpu, cpu.dx & 0xFFFF);
				return;

			case 0x11: { // Release UMB (DX = seg)
				const seg = cpu.dx & 0xFFFF;
				if (!this.umbs.has(seg)) {
					cpu.ax = 0;
					setBl(cpu, 0xB2); // Invalid UMB segment
					return;
				}
				this.umbs.delete(seg);
				cpu.ax = 1;
				return;
			}

			case 0x12: // Reallocate UMB (DX = seg, BX = new paragraphs)
				this.handleReallocUmb(cpu, cpu.dx & 0xFFFF, cpu.bx & 0xFFFF);
				return;

			default:
				cpu.ax = 0;
				setBl(cpu, 0x80); // Function not implemented
				return;
		}
	}

	private queryFreeKb(): { largestKb: number; totalKb: number } {
		const regions = this.getFreeRegions();
		let largest = 0;
		let total = 0;
		for (const r of regions) {
			if (r.size > largest) largest = r.size;
			total += r.size;
		}
		return {
			largestKb: Math.floor(largest / 1024),
			totalKb: Math.floor(total / 1024),
		};
	}

	private handleAllocEmb(cpu: ExtenderCpu, sizeKb: number): void {
		const sizeBytes = sizeKb * 1024;
		const handle = this.allocateHandle();
		if (handle === 0) {
			cpu.ax = 0;
			setBl(cpu, 0xA1); // All handles allocated
			return;
		}
		const basePhys = this.findFreeSpace(sizeBytes);
		if (basePhys < 0) {
			cpu.ax = 0;
			setBl(cpu, 0xA0); // Out of extended memory
			return;
		}
		this.embs.set(handle, {
			handle,
			basePhys,
			sizeBytes,
			lockCount: 0,
		});
		cpu.ax = 1;
		cpu.dx = handle & 0xFFFF;
	}

	private handleReallocEmb(cpu: ExtenderCpu, handle: number, newSizeKb: number): void {
		const emb = this.embs.get(handle);
		if (!emb) {
			cpu.ax = 0;
			setBl(cpu, 0xA2);
			return;
		}
		if (emb.lockCount > 0) {
			cpu.ax = 0;
			setBl(cpu, 0xAB);
			return;
		}
		const newBytes = newSizeKb * 1024;
		if (newBytes <= emb.sizeBytes) {
			emb.sizeBytes = newBytes;
			cpu.ax = 1;
			return;
		}

		// Temporarily remove to check if we can grow in-place or relocate.
		this.embs.delete(handle);
		const newBase = this.findFreeSpace(newBytes);
		if (newBase < 0) {
			this.embs.set(handle, emb);
			cpu.ax = 0;
			setBl(cpu, 0xA0);
			return;
		}
		if (newBase !== emb.basePhys && emb.sizeBytes > 0) {
			const saved = new Uint8Array(emb.sizeBytes);
			for (let i = 0; i < emb.sizeBytes; i++) {
				saved[i] = this.memory.readPhys8(emb.basePhys + i);
			}
			for (let i = 0; i < emb.sizeBytes; i++) {
				this.memory.writePhys8(newBase + i, saved[i]);
			}
		}
		emb.basePhys = newBase;
		emb.sizeBytes = newBytes;
		this.embs.set(handle, emb);
		cpu.ax = 1;
	}

	private handleMoveEmb(cpu: ExtenderCpu): void {
		const structPhys = this.memory.physAddr(cpu.ds, cpu.si);
		const length = this.memory.readPhys32(structPhys);
		const srcHandle = this.memory.readPhys16(structPhys + 4);
		const srcOff = this.memory.readPhys32(structPhys + 6);
		const dstHandle = this.memory.readPhys16(structPhys + 10);
		const dstOff = this.memory.readPhys32(structPhys + 12);

		if ((length & 1) !== 0) {
			cpu.ax = 0;
			setBl(cpu, 0xA7); // Invalid length (must be even per XMS spec)
			return;
		}

		let srcPhys: number;
		if (srcHandle === 0) {
			const off = srcOff & 0xFFFF;
			const seg = (srcOff >>> 16) & 0xFFFF;
			srcPhys = ((seg << 4) + off) >>> 0;
		} else {
			const emb = this.embs.get(srcHandle);
			if (!emb) {
				cpu.ax = 0;
				setBl(cpu, 0xA3); // Source handle invalid
				return;
			}
			if (srcOff + length > emb.sizeBytes) {
				cpu.ax = 0;
				setBl(cpu, 0xA4); // Source offset invalid
				return;
			}
			srcPhys = (emb.basePhys + srcOff) >>> 0;
		}

		let dstPhys: number;
		if (dstHandle === 0) {
			const off = dstOff & 0xFFFF;
			const seg = (dstOff >>> 16) & 0xFFFF;
			dstPhys = ((seg << 4) + off) >>> 0;
		} else {
			const emb = this.embs.get(dstHandle);
			if (!emb) {
				cpu.ax = 0;
				setBl(cpu, 0xA5); // Destination handle invalid
				return;
			}
			if (dstOff + length > emb.sizeBytes) {
				cpu.ax = 0;
				setBl(cpu, 0xA6); // Destination offset invalid
				return;
			}
			dstPhys = (emb.basePhys + dstOff) >>> 0;
		}

		if (length > 0) {
			const tmp = new Uint8Array(length);
			for (let i = 0; i < length; i++) {
				tmp[i] = this.memory.readPhys8((srcPhys + i) >>> 0);
			}
			for (let i = 0; i < length; i++) {
				this.memory.writePhys8((dstPhys + i) >>> 0, tmp[i]);
			}
		}

		cpu.ax = 1;
	}

	private getFreeUmbRegions(): Array<{ seg: number; paragraphs: number }> {
		const sorted = Array.from(this.umbs.values()).sort((a, b) => a.seg - b.seg);
		const regions: Array<{ seg: number; paragraphs: number }> = [];
		let cursor = this.umbBaseSeg;
		for (const u of sorted) {
			if (u.seg > cursor) {
				regions.push({ seg: cursor, paragraphs: u.seg - cursor });
			}
			cursor = Math.max(cursor, u.seg + u.paragraphs);
		}
		if (cursor < this.umbEndSeg) {
			regions.push({ seg: cursor, paragraphs: this.umbEndSeg - cursor });
		}
		return regions;
	}

	private handleRequestUmb(cpu: ExtenderCpu, reqParas: number): void {
		const regions = this.getFreeUmbRegions();
		let largest = 0;
		for (const r of regions) {
			if (r.paragraphs > largest) largest = r.paragraphs;
			if (r.paragraphs >= reqParas) {
				this.umbs.set(r.seg, { seg: r.seg, paragraphs: reqParas });
				cpu.ax = 1;
				cpu.bx = r.seg & 0xFFFF;
				cpu.dx = reqParas & 0xFFFF;
				return;
			}
		}
		cpu.ax = 0;
		setBl(cpu, largest === 0 ? 0xB1 : 0xB0);
		cpu.dx = largest & 0xFFFF;
	}

	private handleReallocUmb(cpu: ExtenderCpu, seg: number, newParas: number): void {
		const block = this.umbs.get(seg);
		if (!block) {
			cpu.ax = 0;
			setBl(cpu, 0xB2);
			return;
		}
		if (newParas <= block.paragraphs) {
			block.paragraphs = newParas;
			cpu.ax = 1;
			return;
		}
		// Check if contiguous free space follows this block.
		let nextSeg = this.umbEndSeg;
		for (const other of this.umbs.values()) {
			if (other.seg > seg && other.seg < nextSeg) {
				nextSeg = other.seg;
			}
		}
		const maxParas = nextSeg - seg;
		if (newParas <= maxParas) {
			block.paragraphs = newParas;
			cpu.ax = 1;
			return;
		}
		cpu.ax = 0;
		setBl(cpu, 0xB0);
		cpu.dx = maxParas & 0xFFFF;
	}
}

// ---------------------------------------------------------------------------
// EMS 4.0 Manager (EMM386)
// ---------------------------------------------------------------------------

interface EmsHandle {
	handle: number;
	name: Uint8Array; // 8-byte ASCII name
	pages: Uint8Array[];
}

interface EmsPageSlot {
	handle: number;
	logicalPage: number;
	data: Uint8Array | null;
}

export interface Ems4Options {
	totalPages?: number;
	maxHandles?: number;
}

export class Ems4Manager {
	private readonly memory: DosMemory;
	readonly totalPages: number;
	private readonly maxHandles: number;
	private readonly handles = new Map<number, EmsHandle>();
	private readonly savedMaps = new Map<number, Array<{ handle: number; logicalPage: number }>>();
	private readonly physSlots: EmsPageSlot[] = [];
	private nextHandle = 1;

	constructor(memory: DosMemory, options?: Ems4Options) {
		this.memory = memory;
		this.totalPages = options?.totalPages ?? 512; // 8 MiB default (512 * 16 KiB)
		this.maxHandles = options?.maxHandles ?? 64;
		for (let i = 0; i < EMS_PHYS_PAGES; i++) {
			this.physSlots.push({ handle: -1, logicalPage: -1, data: null });
		}
		// Handle 0 is the OS/system handle per EMS 4.0 spec.
		this.handles.set(0, {
			handle: 0,
			name: new Uint8Array(8),
			pages: [],
		});
	}

	install(cbId = CB_EMS_INT67): { seg: number; off: number } {
		const mmio: MmioHandler = {
			read8: (offset: number) => {
				const slotIdx = (offset >>> 14) & 0x03;
				const pageOff = offset & 0x3FFF;
				const data = this.physSlots[slotIdx].data;
				return data !== null ? data[pageOff] : 0xFF;
			},
			write8: (offset: number, value: number) => {
				const slotIdx = (offset >>> 14) & 0x03;
				const pageOff = offset & 0x3FFF;
				const data = this.physSlots[slotIdx].data;
				if (data !== null) {
					data[pageOff] = value & 0xFF;
				}
			},
		};
		this.memory.registerMmio(EMS_PAGE_FRAME_PHYS, EMS_PHYS_PAGES * EMS_PAGE_SIZE, mmio);

		// Write the standard "EMMXXXX0" signature at F000:000A for EMS driver detection.
		const sig = 'EMMXXXX0';
		for (let i = 0; i < sig.length; i++) {
			this.memory.writeRom8(0xF000A + i, sig.charCodeAt(i));
		}

		return this.memory.installInterruptCallback<ExtenderCpu>(
			0x67,
			cbId,
			(cpu) => this.handleInt67(cpu),
		);
	}

	getAllocatedPages(): number {
		let sum = 0;
		for (const h of this.handles.values()) {
			sum += h.pages.length;
		}
		return sum;
	}

	getFreePages(): number {
		return Math.max(0, this.totalPages - this.getAllocatedPages());
	}

	private allocateHandleId(): number {
		if (this.handles.size >= this.maxHandles) return -1;
		for (let i = 0; i < this.maxHandles * 2; i++) {
			const h = this.nextHandle;
			this.nextHandle = this.nextHandle >= 0xFE ? 1 : this.nextHandle + 1;
			if (!this.handles.has(h)) return h;
		}
		return -1;
	}

	private mapPhysicalPage(physPage: number, handleId: number, logicalPage: number): number {
		if (physPage < 0 || physPage >= EMS_PHYS_PAGES) {
			return 0x8B; // Illegal physical page
		}
		const h = this.handles.get(handleId);
		if (!h) {
			return 0x83; // Invalid handle
		}
		if (logicalPage === 0xFFFF) {
			this.physSlots[physPage] = { handle: -1, logicalPage: -1, data: null };
			return 0x00;
		}
		if (logicalPage < 0 || logicalPage >= h.pages.length) {
			return 0x8A; // Logical page out of range
		}
		this.physSlots[physPage] = {
			handle: handleId,
			logicalPage,
			data: h.pages[logicalPage],
		};
		return 0x00;
	}

	handleInt67(cpu: ExtenderCpu): void {
		const fn = getAh(cpu);
		switch (fn) {
			case 0x40: // Get Manager Status
				setAh(cpu, 0x00);
				return;

			case 0x41: // Get Page Frame Segment
				cpu.bx = EMS_PAGE_FRAME_SEG;
				setAh(cpu, 0x00);
				return;

			case 0x42: // Get Unallocated Page Count
				cpu.bx = this.getFreePages() & 0xFFFF;
				cpu.dx = this.totalPages & 0xFFFF;
				setAh(cpu, 0x00);
				return;

			case 0x43: { // Allocate Handle and Pages
				const req = cpu.bx & 0xFFFF;
				if (req === 0) {
					setAh(cpu, 0x89); // Zero pages requested
					return;
				}
				if (req > this.totalPages) {
					setAh(cpu, 0x87); // Exceeds total pages
					return;
				}
				if (req > this.getFreePages()) {
					setAh(cpu, 0x88); // Exceeds unallocated pages
					return;
				}
				const id = this.allocateHandleId();
				if (id < 0) {
					setAh(cpu, 0x85); // No free handles
					return;
				}
				const pages: Uint8Array[] = [];
				for (let i = 0; i < req; i++) {
					pages.push(new Uint8Array(EMS_PAGE_SIZE));
				}
				this.handles.set(id, { handle: id, name: new Uint8Array(8), pages });
				cpu.dx = id & 0xFFFF;
				setAh(cpu, 0x00);
				return;
			}

			case 0x44: { // Map/Unmap Handle Page
				const physPage = getAl(cpu);
				const logicalPage = cpu.bx & 0xFFFF;
				const handleId = cpu.dx & 0xFFFF;
				setAh(cpu, this.mapPhysicalPage(physPage, handleId, logicalPage));
				return;
			}

			case 0x45: { // Deallocate Handle and Pages
				const handleId = cpu.dx & 0xFFFF;
				if (handleId === 0 || !this.handles.has(handleId)) {
					setAh(cpu, 0x83);
					return;
				}
				for (let i = 0; i < EMS_PHYS_PAGES; i++) {
					if (this.physSlots[i].handle === handleId) {
						this.physSlots[i] = { handle: -1, logicalPage: -1, data: null };
					}
				}
				this.savedMaps.delete(handleId);
				this.handles.delete(handleId);
				setAh(cpu, 0x00);
				return;
			}

			case 0x46: // Get EMM Version (4.0 -> 0x40)
				setAl(cpu, 0x40);
				setAh(cpu, 0x00);
				return;

			case 0x47: { // Save Page Map
				const handleId = cpu.dx & 0xFFFF;
				if (!this.handles.has(handleId)) {
					setAh(cpu, 0x83);
					return;
				}
				if (this.savedMaps.has(handleId)) {
					setAh(cpu, 0x8D); // Map already saved for handle
					return;
				}
				this.savedMaps.set(
					handleId,
					this.physSlots.map((s) => ({ handle: s.handle, logicalPage: s.logicalPage })),
				);
				setAh(cpu, 0x00);
				return;
			}

			case 0x48: { // Restore Page Map
				const handleId = cpu.dx & 0xFFFF;
				const saved = this.savedMaps.get(handleId);
				if (!saved) {
					setAh(cpu, this.handles.has(handleId) ? 0x8E : 0x83);
					return;
				}
				for (let i = 0; i < EMS_PHYS_PAGES; i++) {
					const entry = saved[i];
					if (entry.handle < 0) {
						this.physSlots[i] = { handle: -1, logicalPage: -1, data: null };
					} else {
						this.mapPhysicalPage(i, entry.handle, entry.logicalPage);
					}
				}
				this.savedMaps.delete(handleId);
				setAh(cpu, 0x00);
				return;
			}

			case 0x4B: // Get Handle Count
				cpu.bx = this.handles.size & 0xFFFF;
				setAh(cpu, 0x00);
				return;

			case 0x4C: { // Get Handle Pages
				const h = this.handles.get(cpu.dx & 0xFFFF);
				if (!h) {
					setAh(cpu, 0x83);
					return;
				}
				cpu.bx = h.pages.length & 0xFFFF;
				setAh(cpu, 0x00);
				return;
			}

			case 0x4D: { // Get All Handle Pages
				let off = cpu.di & 0xFFFF;
				const seg = cpu.es & 0xFFFF;
				let count = 0;
				for (const h of this.handles.values()) {
					this.memory.writeSeg16(seg, off, h.handle);
					this.memory.writeSeg16(seg, (off + 2) & 0xFFFF, h.pages.length);
					off = (off + 4) & 0xFFFF;
					count++;
				}
				cpu.bx = count & 0xFFFF;
				setAh(cpu, 0x00);
				return;
			}

			case 0x50: { // Map/Unmap Multiple Handle Pages
				const subfn = getAl(cpu);
				const count = cpu.cx & 0xFFFF;
				const handleId = cpu.dx & 0xFFFF;
				const seg = cpu.ds & 0xFFFF;
				let off = cpu.si & 0xFFFF;
				for (let i = 0; i < count; i++) {
					const logPage = this.memory.readSeg16(seg, off);
					const physVal = this.memory.readSeg16(seg, (off + 2) & 0xFFFF);
					off = (off + 4) & 0xFFFF;
					const physIdx = subfn === 1
						? Math.floor((physVal - EMS_PAGE_FRAME_SEG) / 0x0400)
						: physVal;
					const rc = this.mapPhysicalPage(physIdx, handleId, logPage);
					if (rc !== 0) {
						setAh(cpu, rc);
						return;
					}
				}
				setAh(cpu, 0x00);
				return;
			}

			case 0x51: { // Reallocate Pages
				const handleId = cpu.dx & 0xFFFF;
				const newCount = cpu.bx & 0xFFFF;
				const h = this.handles.get(handleId);
				if (!h) {
					setAh(cpu, 0x83);
					return;
				}
				const diff = newCount - h.pages.length;
				if (diff > this.getFreePages()) {
					setAh(cpu, 0x88);
					return;
				}
				if (diff > 0) {
					for (let i = 0; i < diff; i++) {
						h.pages.push(new Uint8Array(EMS_PAGE_SIZE));
					}
				} else if (diff < 0) {
					h.pages.length = newCount;
					for (let i = 0; i < EMS_PHYS_PAGES; i++) {
						if (this.physSlots[i].handle === handleId && this.physSlots[i].logicalPage >= newCount) {
							this.physSlots[i] = { handle: -1, logicalPage: -1, data: null };
						}
					}
				}
				cpu.bx = h.pages.length & 0xFFFF;
				setAh(cpu, 0x00);
				return;
			}

			case 0x53: { // Get/Set Handle Name
				const subfn = getAl(cpu);
				const h = this.handles.get(cpu.dx & 0xFFFF);
				if (!h) {
					setAh(cpu, 0x83);
					return;
				}
				if (subfn === 0) {
					for (let i = 0; i < 8; i++) {
						this.memory.writeSeg8(cpu.es, (cpu.di + i) & 0xFFFF, h.name[i]);
					}
					setAh(cpu, 0x00);
					return;
				}
				if (subfn === 1) {
					for (let i = 0; i < 8; i++) {
						h.name[i] = this.memory.readSeg8(cpu.ds, (cpu.si + i) & 0xFFFF);
					}
					setAh(cpu, 0x00);
					return;
				}
				setAh(cpu, 0x8F);
				return;
			}

			case 0x57: // Move/Exchange Memory Region
				setAh(cpu, this.handleMoveExchange(cpu, getAl(cpu) === 1));
				return;

			case 0x58: { // Get Mappable Physical Address Array
				const subfn = getAl(cpu);
				if (subfn === 0) {
					let off = cpu.di & 0xFFFF;
					for (let i = 0; i < EMS_PHYS_PAGES; i++) {
						this.memory.writeSeg16(cpu.es, off, EMS_PAGE_FRAME_SEG + i * 0x0400);
						this.memory.writeSeg16(cpu.es, (off + 2) & 0xFFFF, i);
						off = (off + 4) & 0xFFFF;
					}
				}
				cpu.cx = EMS_PHYS_PAGES;
				setAh(cpu, 0x00);
				return;
			}

			default:
				setAh(cpu, 0x84); // Undefined function
				return;
		}
	}

	private readEmsRegionByte(
		type: number,
		handleId: number,
		baseOff: number,
		segOrPage: number,
		idx: number,
	): number {
		if (type === 0) {
			const phys = (((segOrPage & 0xFFFF) << 4) + (baseOff & 0xFFFF) + idx) >>> 0;
			return this.memory.readPhys8(phys);
		}
		const h = this.handles.get(handleId);
		if (!h) return 0;
		const linear = segOrPage * EMS_PAGE_SIZE + baseOff + idx;
		const pageIdx = Math.floor(linear / EMS_PAGE_SIZE);
		const pageOff = linear % EMS_PAGE_SIZE;
		if (pageIdx < 0 || pageIdx >= h.pages.length) return 0;
		return h.pages[pageIdx][pageOff];
	}

	private writeEmsRegionByte(
		type: number,
		handleId: number,
		baseOff: number,
		segOrPage: number,
		idx: number,
		val: number,
	): void {
		if (type === 0) {
			const phys = (((segOrPage & 0xFFFF) << 4) + (baseOff & 0xFFFF) + idx) >>> 0;
			this.memory.writePhys8(phys, val & 0xFF);
			return;
		}
		const h = this.handles.get(handleId);
		if (!h) return;
		const linear = segOrPage * EMS_PAGE_SIZE + baseOff + idx;
		const pageIdx = Math.floor(linear / EMS_PAGE_SIZE);
		const pageOff = linear % EMS_PAGE_SIZE;
		if (pageIdx < 0 || pageIdx >= h.pages.length) return;
		h.pages[pageIdx][pageOff] = val & 0xFF;
	}

	private handleMoveExchange(cpu: ExtenderCpu, isExchange: boolean): number {
		const p = this.memory.physAddr(cpu.ds, cpu.si);
		const length = this.memory.readPhys32(p);
		const srcType = this.memory.readPhys8(p + 4);
		const srcHandle = this.memory.readPhys16(p + 5);
		const srcOff = this.memory.readPhys16(p + 7);
		const srcSegOrPage = this.memory.readPhys16(p + 9);
		const dstType = this.memory.readPhys8(p + 11);
		const dstHandle = this.memory.readPhys16(p + 12);
		const dstOff = this.memory.readPhys16(p + 14);
		const dstSegOrPage = this.memory.readPhys16(p + 16);

		if (srcType === 1 && !this.handles.has(srcHandle)) return 0x83;
		if (dstType === 1 && !this.handles.has(dstHandle)) return 0x83;

		const srcBuf = new Uint8Array(length);
		for (let i = 0; i < length; i++) {
			srcBuf[i] = this.readEmsRegionByte(srcType, srcHandle, srcOff, srcSegOrPage, i);
		}
		if (isExchange) {
			const dstBuf = new Uint8Array(length);
			for (let i = 0; i < length; i++) {
				dstBuf[i] = this.readEmsRegionByte(dstType, dstHandle, dstOff, dstSegOrPage, i);
			}
			for (let i = 0; i < length; i++) {
				this.writeEmsRegionByte(srcType, srcHandle, srcOff, srcSegOrPage, i, dstBuf[i]);
			}
		}
		for (let i = 0; i < length; i++) {
			this.writeEmsRegionByte(dstType, dstHandle, dstOff, dstSegOrPage, i, srcBuf[i]);
		}
		return 0x00;
	}
}

// ---------------------------------------------------------------------------
// DPMI 0.9 Host State (INT 2Fh AX=1687h + INT 31h)
// ---------------------------------------------------------------------------

export interface DpmiDescriptor {
	selector: number;
	base: number;
	limit: number;
	access: number; // Access rights byte (type + S + DPL + P)
	extFlags: number; // Upper nibble of byte 6 (G, D/B, 0, AVL)
}

interface DpmiDosBlock {
	selector: number;
	seg: number;
	paragraphs: number;
}

interface DpmiMemBlock {
	handle: number;
	base: number;
	size: number;
}

export interface DpmiRealModeRegs {
	edi: number;
	esi: number;
	ebp: number;
	ebx: number;
	edx: number;
	ecx: number;
	eax: number;
	flags: number;
	es: number;
	ds: number;
	fs: number;
	gs: number;
	ip: number;
	cs: number;
	sp: number;
	ss: number;
}

export interface Dpmi09Options {
	extPoolBase?: number;
	extPoolSize?: number;
	onSimulateRealModeInt?: (intNum: number, regs: DpmiRealModeRegs) => void;
}

export class Dpmi09Host {
	private readonly memory: DosMemory;
	private readonly descriptors = new Map<number, DpmiDescriptor>();
	private readonly dosBlocks = new Map<number, DpmiDosBlock>();
	private readonly memBlocks = new Map<number, DpmiMemBlock>();
	private readonly pmIntVectors = new Map<number, { sel: number; off: number }>();
	private readonly excVectors = new Map<number, { sel: number; off: number }>();

	private nextLdtIdx = 1;
	private nextMemHandle = 1;
	private readonly dosBaseSeg = 0x5000;
	private readonly dosEndSeg = 0x9F00;
	private readonly extPoolBase: number;
	private readonly extPoolEnd: number;
	private readonly onSimulateRealModeInt?: (intNum: number, regs: DpmiRealModeRegs) => void;

	protectedModeActive = false;
	entrySeg = 0;
	entryOff = 0;

	constructor(memory: DosMemory, options?: Dpmi09Options) {
		this.memory = memory;
		const defaultExtBase = Math.min(memory.ramSize, 0x200000);
		this.extPoolBase = options?.extPoolBase ?? defaultExtBase;
		const avail = Math.max(0, memory.ramSize - this.extPoolBase);
		this.extPoolEnd = this.extPoolBase + Math.min(avail, options?.extPoolSize ?? avail);
		this.onSimulateRealModeInt = options?.onSimulateRealModeInt;
	}

	install(entryCbId = CB_DPMI_ENTRY, int31CbId = CB_DPMI_INT31): void {
		const entry = this.memory.registerCallback<ExtenderCpu>(
			entryCbId,
			(cpu) => {
				this.protectedModeActive = true;
				setCarry(cpu, false);
			},
			'retf',
		);
		this.entrySeg = entry.seg;
		this.entryOff = entry.off;

		this.memory.installInterruptCallback<ExtenderCpu>(
			0x31,
			int31CbId,
			(cpu) => this.handleInt31(cpu),
		);
	}

	// Handles INT 2Fh AX=1687h (DPMI installation check).
	handleInt2F(cpu: ExtenderCpu): boolean {
		if ((cpu.ax & 0xFFFF) !== 0x1687) return false;
		cpu.ax = 0x0000; // DPMI present
		cpu.bx = 0x0001; // 32-bit programs supported
		setCl(cpu, 0x03); // 386 processor
		cpu.dx = 0x005A; // DPMI 0.90
		cpu.si = 0x0001; // 1 paragraph private data required
		cpu.es = this.entrySeg & 0xFFFF;
		cpu.di = this.entryOff & 0xFFFF;
		return true;
	}

	getDescriptor(selector: number): DpmiDescriptor | undefined {
		return this.descriptors.get(selector & 0xFFFF);
	}

	private allocSelectors(count: number): number {
		if (count <= 0) return -1;
		// Find contiguous free LDT indices.
		for (let start = this.nextLdtIdx; start + count < 8192; start++) {
			let ok = true;
			for (let i = 0; i < count; i++) {
				const sel = ((start + i) << 3) | 0x07;
				if (this.descriptors.has(sel)) {
					ok = false;
					break;
				}
			}
			if (ok) {
				for (let i = 0; i < count; i++) {
					const sel = ((start + i) << 3) | 0x07;
					this.descriptors.set(sel, {
						selector: sel,
						base: 0,
						limit: 0,
						access: 0xF2, // Present, DPL=3, data RW
						extFlags: 0x40, // 32-bit default
					});
				}
				this.nextLdtIdx = start + count;
				return (start << 3) | 0x07;
			}
		}
		return -1;
	}

	private encodeRawDescriptor(desc: DpmiDescriptor): Uint8Array {
		const raw = new Uint8Array(8);
		const gran = desc.limit > 0xFFFFF ? 0x80 : 0x00;
		const lim = gran ? (desc.limit >>> 12) : desc.limit;
		raw[0] = lim & 0xFF;
		raw[1] = (lim >>> 8) & 0xFF;
		raw[2] = desc.base & 0xFF;
		raw[3] = (desc.base >>> 8) & 0xFF;
		raw[4] = (desc.base >>> 16) & 0xFF;
		raw[5] = desc.access & 0xFF;
		raw[6] = ((desc.extFlags & 0x70) | gran) | ((lim >>> 16) & 0x0F);
		raw[7] = (desc.base >>> 24) & 0xFF;
		return raw;
	}

	private decodeRawDescriptor(selector: number, raw: Uint8Array): DpmiDescriptor {
		const base = (raw[2] | (raw[3] << 8) | (raw[4] << 16) | (raw[7] << 24)) >>> 0;
		const limRaw = raw[0] | (raw[1] << 8) | ((raw[6] & 0x0F) << 16);
		const gran = (raw[6] & 0x80) !== 0;
		const limit = gran ? (((limRaw << 12) | 0xFFF) >>> 0) : limRaw;
		return {
			selector,
			base,
			limit,
			access: raw[5] & 0xFF,
			extFlags: raw[6] & 0xF0,
		};
	}

	private esBufferPhys(cpu: ExtenderCpu): number {
		const sel = cpu.es & 0xFFFF;
		const desc = this.descriptors.get(sel);
		const off = getEdi(cpu);
		if (desc) {
			return (desc.base + off) >>> 0;
		}
		return (((sel << 4) + (off & 0xFFFF)) >>> 0);
	}

	handleInt31(cpu: ExtenderCpu): void {
		const fn = cpu.ax & 0xFFFF;
		setCarry(cpu, false);

		switch (fn) {
			case 0x0000: { // Allocate LDT Descriptors
				const count = cpu.cx & 0xFFFF;
				const sel = this.allocSelectors(count);
				if (sel < 0) {
					cpu.ax = 0x8011; // Descriptor unavailable
					setCarry(cpu, true);
					return;
				}
				cpu.ax = sel & 0xFFFF;
				return;
			}

			case 0x0001: { // Free LDT Descriptor
				const sel = cpu.bx & 0xFFFF;
				if (!this.descriptors.has(sel)) {
					cpu.ax = 0x8022; // Invalid selector
					setCarry(cpu, true);
					return;
				}
				this.descriptors.delete(sel);
				return;
			}

			case 0x0002: { // Segment to Descriptor
				const realSeg = cpu.bx & 0xFFFF;
				const sel = this.allocSelectors(1);
				if (sel < 0) {
					cpu.ax = 0x8011;
					setCarry(cpu, true);
					return;
				}
				const d = this.descriptors.get(sel)!;
				d.base = (realSeg << 4) >>> 0;
				d.limit = 0xFFFF;
				d.access = 0xF2;
				d.extFlags = 0x00;
				cpu.ax = sel & 0xFFFF;
				return;
			}

			case 0x0003: // Get Selector Increment Value
				cpu.ax = 8;
				return;

			case 0x0006: { // Get Segment Base Address
				const d = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!d) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				cpu.cx = (d.base >>> 16) & 0xFFFF;
				cpu.dx = d.base & 0xFFFF;
				return;
			}

			case 0x0007: { // Set Segment Base Address
				const d = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!d) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				d.base = (((cpu.cx & 0xFFFF) << 16) | (cpu.dx & 0xFFFF)) >>> 0;
				return;
			}

			case 0x0008: { // Set Segment Limit
				const d = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!d) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				d.limit = (((cpu.cx & 0xFFFF) << 16) | (cpu.dx & 0xFFFF)) >>> 0;
				return;
			}

			case 0x0009: { // Set Descriptor Access Rights
				const d = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!d) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				d.access = cpu.cx & 0xFF;
				d.extFlags = (cpu.cx >>> 8) & 0xF0;
				return;
			}

			case 0x000A: { // Create Alias Descriptor
				const src = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!src) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				const sel = this.allocSelectors(1);
				if (sel < 0) {
					cpu.ax = 0x8011;
					setCarry(cpu, true);
					return;
				}
				const dst = this.descriptors.get(sel)!;
				dst.base = src.base;
				dst.limit = src.limit;
				dst.access = 0xF2;
				dst.extFlags = src.extFlags;
				cpu.ax = sel & 0xFFFF;
				return;
			}

			case 0x000B: { // Get Descriptor
				const d = this.descriptors.get(cpu.bx & 0xFFFF);
				if (!d) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				const raw = this.encodeRawDescriptor(d);
				const phys = this.esBufferPhys(cpu);
				for (let i = 0; i < 8; i++) {
					this.memory.writePhys8((phys + i) >>> 0, raw[i]);
				}
				return;
			}

			case 0x000C: { // Set Descriptor
				const sel = cpu.bx & 0xFFFF;
				if (!this.descriptors.has(sel)) {
					cpu.ax = 0x8022;
					setCarry(cpu, true);
					return;
				}
				const raw = new Uint8Array(8);
				const phys = this.esBufferPhys(cpu);
				for (let i = 0; i < 8; i++) {
					raw[i] = this.memory.readPhys8((phys + i) >>> 0);
				}
				this.descriptors.set(sel, this.decodeRawDescriptor(sel, raw));
				return;
			}

			case 0x000D: { // Allocate Specific LDT Descriptor
				const sel = (cpu.bx & 0xFFF8) | 0x07;
				if (this.descriptors.has(sel)) {
					cpu.ax = 0x8011;
					setCarry(cpu, true);
					return;
				}
				this.descriptors.set(sel, {
					selector: sel,
					base: 0,
					limit: 0,
					access: 0xF2,
					extFlags: 0x40,
				});
				return;
			}

			case 0x000E: { // Get Multiple Descriptors
				const count = cpu.cx & 0xFFFF;
				let phys = this.esBufferPhys(cpu);
				for (let i = 0; i < count; i++) {
					const sel = this.memory.readPhys16(phys);
					const d = this.descriptors.get(sel);
					if (!d) {
						cpu.ax = 0x8022;
						cpu.cx = i;
						setCarry(cpu, true);
						return;
					}
					const raw = this.encodeRawDescriptor(d);
					for (let b = 0; b < 8; b++) {
						this.memory.writePhys8((phys + 2 + b) >>> 0, raw[b]);
					}
					phys = (phys + 10) >>> 0;
				}
				return;
			}

			case 0x0100: { // Allocate DOS Memory Block
				const paras = cpu.bx & 0xFFFF;
				const seg = this.findFreeDosSeg(paras);
				if (seg < 0) {
					cpu.ax = 0x0008;
					cpu.bx = this.largestFreeDosParas() & 0xFFFF;
					setCarry(cpu, true);
					return;
				}
				const sel = this.allocSelectors(1);
				if (sel < 0) {
					cpu.ax = 0x8011;
					setCarry(cpu, true);
					return;
				}
				const d = this.descriptors.get(sel)!;
				d.base = (seg << 4) >>> 0;
				d.limit = Math.max(0, paras * 16 - 1);
				this.dosBlocks.set(sel, { selector: sel, seg, paragraphs: paras });
				cpu.ax = seg & 0xFFFF;
				cpu.dx = sel & 0xFFFF;
				return;
			}

			case 0x0101: { // Free DOS Memory Block
				const sel = cpu.dx & 0xFFFF;
				if (!this.dosBlocks.has(sel)) {
					cpu.ax = 0x0009;
					setCarry(cpu, true);
					return;
				}
				this.dosBlocks.delete(sel);
				this.descriptors.delete(sel);
				return;
			}

			case 0x0102: { // Resize DOS Memory Block
				const newParas = cpu.bx & 0xFFFF;
				const sel = cpu.dx & 0xFFFF;
				const blk = this.dosBlocks.get(sel);
				if (!blk) {
					cpu.ax = 0x0009;
					setCarry(cpu, true);
					return;
				}
				blk.paragraphs = newParas;
				const d = this.descriptors.get(sel);
				if (d) d.limit = Math.max(0, newParas * 16 - 1);
				return;
			}

			case 0x0200: { // Get Real-Mode Interrupt Vector
				const vec = this.memory.getInterruptVector(getBl(cpu));
				cpu.cx = vec.seg & 0xFFFF;
				cpu.dx = vec.off & 0xFFFF;
				return;
			}

			case 0x0201: // Set Real-Mode Interrupt Vector
				this.memory.setInterruptVector(getBl(cpu), cpu.cx & 0xFFFF, cpu.dx & 0xFFFF);
				return;

			case 0x0202: { // Get Processor Exception Handler Vector
				const v = this.excVectors.get(getBl(cpu)) ?? { sel: 0, off: 0 };
				cpu.cx = v.sel & 0xFFFF;
				setEdx(cpu, v.off);
				return;
			}

			case 0x0203: // Set Processor Exception Handler Vector
				this.excVectors.set(getBl(cpu), { sel: cpu.cx & 0xFFFF, off: getEdx(cpu) });
				return;

			case 0x0204: { // Get Protected-Mode Interrupt Vector
				const v = this.pmIntVectors.get(getBl(cpu)) ?? { sel: 0, off: 0 };
				cpu.cx = v.sel & 0xFFFF;
				setEdx(cpu, v.off);
				return;
			}

			case 0x0205: // Set Protected-Mode Interrupt Vector
				this.pmIntVectors.set(getBl(cpu), { sel: cpu.cx & 0xFFFF, off: getEdx(cpu) });
				return;

			case 0x0300: { // Simulate Real-Mode Interrupt
				const intNum = getBl(cpu);
				const phys = this.esBufferPhys(cpu);
				const rmRegs: DpmiRealModeRegs = {
					edi: this.memory.readPhys32(phys + 0),
					esi: this.memory.readPhys32(phys + 4),
					ebp: this.memory.readPhys32(phys + 8),
					ebx: this.memory.readPhys32(phys + 16),
					edx: this.memory.readPhys32(phys + 20),
					ecx: this.memory.readPhys32(phys + 24),
					eax: this.memory.readPhys32(phys + 28),
					flags: this.memory.readPhys16(phys + 32),
					es: this.memory.readPhys16(phys + 34),
					ds: this.memory.readPhys16(phys + 36),
					fs: this.memory.readPhys16(phys + 38),
					gs: this.memory.readPhys16(phys + 40),
					ip: this.memory.readPhys16(phys + 42),
					cs: this.memory.readPhys16(phys + 44),
					sp: this.memory.readPhys16(phys + 46),
					ss: this.memory.readPhys16(phys + 48),
				};
				if (this.onSimulateRealModeInt) {
					this.onSimulateRealModeInt(intNum, rmRegs);
				}
				this.memory.writePhys32(phys + 0, rmRegs.edi);
				this.memory.writePhys32(phys + 4, rmRegs.esi);
				this.memory.writePhys32(phys + 8, rmRegs.ebp);
				this.memory.writePhys32(phys + 16, rmRegs.ebx);
				this.memory.writePhys32(phys + 20, rmRegs.edx);
				this.memory.writePhys32(phys + 24, rmRegs.ecx);
				this.memory.writePhys32(phys + 28, rmRegs.eax);
				this.memory.writePhys16(phys + 32, rmRegs.flags);
				this.memory.writePhys16(phys + 34, rmRegs.es);
				this.memory.writePhys16(phys + 36, rmRegs.ds);
				this.memory.writePhys16(phys + 38, rmRegs.fs);
				this.memory.writePhys16(phys + 40, rmRegs.gs);
				this.memory.writePhys16(phys + 42, rmRegs.ip);
				this.memory.writePhys16(phys + 44, rmRegs.cs);
				this.memory.writePhys16(phys + 46, rmRegs.sp);
				this.memory.writePhys16(phys + 48, rmRegs.ss);
				return;
			}

			case 0x0400: // Get DPMI Version
				cpu.ax = 0x005A; // 0.90
				cpu.bx = 0x0005; // 32-bit, virtual memory supported
				setCl(cpu, 0x03); // 386
				setDh(cpu, 0x08); // Master PIC base
				setDl(cpu, 0x70); // Slave PIC base
				return;

			case 0x0500: { // Get Free Memory Information (48-byte struct at ES:EDI)
				const phys = this.esBufferPhys(cpu);
				const { largest, total } = this.queryFreeExtMem();
				const freePages = Math.floor(total / 4096);
				const totalPages = Math.floor((this.extPoolEnd - this.extPoolBase) / 4096);
				this.memory.writePhys32(phys + 0, largest);
				this.memory.writePhys32(phys + 4, freePages);
				this.memory.writePhys32(phys + 8, freePages);
				this.memory.writePhys32(phys + 12, totalPages);
				this.memory.writePhys32(phys + 16, freePages);
				this.memory.writePhys32(phys + 20, freePages);
				this.memory.writePhys32(phys + 24, totalPages);
				this.memory.writePhys32(phys + 28, freePages);
				this.memory.writePhys32(phys + 32, 0);
				for (let off = 36; off < 48; off += 4) {
					this.memory.writePhys32(phys + off, 0xFFFFFFFF);
				}
				return;
			}

			case 0x0501: { // Allocate Memory Block (BX:CX = size)
				const size = ((((cpu.bx & 0xFFFF) << 16) | (cpu.cx & 0xFFFF)) >>> 0);
				if (size === 0) {
					cpu.ax = 0x8021;
					setCarry(cpu, true);
					return;
				}
				const base = this.findFreeExtMem(size);
				if (base < 0) {
					cpu.ax = 0x8013; // Physical memory unavailable
					setCarry(cpu, true);
					return;
				}
				const handle = this.nextMemHandle++;
				this.memBlocks.set(handle, { handle, base, size });
				cpu.bx = (base >>> 16) & 0xFFFF;
				cpu.cx = base & 0xFFFF;
				cpu.si = (handle >>> 16) & 0xFFFF;
				cpu.di = handle & 0xFFFF;
				return;
			}

			case 0x0502: { // Free Memory Block (SI:DI = handle)
				const handle = ((((cpu.si & 0xFFFF) << 16) | (cpu.di & 0xFFFF)) >>> 0);
				if (!this.memBlocks.has(handle)) {
					cpu.ax = 0x8023; // Invalid handle
					setCarry(cpu, true);
					return;
				}
				this.memBlocks.delete(handle);
				return;
			}

			case 0x0503: { // Resize Memory Block (BX:CX = new size, SI:DI = handle)
				const newSize = ((((cpu.bx & 0xFFFF) << 16) | (cpu.cx & 0xFFFF)) >>> 0);
				const handle = ((((cpu.si & 0xFFFF) << 16) | (cpu.di & 0xFFFF)) >>> 0);
				const blk = this.memBlocks.get(handle);
				if (!blk) {
					cpu.ax = 0x8023;
					setCarry(cpu, true);
					return;
				}
				if (newSize === 0) {
					cpu.ax = 0x8021;
					setCarry(cpu, true);
					return;
				}
				this.memBlocks.delete(handle);
				const newBase = this.findFreeExtMem(newSize);
				if (newBase < 0) {
					this.memBlocks.set(handle, blk);
					cpu.ax = 0x8013;
					setCarry(cpu, true);
					return;
				}
				if (newBase !== blk.base) {
					const copyLen = Math.min(blk.size, newSize);
					const tmp = new Uint8Array(copyLen);
					for (let i = 0; i < copyLen; i++) {
						tmp[i] = this.memory.readPhys8((blk.base + i) >>> 0);
					}
					for (let i = 0; i < copyLen; i++) {
						this.memory.writePhys8((newBase + i) >>> 0, tmp[i]);
					}
				}
				blk.base = newBase;
				blk.size = newSize;
				this.memBlocks.set(handle, blk);
				cpu.bx = (newBase >>> 16) & 0xFFFF;
				cpu.cx = newBase & 0xFFFF;
				cpu.si = (handle >>> 16) & 0xFFFF;
				cpu.di = handle & 0xFFFF;
				return;
			}

			default:
				cpu.ax = 0x8001; // Unsupported function
				setCarry(cpu, true);
				return;
		}
	}

	private findFreeDosSeg(reqParas: number): number {
		const sorted = Array.from(this.dosBlocks.values()).sort((a, b) => a.seg - b.seg);
		let cursor = this.dosBaseSeg;
		for (const blk of sorted) {
			if (blk.seg - cursor >= reqParas) return cursor;
			cursor = Math.max(cursor, blk.seg + blk.paragraphs);
		}
		if (this.dosEndSeg - cursor >= reqParas) return cursor;
		return -1;
	}

	private largestFreeDosParas(): number {
		const sorted = Array.from(this.dosBlocks.values()).sort((a, b) => a.seg - b.seg);
		let cursor = this.dosBaseSeg;
		let largest = 0;
		for (const blk of sorted) {
			largest = Math.max(largest, blk.seg - cursor);
			cursor = Math.max(cursor, blk.seg + blk.paragraphs);
		}
		return Math.max(largest, this.dosEndSeg - cursor);
	}

	private getFreeExtRegions(): Array<{ base: number; size: number }> {
		const sorted = Array.from(this.memBlocks.values()).sort((a, b) => a.base - b.base);
		const regions: Array<{ base: number; size: number }> = [];
		let cursor = this.extPoolBase;
		for (const blk of sorted) {
			if (blk.base > cursor) {
				regions.push({ base: cursor, size: blk.base - cursor });
			}
			cursor = Math.max(cursor, blk.base + blk.size);
		}
		if (cursor < this.extPoolEnd) {
			regions.push({ base: cursor, size: this.extPoolEnd - cursor });
		}
		return regions;
	}

	private queryFreeExtMem(): { largest: number; total: number } {
		let largest = 0;
		let total = 0;
		for (const r of this.getFreeExtRegions()) {
			if (r.size > largest) largest = r.size;
			total += r.size;
		}
		return { largest, total };
	}

	private findFreeExtMem(size: number): number {
		for (const r of this.getFreeExtRegions()) {
			if (r.size >= size) return r.base;
		}
		return -1;
	}
}

// ---------------------------------------------------------------------------
// Unified DOS Extenders Suite
// ---------------------------------------------------------------------------

export interface DosExtendersOptions {
	xms?: Xms3Options;
	ems?: Ems4Options;
	dpmi?: Dpmi09Options;
}

export class DosExtenders {
	readonly xms: Xms3Manager;
	readonly ems: Ems4Manager;
	readonly dpmi: Dpmi09Host;

	constructor(memory: DosMemory, options?: DosExtendersOptions) {
		this.xms = new Xms3Manager(memory, options?.xms);
		this.ems = new Ems4Manager(memory, options?.ems);
		this.dpmi = new Dpmi09Host(memory, options?.dpmi);
	}

	install(): void {
		this.xms.install(CB_XMS_ENTRY);
		this.ems.install(CB_EMS_INT67);
		this.dpmi.install(CB_DPMI_ENTRY, CB_DPMI_INT31);
	}

	handleInt2F(cpu: ExtenderCpu): boolean {
		if (this.xms.handleInt2F(cpu)) return true;
		if (this.dpmi.handleInt2F(cpu)) return true;
		return false;
	}
}
