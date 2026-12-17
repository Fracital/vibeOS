// Live guest display resize for 32-bit Windows NT guests (NT 4.0, XP, etc.) on the TS engine.
//
// Mirrors rust/crates/vibe-dev/src/display_resize.rs:
// 1. Patches in-RAM video miniport / win32k dynamic mode tables (vgapnp.sys, win32k.sys
//    "framebuf" DEVMODEW, VIDEO_MODE_INFORMATION, and BearWindows NT 4.0 vbemp.sys packed
//    255-byte VBE_MODEINFO + ModeNumbers) for dynamic VBE modes 0x0160/0x0161.
// 2. Discovers USER32.dll (via TEB->PEB->Ldr at CPL 3 or physical PE scan + page-directory
//    derivation while halted at CPL 0), temporarily traps Ring 3 message-pump entry points
//    with FE 38 C1, invokes USER32!ChangeDisplaySettingsW on the thread's own user stack
//    with a return trampoline FE 38 C2 (in .text slack or inline stack trampoline for 32-bit
//    non-NX guests), and restores all registers and patched bytes on return.

import type { Cpu16 } from './cpu16';
import { VBE_DYNAMIC_MODE_16BPP, VBE_DYNAMIC_MODE_32BPP } from './svga';
import type { VibeDosMachine } from './vibeDos';

export const CB_DISPLAY_RESIZE = 0xC1;
export const CB_DISPLAY_RESIZE_RET = 0xC2;

const TRAP_ENTRY = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE]);
const TRAP_RET = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE_RET]);

const DM_BITSPERPEL = 0x0004_0000;
const DM_PELSWIDTH = 0x0008_0000;
const DM_PELSHEIGHT = 0x0010_0000;

const DISP_CHANGE_SUCCESSFUL = 0;
const DISP_CHANGE_FAILED = -1;
const DISP_CHANGE_BADMODE = -2;
const DISP_CHANGE_BADPARAM = -5;

const IN_FLIGHT_TIMEOUT_INSTRS = 4_000_000_000;
const POLL_INTERVAL_DISCOVER = 20_000;
const POLL_INTERVAL_ARMED = 50_000;
const MAX_ATTEMPTS = 8;
const SHELL_PRIORITY_POLLS = 4;

const DEVMODEW_SIZE = 220;
const VGAPNP_MODE_SIZE = 0x3C;
const VBE_LFB_DYNAMIC_16BPP = VBE_DYNAMIC_MODE_16BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP = VBE_DYNAMIC_MODE_32BPP | 0x4000;
const LFB_BASE_DEFAULT = 0xE000_0000;
const DYNAMIC_MODE_SCAN_CAP = 1024 * 1024 * 1024;

const FRAMEBUF_UTF16 = new Uint8Array([
	0x66, 0, 0x72, 0, 0x61, 0, 0x6D, 0, 0x65, 0, 0x62, 0, 0x75, 0, 0x66, 0, 0, 0,
]);

const NT4_MODE_NUMS = new Uint8Array([
	0x01, 0x41, 0x03, 0x41, 0x05, 0x41, 0x11, 0x41, 0x12, 0x41, 0x14, 0x41,
	0x15, 0x41, 0x17, 0x41, 0x18, 0x41, 0x40, 0x41, 0x41, 0x41, 0x42, 0x41,
]);

const HOOK_NAMES_NT = [
	'PeekMessageW',
	'GetMessageW',
	'PeekMessageA',
	'GetMessageA',
	'WaitMessage',
	'MsgWaitForMultipleObjectsEx',
	'MsgWaitForMultipleObjects',
	'DispatchMessageW',
	'TranslateMessage',
	'DispatchMessageA',
];

const FALLBACK_MODES: ReadonlyArray<readonly [number, number]> = [
	[2560, 1440],
	[1920, 1080],
	[1856, 960],
	[1840, 968],
	[1760, 990],
	[1680, 1050],
	[1600, 900],
	[1536, 864],
	[1440, 900],
	[1366, 768],
	[1360, 768],
	[1280, 1024],
	[1280, 960],
	[1280, 800],
	[1280, 720],
	[1152, 864],
	[1024, 768],
	[800, 600],
	[640, 480],
];

interface ResizeRequest {
	requestedWidth: number;
	requestedHeight: number;
	width: number;
	height: number;
	bpp: number;
	includeBpp: boolean;
	attempts: number;
	polls: number;
	isFallback: boolean;
	fallbacks: Array<[number, number]>;
}

interface EntryHook {
	va: number;
	phys: [number, number, number];
	orig: [number, number, number];
	armed: boolean;
}

interface User32Target {
	changeDisplayVa: number;
	retVa: number;
	retPhys: [number, number, number];
	retOrig: [number, number, number];
	retArmed: boolean;
	hooks: EntryHook[];
}

interface SavedCall {
	eax: number;
	ecx: number;
	edx: number;
	ebx: number;
	esp: number;
	ebp: number;
	esi: number;
	edi: number;
	eip: number;
	eflags: number;
	width: number;
	height: number;
	bpp: number;
	includeBpp: boolean;
}

interface DynamicModeCache {
	vgapnpModes: Array<[number, number]>;
	win32kDevmodes: Array<[number, number]>;
	vmiEntries: Array<[number, number, number]>;
	/** NT 4.0 vbemp.sys pair of dynamic 32bpp slots [slot9, slot10] as [miPa, mnPa]. */
	vbempNt4Pair: [[number, number], [number, number]] | null;
	nt4SlotParity: number;
	nt4DmSlot: [number, number];
	lastNt4Dim: [number, number] | null;
}

interface Paging32 {
	cr3: number;
	pae: boolean;
	pse: boolean;
}

function rd16(ram: Uint8Array, pa: number): number {
	return ram[pa] | (ram[pa + 1] << 8);
}

function rd32(ram: Uint8Array, pa: number): number {
	return (ram[pa] | (ram[pa + 1] << 8) | (ram[pa + 2] << 16) | (ram[pa + 3] << 24)) >>> 0;
}

function wr16(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
}

function wr32(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
	ram[pa + 2] = (v >>> 16) & 0xFF;
	ram[pa + 3] = (v >>> 24) & 0xFF;
}

function bytesAre3(ram: Uint8Array, phys: [number, number, number], expected: Uint8Array | [number, number, number]): boolean {
	return (
		phys[0] < ram.length &&
		phys[1] < ram.length &&
		phys[2] < ram.length &&
		ram[phys[0]] === expected[0] &&
		ram[phys[1]] === expected[1] &&
		ram[phys[2]] === expected[2]
	);
}

function writePhys3(ram: Uint8Array, phys: [number, number, number], bytes: Uint8Array | [number, number, number]): void {
	ram[phys[0]] = bytes[0];
	ram[phys[1]] = bytes[1];
	ram[phys[2]] = bytes[2];
}

function translateRo32(ram: Uint8Array, pg: Paging32, lin: number): number {
	const v = lin >>> 0;
	if (pg.pae) {
		const pdptBase = pg.cr3 & 0xFFFF_FFE0;
		const pdpteOff = pdptBase + (((v >>> 30) & 3) * 8);
		if (pdpteOff + 8 > ram.length) return -1;
		const pdpteLo = rd32(ram, pdpteOff);
		const pdpteHi = rd32(ram, pdpteOff + 4);
		if ((pdpteLo & 1) === 0 || (pdpteHi & 0xFFFFF) !== 0) return -1;
		const pdBase = pdpteLo & 0xFFFF_F000;
		const pdeOff = pdBase + (((v >>> 21) & 0x1FF) * 8);
		if (pdeOff + 8 > ram.length) return -1;
		const pdeLo = rd32(ram, pdeOff);
		const pdeHi = rd32(ram, pdeOff + 4);
		if ((pdeLo & 1) === 0 || (pdeHi & 0xFFFFF) !== 0) return -1;
		if ((pdeLo & 0x80) !== 0) {
			const pa = ((pdeLo & 0xFFE0_0000) | (v & 0x1F_FFFF)) >>> 0;
			return pa < ram.length ? pa : -1;
		}
		const ptBase = pdeLo & 0xFFFF_F000;
		const pteOff = ptBase + (((v >>> 12) & 0x1FF) * 8);
		if (pteOff + 8 > ram.length) return -1;
		const pteLo = rd32(ram, pteOff);
		const pteHi = rd32(ram, pteOff + 4);
		if ((pteLo & 1) === 0 || (pteHi & 0xFFFFF) !== 0) return -1;
		const pa = ((pteLo & 0xFFFF_F000) | (v & 0xFFF)) >>> 0;
		return pa < ram.length ? pa : -1;
	}

	const pdBase = pg.cr3 & 0xFFFF_F000;
	const pdeOff = pdBase + (((v >>> 22) & 0x3FF) * 4);
	if (pdeOff + 4 > ram.length) return -1;
	const pde = rd32(ram, pdeOff);
	if ((pde & 1) === 0) return -1;
	if ((pde & 0x80) !== 0 && pg.pse) {
		const pa = ((pde & 0xFFC0_0000) | (v & 0x3F_FFFF)) >>> 0;
		return pa < ram.length ? pa : -1;
	}
	const ptBase = pde & 0xFFFF_F000;
	const pteOff = ptBase + (((v >>> 12) & 0x3FF) * 4);
	if (pteOff + 4 > ram.length) return -1;
	const pte = rd32(ram, pteOff);
	if ((pte & 1) === 0) return -1;
	const pa = ((pte & 0xFFFF_F000) | (v & 0xFFF)) >>> 0;
	return pa < ram.length ? pa : -1;
}

function translate3(ram: Uint8Array, pg: Paging32, va: number): [number, number, number] | null {
	const p0 = translateRo32(ram, pg, va);
	if (p0 < 0) return null;
	const p1 = translateRo32(ram, pg, (va + 1) >>> 0);
	if (p1 < 0) return null;
	const p2 = translateRo32(ram, pg, (va + 2) >>> 0);
	if (p2 < 0) return null;
	return [p0, p1, p2];
}

function readGuestVirt(ram: Uint8Array, pg: Paging32, va: number, out: Uint8Array): boolean {
	let off = 0;
	while (off < out.length) {
		const cur = (va + off) >>> 0;
		const pa = translateRo32(ram, pg, cur);
		if (pa < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		const n = Math.min(pageRem, out.length - off);
		if (pa + n > ram.length) return false;
		out.set(ram.subarray(pa, pa + n), off);
		off += n;
	}
	return true;
}

function writeGuestVirt(ram: Uint8Array, pg: Paging32, va: number, data: Uint8Array): boolean {
	let off = 0;
	while (off < data.length) {
		const cur = (va + off) >>> 0;
		const pa = translateRo32(ram, pg, cur);
		if (pa < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		const n = Math.min(pageRem, data.length - off);
		if (pa + n > ram.length) return false;
		ram.set(data.subarray(off, off + n), pa);
		off += n;
	}
	return true;
}

function isRangeWritable(ram: Uint8Array, pg: Paging32, va: number, len: number): boolean {
	let off = 0;
	while (off < len) {
		const cur = (va + off) >>> 0;
		if (translateRo32(ram, pg, cur) < 0) return false;
		const pageRem = 0x1000 - (cur & 0xFFF);
		off += Math.min(pageRem, len - off);
	}
	return true;
}

function readU16V(ram: Uint8Array, pg: Paging32, va: number): number {
	const buf = new Uint8Array(2);
	if (!readGuestVirt(ram, pg, va, buf)) return -1;
	return buf[0] | (buf[1] << 8);
}

function readU32V(ram: Uint8Array, pg: Paging32, va: number): number {
	const buf = new Uint8Array(4);
	if (!readGuestVirt(ram, pg, va, buf)) return -1;
	return (buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) >>> 0;
}

function readCstrV(ram: Uint8Array, pg: Paging32, va: number, maxLen: number): string | null {
	let s = '';
	const b = new Uint8Array(1);
	for (let i = 0; i < maxLen; i++) {
		if (!readGuestVirt(ram, pg, (va + i) >>> 0, b)) return null;
		if (b[0] === 0) break;
		s += String.fromCharCode(b[0]);
	}
	return s;
}

function cpuPaging(cpu: Cpu16): Paging32 {
	return {
		cr3: cpu.mmu.cr3 >>> 0,
		pae: (cpu.mmu.cr4 & 0x20) !== 0,
		pse: (cpu.mmu.cr4 & 0x10) !== 0,
	};
}

function readProcessName(cpu: Cpu16, ram: Uint8Array, pg: Paging32): string {
	const teb = cpu.segCache[4].base >>> 0;
	if (teb < 0x10000) return '';
	const peb = readU32V(ram, pg, (teb + 0x30) >>> 0);
	if (peb < 0x10000) return '';
	const params = readU32V(ram, pg, (peb + 0x10) >>> 0);
	if (params < 0x10000) return '';
	const lenBytes = readU16V(ram, pg, (params + 0x38) >>> 0);
	const bufVa = readU32V(ram, pg, (params + 0x3C) >>> 0);
	if (lenBytes <= 0 || lenBytes > 520 || bufVa < 0x10000) return '';
	const raw = new Uint8Array(lenBytes);
	if (!readGuestVirt(ram, pg, bufVa, raw)) return '';
	let full = '';
	for (let i = 0; i + 1 < raw.length; i += 2) {
		full += String.fromCharCode(raw[i] | (raw[i + 1] << 8));
	}
	const slash = Math.max(full.lastIndexOf('\\'), full.lastIndexOf('/'));
	return slash >= 0 ? full.slice(slash + 1) : full;
}

function findPaddingInPage(ram: Uint8Array, pg: Paging32, pageStart: number): number {
	const page = new Uint8Array(0x1000);
	if (!readGuestVirt(ram, pg, pageStart, page)) return 0;
	for (let i = 0; i <= 0x1000 - 4; i++) {
		const b = page[i];
		if ((b === 0xCC || b === 0x90) && page[i + 1] === b && page[i + 2] === b && page[i + 3] === b) {
			const cand = (pageStart + i) >>> 0;
			if (translate3(ram, pg, cand)) return cand;
		}
	}
	for (let i = 0; i <= 0x1000 - 4; i++) {
		if (page[i] === 0xC3) {
			const b = page[i + 1];
			if ((b === 0xCC || b === 0x90) && page[i + 2] === b && page[i + 3] === b) {
				const cand = (pageStart + i + 1) >>> 0;
				if (translate3(ram, pg, cand)) return cand;
			}
		}
	}
	return 0;
}

function findPaddingNear(ram: Uint8Array, pg: Paging32, fnVa: number): number {
	const pageStart = (fnVa & ~0xFFF) >>> 0;
	const start = Math.max(pageStart, (fnVa - 16) >>> 0) >>> 0;
	const len = (fnVa - start) >>> 0;
	if (len >= 3 && len <= 16) {
		const buf = new Uint8Array(len);
		if (readGuestVirt(ram, pg, start, buf)) {
			for (let i = len - 3; i >= 0; i--) {
				const b = buf[i];
				if ((b === 0x90 || b === 0xCC) && buf[i + 1] === b && buf[i + 2] === b) {
					const cand = (start + i) >>> 0;
					if (translate3(ram, pg, cand)) return cand;
				}
			}
		}
	}
	return findPaddingInPage(ram, pg, pageStart);
}

function inspectUser32Pe(ram: Uint8Array, pg: Paging32, base: number): User32Target | null {
	if (readU16V(ram, pg, base) !== 0x5A4D) return null;
	const lfanew = readU32V(ram, pg, (base + 0x3C) >>> 0);
	if (lfanew <= 0 || lfanew > 0x1000) return null;
	const pe = (base + lfanew) >>> 0;
	if (readU32V(ram, pg, pe) !== 0x0000_4550) return null;
	const numSections = readU16V(ram, pg, (pe + 6) >>> 0);
	const optSize = readU16V(ram, pg, (pe + 20) >>> 0);
	if (numSections < 0 || optSize < 0) return null;
	const opt = (pe + 24) >>> 0;
	if (readU16V(ram, pg, opt) !== 0x010B) return null;
	const exportDirRva = readU32V(ram, pg, (opt + 96) >>> 0);
	if (exportDirRva <= 0) return null;

	const exp = (base + exportDirRva) >>> 0;
	const nameRva = readU32V(ram, pg, (exp + 12) >>> 0);
	if (nameRva <= 0) return null;
	const dllName = readCstrV(ram, pg, (base + nameRva) >>> 0, 64);
	if (!dllName || dllName.toLowerCase() !== 'user32.dll') return null;

	const rawNumNames = readU32V(ram, pg, (exp + 24) >>> 0);
	const funcsRva = readU32V(ram, pg, (exp + 28) >>> 0);
	const namesRva = readU32V(ram, pg, (exp + 32) >>> 0);
	const ordsRva = readU32V(ram, pg, (exp + 36) >>> 0);
	if (rawNumNames <= 0 || funcsRva < 0 || namesRva < 0 || ordsRva < 0) return null;
	const numNames = Math.min(rawNumNames, 4096);

	let changeDisplayVa = 0;
	const hooks: EntryHook[] = [];
	const origBuf = new Uint8Array(3);

	for (let i = 0; i < numNames; i++) {
		const nrva = readU32V(ram, pg, (base + namesRva + i * 4) >>> 0);
		if (nrva < 0) continue;
		const fname = readCstrV(ram, pg, (base + nrva) >>> 0, 64);
		if (!fname) continue;
		const isChange = fname === 'ChangeDisplaySettingsW';
		const isHook = HOOK_NAMES_NT.includes(fname);
		if (!isChange && !isHook) continue;
		const ord = readU16V(ram, pg, (base + ordsRva + i * 2) >>> 0);
		if (ord < 0) continue;
		const fnRva = readU32V(ram, pg, (base + funcsRva + ord * 4) >>> 0);
		if (fnRva < 0) continue;
		const fnVa = (base + fnRva) >>> 0;
		if (isChange) changeDisplayVa = fnVa;
		if (isHook) {
			const phys = translate3(ram, pg, fnVa);
			if (phys && readGuestVirt(ram, pg, fnVa, origBuf)) {
				hooks.push({
					va: fnVa,
					phys,
					orig: [origBuf[0], origBuf[1], origBuf[2]],
					armed: false,
				});
			}
		}
	}

	if (changeDisplayVa === 0 || hooks.length === 0) return null;

	let retVa = 0;
	for (const h of hooks) {
		retVa = findPaddingNear(ram, pg, h.va);
		if (retVa !== 0) break;
	}
	if (retVa === 0) {
		retVa = findPaddingNear(ram, pg, changeDisplayVa);
	}
	if (retVa === 0) {
		const secStart = (opt + optSize) >>> 0;
		const maxSec = Math.min(numSections, 32);
		for (let s = 0; s < maxSec; s++) {
			const sh = (secStart + s * 40) >>> 0;
			const chars = readU32V(ram, pg, (sh + 36) >>> 0);
			if (chars < 0 || (chars & 0x2000_0000) === 0) continue;
			const vsize = readU32V(ram, pg, (sh + 8) >>> 0);
			const vaddr = readU32V(ram, pg, (sh + 12) >>> 0);
			if (vsize < 0 || vaddr < 0) continue;
			const pageEnd = ((vaddr + vsize + 0xFFF) & ~0xFFF) >>> 0;
			const slackRva = ((vaddr + vsize + 3) & ~3) >>> 0;
			if (slackRva + 3 <= pageEnd) {
				const cand = (base + slackRva) >>> 0;
				if (translate3(ram, pg, cand)) {
					retVa = cand;
					break;
				}
			}
			const maxPages = Math.min(((vsize + 0xFFF) >>> 12), 96);
			for (let p = 0; p < maxPages; p++) {
				const pageVa = (base + (((vaddr + p * 0x1000) & ~0xFFF) >>> 0)) >>> 0;
				const cand = findPaddingInPage(ram, pg, pageVa);
				if (cand !== 0) {
					retVa = cand;
					break;
				}
			}
			if (retVa !== 0) break;
		}
	}

	let retPhys: [number, number, number] = [0, 0, 0];
	let retOrig: [number, number, number] = [0, 0, 0];
	if (retVa !== 0) {
		const rp = translate3(ram, pg, retVa);
		if (rp && readGuestVirt(ram, pg, retVa, origBuf)) {
			retPhys = rp;
			retOrig = [origBuf[0], origBuf[1], origBuf[2]];
		} else {
			retVa = 0;
		}
	}

	return {
		changeDisplayVa,
		retVa,
		retPhys,
		retOrig,
		retArmed: false,
		hooks,
	};
}

function peDllImageBase32(ram: Uint8Array, pa: number): number {
	if (pa + 0x200 > ram.length || ram[pa] !== 0x4D || ram[pa + 1] !== 0x5A) return 0;
	const lfanew = rd32(ram, pa + 0x3C);
	if (lfanew < 0x40 || lfanew + 0x98 > 0x1000) return 0;
	const pe = pa + lfanew;
	if (rd32(ram, pe) !== 0x0000_4550) return 0;
	const chars = rd16(ram, pe + 22);
	if ((chars & 0x2000) === 0) return 0;
	const opt = pe + 24;
	if (rd16(ram, opt) !== 0x010B) return 0;
	const imageBase = rd32(ram, opt + 28);
	const exportDirRva = rd32(ram, opt + 96);
	if (imageBase < 0x1000_0000 || exportDirRva === 0) return 0;
	return imageBase;
}

function derivePaging32(ram: Uint8Array, va: number, targetPa: number, pse: boolean): Paging32 | null {
	const v = va >>> 0;
	const pdeIdx = (v >>> 22) & 0x3FF;
	const pteIdx = (v >>> 12) & 0x3FF;
	const wantPte = ((targetPa & 0xFFFF_F000) | 1) >>> 0;
	const ptCandidates: number[] = [];
	const limit = Math.min(ram.length, 512 * 1024 * 1024);

	for (let pt = 0x1000; pt + 0x1000 <= limit; pt += 0x1000) {
		const pte = rd32(ram, pt + pteIdx * 4);
		if ((pte & 0xFFFF_F001) === wantPte) {
			ptCandidates.push(pt);
			if (ptCandidates.length >= 64) break;
		}
	}
	if (ptCandidates.length === 0) return null;

	const ptSet = new Set(ptCandidates);
	for (let pd = 0x1000; pd + 0x1000 <= limit; pd += 0x1000) {
		const pde = rd32(ram, pd + pdeIdx * 4);
		if ((pde & 1) === 0 || (pde & 0x80) !== 0) continue;
		const ptAddr = (pde & 0xFFFF_F000) >>> 0;
		if (!ptSet.has(ptAddr)) continue;
		// Verify kernel space (0x80000000) is mapped in this page directory.
		const kernPde = rd32(ram, pd + 0x200 * 4);
		if ((kernPde & 1) === 0) continue;
		return { cr3: pd, pae: false, pse };
	}
	return null;
}

function discoverUser32Cpl3(cpu: Cpu16, ram: Uint8Array): User32Target | null {
	const pg = cpuPaging(cpu);
	const teb = cpu.segCache[4].base >>> 0;
	if (teb < 0x10000) return null;
	const peb = readU32V(ram, pg, (teb + 0x30) >>> 0);
	if (peb < 0x10000 || peb >= 0x8000_0000) return null;
	const ldr = readU32V(ram, pg, (peb + 0x0C) >>> 0);
	if (ldr < 0x10000) return null;
	const head = (ldr + 0x0C) >>> 0;
	let cur = readU32V(ram, pg, head);
	for (let i = 0; i < 256 && cur > 0 && cur !== head; i++) {
		const base = readU32V(ram, pg, (cur + 0x18) >>> 0);
		if (base >= 0x10000) {
			const t = inspectUser32Pe(ram, pg, base);
			if (t) return t;
		}
		cur = readU32V(ram, pg, cur);
	}
	return null;
}

function discoverUser32Phys(cpu: Cpu16, ram: Uint8Array): User32Target | null {
	const curPg = cpuPaging(cpu);
	const scanEnd = Math.min(ram.length, 512 * 1024 * 1024);
	let derivedPg: Paging32 | null = null;
	let deriveCalls = 0;

	for (let pa = 0x10_0000; pa + 0x1000 <= scanEnd; pa += 0x1000) {
		const imageBase = peDllImageBase32(ram, pa);
		if (imageBase === 0) continue;
		const tCur = inspectUser32Pe(ram, curPg, imageBase);
		if (tCur) return tCur;
		if (translateRo32(ram, curPg, imageBase) === pa) continue;

		if (derivedPg) {
			const tDer = inspectUser32Pe(ram, derivedPg, imageBase);
			if (tDer) return tDer;
			if (translateRo32(ram, derivedPg, imageBase) === pa) continue;
		}
		if (!curPg.pae && deriveCalls < 64) {
			deriveCalls++;
			const pg = derivePaging32(ram, imageBase, pa, curPg.pse);
			if (pg) {
				derivedPg = pg;
				const tDer = inspectUser32Pe(ram, pg, imageBase);
				if (tDer) return tDer;
			}
		}
	}
	return null;
}

function isVgapnpDynamicEntry(ram: Uint8Array, pa: number, mode: number, lfbBase: number): boolean {
	if (pa < 0x10_0000 || pa + VGAPNP_MODE_SIZE > ram.length) return false;
	const expectedBpp = mode === VBE_LFB_DYNAMIC_16BPP ? 16 : mode === VBE_LFB_DYNAMIC_32BPP ? 32 : 0;
	if (expectedBpp === 0) return false;
	if (rd16(ram, pa + 0x24) !== 0x4F02 || rd16(ram, pa + 0x26) !== mode) return false;
	const lfb = rd32(ram, pa + 0x28);
	if (lfb !== lfbBase && lfb !== LFB_BASE_DEFAULT) return false;
	if (rd16(ram, pa + 0x0A) !== 1 || rd16(ram, pa + 0x0C) !== expectedBpp) return false;
	const w = rd16(ram, pa + 0x12);
	const h = rd16(ram, pa + 0x14);
	const stride = rd32(ram, pa + 0x18);
	const bitmapW = rd32(ram, pa + 0x38);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096 && stride === w * (expectedBpp / 8) && bitmapW === w;
}

function isFramebufDevmode(ram: Uint8Array, pa: number, expectedBpp: number): boolean {
	if (pa < 0x10_0000 || pa + DEVMODEW_SIZE > ram.length) return false;
	for (let i = 0; i < FRAMEBUF_UTF16.length; i++) {
		if (ram[pa + i] !== FRAMEBUF_UTF16[i]) return false;
	}
	if (rd16(ram, pa + 68) !== DEVMODEW_SIZE) return false;
	if ((rd32(ram, pa + 72) & (DM_PELSWIDTH | DM_PELSHEIGHT)) !== (DM_PELSWIDTH | DM_PELSHEIGHT)) return false;
	const bpp = rd32(ram, pa + 168);
	if (expectedBpp > 0 ? bpp !== expectedBpp : bpp !== 16 && bpp !== 32) return false;
	const w = rd32(ram, pa + 172);
	const h = rd32(ram, pa + 176);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096;
}

function isVmiEntry(ram: Uint8Array, pa: number, expectedLen: number, expectedBpp: number): boolean {
	if ((expectedLen !== 0x74 && expectedLen !== 0x50) || pa < 0x10_0000 || pa + expectedLen > ram.length) return false;
	if (rd32(ram, pa) !== expectedLen) return false;
	const w = rd32(ram, pa + 0x08);
	const h = rd32(ram, pa + 0x0C);
	const stride = rd32(ram, pa + 0x10);
	const planes = rd32(ram, pa + 0x14);
	const bpp = rd32(ram, pa + 0x18);
	if (planes !== 1 || w < 320 || w > 4096 || h < 200 || h > 4096) return false;
	if (expectedBpp > 0 ? bpp !== expectedBpp : bpp !== 16 && bpp !== 32) return false;
	if (stride !== w * (bpp / 8)) return false;
	const rm = rd32(ram, pa + 0x34);
	const gm = rd32(ram, pa + 0x38);
	const bm = rd32(ram, pa + 0x3C);
	if (bpp === 32) return rm === 0x00FF_0000 && gm === 0x0000_FF00 && bm === 0x0000_00FF;
	if (bpp === 16) return rm === 0x0000_F800 && gm === 0x0000_07E0 && bm === 0x0000_001F;
	return false;
}

function isVbempNt4ModeInfo(ram: Uint8Array, pa: number, lfbBase: number): boolean {
	if (pa < 0x10_0000 || pa + 0x40 > ram.length) return false;
	const lfb = rd32(ram, pa + 0x28);
	if (lfb !== lfbBase && lfb !== LFB_BASE_DEFAULT) return false;
	if (ram[pa + 0x18] !== 1 || ram[pa + 0x19] !== 32) return false;
	const pitch = rd16(ram, pa + 0x10);
	const w = rd16(ram, pa + 0x12);
	const h = rd16(ram, pa + 0x14);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096 && pitch === w * 4;
}

function scanGuestDynamicModes(ram: Uint8Array, lfbBase: number): DynamicModeCache {
	const cache: DynamicModeCache = {
		vgapnpModes: [],
		win32kDevmodes: [],
		vmiEntries: [],
		vbempNt4Pair: null,
		nt4SlotParity: 0,
		nt4DmSlot: [-1, -1],
		lastNt4Dim: null,
	};
	const scanEnd = Math.min(ram.length, DYNAMIC_MODE_SCAN_CAP);
	if (scanEnd <= 0x10_0004) return cache;

	const sig16 = (((VBE_LFB_DYNAMIC_16BPP << 16) | 0x4F02) >>> 0);
	const sig32 = (((VBE_LFB_DYNAMIC_32BPP << 16) | 0x4F02) >>> 0);
	const FRAMEBUF_PREFIX = 0x0072_0066;

	for (let pa = 0x10_0000; pa + 4 <= scanEnd; pa += 4) {
		const word = rd32(ram, pa);
		if (word === sig16 || word === sig32) {
			const mode = (word >>> 16) & 0xFFFF;
			const basePa = pa - 0x24;
			if (basePa >= 0x10_0000 && isVgapnpDynamicEntry(ram, basePa, mode, lfbBase)) {
				cache.vgapnpModes.push([basePa, mode]);
			}
		} else if (word === FRAMEBUF_PREFIX) {
			if (
				isFramebufDevmode(ram, pa, 32) &&
				rd32(ram, pa + 172) === 2560 &&
				rd32(ram, pa + 176) === 1440
			) {
				for (let step = 1; step <= 2; step++) {
					const cand = pa + step * DEVMODEW_SIZE;
					if (isFramebufDevmode(ram, cand, 0)) {
						cache.win32kDevmodes.push([cand, rd32(ram, cand + 168)]);
					}
				}
			}
		} else if (word === 0x74 || word === 0x50) {
			if (isVmiEntry(ram, pa, word, 0)) {
				const modeIdx = rd32(ram, pa + 0x04);
				const w = rd32(ram, pa + 0x08);
				const h = rd32(ram, pa + 0x0C);
				const bpp = rd32(ram, pa + 0x18);
				const lowMode = modeIdx & 0x0FFF;
				if (lowMode === VBE_DYNAMIC_MODE_16BPP || lowMode === VBE_DYNAMIC_MODE_32BPP) {
					cache.vmiEntries.push([pa, word, bpp]);
				} else if (w === 2560 && h === 1440 && bpp === 32) {
					for (let step = 1; step <= 2; step++) {
						const cand = pa + step * word;
						if (isVmiEntry(ram, cand, word, 0)) {
							cache.vmiEntries.push([cand, word, rd32(ram, cand + 0x18)]);
						}
					}
				}
			}
		}
	}

	if (cache.vgapnpModes.length === 0 && cache.win32kDevmodes.length === 0 && cache.vmiEntries.length === 0) {
		let modeNumPa = -1;
		for (let p = 0x10_0000; p + 24 <= scanEnd; p += 2) {
			if (ram[p] === 0x01 && ram[p + 1] === 0x41 && ram[p + 2] === 0x03 && ram[p + 3] === 0x41) {
				let ok = true;
				for (let k = 4; k < 24; k++) {
					if (ram[p + k] !== NT4_MODE_NUMS[k]) {
						ok = false;
						break;
					}
				}
				if (ok) {
					modeNumPa = p + 18;
					break;
				}
			}
		}
		if (modeNumPa >= 0) {
			const b0 = lfbBase & 0xFF;
			const b1 = (lfbBase >>> 8) & 0xFF;
			const b2 = (lfbBase >>> 16) & 0xFF;
			const b3 = (lfbBase >>> 24) & 0xFF;
			for (let q = 0x10_0000; q + 0x2C + 0x1FE <= scanEnd; q++) {
				if (ram[q + 0x28] === b0 && ram[q + 0x29] === b1 && ram[q + 0x2A] === b2 && ram[q + 0x2B] === b3) {
					if (
						isVbempNt4ModeInfo(ram, q, lfbBase) &&
						isVbempNt4ModeInfo(ram, q + 0xFF, lfbBase) &&
						isVbempNt4ModeInfo(ram, q + 0x1FE, lfbBase) &&
						rd16(ram, q + 0x12) === 640 &&
						rd16(ram, q + 0x14) === 480 &&
						rd16(ram, q + 0xFF + 0x12) === 800 &&
						rd16(ram, q + 0xFF + 0x14) === 600 &&
						rd16(ram, q + 0x1FE + 0x12) === 1024 &&
						rd16(ram, q + 0x1FE + 0x14) === 768
					) {
						cache.vbempNt4Pair = [
							[q, modeNumPa],
							[q + 0xFF, modeNumPa + 2],
						];
						break;
					}
				}
			}
		}
	}

	return cache;
}

function findNt4CachedFramebufDevmode(ram: Uint8Array, w: number, h: number): number {
	const scanEnd = Math.min(ram.length, DYNAMIC_MODE_SCAN_CAP);
	const FRAMEBUF_PREFIX = 0x0072_0066;
	for (let pa = 0x10_0000; pa + DEVMODEW_SIZE <= scanEnd; pa += 4) {
		if (rd32(ram, pa) === FRAMEBUF_PREFIX) {
			if (isFramebufDevmode(ram, pa, 32) && rd32(ram, pa + 172) === w && rd32(ram, pa + 176) === h) {
				return pa;
			}
		}
	}
	return -1;
}

function nextPowerOfTwo(v: number): number {
	let p = 1;
	while (p < v && p < 0x4000_0000) p <<= 1;
	return p;
}

function applyDynamicModePatches(
	ram: Uint8Array,
	cache: DynamicModeCache,
	width: number,
	height: number,
	vramCap: number,
): number {
	let count = 0;
	const cap = Math.max(vramCap, 0x20_0000);

	for (const [pa, mode] of cache.vgapnpModes) {
		const bpp = mode === VBE_LFB_DYNAMIC_16BPP ? 16 : 32;
		const stride = width * (bpp / 8);
		const rawFb = stride * height;
		const fbSize = Math.min(cap, Math.max(0x20_0000, nextPowerOfTwo(rawFb)));
		wr16(ram, pa + 0x0E, (width / 8) | 0);
		wr16(ram, pa + 0x10, (height / 16) | 0);
		wr16(ram, pa + 0x12, width);
		wr16(ram, pa + 0x14, height);
		wr32(ram, pa + 0x18, stride);
		wr32(ram, pa + 0x1C, fbSize);
		wr32(ram, pa + 0x30, fbSize);
		wr32(ram, pa + 0x34, fbSize);
		wr32(ram, pa + 0x38, width);
		count++;
	}

	for (const [pa] of cache.win32kDevmodes) {
		wr32(ram, pa + 172, width);
		wr32(ram, pa + 176, height);
		count++;
	}

	for (const [pa, , bpp] of cache.vmiEntries) {
		const oldW = rd32(ram, pa + 0x08);
		const oldH = rd32(ram, pa + 0x0C);
		const oldBmW = rd32(ram, pa + 0x44);
		const oldBmH = rd32(ram, pa + 0x48);
		wr32(ram, pa + 0x08, width);
		wr32(ram, pa + 0x0C, height);
		wr32(ram, pa + 0x10, width * (bpp / 8));
		if (oldBmW === oldW) wr32(ram, pa + 0x44, width);
		if (oldBmH === oldH) wr32(ram, pa + 0x48, height);
		count++;
	}

	if (cache.vbempNt4Pair) {
		const idx = cache.nt4SlotParity & 1;
		const [miPa, mnPa] = cache.vbempNt4Pair[idx];
		wr16(ram, mnPa, VBE_LFB_DYNAMIC_32BPP);
		wr16(ram, miPa + 0x10, (width * 4) & 0xFFFF);
		wr16(ram, miPa + 0x12, width);
		wr16(ram, miPa + 0x14, height);
		count++;
		const dmPa = cache.nt4DmSlot[idx];
		if (dmPa >= 0 && isFramebufDevmode(ram, dmPa, 32)) {
			wr32(ram, dmPa + 172, width);
			wr32(ram, dmPa + 176, height);
			count++;
		}
	}

	return count;
}

function fallbackModesFor(w: number, h: number): Array<[number, number]> {
	const fitting: Array<[number, number]> = [];
	for (const [mw, mh] of FALLBACK_MODES) {
		if (mw <= w && mh <= h && !(mw === w && mh === h)) {
			fitting.push([mw, mh]);
		}
	}
	fitting.sort((a, b) => {
		const areaDiff = b[0] * b[1] - a[0] * a[1];
		if (areaDiff !== 0) return areaDiff;
		return (Math.abs(a[0] - w) + Math.abs(a[1] - h)) - (Math.abs(b[0] - w) + Math.abs(b[1] - h));
	});
	if (fitting.length === 0 && !(w === 640 && h === 480)) {
		fitting.push([640, 480]);
	}
	return fitting;
}

export class GuestDisplayResizer {
	private pending: ResizeRequest | null = null;
	private target: User32Target | null = null;
	private modeCache: DynamicModeCache = {
		vgapnpModes: [],
		win32kDevmodes: [],
		vmiEntries: [],
		vbempNt4Pair: null,
		nt4SlotParity: 0,
		nt4DmSlot: [-1, -1],
		lastNt4Dim: null,
	};
	private inFlight: SavedCall | null = null;
	private inFlightInstrs = 0;
	private sincePoll = 0;

	isActive(): boolean {
		return this.pending !== null || this.inFlight !== null;
	}

	reset(machine?: VibeDosMachine): void {
		if (machine) {
			this.disarmAllHooks(machine);
			this.disarmRet(machine);
		}
		this.pending = null;
		this.target = null;
		this.modeCache = {
			vgapnpModes: [],
			win32kDevmodes: [],
			vmiEntries: [],
			vbempNt4Pair: null,
			nt4SlotParity: 0,
			nt4DmSlot: [-1, -1],
			lastNt4Dim: null,
		};
		this.inFlight = null;
		this.inFlightInstrs = 0;
		this.sincePoll = 0;
	}

	request(machine: VibeDosMachine, width: number, height: number, bpp: number): void {
		if (machine.cpu.isLongMode64()) return;
		const protectedMode = (machine.cpu.mmu.cr0 & 1) !== 0;
		const paging = (machine.cpu.mmu.cr0 & 0x8000_0000) !== 0;
		if (!protectedMode || !paging || !machine.svga.isEnabled()) return;

		const mode = machine.svga.getMode();
		if (this.inFlight === null && mode.width === width && mode.height === height) {
			this.disarmAllHooks(machine);
			this.pending = null;
			return;
		}
		if (
			this.pending &&
			this.pending.requestedWidth === width &&
			this.pending.requestedHeight === height &&
			this.pending.bpp === bpp
		) {
			return;
		}
		if (this.inFlight === null) {
			this.disarmAllHooks(machine);
		}

		this.patchGuestDynamicModes(machine, width, height);
		this.pending = {
			requestedWidth: width,
			requestedHeight: height,
			width,
			height,
			bpp,
			includeBpp: bpp >= 16,
			attempts: 0,
			polls: 0,
			isFallback: false,
			fallbacks: fallbackModesFor(width, height),
		};
		this.sincePoll = POLL_INTERVAL_DISCOVER;
	}

	private patchGuestDynamicModes(machine: VibeDosMachine, width: number, height: number): number {
		const ram = machine.memory.ram;
		const lfbBase = machine.svga.lfbBase >>> 0;
		const vramCap = machine.svga.vram.length;

		const hasCache =
			this.modeCache.vgapnpModes.length > 0 ||
			this.modeCache.win32kDevmodes.length > 0 ||
			this.modeCache.vmiEntries.length > 0 ||
			this.modeCache.vbempNt4Pair !== null;

		if (hasCache) {
			const pair = this.modeCache.vbempNt4Pair;
			const valid =
				this.modeCache.vgapnpModes.every(([pa, m]) => isVgapnpDynamicEntry(ram, pa, m, lfbBase)) &&
				this.modeCache.win32kDevmodes.every(([pa, b]) => isFramebufDevmode(ram, pa, b)) &&
				this.modeCache.vmiEntries.every(([pa, l, b]) => isVmiEntry(ram, pa, l, b)) &&
				(pair === null ||
					(isVbempNt4ModeInfo(ram, pair[0][0], lfbBase) && isVbempNt4ModeInfo(ram, pair[1][0], lfbBase)));
			if (!valid) {
				this.modeCache = {
					vgapnpModes: [],
					win32kDevmodes: [],
					vmiEntries: [],
					vbempNt4Pair: null,
					nt4SlotParity: 0,
					nt4DmSlot: [-1, -1],
					lastNt4Dim: null,
				};
			}
		}

		if (
			this.modeCache.vgapnpModes.length === 0 &&
			this.modeCache.win32kDevmodes.length === 0 &&
			this.modeCache.vmiEntries.length === 0 &&
			this.modeCache.vbempNt4Pair === null
		) {
			this.modeCache = scanGuestDynamicModes(ram, lfbBase);
		}

		if (this.modeCache.vbempNt4Pair !== null && this.modeCache.lastNt4Dim !== null) {
			// Alternate between slot 9 and slot 10 so vbemp.sys never short-circuits CurrentMode == RequestedMode.
			this.modeCache.nt4SlotParity ^= 1;
			if (this.modeCache.nt4DmSlot[0] < 0) {
				this.modeCache.nt4DmSlot[0] = findNt4CachedFramebufDevmode(
					ram,
					this.modeCache.lastNt4Dim[0],
					this.modeCache.lastNt4Dim[1]
				);
			}
			if (this.modeCache.nt4DmSlot[1] < 0) {
				this.modeCache.nt4DmSlot[1] = findNt4CachedFramebufDevmode(ram, 800, 600);
			}
		}

		const patched = applyDynamicModePatches(ram, this.modeCache, width, height, vramCap);
		if (this.modeCache.vbempNt4Pair !== null) {
			this.modeCache.lastNt4Dim = [width, height];
		}
		return patched;
	}

	poll(machine: VibeDosMachine, executed: number): void {
		const cpu = machine.cpu;
		if (this.inFlight !== null) {
			this.inFlightInstrs += executed;
			if (this.inFlightInstrs >= IN_FLIGHT_TIMEOUT_INSTRS) {
				this.disarmRet(machine);
				this.inFlight = null;
				this.inFlightInstrs = 0;
			} else {
				return;
			}
		}
		if (!this.pending) return;
		this.sincePoll += executed;
		const interval = this.target === null ? POLL_INTERVAL_DISCOVER : POLL_INTERVAL_ARMED;
		if (this.sincePoll < interval && !cpu.halted) return;
		this.sincePoll = 0;

		const req = this.pending;
		req.polls++;

		if (machine.svga.isEnabled()) {
			const mode = machine.svga.getMode();
			if (mode.width === req.width && mode.height === req.height) {
				this.disarmAllHooks(machine);
				this.pending = null;
				return;
			}
		}

		if (cpu.isLongMode64() || (cpu.mmu.cr0 & 1) === 0 || (cpu.mmu.cr0 & 0x8000_0000) === 0 || !machine.svga.isEnabled()) {
			this.pending = null;
			return;
		}

		if (this.target === null) {
			if (req.polls > 300) {
				this.pending = null;
				return;
			}
			let found: User32Target | null = null;
			if (cpu.cpl === 3) {
				found = discoverUser32Cpl3(cpu, machine.memory.ram);
			}
			if (!found && (req.polls === 1 || req.polls % 40 === 0)) {
				found = discoverUser32Phys(cpu, machine.memory.ram);
			}
			if (found) {
				this.target = found;
			}
		}

		if (this.target !== null) {
			this.armHooksIfMapped(machine);
		}

		// Gently wake a halted desktop with a harmless Left Shift tap+release.
		if (cpu.halted && req.polls % 15 === 1 && machine.memory.isKeyboardControllerIdle()) {
			machine.memory.pushHardwareScancode(0x2A);
			machine.memory.pushHardwareScancode(0xAA);
		}
	}

	onEntryTrap(cpu: Cpu16, machine: VibeDosMachine): void {
		const trapVa = (cpu.eip - 3) >>> 0;
		this.disarmAllHooks(machine);
		cpu.eip = trapVa;

		if (cpu.cpl !== 3 || this.inFlight !== null || !this.pending || !this.target) return;
		if (cpu.isLongMode64()) return;

		const req = this.pending;
		const target = this.target;
		const ram = machine.memory.ram;
		const pg = cpuPaging(cpu);

		const procLower = readProcessName(cpu, ram, pg).toLowerCase();
		if (
			procLower.endsWith('dwm.exe') ||
			procLower.endsWith('csrss.exe') ||
			procLower.endsWith('winlogon.exe') ||
			procLower.endsWith('smss.exe') ||
			procLower.endsWith('logonui.exe')
		) {
			this.sincePoll = POLL_INTERVAL_ARMED;
			return;
		}
		if (
			procLower.length > 0 &&
			req.polls <= SHELL_PRIORITY_POLLS &&
			!procLower.endsWith('explorer.exe') &&
			!procLower.endsWith('progman.exe')
		) {
			this.sincePoll = POLL_INTERVAL_ARMED;
			return;
		}

		const useStackTrampoline = target.retVa === 0;
		let retPhys: [number, number, number] | null = null;
		if (!useStackTrampoline) {
			retPhys = translate3(ram, pg, target.retVa);
			if (!retPhys) return;
		}

		const origEsp = cpu.esp >>> 0;
		if (origEsp < 0x10000) return;
		const callEsp = ((origEsp - 0x150) & ~0xF) >>> 0;
		const devmodeVa = (callEsp + 16) >>> 0;
		const effectiveRetVa = useStackTrampoline ? ((callEsp + 240) >>> 0) : target.retVa;
		if (!isRangeWritable(ram, pg, callEsp, 0x100)) return;

		const fields = DM_PELSWIDTH | DM_PELSHEIGHT | (req.includeBpp ? DM_BITSPERPEL : 0);
		const dm = new Uint8Array(DEVMODEW_SIZE);
		wr16(dm, 68, DEVMODEW_SIZE);
		wr32(dm, 72, fields);
		wr32(dm, 168, req.bpp);
		wr32(dm, 172, req.width);
		wr32(dm, 176, req.height);
		if (!writeGuestVirt(ram, pg, devmodeVa, dm)) return;

		if (useStackTrampoline) {
			if (!writeGuestVirt(ram, pg, effectiveRetVa, TRAP_RET)) return;
		} else if (retPhys) {
			target.retPhys = retPhys;
			target.retOrig = [ram[retPhys[0]], ram[retPhys[1]], ram[retPhys[2]]];
			writePhys3(ram, retPhys, TRAP_RET);
			target.retArmed = true;
		}

		const frame = new Uint8Array(12);
		wr32(frame, 0, effectiveRetVa);
		wr32(frame, 4, devmodeVa);
		wr32(frame, 8, 0);
		if (!writeGuestVirt(ram, pg, callEsp, frame)) {
			this.disarmRet(machine);
			return;
		}

		this.inFlight = {
			eax: cpu.eax,
			ecx: cpu.ecx,
			edx: cpu.edx,
			ebx: cpu.ebx,
			esp: cpu.esp,
			ebp: cpu.ebp,
			esi: cpu.esi,
			edi: cpu.edi,
			eip: trapVa,
			eflags: cpu.eflags,
			width: req.width,
			height: req.height,
			bpp: req.bpp,
			includeBpp: req.includeBpp,
		};
		this.inFlightInstrs = 0;

		cpu.esp = callEsp;
		cpu.eip = target.changeDisplayVa;
		cpu.invalidateCodeCache();
	}

	onRetTrap(cpu: Cpu16, machine: VibeDosMachine): void {
		const rc = cpu.eax | 0;
		this.disarmRet(machine);
		const saved = this.inFlight;
		this.inFlight = null;
		this.inFlightInstrs = 0;
		if (!saved) return;

		cpu.eax = saved.eax;
		cpu.ecx = saved.ecx;
		cpu.edx = saved.edx;
		cpu.ebx = saved.ebx;
		cpu.esp = saved.esp;
		cpu.ebp = saved.ebp;
		cpu.esi = saved.esi;
		cpu.edi = saved.edi;
		cpu.eip = saved.eip;
		cpu.eflags = saved.eflags;

		if (rc === DISP_CHANGE_SUCCESSFUL) {
			if (this.pending && this.pending.width === saved.width && this.pending.height === saved.height) {
				this.pending = null;
			} else if (this.pending) {
				this.sincePoll = POLL_INTERVAL_ARMED;
			}
			return;
		}

		if (this.pending && this.pending.width === saved.width && this.pending.height === saved.height) {
			const req = this.pending;
			req.attempts++;
			if (!req.isFallback && req.attempts === 1) {
				req.includeBpp = !req.includeBpp;
			} else if (rc === DISP_CHANGE_BADMODE || rc === DISP_CHANGE_FAILED || rc === DISP_CHANGE_BADPARAM) {
				const next = req.fallbacks.shift();
				if (next) {
					const mode = machine.svga.isEnabled() ? machine.svga.getMode() : null;
					if (mode && next[0] === mode.width && next[1] === mode.height) {
						this.pending = null;
					} else {
						req.width = next[0];
						req.height = next[1];
						req.isFallback = true;
						req.includeBpp = req.bpp >= 16;
					}
				} else {
					this.pending = null;
				}
			} else if (req.attempts >= MAX_ATTEMPTS) {
				this.pending = null;
			}
			if (this.pending) {
				this.sincePoll = POLL_INTERVAL_ARMED;
			}
		}
	}

	private armHooksIfMapped(machine: VibeDosMachine): void {
		if (!this.target) return;
		const ram = machine.memory.ram;
		const pg = cpuPaging(machine.cpu);
		let changed = false;
		for (const h of this.target.hooks) {
			if (h.armed) {
				if (bytesAre3(ram, h.phys, TRAP_ENTRY)) continue;
				h.armed = false;
			}
			const phys = translate3(ram, pg, h.va) ?? h.phys;
			if (!bytesAre3(ram, phys, h.orig)) continue;
			h.phys = phys;
			writePhys3(ram, phys, TRAP_ENTRY);
			h.armed = true;
			changed = true;
		}
		if (changed) {
			machine.cpu.invalidateCodeCache();
		}
	}

	private disarmAllHooks(machine: VibeDosMachine): void {
		if (!this.target) return;
		const ram = machine.memory.ram;
		let changed = false;
		for (const h of this.target.hooks) {
			if (h.armed) {
				if (bytesAre3(ram, h.phys, TRAP_ENTRY)) {
					writePhys3(ram, h.phys, h.orig);
					changed = true;
				}
				h.armed = false;
			}
		}
		if (changed) {
			machine.cpu.invalidateCodeCache();
		}
	}

	private disarmRet(machine: VibeDosMachine): void {
		if (!this.target || !this.target.retArmed) return;
		const ram = machine.memory.ram;
		if (bytesAre3(ram, this.target.retPhys, TRAP_RET)) {
			writePhys3(ram, this.target.retPhys, this.target.retOrig);
			machine.cpu.invalidateCodeCache();
		}
		this.target.retArmed = false;
	}
}
