// Unified live 32-bit (x86 stdcall) and 64-bit (Microsoft x64 ABI) Guest VM HLE
// dispatcher routing hot Windows UI and shell traps directly into Rust vibe-hot.wasm
// via src/nt/x86hle/vibeHotUiShellBridge.ts:
//
// - user32.dll:   GetSystemMetrics, GetSystemMetricsForDpi
// - shlwapi.dll:  StrCmpLogicalW, PathMatchSpecW, StrFormatByteSizeW
// - uxtheme.dll:  DrawThemeBackground, DrawThemeBackgroundEx
// - gdi32.dll:    BitBlt
// - msimg32.dll:  AlphaBlend, GradientFill
// - comctl32.dll: ListView_HitTest / ListView_SubItemHitTest (and LVM_HITTEST / LVM_SUBITEMHITTEST)
//
// Designed so both src/dos/explorerHlePatches.ts (32-bit) and src/dos/guestKernelHle64.ts
// (64-bit) can plug into a single dispatcher instance with shared surface, theme, and
// ListView handle registries plus unified telemetry.

import type { GuestHleCallContext, GuestHleResult } from './guestKernelHle';
import type { Hle64Action, Hle64CallContext, Reg64Id } from './guestKernelHle64';
import { getVibeHotExports } from './vibeHot';
import {
	HOT_GDI_ROP,
	HOT_GRADIENT_FILL,
	HOT_LVHT,
	HOT_LV_VIEW,
	HOT_THEME_ERA,
	hotComctlListViewHitTest,
	hotGdi32AlphaBlend,
	hotGdiBitBlt,
	hotGdiGradientFill,
	hotShellFormatByteSize,
	hotShellPathMatchSpec,
	hotShellStrCmpLogical,
	hotUser32SystemMetricsDpi,
	hotUxthemeDrawBg,
	type HotGradientRect,
	type HotGradientTriangle,
	type HotThemeEraCode,
	type HotTriVertex,
	type HotUiRect,
} from '../nt/x86hle/vibeHotUiShellBridge';

export { HOT_GDI_ROP, HOT_GRADIENT_FILL, HOT_LVHT, HOT_LV_VIEW, HOT_THEME_ERA };

const MASK64 = 0xffffffffffffffffn;
const MAX_UTF16_CHARS = 4096;
const MAX_GRADIENT_ITEMS = 4096;
const MAX_SURFACE_BYTES = 64 * 1024 * 1024;

// Register indices matching guestKernelHle.ts (32-bit) and guestKernelHle64.ts (64-bit).
const REG32_EAX = 0;
const REG32_ESP = 4;

const REG64_RAX: Reg64Id = 0;
const REG64_RCX: Reg64Id = 1;
const REG64_RDX: Reg64Id = 2;
const REG64_RSP: Reg64Id = 4;
const REG64_R8: Reg64Id = 8;
const REG64_R9: Reg64Id = 9;

// Common Win32 constants
export const UI_S_OK = 0x00000000;
export const UI_E_INVALIDARG = 0x80070057;
export const DTBG_CLIPRECT = 0x00000001;
export const AC_SRC_ALPHA = 0x01;
export const LVM_HITTEST = 0x1012;
export const LVM_SUBITEMHITTEST = 0x1039;

export interface UiShellExportSpec {
	readonly moduleName: string;
	readonly exportName: string;
	/** Number of 32-bit stack slots popped by x86 stdcall (LONGLONG counts as 2). */
	readonly stdcallArgDwords: number;
}

export const UI_SHELL_HLE_EXPORTS: readonly UiShellExportSpec[] = [
	{ moduleName: 'user32.dll', exportName: 'GetSystemMetrics', stdcallArgDwords: 1 },
	{ moduleName: 'user32.dll', exportName: 'GetSystemMetricsForDpi', stdcallArgDwords: 2 },
	{ moduleName: 'shlwapi.dll', exportName: 'StrCmpLogicalW', stdcallArgDwords: 2 },
	{ moduleName: 'shlwapi.dll', exportName: 'PathMatchSpecW', stdcallArgDwords: 2 },
	// LONGLONG qdw (2 dwords) + PWSTR pszBuf (1) + UINT cchBuf (1) = 4 dwords on x86
	{ moduleName: 'shlwapi.dll', exportName: 'StrFormatByteSizeW', stdcallArgDwords: 4 },
	{ moduleName: 'uxtheme.dll', exportName: 'DrawThemeBackground', stdcallArgDwords: 6 },
	{ moduleName: 'uxtheme.dll', exportName: 'DrawThemeBackgroundEx', stdcallArgDwords: 6 },
	{ moduleName: 'gdi32.dll', exportName: 'BitBlt', stdcallArgDwords: 9 },
	{ moduleName: 'msimg32.dll', exportName: 'AlphaBlend', stdcallArgDwords: 11 },
	{ moduleName: 'msimg32.dll', exportName: 'GradientFill', stdcallArgDwords: 6 },
	{ moduleName: 'comctl32.dll', exportName: 'ListView_HitTest', stdcallArgDwords: 2 },
	{ moduleName: 'comctl32.dll', exportName: 'ListView_SubItemHitTest', stdcallArgDwords: 2 },
	{ moduleName: 'comctl32.dll', exportName: 'LVM_HITTEST', stdcallArgDwords: 2 },
	{ moduleName: 'user32.dll', exportName: 'SendMessageW', stdcallArgDwords: 4 },
	{ moduleName: 'user32.dll', exportName: 'SendMessageA', stdcallArgDwords: 4 },
];

export interface UiShellGuestMemory32 {
	readU8(va: number): number;
	readU16(va: number): number;
	readU32(va: number): number;
	readBytes(va: number, len: number): Uint8Array;
	writeU16?(va: number, value: number): void;
	writeU32(va: number, value: number): void;
	writeBytes(va: number, data: Uint8Array): void;
}

export interface UiShellCpu32 {
	reg32(id: number): number;
	setReg32(id: number, value: number): void;
	ip32(): number;
	setIp32(value: number): void;
}

export interface UiShellGuestMemory64 {
	readU8(va: bigint): number | null;
	readU16(va: bigint): number | null;
	readU32(va: bigint): number | null;
	readU64(va: bigint): bigint | null;
	readBytes(va: bigint, len: number): Uint8Array | null;
	writeU16?(va: bigint, value: number): boolean;
	writeU32(va: bigint, value: number): boolean;
	writeBytes(va: bigint, data: Uint8Array): boolean;
}

export interface UiShellCpu64 {
	getReg(id: Reg64Id): bigint;
	setReg(id: Reg64Id, value: bigint): void;
	getRip(): bigint;
	setRip(value: bigint): void;
}

export interface UiShellCall32 {
	readonly cpu: UiShellCpu32;
	readonly mem: UiShellGuestMemory32;
}

export interface UiShellCall64 {
	readonly cpu: UiShellCpu64;
	readonly mem: UiShellGuestMemory64;
}

export interface UiShellDispatch32Result {
	readonly action: GuestHleResult;
	readonly returnValue: number;
	readonly wasmHit: boolean;
}

export interface UiShellDispatch64Result {
	readonly action: Hle64Action;
	readonly returnValue: bigint;
	readonly wasmHit: boolean;
}

export interface UiShellThemeBinding {
	readonly era: HotThemeEraCode | number;
	readonly classList: string;
}

export interface UiShellDcSurface {
	readonly width: number;
	readonly height: number;
	/** Host-side RGBA32 pixel buffer (used directly if provided). */
	readonly pixels?: Uint8Array;
	/** Guest virtual address of an RGBA32 framebuffer (transferred in/out of guest RAM). */
	readonly guestAddr?: number | bigint;
	/** Optional packed RGBA32 brush pattern color (r | g<<8 | b<<16 | a<<24) for PATCOPY/PATINVERT. */
	patternRgba?: number;
}

export interface UiShellListViewBinding {
	view: number;
	clientWidth: number;
	clientHeight: number;
	itemCount: number;
	rowHeight?: number;
	headerHeight?: number;
	scrollX?: number;
	scrollY?: number;
	columnWidths?: readonly number[];
}

export interface UiShellRustHleOptions {
	defaultDpi?: number;
	defaultThemeEra?: HotThemeEraCode | number;
	defaultThemeClass?: string;
}

export interface UiShellRustHleTelemetry {
	getSystemMetricsCalls: number;
	getSystemMetricsForDpiCalls: number;
	strCmpLogicalCalls: number;
	pathMatchSpecCalls: number;
	strFormatByteSizeCalls: number;
	drawThemeBackgroundCalls: number;
	drawThemeBackgroundExCalls: number;
	bitBltCalls: number;
	alphaBlendCalls: number;
	gradientFillCalls: number;
	listViewHitTestCalls: number;
	rustWasmHits: number;
	jsFallbacks: number;
	declines: number;
	dispatch32Calls: number;
	dispatch64Calls: number;
	perApi: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Guest RAM memory helpers (32-bit and 64-bit)
// ---------------------------------------------------------------------------

export class FlatUiShellMemory32 implements UiShellGuestMemory32 {
	readonly ram: Uint8Array;
	readonly view: DataView;

	constructor(ramOrSize: Uint8Array | number) {
		this.ram = typeof ramOrSize === 'number' ? new Uint8Array(ramOrSize) : ramOrSize;
		this.view = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
	}

	readU8(va: number): number {
		return this.ram[va >>> 0] ?? 0;
	}

	readU16(va: number): number {
		return this.view.getUint16(va >>> 0, true);
	}

	readU32(va: number): number {
		return this.view.getUint32(va >>> 0, true);
	}

	readBytes(va: number, len: number): Uint8Array {
		const start = va >>> 0;
		return this.ram.slice(start, start + len);
	}

	writeU16(va: number, value: number): void {
		this.view.setUint16(va >>> 0, value & 0xffff, true);
	}

	writeU32(va: number, value: number): void {
		this.view.setUint32(va >>> 0, value >>> 0, true);
	}

	writeBytes(va: number, data: Uint8Array): void {
		this.ram.set(data, va >>> 0);
	}
}

export class FlatUiShellMemory64 implements UiShellGuestMemory64 {
	readonly ram: Uint8Array;
	readonly view: DataView;

	constructor(ramOrSize: Uint8Array | number) {
		this.ram = typeof ramOrSize === 'number' ? new Uint8Array(ramOrSize) : ramOrSize;
		this.view = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
	}

	private check(va: bigint, len: number): number | null {
		if (va < 0n) return null;
		const start = Number(va);
		if (!Number.isSafeInteger(start) || start + len > this.ram.byteLength) return null;
		return start;
	}

	readU8(va: bigint): number | null {
		const off = this.check(va, 1);
		return off === null ? null : this.ram[off];
	}

	readU16(va: bigint): number | null {
		const off = this.check(va, 2);
		return off === null ? null : this.view.getUint16(off, true);
	}

	readU32(va: bigint): number | null {
		const off = this.check(va, 4);
		return off === null ? null : this.view.getUint32(off, true);
	}

	readU64(va: bigint): bigint | null {
		const off = this.check(va, 8);
		return off === null ? null : this.view.getBigUint64(off, true);
	}

	readBytes(va: bigint, len: number): Uint8Array | null {
		const off = this.check(va, len);
		return off === null ? null : this.ram.slice(off, off + len);
	}

	writeU16(va: bigint, value: number): boolean {
		const off = this.check(va, 2);
		if (off === null) return false;
		this.view.setUint16(off, value & 0xffff, true);
		return true;
	}

	writeU32(va: bigint, value: number): boolean {
		const off = this.check(va, 4);
		if (off === null) return false;
		this.view.setUint32(off, value >>> 0, true);
		return true;
	}

	writeBytes(va: bigint, data: Uint8Array): boolean {
		const off = this.check(va, data.byteLength);
		if (off === null) return false;
		this.ram.set(data, off);
		return true;
	}
}

export function readUtf16Le32(
	mem: UiShellGuestMemory32,
	va: number,
	maxChars = MAX_UTF16_CHARS,
): string | null {
	const addr = va >>> 0;
	if (addr === 0) return null;
	const codes: number[] = [];
	for (let i = 0; i < maxChars; i++) {
		const ch = mem.readU16((addr + i * 2) >>> 0);
		if (ch === 0) break;
		codes.push(ch);
	}
	return String.fromCharCode(...codes);
}

export function writeUtf16Le32(
	mem: UiShellGuestMemory32,
	va: number,
	text: string,
	maxChars: number,
): boolean {
	const addr = va >>> 0;
	if (addr === 0 || maxChars <= 0) return false;
	const count = Math.min(text.length, maxChars - 1);
	const out = new Uint8Array((count + 1) * 2);
	const view = new DataView(out.buffer);
	for (let i = 0; i < count; i++) {
		view.setUint16(i * 2, text.charCodeAt(i), true);
	}
	view.setUint16(count * 2, 0, true);
	mem.writeBytes(addr, out);
	return true;
}

export function readUtf16Le64(
	mem: UiShellGuestMemory64,
	va: bigint,
	maxChars = MAX_UTF16_CHARS,
): string | null {
	const addr = va & MASK64;
	if (addr === 0n) return null;
	const codes: number[] = [];
	for (let i = 0; i < maxChars; i++) {
		const ch = mem.readU16((addr + BigInt(i * 2)) & MASK64);
		if (ch === null) return null;
		if (ch === 0) break;
		codes.push(ch);
	}
	return String.fromCharCode(...codes);
}

export function writeUtf16Le64(
	mem: UiShellGuestMemory64,
	va: bigint,
	text: string,
	maxChars: number,
): boolean {
	const addr = va & MASK64;
	if (addr === 0n || maxChars <= 0) return false;
	const count = Math.min(text.length, maxChars - 1);
	const out = new Uint8Array((count + 1) * 2);
	const view = new DataView(out.buffer);
	for (let i = 0; i < count; i++) {
		view.setUint16(i * 2, text.charCodeAt(i), true);
	}
	view.setUint16(count * 2, 0, true);
	return mem.writeBytes(addr, out);
}

export function readRgba32Buffer32(
	mem: UiShellGuestMemory32,
	va: number,
	width: number,
	height: number,
): Uint8Array | null {
	const bytes = (width >>> 0) * (height >>> 0) * 4;
	if (va === 0 || bytes === 0 || bytes > MAX_SURFACE_BYTES) return null;
	return mem.readBytes(va >>> 0, bytes);
}

export function writeRgba32Buffer32(
	mem: UiShellGuestMemory32,
	va: number,
	rgba: Uint8Array,
): boolean {
	if ((va >>> 0) === 0 || rgba.byteLength === 0) return false;
	mem.writeBytes(va >>> 0, rgba);
	return true;
}

export function readRgba32Buffer64(
	mem: UiShellGuestMemory64,
	va: bigint,
	width: number,
	height: number,
): Uint8Array | null {
	const bytes = (width >>> 0) * (height >>> 0) * 4;
	if (va === 0n || bytes === 0 || bytes > MAX_SURFACE_BYTES) return null;
	return mem.readBytes(va & MASK64, bytes);
}

export function writeRgba32Buffer64(
	mem: UiShellGuestMemory64,
	va: bigint,
	rgba: Uint8Array,
): boolean {
	if (va === 0n || rgba.byteLength === 0) return false;
	return mem.writeBytes(va & MASK64, rgba);
}

// ---------------------------------------------------------------------------
// Internal unified guest-memory abstraction shared by 32-bit and 64-bit paths
// ---------------------------------------------------------------------------

interface UnifiedGuestAccess {
	readonly is64: boolean;
	readArgU32(index: number): number | null;
	readArgI32(index: number): number | null;
	readArgPtr(index: number): bigint | null;
	readArgU64(index: number): bigint | null;
	readU16(va: bigint): number | null;
	readU32(va: bigint): number | null;
	readI32(va: bigint): number | null;
	readBytes(va: bigint, len: number): Uint8Array | null;
	writeU32(va: bigint, value: number): boolean;
	writeBytes(va: bigint, data: Uint8Array): boolean;
	readUtf16(va: bigint): string | null;
	writeUtf16(va: bigint, text: string, maxChars: number): boolean;
}

function makeAccessFrom32(call: UiShellCall32): UnifiedGuestAccess {
	const esp = call.cpu.reg32(REG32_ESP);
	const mem = call.mem;
	const readStack = (index: number): number => mem.readU32((esp + 4 * (index + 1)) >>> 0);
	return {
		is64: false,
		readArgU32: (i) => readStack(i) >>> 0,
		readArgI32: (i) => readStack(i) | 0,
		readArgPtr: (i) => BigInt(readStack(i) >>> 0),
		readArgU64: (i) => {
			const lo = BigInt(readStack(i) >>> 0);
			const hi = BigInt(readStack(i + 1) >>> 0);
			return lo | (hi << 32n);
		},
		readU16: (va) => mem.readU16(Number(va & 0xffffffffn)),
		readU32: (va) => mem.readU32(Number(va & 0xffffffffn)),
		readI32: (va) => mem.readU32(Number(va & 0xffffffffn)) | 0,
		readBytes: (va, len) => mem.readBytes(Number(va & 0xffffffffn), len),
		writeU32: (va, v) => {
			mem.writeU32(Number(va & 0xffffffffn), v >>> 0);
			return true;
		},
		writeBytes: (va, data) => {
			mem.writeBytes(Number(va & 0xffffffffn), data);
			return true;
		},
		readUtf16: (va) => readUtf16Le32(mem, Number(va & 0xffffffffn)),
		writeUtf16: (va, text, maxChars) =>
			writeUtf16Le32(mem, Number(va & 0xffffffffn), text, maxChars),
	};
}

function makeAccessFromGuestHle32(ctx: GuestHleCallContext): UnifiedGuestAccess {
	return {
		is64: false,
		readArgU32: (i) => ctx.argU32(i) >>> 0,
		readArgI32: (i) => ctx.argU32(i) | 0,
		readArgPtr: (i) => BigInt(ctx.argU32(i) >>> 0),
		readArgU64: (i) => {
			const lo = BigInt(ctx.argU32(i) >>> 0);
			const hi = BigInt(ctx.argU32(i + 1) >>> 0);
			return lo | (hi << 32n);
		},
		readU16: (va) => ctx.readU16(Number(va & 0xffffffffn)),
		readU32: (va) => ctx.readU32(Number(va & 0xffffffffn)),
		readI32: (va) => ctx.readU32(Number(va & 0xffffffffn)) | 0,
		readBytes: (va, len) => ctx.readBytes(Number(va & 0xffffffffn), len),
		writeU32: (va, v) => {
			ctx.writeU32(Number(va & 0xffffffffn), v >>> 0);
			return true;
		},
		writeBytes: (va, data) => {
			ctx.writeBytes(Number(va & 0xffffffffn), data);
			return true;
		},
		readUtf16: (va) => readUtf16Le32(ctx, Number(va & 0xffffffffn)),
		writeUtf16: (va, text, maxChars) =>
			writeUtf16Le32(ctx, Number(va & 0xffffffffn), text, maxChars),
	};
}

function readMs64Arg(cpu: UiShellCpu64, mem: UiShellGuestMemory64, index: number): bigint | null {
	if (index < 0) return null;
	if (index === 0) return cpu.getReg(REG64_RCX) & MASK64;
	if (index === 1) return cpu.getReg(REG64_RDX) & MASK64;
	if (index === 2) return cpu.getReg(REG64_R8) & MASK64;
	if (index === 3) return cpu.getReg(REG64_R9) & MASK64;
	const rsp = cpu.getReg(REG64_RSP);
	const slot = (rsp + 0x28n + BigInt((index - 4) * 8)) & MASK64;
	return mem.readU64(slot);
}

function makeAccessFrom64(call: UiShellCall64): UnifiedGuestAccess {
	const { cpu, mem } = call;
	return {
		is64: true,
		readArgU32: (i) => {
			const v = readMs64Arg(cpu, mem, i);
			return v === null ? null : Number(v & 0xffffffffn);
		},
		readArgI32: (i) => {
			const v = readMs64Arg(cpu, mem, i);
			return v === null ? null : Number(v & 0xffffffffn) | 0;
		},
		readArgPtr: (i) => readMs64Arg(cpu, mem, i),
		readArgU64: (i) => readMs64Arg(cpu, mem, i),
		readU16: (va) => mem.readU16(va),
		readU32: (va) => mem.readU32(va),
		readI32: (va) => {
			const v = mem.readU32(va);
			return v === null ? null : v | 0;
		},
		readBytes: (va, len) => mem.readBytes(va, len),
		writeU32: (va, v) => mem.writeU32(va, v >>> 0),
		writeBytes: (va, data) => mem.writeBytes(va, data),
		readUtf16: (va) => readUtf16Le64(mem, va),
		writeUtf16: (va, text, maxChars) => writeUtf16Le64(mem, va, text, maxChars),
	};
}

function makeAccessFromHle64(ctx: Hle64CallContext): UnifiedGuestAccess {
	const mem = ctx.mem;
	return {
		is64: true,
		readArgU32: (i) => ctx.readArg32(i),
		readArgI32: (i) => {
			const v = ctx.readArg32(i);
			return v === null ? null : v | 0;
		},
		readArgPtr: (i) => ctx.readArg(i),
		readArgU64: (i) => ctx.readArg(i),
		readU16: (va) => mem.readU16(va),
		readU32: (va) => mem.readU32(va),
		readI32: (va) => {
			const v = mem.readU32(va);
			return v === null ? null : v | 0;
		},
		readBytes: (va, len) => mem.readBytes(va, len),
		writeU32: (va, v) => mem.writeU32(va, v >>> 0),
		writeBytes: (va, data) => mem.writeBytes(va, data),
		readUtf16: (va) => readUtf16Le64(mem, va),
		writeUtf16: (va, text, maxChars) => writeUtf16Le64(mem, va, text, maxChars),
	};
}

function normalizeHandle(h: number | bigint): bigint {
	return (typeof h === 'bigint' ? h : BigInt(h >>> 0)) & MASK64;
}

function normalizeModule(name: string): string {
	const trimmed = name.trim().toLowerCase();
	return trimmed.endsWith('.dll') ? trimmed : `${trimmed}.dll`;
}

function readWin32Rect(access: UnifiedGuestAccess, va: bigint): HotUiRect | null {
	if (va === 0n) return null;
	const raw = access.readBytes(va, 16);
	if (!raw || raw.byteLength < 16) return null;
	const dv = new DataView(raw.buffer, raw.byteOffset, 16);
	const left = dv.getInt32(0, true);
	const top = dv.getInt32(4, true);
	const right = dv.getInt32(8, true);
	const bottom = dv.getInt32(12, true);
	return {
		x: left,
		y: top,
		w: Math.max(0, right - left),
		h: Math.max(0, bottom - top),
	};
}

interface InternalDispatchOutcome {
	readonly handled: boolean;
	readonly returnValue: bigint;
	readonly wasmHit: boolean;
	readonly stdcallArgDwords: number;
}

const DECLINED = (stdcallArgDwords = 0): InternalDispatchOutcome => ({
	handled: false,
	returnValue: 0n,
	wasmHit: false,
	stdcallArgDwords,
});

// ---------------------------------------------------------------------------
// UiShellRustHle: Unified 32-bit and 64-bit live Rust WASM HLE dispatcher
// ---------------------------------------------------------------------------

export class UiShellRustHle {
	readonly defaultDpi: number;
	readonly defaultThemeEra: HotThemeEraCode | number;
	readonly defaultThemeClass: string;

	private readonly themes = new Map<bigint, UiShellThemeBinding>();
	private readonly surfaces = new Map<bigint, UiShellDcSurface>();
	private readonly listViews = new Map<bigint, UiShellListViewBinding>();

	private readonly telemetry: UiShellRustHleTelemetry = {
		getSystemMetricsCalls: 0,
		getSystemMetricsForDpiCalls: 0,
		strCmpLogicalCalls: 0,
		pathMatchSpecCalls: 0,
		strFormatByteSizeCalls: 0,
		drawThemeBackgroundCalls: 0,
		drawThemeBackgroundExCalls: 0,
		bitBltCalls: 0,
		alphaBlendCalls: 0,
		gradientFillCalls: 0,
		listViewHitTestCalls: 0,
		rustWasmHits: 0,
		jsFallbacks: 0,
		declines: 0,
		dispatch32Calls: 0,
		dispatch64Calls: 0,
		perApi: {},
	};

	constructor(options: UiShellRustHleOptions = {}) {
		this.defaultDpi = (options.defaultDpi ?? 96) >>> 0;
		this.defaultThemeEra = options.defaultThemeEra ?? HOT_THEME_ERA.Win7Aero;
		this.defaultThemeClass = options.defaultThemeClass ?? 'BUTTON';
	}

	registerTheme(hTheme: number | bigint, binding: UiShellThemeBinding): void {
		this.themes.set(normalizeHandle(hTheme), binding);
	}

	unregisterTheme(hTheme: number | bigint): void {
		this.themes.delete(normalizeHandle(hTheme));
	}

	registerSurface(hdc: number | bigint, surface: UiShellDcSurface): void {
		this.surfaces.set(normalizeHandle(hdc), surface);
	}

	unregisterSurface(hdc: number | bigint): void {
		this.surfaces.delete(normalizeHandle(hdc));
	}

	registerListView(hwnd: number | bigint, binding: UiShellListViewBinding): void {
		this.listViews.set(normalizeHandle(hwnd), binding);
	}

	unregisterListView(hwnd: number | bigint): void {
		this.listViews.delete(normalizeHandle(hwnd));
	}

	getTelemetry(): UiShellRustHleTelemetry {
		return {
			...this.telemetry,
			perApi: { ...this.telemetry.perApi },
		};
	}

	resetTelemetry(): void {
		this.telemetry.getSystemMetricsCalls = 0;
		this.telemetry.getSystemMetricsForDpiCalls = 0;
		this.telemetry.strCmpLogicalCalls = 0;
		this.telemetry.pathMatchSpecCalls = 0;
		this.telemetry.strFormatByteSizeCalls = 0;
		this.telemetry.drawThemeBackgroundCalls = 0;
		this.telemetry.drawThemeBackgroundExCalls = 0;
		this.telemetry.bitBltCalls = 0;
		this.telemetry.alphaBlendCalls = 0;
		this.telemetry.gradientFillCalls = 0;
		this.telemetry.listViewHitTestCalls = 0;
		this.telemetry.rustWasmHits = 0;
		this.telemetry.jsFallbacks = 0;
		this.telemetry.declines = 0;
		this.telemetry.dispatch32Calls = 0;
		this.telemetry.dispatch64Calls = 0;
		this.telemetry.perApi = {};
	}

	/**
	 * Dispatches a 32-bit x86 stdcall guest API call.
	 * On success, writes EAX, pops the return address + stdcall arguments from ESP, and sets EIP.
	 */
	dispatch32(
		moduleName: string,
		exportName: string,
		call: UiShellCall32,
	): UiShellDispatch32Result {
		this.telemetry.dispatch32Calls += 1;
		const access = makeAccessFrom32(call);
		const outcome = this.dispatchUnified(moduleName, exportName, access);
		if (!outcome.handled) {
			this.telemetry.declines += 1;
			return { action: 'decline', returnValue: 0, wasmHit: false };
		}
		const ret32 = Number(outcome.returnValue & 0xffffffffn) >>> 0;
		const esp = call.cpu.reg32(REG32_ESP);
		const retIp = call.mem.readU32(esp);
		call.cpu.setReg32(REG32_EAX, ret32);
		call.cpu.setReg32(REG32_ESP, (esp + 4 + outcome.stdcallArgDwords * 4) >>> 0);
		call.cpu.setIp32(retIp);
		return {
			action: 'return',
			returnValue: ret32,
			wasmHit: outcome.wasmHit,
		};
	}

	/**
	 * Adapter for src/dos/explorerHlePatches.ts / GuestTrapManager 32-bit handlers.
	 */
	dispatchGuestHle32(
		moduleName: string,
		exportName: string,
		ctx: GuestHleCallContext,
	): GuestHleResult {
		this.telemetry.dispatch32Calls += 1;
		const access = makeAccessFromGuestHle32(ctx);
		const outcome = this.dispatchUnified(moduleName, exportName, access);
		if (!outcome.handled) {
			this.telemetry.declines += 1;
			return 'decline';
		}
		ctx.ret(Number(outcome.returnValue & 0xffffffffn) >>> 0);
		return 'return';
	}

	/**
	 * Dispatches a 64-bit Microsoft x64 ABI guest API call.
	 * On success, writes RAX, pops return RIP from [RSP], advances RSP by 8, and sets RIP.
	 */
	dispatch64(
		moduleName: string,
		exportName: string,
		call: UiShellCall64,
	): UiShellDispatch64Result {
		this.telemetry.dispatch64Calls += 1;
		const access = makeAccessFrom64(call);
		const outcome = this.dispatchUnified(moduleName, exportName, access);
		if (!outcome.handled) {
			this.telemetry.declines += 1;
			return { action: { kind: 'decline' }, returnValue: 0n, wasmHit: false };
		}
		const rsp = call.cpu.getReg(REG64_RSP);
		const retRip = call.mem.readU64(rsp);
		if (retRip === null) {
			this.telemetry.declines += 1;
			return { action: { kind: 'decline' }, returnValue: 0n, wasmHit: false };
		}
		const retVal = outcome.returnValue & MASK64;
		call.cpu.setReg(REG64_RAX, retVal);
		call.cpu.setReg(REG64_RSP, (rsp + 8n) & MASK64);
		call.cpu.setRip(retRip);
		return {
			action: { kind: 'return', value: retVal },
			returnValue: retVal,
			wasmHit: outcome.wasmHit,
		};
	}

	/**
	 * Adapter for src/dos/guestKernelHle64.ts Hle64Handler callbacks.
	 */
	dispatchGuestHle64(
		moduleName: string,
		exportName: string,
		ctx: Hle64CallContext,
	): Hle64Action {
		this.telemetry.dispatch64Calls += 1;
		const access = makeAccessFromHle64(ctx);
		const outcome = this.dispatchUnified(moduleName, exportName, access);
		if (!outcome.handled) {
			this.telemetry.declines += 1;
			return { kind: 'decline' };
		}
		return { kind: 'return', value: outcome.returnValue & MASK64 };
	}

	private bumpApi(key: string): void {
		this.telemetry.perApi[key] = (this.telemetry.perApi[key] ?? 0) + 1;
	}

	private readSurfacePixels(
		access: UnifiedGuestAccess,
		surface: UiShellDcSurface,
	): { rgba: Uint8Array; fromGuest: boolean; guestAddr: bigint } | null {
		const byteLen = (surface.width >>> 0) * (surface.height >>> 0) * 4;
		if (byteLen === 0 || byteLen > MAX_SURFACE_BYTES) return null;
		if (surface.pixels) {
			if (surface.pixels.byteLength < byteLen) return null;
			return { rgba: surface.pixels, fromGuest: false, guestAddr: 0n };
		}
		if (surface.guestAddr !== undefined) {
			const va = normalizeHandle(surface.guestAddr);
			if (va === 0n) return null;
			const buf = access.readBytes(va, byteLen);
			if (!buf || buf.byteLength < byteLen) return null;
			return { rgba: buf, fromGuest: true, guestAddr: va };
		}
		return null;
	}

	private writeSurfacePixels(
		access: UnifiedGuestAccess,
		loaded: { rgba: Uint8Array; fromGuest: boolean; guestAddr: bigint },
	): boolean {
		if (!loaded.fromGuest) return true;
		return access.writeBytes(loaded.guestAddr, loaded.rgba);
	}

	private dispatchUnified(
		moduleName: string,
		exportName: string,
		access: UnifiedGuestAccess,
	): InternalDispatchOutcome {
		const mod = normalizeModule(moduleName);
		const exp = exportName.trim();

		if (mod === 'user32.dll') {
			if (exp === 'GetSystemMetrics') {
				return this.handleGetSystemMetrics(access, false);
			}
			if (exp === 'GetSystemMetricsForDpi') {
				return this.handleGetSystemMetrics(access, true);
			}
			if (exp === 'SendMessageW' || exp === 'SendMessageA') {
				return this.handleSendMessageListView(access);
			}
			return DECLINED();
		}

		if (mod === 'shlwapi.dll') {
			if (exp === 'StrCmpLogicalW') {
				return this.handleStrCmpLogicalW(access);
			}
			if (exp === 'PathMatchSpecW') {
				return this.handlePathMatchSpecW(access);
			}
			if (exp === 'StrFormatByteSizeW') {
				return this.handleStrFormatByteSizeW(access);
			}
			return DECLINED();
		}

		if (mod === 'uxtheme.dll') {
			if (exp === 'DrawThemeBackground') {
				return this.handleDrawThemeBackground(access, false);
			}
			if (exp === 'DrawThemeBackgroundEx') {
				return this.handleDrawThemeBackground(access, true);
			}
			return DECLINED();
		}

		if (mod === 'gdi32.dll') {
			if (exp === 'BitBlt') {
				return this.handleBitBlt(access);
			}
			return DECLINED();
		}

		if (mod === 'msimg32.dll') {
			if (exp === 'AlphaBlend') {
				return this.handleAlphaBlend(access);
			}
			if (exp === 'GradientFill') {
				return this.handleGradientFill(access);
			}
			if (exp === 'BitBlt') {
				return this.handleBitBlt(access);
			}
			return DECLINED();
		}

		if (mod === 'comctl32.dll') {
			if (
				exp === 'ListView_HitTest' ||
				exp === 'ListView_SubItemHitTest' ||
				exp === 'LVM_HITTEST' ||
				exp === 'LVM_SUBITEMHITTEST'
			) {
				return this.handleListViewHitTestDirect(access);
			}
			return DECLINED();
		}

		return DECLINED();
	}

	// -----------------------------------------------------------------------
	// user32.dll: GetSystemMetrics / GetSystemMetricsForDpi
	// -----------------------------------------------------------------------

	private handleGetSystemMetrics(
		access: UnifiedGuestAccess,
		withDpi: boolean,
	): InternalDispatchOutcome {
		const argCount = withDpi ? 2 : 1;
		const index = access.readArgI32(0);
		if (index === null) return DECLINED(argCount);
		const dpi = withDpi ? access.readArgU32(1) : this.defaultDpi;
		if (dpi === null || dpi === 0) return DECLINED(argCount);

		const metric = hotUser32SystemMetricsDpi(index, dpi);
		if (metric === null) return DECLINED(argCount);

		if (withDpi) {
			this.telemetry.getSystemMetricsForDpiCalls += 1;
			this.bumpApi('user32.dll!GetSystemMetricsForDpi');
		} else {
			this.telemetry.getSystemMetricsCalls += 1;
			this.bumpApi('user32.dll!GetSystemMetrics');
		}
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: BigInt.asUintN(64, BigInt(metric | 0)),
			wasmHit: true,
			stdcallArgDwords: argCount,
		};
	}

	// -----------------------------------------------------------------------
	// shlwapi.dll: StrCmpLogicalW / PathMatchSpecW / StrFormatByteSizeW
	// -----------------------------------------------------------------------

	private handleStrCmpLogicalW(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const p1 = access.readArgPtr(0);
		const p2 = access.readArgPtr(1);
		if (p1 === null || p2 === null) return DECLINED(2);
		const s1 = p1 === 0n ? '' : access.readUtf16(p1);
		const s2 = p2 === 0n ? '' : access.readUtf16(p2);
		if (s1 === null || s2 === null) return DECLINED(2);

		const ex = getVibeHotExports();
		const usedWasm = Boolean(ex && ex.hot_shell_str_cmp_logical);
		const rc = hotShellStrCmpLogical(s1, s2) | 0;

		this.telemetry.strCmpLogicalCalls += 1;
		this.bumpApi('shlwapi.dll!StrCmpLogicalW');
		if (usedWasm) this.telemetry.rustWasmHits += 1;
		else this.telemetry.jsFallbacks += 1;

		return {
			handled: true,
			returnValue: BigInt.asUintN(64, BigInt(rc)),
			wasmHit: usedWasm,
			stdcallArgDwords: 2,
		};
	}

	private handlePathMatchSpecW(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const pFile = access.readArgPtr(0);
		const pSpec = access.readArgPtr(1);
		if (pFile === null || pSpec === null) return DECLINED(2);
		if (pFile === 0n || pSpec === 0n) {
			this.telemetry.pathMatchSpecCalls += 1;
			this.bumpApi('shlwapi.dll!PathMatchSpecW');
			return { handled: true, returnValue: 0n, wasmHit: false, stdcallArgDwords: 2 };
		}
		const file = access.readUtf16(pFile);
		const spec = access.readUtf16(pSpec);
		if (file === null || spec === null) return DECLINED(2);

		const ex = getVibeHotExports();
		const usedWasm = Boolean(ex && ex.hot_shell_path_match_spec);
		const matched = hotShellPathMatchSpec(file, spec);

		this.telemetry.pathMatchSpecCalls += 1;
		this.bumpApi('shlwapi.dll!PathMatchSpecW');
		if (usedWasm) this.telemetry.rustWasmHits += 1;
		else this.telemetry.jsFallbacks += 1;

		return {
			handled: true,
			returnValue: matched ? 1n : 0n,
			wasmHit: usedWasm,
			stdcallArgDwords: 2,
		};
	}

	private handleStrFormatByteSizeW(access: UnifiedGuestAccess): InternalDispatchOutcome {
		// x86 stdcall: [qdw_lo, qdw_hi, pszBuf, cchBuf] -> 4 dwords
		// x64 ms64:    [RCX=qdw, RDX=pszBuf, R8=cchBuf]
		const qdw = access.readArgU64(0);
		const pszBuf = access.is64 ? access.readArgPtr(1) : access.readArgPtr(2);
		const cchBuf = access.is64 ? access.readArgU32(2) : access.readArgU32(3);
		if (qdw === null || pszBuf === null || cchBuf === null) return DECLINED(4);

		const ex = getVibeHotExports();
		const usedWasm = Boolean(ex && ex.hot_shell_format_byte_size && ex.hot_result_ptr);
		const formatted = hotShellFormatByteSize(qdw);

		this.telemetry.strFormatByteSizeCalls += 1;
		this.bumpApi('shlwapi.dll!StrFormatByteSizeW');
		if (usedWasm) this.telemetry.rustWasmHits += 1;
		else this.telemetry.jsFallbacks += 1;

		if (pszBuf === 0n || cchBuf === 0) {
			return {
				handled: true,
				returnValue: 0n,
				wasmHit: usedWasm,
				stdcallArgDwords: 4,
			};
		}
		if (!access.writeUtf16(pszBuf, formatted, cchBuf)) {
			return DECLINED(4);
		}
		return {
			handled: true,
			returnValue: pszBuf,
			wasmHit: usedWasm,
			stdcallArgDwords: 4,
		};
	}

	// -----------------------------------------------------------------------
	// uxtheme.dll: DrawThemeBackground / DrawThemeBackgroundEx
	// -----------------------------------------------------------------------

	private handleDrawThemeBackground(
		access: UnifiedGuestAccess,
		isEx: boolean,
	): InternalDispatchOutcome {
		const hTheme = access.readArgPtr(0);
		const hdc = access.readArgPtr(1);
		const partId = access.readArgI32(2);
		const stateId = access.readArgI32(3);
		const pRect = access.readArgPtr(4);
		const pSixth = access.readArgPtr(5);
		if (
			hTheme === null ||
			hdc === null ||
			partId === null ||
			stateId === null ||
			pRect === null ||
			pSixth === null
		) {
			return DECLINED(6);
		}

		const surface = this.surfaces.get(hdc);
		if (!surface) return DECLINED(6);

		if (pRect === 0n) {
			return {
				handled: true,
				returnValue: BigInt(UI_E_INVALIDARG),
				wasmHit: false,
				stdcallArgDwords: 6,
			};
		}
		const dest = readWin32Rect(access, pRect);
		if (!dest) return DECLINED(6);

		let clip: HotUiRect | null = null;
		if (pSixth !== 0n) {
			if (isEx) {
				const dwFlags = access.readU32((pSixth + 4n) & MASK64);
				if (dwFlags === null) return DECLINED(6);
				if ((dwFlags & DTBG_CLIPRECT) !== 0) {
					clip = readWin32Rect(access, (pSixth + 8n) & MASK64);
					if (!clip) return DECLINED(6);
				}
			} else {
				clip = readWin32Rect(access, pSixth);
				if (!clip) return DECLINED(6);
			}
		}

		const loaded = this.readSurfacePixels(access, surface);
		if (!loaded) return DECLINED(6);

		const theme = this.themes.get(hTheme);
		const ok = hotUxthemeDrawBg(loaded.rgba, {
			era: theme ? theme.era : this.defaultThemeEra,
			classList: theme ? theme.classList : this.defaultThemeClass,
			partId,
			stateId,
			surfaceWidth: surface.width,
			surfaceHeight: surface.height,
			dest,
			clip,
		});
		if (!ok) return DECLINED(6);
		if (!this.writeSurfacePixels(access, loaded)) return DECLINED(6);

		if (isEx) {
			this.telemetry.drawThemeBackgroundExCalls += 1;
			this.bumpApi('uxtheme.dll!DrawThemeBackgroundEx');
		} else {
			this.telemetry.drawThemeBackgroundCalls += 1;
			this.bumpApi('uxtheme.dll!DrawThemeBackground');
		}
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: BigInt(UI_S_OK),
			wasmHit: true,
			stdcallArgDwords: 6,
		};
	}

	// -----------------------------------------------------------------------
	// gdi32.dll: BitBlt
	// -----------------------------------------------------------------------

	private handleBitBlt(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const hdcDst = access.readArgPtr(0);
		const dstX = access.readArgI32(1);
		const dstY = access.readArgI32(2);
		const width = access.readArgI32(3);
		const height = access.readArgI32(4);
		const hdcSrc = access.readArgPtr(5);
		const srcX = access.readArgI32(6);
		const srcY = access.readArgI32(7);
		const rop = access.readArgU32(8);
		if (
			hdcDst === null ||
			dstX === null ||
			dstY === null ||
			width === null ||
			height === null ||
			hdcSrc === null ||
			srcX === null ||
			srcY === null ||
			rop === null
		) {
			return DECLINED(9);
		}

		const dstSurface = this.surfaces.get(hdcDst);
		if (!dstSurface) return DECLINED(9);
		const dstLoaded = this.readSurfacePixels(access, dstSurface);
		if (!dstLoaded) return DECLINED(9);

		let srcRgba: Uint8Array | null = null;
		let srcWidth: number | undefined;
		let srcHeight: number | undefined;
		if (hdcSrc !== 0n) {
			if (hdcSrc === hdcDst) {
				srcRgba = dstLoaded.rgba;
				srcWidth = dstSurface.width;
				srcHeight = dstSurface.height;
			} else {
				const srcSurface = this.surfaces.get(hdcSrc);
				if (!srcSurface) return DECLINED(9);
				const srcLoaded = this.readSurfacePixels(access, srcSurface);
				if (!srcLoaded) return DECLINED(9);
				srcRgba = srcLoaded.rgba;
				srcWidth = srcSurface.width;
				srcHeight = srcSurface.height;
			}
		}

		const ok = hotGdiBitBlt(dstLoaded.rgba, {
			dstWidth: dstSurface.width,
			dstHeight: dstSurface.height,
			dstX,
			dstY,
			width,
			height,
			src: srcRgba,
			srcWidth,
			srcHeight,
			srcX,
			srcY,
			rop,
			patternRgba: dstSurface.patternRgba,
		});
		if (!ok) return DECLINED(9);
		if (!this.writeSurfacePixels(access, dstLoaded)) return DECLINED(9);

		this.telemetry.bitBltCalls += 1;
		this.bumpApi('gdi32.dll!BitBlt');
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: 1n,
			wasmHit: true,
			stdcallArgDwords: 9,
		};
	}

	// -----------------------------------------------------------------------
	// msimg32.dll: AlphaBlend
	// -----------------------------------------------------------------------

	private handleAlphaBlend(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const hdcDst = access.readArgPtr(0);
		const dstX = access.readArgI32(1);
		const dstY = access.readArgI32(2);
		const dstRectW = access.readArgI32(3);
		const dstRectH = access.readArgI32(4);
		const hdcSrc = access.readArgPtr(5);
		const srcX = access.readArgI32(6);
		const srcY = access.readArgI32(7);
		const srcRectW = access.readArgI32(8);
		const srcRectH = access.readArgI32(9);
		const blendFunc = access.readArgU32(10);
		if (
			hdcDst === null ||
			dstX === null ||
			dstY === null ||
			dstRectW === null ||
			dstRectH === null ||
			hdcSrc === null ||
			srcX === null ||
			srcY === null ||
			srcRectW === null ||
			srcRectH === null ||
			blendFunc === null
		) {
			return DECLINED(11);
		}

		const dstSurface = this.surfaces.get(hdcDst);
		const srcSurface = this.surfaces.get(hdcSrc);
		if (!dstSurface || !srcSurface) return DECLINED(11);

		const dstLoaded = this.readSurfacePixels(access, dstSurface);
		if (!dstLoaded) return DECLINED(11);
		const srcRgba =
			hdcSrc === hdcDst
				? dstLoaded.rgba
				: (this.readSurfacePixels(access, srcSurface)?.rgba ?? null);
		if (!srcRgba) return DECLINED(11);

		const sourceConstantAlpha = (blendFunc >>> 16) & 0xff;
		const useSrcAlpha = (((blendFunc >>> 24) & 0xff) & AC_SRC_ALPHA) !== 0;

		const ok = hotGdi32AlphaBlend(dstLoaded.rgba, srcRgba, {
			dstWidth: dstSurface.width,
			dstHeight: dstSurface.height,
			dstX,
			dstY,
			dstRectW,
			dstRectH,
			srcWidth: srcSurface.width,
			srcHeight: srcSurface.height,
			srcX,
			srcY,
			srcRectW,
			srcRectH,
			sourceConstantAlpha,
			useSrcAlpha,
		});
		if (!ok) return DECLINED(11);
		if (!this.writeSurfacePixels(access, dstLoaded)) return DECLINED(11);

		this.telemetry.alphaBlendCalls += 1;
		this.bumpApi('msimg32.dll!AlphaBlend');
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: 1n,
			wasmHit: true,
			stdcallArgDwords: 11,
		};
	}

	// -----------------------------------------------------------------------
	// msimg32.dll: GradientFill
	// -----------------------------------------------------------------------

	private handleGradientFill(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const hdc = access.readArgPtr(0);
		const pVertex = access.readArgPtr(1);
		const nVertex = access.readArgU32(2);
		const pMesh = access.readArgPtr(3);
		const nMesh = access.readArgU32(4);
		const ulMode = access.readArgU32(5);
		if (
			hdc === null ||
			pVertex === null ||
			nVertex === null ||
			pMesh === null ||
			nMesh === null ||
			ulMode === null
		) {
			return DECLINED(6);
		}
		if (
			pVertex === 0n ||
			pMesh === 0n ||
			nVertex === 0 ||
			nMesh === 0 ||
			nVertex > MAX_GRADIENT_ITEMS ||
			nMesh > MAX_GRADIENT_ITEMS
		) {
			return DECLINED(6);
		}

		const surface = this.surfaces.get(hdc);
		if (!surface) return DECLINED(6);
		const loaded = this.readSurfacePixels(access, surface);
		if (!loaded) return DECLINED(6);

		const vBytes = access.readBytes(pVertex, nVertex * 16);
		if (!vBytes || vBytes.byteLength < nVertex * 16) return DECLINED(6);
		const vView = new DataView(vBytes.buffer, vBytes.byteOffset, vBytes.byteLength);
		const vertices: HotTriVertex[] = [];
		for (let i = 0; i < nVertex; i++) {
			const off = i * 16;
			vertices.push({
				x: vView.getInt32(off, true),
				y: vView.getInt32(off + 4, true),
				red: vView.getUint16(off + 8, true),
				green: vView.getUint16(off + 10, true),
				blue: vView.getUint16(off + 12, true),
				alpha: vView.getUint16(off + 14, true),
			});
		}

		const isTriangle = ulMode === HOT_GRADIENT_FILL.Triangle;
		const meshItemSize = isTriangle ? 12 : 8;
		const mBytes = access.readBytes(pMesh, nMesh * meshItemSize);
		if (!mBytes || mBytes.byteLength < nMesh * meshItemSize) return DECLINED(6);
		const mView = new DataView(mBytes.buffer, mBytes.byteOffset, mBytes.byteLength);

		let ok: boolean;
		if (isTriangle) {
			const tris: HotGradientTriangle[] = [];
			for (let i = 0; i < nMesh; i++) {
				const off = i * 12;
				tris.push({
					vertex1: mView.getUint32(off, true),
					vertex2: mView.getUint32(off + 4, true),
					vertex3: mView.getUint32(off + 8, true),
				});
			}
			ok = hotGdiGradientFill(
				loaded.rgba,
				surface.width,
				surface.height,
				vertices,
				tris,
				ulMode,
			);
		} else {
			const rects: HotGradientRect[] = [];
			for (let i = 0; i < nMesh; i++) {
				const off = i * 8;
				rects.push({
					upperLeft: mView.getUint32(off, true),
					lowerRight: mView.getUint32(off + 4, true),
				});
			}
			ok = hotGdiGradientFill(
				loaded.rgba,
				surface.width,
				surface.height,
				vertices,
				rects,
				ulMode,
			);
		}

		if (!ok) return DECLINED(6);
		if (!this.writeSurfacePixels(access, loaded)) return DECLINED(6);

		this.telemetry.gradientFillCalls += 1;
		this.bumpApi('msimg32.dll!GradientFill');
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: 1n,
			wasmHit: true,
			stdcallArgDwords: 6,
		};
	}

	// -----------------------------------------------------------------------
	// comctl32.dll: ListView_HitTest / LVM_HITTEST / LVM_SUBITEMHITTEST
	// -----------------------------------------------------------------------

	private handleListViewHitTestDirect(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const hwnd = access.readArgPtr(0);
		const pInfo = access.readArgPtr(1);
		if (hwnd === null || pInfo === null) return DECLINED(2);
		return this.executeListViewHitTest(access, hwnd, pInfo, 2);
	}

	private handleSendMessageListView(access: UnifiedGuestAccess): InternalDispatchOutcome {
		const hwnd = access.readArgPtr(0);
		const msg = access.readArgU32(1);
		const lParam = access.readArgPtr(3);
		if (hwnd === null || msg === null || lParam === null) return DECLINED(4);
		if (msg !== LVM_HITTEST && msg !== LVM_SUBITEMHITTEST) return DECLINED(4);
		return this.executeListViewHitTest(access, hwnd, lParam, 4);
	}

	private executeListViewHitTest(
		access: UnifiedGuestAccess,
		hwnd: bigint,
		pInfo: bigint,
		stdcallArgDwords: number,
	): InternalDispatchOutcome {
		if (pInfo === 0n) return DECLINED(stdcallArgDwords);
		const lv = this.listViews.get(hwnd);
		if (!lv) return DECLINED(stdcallArgDwords);

		const x = access.readI32(pInfo);
		const y = access.readI32((pInfo + 4n) & MASK64);
		if (x === null || y === null) return DECLINED(stdcallArgDwords);

		const res = hotComctlListViewHitTest({
			view: lv.view,
			clientWidth: lv.clientWidth,
			clientHeight: lv.clientHeight,
			itemCount: lv.itemCount,
			rowHeight: lv.rowHeight,
			headerHeight: lv.headerHeight,
			scrollX: lv.scrollX,
			scrollY: lv.scrollY,
			columnWidths: lv.columnWidths,
			x,
			y,
		});
		if (!res) return DECLINED(stdcallArgDwords);

		// LVHITTESTINFO: pt.x (+0), pt.y (+4), flags (+8), iItem (+12), iSubItem (+16)
		if (
			!access.writeU32((pInfo + 8n) & MASK64, res.flags >>> 0) ||
			!access.writeU32((pInfo + 12n) & MASK64, res.item >>> 0) ||
			!access.writeU32((pInfo + 16n) & MASK64, res.subItem >>> 0)
		) {
			return DECLINED(stdcallArgDwords);
		}

		this.telemetry.listViewHitTestCalls += 1;
		this.bumpApi('comctl32.dll!ListView_HitTest');
		this.telemetry.rustWasmHits += 1;
		return {
			handled: true,
			returnValue: BigInt.asUintN(64, BigInt(res.item | 0)),
			wasmHit: true,
			stdcallArgDwords,
		};
	}
}
