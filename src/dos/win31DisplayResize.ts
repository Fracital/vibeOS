// Live arbitrary-resolution display resize for 16-bit Windows 3.1 (Standard Mode, SVGA256.DRV).
//
// Windows 3.1 boots with SVGA256.DRV locked to 1024x768x8bpp in 64 KiB banked VGA mode
// (1024-byte scanline pitch, 64 scanlines/bank, 12-bank limit). This module dynamically:
// 1. Promotes SVGA256.DRV to a 2048-byte virtual scanline pitch (32 scanlines/bank, up to 127 banks)
//    so arbitrary widths up to 2048x1600 render without bank-boundary wraparound.
// 2. Updates SVGA256.DRV screen/cursor clamps, PDEVICE, GDIINFO/clip regions, USER system metrics,
//    rcCursorClip, rcScreen, rgptMinMax, Desktop WND, and Bochs VBE registers.
// 3. Catches USER.EXE's message loop (GetMessage/PeekMessage/WaitMessage) and invokes real Win16
//    USER!MoveWindow, USER!ArrangeIconicWindows, USER!InvalidateRect, and USER!UpdateWindow so
//    Program Manager and any maximized windows resize and repaint edge-to-edge.

import { loadSegmentDescriptor } from './pmode';
import type { VibeDosMachine } from './vibeDos';

const VBE_DISPI_IOPORT_INDEX = 0x01ce;
const VBE_DISPI_IOPORT_DATA = 0x01cf;
const VBE_DISPI_INDEX_XRES = 0x01;
const VBE_DISPI_INDEX_YRES = 0x02;
const VBE_DISPI_INDEX_BPP = 0x03;
const VBE_DISPI_INDEX_ENABLE = 0x04;
const VBE_DISPI_INDEX_VIRT_WIDTH = 0x06;
const VBE_DISPI_INDEX_X_OFFSET = 0x08;
const VBE_DISPI_INDEX_Y_OFFSET = 0x09;

const WIN31_PITCH_BYTES = 2048;
const WIN31_SCANLINES_PER_BANK = 32; // 65536 / 2048
const WIN31_MAX_WIDTH = 2048;
const WIN31_MAX_HEIGHT = 1600;
const WIN31_MIN_WIDTH = 640;
const WIN31_MIN_HEIGHT = 480;

const WS_MINIMIZE = 0x20000000;
const WS_VISIBLE = 0x10000000;
const WS_MAXIMIZE = 0x01000000;

interface LdtDesc {
	sel: number;
	base: number;
	limit: number;
	present: boolean;
	isCode: boolean;
}

interface NeModuleInfo {
	sel: number;
	base: number;
	limit: number;
	autoDs: number;
	segs: number[];
}

interface Win16FarProc {
	sel: number;
	off: number;
}

function rd16(ram: Uint8Array, a: number): number {
	return ram[a] | (ram[a + 1] << 8);
}

function wr16(ram: Uint8Array, a: number, v: number): void {
	ram[a] = v & 0xff;
	ram[a + 1] = (v >>> 8) & 0xff;
}

function getLdtDesc(ram: Uint8Array, ldtrBase: number, ldtrLimit: number, sel: number): LdtDesc | null {
	const idx = sel >>> 3;
	const off = (ldtrBase >>> 0) + idx * 8;
	if (idx * 8 + 7 > ldtrLimit || off + 8 > ram.length) return null;
	const lo = (ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24)) >>> 0;
	const hi = (ram[off + 4] | (ram[off + 5] << 8) | (ram[off + 6] << 16) | (ram[off + 7] << 24)) >>> 0;
	const present = (hi & 0x8000) !== 0;
	const type = (hi >>> 8) & 0x1f;
	const base = (((lo >>> 16) & 0xffff) | ((hi & 0xff) << 16) | (hi & 0xff000000)) >>> 0;
	let limit = (lo & 0xffff) | (hi & 0x000f0000);
	if (hi & 0x00800000) limit = ((limit << 12) | 0xfff) >>> 0;
	if (!present || type === 0 || base + limit >= ram.length) return null;
	return { sel, base, limit, present, isCode: (type & 8) !== 0 };
}

function findNeModule(ram: Uint8Array, ldtrBase: number, ldtrLimit: number, targetName: string): NeModuleInfo | null {
	const count = Math.min(8192, (ldtrLimit + 1) >>> 3);
	const upper = targetName.toUpperCase();
	for (let i = 1; i < count; i++) {
		const d = getLdtDesc(ram, ldtrBase, ldtrLimit, (i << 3) | 7);
		if (!d || d.isCode || d.limit < 0x40) continue;
		if (ram[d.base] !== 0x4e || ram[d.base + 1] !== 0x45) continue; // 'NE'
		const resOff = rd16(ram, d.base + 0x26);
		if (!resOff || resOff + 1 + upper.length > d.limit) continue;
		if (ram[d.base + resOff] !== upper.length) continue;
		let match = true;
		for (let j = 0; j < upper.length; j++) {
			let ch = ram[d.base + resOff + 1 + j];
			if (ch >= 0x61 && ch <= 0x7a) ch -= 0x20;
			if (ch !== upper.charCodeAt(j)) {
				match = false;
				break;
			}
		}
		if (!match) continue;
		const segCount = rd16(ram, d.base + 0x1c);
		const segTab = rd16(ram, d.base + 0x22);
		const autoDs = rd16(ram, d.base + 0x0e);
		if (segCount === 0 || segCount > 128 || segTab + segCount * 10 > d.limit + 1) continue;
		const segs: number[] = [];
		for (let s = 0; s < segCount; s++) {
			const h = rd16(ram, d.base + segTab + s * 10 + 8);
			segs.push(h ? (h | 7) : 0);
		}
		return { sel: d.sel, base: d.base, limit: d.limit, autoDs, segs };
	}
	return null;
}

function resolveWin16Ordinal(ram: Uint8Array, mod: NeModuleInfo, ord: number): Win16FarProc | null {
	let pos = rd16(ram, mod.base + 0x04);
	let guard = 0;
	while (pos && pos + 6 <= mod.limit && guard++ < 512) {
		const firstOrd = rd16(ram, mod.base + pos);
		const lastOrd = rd16(ram, mod.base + pos + 2);
		const nextBundle = rd16(ram, mod.base + pos + 4);
		if (ord > firstOrd && ord <= lastOrd) {
			const entryOff = pos + 6 + (ord - firstOrd - 1) * 5;
			if (entryOff + 5 > mod.limit + 1) return null;
			const segNum = ram[mod.base + entryOff + 2];
			const off = rd16(ram, mod.base + entryOff + 3);
			if (segNum === 0 || segNum > mod.segs.length) return null;
			const sel = mod.segs[segNum - 1];
			return sel ? { sel, off } : null;
		}
		if (nextBundle === 0 || nextBundle <= pos) break;
		pos = nextBundle;
	}
	return null;
}

function findUserSysMetricsOffset(ram: Uint8Array, userDs: LdtDesc, oldW: number, oldH: number): number {
	// SM_CXSCREEN=oldW, SM_CYSCREEN=oldH, followed by SM_CXVSCROLL (13..24), SM_CYHSCROLL (13..24)
	for (let off = 0x20; off + 40 <= userDs.limit; off += 2) {
		if (rd16(ram, userDs.base + off) !== oldW) continue;
		if (rd16(ram, userDs.base + off + 2) !== oldH) continue;
		const cxVScroll = rd16(ram, userDs.base + off + 4);
		const cyHScroll = rd16(ram, userDs.base + off + 6);
		const cyCaption = rd16(ram, userDs.base + off + 8);
		const cxBorder = rd16(ram, userDs.base + off + 10);
		if (cxVScroll >= 12 && cxVScroll <= 24 && cyHScroll === cxVScroll && cyCaption >= 16 && cyCaption <= 32 && cxBorder >= 1 && cxBorder <= 2) {
			return off;
		}
	}
	return -1;
}

function findDesktopHwnd(ram: Uint8Array, userDs: LdtDesc, oldW: number, oldH: number): number {
	// Desktop WND: hwndNext=0, hwndChild!=0, hwndParent=0, hwndOwner=0,
	// rcWindow=[0,0,oldW,oldH] at +0x08, rcClient=[0,0,oldW,oldH] at +0x10.
	for (let off = 0x400; off + 0x2c <= userDs.limit; off += 2) {
		const b = userDs.base + off;
		if (rd16(ram, b + 0x00) !== 0) continue; // hwndNext
		const child = rd16(ram, b + 0x02);
		if (child === 0 || child >= userDs.limit) continue;
		if (rd16(ram, b + 0x04) !== 0 || rd16(ram, b + 0x06) !== 0) continue; // parent, owner
		if (
			rd16(ram, b + 0x08) === 0 &&
			rd16(ram, b + 0x0a) === 0 &&
			rd16(ram, b + 0x0c) === oldW &&
			rd16(ram, b + 0x0e) === oldH &&
			rd16(ram, b + 0x10) === 0 &&
			rd16(ram, b + 0x12) === 0 &&
			rd16(ram, b + 0x14) === oldW &&
			rd16(ram, b + 0x16) === oldH
		) {
			return off;
		}
	}
	return -1;
}

export class Win31DisplayResizer {
	private promotedPitch = false;

	reset(): void {
		this.promotedPitch = false;
	}

	/**
	 * Attempts a live arbitrary-resolution display resize on a running Windows 3.1 Standard Mode
	 * (SVGA256.DRV 8bpp) guest. Returns true if the guest was recognized as Windows 3.1 and
	 * handled (including when already at the requested resolution), or false if not Win3.1.
	 */
	tryResize(machine: VibeDosMachine, requestedW: number, requestedH: number): boolean {
		const cpu = machine.cpu;
		// Windows 3.1 Standard Mode: 16-bit protected mode (CR0.PE=1), no paging (CR0.PG=0), 8bpp SVGA.
		if ((cpu.mmu.cr0 & 1) === 0 || (cpu.mmu.cr0 & 0x80000000) !== 0) return false;
		if (!machine.svga.isEnabled()) return false;
		const mode = machine.svga.getMode();
		if (mode.bpp !== 8) return false;
		if (cpu.ldtr.limit < 0x40) return false;

		const newW = Math.max(WIN31_MIN_WIDTH, Math.min(WIN31_MAX_WIDTH, Math.round(requestedW / 8) * 8));
		const newH = Math.max(WIN31_MIN_HEIGHT, Math.min(WIN31_MAX_HEIGHT, Math.round(requestedH / 2) * 2));
		const oldW = mode.width;
		const oldH = mode.height;
		if (oldW === newW && oldH === newH) return true;

		const ram = machine.memory.ram;
		const ldtrBase = cpu.ldtr.base >>> 0;
		const ldtrLimit = cpu.ldtr.limit >>> 0;

		const modDisp = findNeModule(ram, ldtrBase, ldtrLimit, 'DISPLAY');
		const modGdi = findNeModule(ram, ldtrBase, ldtrLimit, 'GDI');
		const modUser = findNeModule(ram, ldtrBase, ldtrLimit, 'USER');
		if (!modDisp || !modGdi || !modUser) return false;
		if (modDisp.segs.length < 17 || modDisp.autoDs < 1 || modGdi.autoDs < 1 || modUser.autoDs < 2) {
			return false;
		}

		const dDisp1 = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[0]); // _TEXT
		const dDisp2 = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[1]); // BitBlt
		const dDisp5 = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[4]); // UpdateColors
		const dDisp7 = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[6]); // Pixel
		const dDispBank = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[10]); // Bank switch
		const dDispDs = getLdtDesc(ram, ldtrBase, ldtrLimit, modDisp.segs[modDisp.autoDs - 1]);
		const dGdiDs = getLdtDesc(ram, ldtrBase, ldtrLimit, modGdi.segs[modGdi.autoDs - 1]);
		const dUser44 = getLdtDesc(ram, ldtrBase, ldtrLimit, modUser.segs[modUser.autoDs - 2]);
		const dUserDs = getLdtDesc(ram, ldtrBase, ldtrLimit, modUser.segs[modUser.autoDs - 1]);
		if (!dDisp1 || !dDisp2 || !dDisp5 || !dDisp7 || !dDispBank || !dDispDs || !dGdiDs || !dUser44 || !dUserDs) {
			return false;
		}

		// Verify SVGA256.DRV instruction signatures before patching any code bytes.
		if (
			dDisp1.limit < 0x2ad5 ||
			dDisp2.limit < 0x10dc ||
			dDisp5.limit < 0x245 ||
			dDisp7.limit < 0xb0 ||
			dDispBank.limit < 0x18 ||
			ram[dDisp1.base + 0x1a80] !== 0x3d || // cmp ax, width
			ram[dDisp1.base + 0x2903] !== 0xba || // mov dx, pitch
			ram[dDispBank.base + 0x0d] !== 0x80 ||
			ram[dDispBank.base + 0x0e] !== 0xfa
		) {
			return false;
		}

		const sysMetOff = findUserSysMetricsOffset(ram, dUserDs, oldW, oldH);
		const hwndDesktop = findDesktopHwnd(ram, dUserDs, oldW, oldH);
		if (sysMetOff < 0 || hwndDesktop < 0) return false;

		// 1. Promote SVGA256.DRV to 2048-byte virtual scanline pitch (32 scanlines per 64 KiB bank).
		if (!this.promotedPitch || mode.virtWidth !== WIN31_PITCH_BYTES) {
			ram[dDispBank.base + 0x0f] = 0x7f; // bank limit 0x0c -> 0x7f (127 banks = 8 MiB)
			for (const off of [0x2904, 0x2a7e, 0x2ad1]) {
				const cur = rd16(ram, dDisp1.base + off);
				if (cur === 0x0400 || cur === WIN31_PITCH_BYTES) wr16(ram, dDisp1.base + off, WIN31_PITCH_BYTES);
			}
			const bPitch = rd16(ram, dDisp2.base + 0x722);
			if (bPitch === 0x0400 || bPitch === WIN31_PITCH_BYTES) wr16(ram, dDisp2.base + 0x722, WIN31_PITCH_BYTES);
			if (ram[dDisp2.base + 0x10c7] === 0xc1 && ram[dDisp2.base + 0x10c8] === 0xea) ram[dDisp2.base + 0x10c9] = 5;
			if (ram[dDisp2.base + 0x10d6] === 0xc1 && ram[dDisp2.base + 0x10d7] === 0xe9) ram[dDisp2.base + 0x10d8] = 5;
			for (const off of [0x210, 0x241]) {
				const cur = rd16(ram, dDisp5.base + off);
				if (cur === 0x0400 || cur === WIN31_PITCH_BYTES) wr16(ram, dDisp5.base + off, WIN31_PITCH_BYTES);
			}
			const pPitch = rd16(ram, dDisp7.base + 0xab);
			if (pPitch === 0x0400 || pPitch === WIN31_PITCH_BYTES) wr16(ram, dDisp7.base + 0xab, WIN31_PITCH_BYTES);
			this.promotedPitch = true;
		}

		// 2. Update SVGA256.DRV dynamic width/height clamps and DGROUP screen size.
		wr16(ram, dDisp1.base + 0x1a81, newW);
		wr16(ram, dDisp1.base + 0x1a86, newW - 1);
		wr16(ram, dDisp1.base + 0x1a91, newH);
		wr16(ram, dDisp1.base + 0x1a96, newH - 1);
		wr16(ram, dDisp1.base + 0x2516, newW);
		wr16(ram, dDisp1.base + 0x28d1, newW - 0x30);
		wr16(ram, dDisp1.base + 0x28d7, newW - 0x30);
		wr16(ram, dDisp1.base + 0x28f7, newH - 1);
		wr16(ram, dDisp1.base + 0x28fd, newH - 1);
		wr16(ram, dDisp2.base + 0x6d2, newW);
		wr16(ram, dDisp2.base + 0x6d8, newW);
		if (dDispDs.limit >= 0x102) {
			wr16(ram, dDispDs.base + 0xfe, newW);
			wr16(ram, dDispDs.base + 0x100, newH);
		}

		// Flush JIT / decoded instruction cache because SVGA256.DRV code bytes changed.
		cpu.invalidateCodeCache();

		// 3. Patch screen PDEVICE (bmType=0x024f, bmWidth=oldW, bmHeight=oldH).
		const ldtCount = Math.min(8192, (ldtrLimit + 1) >>> 3);
		for (let i = 1; i < ldtCount; i++) {
			const d = getLdtDesc(ram, ldtrBase, ldtrLimit, (i << 3) | 7);
			if (!d || d.isCode || d.limit < 0x1c) continue;
			if (rd16(ram, d.base) === 0x024f && rd16(ram, d.base + 2) === oldW && rd16(ram, d.base + 4) === oldH) {
				wr16(ram, d.base + 2, newW);
				wr16(ram, d.base + 4, newH);
				wr16(ram, d.base + 6, WIN31_PITCH_BYTES);
				wr16(ram, d.base + 0x18, WIN31_SCANLINES_PER_BANK);
			}
		}

		// 4. Patch GDI DGROUP (GDIINFO + screen HRGN / DC visrgns).
		for (let off = 0; off + 3 <= dGdiDs.limit; off += 2) {
			if (rd16(ram, dGdiDs.base + off) === oldW && rd16(ram, dGdiDs.base + off + 2) === oldH) {
				wr16(ram, dGdiDs.base + off, newW);
				wr16(ram, dGdiDs.base + off + 2, newH);
			}
		}
		for (let off = 4; off + 5 <= dGdiDs.limit; off += 2) {
			if (
				rd16(ram, dGdiDs.base + off - 4) === oldH &&
				rd16(ram, dGdiDs.base + off - 2) === 0 &&
				rd16(ram, dGdiDs.base + off) === oldW
			) {
				wr16(ram, dGdiDs.base + off - 4, newH);
				wr16(ram, dGdiDs.base + off, newW);
			}
		}

		// 5. Patch USER:SEG44 (rcCursorClip + rcScreen next to ptCursor), clamping ptCursor/ptCursor2
		// inside the new clip rect so shrinking the screen never leaves ptCursor out of bounds.
		for (let off = 0; off + 3 <= dUser44.limit; off++) {
			if (rd16(ram, dUser44.base + off) === oldW && rd16(ram, dUser44.base + off + 2) === oldH) {
				wr16(ram, dUser44.base + off, newW);
				wr16(ram, dUser44.base + off + 2, newH);
				if (
					off >= 22 &&
					rd16(ram, dUser44.base + off - 4) === 0 &&
					rd16(ram, dUser44.base + off - 2) === 0 &&
					rd16(ram, dUser44.base + off - 22) === 0x0001 &&
					rd16(ram, dUser44.base + off - 20) === 0x0002 &&
					rd16(ram, dUser44.base + off - 18) === 0 &&
					rd16(ram, dUser44.base + off - 16) === 0 &&
					rd16(ram, dUser44.base + off - 14) === 0
				) {
					for (const ptOff of [off - 12, off - 8]) {
						const rawX = (rd16(ram, dUser44.base + ptOff) << 16) >> 16;
						const rawY = (rd16(ram, dUser44.base + ptOff + 2) << 16) >> 16;
						const cx = Math.max(0, Math.min(newW - 1, rawX));
						const cy = Math.max(0, Math.min(newH - 1, rawY));
						if (cx !== rawX) wr16(ram, dUser44.base + ptOff, cx);
						if (cy !== rawY) wr16(ram, dUser44.base + ptOff + 2, cy);
					}
				}
			}
		}

		// 6. Patch USER DGROUP (rgwSysMet, rcScreen, rgptMinMax, Desktop WND).
		const cyCaption = rd16(ram, dUserDs.base + sysMetOff + 4 * 2);
		wr16(ram, dUserDs.base + sysMetOff + 0 * 2, newW); // SM_CXSCREEN
		wr16(ram, dUserDs.base + sysMetOff + 1 * 2, newH); // SM_CYSCREEN
		wr16(ram, dUserDs.base + sysMetOff + 16 * 2, newW); // SM_CXFULLSCREEN
		wr16(ram, dUserDs.base + sysMetOff + 17 * 2, Math.max(0, newH - cyCaption)); // SM_CYFULLSCREEN

		// Update cached rcScreen (oldW, oldH) and rgptMinMax (oldW+8, oldH+8) in USER globals.
		const globalEnd = Math.min(dUserDs.limit - 3, hwndDesktop);
		for (let off = sysMetOff + 88; off <= globalEnd; off += 2) {
			const a = rd16(ram, dUserDs.base + off);
			const b = rd16(ram, dUserDs.base + off + 2);
			if (a === oldW && b === oldH) {
				wr16(ram, dUserDs.base + off, newW);
				wr16(ram, dUserDs.base + off + 2, newH);
			} else if (a === oldW + 8 && b === oldH + 8) {
				wr16(ram, dUserDs.base + off, newW + 8);
				wr16(ram, dUserDs.base + off + 2, newH + 8);
			}
		}

		// Desktop WND rcWindow & rcClient
		wr16(ram, dUserDs.base + hwndDesktop + 0x0c, newW);
		wr16(ram, dUserDs.base + hwndDesktop + 0x0e, newH);
		wr16(ram, dUserDs.base + hwndDesktop + 0x14, newW);
		wr16(ram, dUserDs.base + hwndDesktop + 0x16, newH);

		// 7. Reprogram Bochs VBE SVGA registers (8bpp, 2048-byte virtual pitch).
		const vbeWrite = (idx: number, val: number): void => {
			machine.svga.out16(VBE_DISPI_IOPORT_INDEX, idx);
			machine.svga.out16(VBE_DISPI_IOPORT_DATA, val);
		};
		machine.svga.vram.fill(0, 0, Math.min(machine.svga.vram.length, WIN31_PITCH_BYTES * Math.max(oldH, newH)));
		vbeWrite(VBE_DISPI_INDEX_ENABLE, 0x00);
		vbeWrite(VBE_DISPI_INDEX_XRES, newW);
		vbeWrite(VBE_DISPI_INDEX_YRES, newH);
		vbeWrite(VBE_DISPI_INDEX_BPP, 8);
		vbeWrite(VBE_DISPI_INDEX_VIRT_WIDTH, WIN31_PITCH_BYTES);
		vbeWrite(VBE_DISPI_INDEX_X_OFFSET, 0);
		vbeWrite(VBE_DISPI_INDEX_Y_OFFSET, 0);
		vbeWrite(VBE_DISPI_INDEX_ENABLE, 0x41);

		// 8. Collect ALL visible top-level HWNDs under Desktop (maximized, full-screen, or oversized)
		// and invoke USER!MoveWindow + ArrangeIconicWindows + InvalidateRect + UpdateWindow in the
		// guest's message loop.
		const moveSpecs: Array<{ h: number; x: number; y: number; w: number; ht: number; arrangeChildren: boolean }> = [];
		const visibleWindows: number[] = [];
		let hwnd = rd16(ram, dUserDs.base + hwndDesktop + 0x02);
		let guard = 0;
		while (hwnd && hwnd + 0x2c <= dUserDs.limit && guard++ < 64) {
			const a = dUserDs.base + hwnd;
			const style = (rd16(ram, a + 0x28) | (rd16(ram, a + 0x2a) << 16)) >>> 0;
			if ((style & WS_VISIBLE) !== 0) {
				visibleWindows.push(hwnd);
				if ((style & WS_MAXIMIZE) !== 0) {
					moveSpecs.push({ h: hwnd, x: -4, y: -4, w: newW + 8, ht: newH + 8, arrangeChildren: true });
				} else if ((style & WS_MINIMIZE) === 0) {
					const left = (rd16(ram, a + 0x08) << 16) >> 16;
					const top = (rd16(ram, a + 0x0a) << 16) >> 16;
					const right = (rd16(ram, a + 0x0c) << 16) >> 16;
					const bottom = (rd16(ram, a + 0x0e) << 16) >> 16;
					const winW = right - left;
					const winH = bottom - top;
					if (winW >= oldW - 16 && winH >= oldH - 16) {
						if (left >= -8 && left < 0 && top >= -8 && top < 0 && right >= oldW - 4 && bottom >= oldH - 4) {
							moveSpecs.push({ h: hwnd, x: -4, y: -4, w: newW + 8, ht: newH + 8, arrangeChildren: true });
						} else {
							moveSpecs.push({ h: hwnd, x: 0, y: 0, w: newW, ht: newH, arrangeChildren: true });
						}
					} else if (right > newW || bottom > newH || left < 0 || top < 0) {
						const cw = Math.min(newW, Math.max(Math.min(120, newW), winW));
						const ch = Math.min(newH, Math.max(Math.min(80, newH), winH));
						const cx = Math.max(0, Math.min(newW - cw, left));
						const cy = Math.max(0, Math.min(newH - ch, top));
						moveSpecs.push({ h: hwnd, x: cx, y: cy, w: cw, ht: ch, arrangeChildren: false });
					}
				}
			}
			hwnd = rd16(ram, a + 0x00);
		}

		const fnWait = resolveWin16Ordinal(ram, modUser, 112);
		const fnPeek = resolveWin16Ordinal(ram, modUser, 109);
		const fnGet = resolveWin16Ordinal(ram, modUser, 108);
		const fnMove = resolveWin16Ordinal(ram, modUser, 56);
		const fnInval = resolveWin16Ordinal(ram, modUser, 125);
		const fnUpdate = resolveWin16Ordinal(ram, modUser, 124);
		const fnArrange = resolveWin16Ordinal(ram, modUser, 170);

		const waitTargets = [fnWait, fnPeek, fnGet].filter((x): x is Win16FarProc => x !== null);
		if (waitTargets.length > 0 && fnMove && fnInval) {
			let hit = false;
			for (let step = 0; step < 300_000; step++) {
				for (let i = 0; i < waitTargets.length; i++) {
					const t = waitTargets[i];
					if (cpu.cs === t.sel && (cpu.eip & 0xffff) === t.off) {
						hit = true;
						break;
					}
				}
				if (hit) break;
				if (cpu.halted) {
					machine.stepFrame(2000, 16);
				} else {
					machine.stepFrame(1);
				}
			}

			if (hit) {
				const dSs = getLdtDesc(ram, ldtrBase, ldtrLimit, cpu.ss);
				if (dSs && (cpu.esp & 0xffff) >= 0x200) {
					const savedCs = cpu.cs;
					const savedEip = cpu.eip;
					const savedSs = cpu.ss;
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

					const setSeg = (segIdx: number, sel: number): void => {
						const desc = loadSegmentDescriptor(cpu.getDescriptorMemory(), sel, cpu.gdtr, cpu.ldtr);
						cpu.setSegmentCache(segIdx, desc);
					};
					const push16 = (val: number): void => {
						const sp = (cpu.esp - 2) & 0xffff;
						cpu.esp = (cpu.esp & ~0xffff) | sp;
						wr16(ram, dSs.base + sp, val & 0xffff);
					};
					const callWin16 = (fn: Win16FarProc, args: number[]): boolean => {
						const retCs = savedCs;
						const retIp = savedEip & 0xffff;
						const expectedRetSp = cpu.esp & 0xffff;
						for (let i = 0; i < args.length; i++) push16(args[i]);
						push16(retCs);
						push16(retIp);
						setSeg(1, fn.sel);
						cpu.eip = fn.off;
						cpu.halted = false;
						for (let ran = 0; ran < 4_000_000; ran++) {
							if (cpu.terminated) return false;
							if (cpu.halted) {
								machine.stepFrame(2000, 16);
							} else {
								machine.stepFrame(1);
							}
							if (cpu.cs === retCs && (cpu.eip & 0xffff) === retIp && (cpu.esp & 0xffff) === expectedRetSp) {
								return true;
							}
						}
						return false;
					};

					let ok = true;
					for (let i = 0; i < moveSpecs.length && ok; i++) {
						const s = moveSpecs[i];
						ok = callWin16(fnMove, [s.h, s.x & 0xffff, s.y & 0xffff, s.w & 0xffff, s.ht & 0xffff, 1]);
						if (ok && s.arrangeChildren && fnArrange) {
							const child = rd16(ram, dUserDs.base + s.h + 0x02);
							if (child) ok = callWin16(fnArrange, [child]);
						}
					}
					if (ok && fnArrange) ok = callWin16(fnArrange, [hwndDesktop]);
					if (ok) ok = callWin16(fnInval, [0, 0, 0, 1]);
					if (ok && fnUpdate) {
						ok = callWin16(fnUpdate, [hwndDesktop]);
						for (let i = 0; i < visibleWindows.length && ok; i++) {
							ok = callWin16(fnUpdate, [visibleWindows[i]]);
						}
					}

					setSeg(1, savedCs);
					cpu.eip = savedEip;
					setSeg(2, savedSs);
					cpu.esp = savedSp;
					setSeg(3, savedDs);
					setSeg(0, savedEs);
					cpu.eax = savedAx;
					cpu.ebx = savedBx;
					cpu.ecx = savedCx;
					cpu.edx = savedDx;
					cpu.esi = savedSi;
					cpu.edi = savedDi;
					cpu.ebp = savedBp;
					cpu.eflags = savedFlags;

					// Pump a few frames so WM_PAINT finishes before the next frame is presented.
					for (let i = 0; i < 12; i++) machine.stepFrame(50_000, 16);
				}
			}
		}

		return true;
	}
}
