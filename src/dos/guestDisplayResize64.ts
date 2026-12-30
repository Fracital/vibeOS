// Live guest display resize for 64-bit Windows NT guests (Windows XP x64, 8.1 x64, 11 x64)
// on the TypeScript / X64WasmJit engine.
//
// Clean x64 port of rust/crates/vibe-dev/src/display_resize.rs:
// 1. Patches in-RAM video miniport / win32k dynamic mode tables (vgapnp.sys, "framebuf" DEVMODEW,
//    VIDEO_MODE_INFORMATION) for dynamic VBE modes 0x0160/0x0161.
// 2. Discovers PE32+ USER32.dll (via GS TEB->PEB->Ldr at CPL 3 or cached physical scan + session CR3),
//    temporarily traps Ring 3 message-pump entry points with FE 38 C1 (invalidating X64WasmJit pages),
//    calls USER32!ChangeDisplaySettingsW using the Microsoft x64 ABI (RCX=devmode, RDX=0, 32-byte
//    shadow space, 16-byte aligned RSP-8), and restores all GPRs/RFLAGS/RIP/bytes on FE 38 C2.

import type { Cpu16 } from './cpu16';
import type { VibeDosMachine } from './vibeDos';

const CB_DISPLAY_RESIZE = 0xC1;
const CB_DISPLAY_RESIZE_RET = 0xC2;
const VBE_DYNAMIC_MODE_16BPP = 0x0160;
const VBE_DYNAMIC_MODE_32BPP = 0x0161;

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const ADDR_MASK = 0x000FFFFFFFFFF000n;
const TRAP_ENTRY = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE]);
const TRAP_RET = new Uint8Array([0xFE, 0x38, CB_DISPLAY_RESIZE_RET]);

const REG_RAX = 0;
const REG_RCX = 1;
const REG_RDX = 2;
const REG_RSP = 4;

const DM_BITSPERPEL = 0x0004_0000;
const DM_PELSWIDTH = 0x0008_0000;
const DM_PELSHEIGHT = 0x0010_0000;
const DEVMODEW_SIZE = 220;

const DISP_CHANGE_SUCCESSFUL = 0;
const IN_FLIGHT_TIMEOUT_INSTRS = 4_000_000_000;
const POLL_INTERVAL_DISCOVER = 1_000;
const POLL_INTERVAL_ARMED = 2_000;
const MAX_ATTEMPTS = 8;

const VBE_LFB_DYNAMIC_16BPP = VBE_DYNAMIC_MODE_16BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP = VBE_DYNAMIC_MODE_32BPP | 0x4000;
const LFB_BASE_DEFAULT = 0xE000_0000;
const VGAPNP_MODE_SIZE = 0x3C;

const HOOK_NAMES_NT = [
	'GetMessageW',
	'PeekMessageW',
	'GetMessageA',
	'PeekMessageA',
	'MsgWaitForMultipleObjectsEx',
	'MsgWaitForMultipleObjects',
];

const SKIP_PROCESS_SUFFIXES = ['dwm.exe', 'csrss.exe', 'winlogon.exe', 'smss.exe', 'logonui.exe'];

const KNOWN_USER32_X64_BASES: readonly bigint[] = [
	0x77C2_0000n, // Windows XP x64 / Server 2003 x64 SP2
	0x77C3_0000n,
	0x77C1_0000n,
	0x77C0_0000n,
	0x77D4_0000n,
	0x77D0_0000n,
];

const FRAMEBUF_UTF16 = new Uint8Array([
	0x66, 0, 0x72, 0, 0x61, 0, 0x6D, 0, 0x65, 0, 0x62, 0, 0x75, 0, 0x66, 0, 0, 0,
]);

interface EntryHook64 {
	name: string;
	va: bigint;
	phys: [number, number, number];
	orig: [number, number, number];
	armed: boolean;
}

interface User32Target64 {
	base: bigint;
	changeVa: bigint;
	sendNotifyMsgVa: bigint | null;
	retVa: bigint;
	hooks: EntryHook64[];
}

interface SavedCall64 {
	trapVa: bigint;
	retVa: bigint;
	retPhys: [number, number, number];
	retOrig: [number, number, number];
	regs: BigUint64Array;
	rflags: bigint;
	inFlightInstrs: number;
	phase: 'change' | 'notify';
	width: number;
	height: number;
	bpp: number;
}

interface ResizeRequest64 {
	width: number;
	height: number;
	bpp: number;
	attempts: number;
	polls: number;
	includeBpp: boolean;
}

function readU16(ram: Uint8Array, pa: number): number {
	return ram[pa] | (ram[pa + 1] << 8);
}

function readU32(ram: Uint8Array, pa: number): number {
	return (ram[pa] | (ram[pa + 1] << 8) | (ram[pa + 2] << 16) | (ram[pa + 3] << 24)) >>> 0;
}

function readU64(ram: Uint8Array, pa: number): bigint {
	const lo = BigInt(readU32(ram, pa));
	const hi = BigInt(readU32(ram, pa + 4));
	return (hi << 32n) | lo;
}

function writeU16(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
}

function writeU32(ram: Uint8Array, pa: number, v: number): void {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
	ram[pa + 2] = (v >>> 16) & 0xFF;
	ram[pa + 3] = (v >>> 24) & 0xFF;
}

export function translateVa64(ram: Uint8Array, cr3: bigint, va: bigint): number {
	const pml4Base = Number(cr3 & ADDR_MASK);
	const pml4Idx = Number((va >> 39n) & 0x1FFn);
	const pml4Off = pml4Base + pml4Idx * 8;
	if (pml4Off < 0 || pml4Off + 8 > ram.length) return -1;
	const pml4e = readU64(ram, pml4Off);
	if ((pml4e & 1n) === 0n) return -1;

	const pdptBase = Number(pml4e & ADDR_MASK);
	const pdptIdx = Number((va >> 30n) & 0x1FFn);
	const pdptOff = pdptBase + pdptIdx * 8;
	if (pdptOff < 0 || pdptOff + 8 > ram.length) return -1;
	const pdpte = readU64(ram, pdptOff);
	if ((pdpte & 1n) === 0n) return -1;
	if ((pdpte & 0x80n) !== 0n) {
		const pa = Number((pdpte & 0x000FFFFFC0000000n) | (va & 0x3FFFFFFFn));
		return pa >= 0 && pa < ram.length ? pa : -1;
	}

	const pdBase = Number(pdpte & ADDR_MASK);
	const pdIdx = Number((va >> 21n) & 0x1FFn);
	const pdOff = pdBase + pdIdx * 8;
	if (pdOff < 0 || pdOff + 8 > ram.length) return -1;
	const pde = readU64(ram, pdOff);
	if ((pde & 1n) === 0n) return -1;
	if ((pde & 0x80n) !== 0n) {
		const pa = Number((pde & 0x000FFFFFFFE00000n) | (va & 0x1FFFFFn));
		return pa >= 0 && pa < ram.length ? pa : -1;
	}

	const ptBase = Number(pde & ADDR_MASK);
	const ptIdx = Number((va >> 12n) & 0x1FFn);
	const ptOff = ptBase + ptIdx * 8;
	if (ptOff < 0 || ptOff + 8 > ram.length) return -1;
	const pte = readU64(ram, ptOff);
	if ((pte & 1n) === 0n) return -1;
	const pa = Number((pte & ADDR_MASK) | (va & 0xFFFn));
	return pa >= 0 && pa < ram.length ? pa : -1;
}

function translate3(ram: Uint8Array, cr3: bigint, va: bigint): [number, number, number] | null {
	const p0 = translateVa64(ram, cr3, va);
	const p1 = translateVa64(ram, cr3, (va + 1n) & MASK64);
	const p2 = translateVa64(ram, cr3, (va + 2n) & MASK64);
	if (p0 < 0 || p1 < 0 || p2 < 0) return null;
	return [p0, p1, p2];
}

function readGuestVirt(ram: Uint8Array, cr3: bigint, va: bigint, out: Uint8Array): boolean {
	let off = 0;
	while (off < out.length) {
		const curVa = (va + BigInt(off)) & MASK64;
		const pa = translateVa64(ram, cr3, curVa);
		if (pa < 0) return false;
		const pageLeft = 0x1000 - (pa & 0xFFF);
		const n = Math.min(out.length - off, pageLeft, ram.length - pa);
		if (n <= 0) return false;
		out.set(ram.subarray(pa, pa + n), off);
		off += n;
	}
	return true;
}

function writeGuestVirt(ram: Uint8Array, cr3: bigint, va: bigint, data: Uint8Array, invalidate?: (pa: number) => void): boolean {
	let off = 0;
	while (off < data.length) {
		const curVa = (va + BigInt(off)) & MASK64;
		const pa = translateVa64(ram, cr3, curVa);
		if (pa < 0) return false;
		const pageLeft = 0x1000 - (pa & 0xFFF);
		const n = Math.min(data.length - off, pageLeft, ram.length - pa);
		if (n <= 0) return false;
		ram.set(data.subarray(off, off + n), pa);
		if (invalidate) invalidate(pa);
		off += n;
	}
	return true;
}

function isRangeMapped(ram: Uint8Array, cr3: bigint, va: bigint, len: number): boolean {
	let off = 0;
	while (off < len) {
		const pa = translateVa64(ram, cr3, (va + BigInt(off)) & MASK64);
		if (pa < 0) return false;
		off += Math.min(len - off, 0x1000 - (pa & 0xFFF));
	}
	return true;
}

function readU16V(ram: Uint8Array, cr3: bigint, va: bigint): number | null {
	const buf = new Uint8Array(2);
	return readGuestVirt(ram, cr3, va, buf) ? (buf[0] | (buf[1] << 8)) : null;
}

function readU32V(ram: Uint8Array, cr3: bigint, va: bigint): number | null {
	const buf = new Uint8Array(4);
	return readGuestVirt(ram, cr3, va, buf)
		? ((buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) >>> 0)
		: null;
}

function readU64V(ram: Uint8Array, cr3: bigint, va: bigint): bigint | null {
	const buf = new Uint8Array(8);
	if (!readGuestVirt(ram, cr3, va, buf)) return null;
	const lo = BigInt((buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) >>> 0);
	const hi = BigInt((buf[4] | (buf[5] << 8) | (buf[6] << 16) | (buf[7] << 24)) >>> 0);
	return (hi << 32n) | lo;
}

function readCstrV(ram: Uint8Array, cr3: bigint, va: bigint, maxLen = 64): string | null {
	const buf = new Uint8Array(maxLen);
	let s = '';
	for (let i = 0; i < maxLen; i++) {
		const pa = translateVa64(ram, cr3, (va + BigInt(i)) & MASK64);
		if (pa < 0) return i > 0 ? s : null;
		const b = ram[pa];
		if (b === 0) return s;
		buf[i] = b;
		s += String.fromCharCode(b);
	}
	return s;
}

function readWideStrV(ram: Uint8Array, cr3: bigint, va: bigint, byteLen: number): string {
	const chars = Math.min(byteLen >>> 1, 128);
	let out = '';
	for (let i = 0; i < chars; i++) {
		const code = readU16V(ram, cr3, (va + BigInt(i * 2)) & MASK64);
		if (code === null || code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function findPaddingNear(ram: Uint8Array, cr3: bigint, fnVa: bigint): bigint | null {
	const pageStart = fnVa & ~0xFFFn;
	// Prefer 3 consecutive identical 0xCC/0x90 hotpatch bytes immediately before fnVa.
	const start = fnVa - 16n > pageStart ? fnVa - 16n : pageStart;
	const len = Number(fnVa - start);
	if (len >= 3) {
		const buf = new Uint8Array(len);
		if (readGuestVirt(ram, cr3, start, buf)) {
			for (let i = len - 3; i >= 0; i--) {
				const b = buf[i];
				if ((b === 0xCC || b === 0x90) && buf[i + 1] === b && buf[i + 2] === b) {
					const cand = (start + BigInt(i)) & MASK64;
					if (translate3(ram, cr3, cand)) return cand;
				}
			}
		}
	}
	// Fallback: 4 consecutive identical 0xCC/0x90 bytes on the same 4 KiB code page.
	const page = new Uint8Array(0x1000);
	if (readGuestVirt(ram, cr3, pageStart, page)) {
		for (let i = 0; i <= 0x1000 - 4; i++) {
			const b = page[i];
			if ((b === 0xCC || b === 0x90) && page[i + 1] === b && page[i + 2] === b && page[i + 3] === b) {
				const cand = (pageStart + BigInt(i)) & MASK64;
				if (translate3(ram, cr3, cand)) return cand;
			}
		}
	}
	return null;
}

export function inspectUser32Pe64(ram: Uint8Array, cr3: bigint, base: bigint): User32Target64 | null {
	if (readU16V(ram, cr3, base) !== 0x5A4D) return null;
	const lfanew = readU32V(ram, cr3, base + 0x3Cn);
	if (lfanew === null || lfanew === 0 || lfanew > 0x1000) return null;
	const pe = base + BigInt(lfanew);
	if (readU32V(ram, cr3, pe) !== 0x0000_4550) return null;
	const opt = pe + 24n;
	if (readU16V(ram, cr3, opt) !== 0x020B) return null; // PE32+ only
	const exportDirRva = readU32V(ram, cr3, opt + 112n);
	const exportDirSize = readU32V(ram, cr3, opt + 116n) ?? 0;
	if (!exportDirRva) return null;
	const exp = base + BigInt(exportDirRva);
	const nameRva = readU32V(ram, cr3, exp + 12n);
	if (!nameRva) return null;
	const dllName = readCstrV(ram, cr3, base + BigInt(nameRva), 64);
	if (!dllName || dllName.toLowerCase() !== 'user32.dll') return null;

	const numNames = Math.min(readU32V(ram, cr3, exp + 24n) ?? 0, 4096);
	const funcsRva = readU32V(ram, cr3, exp + 28n);
	const namesRva = readU32V(ram, cr3, exp + 32n);
	const ordsRva = readU32V(ram, cr3, exp + 36n);
	if (!funcsRva || !namesRva || !ordsRva) return null;

	let changeVa: bigint | null = null;
	let sendNotifyMsgVa: bigint | null = null;
	const hooks: EntryHook64[] = [];

	for (let i = 0; i < numNames; i++) {
		const nrva = readU32V(ram, cr3, base + BigInt(namesRva + i * 4));
		if (nrva === null) continue;
		const fname = readCstrV(ram, cr3, base + BigInt(nrva), 64);
		if (!fname) continue;
		const isChange = fname === 'ChangeDisplaySettingsW';
		const isNotify = fname === 'SendNotifyMessageW';
		const isHook = HOOK_NAMES_NT.includes(fname);
		if (!isChange && !isNotify && !isHook) continue;

		const ord = readU16V(ram, cr3, base + BigInt(ordsRva + i * 2));
		if (ord === null) continue;
		const fnRva = readU32V(ram, cr3, base + BigInt(funcsRva + ord * 4));
		if (fnRva === null) continue;
		if (exportDirSize > 0 && fnRva >= exportDirRva && fnRva < exportDirRva + exportDirSize) continue;

		const fnVa = (base + BigInt(fnRva)) & MASK64;
		if (isChange) {
			changeVa = fnVa;
		}
		if (isNotify) {
			sendNotifyMsgVa = fnVa;
		}
		if (isHook) {
			const phys = translate3(ram, cr3, fnVa);
			if (!phys) continue;
			const orig = new Uint8Array(3);
			if (!readGuestVirt(ram, cr3, fnVa, orig)) continue;
			hooks.push({
				name: fname,
				va: fnVa,
				phys,
				orig: [orig[0], orig[1], orig[2]],
				armed: false,
			});
		}
	}

	if (!changeVa || hooks.length === 0) return null;
	const retVa = findPaddingNear(ram, cr3, changeVa) ?? findPaddingNear(ram, cr3, hooks[0].va);
	if (!retVa) return null;
	return { base, changeVa, sendNotifyMsgVa, retVa, hooks };
}

function discoverUser32FromTeb64(ram: Uint8Array, cr3: bigint, gsBase: bigint): User32Target64 | null {
	if (gsBase < 0x10000n || gsBase >= 0xFFFF000000000000n) return null;
	const peb = readU64V(ram, cr3, (gsBase + 0x60n) & MASK64);
	if (!peb || peb < 0x10000n) return null;
	const ldr = readU64V(ram, cr3, (peb + 0x18n) & MASK64);
	if (!ldr || ldr < 0x10000n) return null;
	const head = (ldr + 0x10n) & MASK64;
	let cur = readU64V(ram, cr3, head);
	for (let i = 0; i < 256 && cur && cur !== head; i++) {
		const base = readU64V(ram, cr3, (cur + 0x30n) & MASK64);
		if (base && base > 0x10000n) {
			const found = inspectUser32Pe64(ram, cr3, base);
			if (found) return found;
		}
		cur = readU64V(ram, cr3, cur);
	}
	return null;
}

function readProcessName64(ram: Uint8Array, cr3: bigint, gsBase: bigint): string {
	if (gsBase < 0x10000n || gsBase >= 0xFFFF000000000000n) return '';
	const peb = readU64V(ram, cr3, (gsBase + 0x60n) & MASK64);
	if (!peb) return '';
	const params = readU64V(ram, cr3, (peb + 0x20n) & MASK64);
	if (!params) return '';
	// RTL_USER_PROCESS_PARAMETERS.ImagePathName at +0x60 (UNICODE_STRING: len u16, max u16, pad, buf u64)
	const len = readU16V(ram, cr3, (params + 0x60n) & MASK64) ?? 0;
	const buf = readU64V(ram, cr3, (params + 0x68n) & MASK64) ?? 0n;
	if (!len || !buf) return '';
	return readWideStrV(ram, cr3, buf, len).toLowerCase();
}

function makeU32View(ram: Uint8Array): Uint32Array | null {
	return (ram.byteOffset & 3) === 0 && (ram.byteLength & 3) === 0
		? new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2)
		: null;
}

function isZeroPage(ram: Uint8Array, u32: Uint32Array | null, pageStart: number, pageEnd: number): boolean {
	if (u32 !== null && ((pageStart | pageEnd) & 3) === 0) {
		const start = pageStart >>> 2;
		const end = pageEnd >>> 2;
		for (let i = start; i < end; i++) {
			if (u32[i] !== 0) return false;
		}
		return true;
	}
	for (let i = pageStart; i < pageEnd; i++) {
		if (ram[i] !== 0) return false;
	}
	return true;
}

function nextPowerOfTwo(v: number): number {
	let p = 1;
	while (p < v && p < 0x4000_0000) p <<= 1;
	return p;
}

function isVmiEntry(ram: Uint8Array, pa: number, expectedLen: number, expectedBpp: number): boolean {
	if ((expectedLen !== 0x74 && expectedLen !== 0x50) || pa < 0x10_0000 || pa + expectedLen > ram.length) return false;
	if (readU32(ram, pa) !== expectedLen) return false;
	const w = readU32(ram, pa + 0x08);
	const h = readU32(ram, pa + 0x0C);
	const stride = readU32(ram, pa + 0x10);
	const planes = readU32(ram, pa + 0x14);
	const bpp = readU32(ram, pa + 0x18);
	if (planes !== 1 || w < 320 || w > 4096 || h < 200 || h > 4096) return false;
	if (expectedBpp > 0 ? bpp !== expectedBpp : bpp !== 16 && bpp !== 32) return false;
	if (stride !== w * (bpp / 8)) return false;
	const rm = readU32(ram, pa + 0x34);
	const gm = readU32(ram, pa + 0x38);
	const bm = readU32(ram, pa + 0x3C);
	if (bpp === 32) return rm === 0x00FF_0000 && gm === 0x0000_FF00 && bm === 0x0000_00FF;
	if (bpp === 16) return rm === 0x0000_F800 && gm === 0x0000_07E0 && bm === 0x0000_001F;
	return false;
}

function isVgapnpDynamicEntry(ram: Uint8Array, pa: number, mode: number, lfbBase: number): boolean {
	if (pa < 0x10_0000 || pa + VGAPNP_MODE_SIZE > ram.length) return false;
	const expectedBpp = mode === VBE_LFB_DYNAMIC_16BPP ? 16 : mode === VBE_LFB_DYNAMIC_32BPP ? 32 : 0;
	if (expectedBpp === 0) return false;
	if (readU16(ram, pa + 0x24) !== 0x4F02 || readU16(ram, pa + 0x26) !== mode) return false;
	const lfb = readU32(ram, pa + 0x28);
	if (lfb !== lfbBase && lfb !== LFB_BASE_DEFAULT) return false;
	if (readU16(ram, pa + 0x0A) !== 1 || readU16(ram, pa + 0x0C) !== expectedBpp) return false;
	const w = readU16(ram, pa + 0x12);
	const h = readU16(ram, pa + 0x14);
	const stride = readU32(ram, pa + 0x18);
	const bitmapW = readU32(ram, pa + 0x38);
	return w >= 320 && w <= 4096 && h >= 200 && h <= 4096 && stride === w * (expectedBpp / 8) && bitmapW === w;
}

function isFramebufDevmode(ram: Uint8Array, pa: number, expectedBpp = 0): boolean {
	if (pa < 0x10_0000 || pa + DEVMODEW_SIZE > ram.length) return false;
	for (let i = 0; i < FRAMEBUF_UTF16.length; i++) {
		if (ram[pa + i] !== FRAMEBUF_UTF16[i]) return false;
	}
	const dmSize = readU16(ram, pa + 68);
	if (dmSize !== DEVMODEW_SIZE) return false;
	if ((readU32(ram, pa + 72) & (DM_PELSWIDTH | DM_PELSHEIGHT)) !== (DM_PELSWIDTH | DM_PELSHEIGHT)) return false;
	const dmBpp = readU32(ram, pa + 168);
	if (expectedBpp > 0 ? dmBpp !== expectedBpp : dmBpp !== 16 && dmBpp !== 32) return false;
	const dmW = readU32(ram, pa + 172);
	const dmH = readU32(ram, pa + 176);
	return dmW >= 320 && dmW <= 4096 && dmH >= 200 && dmH <= 4096;
}

export class GuestDisplayResizer64 {
	private target: User32Target64 | null = null;
	private pending: ResizeRequest64 | null = null;
	private savedCall: SavedCall64 | null = null;
	private sincePoll = 0;
	private discoveredBase: bigint | null = null;
	private scannedRamSize = 0;
	private vgapnpOffsets: Array<{ pa: number; mode: number }> = [];
	private framebufOffsets: number[] = [];
	private vmiOffsets: Array<{ pa: number; len: number; bpp: number }> = [];
	private modeTablesScanned = false;

	isActive(): boolean {
		return this.pending !== null || this.savedCall !== null;
	}

	reset(machine?: VibeDosMachine): void {
		if (machine) this.disarmAll(machine);
		this.target = null;
		this.pending = null;
		this.savedCall = null;
		this.sincePoll = 0;
		this.discoveredBase = null;
		this.scannedRamSize = 0;
		this.vgapnpOffsets = [];
		this.framebufOffsets = [];
		this.vmiOffsets = [];
		this.modeTablesScanned = false;
	}

	private patchDynamicModes(ram: Uint8Array, w: number, h: number, bpp: number, lfbBase: number, vramCap: number): void {
		if (!this.modeTablesScanned) {
			this.modeTablesScanned = true;
			const cap = Math.min(ram.length, 1024 * 1024 * 1024);
			const sig16 = (((VBE_LFB_DYNAMIC_16BPP << 16) | 0x4F02) >>> 0);
			const sig32 = (((VBE_LFB_DYNAMIC_32BPP << 16) | 0x4F02) >>> 0);
			const u32 = makeU32View(ram);
			for (let pageStart = 0x10_0000; pageStart + 4 <= cap; pageStart += 0x1000) {
				const pageEnd = Math.min(pageStart + 0x1000, cap);
				if (isZeroPage(ram, u32, pageStart, pageEnd)) continue;
				for (let pa = pageStart; pa + 4 <= pageEnd; pa += 4) {
					const d = readU32(ram, pa);
					if (d === 0) continue;
					if (d === sig16 || d === sig32) {
						const mode = (d >>> 16) & 0xFFFF;
						const basePa = pa - 0x24;
						if (isVgapnpDynamicEntry(ram, basePa, mode, lfbBase)) {
							this.vgapnpOffsets.push({ pa: basePa, mode });
						}
					} else if (d === 0x00720066 && pa + DEVMODEW_SIZE <= cap && isFramebufDevmode(ram, pa, 32)) {
						// Anchor only on fixed mode 0x0152 (2560x1440x32); dynamic slots follow at +1 and +2.
						if (readU32(ram, pa + 172) === 2560 && readU32(ram, pa + 176) === 1440) {
							for (let step = 1; step <= 2; step++) {
								const cand = pa + step * DEVMODEW_SIZE;
								if (cand + DEVMODEW_SIZE <= cap && isFramebufDevmode(ram, cand, 0)) {
									if (!this.framebufOffsets.includes(cand)) this.framebufOffsets.push(cand);
								}
							}
						}
					} else if ((d === 0x74 || d === 0x50) && isVmiEntry(ram, pa, d, 0)) {
						const modeIdx = readU32(ram, pa + 0x04);
						const vw = readU32(ram, pa + 0x08);
						const vh = readU32(ram, pa + 0x0C);
						const lowMode = modeIdx & 0x0FFF;
						const ebpp = readU32(ram, pa + 0x18);
						if (lowMode === VBE_DYNAMIC_MODE_16BPP || lowMode === VBE_DYNAMIC_MODE_32BPP) {
							this.vmiOffsets.push({ pa, len: d, bpp: ebpp });
						} else if (vw === 2560 && vh === 1440 && ebpp === 32) {
							for (let step = 1; step <= 2; step++) {
								const cand = pa + step * d;
								if (isVmiEntry(ram, cand, d, 0)) {
									this.vmiOffsets.push({ pa: cand, len: d, bpp: readU32(ram, cand + 0x18) });
								}
							}
						}
					}
				}
			}
		}

		const cap = Math.max(vramCap, 0x20_0000);
		for (const entry of this.vgapnpOffsets) {
			const entryBpp = entry.mode === VBE_LFB_DYNAMIC_16BPP ? 16 : 32;
			const stride = w * (entryBpp / 8);
			const rawFb = stride * h;
			const fbSize = Math.min(cap, Math.max(0x20_0000, nextPowerOfTwo(rawFb)));
			writeU16(ram, entry.pa + 0x0E, (w / 8) | 0);
			writeU16(ram, entry.pa + 0x10, (h / 16) | 0);
			writeU16(ram, entry.pa + 0x12, w);
			writeU16(ram, entry.pa + 0x14, h);
			writeU32(ram, entry.pa + 0x18, stride);
			writeU32(ram, entry.pa + 0x1C, fbSize);
			writeU32(ram, entry.pa + 0x30, fbSize);
			writeU32(ram, entry.pa + 0x34, fbSize);
			writeU32(ram, entry.pa + 0x38, w);
		}
		for (const pa of this.framebufOffsets) {
			writeU32(ram, pa + 172, w);
			writeU32(ram, pa + 176, h);
			if (bpp === 16 || bpp === 32) writeU32(ram, pa + 168, bpp);
		}
		for (const entry of this.vmiOffsets) {
			const stride = w * (entry.bpp / 8);
			writeU32(ram, entry.pa + 0x08, w);
			writeU32(ram, entry.pa + 0x0C, h);
			writeU32(ram, entry.pa + 0x10, stride);
		}
	}

	request(machine: VibeDosMachine, width: number, height: number, bpp: number): void {
		const w = Math.max(640, Math.min(2560, Math.floor(width / 8) * 8));
		const h = Math.max(480, Math.min(1600, Math.floor(height / 2) * 2));
		const effectiveBpp = bpp === 16 || bpp === 32 ? bpp : 32;
		const ram = machine.memory.ram;
		const lfbBase = machine.svga?.lfbBase ? (machine.svga.lfbBase >>> 0) : LFB_BASE_DEFAULT;
		const vramCap = machine.svga?.vram?.length ?? 0x0100_0000;
		this.patchDynamicModes(ram, w, h, effectiveBpp, lfbBase, vramCap);

		if (this.savedCall) {
			// Update target for after current in-flight call completes.
			this.pending = { width: w, height: h, bpp: effectiveBpp, attempts: 0, polls: 0, includeBpp: true };
			return;
		}
		this.pending = { width: w, height: h, bpp: effectiveBpp, attempts: 0, polls: 0, includeBpp: true };
		this.sincePoll = POLL_INTERVAL_DISCOVER;
	}

	private writePhys3(cpu: Cpu16, ram: Uint8Array, phys: [number, number, number], bytes: Uint8Array | [number, number, number]): void {
		ram[phys[0]] = bytes[0];
		ram[phys[1]] = bytes[1];
		ram[phys[2]] = bytes[2];
		cpu.x64.jit.invalidateCodePageNum(phys[0] >>> 12);
		if ((phys[1] >>> 12) !== (phys[0] >>> 12)) cpu.x64.jit.invalidateCodePageNum(phys[1] >>> 12);
		if ((phys[2] >>> 12) !== (phys[1] >>> 12)) cpu.x64.jit.invalidateCodePageNum(phys[2] >>> 12);
	}

	private armHooks(cpu: Cpu16, ram: Uint8Array): number {
		if (!this.target) return 0;
		const cr3 = cpu.x64.cr3;
		let armed = 0;
		for (const h of this.target.hooks) {
			if (h.armed) {
				armed++;
				continue;
			}
			const phys = translate3(ram, cr3, h.va);
			if (!phys) continue;
			if (ram[phys[0]] === h.orig[0] && ram[phys[1]] === h.orig[1] && ram[phys[2]] === h.orig[2]) {
				h.phys = phys;
				this.writePhys3(cpu, ram, phys, TRAP_ENTRY);
				h.armed = true;
				armed++;
			}
		}
		return armed;
	}

	private disarmAll(machine: VibeDosMachine): void {
		const cpu = machine.cpu;
		const ram = machine.memory.ram;
		if (this.target) {
			for (const h of this.target.hooks) {
				if (h.armed) {
					if (ram[h.phys[0]] === TRAP_ENTRY[0] && ram[h.phys[1]] === TRAP_ENTRY[1] && ram[h.phys[2]] === TRAP_ENTRY[2]) {
						this.writePhys3(cpu, ram, h.phys, h.orig);
					}
					h.armed = false;
				}
			}
		}
		if (this.savedCall) {
			const s = this.savedCall;
			if (ram[s.retPhys[0]] === TRAP_RET[0] && ram[s.retPhys[1]] === TRAP_RET[1] && ram[s.retPhys[2]] === TRAP_RET[2]) {
				this.writePhys3(cpu, ram, s.retPhys, s.retOrig);
			}
		}
	}

	private probeKnownUser32(ram: Uint8Array, cr3: bigint): User32Target64 | null {
		for (const base of KNOWN_USER32_X64_BASES) {
			const found = inspectUser32Pe64(ram, cr3, base);
			if (found) {
				this.discoveredBase = base;
				return found;
			}
		}
		return null;
	}

	private scanPhysicalUser32Base(ram: Uint8Array, cr3: bigint): User32Target64 | null {
		if (this.discoveredBase !== null) {
			return inspectUser32Pe64(ram, cr3, this.discoveredBase);
		}
		if (this.scannedRamSize === ram.length) return null;
		this.scannedRamSize = ram.length;
		const cap = Math.min(ram.length, 1024 * 1024 * 1024);
		const u32 = makeU32View(ram);
		for (let pa = 0; pa + 0x1000 <= cap; pa += 0x1000) {
			if (ram[pa] !== 0x4D || ram[pa + 1] !== 0x5A) continue;
			if (isZeroPage(ram, u32, pa, pa + 0x1000)) continue;
			const lfanew = readU32(ram, pa + 0x3C);
			if (lfanew === 0 || lfanew > 0x400 || pa + lfanew + 0x100 > cap) continue;
			const pe = pa + lfanew;
			if (readU32(ram, pe) !== 0x0000_4550) continue;
			const opt = pe + 24;
			if (readU16(ram, opt) !== 0x020B) continue; // PE32+
			const chars = readU16(ram, pe + 22);
			if ((chars & 0x2000) === 0) continue;
			const imageBase = readU64(ram, opt + 24);
			if (imageBase < 0x10000000n || imageBase >= 0x800000000000n) continue;
			const expRva = readU32(ram, opt + 112);
			if (expRva === 0 || expRva >= 0x400000) continue;
			const found = inspectUser32Pe64(ram, cr3, imageBase);
			if (found) {
				this.discoveredBase = imageBase;
				return found;
			}
		}
		return null;
	}

	poll(machine: VibeDosMachine, executed: number): void {
		const cpu = machine.cpu;
		if (!cpu.isLongMode64()) return;
		const ram = machine.memory.ram;

		if (this.savedCall) {
			this.savedCall.inFlightInstrs += Math.max(executed, 1);
			if (this.savedCall.inFlightInstrs > IN_FLIGHT_TIMEOUT_INSTRS) {
				this.disarmAll(machine);
				this.savedCall = null;
			}
			return;
		}
		if (!this.pending) return;

		this.sincePoll += Math.max(executed, 1);
		const interval = this.target ? POLL_INTERVAL_ARMED : POLL_INTERVAL_DISCOVER;
		if (this.sincePoll < interval) return;
		this.sincePoll = 0;

		const x = cpu.x64;
		if (!this.target) {
			if (cpu.cpl === 3) {
				this.target = discoverUser32FromTeb64(ram, x.cr3, x.msr.gsBase);
			}
			if (!this.target) {
				this.target = this.probeKnownUser32(ram, x.cr3);
			}
			if (!this.target && this.pending.polls >= 2) {
				this.target = this.scanPhysicalUser32Base(ram, x.cr3);
			}
			this.pending.polls++;
			if (!this.target) {
				if (this.pending.polls > 120) this.pending = null;
				return;
			}
		}
		this.armHooks(cpu, ram);
	}

	onEntryTrap(cpu: Cpu16, machine: VibeDosMachine): boolean {
		if (!cpu.isLongMode64() || !this.target || !this.pending || this.savedCall) return false;
		const x = cpu.x64;
		const ram = machine.memory.ram;
		// x64.ts already advanced rip by 2 after 0xFE 0x38 0xC1, so trapVa is rip - 3n.
		const trapVa = (x.rip - 3n) & MASK64;
		const hook = this.target.hooks.find((h) => h.va === trapVa && h.armed);
		if (!hook) return false;

		const proc = readProcessName64(ram, x.cr3, x.msr.gsBase);
		if (SKIP_PROCESS_SUFFIXES.some((s) => proc.endsWith(s))) {
			// Restore and let this system process run its original instruction.
			this.writePhys3(cpu, ram, hook.phys, hook.orig);
			hook.armed = false;
			x.rip = trapVa;
			return true;
		}

		const retVa = this.target.retVa;
		const retPhys = translate3(ram, x.cr3, retVa);
		if (!retPhys) {
			this.writePhys3(cpu, ram, hook.phys, hook.orig);
			hook.armed = false;
			x.rip = trapVa;
			return true;
		}

		const origRsp = x.regs[REG_RSP];
		if (origRsp < 0x10000n) {
			this.writePhys3(cpu, ram, hook.phys, hook.orig);
			hook.armed = false;
			x.rip = trapVa;
			return true;
		}

		// Microsoft x64 ABI: 16-byte aligned before call, -8 for return address (RSP % 16 == 8 at entry).
		const base = (origRsp - 0x280n) & ~0xFn;
		const callRsp = (base - 8n) & MASK64;
		const devmodeVa = (callRsp + 48n) & MASK64;
		if (!isRangeMapped(ram, x.cr3, callRsp, 0x240)) {
			this.writePhys3(cpu, ram, hook.phys, hook.orig);
			hook.armed = false;
			x.rip = trapVa;
			return true;
		}

		const req = this.pending;
		const dm = new Uint8Array(DEVMODEW_SIZE);
		const dv = new DataView(dm.buffer);
		const fields = DM_PELSWIDTH | DM_PELSHEIGHT | (req.includeBpp ? DM_BITSPERPEL : 0);
		dv.setUint16(68, DEVMODEW_SIZE, true); // dmSize
		dv.setUint32(72, fields, true);        // dmFields
		dv.setUint32(168, req.bpp, true);      // dmBitsPerPel
		dv.setUint32(172, req.width, true);    // dmPelsWidth
		dv.setUint32(176, req.height, true);   // dmPelsHeight

		const frame = new Uint8Array(40);
		const fdv = new DataView(frame.buffer);
		fdv.setBigUint64(0, retVa, true);

		const invalidate = (pa: number) => x.jit.invalidateCodePageNum(pa >>> 12);
		if (!writeGuestVirt(ram, x.cr3, devmodeVa, dm, invalidate) || !writeGuestVirt(ram, x.cr3, callRsp, frame, invalidate)) {
			this.writePhys3(cpu, ram, hook.phys, hook.orig);
			hook.armed = false;
			x.rip = trapVa;
			return true;
		}

		const savedRegs = new BigUint64Array(x.regs);
		const retOrig: [number, number, number] = [ram[retPhys[0]], ram[retPhys[1]], ram[retPhys[2]]];
		this.savedCall = {
			trapVa,
			retVa,
			retPhys,
			retOrig,
			regs: savedRegs,
			rflags: x.rflags,
			inFlightInstrs: 0,
			phase: 'change',
			width: req.width,
			height: req.height,
			bpp: req.bpp,
		};

		// Disarm entry hooks so ChangeDisplaySettingsW won't recurse into us, then install ret trap.
		for (const h of this.target.hooks) {
			if (h.armed) {
				this.writePhys3(cpu, ram, h.phys, h.orig);
				h.armed = false;
			}
		}
		this.writePhys3(cpu, ram, retPhys, TRAP_RET);

		x.regs[REG_RCX] = devmodeVa;
		x.regs[REG_RDX] = 0n;
		x.regs[REG_RSP] = callRsp;
		x.rflags = x.rflags & ~(1n << 10n); // clear DF
		x.rip = this.target.changeVa;
		return true;
	}

	onRetTrap(cpu: Cpu16, machine: VibeDosMachine): boolean {
		if (!cpu.isLongMode64() || !this.savedCall) return false;
		const x = cpu.x64;
		const ram = machine.memory.ram;
		const s = this.savedCall;
		const status = Number(s.regs ? (x.regs[REG_RAX] & 0xFFFFFFFFn) : 0n) | 0;

		if (s.phase === 'change' && status === DISP_CHANGE_SUCCESSFUL && this.target?.sendNotifyMsgVa) {
			// Broadcast WM_DISPLAYCHANGE so Shell_TrayWnd (taskbar) and Progman relayout immediately.
			const origRsp = s.regs[REG_RSP];
			const base = (origRsp - 0x280n) & ~0xFn;
			const callRsp = (base - 8n) & MASK64;
			const frame = new Uint8Array(40);
			new DataView(frame.buffer).setBigUint64(0, s.retVa, true);
			const invalidate = (pa: number) => x.jit.invalidateCodePageNum(pa >>> 12);
			if (writeGuestVirt(ram, x.cr3, callRsp, frame, invalidate)) {
				s.phase = 'notify';
				s.inFlightInstrs = 0;
				x.regs[REG_RCX] = 0xFFFFn; // HWND_BROADCAST
				x.regs[REG_RDX] = 0x007En; // WM_DISPLAYCHANGE
				x.regs[8] = BigInt(s.bpp); // R8 = wParam (bpp)
				x.regs[9] = BigInt(((s.height & 0xFFFF) << 16) | (s.width & 0xFFFF)); // R9 = lParam (WxH)
				x.regs[REG_RSP] = callRsp;
				x.rflags = x.rflags & ~(1n << 10n);
				x.rip = this.target.sendNotifyMsgVa;
				return true;
			}
		}

		this.writePhys3(cpu, ram, s.retPhys, s.retOrig);
		x.regs.set(s.regs);
		x.rflags = s.rflags;
		x.rip = s.trapVa;
		this.savedCall = null;

		if (this.pending) {
			if (s.phase === 'notify' || status === DISP_CHANGE_SUCCESSFUL) {
				this.pending = null;
			} else {
				this.pending.attempts++;
				if (this.pending.attempts === 1 && this.pending.includeBpp) {
					this.pending.includeBpp = false;
				} else if (this.pending.attempts >= MAX_ATTEMPTS) {
					this.pending = null;
				}
			}
		}
		return true;
	}
}
