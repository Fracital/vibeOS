// Live dynamic display resize for real-mode 4bpp planar VGA Windows guests
// (Windows 3.0 VGA.DRV and Windows 2.03 VGA.DRV).
//
// In 16-color planar VGA (0xA000:0000, 64 KiB per plane), any resolution (W, H) with
// W % 16 === 0, stride = W / 8 <= 126, and stride * H <= 64512 (leaving 1024 bytes at the
// end of the 64 KiB plane for VGA.DRV's two cursor save buffers) fits in the exact same
// 0xA000 aperture with zero bank switching.

import type { VibeDosMachine } from './vibeDos';

const MAX_PLANAR_BYTES = 64512;
const MAX_PLANAR_WIDTH = 1008;
const MIN_PLANAR_WIDTH = 640;
const MIN_PLANAR_HEIGHT = 400;
const MAX_PLANAR_HEIGHT = 768;

const WS_MINIMIZE = 0x20000000;
const WS_VISIBLE = 0x10000000;
const WS_MAXIMIZE = 0x01000000;

interface RealNeModule {
	seg: number;
	base: number;
	autoDs: number;
	segs: Array<{ handle: number; flags: number; flen: number }>;
}

interface RealFarProc {
	seg: number;
	off: number;
}

export function fitPlanarVgaSize(reqW: number, reqH: number): { width: number; height: number } {
	const rw = Math.max(MIN_PLANAR_WIDTH, reqW);
	const rh = Math.max(MIN_PLANAR_HEIGHT, reqH);
	const area = (rw / 8) * rh;
	const scaleW = Math.min(1, MAX_PLANAR_WIDTH / rw);
	const scaleH = Math.min(1, MAX_PLANAR_HEIGHT / rh);
	const scaleArea = area > MAX_PLANAR_BYTES ? Math.sqrt(MAX_PLANAR_BYTES / area) : 1;
	const scale = Math.min(scaleW, scaleH, scaleArea);

	let w = Math.max(MIN_PLANAR_WIDTH, Math.min(MAX_PLANAR_WIDTH, Math.round((rw * scale) / 16) * 16));
	const aspect = rh / rw;
	let h = Math.max(MIN_PLANAR_HEIGHT, Math.min(MAX_PLANAR_HEIGHT, Math.round((w * aspect) / 2) * 2));

	while ((w >> 3) * h > MAX_PLANAR_BYTES && w > MIN_PLANAR_WIDTH) {
		w -= 16;
		h = Math.max(MIN_PLANAR_HEIGHT, Math.min(MAX_PLANAR_HEIGHT, Math.round((w * aspect) / 2) * 2));
	}
	while ((w >> 3) * h > MAX_PLANAR_BYTES && h > MIN_PLANAR_HEIGHT) {
		h -= 2;
	}
	return { width: w, height: h };
}

function rd16(ram: Uint8Array, a: number): number {
	return ram[a] | (ram[a + 1] << 8);
}

function wr16(ram: Uint8Array, a: number, v: number): void {
	ram[a] = v & 0xff;
	ram[a + 1] = (v >>> 8) & 0xff;
}

function findRealNeModule(ram: Uint8Array, targetName: string): RealNeModule | null {
	const upper = targetName.toUpperCase();
	const scanEnd = Math.min(ram.length, 0xa0000);
	for (let pa = 0x0500; pa + 0x40 <= scanEnd; pa += 16) {
		if (ram[pa] !== 0x4e || ram[pa + 1] !== 0x45) continue;
		const resOff = rd16(ram, pa + 0x26);
		const segCnt = rd16(ram, pa + 0x1c);
		const segTab = rd16(ram, pa + 0x22);
		const autoDs = rd16(ram, pa + 0x0e);
		if (segCnt < 1 || segCnt > 128 || resOff < 0x40 || resOff >= 0x4000) continue;
		if (pa + resOff + 1 + upper.length > scanEnd) continue;
		if (ram[pa + resOff] !== upper.length) continue;
		let match = true;
		for (let j = 0; j < upper.length; j++) {
			let ch = ram[pa + resOff + 1 + j];
			if (ch >= 0x61 && ch <= 0x7a) ch -= 0x20;
			if (ch !== upper.charCodeAt(j)) {
				match = false;
				break;
			}
		}
		if (!match || segTab + segCnt * 10 > 0x4000) continue;
		const segs: Array<{ handle: number; flags: number; flen: number }> = [];
		for (let s = 0; s < segCnt; s++) {
			const e = pa + segTab + s * 10;
			segs.push({
				flen: rd16(ram, e + 2),
				flags: rd16(ram, e + 4),
				handle: rd16(ram, e + 8),
			});
		}
		return { seg: pa >>> 4, base: pa, autoDs, segs };
	}
	return null;
}

function buildGlobalHeapMaps(
	ram: Uint8Array,
	seedSeg: number
): { hmap: Map<number, number>; smap: Map<number, number> } | null {
	if (seedSeg < 0x0500) return null;
	let cur = seedSeg - 1;
	const sig0 = ram[cur << 4];
	if (sig0 !== 0x4d && sig0 !== 0x5a) return null;
	for (let i = 0; i < 4096; i++) {
		const prev = rd16(ram, (cur << 4) + 6);
		if (prev === 0 || prev === cur || prev >= 0xa000) break;
		const ps = ram[prev << 4];
		if (ps !== 0x4d && ps !== 0x5a) break;
		cur = prev;
	}
	const hmap = new Map<number, number>();
	const smap = new Map<number, number>();
	const visited = new Set<number>();
	while (!visited.has(cur) && visited.size < 4096) {
		visited.add(cur);
		const a = cur << 4;
		const sig = ram[a];
		const paras = rd16(ram, a + 3);
		const nxt = rd16(ram, a + 8);
		const handle = rd16(ram, a + 10);
		const dataSeg = (cur + 1) & 0xffff;
		smap.set(dataSeg, paras << 4);
		if (handle !== 0) hmap.set(handle, dataSeg);
		if (sig === 0x5a || nxt === 0 || nxt === cur || nxt >= 0xa000) break;
		cur = nxt;
	}
	return { hmap, smap };
}

function findSysMetricsOff(ram: Uint8Array, userDsBase: number, userDsSz: number, oldW: number, oldH: number): number {
	for (let off = 0x20; off + 40 <= userDsSz; off += 2) {
		const a = userDsBase + off;
		if (rd16(ram, a) !== oldW || rd16(ram, a + 2) !== oldH) continue;
		const cxVScroll = rd16(ram, a + 4);
		const cyHScroll = rd16(ram, a + 6);
		const cyCaption = rd16(ram, a + 8);
		const cxBorder = rd16(ram, a + 10);
		if (cxVScroll >= 12 && cxVScroll <= 24 && cyHScroll === cxVScroll && cyCaption >= 16 && cyCaption <= 32 && cxBorder >= 1 && cxBorder <= 2) {
			return off;
		}
	}
	return -1;
}

function findDesktopHwnd(
	ram: Uint8Array,
	userDsBase: number,
	userDsSz: number,
	oldW: number,
	oldH: number,
	checkSelf: boolean
): number {
	for (let off = 0x200; off + 0x34 <= userDsSz; off += 2) {
		const b = userDsBase + off;
		if (rd16(ram, b) !== 0) continue;
		if (checkSelf && rd16(ram, b + 0x08) !== off) continue;
		if (
			rd16(ram, b + 0x16) === 0 &&
			rd16(ram, b + 0x18) === 0 &&
			rd16(ram, b + 0x1a) === oldW &&
			rd16(ram, b + 0x1c) === oldH &&
			rd16(ram, b + 0x1e) === 0 &&
			rd16(ram, b + 0x20) === 0 &&
			rd16(ram, b + 0x22) === oldW &&
			rd16(ram, b + 0x24) === oldH
		) {
			const child = rd16(ram, b + 2);
			if (child !== 0 && child < userDsSz) return off;
		}
	}
	return -1;
}

function resolveRealOrdinal(
	ram: Uint8Array,
	mod: RealNeModule,
	hmap: Map<number, number>,
	targetOrd: number
): RealFarProc | null {
	let pos = rd16(ram, mod.base + 0x04);
	let ord = 1;
	for (let guard = 0; guard < 2048; guard++) {
		const cnt = ram[mod.base + pos];
		if (cnt === 0) break;
		const ind = ram[mod.base + pos + 1];
		pos += 2;
		if (ind === 0) {
			ord += cnt;
		} else if (ind === 0xff) {
			for (let i = 0; i < cnt; i++) {
				if (ord === targetOrd) {
					if (ram[mod.base + pos + 6] === 0xea) {
						return {
							off: rd16(ram, mod.base + pos + 7),
							seg: rd16(ram, mod.base + pos + 9),
						};
					}
					return { seg: mod.seg, off: (pos + 1) & 0xffff };
				}
				ord++;
				pos += 11;
			}
		} else {
			for (let i = 0; i < cnt; i++) {
				if (ord === targetOrd) {
					const off = rd16(ram, mod.base + pos + 1);
					const s = mod.segs[ind - 1];
					if (!s) return null;
					const seg = hmap.get(s.handle) ?? s.handle;
					return seg ? { seg, off } : null;
				}
				ord++;
				pos += 3;
			}
		}
	}
	return null;
}

// Patches Windows 3.0 VGA.DRV hardcoded EGA/VGA latch-scratch and saved-flag
// memory operands (0xA000:0xBFF8..0xBFFF) to 0xA000:0xFFF8..0xFFFF so modes
// larger than 48 KiB (944x532, 928x552, 800x600) do not leave stray 8px dashes.
function relocateWin30LatchScratch(ram: Uint8Array, segBase: number, segSize: number): number {
	const len = Math.min(segSize, 0x10000);
	const end = Math.min(ram.length, segBase + len);
	if (end - segBase < 4) return 0;
	let count = 0;
	for (let p = segBase; p + 4 <= end; p++) {
		const b0 = ram[p];
		const b1 = ram[p + 1];
		const b2 = ram[p + 2];
		const b3 = ram[p + 3];
		if (b3 !== 0xbf) continue;
		const match =
			(b2 === 0xf8 && ((b0 === 0x88 && b1 === 0x3e) || (b0 === 0x26 && (b1 === 0xa0 || b1 === 0xa2)))) ||
			(b2 === 0xf9 && ((b0 === 0x26 && (b1 === 0xa0 || b1 === 0xa2)) || (b0 === 0x80 && b1 === 0x0e) || (b0 === 0x88 && b1 === 0x0e))) ||
			(b2 === 0xfa && b0 === 0x89 && b1 === 0x1e) ||
			(b2 === 0xfc && ((b0 === 0x88 && b1 === 0x26) || (b0 === 0x8a && b1 === 0x26) || (b0 === 0xc6 && b1 === 0x06))) ||
			(b2 === 0xfd && ((b0 === 0x26 && b1 === 0xa0) || (b0 === 0x88 && b1 === 0x26))) ||
			(b2 === 0xfe && b0 === 0x88 && (b1 === 0x3e || b1 === 0x1e)) ||
			(b2 === 0xff && b0 === 0x26 && (b1 === 0xa0 || b1 === 0xa2));
		if (match) {
			ram[p + 3] = 0xff;
			count++;
			p += 3;
		}
	}
	return count;
}

// Clears a baked single-byte VGA.DRV latch-scratch dash at 0xA000:0xBFFC when all four
// planes match above and below at 0xBFFC +/- stride and at least one plane differs at 0xBFFC.
function clearStaleWin30LatchDash(machine: VibeDosMachine, w: number, h: number): boolean {
	const stride = w >>> 3;
	const visible = stride * h;
	const off = 0xbffc;
	if (stride === 0 || off < stride || off + stride >= visible) return false;
	const planes = machine.vga.planes;
	const fill = [0, 0, 0, 0];
	let anyDiff = false;
	for (let p = 0; p < 4; p++) {
		const plane = planes[p];
		if (!plane || off + stride >= plane.length) return false;
		const above = plane[off - stride];
		const below = plane[off + stride];
		if (above !== below) return false;
		if (plane[off] !== above) anyDiff = true;
		fill[p] = above;
	}
	if (!anyDiff) return false;
	for (let p = 0; p < 4; p++) {
		planes[p][off] = fill[p];
	}
	machine.vga.dirty = true;
	return true;
}

// Patches Win3.0 VGA.DRV seg 6 (DO_POLYLINES): 0xE4 mov di, h-1, 0xE7 mov si, w-1,
// and 0x1DA mov word [bp-0x18], stride.
function patchWin30Seg6(ram: Uint8Array, base: number, sz: number, newW: number, newH: number, stride: number): boolean {
	if (
		sz >= 0x1e0 &&
		ram[base + 0xe4] === 0xbf &&
		ram[base + 0xe7] === 0xbe &&
		ram[base + 0x1da] === 0xc7 &&
		ram[base + 0x1db] === 0x46 &&
		ram[base + 0x1dc] === 0xe8
	) {
		const hM1 = Math.max(0, newH - 1);
		const wM1 = Math.max(0, newW - 1);
		if (rd16(ram, base + 0xe5) !== hM1) wr16(ram, base + 0xe5, hM1);
		if (rd16(ram, base + 0xe8) !== wM1) wr16(ram, base + 0xe8, wM1);
		if (rd16(ram, base + 0x1dd) !== stride) wr16(ram, base + 0x1dd, stride);
		return true;
	}
	return false;
}

// Patches Win3.0 VGA.DRV seg 7 (+0xC7: mov ax, stride; mul [bp+0Eh]).
function patchWin30Seg7(ram: Uint8Array, base: number, sz: number, stride: number): boolean {
	if (
		sz >= 0xce &&
		ram[base + 0xc7] === 0xb8 &&
		ram[base + 0xca] === 0xf7 &&
		ram[base + 0xcb] === 0x66 &&
		ram[base + 0xcc] === 0x0e
	) {
		if (rd16(ram, base + 0xc8) !== stride) wr16(ram, base + 0xc8, stride);
		return true;
	}
	return false;
}

// Patches Win3.0 VGA.DRV seg 8 (+0x16D: mov ax, stride; mul cx).
function patchWin30Seg8(ram: Uint8Array, base: number, sz: number, stride: number): boolean {
	if (
		sz >= 0x172 &&
		ram[base + 0x16d] === 0xb8 &&
		ram[base + 0x170] === 0xf7 &&
		ram[base + 0x171] === 0xe1
	) {
		if (rd16(ram, base + 0x16e) !== stride) wr16(ram, base + 0x16e, stride);
		return true;
	}
	return false;
}

// Clears SEG_DISCARDABLE (0x1000) in Win3.0 in-memory 10-byte NE segment table
// so KERNEL never discards a patched VGA.DRV segment back to disk.
function clearWin30SegDiscardable(ram: Uint8Array, neBase: number, idx1: number): void {
	const segTabOff = rd16(ram, neBase + 0x22);
	const flagsPa = neBase + segTabOff + Math.max(0, idx1 - 1) * 10 + 4;
	const flags = rd16(ram, flagsPa);
	if ((flags & 0x1000) !== 0) wr16(ram, flagsPa, flags & ~0x1000);
}

function writeMapXy(ram: Uint8Array, pa: number, newStride: number): void {
	const code = [
		0x96, 0xd1, 0xfe, 0xd1, 0xfe, 0xd1, 0xfe, 0x52, 0xba, newStride & 0xff, (newStride >>> 8) & 0xff,
		0xf7, 0xea, 0x5a, 0x03, 0xf0, 0xc3, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90,
	];
	for (let i = 0; i < code.length; i++) ram[pa + i] = code[i];
}

function reprogramPlanarVga(machine: VibeDosMachine, newW: number, newH: number): void {
	const vga = machine.vga;
	const stride = newW >>> 3;
	const vde = newH - 1;
	vga.width = newW;
	vga.height = newH;
	vga.crtcRegs[0x01] = (stride - 1) & 0xff;
	vga.crtcRegs[0x13] = (stride >>> 1) & 0xff;
	vga.crtcRegs[0x12] = vde & 0xff;
	let ov = vga.crtcRegs[0x07] & ~0x42;
	if (vde & 0x100) ov |= 0x02;
	if (vde & 0x200) ov |= 0x40;
	ov |= 0x10;
	vga.crtcRegs[0x07] = ov;
	vga.crtcRegs[0x09] |= 0x40;
	vga.crtcRegs[0x18] = 0xff;
	for (let p = 0; p < 4; p++) {
		vga.planes[p].fill(0);
	}
	vga.dirty = true;
}

function invokeRealWin16Calls(
	machine: VibeDosMachine,
	waitTargets: RealFarProc[],
	calls: Array<{ fn: RealFarProc; args: number[] }>
): void {
	if (waitTargets.length === 0 || calls.length === 0) return;
	const cpu = machine.cpu;
	const ram = machine.memory.ram;

	let hit = false;
	for (let step = 0; step < 300_000; step++) {
		for (let i = 0; i < waitTargets.length; i++) {
			const t = waitTargets[i];
			if (cpu.cs === t.seg && (cpu.eip & 0xffff) === t.off) {
				hit = true;
				break;
			}
		}
		if (hit) break;
		if (step % 40_000 === 10_000) {
			machine.injectHardwareScancode(0x9d);
		}
		if (cpu.halted) {
			machine.stepFrame(2000, 16);
		} else {
			machine.stepFrame(1);
		}
	}
	if (!hit) return;
	if ((cpu.esp & 0xffff) < 0x200) return;

	const savedCs = cpu.cs;
	const savedEip = cpu.eip;
	const savedSp = cpu.esp;
	const savedDs = cpu.ds;
	const savedEs = cpu.es;
	const savedAx = cpu.eax;
	const savedBx = cpu.ebx;
	const savedCx = cpu.ecx;
	const savedDx = cpu.edx;
	const savedSi = cpu.esi;
	const savedDi = cpu.edi;
	const savedBp = cpu.ebp;
	const savedFlags = cpu.eflags;

	const ssBase = (cpu.ss & 0xffff) << 4;
	const push16 = (val: number): void => {
		const sp = (cpu.esp - 2) & 0xffff;
		cpu.esp = (cpu.esp & ~0xffff) | sp;
		wr16(ram, ssBase + sp, val & 0xffff);
	};
	const callReal = (fn: RealFarProc, args: number[]): boolean => {
		const retCs = savedCs & 0xffff;
		const retIp = savedEip & 0xffff;
		for (let i = 0; i < args.length; i++) push16(args[i]);
		push16(retCs);
		push16(retIp);
		cpu.cs = fn.seg;
		cpu.eip = fn.off;
		for (let ran = 0; ran < 4_000_000; ran++) {
			machine.stepFrame(1);
			if (cpu.cs === retCs && (cpu.eip & 0xffff) === retIp) return true;
		}
		return false;
	};

	for (let i = 0; i < calls.length; i++) {
		if (!callReal(calls[i].fn, calls[i].args)) break;
	}

	cpu.cs = savedCs;
	cpu.eip = savedEip;
	cpu.esp = savedSp;
	cpu.ds = savedDs;
	cpu.es = savedEs;
	cpu.eax = savedAx;
	cpu.ebx = savedBx;
	cpu.ecx = savedCx;
	cpu.edx = savedDx;
	cpu.esi = savedSi;
	cpu.edi = savedDi;
	cpu.ebp = savedBp;
	cpu.eflags = savedFlags;

	for (let i = 0; i < 12; i++) machine.stepFrame(50_000, 16);
}

export class Win30DisplayResizer {
	reset(): void {
		// Stateless per-resize; kept for symmetry with Win31DisplayResizer.
	}

	/**
	 * Adopts a pre-resized real-mode Windows 3.0 planar VGA snapshot on restore so VGA.DRV
	 * latch scratch bytes (0xBFF8..0xBFFF) are relocated and any baked 0xBFFC dash is cleared.
	 */
	onRestore(machine: VibeDosMachine): boolean {
		const cpu = machine.cpu;
		if ((cpu.mmu.cr0 & 1) !== 0) return false;
		if (machine.svga.isEnabled() || !machine.vga.isPlanarMode()) return false;
		const w = machine.vga.width;
		const h = machine.vga.height;
		if ((w <= 640 && h <= 480) || (w & 7) !== 0) return false;

		const ram = machine.memory.ram;
		const modDisp = findRealNeModule(ram, 'DISPLAY');
		if (!modDisp || modDisp.segs.length < 10) return false;
		const disp1Seg = modDisp.segs[0].handle;
		if (disp1Seg < 0x0500) return false;
		const maps = buildGlobalHeapMaps(ram, disp1Seg);
		if (!maps) return false;
		const { hmap, smap } = maps;

		let relocated = 0;
		for (let idx1 = 1; idx1 <= modDisp.segs.length; idx1++) {
			const e = modDisp.segs[idx1 - 1];
			if (!e || e.handle === 0) continue;
			const mapped = hmap.get(e.handle);
			const seg = mapped !== undefined ? mapped : e.handle >= 0x0500 ? e.handle : 0;
			if (seg === 0) continue;
			const size = smap.get(seg) ?? e.flen;
			relocated += relocateWin30LatchScratch(ram, seg << 4, size);
		}
		if (relocated > 0) {
			cpu.invalidateCodeCache();
			clearStaleWin30LatchDash(machine, w, h);
			return true;
		}
		return false;
	}

	/**
	 * Attempts a live dynamic planar VGA resize on a running Real-Mode Windows 3.0 or 2.03 guest.
	 * Returns true if recognized and handled, or false otherwise.
	 */
	tryResize(machine: VibeDosMachine, requestedW: number, requestedH: number): boolean {
		const cpu = machine.cpu;
		if ((cpu.mmu.cr0 & 1) !== 0) return false;
		if (machine.svga.isEnabled() || !machine.vga.isPlanarMode()) return false;

		const { width: newW, height: newH } = fitPlanarVgaSize(requestedW, requestedH);
		const oldW = machine.vga.width;
		const oldH = machine.vga.height;
		if (oldW === newW && oldH === newH) {
			this.onRestore(machine);
			return true;
		}

		const ram = machine.memory.ram;
		const modDisp = findRealNeModule(ram, 'DISPLAY');
		const modGdi = findRealNeModule(ram, 'GDI');
		const modUser = findRealNeModule(ram, 'USER');
		if (!modDisp || !modGdi || !modUser) return false;
		if (modDisp.autoDs < 1 || modGdi.autoDs < 1 || modUser.autoDs < 2) return false;

		const isWin203 = modDisp.segs.length === 8;
		const isWin30 = modDisp.segs.length >= 10;
		if (!isWin203 && !isWin30) return false;

		const disp1Seg = modDisp.segs[0].handle;
		const maps = buildGlobalHeapMaps(ram, disp1Seg);
		if (!maps) return false;
		const { hmap, smap } = maps;

		const resolveSeg = (m: RealNeModule, idx1: number): { seg: number; size: number } | null => {
			const e = m.segs[idx1 - 1];
			if (!e || e.handle === 0) return null;
			const mapped = hmap.get(e.handle);
			// Unloaded moveable segment handles are < 0x0500; never treat them as real-mode paragraphs.
			const seg = mapped !== undefined ? mapped : e.handle >= 0x0500 ? e.handle : 0;
			if (seg === 0) return null;
			const size = smap.get(seg) ?? e.flen;
			return { seg, size };
		};

		const d1 = resolveSeg(modDisp, 1);
		const gdiDs = resolveSeg(modGdi, modGdi.autoDs);
		const userDs = resolveSeg(modUser, modUser.autoDs);
		if (!d1 || !gdiDs || !userDs) return false;

		const d1Base = d1.seg << 4;
		const gdiDsBase = gdiDs.seg << 4;
		const userDsBase = userDs.seg << 4;

		const sysMetOff = findSysMetricsOff(ram, userDsBase, userDs.size, oldW, oldH);
		const hwndDesktop = findDesktopHwnd(ram, userDsBase, userDs.size, oldW, oldH, isWin30);
		if (sysMetOff < 0 || hwndDesktop < 0) return false;

		const oldStride = oldW >>> 3;
		const newStride = newW >>> 3;
		const saveBase = newStride * newH;
		const saveBase2 = saveBase + 0x00a0;

		if (isWin30) {
			const d3 = resolveSeg(modDisp, 3);
			const userFix = resolveSeg(modUser, modUser.autoDs - 1);
			if (!d3 || !userFix) return false;
			const d3Base = d3.seg << 4;
			if (
				d1.size < 0x1400 ||
				d3.size < 0x1f20 ||
				rd16(ram, d1Base) !== 0xa000 ||
				ram[d1Base + 0x0129] !== 0xbf ||
				ram[d1Base + 0x0430] !== 0x96 ||
				ram[d3Base + 0x05ef] !== 0x81 ||
				ram[d3Base + 0x05f0] !== 0xc7
			) {
				return false;
			}
			wr16(ram, d1Base + 0x0002, newW);
			wr16(ram, d1Base + 0x0006, newStride);
			for (const off of [0x012a, 0x025a, 0x0294]) wr16(ram, d1Base + off, saveBase);
			for (const off of [0x02df, 0x02e9, 0x03b3]) wr16(ram, d1Base + off, saveBase2);
			wr16(ram, d1Base + 0x013b, newStride - 5);
			wr16(ram, d1Base + 0x02e6, newStride - 9);
			wr16(ram, d1Base + 0x039c, newStride - 9);
			ram[d1Base + 0x0323] = newStride & 0xff;
			wr16(ram, d1Base + 0x034e, newH);
			for (let idx1 = 1; idx1 <= modDisp.segs.length; idx1++) {
				const ds = resolveSeg(modDisp, idx1);
				if (ds) relocateWin30LatchScratch(ram, ds.seg << 4, ds.size);
			}
			writeMapXy(ram, d1Base + 0x0430, newStride);
			wr16(ram, d1Base + 0x08d3, newH);
			wr16(ram, d1Base + 0x08d9, newH);
			for (const off of [
				0x10b7, 0x1130, 0x11c6, 0x11da, 0x1203, 0x1219, 0x1249, 0x1268, 0x128b, 0x12ba,
				0x12d5, 0x12f7, 0x1319, 0x132b, 0x1353,
			]) {
				wr16(ram, d1Base + off, newStride);
			}
			wr16(ram, d1Base + 0x126d, newStride * 7);

			for (const off of [
				0x05f1, 0x060e, 0x082a, 0x140e, 0x1429, 0x17ad, 0x17b6, 0x17bf, 0x17c8, 0x17d1,
				0x17da, 0x17e3, 0x17ec, 0x1831, 0x183e, 0x184b, 0x1858, 0x1865, 0x1872, 0x187f,
				0x188c, 0x1a04, 0x1ae7, 0x1e5a, 0x1e8c, 0x1ecf, 0x1f11,
			]) {
				wr16(ram, d3Base + off, newStride);
			}
			wr16(ram, d3Base + 0x07d6, newW);
			wr16(ram, d3Base + 0x07dc, newW);
			for (const off of [0x1415, 0x1add, 0x1d94, 0x1dbe, 0x1df9, 0x1e33]) {
				wr16(ram, d3Base + off, newStride - 1);
			}

			const d4 = resolveSeg(modDisp, 4);
			let d4Pinned = false;
			if (d4 && d4.size >= 0x10 && rd16(ram, d4.seg << 4) === 0xa000) {
				wr16(ram, (d4.seg << 4) + 2, newW);
				wr16(ram, (d4.seg << 4) + 4, newH);
				wr16(ram, (d4.seg << 4) + 6, newStride);
				d4Pinned = true;
			}
			const d5 = resolveSeg(modDisp, 5);
			let d5Pinned = false;
			if (
				d5 &&
				d5.size >= 0xc0 &&
				ram[(d5.seg << 4) + 0x71] === 0xbe &&
				ram[(d5.seg << 4) + 0xa8] === 0x3d &&
				ram[(d5.seg << 4) + 0xad] === 0xbf &&
				ram[(d5.seg << 4) + 0xb7] === 0xba
			) {
				const b = d5.seg << 4;
				wr16(ram, b + 0x72, newW - 1);
				wr16(ram, b + 0xa9, newH);
				wr16(ram, b + 0xae, newStride);
				wr16(ram, b + 0xb8, newW);
				d5Pinned = true;
			}
			const d6 = resolveSeg(modDisp, 6);
			const d6Pinned = d6 !== null && patchWin30Seg6(ram, d6.seg << 4, d6.size, newW, newH, newStride);
			const d7 = resolveSeg(modDisp, 7);
			const d7Pinned = d7 !== null && patchWin30Seg7(ram, d7.seg << 4, d7.size, newStride);
			const d8 = resolveSeg(modDisp, 8);
			const d8Pinned = d8 !== null && patchWin30Seg8(ram, d8.seg << 4, d8.size, newStride);
			const d9 = resolveSeg(modDisp, 9);
			let d9Pinned = false;
			if (
				d9 &&
				d9.size >= 0x13d0 &&
				ram[(d9.seg << 4) + 0x0f90] === 0xc7 &&
				ram[(d9.seg << 4) + 0x13b7] === 0xc7 &&
				ram[(d9.seg << 4) + 0x13bc] === 0xc7
			) {
				const b = d9.seg << 4;
				wr16(ram, b + 0x0f93, newStride);
				wr16(ram, b + 0x13ba, newStride);
				wr16(ram, b + 0x13bf, newStride);
				d9Pinned = true;
			}
			const pinned: Array<[number, boolean]> = [
				[4, d4Pinned],
				[5, d5Pinned],
				[6, d6Pinned],
				[7, d7Pinned],
				[8, d8Pinned],
				[9, d9Pinned],
			];
			for (const [idx1, ok] of pinned) {
				if (ok) clearWin30SegDiscardable(ram, modDisp.base, idx1);
			}

			const uFixBase = userFix.seg << 4;
			for (let off = 0; off + 4 <= userFix.size; off++) {
				if (rd16(ram, uFixBase + off) === oldW && rd16(ram, uFixBase + off + 2) === oldH) {
					wr16(ram, uFixBase + off, newW);
					wr16(ram, uFixBase + off + 2, newH);
				}
			}
			// Clamp ptCursor right after the 10-byte WIN16_USER_PREFIX so shrink resizes
			// never leave ptCursor outside [0, newW-1] x [0, newH-1] and trigger PS/2 homing.
			if (userFix.size >= 32) {
				const prefix = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
				for (let p = 10; p + 16 <= userFix.size; p++) {
					let hit = true;
					for (let k = 0; k < prefix.length; k++) {
						if (ram[uFixBase + p - 10 + k] !== prefix[k]) {
							hit = false;
							break;
						}
					}
					if (!hit) continue;
					const cx = (rd16(ram, uFixBase + p) << 16) >> 16;
					const cy = (rd16(ram, uFixBase + p + 2) << 16) >> 16;
					const nx = Math.max(0, Math.min(newW - 1, cx));
					const ny = Math.max(0, Math.min(newH - 1, cy));
					if (nx !== cx) wr16(ram, uFixBase + p, nx & 0xffff);
					if (ny !== cy) wr16(ram, uFixBase + p + 2, ny & 0xffff);
					break;
				}
			}
		} else {
			const user1 = resolveSeg(modUser, 1);
			if (!user1) return false;
			if (
				d1.size < 0x3580 ||
				ram[d1Base + 0x00a9] !== 0xbf ||
				ram[d1Base + 0x03b0] !== 0x96 ||
				ram[d1Base + 0x100d] !== 0xbb ||
				ram[d1Base + 0x1e46] !== 0x2d
			) {
				return false;
			}
			for (const off of [0x00aa, 0x01da, 0x0214]) wr16(ram, d1Base + off, saveBase);
			for (const off of [0x025f, 0x0269, 0x0333]) wr16(ram, d1Base + off, saveBase2);
			wr16(ram, d1Base + 0x00bb, newStride - 5);
			wr16(ram, d1Base + 0x0266, newStride - 9);
			wr16(ram, d1Base + 0x031c, newStride - 9);
			ram[d1Base + 0x02a3] = newStride & 0xff;
			wr16(ram, d1Base + 0x02ce, newH);
			writeMapXy(ram, d1Base + 0x03b0, newStride);
			wr16(ram, d1Base + 0x084d, newH);
			wr16(ram, d1Base + 0x0853, newH);
			for (const off of [
				0x0e5e, 0x0ed7, 0x0f6a, 0x0f7e, 0x0fa4, 0x0fba, 0x0fea, 0x1009, 0x102c, 0x105b,
				0x1076, 0x1098, 0x1c62, 0x1c7f, 0x1e99, 0x2a73, 0x2a8e, 0x2e11, 0x2e1a, 0x2e23,
				0x2e2c, 0x2e35, 0x2e3e, 0x2e47, 0x2e50, 0x2e95, 0x2ea2, 0x2eaf, 0x2ebc, 0x2ec9,
				0x2ed6, 0x2ee3, 0x2ef0, 0x3068, 0x314b, 0x34be, 0x34f0, 0x3533, 0x3575,
			]) {
				wr16(ram, d1Base + off, newStride);
			}
			wr16(ram, d1Base + 0x100e, newStride * 7);
			wr16(ram, d1Base + 0x1e47, newW);
			wr16(ram, d1Base + 0x1e4d, newW);
			for (const off of [0x2a7a, 0x3141, 0x33f8, 0x3422, 0x345d, 0x3497]) {
				wr16(ram, d1Base + off, newStride - 1);
			}

			const d2 = resolveSeg(modDisp, 2);
			if (d2 && d2.size >= 0x30 && rd16(ram, d2.seg << 4) === 0xa000) {
				wr16(ram, (d2.seg << 4) + 2, newW);
				wr16(ram, (d2.seg << 4) + 4, newH);
				wr16(ram, (d2.seg << 4) + 6, newStride);
			}
			const d3 = resolveSeg(modDisp, 3);
			if (d3 && d3.size >= 0xa0 && ram[(d3.seg << 4) + 0x51] === 0xbe && ram[(d3.seg << 4) + 0x88] === 0x3d) {
				const b = d3.seg << 4;
				wr16(ram, b + 0x52, newW - 1);
				wr16(ram, b + 0x89, newH);
				wr16(ram, b + 0x8e, newStride);
				wr16(ram, b + 0x98, newW);
			}

			const u1Base = user1.seg << 4;
			for (let off = 0; off + 4 <= user1.size; off++) {
				if (rd16(ram, u1Base + off) === oldW && rd16(ram, u1Base + off + 2) === oldH) {
					wr16(ram, u1Base + off, newW);
					wr16(ram, u1Base + off + 2, newH);
				}
			}
		}

		cpu.invalidateCodeCache();

		// Patch live screen PDEVICEs in conventional RAM.
		for (let pa = 0x10000; pa + 14 <= 0xa0000; pa += 2) {
			if (
				rd16(ram, pa) === 0xa000 &&
				rd16(ram, pa + 2) === oldW &&
				rd16(ram, pa + 4) === oldH &&
				rd16(ram, pa + 6) === oldStride
			) {
				wr16(ram, pa + 2, newW);
				wr16(ram, pa + 4, newH);
				wr16(ram, pa + 6, newStride);
			}
		}

		// Patch GDI DGROUP (GDIINFO + screen HRGN / DC visrgns).
		for (let off = 0; off + 4 <= gdiDs.size; off += 2) {
			if (rd16(ram, gdiDsBase + off) === oldW && rd16(ram, gdiDsBase + off + 2) === oldH) {
				wr16(ram, gdiDsBase + off, newW);
				wr16(ram, gdiDsBase + off + 2, newH);
			}
		}
		for (let off = 4; off + 2 <= gdiDs.size; off += 2) {
			if (
				rd16(ram, gdiDsBase + off - 4) === oldH &&
				rd16(ram, gdiDsBase + off - 2) === 0 &&
				rd16(ram, gdiDsBase + off) === oldW
			) {
				wr16(ram, gdiDsBase + off - 4, newH);
				wr16(ram, gdiDsBase + off, newW);
			}
		}

		// Patch USER DGROUP (rgwSysMet, rcScreen, rgptMinMax, Desktop WND).
		const cyCaption = rd16(ram, userDsBase + sysMetOff + 8);
		wr16(ram, userDsBase + sysMetOff + 0, newW);
		wr16(ram, userDsBase + sysMetOff + 2, newH);
		wr16(ram, userDsBase + sysMetOff + 32, newW);
		wr16(ram, userDsBase + sysMetOff + 34, Math.max(0, newH - cyCaption));

		const globalEnd = Math.min(userDs.size - 4, hwndDesktop);
		for (let off = sysMetOff + 64; off <= globalEnd; off += 2) {
			const a = userDsBase + off;
			const v0 = rd16(ram, a);
			const v1 = rd16(ram, a + 2);
			if (v0 === oldW && v1 === oldH) {
				wr16(ram, a, newW);
				wr16(ram, a + 2, newH);
			} else if (v0 === oldW + 8 && v1 === oldH + 8) {
				wr16(ram, a, newW + 8);
				wr16(ram, a + 2, newH + 8);
			}
		}

		const deskPa = userDsBase + hwndDesktop;
		wr16(ram, deskPa + 0x1a, newW);
		wr16(ram, deskPa + 0x1c, newH);
		wr16(ram, deskPa + 0x22, newW);
		wr16(ram, deskPa + 0x24, newH);

		reprogramPlanarVga(machine, newW, newH);

		const styleOff = isWin30 ? 0x2e : 0x28;
		const moveSpecs: Array<{ h: number; x: number; y: number; w: number; ht: number; arrangeChildren: boolean }> = [];
		const visibleWindows: number[] = [];
		let hwnd = rd16(ram, deskPa + 0x02);
		for (let g = 0; g < 64 && hwnd !== 0 && hwnd + styleOff + 4 <= userDs.size; g++) {
			const a = userDsBase + hwnd;
			const style = (rd16(ram, a + styleOff) | (rd16(ram, a + styleOff + 2) << 16)) >>> 0;
			if ((style & WS_VISIBLE) !== 0) {
				visibleWindows.push(hwnd);
				if ((style & WS_MAXIMIZE) !== 0) {
					moveSpecs.push({ h: hwnd, x: -4, y: -4, w: newW + 8, ht: newH + 8, arrangeChildren: true });
				} else if ((style & WS_MINIMIZE) === 0) {
					const left = (rd16(ram, a + 0x16) << 16) >> 16;
					const top = (rd16(ram, a + 0x18) << 16) >> 16;
					const right = (rd16(ram, a + 0x1a) << 16) >> 16;
					const bottom = (rd16(ram, a + 0x1c) << 16) >> 16;
					const winW = right - left;
					const winH = bottom - top;
					if (left <= 0 && top <= 0 && right >= oldW && bottom >= oldH) {
						if (left < 0 || top < 0) {
							moveSpecs.push({ h: hwnd, x: -4, y: -4, w: newW + 8, ht: newH + 8, arrangeChildren: true });
						} else {
							moveSpecs.push({ h: hwnd, x: 0, y: 0, w: newW, ht: newH, arrangeChildren: true });
						}
					} else if (right > newW || bottom > newH || left < 0 || top < 0) {
						const cw = Math.min(newW, Math.max(64, winW));
						const ch = Math.min(newH, Math.max(48, winH));
						const cx = Math.max(0, Math.min(newW - cw, left));
						const cy = Math.max(0, Math.min(newH - ch, top));
						moveSpecs.push({ h: hwnd, x: cx, y: cy, w: cw, ht: ch, arrangeChildren: false });
					}
				}
			}
			hwnd = rd16(ram, a);
		}

		const fnWait = resolveRealOrdinal(ram, modUser, hmap, 112);
		const fnPeek = resolveRealOrdinal(ram, modUser, hmap, 109);
		const fnGet = resolveRealOrdinal(ram, modUser, hmap, 108);
		const fnMove = resolveRealOrdinal(ram, modUser, hmap, 56);
		const fnInval = resolveRealOrdinal(ram, modUser, hmap, 125);
		const fnUpdate = resolveRealOrdinal(ram, modUser, hmap, 124);
		const fnArrange = isWin30 ? resolveRealOrdinal(ram, modUser, hmap, 170) : null;

		const calls: Array<{ fn: RealFarProc; args: number[] }> = [];
		if (fnMove) {
			for (let i = 0; i < moveSpecs.length; i++) {
				const s = moveSpecs[i];
				calls.push({ fn: fnMove, args: [s.h, s.x & 0xffff, s.y & 0xffff, s.w & 0xffff, s.ht & 0xffff, 0] });
				if (s.arrangeChildren) {
					const child = rd16(ram, userDsBase + s.h + 0x02);
					if (child) {
						if (isWin30 && child + 0x34 <= userDs.size) {
							const ca = userDsBase + child;
							const mcL = (rd16(ram, ca + 0x1e) << 16) >> 16;
							const mcT = (rd16(ram, ca + 0x20) << 16) >> 16;
							const mcR = (rd16(ram, ca + 0x22) << 16) >> 16;
							const mcB = (rd16(ram, ca + 0x24) << 16) >> 16;
							const newMcW = Math.max(64, mcR - mcL + (newW - oldW));
							const newMcH = Math.max(48, mcB - mcT + (newH - oldH));
							let gc = rd16(ram, ca + 0x02);
							for (let gi = 0; gi < 16 && gc && gc + 0x34 <= userDs.size; gi++) {
								const ga = userDsBase + gc;
								const gStyle = (rd16(ram, ga + 0x2e) | (rd16(ram, ga + 0x30) << 16)) >>> 0;
								if ((gStyle & WS_VISIBLE) !== 0 && (gStyle & WS_MINIMIZE) === 0 && (gStyle & WS_MAXIMIZE) === 0) {
									const gl = ((rd16(ram, ga + 0x16) << 16) >> 16) - mcL;
									const gt = ((rd16(ram, ga + 0x18) << 16) >> 16) - mcT;
									const gr = ((rd16(ram, ga + 0x1a) << 16) >> 16) - mcL;
									const gb = ((rd16(ram, ga + 0x1c) << 16) >> 16) - mcT;
									if (gr > newMcW || gb > newMcH || gl < 0 || gt < 0) {
										const cw = Math.min(newMcW, Math.max(64, gr - gl));
										const ch = Math.min(newMcH, Math.max(48, gb - gt));
										const cx = Math.max(0, Math.min(newMcW - cw, gl));
										const cy = Math.max(0, Math.min(newMcH - ch, gt));
										calls.push({ fn: fnMove, args: [gc, cx & 0xffff, cy & 0xffff, cw & 0xffff, ch & 0xffff, 0] });
									}
								}
								gc = rd16(ram, ga);
							}
						}
						if (fnArrange) calls.push({ fn: fnArrange, args: [child] });
					}
				}
			}
		}
		if (fnArrange) calls.push({ fn: fnArrange, args: [hwndDesktop] });
		if (fnInval) calls.push({ fn: fnInval, args: [0, 0, 0, 1] });
		if (fnUpdate) {
			calls.push({ fn: fnUpdate, args: [hwndDesktop] });
			for (let i = 0; i < visibleWindows.length; i++) {
				calls.push({ fn: fnUpdate, args: [visibleWindows[i]] });
			}
		}

		const waitTargets = [fnWait, fnPeek, fnGet].filter((x): x is RealFarProc => x !== null);
		invokeRealWin16Calls(machine, waitTargets, calls);
		return true;
	}
}
