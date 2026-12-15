// Explorer.exe Win32 DLL & ordinal HLE pack.
// Covers shlwapi.dll (including StopWatch* #241..#254 and shell ordinals),
// browseui.dll, shdocvw.dll, shell32.dll ordinals, uxtheme.dll ordinals,
// themeui.dll, dwmapi.dll ordinals, explorerframe.dll, slc.dll, shcore.dll,
// propsys.dll, twinapi.appcore.dll / twinapi.dll, netapi32.dll, powrprof.dll,
// wtsapi32.dll, winsta.dll, winbrand.dll, dui70.dll, and Win10 WinRT / path
// helper forwarders imported by Windows XP, Windows 7, and Windows 10 explorer.exe.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { NtRegistry } from '../registry';
import { RegValueType, type RegValue } from '../types';

export type ExplorerReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ExplorerReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

const S_OK = 0x0000_0000;
const S_FALSE = 0x0000_0001;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const REGDB_E_CLASSNOTREG = 0x8004_0154;

const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_MORE_DATA = 234;

const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const HKEY_USERS = 0x8000_0003;
const HKEY_CURRENT_CONFIG = 0x8000_0005;

const PLATFORM_INTEGRATED = 2;
const DRIVE_FIXED = 3;

interface ExplorerProcessState {
	globalCounters: Map<number, number>;
	nextWorkerHwnd: number;
	nextChangeNotifyId: number;
	nextHStringId: number;
	hstringTable: Map<number, { text: string; bufAddr: number; owned: boolean }>;
	currentThreadRefPtr: number;
	nextDwmSyntheticHandle: number;
	nextInteractionCtxHandle: number;
	nextPowerNotifyHandle: number;
	nextWnfSubHandle: number;
	shRegValues: Map<string, { type: number; data: Uint8Array }>;
	nextShRegHandle: number;
	shRegHandles: Map<number, string>;
	registry: NtRegistry | null;
	externalHkeyResolver: ((hkey: number) => string | null) | null;
}

let processStateByMem = new WeakMap<GuestMemory, ExplorerProcessState>();

function getExplorerState(mem: GuestMemory): ExplorerProcessState {
	let st = processStateByMem.get(mem);
	if (!st) {
		st = {
			globalCounters: new Map<number, number>(),
			nextWorkerHwnd: 0x0003_8000,
			nextChangeNotifyId: 1,
			nextHStringId: 0x5000_0001,
			hstringTable: new Map<number, { text: string; bufAddr: number; owned: boolean }>(),
			currentThreadRefPtr: 0,
			nextDwmSyntheticHandle: 0x0007_1000,
			nextInteractionCtxHandle: 0x0007_4000,
			nextPowerNotifyHandle: 0x0007_8000,
			nextWnfSubHandle: 0x0007_c000,
			shRegValues: new Map<string, { type: number; data: Uint8Array }>(),
			nextShRegHandle: 0x6100_0004,
			shRegHandles: new Map<number, string>(),
			registry: null,
			externalHkeyResolver: null,
		};
		processStateByMem.set(mem, st);
	}
	return st;
}

export function setExplorerRegistry(
	mem: GuestMemory,
	registry: NtRegistry,
	externalHkeyResolver?: (hkey: number) => string | null,
): void {
	const st = getExplorerState(mem);
	st.registry = registry;
	st.externalHkeyResolver = externalHkeyResolver ?? null;
}

function getExplorerRegistry(mem: GuestMemory): NtRegistry {
	const st = getExplorerState(mem);
	if (!st.registry) {
		st.registry = new NtRegistry();
	}
	return st.registry;
}

function resolveExplorerHkeyPrefix(mem: GuestMemory, hKeyRaw: number): string | null {
	const hKey = hKeyRaw >>> 0;
	switch (hKey) {
		case HKEY_CLASSES_ROOT:
			return 'HKCR';
		case HKEY_CURRENT_USER:
			return 'HKCU';
		case HKEY_LOCAL_MACHINE:
			return 'HKLM';
		case HKEY_USERS:
			return 'HKU';
		case HKEY_CURRENT_CONFIG:
			return 'HKLM\\System\\CurrentControlSet\\Hardware Profiles\\Current';
		default: {
			const st = getExplorerState(mem);
			const own = st.shRegHandles.get(hKey);
			if (own) return own;
			if (st.externalHkeyResolver) {
				const ext = st.externalHkeyResolver(hKey);
				if (ext) return ext;
			}
			return null;
		}
	}
}

function encodeExplorerRegValue(val: RegValue, isWide: boolean): Uint8Array {
	if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
		const str = typeof val.data === 'string' ? val.data : '';
		if (isWide) {
			const buf = new Uint8Array((str.length + 1) * 2);
			const dv = new DataView(buf.buffer);
			for (let i = 0; i < str.length; i++) dv.setUint16(i * 2, str.charCodeAt(i), true);
			return buf;
		}
		const buf = new Uint8Array(str.length + 1);
		for (let i = 0; i < str.length; i++) buf[i] = str.charCodeAt(i) & 0xff;
		buf[str.length] = 0;
		return buf;
	}
	if (val.type === RegValueType.REG_MULTI_SZ) {
		const items = Array.isArray(val.data) ? val.data : [];
		const joined = items.length === 0 ? '\0' : `${items.join('\0')}\0\0`;
		if (isWide) {
			const buf = new Uint8Array(joined.length * 2);
			const dv = new DataView(buf.buffer);
			for (let i = 0; i < joined.length; i++) dv.setUint16(i * 2, joined.charCodeAt(i), true);
			return buf;
		}
		const buf = new Uint8Array(joined.length);
		for (let i = 0; i < joined.length; i++) buf[i] = joined.charCodeAt(i) & 0xff;
		return buf;
	}
	if (val.type === RegValueType.REG_DWORD) {
		const buf = new Uint8Array(4);
		new DataView(buf.buffer).setUint32(0, Number(val.data) >>> 0, true);
		return buf;
	}
	if (val.type === RegValueType.REG_QWORD) {
		const buf = new Uint8Array(8);
		const v = typeof val.data === 'bigint' ? val.data : BigInt(Number(val.data) || 0);
		new DataView(buf.buffer).setBigUint64(0, BigInt.asUintN(64, v), true);
		return buf;
	}
	if (val.type === RegValueType.REG_BINARY || val.type === RegValueType.REG_NONE) {
		return val.data instanceof Uint8Array ? val.data : new Uint8Array(0);
	}
	return new Uint8Array(0);
}

function explorerRegOpenKey(
	mem: GuestMemory,
	hKey: number,
	lpSubKey: number,
	phkResult: number,
	isWide: boolean,
	isEx: boolean,
): number {
	if (phkResult === 0 || !mem.isMapped(phkResult, 4)) {
		return ERROR_INVALID_PARAMETER;
	}
	if (isEx) mem.writeU32(phkResult, 0);
	const basePath = resolveExplorerHkeyPrefix(mem, hKey);
	if (!basePath) {
		return ERROR_INVALID_HANDLE;
	}
	let subKey = lpSubKey !== 0 ? (isWide ? mem.readWString(lpSubKey) : mem.readCString(lpSubKey)) : '';
	if (!isEx && !subKey) {
		mem.writeU32(phkResult, hKey >>> 0);
		return ERROR_SUCCESS;
	}
	if ((hKey >>> 0) === HKEY_CLASSES_ROOT && subKey.startsWith('\\')) {
		subKey = subKey.slice(1);
	}
	const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
	const reg = getExplorerRegistry(mem);
	if (!reg.hasKey(fullPath)) {
		if (!isEx) mem.writeU32(phkResult, 0);
		return ERROR_FILE_NOT_FOUND;
	}
	const st = getExplorerState(mem);
	const handle = st.nextShRegHandle >>> 0;
	st.nextShRegHandle = (st.nextShRegHandle + 4) >>> 0;
	st.shRegHandles.set(handle, fullPath);
	mem.writeU32(phkResult, handle);
	return ERROR_SUCCESS;
}

function explorerRegQueryValueEx(
	mem: GuestMemory,
	hKey: number,
	lpValueName: number,
	lpType: number,
	lpData: number,
	lpcbData: number,
	isWide: boolean,
): number {
	const keyPath = resolveExplorerHkeyPrefix(mem, hKey);
	if (!keyPath) {
		return ERROR_INVALID_HANDLE;
	}
	const valueName = lpValueName !== 0 ? (isWide ? mem.readWString(lpValueName) : mem.readCString(lpValueName)) : '';
	const reg = getExplorerRegistry(mem);
	const val = reg.queryValue(keyPath, valueName);
	if (!val) {
		return ERROR_FILE_NOT_FOUND;
	}
	if (lpType !== 0 && mem.isMapped(lpType, 4)) {
		mem.writeU32(lpType, val.type);
	}
	const encoded = encodeExplorerRegValue(val, isWide);
	const bufSize = lpcbData !== 0 && mem.isMapped(lpcbData, 4) ? mem.readU32(lpcbData) >>> 0 : 0;
	if (lpcbData !== 0 && mem.isMapped(lpcbData, 4)) {
		mem.writeU32(lpcbData, encoded.length);
	}
	if (lpData !== 0) {
		if (bufSize < encoded.length) {
			return ERROR_MORE_DATA;
		}
		mem.writeBytes(lpData, encoded);
	}
	return ERROR_SUCCESS;
}

function explorerRegCloseKey(mem: GuestMemory, hKey: number): number {
	const st = getExplorerState(mem);
	st.shRegHandles.delete(hKey >>> 0);
	return ERROR_SUCCESS;
}

export function resetExplorerDllState(mem?: GuestMemory): void {
	if (mem) {
		processStateByMem.delete(mem);
		return;
	}
	processStateByMem = new WeakMap<GuestMemory, ExplorerProcessState>();
}

export function addRefExplorerThreadRef(mem: GuestMemory): void {
	const st = getExplorerState(mem);
	if (st.currentThreadRefPtr === 0 || !mem.isMapped(st.currentThreadRefPtr, 8)) return;
	const pcRef = mem.readU32((st.currentThreadRefPtr + 4) >>> 0);
	if (pcRef !== 0 && mem.isMapped(pcRef, 4)) {
		mem.writeU32(pcRef, (mem.readU32(pcRef) + 1) >>> 0);
	}
}

function allocThreadRefIUnknown(cpu: X86Cpu, mem: GuestMemory, pcRef: number): number {
	const isX64 = Boolean((cpu as unknown as { isX64?: boolean }).isX64);
	if (isX64) {
		// x86-64 Windows ABI: rcx=this, rdx=riid, r8=ppv.
		// Layout: [0..15] object (vtablePtr64, pcRef64), [16..39] vtable (QI, AddRef, Release), [40..111] x64 stubs
		const base = mem.heapAlloc(128, true);
		const vtable = (base + 16) >>> 0;
		const qiAddr = (base + 40) >>> 0;
		const addRefAddr = (base + 72) >>> 0;
		const releaseAddr = (base + 96) >>> 0;

		const qiCode = [
			0x4d, 0x85, 0xc0, // test r8, r8
			0x74, 0x07, // jz +7
			0x49, 0xc7, 0x00, 0x00, 0x00, 0x00, 0x00, // mov qword ptr [r8], 0
			0xb8, 0x02, 0x40, 0x00, 0x80, // mov eax, E_NOINTERFACE
			0xc3, // ret
		];
		const addRefCode = [
			0x48, 0x8b, 0x49, 0x08, // mov rcx, [rcx+8] ; pcRef
			0x8b, 0x01, // mov eax, [rcx]
			0xff, 0xc0, // inc eax
			0x89, 0x01, // mov [rcx], eax
			0xc3, // ret
		];
		const releaseCode = [
			0x48, 0x8b, 0x49, 0x08, // mov rcx, [rcx+8] ; pcRef
			0x8b, 0x01, // mov eax, [rcx]
			0xff, 0xc8, // dec eax
			0x89, 0x01, // mov [rcx], eax
			0xc3, // ret
		];
		for (let i = 0; i < qiCode.length; i++) mem.writeU8(qiAddr + i, qiCode[i]!);
		for (let i = 0; i < addRefCode.length; i++) mem.writeU8(addRefAddr + i, addRefCode[i]!);
		for (let i = 0; i < releaseCode.length; i++) mem.writeU8(releaseAddr + i, releaseCode[i]!);

		mem.writeU64(vtable, BigInt(qiAddr));
		mem.writeU64(vtable + 8, BigInt(addRefAddr));
		mem.writeU64(vtable + 16, BigInt(releaseAddr));

		mem.writeU64(base, BigInt(vtable));
		mem.writeU64(base + 8, BigInt(pcRef >>> 0));
		return base;
	}

	// 32-bit x86 stdcall layout: [0..7] object (vtablePtr, pcRef), [8..19] vtable (QI, AddRef, Release), [20..68] x86 stubs
	const base = mem.heapAlloc(80, true);
	const vtable = (base + 8) >>> 0;
	const qiAddr = (base + 20) >>> 0;
	const addRefAddr = (base + 40) >>> 0;
	const releaseAddr = (base + 56) >>> 0;

	const qiCode = [
		0x8b, 0x44, 0x24, 0x0c, // mov eax, [esp+12] ; ppv
		0x85, 0xc0, // test eax, eax
		0x74, 0x06, // jz +6
		0xc7, 0x00, 0x00, 0x00, 0x00, 0x00, // mov dword ptr [eax], 0
		0xb8, 0x02, 0x40, 0x00, 0x80, // mov eax, E_NOINTERFACE
		0xc2, 0x0c, 0x00, // ret 12
	];
	const addRefCode = [
		0x8b, 0x44, 0x24, 0x04, // mov eax, [esp+4] ; this
		0x8b, 0x48, 0x04, // mov ecx, [eax+4] ; pcRef
		0x8b, 0x01, // mov eax, [ecx]
		0x40, // inc eax
		0x89, 0x01, // mov [ecx], eax
		0xc2, 0x04, 0x00, // ret 4
	];
	const releaseCode = [
		0x8b, 0x44, 0x24, 0x04, // mov eax, [esp+4] ; this
		0x8b, 0x48, 0x04, // mov ecx, [eax+4] ; pcRef
		0x8b, 0x01, // mov eax, [ecx]
		0x48, // dec eax
		0x89, 0x01, // mov [ecx], eax
		0xc2, 0x04, 0x00, // ret 4
	];
	for (let i = 0; i < qiCode.length; i++) mem.writeU8(qiAddr + i, qiCode[i]!);
	for (let i = 0; i < addRefCode.length; i++) mem.writeU8(addRefAddr + i, addRefCode[i]!);
	for (let i = 0; i < releaseCode.length; i++) mem.writeU8(releaseAddr + i, releaseCode[i]!);

	mem.writeU32(vtable, qiAddr);
	mem.writeU32(vtable + 4, addRefAddr);
	mem.writeU32(vtable + 8, releaseAddr);

	mem.writeU32(base, vtable);
	mem.writeU32(base + 4, pcRef >>> 0);
	return base;
}

function cmpStrings(a: string, b: string, ignoreCase: boolean, maxChars?: number): number {
	let sa = maxChars !== undefined ? a.slice(0, Math.max(0, maxChars)) : a;
	let sb = maxChars !== undefined ? b.slice(0, Math.max(0, maxChars)) : b;
	if (ignoreCase) {
		sa = sa.toLowerCase();
		sb = sb.toLowerCase();
	}
	if (sa < sb) return -1;
	if (sa > sb) return 1;
	return 0;
}

function formatGuid(mem: GuestMemory, guidPtr: number): string {
	const d1 = mem.readU32(guidPtr).toString(16).toUpperCase().padStart(8, '0');
	const d2 = mem.readU16(guidPtr + 4).toString(16).toUpperCase().padStart(4, '0');
	const d3 = mem.readU16(guidPtr + 6).toString(16).toUpperCase().padStart(4, '0');
	let d4a = '';
	for (let i = 8; i < 10; i++) {
		d4a += mem.readU8(guidPtr + i).toString(16).toUpperCase().padStart(2, '0');
	}
	let d4b = '';
	for (let i = 10; i < 16; i++) {
		d4b += mem.readU8(guidPtr + i).toString(16).toUpperCase().padStart(2, '0');
	}
	return `{${d1}-${d2}-${d3}-${d4a}-${d4b}}`;
}

function parseGuidString(text: string, mem: GuestMemory, guidPtr: number): boolean {
	const m = text
		.trim()
		.match(/^\{?([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})\}?$/);
	if (!m || guidPtr === 0) return false;
	mem.writeU32(guidPtr, parseInt(m[1], 16) >>> 0);
	mem.writeU16(guidPtr + 4, parseInt(m[2], 16) & 0xffff);
	mem.writeU16(guidPtr + 6, parseInt(m[3], 16) & 0xffff);
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) {
		mem.writeU8(guidPtr + 8 + i, parseInt(tail.slice(i * 2, i * 2 + 2), 16) & 0xff);
	}
	return true;
}

function guidsEqual(mem: GuestMemory, a: number, b: number): boolean {
	if (a === 0 || b === 0) return false;
	for (let off = 0; off < 16; off += 4) {
		if (mem.readU32((a + off) >>> 0) !== mem.readU32((b + off) >>> 0)) return false;
	}
	return true;
}

// Win32 ColorRGBToHLS (0..240 HLS range, matching shlwapi.dll)
function colorRgbToHls(clrRgb: number): { h: number; l: number; s: number } {
	const r = clrRgb & 0xff;
	const g = (clrRgb >>> 8) & 0xff;
	const b = (clrRgb >>> 16) & 0xff;
	const cMax = Math.max(r, g, b);
	const cMin = Math.min(r, g, b);
	const l = Math.floor(((cMax + cMin) * 240 + 255) / (2 * 255));
	if (cMax === cMin) {
		return { h: 160, l, s: 0 };
	}
	const delta = cMax - cMin;
	const sum = cMax + cMin;
	const s =
		l <= 120
			? Math.floor((delta * 240 + Math.floor(sum / 2)) / sum)
			: Math.floor((delta * 240 + Math.floor((510 - sum) / 2)) / (510 - sum));
	const rDelta = Math.floor(((cMax - r) * 40 + Math.floor(delta / 2)) / delta);
	const gDelta = Math.floor(((cMax - g) * 40 + Math.floor(delta / 2)) / delta);
	const bDelta = Math.floor(((cMax - b) * 40 + Math.floor(delta / 2)) / delta);
	let h: number;
	if (r === cMax) h = bDelta - gDelta;
	else if (g === cMax) h = 80 + rDelta - bDelta;
	else h = 160 + gDelta - rDelta;
	if (h < 0) h += 240;
	if (h > 240) h -= 240;
	return { h, l, s };
}

function hueToRgbChannel(n1: number, n2: number, hue: number): number {
	let h = hue;
	if (h < 0) h += 240;
	if (h > 240) h -= 240;
	if (h < 40) return n1 + Math.floor(((n2 - n1) * h + 20) / 40);
	if (h < 120) return n2;
	if (h < 160) return n1 + Math.floor(((n2 - n1) * (160 - h) + 20) / 40);
	return n1;
}

// Win32 ColorHLSToRGB (0..240 HLS range, returns COLORREF 0x00BBGGRR)
function colorHlsToRgb(wHue: number, wLum: number, wSat: number): number {
	const h = wHue & 0xffff;
	const l = wLum & 0xffff;
	const s = wSat & 0xffff;
	if (s === 0) {
		const v = Math.min(255, Math.floor((l * 255) / 240));
		return (v | (v << 8) | (v << 16)) >>> 0;
	}
	const m2 = l <= 120 ? Math.floor((l * (240 + s) + 120) / 240) : l + s - Math.floor((l * s + 120) / 240);
	const m1 = 2 * l - m2;
	const r = Math.min(255, Math.floor((hueToRgbChannel(m1, m2, h + 80) * 255 + 120) / 240));
	const g = Math.min(255, Math.floor((hueToRgbChannel(m1, m2, h) * 255 + 120) / 240));
	const b = Math.min(255, Math.floor((hueToRgbChannel(m1, m2, h - 80) * 255 + 120) / 240));
	return (r | (g << 8) | (b << 16)) >>> 0;
}

function readStrRet(mem: GuestMemory, pstr: number, pidl: number): string {
	if (pstr === 0) return '';
	const uType = mem.readU32(pstr);
	if (uType === 0) {
		// STRRET_WSTR
		const pOleStr = mem.readU32((pstr + 4) >>> 0);
		return pOleStr !== 0 ? mem.readWString(pOleStr) : '';
	}
	if (uType === 1) {
		// STRRET_OFFSET
		const uOffset = mem.readU32((pstr + 4) >>> 0);
		return pidl !== 0 ? mem.readCString((pidl + uOffset) >>> 0) : '';
	}
	// STRRET_CSTR (2)
	return mem.readCString((pstr + 4) >>> 0);
}

function computePidlSize(mem: GuestMemory, pidl: number): number {
	if (pidl === 0) return 0;
	let cur = pidl >>> 0;
	let total = 0;
	for (let i = 0; i < 256; i++) {
		const cb = mem.readU16(cur);
		total += 2;
		if (cb === 0) return total;
		if (cb < 2 || cb > 4096) return total;
		total += cb - 2;
		cur = (cur + cb) >>> 0;
	}
	return total;
}

function clonePidl(mem: GuestMemory, pidl: number): number {
	if (pidl === 0) return 0;
	const sz = Math.max(2, computePidlSize(mem, pidl));
	const dst = mem.heapAlloc(sz, true);
	for (let i = 0; i < sz; i++) {
		mem.writeU8((dst + i) >>> 0, mem.readU8((pidl + i) >>> 0));
	}
	return dst;
}

function createEmptyPidl(mem: GuestMemory): number {
	const p = mem.heapAlloc(4, true);
	mem.writeU16(p, 0);
	return p;
}

function stripMnemonic(mem: GuestMemory, ptr: number, isWide: boolean): number {
	if (ptr === 0) return 0;
	const text = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
	let mnemonic = 0;
	let out = '';
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '&') {
			if (i + 1 < text.length && text[i + 1] === '&') {
				out += '&';
				i++;
			} else if (i + 1 < text.length) {
				mnemonic = text.charCodeAt(i + 1);
				out += text[i + 1];
				i++;
			}
		} else {
			out += text[i];
		}
	}
	if (isWide) mem.writeWString(ptr, out);
	else mem.writeCString(ptr, out);
	return mnemonic;
}

// =============================================================================
// 1. shlwapi.dll (ordinals + named functions + shlwapi API-set forwarders)
// =============================================================================

function dispatchShlwapiExplorer(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	switch (fn) {
		// StopWatch family (#241..#254)
		case 'Ordinal#241':
		case 'StopWatchMode':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#242':
		case 'StopWatchFlush':
			returnStdcall(cpu, ERROR_SUCCESS, 0);
			return true;
		case 'Ordinal#243':
		case 'StopWatchA':
		case 'Ordinal#244':
		case 'StopWatchW':
			returnStdcall(cpu, ERROR_SUCCESS, 5);
			return true;
		case 'Ordinal#245':
		case 'StopWatch_TimerHandler':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#246':
		case 'StopWatch_CheckMsg':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#247':
		case 'StopWatch_MarkFrameStart':
		case 'Ordinal#248':
		case 'StopWatch_MarkSameFrameStart':
		case 'Ordinal#252':
		case 'StopWatch_SetMsgLastLocation':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#249':
		case 'StopWatch_MarkJavaStop':
		case 'Ordinal#251':
		case 'StopWatch_DispatchTime':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#250':
		case 'GetPerfTime':
			returnStdcall(cpu, (Date.now() * 1000) >>> 0, 0);
			return true;
		case 'Ordinal#253':
		case 'StopWatchExA':
		case 'Ordinal#254':
		case 'StopWatchExW':
			returnStdcall(cpu, ERROR_SUCCESS, 6);
			return true;

		// Shared memory helpers (#7..#11, #510)
		case 'Ordinal#7':
		case 'SHAllocShared': {
			const pvData = readArg(cpu, 0);
			const dwSize = Math.max(1, readArg(cpu, 1));
			const block = mem.heapAlloc(dwSize, true);
			if (pvData !== 0) {
				for (let i = 0; i < dwSize; i++) {
					mem.writeU8((block + i) >>> 0, mem.readU8((pvData + i) >>> 0));
				}
			}
			returnStdcall(cpu, block, 3);
			return true;
		}
		case 'Ordinal#8':
		case 'SHLockShared': {
			const hData = readArg(cpu, 0);
			returnStdcall(cpu, hData, 2);
			return true;
		}
		case 'Ordinal#94': {
			// SHGetWindowLong / GetWindowLong wrapper (HWND, int nIndex) -> 2 stdcall args
			returnStdcall(cpu, 0, 2);
			return true;
		}
		case 'Ordinal#356': {
			// CreateAllAccessSecurityAttributes(psa, psd, pacl) -> 3 stdcall args
			returnStdcall(cpu, 0, 3);
			return true;
		}
		case 'Ordinal#510':
		case 'SHLockSharedEx': {
			const hData = readArg(cpu, 0);
			returnStdcall(cpu, hData, 3);
			return true;
		}
		case 'Ordinal#9':
		case 'SHUnlockShared':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#10':
		case 'SHFreeShared': {
			const hData = readArg(cpu, 0);
			if (hData !== 0) mem.heapFree(hData);
			returnStdcall(cpu, 1, 2);
			return true;
		}
		case 'Ordinal#11':
		case 'SHMapHandle': {
			const h = readArg(cpu, 0);
			returnStdcall(cpu, h, 5);
			return true;
		}
		case 'Ordinal#12':
		case 'SHCreateMemStream':
			returnStdcall(cpu, 0, 2);
			return true;

		// GUID string formatting / parsing (#23, #24, #269, #270)
		case 'Ordinal#23':
		case 'SHStringFromGUIDA': {
			const rguid = readArg(cpu, 0);
			const psz = readArg(cpu, 1);
			const cchMax = readArg(cpu, 2) | 0;
			if (rguid === 0 || psz === 0 || cchMax <= 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			const str = formatGuid(mem, rguid);
			const n = mem.writeCString(psz, str, cchMax);
			returnStdcall(cpu, n + 1, 3);
			return true;
		}
		case 'Ordinal#24':
		case 'SHStringFromGUIDW': {
			const rguid = readArg(cpu, 0);
			const psz = readArg(cpu, 1);
			const cchMax = readArg(cpu, 2) | 0;
			if (rguid === 0 || psz === 0 || cchMax <= 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			const str = formatGuid(mem, rguid);
			const n = mem.writeWString(psz, str, cchMax);
			returnStdcall(cpu, n + 1, 3);
			return true;
		}
		case 'Ordinal#269':
		case 'GUIDFromStringA': {
			const psz = readArg(cpu, 0);
			const pguid = readArg(cpu, 1);
			const ok = psz !== 0 && parseGuidString(mem.readCString(psz), mem, pguid);
			returnStdcall(cpu, ok ? 1 : 0, 2);
			return true;
		}
		case 'Ordinal#270':
		case 'GUIDFromStringW': {
			const psz = readArg(cpu, 0);
			const pguid = readArg(cpu, 1);
			const ok = psz !== 0 && parseGuidString(mem.readWString(psz), mem, pguid);
			returnStdcall(cpu, ok ? 1 : 0, 2);
			return true;
		}

		// C-locale string comparisons (#151..#158)
		case 'Ordinal#151':
		case 'StrCmpNCA':
		case 'Ordinal#152':
		case 'StrCmpNCW':
		case 'Ordinal#153':
		case 'StrCmpNICA':
		case 'Ordinal#154':
		case 'StrCmpNICW': {
			const wide = fn === 'Ordinal#152' || fn === 'StrCmpNCW' || fn === 'Ordinal#154' || fn === 'StrCmpNICW';
			const nocase = fn === 'Ordinal#153' || fn === 'StrCmpNICA' || fn === 'Ordinal#154' || fn === 'StrCmpNICW';
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			const nChar = readArg(cpu, 2) | 0;
			const s1 = p1 !== 0 ? (wide ? mem.readWString(p1) : mem.readCString(p1)) : '';
			const s2 = p2 !== 0 ? (wide ? mem.readWString(p2) : mem.readCString(p2)) : '';
			returnStdcall(cpu, cmpStrings(s1, s2, nocase, nChar), 3);
			return true;
		}
		case 'Ordinal#155':
		case 'StrCmpCA':
		case 'Ordinal#156':
		case 'StrCmpCW':
		case 'Ordinal#157':
		case 'StrCmpICA':
		case 'Ordinal#158':
		case 'StrCmpICW': {
			const wide = fn === 'Ordinal#156' || fn === 'StrCmpCW' || fn === 'Ordinal#158' || fn === 'StrCmpICW';
			const nocase = fn === 'Ordinal#157' || fn === 'StrCmpICA' || fn === 'Ordinal#158' || fn === 'StrCmpICW';
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			const s1 = p1 !== 0 ? (wide ? mem.readWString(p1) : mem.readCString(p1)) : '';
			const s2 = p2 !== 0 ? (wide ? mem.readWString(p2) : mem.readCString(p2)) : '';
			returnStdcall(cpu, cmpStrings(s1, s2, nocase), 2);
			return true;
		}

		// COM / IUnknown / QISearch helpers
		case 'Ordinal#163':
		case 'IUnknown_QueryStatus':
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		case 'Ordinal#164':
		case 'IUnknown_Exec':
			returnStdcall(cpu, E_FAIL, 6);
			return true;
		case 'Ordinal#165':
		case 'SHSetWindowBits':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#166':
		case 'SHIsEmptyStream':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#167':
		case 'SHSetParentHwnd':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#168':
		case 'ConnectToConnectionPoint': {
			const pdwCookie = readArg(cpu, 4);
			if (pdwCookie !== 0) mem.writeU32(pdwCookie, 0);
			returnStdcall(cpu, E_FAIL, 6);
			return true;
		}
		case 'Ordinal#169':
		case 'IUnknown_AtomicRelease': {
			const ppunk = readArg(cpu, 0);
			if (ppunk !== 0) mem.writeU32(ppunk, 0);
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'Ordinal#171':
		case 'SHIsSameObject': {
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			returnStdcall(cpu, p1 !== 0 && p1 === p2 ? 1 : 0, 2);
			return true;
		}
		case 'Ordinal#172':
		case 'IUnknown_GetWindow': {
			const punk = readArg(cpu, 0);
			const phwnd = readArg(cpu, 1);
			if (punk !== 0) {
				if (phwnd !== 0) mem.writeU32(phwnd, 0x0001_f001);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			if (phwnd !== 0) mem.writeU32(phwnd, 0);
			returnStdcall(cpu, E_FAIL, 2);
			return true;
		}
		case 'Ordinal#173':
		case 'IUnknown_SetOwner':
			returnStdcall(cpu, E_NOINTERFACE, 2);
			return true;
		case 'Ordinal#174':
		case 'IUnknown_SetSite':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'Ordinal#175':
		case 'IUnknown_GetClassID':
			returnStdcall(cpu, E_NOINTERFACE, 2);
			return true;
		case 'Ordinal#176':
		case 'IUnknown_QueryService': {
			const ppvOut = readArg(cpu, 3);
			if (ppvOut !== 0) mem.writeU32(ppvOut, 0);
			returnStdcall(cpu, E_NOINTERFACE, 4);
			return true;
		}
		case 'Ordinal#177':
		case 'SHLoadMenuPopup':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#178':
		case 'SHPropagateMessage':
			returnStdcall(cpu, 0, 5);
			return true;
		case 'Ordinal#183':
		case 'WhichPlatform':
			returnStdcall(cpu, PLATFORM_INTEGRATED, 0);
			return true;
		case 'Ordinal#184':
		case 'IStream_Read':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#185':
		case 'SHMessageBoxCheckA':
		case 'Ordinal#191':
		case 'SHMessageBoxCheckW': {
			const iDefault = readArg(cpu, 4);
			returnStdcall(cpu, iDefault, 6);
			return true;
		}
		case 'Ordinal#193':
		case 'SHGetCurColorRes':
			returnStdcall(cpu, 32, 0);
			return true;
		case 'Ordinal#197':
		case 'SHFillRectClr':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#199':
		case 'IUnknown_Set': {
			const ppunk = readArg(cpu, 0);
			const punk = readArg(cpu, 1);
			if (ppunk !== 0) mem.writeU32(ppunk, punk >>> 0);
			returnStdcall(cpu, 0, 2);
			return true;
		}
		case 'Ordinal#203':
		case 'SHStripMneumonicA': {
			const psz = readArg(cpu, 0);
			returnStdcall(cpu, stripMnemonic(mem, psz, false), 1);
			return true;
		}
		case 'Ordinal#204':
		case 'SHIsChildOrSelf': {
			const hwndParent = readArg(cpu, 0);
			const hwnd = readArg(cpu, 1);
			returnStdcall(cpu, hwndParent !== 0 && hwndParent === hwnd ? S_OK : S_FALSE, 2);
			return true;
		}
		case 'Ordinal#212':
		case 'IStream_Write':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#213':
		case 'IStream_Reset':
			returnStdcall(cpu, E_FAIL, 1);
			return true;
		case 'Ordinal#214':
		case 'IStream_Size':
			returnStdcall(cpu, E_FAIL, 2);
			return true;
		case 'Ordinal#215':
		case 'SHAnsiToUnicode': {
			const pszSrc = readArg(cpu, 0);
			const pwszDst = readArg(cpu, 1);
			const cwchBuf = readArg(cpu, 2) | 0;
			const src = pszSrc !== 0 ? mem.readCString(pszSrc) : '';
			if (pwszDst === 0 || cwchBuf <= 0) {
				returnStdcall(cpu, src.length + 1, 3);
				return true;
			}
			const written = mem.writeWString(pwszDst, src, cwchBuf);
			returnStdcall(cpu, written + 1, 3);
			return true;
		}
		case 'Ordinal#216':
		case 'SHAnsiToUnicodeCP': {
			const pszSrc = readArg(cpu, 1);
			const pwszDst = readArg(cpu, 2);
			const cwchBuf = readArg(cpu, 3) | 0;
			const src = pszSrc !== 0 ? mem.readCString(pszSrc) : '';
			if (pwszDst === 0 || cwchBuf <= 0) {
				returnStdcall(cpu, src.length + 1, 4);
				return true;
			}
			const written = mem.writeWString(pwszDst, src, cwchBuf);
			returnStdcall(cpu, written + 1, 4);
			return true;
		}
		case 'Ordinal#217':
		case 'SHUnicodeToAnsi': {
			const pwszSrc = readArg(cpu, 0);
			const pszDst = readArg(cpu, 1);
			const cchBuf = readArg(cpu, 2) | 0;
			const src = pwszSrc !== 0 ? mem.readWString(pwszSrc) : '';
			if (pszDst === 0 || cchBuf <= 0) {
				returnStdcall(cpu, src.length + 1, 3);
				return true;
			}
			const written = mem.writeCString(pszDst, src, cchBuf);
			returnStdcall(cpu, written + 1, 3);
			return true;
		}
		case 'Ordinal#218':
		case 'SHUnicodeToAnsiCP': {
			const pwszSrc = readArg(cpu, 1);
			const pszDst = readArg(cpu, 2);
			const cchBuf = readArg(cpu, 3) | 0;
			const src = pwszSrc !== 0 ? mem.readWString(pwszSrc) : '';
			if (pszDst === 0 || cchBuf <= 0) {
				returnStdcall(cpu, src.length + 1, 4);
				return true;
			}
			const written = mem.writeCString(pszDst, src, cchBuf);
			returnStdcall(cpu, written + 1, 4);
			return true;
		}
		case 'Ordinal#219':
		case 'QISearch': {
			const that = readArg(cpu, 0);
			const pqit = readArg(cpu, 1);
			const riid = readArg(cpu, 2);
			const ppv = readArg(cpu, 3);
			if (ppv === 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			mem.writeU32(ppv, 0);
			if (that === 0 || pqit === 0 || riid === 0) {
				returnStdcall(cpu, E_NOINTERFACE, 4);
				return true;
			}
			for (let i = 0; i < 64; i++) {
				const entry = (pqit + i * 8) >>> 0;
				const piid = mem.readU32(entry);
				const dwOffset = mem.readU32((entry + 4) >>> 0);
				if (piid === 0) break;
				if (guidsEqual(mem, piid, riid)) {
					mem.writeU32(ppv, (that + dwOffset) >>> 0);
					returnStdcall(cpu, S_OK, 4);
					return true;
				}
			}
			returnStdcall(cpu, E_NOINTERFACE, 4);
			return true;
		}
		case 'Ordinal#222':
		case 'SHGlobalCounterGetValue': {
			const id = readArg(cpu, 0);
			returnStdcall(cpu, getExplorerState(mem).globalCounters.get(id) ?? 0, 1);
			return true;
		}
		case 'Ordinal#223':
		case 'SHGlobalCounterIncrement': {
			const id = readArg(cpu, 0);
			const counters = getExplorerState(mem).globalCounters;
			const next = ((counters.get(id) ?? 0) + 1) | 0;
			counters.set(id, next);
			returnStdcall(cpu, next, 1);
			return true;
		}
		case 'Ordinal#224':
		case 'SHGlobalCounterDecrement': {
			const id = readArg(cpu, 0);
			const counters = getExplorerState(mem).globalCounters;
			const next = ((counters.get(id) ?? 0) - 1) | 0;
			counters.set(id, next);
			returnStdcall(cpu, next, 1);
			return true;
		}
		case 'Ordinal#225':
		case 'SHStripMneumonicW': {
			const psz = readArg(cpu, 0);
			returnStdcall(cpu, stripMnemonic(mem, psz, true), 1);
			return true;
		}
		case 'Ordinal#236':
		case 'SHPinDllOfCLSID':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#237':
		case 'SHRegisterClassW':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#238':
		case 'SHUnregisterClassesA':
		case 'Ordinal#239':
		case 'SHUnregisterClassesW':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#240':
		case 'SHDefWindowProc':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#256':
		case 'IUnknown_GetSite': {
			const ppv = readArg(cpu, 2);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_NOINTERFACE, 3);
			return true;
		}
		case 'Ordinal#257':
		case 'SHCreateWorkerWindowA':
		case 'Ordinal#278':
		case 'SHCreateWorkerWindowW': {
			const hwnd = getExplorerState(mem).nextWorkerHwnd++;
			returnStdcall(cpu, hwnd, 6);
			return true;
		}
		case 'Ordinal#260':
		case 'SHQueueUserWorkItem':
			returnStdcall(cpu, 0, 7);
			return true;
		case 'Ordinal#279':
		case 'SHInvokeDefaultCommand':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#292':
		case 'SHMessageBoxCheckExW': {
			const iDefault = readArg(cpu, 5);
			returnStdcall(cpu, iDefault, 7);
			return true;
		}
		case 'Ordinal#388':
		case 'ShellMessageBoxW':
		case 'ShellMessageBoxA':
			// cdecl varargs: pop only return address (argCount = 0)
			returnStdcall(cpu, 1, 0);
			return true;
		case 'Ordinal#413':
		case 'SHGetMachineInfo':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#433':
		case 'SHSendMessageBroadcastW':
		case 'Ordinal#432':
		case 'SHSendMessageBroadcastA':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#437':
		case 'IsOS': {
			const dwOS = readArg(cpu, 0);
			// shlwapi.h OS_* constants: return FALSE for OS_WOW6432 (30) so 32-bit
			// SysWOW64/explorer.exe runs natively instead of handing off to 64-bit explorer.
			const isTrue =
				dwOS === 1 || // OS_WINNT
				dwOS === 2 || // OS_WIN2000ORGREATER (legacy)
				dwOS === 3 || // OS_WINXPORGREATER (legacy)
				dwOS === 4 || // OS_WIN2000PRO
				dwOS === 14 || // OS_PROFESSIONAL
				dwOS === 24 || // OS_FASTUSERSWITCHING
				dwOS === 29; // OS_VISTAORGREATER
			returnStdcall(cpu, isTrue ? 1 : 0, 1);
			return true;
		}
		case 'Ordinal#439':
		case 'SHLoadRegUIStringW':
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#460':
		case 'SHExpandEnvironmentStringsW':
		case 'SHExpandEnvironmentStringsA': {
			const wide = fn !== 'SHExpandEnvironmentStringsA';
			const srcPtr = readArg(cpu, 0);
			const dstPtr = readArg(cpu, 1);
			const cchBuf = readArg(cpu, 2) | 0;
			const src = srcPtr !== 0 ? (wide ? mem.readWString(srcPtr) : mem.readCString(srcPtr)) : '';
			if (dstPtr !== 0 && cchBuf > 0) {
				if (wide) mem.writeWString(dstPtr, src, cchBuf);
				else mem.writeCString(dstPtr, src, cchBuf);
			}
			returnStdcall(cpu, src.length + 1, 3);
			return true;
		}
		case 'Ordinal#467':
		case 'SHRunIndirectRegClientCommand':
			returnStdcall(cpu, E_FAIL, 2);
			return true;
		case 'Ordinal#476':
		case 'SHGetObjectCompatFlags':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#478':
		case 'IUnknown_TranslateAcceleratorIO':
			returnStdcall(cpu, E_NOINTERFACE, 2);
			return true;
		case 'Ordinal#479':
		case 'IUnknown_UIActivateIO':
			returnStdcall(cpu, E_NOINTERFACE, 3);
			return true;
		case 'Ordinal#481':
		case 'IUnknown_HasFocusIO':
			returnStdcall(cpu, S_FALSE, 1);
			return true;
		case 'Ordinal#484':
		case 'IUnknown_QueryServiceExec':
			returnStdcall(cpu, E_NOINTERFACE, 7);
			return true;
		case 'Ordinal#487':
		case 'SHLoadIndirectString': {
			const pszSource = readArg(cpu, 0);
			const pszOutBuf = readArg(cpu, 1);
			const cchOutBuf = readArg(cpu, 2) | 0;
			if (pszSource === 0 || pszOutBuf === 0 || cchOutBuf <= 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			const src = mem.readWString(pszSource);
			mem.writeWString(pszOutBuf, src, cchOutBuf);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'Ordinal#509':
		case 'IUnknown_OnFocusChangeIS':
			returnStdcall(cpu, S_OK, 3);
			return true;
		case 'Ordinal#544':
		case 'QuerySourceCreateFromKey':
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		case 'Ordinal#548':
		case 'SHAreIconsEqual':
			returnStdcall(cpu, 0, 2);
			return true;
		// XP / Win7 / Win10 internal shlwapi ordinals (#551..#571, #618, #629..#635)
		case 'Ordinal#551': // IShellFolder_CompareIDs(psf, lParam, pidl1, pidl2)
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#552': // SHEvaluateSystemCommandTemplate(pszCmdTemplate, ppszApplication, ppszCommandLine, ppszParameters)
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#553': // IsInternetESCEnabled()
		case 'IsInternetESCEnabled':
		case 'Ordinal#554': // SHGetAllAccessSA()
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#559':
		case 'Ordinal#560': // SHWindowsPolicyGetValue(rguid, pvData, pcbData)
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#562': // SHGetPrivateProfileInt(app, key, def, file)
			returnStdcall(cpu, readArg(cpu, 2), 4);
			return true;
		case 'Ordinal#563': { // SHGetAllAccessSA(void) -> LPSECURITY_ATTRIBUTES (NULL = default DACL)
			returnStdcall(cpu, 0, 0);
			return true;
		}
		case 'Ordinal#564': { // SHGetPrivateProfileSectionNames(lpszReturnBuffer, nSize, lpFileName)
			const buf = readArg(cpu, 0);
			const nSize = readArg(cpu, 1) >>> 0;
			if (buf !== 0 && nSize >= 2) {
				mem.writeU16(buf, 0);
			}
			returnStdcall(cpu, 0, 3);
			return true;
		}
		case 'Ordinal#565': { // SHGetPrivateProfileString(app, key, def, ret, size, file)
			const defPtr = readArg(cpu, 2);
			const retPtr = readArg(cpu, 3);
			const size = readArg(cpu, 4) >>> 0;
			const defStr = defPtr !== 0 ? mem.readWString(defPtr) : '';
			const written = retPtr !== 0 && size > 0 ? mem.writeWString(retPtr, defStr, size) : 0;
			returnStdcall(cpu, written, 6);
			return true;
		}
		case 'Ordinal#566': // SHGetPrivateProfileStruct(section, key, struct, size, file)
			returnStdcall(cpu, 0, 5);
			return true;
		case 'Ordinal#571': // SHInvokeCommandWithFlagsAndSite(hwnd, punkSite, psf, pidl, fFlags, lpVerb)
			returnStdcall(cpu, E_FAIL, 6);
			return true;
		case 'Ordinal#618':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#629':
			// SHRegGetValueFromHKCUHKLM(pszKey, pszValue, srrf, pdwType, pvData, pcbData) -> 6 stdcall args
			returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 6);
			return true;
		case 'Ordinal#630':
		case 'Ordinal#631':
		case 'Ordinal#632':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#635':
			returnStdcall(cpu, E_FAIL, 2);
			return true;

		// Named shlwapi functions
		case 'SHStrDupA':
		case 'SHStrDupW': {
			const isWide = fn === 'SHStrDupW';
			const psz = readArg(cpu, 0);
			const ppwsz = readArg(cpu, 1);
			if (ppwsz === 0) {
				returnStdcall(cpu, E_INVALIDARG, 2);
				return true;
			}
			const text = psz !== 0 ? (isWide ? mem.readWString(psz) : mem.readCString(psz)) : '';
			const buf = mem.heapAlloc((text.length + 1) * 2, true);
			mem.writeWString(buf, text);
			mem.writeU32(ppwsz, buf >>> 0);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'StrRetToBufA':
		case 'StrRetToBufW': {
			const isWide = fn === 'StrRetToBufW';
			const pstr = readArg(cpu, 0);
			const pidl = readArg(cpu, 1);
			const pszBuf = readArg(cpu, 2);
			const cchBuf = readArg(cpu, 3) | 0;
			const text = readStrRet(mem, pstr, pidl);
			if (pszBuf !== 0 && cchBuf > 0) {
				if (isWide) mem.writeWString(pszBuf, text, cchBuf);
				else mem.writeCString(pszBuf, text, cchBuf);
			}
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'StrRetToStrA':
		case 'StrRetToStrW': {
			const isWide = fn === 'StrRetToStrW';
			const pstr = readArg(cpu, 0);
			const pidl = readArg(cpu, 1);
			const ppsz = readArg(cpu, 2);
			if (ppsz === 0) {
				returnStdcall(cpu, E_INVALIDARG, 3);
				return true;
			}
			const text = readStrRet(mem, pstr, pidl);
			const buf = mem.heapAlloc((text.length + 1) * (isWide ? 2 : 1), true);
			if (isWide) mem.writeWString(buf, text);
			else mem.writeCString(buf, text);
			mem.writeU32(ppsz, buf >>> 0);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'ColorRGBToHLS': {
			const clr = readArg(cpu, 0);
			const pwHue = readArg(cpu, 1);
			const pwLum = readArg(cpu, 2);
			const pwSat = readArg(cpu, 3);
			const { h, l, s } = colorRgbToHls(clr);
			if (pwHue !== 0) mem.writeU16(pwHue, h);
			if (pwLum !== 0) mem.writeU16(pwLum, l);
			if (pwSat !== 0) mem.writeU16(pwSat, s);
			returnStdcall(cpu, 0, 4);
			return true;
		}
		case 'ColorHLSToRGB': {
			const h = readArg(cpu, 0);
			const l = readArg(cpu, 1);
			const s = readArg(cpu, 2);
			returnStdcall(cpu, colorHlsToRgb(h, l, s), 3);
			return true;
		}
		case 'SHGetRestriction':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'SHIsLowMemoryMachine':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'SHAutoComplete':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'AssocCreate': {
			// AssocCreate(CLSID clsid, REFIID riid, void **ppv): the CLSID is passed by value in four slots
			const ppv = readArg(cpu, 5);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_NOINTERFACE, 6);
			return true;
		}
		case 'AssocQueryKeyA':
		case 'AssocQueryKeyW': {
			const phkeyOut = readArg(cpu, 4);
			if (phkeyOut !== 0) mem.writeU32(phkeyOut, 0);
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		}
		case 'AssocQueryStringA':
		case 'AssocQueryStringW':
			returnStdcall(cpu, E_FAIL, 6);
			return true;
		case 'SHRegGetUSValueA':
		case 'SHRegGetUSValueW':
			returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 8);
			return true;
		case 'SHRegGetBoolUSValueA':
		case 'SHRegGetBoolUSValueW': {
			const fDefault = readArg(cpu, 3);
			returnStdcall(cpu, fDefault ? 1 : 0, 4);
			return true;
		}
		case 'SHDeleteKeyA':
		case 'SHDeleteKeyW':
			returnStdcall(cpu, ERROR_SUCCESS, 2);
			return true;
		case 'SHCopyKeyA':
		case 'SHCopyKeyW':
			returnStdcall(cpu, ERROR_SUCCESS, 4);
			return true;
		case 'PathIsURLW':
		case 'PathIsURLA': {
			const psz = readArg(cpu, 0);
			const text = psz !== 0 ? (fn.endsWith('W') ? mem.readWString(psz) : mem.readCString(psz)) : '';
			returnStdcall(cpu, /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) ? 1 : 0, 1);
			return true;
		}
		case 'UrlUnescapeW': {
			const pszUrl = readArg(cpu, 0);
			const pszOut = readArg(cpu, 1);
			const pcchOut = readArg(cpu, 2);
			const src = pszUrl !== 0 ? mem.readWString(pszUrl) : '';
			let decoded = src;
			try {
				decoded = decodeURIComponent(src);
			} catch {
				decoded = src;
			}
			if (pszOut !== 0 && pcchOut !== 0) {
				const maxLen = mem.readU32(pcchOut);
				const written = mem.writeWString(pszOut, decoded, maxLen);
				mem.writeU32(pcchOut, written);
			}
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'HashData': {
			const pbData = readArg(cpu, 0);
			const cbData = readArg(cpu, 1);
			const pbHash = readArg(cpu, 2);
			const cbHash = readArg(cpu, 3);
			if (pbData === 0 || pbHash === 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			let h = 2166136261 >>> 0;
			for (let i = 0; i < cbData; i++) {
				h ^= mem.readU8((pbData + i) >>> 0);
				h = Math.imul(h, 16777619) >>> 0;
			}
			for (let i = 0; i < cbHash; i++) {
				mem.writeU8((pbHash + i) >>> 0, (h >>> ((i % 4) * 8)) & 0xff);
				if ((i & 3) === 3) h = Math.imul(h ^ 0x9e3779b9, 16777619) >>> 0;
			}
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'SHCreateThreadRef': {
			const pcRef = readArg(cpu, 0);
			const ppunk = readArg(cpu, 1);
			if (pcRef === 0 || ppunk === 0) {
				if (ppunk !== 0) writePtrValue(cpu, mem, ppunk, 0);
				returnStdcall(cpu, E_INVALIDARG, 2);
				return true;
			}
			mem.writeU32(pcRef, 1);
			const punk = allocThreadRefIUnknown(cpu, mem, pcRef);
			writePtrValue(cpu, mem, ppunk, punk);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'SHSetThreadRef': {
			getExplorerState(mem).currentThreadRefPtr = readArg(cpu, 0) >>> 0;
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'SHGetThreadRef': {
			const ppunk = readArg(cpu, 0);
			const cur = getExplorerState(mem).currentThreadRefPtr;
			if (ppunk !== 0) writePtrValue(cpu, mem, ppunk, cur);
			returnStdcall(cpu, cur !== 0 ? S_OK : E_NOINTERFACE, 1);
			return true;
		}
		case 'SHReleaseThreadRef': {
			getExplorerState(mem).currentThreadRefPtr = 0;
			returnStdcall(cpu, S_OK, 0);
			return true;
		}
		case 'PathCommonPrefixW':
		case 'PathCommonPrefixA': {
			const isWide = fn === 'PathCommonPrefixW';
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			const pOut = readArg(cpu, 2);
			const s1 = p1 !== 0 ? (isWide ? mem.readWString(p1) : mem.readCString(p1)) : '';
			const s2 = p2 !== 0 ? (isWide ? mem.readWString(p2) : mem.readCString(p2)) : '';
			const parts1 = s1.replace(/\//g, '\\').split('\\').filter((x, i) => x.length > 0 || i === 0);
			const parts2 = s2.replace(/\//g, '\\').split('\\').filter((x, i) => x.length > 0 || i === 0);
			const common: string[] = [];
			for (let i = 0; i < Math.min(parts1.length, parts2.length); i++) {
				if (parts1[i].toLowerCase() !== parts2[i].toLowerCase()) break;
				common.push(parts1[i]);
			}
			let prefix = common.join('\\');
			if (common.length === 1 && prefix.endsWith(':')) prefix += '\\';
			if (pOut !== 0) {
				if (isWide) mem.writeWString(pOut, prefix);
				else mem.writeCString(pOut, prefix);
			}
			returnStdcall(cpu, prefix.length >>> 0, 3);
			return true;
		}
		case 'SHDeleteValueW':
		case 'SHDeleteValueA': {
			const isWide = fn === 'SHDeleteValueW';
			const hkey = readArg(cpu, 0) >>> 0;
			const subKeyPtr = readArg(cpu, 1);
			const valPtr = readArg(cpu, 2);
			const subKey = subKeyPtr !== 0 ? (isWide ? mem.readWString(subKeyPtr) : mem.readCString(subKeyPtr)) : '';
			const valName = valPtr !== 0 ? (isWide ? mem.readWString(valPtr) : mem.readCString(valPtr)) : '';
			const key = `${hkey}|${subKey.toLowerCase()}|${valName.toLowerCase()}`;
			getExplorerState(mem).shRegValues.delete(key);
			returnStdcall(cpu, ERROR_SUCCESS, 3);
			return true;
		}
		case 'SHSetValueW':
		case 'SHSetValueA': {
			const isWide = fn === 'SHSetValueW';
			const hkey = readArg(cpu, 0) >>> 0;
			const subKeyPtr = readArg(cpu, 1);
			const valPtr = readArg(cpu, 2);
			const dwType = readArg(cpu, 3) >>> 0;
			const pvData = readArg(cpu, 4) >>> 0;
			const cbData = readArg(cpu, 5) >>> 0;
			const subKey = subKeyPtr !== 0 ? (isWide ? mem.readWString(subKeyPtr) : mem.readCString(subKeyPtr)) : '';
			const valName = valPtr !== 0 ? (isWide ? mem.readWString(valPtr) : mem.readCString(valPtr)) : '';
			const key = `${hkey}|${subKey.toLowerCase()}|${valName.toLowerCase()}`;
			const data = pvData !== 0 && cbData > 0 && cbData <= 65536 && mem.isMapped(pvData, cbData)
				? new Uint8Array(mem.readBytes(pvData, cbData))
				: new Uint8Array(0);
			getExplorerState(mem).shRegValues.set(key, { type: dwType, data });
			returnStdcall(cpu, ERROR_SUCCESS, 6);
			return true;
		}
		case 'PathGetArgsW': {
			const ptr = readArg(cpu, 0);
			if (ptr === 0) {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			const s = mem.readWString(ptr);
			let i = 0;
			let inQuote = false;
			while (i < s.length) {
				const ch = s[i];
				if (ch === '"') inQuote = !inQuote;
				else if (!inQuote && (ch === ' ' || ch === '\t')) break;
				i++;
			}
			while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
			returnStdcall(cpu, (ptr + i * 2) >>> 0, 1);
			return true;
		}
		case 'PathRemoveArgsW': {
			const ptr = readArg(cpu, 0);
			if (ptr !== 0) {
				const s = mem.readWString(ptr);
				let i = 0;
				let inQuote = false;
				while (i < s.length) {
					const ch = s[i];
					if (ch === '"') inQuote = !inQuote;
					else if (!inQuote && (ch === ' ' || ch === '\t')) {
						mem.writeU16((ptr + i * 2) >>> 0, 0);
						break;
					}
					i++;
				}
			}
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'PathRemoveBlanksW': {
			const ptr = readArg(cpu, 0);
			if (ptr !== 0) {
				const s = mem.readWString(ptr);
				const trimmed = s.trim();
				if (trimmed !== s) {
					mem.writeWString(ptr, trimmed);
				}
			}
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'PathCchCombine': {
			const pszOut = readArg(cpu, 0);
			const cchOut = readArg(cpu, 1);
			const p1 = readArg(cpu, 2);
			const p2 = readArg(cpu, 3);
			const s1 = p1 !== 0 ? mem.readWString(p1) : '';
			const s2 = p2 !== 0 ? mem.readWString(p2) : '';
			const combined =
				!s1 ? s2 : !s2 ? s1 : s1.endsWith('\\') ? s1 + s2.replace(/^\\+/, '') : `${s1}\\${s2.replace(/^\\+/, '')}`;
			if (pszOut !== 0 && cchOut > 0) mem.writeWString(pszOut, combined, cchOut);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'PathCchAppend': {
			const pszPath = readArg(cpu, 0);
			const cchPath = readArg(cpu, 1);
			const pszMore = readArg(cpu, 2);
			const s1 = pszPath !== 0 ? mem.readWString(pszPath) : '';
			const s2 = pszMore !== 0 ? mem.readWString(pszMore) : '';
			const combined =
				!s1 ? s2 : !s2 ? s1 : s1.endsWith('\\') ? s1 + s2.replace(/^\\+/, '') : `${s1}\\${s2.replace(/^\\+/, '')}`;
			if (pszPath !== 0 && cchPath > 0) mem.writeWString(pszPath, combined, cchPath);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'PathCchAddExtension': {
			const pszPath = readArg(cpu, 0);
			const cchPath = readArg(cpu, 1);
			const pszExt = readArg(cpu, 2);
			const s1 = pszPath !== 0 ? mem.readWString(pszPath) : '';
			const ext = pszExt !== 0 ? mem.readWString(pszExt) : '';
			const normExt = ext && !ext.startsWith('.') ? `.${ext}` : ext;
			if (pszPath !== 0 && cchPath > 0) mem.writeWString(pszPath, s1 + normExt, cchPath);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'PathAllocCombine': {
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			const ppszOut = readArg(cpu, 3);
			if (ppszOut === 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			const s1 = p1 !== 0 ? mem.readWString(p1) : '';
			const s2 = p2 !== 0 ? mem.readWString(p2) : '';
			const combined =
				!s1 ? s2 : !s2 ? s1 : s1.endsWith('\\') ? s1 + s2.replace(/^\\+/, '') : `${s1}\\${s2.replace(/^\\+/, '')}`;
			const buf = mem.heapAlloc((combined.length + 1) * 2, true);
			mem.writeWString(buf, combined);
			mem.writeU32(ppszOut, buf >>> 0);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		default:
			return false;
	}
}

// =============================================================================
// 2. browseui.dll (XP explorer.exe shell host ordinals + COM exports)
// =============================================================================

function dispatchBrowseui(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	switch (fn) {
		case 'Ordinal#101':
		case 'InitOCHostClass':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#102':
		case 'SHOpenFolderWindow':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#103':
		case 'SHOpenNewFrame':
			returnStdcall(cpu, S_OK, 4);
			return true;
		case 'Ordinal#105':
		case 'SHCreateSavedWindows':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#106':
		case 'SHCreateFromDesktop':
			// Return FALSE so explorer.exe proceeds with desktop shell creation
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#107':
		case 'SHExplorerParseCmdLine':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#118':
		case 'UEMRegisterNotify':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'Ordinal#120':
		case 'SHCreateBandForPidl':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#121':
		case 'SHPidlFromDataObject':
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#122':
		case 'IDataObject_GetDeskBandState':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#123':
		case 'SHCreateIETHREADPARAM': {
			const block = mem.heapAlloc(128, true);
			returnStdcall(cpu, block, 4);
			return true;
		}
		case 'Ordinal#124':
		case 'SHCloneIETHREADPARAM': {
			const src = readArg(cpu, 0);
			const block = mem.heapAlloc(128, true);
			if (src !== 0) {
				for (let i = 0; i < 128; i++) mem.writeU8((block + i) >>> 0, mem.readU8((src + i) >>> 0));
			}
			returnStdcall(cpu, block, 1);
			return true;
		}
		case 'Ordinal#125':
		case 'SHParseIECommandLine':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#126':
		case 'SHDestroyIETHREADPARAM': {
			const ptr = readArg(cpu, 0);
			if (ptr !== 0) mem.heapFree(ptr);
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'Ordinal#127':
		case 'SHOnCWMCommandLine':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#128':
		case 'Channel_GetFolderPidl':
		case 'Ordinal#133':
		case 'Channel_QuickLaunch':
		case 'Ordinal#138':
		case 'SHIsExplorerBrowser':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#129':
		case 'ChannelBand_Create':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#130':
		case 'Channels_SetBandInfoSFB':
			returnStdcall(cpu, S_OK, 1);
			return true;
		case 'Ordinal#131':
		case 'IUnknown_SetBandInfoSFB':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'Ordinal#134':
		case 'SHGetNavigateTarget':
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#135':
		case 'GetInfoTip':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#136':
		case 'SHEnumClassesOfCategories':
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		case 'Ordinal#137':
		case 'SHWriteClassesOfCategories':
			returnStdcall(cpu, E_FAIL, 7);
			return true;
		case 'DllCanUnloadNow':
			returnStdcall(cpu, S_FALSE, 0);
			return true;
		case 'DllGetClassObject': {
			const ppv = readArg(cpu, 2);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, REGDB_E_CLASSNOTREG, 3);
			return true;
		}
		case 'DllGetVersion':
			returnStdcall(cpu, S_OK, 1);
			return true;
		case 'DllInstall':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'DllRegisterServer':
		case 'DllUnregisterServer':
			returnStdcall(cpu, S_OK, 0);
			return true;
		default:
			return false;
	}
}

// =============================================================================
// 3. shdocvw.dll (XP explorer.exe desktop & browser shell ordinals)
// =============================================================================

function dispatchShdocvw(
	fn: string,
	cpu: X86Cpu,
	_mem: GuestMemory,
	_readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	switch (fn) {
		case 'Ordinal#101':
		case 'IEWinMain':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#104':
		case 'WhichPlatform':
			returnStdcall(cpu, PLATFORM_INTEGRATED, 0);
			return true;
		case 'Ordinal#110':
		case 'WinList_Init':
			returnStdcall(cpu, 1, 0);
			return true;
		case 'Ordinal#111':
		case 'WinList_Terminate':
		case 'Ordinal#121':
		case 'StopWatchModeFORWARD':
		case 'Ordinal#122':
		case 'StopWatchFlushFORWARD':
		case 'Ordinal#125':
		case 'RunInstallUninstallStubs':
		case 'Ordinal#131':
		case 'SHCreateSplashScreen':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#115':
		case 'CreateFromDesktop':
		case 'Ordinal#116':
		case 'DDECreatePostNotify':
		case 'Ordinal#130':
		case 'RunInstallUninstallStubs2':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#119':
		case 'SHCreateDesktop':
			returnStdcall(cpu, 0x5000_0001, 1);
			return true;
		case 'Ordinal#118':
		case 'ShellDDEInit':
		case 'Ordinal#120':
		case 'SHDesktopMessageLoop':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#117':
		case 'DDEHandleViewFolderNotify':
		case 'Ordinal#158':
		case 'SHRestricted2A':
		case 'Ordinal#159':
		case 'SHRestricted2W':
		case 'Ordinal#160':
		case 'SHIsRestricted2W':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#123':
		case 'StopWatchAFORWARD':
		case 'Ordinal#124':
		case 'StopWatchWFORWARD':
			returnStdcall(cpu, 0, 5);
			return true;
		default:
			return false;
	}
}

// =============================================================================
// 4. shell32.dll ordinals imported by XP / Win7 / Win10 explorer.exe
// =============================================================================

function dispatchShell32Ordinals(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	switch (fn) {
		case 'Ordinal#2':
		case 'SHChangeNotifyRegister':
			returnStdcall(cpu, getExplorerState(mem).nextChangeNotifyId++, 6);
			return true;
		case 'Ordinal#34': {
			// PathFindFileNameW(LPCWSTR pszPath) -> 1 stdcall arg
			const p = readArg(cpu, 0);
			if (p === 0) {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			const s = mem.readWString(p);
			let lastSep = -1;
			for (let i = 0; i < s.length; i++) {
				const ch = s.charCodeAt(i);
				if (ch === 0x5c || ch === 0x2f || ch === 0x3a) lastSep = i;
			}
			returnStdcall(cpu, (p + (lastSep + 1) * 2) >>> 0, 1);
			return true;
		}
		case 'Ordinal#52': {
			// PathGetArgsW(LPCWSTR pszPath) -> 1 stdcall arg
			const p = readArg(cpu, 0);
			if (p === 0) {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			const s = mem.readWString(p);
			let i = 0;
			let inQuotes = false;
			while (i < s.length) {
				const ch = s.charCodeAt(i);
				if (ch === 0x22) inQuotes = !inQuotes;
				else if (!inQuotes && (ch === 0x20 || ch === 0x09)) break;
				i++;
			}
			while (i < s.length && (s.charCodeAt(i) === 0x20 || s.charCodeAt(i) === 0x09)) i++;
			returnStdcall(cpu, (p + i * 2) >>> 0, 1);
			return true;
		}
		case 'Ordinal#71':
		case 'Shell_GetImageLists': {
			// BOOL Shell_GetImageLists(HIMAGELIST *phiml, HIMAGELIST *phimlSmall) -> 2 stdcall args
			const phiml = readArg(cpu, 0);
			const phimlSmall = readArg(cpu, 1);
			if (phiml !== 0) mem.writeU32(phiml, 0);
			if (phimlSmall !== 0) mem.writeU32(phimlSmall, 0);
			returnStdcall(cpu, 0, 2);
			return true;
		}
		case 'Ordinal#72':
		case 'Shell_GetCachedImageIndex':
		case 'Shell_GetCachedImageIndexW':
		case 'Shell_GetCachedImageIndexA': {
			// int Shell_GetCachedImageIndex(LPCWSTR pszIconPath, int iIconIndex, UINT uIconFlags) -> 3 stdcall args
			returnStdcall(cpu, 0, 3);
			return true;
		}
		case 'Ordinal#77':
		case 'SHMapPIDLToSystemImageListIndex': {
			// int SHMapPIDLToSystemImageListIndex(IShellFolder*, LPCITEMIDLIST, int* piIndexSel) -> 3 stdcall args
			const piSel = readArg(cpu, 2);
			if (piSel !== 0) mem.writeU32(piSel, 0);
			returnStdcall(cpu, 0, 3);
			return true;
		}
		case 'Ordinal#82': {
			// Win95/98 shell32 ordinal #82 (0 stdcall args)
			returnStdcall(cpu, 0, 0);
			return true;
		}
		case 'Ordinal#86':
		case 'SHRegisterDragDrop': {
			// HRESULT SHRegisterDragDrop(HWND hwnd, IDropTarget *pDropTarget) -> 2 stdcall args
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'Ordinal#114': {
			// NT4 shell32 ordinal #114 (5 stdcall args)
			returnStdcall(cpu, 0, 5);
			return true;
		}
		case 'Ordinal#123':
		case 'SHFreeUnusedLibraries': {
			// void SHFreeUnusedLibraries(void) -> 0 stdcall args
			returnStdcall(cpu, 0, 0);
			return true;
		}
		case 'Ordinal#505':
		case 'SHRegCloseKey': {
			// LSTATUS SHRegCloseKey(HKEY hkey) -> 1 stdcall arg
			const hkey = readArg(cpu, 0) >>> 0;
			returnStdcall(cpu, explorerRegCloseKey(mem, hkey), 1);
			return true;
		}
		case 'Ordinal#506':
		case 'SHRegOpenKeyA':
		case 'Ordinal#507':
		case 'SHRegOpenKeyW': {
			// LSTATUS SHRegOpenKeyA/W(HKEY hKey, LPCSTR/LPCWSTR lpSubKey, PHKEY phkResult) -> 3 stdcall args
			const isWide = fn === 'Ordinal#507' || fn === 'SHRegOpenKeyW';
			const hKey = readArg(cpu, 0) >>> 0;
			const lpSubKey = readArg(cpu, 1) >>> 0;
			const phk = readArg(cpu, 2) >>> 0;
			const status = explorerRegOpenKey(mem, hKey, lpSubKey, phk, isWide, false);
			returnStdcall(cpu, status, 3);
			return true;
		}
		case 'Ordinal#509':
		case 'SHRegQueryValueExA':
		case 'Ordinal#511':
		case 'SHRegQueryValueExW': {
			// LSTATUS SHRegQueryValueExA/W(HKEY hKey, LPCSTR/LPCWSTR lpValueName, LPDWORD lpReserved, LPDWORD lpType, LPBYTE lpData, LPDWORD lpcbData) -> 6 stdcall args
			const isWide = fn === 'Ordinal#511' || fn === 'SHRegQueryValueExW';
			const hKey = readArg(cpu, 0) >>> 0;
			const lpValueName = readArg(cpu, 1) >>> 0;
			const lpType = readArg(cpu, 3) >>> 0;
			const lpData = readArg(cpu, 4) >>> 0;
			const lpcbData = readArg(cpu, 5) >>> 0;
			const status = explorerRegQueryValueEx(mem, hKey, lpValueName, lpType, lpData, lpcbData, isWide);
			returnStdcall(cpu, status, 6);
			return true;
		}
		case 'FixupOptionalComponents':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#292':
		case 'SHCreateDirectory':
			// int SHCreateDirectory(HWND hwnd, LPCWSTR pszPath) -> ERROR_SUCCESS (0)
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#904':
		case 'SetThreadFlags':
			// HRESULT SetThreadFlags(DWORD dwMask, DWORD dwFlags)
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'SHGetKnownFolderPath': {
			// HRESULT SHGetKnownFolderPath(REFKNOWNFOLDERID rfid, DWORD dwFlags, HANDLE hToken, PWSTR* ppszPath)
			const ppszPath = readArg(cpu, 3);
			if (ppszPath !== 0) {
				const pathStr = 'C:\\Users\\User\\AppData\\Local';
				const buf = mem.heapAlloc((pathStr.length + 1) * 2, true);
				mem.writeWString(buf, pathStr);
				mem.writeU32(ppszPath, buf);
			}
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'Ordinal#4':
		case 'SHChangeNotifyDeregister':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#6':
		case 'SHDefExtractIconW':
			returnStdcall(cpu, S_FALSE, 6);
			return true;
		case 'Ordinal#16':
		case 'ILFindLastID': {
			const pidl = readArg(cpu, 0);
			returnStdcall(cpu, pidl, 1);
			return true;
		}
		case 'Ordinal#17':
		case 'ILRemoveLastID':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#18':
		case 'ILClone':
		case 'Ordinal#19':
		case 'ILCloneFirst': {
			const pidl = readArg(cpu, 0);
			returnStdcall(cpu, clonePidl(mem, pidl), 1);
			return true;
		}
		case 'Ordinal#21':
		case 'ILIsEqual': {
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			returnStdcall(cpu, p1 === p2 ? 1 : 0, 2);
			return true;
		}
		case 'Ordinal#22':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#23':
		case 'ILIsParent':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#25':
		case 'ILCombine': {
			const p1 = readArg(cpu, 0);
			const p2 = readArg(cpu, 1);
			returnStdcall(cpu, clonePidl(mem, p1 || p2), 2);
			return true;
		}
		case 'Ordinal#28':
		case 'SHILCreateFromPath': {
			const ppidl = readArg(cpu, 1);
			if (ppidl !== 0) mem.writeU32(ppidl, createEmptyPidl(mem));
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'Ordinal#54':
		case 'LogoffWindowsDialog':
		case 'Ordinal#60':
		case 'ExitWindowsDialog':
		case 'Ordinal#254':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#61':
		case 'RunFileDlg':
		case 'Ordinal#67':
		case 'Shell_MergeMenus':
			returnStdcall(cpu, 0, 6);
			return true;
		case 'Ordinal#64':
		case 'DriveType':
			returnStdcall(cpu, DRIVE_FIXED, 1);
			return true;
		case 'Ordinal#68':
		case 'SHGetSetSettings':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#74':
		case 'SHCreateStdEnumFmtEtc':
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		case 'Ordinal#85':
		case 'OpenRegStream':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#88':
		case 'SHDoDragDrop':
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		case 'Ordinal#89':
		case 'SHCloneSpecialIDList':
			returnStdcall(cpu, createEmptyPidl(mem), 3);
			return true;
		case 'Ordinal#91':
		case 'SHFindComputer':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#95':
		case 'SHLogILFromFSIL': {
			const pidl = readArg(cpu, 0);
			returnStdcall(cpu, pidl, 1);
			return true;
		}
		case 'Ordinal#100':
		case 'SHRestricted':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#102':
		case 'SHCoCreateInstance':
		case 'SHCreateItemInKnownFolder':
		case 'SHCreateItemFromRelativeName':
		case 'SHCreateItemWithParent':
		case 'SHGetKnownFolderItem': {
			const ppv = readArg(cpu, 4);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_NOINTERFACE, 5);
			return true;
		}
		case 'Ordinal#132':
		case 'DAD_DragLeave':
			returnStdcall(cpu, 1, 0);
			return true;
		case 'Ordinal#134':
		case 'DAD_DragMove':
			returnStdcall(cpu, 1, 2);
			return true;
		case 'Ordinal#137':
		case 'DAD_ShowDragImage':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#152':
		case 'ILGetSize': {
			const pidl = readArg(cpu, 0);
			returnStdcall(cpu, computePidlSize(mem, pidl), 1);
			return true;
		}
		case 'Ordinal#154':
		case 'ILAppendID': {
			const pidl = readArg(cpu, 0);
			returnStdcall(cpu, pidl || createEmptyPidl(mem), 3);
			return true;
		}
		case 'Ordinal#155':
		case 'ILFree': {
			const pidl = readArg(cpu, 0);
			if (pidl !== 0) mem.heapFree(pidl);
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'Ordinal#162':
		case 'SHSimpleIDListFromPath':
		case 'Ordinal#190':
		case 'ILCreateFromPathW':
			returnStdcall(cpu, createEmptyPidl(mem), 1);
			return true;
		case 'Ordinal#165':
		case 'SHCreateDirectory':
			returnStdcall(cpu, ERROR_SUCCESS, 2);
			return true;
		case 'Ordinal#172':
		case 'SHCreateLinks':
			returnStdcall(cpu, E_FAIL, 5);
			return true;
		case 'Ordinal#176':
		case 'SHSetInstanceExplorer':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#181':
		case 'RegisterShellHook':
			returnStdcall(cpu, 1, 2);
			return true;
		case 'Ordinal#188':
		case 'ShellDDEInit':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#193':
		case 'SHHandleUpdateImage':
			returnStdcall(cpu, 0xffff_ffff, 1);
			return true;
		case 'Ordinal#196':
		case 'SHAlloc': {
			// void* SHAlloc(SIZE_T cb) -> 1 stdcall arg
			const cb = Math.max(1, readArg(cpu, 0));
			returnStdcall(cpu, mem.heapAlloc(cb, true), 1);
			return true;
		}
		case 'Ordinal#200':
		case 'SHCreateDesktop': {
			// HANDLE SHCreateDesktop(IShellDesktopTray *pShellDesk) -> 1 stdcall arg
			returnStdcall(cpu, 0x5000_0001, 1);
			return true;
		}
		case 'Ordinal#201':
		case 'SHDesktopMessageLoop': {
			// BOOL SHDesktopMessageLoop(HANDLE hDesktop) -> 1 stdcall arg
			returnStdcall(cpu, 1, 1);
			return true;
		}
		case 'SHLocalAlloc': {
			const cb = Math.max(1, readArg(cpu, 1));
			returnStdcall(cpu, mem.heapAlloc(cb, true), 2);
			return true;
		}
		case 'SHLocalFree': {
			const p = readArg(cpu, 0);
			if (p !== 0) mem.heapFree(p);
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'Ordinal#206':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#241':
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#244':
		case 'SHInitRestricted':
			returnStdcall(cpu, 1, 2);
			return true;
		case 'Ordinal#245':
			returnStdcall(cpu, 1, 2);
			return true;
		case 'Ordinal#265':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#644':
		case 'SHChangeNotification_Lock':
			returnStdcall(cpu, 0, 4);
			return true;
		case 'Ordinal#645':
		case 'SHChangeNotification_Unlock':
		case 'Ordinal#660':
		case 'FileIconInit':
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#680':
		case 'IsUserAnAdmin':
			returnStdcall(cpu, 1, 0);
			return true;
		case 'Ordinal#723':
		case 'SHCreateSessionKey':
			returnStdcall(cpu, E_FAIL, 2);
			return true;
		case 'Ordinal#727':
		case 'SHGetImageList': {
			const ppv = readArg(cpu, 2);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_FAIL, 3);
			return true;
		}
		case 'Ordinal#743':
		case 'SHCreateFileExtractIconW':
			returnStdcall(cpu, E_FAIL, 4);
			return true;
		case 'Ordinal#747':
		case 'SHLimitInputEdit':
			returnStdcall(cpu, S_OK, 2);
			return true;
		case 'Ordinal#651':
		case 'Ordinal#654':
		case 'ReadCabinetState': {
			const pcs = readArg(cpu, 0);
			const cLen = readArg(cpu, 1);
			if (pcs !== 0 && cLen >= 4) {
				mem.writeU16(pcs, cLen & 0xffff);
			}
			returnStdcall(cpu, 1, 2);
			return true;
		}
		case 'Ordinal#753': {
			// CheckStagingArea() -> 0 stdcall args, returns 0
			returnStdcall(cpu, 0, 0);
			return true;
		}
		// Win7 / Win10 high-range shell32 ordinals (#711..#907)
		case 'Ordinal#711':
		case 'Ordinal#731':
		case 'Ordinal#733':
		case 'Ordinal#764':
		case 'Ordinal#787':
		case 'Ordinal#790':
		case 'Ordinal#792':
		case 'Ordinal#814':
		case 'Ordinal#818':
		case 'Ordinal#840':
		case 'Ordinal#849':
		case 'Ordinal#850':
		case 'Ordinal#866':
		case 'Ordinal#886':
		case 'Ordinal#892':
		case 'Ordinal#893':
		case 'Ordinal#894':
		case 'Ordinal#895':
		case 'Ordinal#896':
		case 'SHCreateAssociationRegistration': {
			const ppv = readArg(cpu, 1);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_NOTIMPL, 2);
			return true;
		}
		case 'SHParseDisplayName': {
			// HRESULT SHParseDisplayName(pszName, pbc, ppidl, sfgaoIn, psfgaoOut) -> 5 stdcall args
			const ppidl = readArg(cpu, 2);
			if (ppidl !== 0) mem.writeU32(ppidl, 0);
			returnStdcall(cpu, E_NOTIMPL, 5);
			return true;
		}
		case 'SHCreateShellItemArrayFromIDLists': {
			// HRESULT SHCreateShellItemArrayFromIDLists(cidl, rgpidl, ppsiItemArray) -> 3 stdcall args
			const ppsi = readArg(cpu, 2);
			if (ppsi !== 0) mem.writeU32(ppsi, 0);
			returnStdcall(cpu, E_NOTIMPL, 3);
			return true;
		}
		case 'Ordinal#902':
		case 'Ordinal#906':
			// Win7/10 shell32 ordinals #902 / #906 (0 stdcall args)
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#907':
			returnStdcall(cpu, E_NOTIMPL, 2);
			return true;
		case 'Ordinal#885': // RunInstallUninstallStubs / RunOnceEx(flags) -> 1 arg
		case 'Ordinal#899': // SetExplorerServerMode(mode) -> 1 arg, S_OK
			returnStdcall(cpu, S_OK, 1);
			return true;
		case 'SHBindToObject': {
			// HRESULT SHBindToObject(IShellFolder *psf, PCUIDLIST_ABSOLUTE pidl, IBindCtx *pbc, REFIID riid, void **ppv)
			const ppv = readArg(cpu, 4);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, E_NOTIMPL, 5);
			return true;
		}
		case 'SHGetKnownFolderIDList': {
			const ppidl = readArg(cpu, 3);
			if (ppidl !== 0) mem.writeU32(ppidl, createEmptyPidl(mem));
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'SHGetFolderLocation': {
			// HRESULT SHGetFolderLocation(HWND hwnd, int csidl, HANDLE hToken, DWORD dwFlags, PIDLIST_ABSOLUTE *ppidl)
			const ppidl = readArg(cpu, 4);
			if (ppidl !== 0) writePtrValue(cpu, mem, ppidl, createEmptyPidl(mem));
			returnStdcall(cpu, S_OK, 5);
			return true;
		}
		case 'SHGetFolderPathEx': {
			const pszPath = readArg(cpu, 3);
			const cchPath = readArg(cpu, 4) | 0;
			if (pszPath !== 0 && cchPath > 0) mem.writeWString(pszPath, 'C:\\WINDOWS', cchPath);
			returnStdcall(cpu, S_OK, 5);
			return true;
		}
		default:
			return false;
	}
}

// =============================================================================
// 5. uxtheme.dll & themeui.dll ordinals and DPI helpers
// =============================================================================

function dispatchUxthemeExplorer(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	switch (fn) {
		case 'IsCompositionActive':
			// Report DWM / Aero Glass composition active for Win7/8.1/10/11 shells.
			returnStdcall(cpu, 1, 0);
			return true;
		case 'GetThemeRect': {
			const pRect = readArg(cpu, 4) >>> 0;
			if (pRect !== 0 && mem.isMapped(pRect, 16)) {
				mem.zero(pRect, 16);
			}
			returnStdcall(cpu, S_OK, 5);
			return true;
		}
		case 'GetThemeBackgroundExtent': {
			const pContentRect = readArg(cpu, 4) >>> 0;
			const pExtentRect = readArg(cpu, 5) >>> 0;
			if (pContentRect !== 0 && pExtentRect !== 0 && mem.isMapped(pContentRect, 16) && mem.isMapped(pExtentRect, 16)) {
				mem.writeBytes(pExtentRect, mem.readBytes(pContentRect, 16));
			}
			returnStdcall(cpu, S_OK, 6);
			return true;
		}
		case 'BufferedPaintInit':
		case 'BufferedPaintUnInit':
			returnStdcall(cpu, S_OK, 0);
			return true;
		case 'Ordinal#86':
		case 'Ordinal#98':
		case 'GetImmersiveUserColorSetPreference':
		case 'OpenNcThemeData':
		case 'Ordinal#118':
		case 'Ordinal#121':
		case 'Ordinal#122':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'Ordinal#104':
		case 'RefreshImmersiveColorPolicyState':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#106': // GetImmersiveColorNamedTypeByIndex / IsThemeActive helper (1 arg)
		case 'Ordinal#120':
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#126':
			returnStdcall(cpu, E_NOTIMPL, 9);
			return true;
		case 'OpenThemeDataForDpi':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#132': // ShouldAppsUseDarkMode()
		case 'Ordinal#136': // FlushMenuThemes()
		case 'Ordinal#138': // ShouldSystemUseDarkMode()
		case 'Ordinal#139': // IsDarkModeAllowedForApp()
			returnStdcall(cpu, 0, 0);
			return true;
		case 'Ordinal#135': // SetPreferredAppMode(mode)
		case 'Ordinal#137': // IsDarkModeAllowedForWindow(hwnd)
			returnStdcall(cpu, 0, 1);
			return true;
		case 'Ordinal#133': // AllowDarkModeForWindow(hwnd, allow)
			returnStdcall(cpu, 0, 2);
			return true;
		default:
			return false;
	}
}

// =============================================================================
// 6. dwmapi.dll, explorerframe.dll, slc.dll, shcore.dll, propsys.dll,
//    twinapi.appcore.dll, netapi32.dll, powrprof.dll, wtsapi32.dll,
//    winsta.dll, winbrand.dll, dui70.dll, WinRT core APIs
// =============================================================================

function dispatchWinRtString(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	const st = getExplorerState(mem);
	switch (fn) {
		case 'WindowsCreateString': {
			const srcPtr = readArg(cpu, 0);
			const len = readArg(cpu, 1);
			const outPtr = readArg(cpu, 2);
			if (outPtr === 0) {
				returnStdcall(cpu, E_INVALIDARG, 3);
				return true;
			}
			const text = srcPtr !== 0 && len > 0 ? mem.readWString(srcPtr, len).slice(0, len) : '';
			const bufAddr = mem.heapAlloc((text.length + 1) * 2, true);
			mem.writeWString(bufAddr, text);
			const handle = st.nextHStringId++;
			st.hstringTable.set(handle, { text, bufAddr, owned: true });
			mem.writeU32(outPtr, handle >>> 0);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'WindowsCreateStringReference': {
			const srcPtr = readArg(cpu, 0);
			const len = readArg(cpu, 1);
			const outPtr = readArg(cpu, 3);
			if (outPtr === 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			const text = srcPtr !== 0 && len > 0 ? mem.readWString(srcPtr, len).slice(0, len) : '';
			const handle = st.nextHStringId++;
			st.hstringTable.set(handle, { text, bufAddr: srcPtr, owned: false });
			mem.writeU32(outPtr, handle >>> 0);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'WindowsDeleteString': {
			const hstr = readArg(cpu, 0);
			const entry = st.hstringTable.get(hstr);
			if (entry) {
				if (entry.owned && entry.bufAddr !== 0) mem.heapFree(entry.bufAddr);
				st.hstringTable.delete(hstr);
			}
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'WindowsDuplicateString': {
			const hstr = readArg(cpu, 0);
			const outPtr = readArg(cpu, 1);
			if (outPtr === 0) {
				returnStdcall(cpu, E_INVALIDARG, 2);
				return true;
			}
			const entry = st.hstringTable.get(hstr);
			const text = entry ? entry.text : '';
			const bufAddr = mem.heapAlloc((text.length + 1) * 2, true);
			mem.writeWString(bufAddr, text);
			const handle = st.nextHStringId++;
			st.hstringTable.set(handle, { text, bufAddr, owned: true });
			mem.writeU32(outPtr, handle >>> 0);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'WindowsGetStringRawBuffer': {
			const hstr = readArg(cpu, 0);
			const lenPtr = readArg(cpu, 1);
			const entry = st.hstringTable.get(hstr);
			if (lenPtr !== 0) mem.writeU32(lenPtr, entry ? entry.text.length : 0);
			returnStdcall(cpu, entry ? entry.bufAddr : 0, 2);
			return true;
		}
		case 'WindowsCompareStringOrdinal': {
			const h1 = readArg(cpu, 0);
			const h2 = readArg(cpu, 1);
			const resPtr = readArg(cpu, 2);
			const s1 = st.hstringTable.get(h1)?.text ?? '';
			const s2 = st.hstringTable.get(h2)?.text ?? '';
			if (resPtr !== 0) mem.writeU32(resPtr, cmpStrings(s1, s2, false) >>> 0);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		case 'WindowsSubstringWithSpecifiedLength': {
			const hstr = readArg(cpu, 0);
			const start = readArg(cpu, 1);
			const len = readArg(cpu, 2);
			const outPtr = readArg(cpu, 3);
			if (outPtr === 0) {
				returnStdcall(cpu, E_INVALIDARG, 4);
				return true;
			}
			const sub = (st.hstringTable.get(hstr)?.text ?? '').slice(start, start + len);
			const bufAddr = mem.heapAlloc((sub.length + 1) * 2, true);
			mem.writeWString(bufAddr, sub);
			const handle = st.nextHStringId++;
			st.hstringTable.set(handle, { text: sub, bufAddr, owned: true });
			mem.writeU32(outPtr, handle >>> 0);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		case 'RoInitialize':
			returnStdcall(cpu, S_OK, 1);
			return true;
		case 'RoUninitialize':
			returnStdcall(cpu, 0, 0);
			return true;
		case 'RoGetActivationFactory': {
			const factoryPtr = readArg(cpu, 2);
			if (factoryPtr !== 0) mem.writeU32(factoryPtr, 0);
			returnStdcall(cpu, REGDB_E_CLASSNOTREG, 3);
			return true;
		}
		case 'RoActivateInstance': {
			const instPtr = readArg(cpu, 1);
			if (instPtr !== 0) mem.writeU32(instPtr, 0);
			returnStdcall(cpu, REGDB_E_CLASSNOTREG, 2);
			return true;
		}
		case 'RoOriginateError':
			returnStdcall(cpu, 0, 2);
			return true;
		case 'RoTransformError':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'SetRestrictedErrorInfo':
			returnStdcall(cpu, S_OK, 1);
			return true;
		case 'RoGetMatchingRestrictedErrorInfo': {
			const outPtr = readArg(cpu, 1);
			if (outPtr !== 0) mem.writeU32(outPtr, 0);
			returnStdcall(cpu, S_FALSE, 2);
			return true;
		}
		case 'RoCreatePropertySetSerializer':
			returnStdcall(cpu, E_NOTIMPL, 1);
			return true;
		default:
			return false;
	}
}

const SHLWAPI_EXPLORER_DLLS = new Set([
	'shlwapi.dll',
	'api-ms-win-shlwapi-winrt-storage-l1-1-1.dll',
	'api-ms-win-core-shlwapi-legacy-l1-1-0.dll',
	'api-ms-win-core-shlwapi-obsolete-l1-1-0.dll',
	'api-ms-win-core-registryuserspecific-l1-1-0.dll',
	'api-ms-win-core-string-l2-1-1.dll',
	'api-ms-win-core-url-l1-1-0.dll',
	'api-ms-win-core-path-l1-1-0.dll',
	'api-ms-win-shell-shdirectory-l1-1-0.dll',
]);

const DWM_RUNTIME_DLLS = new Set([
	'dwmcore.dll',
	'milcore.dll',
	'dwmredir.dll',
	'dwminit.dll',
	'udwm.dll',
	'coremessaging.dll',
	'win32u.dll',
	'dcomp.dll',
	'dxgi.dll',
	'imm32.dll',
	'msvcp_win.dll',
	'kernel32.dll',
	'user32.dll',
	'gdi32.dll',
]);

export function tryDispatchExplorerDll(
	dll: string,
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	const d = dll.toLowerCase();

	// 1. shlwapi.dll & shlwapi/path/url API-set forwarders
	if (SHLWAPI_EXPLORER_DLLS.has(d)) {
		return dispatchShlwapiExplorer(fn, cpu, mem, readArg, returnStdcall);
	}

	// 2. browseui.dll
	if (d === 'browseui.dll') {
		return dispatchBrowseui(fn, cpu, mem, readArg, returnStdcall);
	}

	// 3. shdocvw.dll
	if (d === 'shdocvw.dll') {
		return dispatchShdocvw(fn, cpu, mem, readArg, returnStdcall);
	}

	// 4. shell32.dll ordinals and explorer shell helpers
	if (d === 'shell32.dll') {
		return dispatchShell32Ordinals(fn, cpu, mem, readArg, returnStdcall);
	}

	// 5. uxtheme.dll ordinals & Win10 DPI export
	if (d === 'uxtheme.dll') {
		return dispatchUxthemeExplorer(fn, cpu, mem, readArg, returnStdcall);
	}

	// 6. themeui.dll
	if (d === 'themeui.dll') {
		if (fn === 'DllGetClassObject') {
			const ppv = readArg(cpu, 2);
			if (ppv !== 0) mem.writeU32(ppv, 0);
			returnStdcall(cpu, REGDB_E_CLASSNOTREG, 3);
			return true;
		}
		if (fn === 'DllCanUnloadNow') {
			returnStdcall(cpu, S_FALSE, 0);
			return true;
		}
		return false;
	}

	// 7. dwmapi.dll ordinals
	if (d === 'dwmapi.dll') {
		switch (fn) {
			case 'DwmEnableBlurBehindWindow':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'Ordinal#105':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'Ordinal#113':
				returnStdcall(cpu, S_OK, 5);
				return true;
			case 'Ordinal#114':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'Ordinal#124':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'Ordinal#127': {
				// DwmpGetColorizationParameters(DWM_COLORIZATION_PARAMS* params)
				const p = readArg(cpu, 0);
				if (p !== 0) {
					mem.writeU32(p + 0, 0x6b74b8fc); // ColorizationColor (Aero sky blue)
					mem.writeU32(p + 4, 0x6b74b8fc); // ColorizationAfterglow
					mem.writeU32(p + 8, 40); // ColorizationColorBalance
					mem.writeU32(p + 12, 40); // ColorizationAfterglowBalance
					mem.writeU32(p + 16, 40); // ColorizationBlurBalance
					mem.writeU32(p + 20, 40); // ColorizationGlassReflectionIntensity
					mem.writeU32(p + 24, 0); // ColorizationOpaqueBlend
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'Ordinal#138':
			case 'Ordinal#139':
			case 'Ordinal#140':
			case 'Ordinal#141':
			case 'Ordinal#159':
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	// 7b. DWM compositor runtime DLLs (dwmcore, dwmredir, dwminit, udwm, milcore,
	//     coremessaging, win32u, dcomp, dxgi, imm32, msvcp_win, and Win10/11 composition/d3dkmt API-sets)
	if (
		DWM_RUNTIME_DLLS.has(d) ||
		d.startsWith('api-ms-win-composition-') ||
		d.startsWith('api-ms-win-dx-d3dkmt-') ||
		d.startsWith('api-ms-win-rtcore-ntuser-private-')
	) {
		if (dispatchDwmRuntimeDll(d, fn, cpu, mem, readArg, returnStdcall)) return true;
	}

	// 8. explorerframe.dll
	if (d === 'explorerframe.dll') {
		if (fn === 'Ordinal#110' || fn === 'Ordinal#111') {
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}

	// 9. slc.dll (Software Licensing Client)
	if (d === 'slc.dll') {
		if (fn === 'SLGetWindowsInformationDWORD') {
			const pdwValue = readArg(cpu, 1);
			if (pdwValue !== 0) mem.writeU32(pdwValue, 1);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		if (fn === 'SLRegisterWindowsEvent' || fn === 'SLUnregisterWindowsEvent') {
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		return false;
	}

	// 10. shcore.dll & api-ms-win-shcore-*
	if (d === 'shcore.dll' || d.startsWith('api-ms-win-shcore-')) {
		switch (fn) {
			case 'SHTaskPoolAllowThreadOptOut':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'Ordinal#1':
				returnStdcall(cpu, E_NOTIMPL, 3);
				return true;
			case 'Ordinal#109':
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			case 'Ordinal#121':
				returnStdcall(cpu, ERROR_SUCCESS, 6);
				return true;
			case 'Ordinal#122':
				// SHRegGetValueFromHKCUHKLM(pszKey, pszValue, srrfFlags, pdwType, pvData, pcbData) -> 6 stdcall args
				returnStdcall(cpu, 2 /* ERROR_FILE_NOT_FOUND */, 6);
				return true;
			case 'Ordinal#123':
				// SHRegGetBoolValueFromHKCUHKLM(pszKey, pszValue, fDefault) -> 3 stdcall args
				returnStdcall(cpu, readArg(cpu, 2) ? 1 : 0, 3);
				return true;
			case 'Ordinal#126':
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			case 'Ordinal#142':
				returnStdcall(cpu, E_NOINTERFACE, 2);
				return true;
			case 'Ordinal#162':
				returnStdcall(cpu, 0, 7);
				return true;
			case 'Ordinal#170':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'Ordinal#174':
				returnStdcall(cpu, DRIVE_FIXED, 1);
				return true;
			case 'Ordinal#183': {
				const h = readArg(cpu, 0);
				returnStdcall(cpu, h, 3);
				return true;
			}
			case 'Ordinal#184': {
				const h = readArg(cpu, 0);
				returnStdcall(cpu, h, 2);
				return true;
			}
			case 'Ordinal#186':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'Ordinal#187': {
				const h = readArg(cpu, 0);
				if (h !== 0) mem.heapFree(h);
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'Ordinal#190':
			case 'Ordinal#192':
				returnStdcall(cpu, 0, 1);
				return true;
				case 'Ordinal#200': {
				const psz = readArg(cpu, 0);
				const pguid = readArg(cpu, 1);
				const ok = psz !== 0 && parseGuidString(mem.readWString(psz), mem, pguid);
				returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}
			case 'Ordinal#244':
				returnStdcall(cpu, 96, 1);
				return true;
			case 'GetDpiForMonitor': {
				const dpiX = readArg(cpu, 2);
				const dpiY = readArg(cpu, 3);
				if (dpiX !== 0) mem.writeU32(dpiX, 96);
				if (dpiY !== 0) mem.writeU32(dpiY, 96);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'SetProcessReference':
				returnStdcall(cpu, 0, 1);
				return true;
			case 'SHTaskPoolGetUniqueContext':
				// DWORD SHTaskPoolGetUniqueContext(void) -> 0 stdcall args, returns unique context id
				returnStdcall(cpu, 1, 0);
				return true;
			case 'SHTaskPoolQueueTask': {
				const ppToken = readArg(cpu, 5);
				if (ppToken !== 0) mem.writeU32(ppToken, 0);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'SetCurrentProcessExplicitAppUserModelID':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'SHSetValueW':
			case 'SHSetValueA':
			case 'SHDeleteValueW':
			case 'SHDeleteValueA':
				return dispatchShlwapiExplorer(fn, cpu, mem, readArg, returnStdcall);
			case 'SHGetValueW':
			case 'SHGetValueA': {
				// LSTATUS SHGetValueW(HKEY hkey, LPCWSTR pszSubKey, LPCWSTR pszValue,
				//   LPDWORD pdwType, void* pvData, LPDWORD pcbData)
				const isWide = fn === 'SHGetValueW';
				const hkey = readArg(cpu, 0) >>> 0;
				const subKeyPtr = readArg(cpu, 1);
				const valPtr = readArg(cpu, 2);
				const pdwType = readArg(cpu, 3);
				const pvData = readArg(cpu, 4);
				const pcbData = readArg(cpu, 5);
				const subKey = subKeyPtr !== 0 ? (isWide ? mem.readWString(subKeyPtr) : mem.readCString(subKeyPtr)) : '';
				const valName = valPtr !== 0 ? (isWide ? mem.readWString(valPtr) : mem.readCString(valPtr)) : '';
				const stored = getExplorerState(mem).shRegValues.get(`${hkey}|${subKey.toLowerCase()}|${valName.toLowerCase()}`);
				if (stored) {
					if (pdwType !== 0) mem.writeU32(pdwType, stored.type >>> 0);
					if (pcbData !== 0) {
						const avail = mem.readU32(pcbData);
						mem.writeU32(pcbData, stored.data.byteLength >>> 0);
						if (pvData !== 0) {
							if (avail < stored.data.byteLength) {
								returnStdcall(cpu, 234, 6); // ERROR_MORE_DATA
								return true;
							}
							if (stored.data.byteLength > 0) mem.writeBytes(pvData, stored.data);
						}
					} else if (pvData !== 0 && stored.data.byteLength > 0) {
						mem.writeBytes(pvData, stored.data);
					}
					returnStdcall(cpu, ERROR_SUCCESS, 6);
					return true;
				}
				if (subKey.toLowerCase().endsWith('windows nt\\currentversion\\winlogon') && valName.toLowerCase() === 'shell') {
					const shellVal = 'explorer.exe';
					const neededBytes = isWide ? (shellVal.length + 1) * 2 : shellVal.length + 1;
					if (pdwType !== 0) mem.writeU32(pdwType, 1); // REG_SZ
					if (pcbData !== 0) {
						const avail = mem.readU32(pcbData);
						mem.writeU32(pcbData, neededBytes);
						if (pvData !== 0) {
							if (avail < neededBytes) {
								returnStdcall(cpu, 234, 6); // ERROR_MORE_DATA
								return true;
							}
							if (isWide) mem.writeWString(pvData, shellVal, Math.floor(avail / 2));
							else mem.writeCString(pvData, shellVal, avail);
						}
					} else if (pvData !== 0) {
						if (isWide) mem.writeWString(pvData, shellVal);
						else mem.writeCString(pvData, shellVal);
					}
					returnStdcall(cpu, ERROR_SUCCESS, 6);
					return true;
				}
				returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 6);
				return true;
			}
			case 'SHRegGetValueW':
			case 'SHRegGetValueA': {
				// LSTATUS SHRegGetValueW(HKEY hkey, LPCWSTR pszSubKey, LPCWSTR pszValue,
				//   SRRF srrfFlags, LPDWORD pdwType, void* pvData, LPDWORD pcbData)
				const isWide = fn === 'SHRegGetValueW';
				const subKeyPtr = readArg(cpu, 1);
				const valPtr = readArg(cpu, 2);
				const pdwType = readArg(cpu, 4);
				const pvData = readArg(cpu, 5);
				const pcbData = readArg(cpu, 6);
				const subKey = subKeyPtr !== 0 ? (isWide ? mem.readWString(subKeyPtr) : mem.readCString(subKeyPtr)) : '';
				const valName = valPtr !== 0 ? (isWide ? mem.readWString(valPtr) : mem.readCString(valPtr)) : '';
				const normSub = subKey.toLowerCase();
				const normVal = valName.toLowerCase();
				if (normSub.endsWith('windows nt\\currentversion\\winlogon') && normVal === 'shell') {
					const shellVal = 'explorer.exe';
					const neededBytes = isWide ? (shellVal.length + 1) * 2 : shellVal.length + 1;
					if (pdwType !== 0) mem.writeU32(pdwType, 1); // REG_SZ
					if (pcbData !== 0) {
						const avail = mem.readU32(pcbData);
						mem.writeU32(pcbData, neededBytes);
						if (pvData !== 0) {
							if (avail < neededBytes) {
								returnStdcall(cpu, 234, 7); // ERROR_MORE_DATA
								return true;
							}
							if (isWide) mem.writeWString(pvData, shellVal, Math.floor(avail / 2));
							else mem.writeCString(pvData, shellVal, avail);
						}
					} else if (pvData !== 0) {
						if (isWide) mem.writeWString(pvData, shellVal);
						else mem.writeCString(pvData, shellVal);
					}
					returnStdcall(cpu, ERROR_SUCCESS, 7);
					return true;
				}
				returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 7);
				return true;
			}
			case 'SHUnicodeToAnsi':
			case 'SHAnsiToUnicode':
				return dispatchShlwapiExplorer(fn, cpu, mem, readArg, returnStdcall);
			default:
				if (!fn.startsWith('Ordinal#')) {
					return dispatchShlwapiExplorer(fn, cpu, mem, readArg, returnStdcall);
				}
				return false;
		}
	}

	// 11. propsys.dll extras
	if (d === 'propsys.dll') {
		switch (fn) {
			case 'InitVariantFromGUIDAsString':
			case 'InitVariantFromResource':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'PSPropertyBag_WriteDWORD':
			case 'PSPropertyBag_WriteStr':
				returnStdcall(cpu, S_OK, 3);
				return true;
			default:
				return false;
		}
	}

	// 12. twinapi.appcore.dll / twinapi.dll
	if (d === 'twinapi.appcore.dll' || d === 'twinapi.dll') {
		if (fn === 'DllGetActivationFactory') {
			const out = readArg(cpu, 1);
			if (out !== 0) mem.writeU32(out, 0);
			returnStdcall(cpu, REGDB_E_CLASSNOTREG, 2);
			return true;
		}
		returnStdcall(cpu, E_NOTIMPL, 1);
		return true;
	}

	// 13. netapi32.dll / netutils.dll / wkscli.dll
	if (d === 'netapi32.dll' || d === 'netutils.dll' || d === 'wkscli.dll') {
		switch (fn) {
			case 'NetApiBufferFree': {
				const buf = readArg(cpu, 0);
				if (buf !== 0) mem.heapFree(buf);
				returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}
			case 'NetGetJoinInformation': {
				const pNameBuf = readArg(cpu, 1);
				const pStatus = readArg(cpu, 2);
				if (pNameBuf !== 0) {
					const buf = mem.heapAlloc(32, true);
					mem.writeWString(buf, 'WORKGROUP');
					mem.writeU32(pNameBuf, buf >>> 0);
				}
				if (pStatus !== 0) mem.writeU32(pStatus, 2); // NetSetupWorkgroupName
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// 14. powrprof.dll
	if (d === 'powrprof.dll') {
		switch (fn) {
			case 'PowerDeterminePlatformRole':
				returnStdcall(cpu, 1, 0); // PlatformRoleDesktop
				return true;
			case 'GetPwrCapabilities': {
				const p = readArg(cpu, 0);
				if (p !== 0) mem.zero(p, 76);
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'CallNtPowerInformation': {
				const outBuf = readArg(cpu, 3);
				const outLen = readArg(cpu, 4);
				if (outBuf !== 0 && outLen > 0) mem.zero(outBuf, outLen);
				returnStdcall(cpu, 0, 5); // STATUS_SUCCESS
				return true;
			}
			default:
				return false;
		}
	}

	// 15. wtsapi32.dll & winsta.dll
	if (d === 'wtsapi32.dll') {
		switch (fn) {
			case 'WTSRegisterSessionNotification':
				returnStdcall(cpu, 1, 2);
				return true;
			case 'WTSUnRegisterSessionNotification':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'WTSFreeMemory': {
				const p = readArg(cpu, 0);
				if (p !== 0) mem.heapFree(p);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'WTSQuerySessionInformationW': {
				const ppBuf = readArg(cpu, 3);
				const pBytes = readArg(cpu, 4);
				if (ppBuf !== 0) mem.writeU32(ppBuf, 0);
				if (pBytes !== 0) mem.writeU32(pBytes, 0);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			default:
				return false;
		}
	}
	if (d === 'winsta.dll' || d === 'ext-ms-win-session-winsta-l1-1-0.dll') {
		switch (fn) {
			case 'WinStationRegisterConsoleNotification':
				returnStdcall(cpu, 1, 3);
				return true;
			case 'WinStationSetInformationW':
				returnStdcall(cpu, 1, 4);
				return true;
			case 'WinStationDisconnect':
				returnStdcall(cpu, 0, 3);
				return true;
			case 'WinStationIsSessionRemoteable': {
				const pOut = readArg(cpu, 2);
				if (pOut !== 0) mem.writeU32(pOut, 0);
				returnStdcall(cpu, 1, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// 16. winbrand.dll, dui70.dll, sndvolsso.dll, appresolver.dll
	if (d === 'winbrand.dll') {
		if (fn === 'BrandingFormatString') {
			const fmtPtr = readArg(cpu, 0);
			const text = fmtPtr !== 0 ? mem.readWString(fmtPtr) : 'vibeOS';
			const buf = mem.heapAlloc((text.length + 1) * 2, true);
			mem.writeWString(buf, text);
			returnStdcall(cpu, buf, 1);
			return true;
		}
		if (fn === 'BrandingLoadImage') {
			returnStdcall(cpu, 0, 6);
			return true;
		}
		return false;
	}
	if (d === 'dui70.dll') {
		switch (fn) {
			case 'InitProcessPriv': {
				// Win7 (uVersion <= 8) takes 4 args (@16); Win8.1+ (uVersion >= 14) takes 5 args (@20).
				const uVersion = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, S_OK, uVersion >= 14 ? 5 : 4);
				return true;
			}
			case 'UnInitProcessPriv':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'InitThread':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'UnInitThread':
			case 'SkipDLLUnloadInitChecks':
				returnStdcall(cpu, S_OK, 0);
				return true;
			default:
				return false;
		}
	}
	if (d === 'sndvolsso.dll') {
		if (fn === 'Ordinal#1' || fn === 'Ordinal#2' || fn === 'Ordinal#3' || fn === 'Ordinal#4') {
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}
	if (d === 'appresolver.dll') {
		if (fn === 'Ordinal#1') {
			returnStdcall(cpu, E_NOTIMPL, 2);
			return true;
		}
		return false;
	}

	// 17. Win10 WinRT core APIs (also reachable when api-ms-win-core-winrt-* resolves to kernel32.dll)
	if (
		d === 'api-ms-win-core-winrt-l1-1-0.dll' ||
		d === 'api-ms-win-core-winrt-string-l1-1-0.dll' ||
		d === 'api-ms-win-core-winrt-error-l1-1-0.dll' ||
		d === 'api-ms-win-core-winrt-error-l1-1-1.dll' ||
		d === 'api-ms-win-core-winrt-propertysetprivate-l1-1-1.dll' ||
		d === 'combase.dll' ||
		d === 'kernel32.dll'
	) {
		if (dispatchWinRtString(fn, cpu, mem, readArg, returnStdcall)) return true;
	}

	// 18. Win10 storage / settingsync internal forwarders
	if (d === 'api-ms-win-storage-exports-internal-l1-1-0.dll') {
		switch (fn) {
			case 'GetThreadFlags': {
				const out = readArg(cpu, 1);
				if (out !== 0) mem.writeU32(out, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'SetThreadFlags':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'SHGetKnownFolderIDList': {
				const ppidl = readArg(cpu, 3);
				if (ppidl !== 0) mem.writeU32(ppidl, createEmptyPidl(mem));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'SHGetFolderPathEx': {
				const pszPath = readArg(cpu, 3);
				const cchPath = readArg(cpu, 4) | 0;
				if (pszPath !== 0 && cchPath > 0) mem.writeWString(pszPath, 'C:\\WINDOWS', cchPath);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			default:
				return false;
		}
	}
	if (d === 'api-ms-onecoreuap-settingsync-status-l1-1-0.dll') {
		if (fn === 'IsSettingSyncEnabled' || fn === 'IsRoamingEnabled') {
			const out = readArg(cpu, 0);
			if (out !== 0) mem.writeU32(out, 0);
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}
	if (d === 'api-ms-win-stateseparation-helpers-l1-1-0.dll' && fn === 'GetPersistedRegistryLocationW') {
		const defPathPtr = readArg(cpu, 1);
		const outBuf = readArg(cpu, 2);
		const outSize = readArg(cpu, 3);
		const defPath = defPathPtr !== 0 ? mem.readWString(defPathPtr) : '';
		const needed = (defPath.length + 1) * 2;
		if (outBuf !== 0 && outSize >= needed) {
			mem.writeWString(outBuf, defPath);
			returnStdcall(cpu, ERROR_SUCCESS, 5);
		} else {
			returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 5);
		}
		return true;
	}

	if (d === 'comctl32.dll') {
		return dispatchComctl32Explorer(fn, cpu, mem, readArg, returnStdcall);
	}
	if (d === 'desk.cpl' || d === 'desk.cpl.dll') {
		if (fn === 'UpdateCharsetChanges') {
			returnStdcall(cpu, 1, 0);
			return true;
		}
		if (fn === 'UpdateUIfontsDueToDPIchange') {
			returnStdcall(cpu, 1, 2);
			return true;
		}
		return false;
	}
	if (d === 'bcp47langs.dll') {
		if (fn === 'SqmLanguageProfileData') {
			returnStdcall(cpu, S_OK, 0);
			return true;
		}
		return false;
	}
	if (d === 'winlangdb.dll') {
		if (fn === 'EnsureLanguageProfileExists') {
			returnStdcall(cpu, S_OK, 0);
			return true;
		}
		return false;
	}
	if (d === 'api-ms-win-oobe-notification-l1-1-0.dll') {
		if (fn === 'OOBEComplete') {
			const pComplete = readArg(cpu, 0);
			if (pComplete !== 0) mem.writeU32(pComplete, 1);
			returnStdcall(cpu, 1, 1);
			return true;
		}
		return false;
	}
	if (d === 'ninput.dll') {
		switch (fn) {
			case 'CreateInteractionContext': {
				const pCtx = readArg(cpu, 0) >>> 0;
				const st = getExplorerState(mem);
				const handle = st.nextInteractionCtxHandle;
				st.nextInteractionCtxHandle = (st.nextInteractionCtxHandle + 4) >>> 0;
				writePtrValue(cpu, mem, pCtx, handle);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'DestroyInteractionContext':
			case 'ResetInteractionContext':
			case 'StopInteractionContext':
			case 'ProcessBufferedPacketsInteractionContext':
			case 'Ordinal#2506':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'AddPointerInteractionContext':
			case 'RemovePointerInteractionContext':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'SetInteractionConfigurationInteractionContext':
			case 'RegisterOutputCallbackInteractionContext':
			case 'RegisterOutputCallbackInteractionContext2':
			case 'SetPropertyInteractionContext':
			case 'GetPropertyInteractionContext':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'SetPivotInteractionContext':
			case 'ProcessPointerFramesInteractionContext':
				returnStdcall(cpu, S_OK, 4);
				return true;
			default:
				if (fn === '' || fn.startsWith('Ordinal#')) {
					returnStdcall(cpu, S_OK, 1);
					return true;
				}
				return false;
		}
	}

	if (d === 'ntdll.dll') {
		const st = getExplorerState(mem);
		switch (fn) {
			case 'RtlIsStateSeparationEnabled':
				returnStdcall(cpu, 0, 0);
				return true;
			case 'NtQueryWnfStateData':
			case 'ZwQueryWnfStateData':
			case 'RtlQueryWnfStateData': {
				// NTSTATUS NtQueryWnfStateData(StateName, TypeId, ExplicitScope, ChangeStamp, Buffer, BufferSize)
				// no state is ever published here, so report change stamp 0 with an empty buffer:
				// a nonzero stamp with size 0 makes wil's wnf_query see a published state of the
				// wrong size and fail fast with E_UNEXPECTED (Windows 11 explorer.exe, logontasks)
				const pChangeStamp = readArg(cpu, 3) >>> 0;
				const pBufferSize = readArg(cpu, 5) >>> 0;
				if (pChangeStamp !== 0 && mem.isMapped(pChangeStamp, 4)) {
					mem.writeU32(pChangeStamp, 0);
				}
				if (pBufferSize !== 0 && mem.isMapped(pBufferSize, 4)) {
					mem.writeU32(pBufferSize, 0);
				}
				returnStdcall(cpu, 0, 6); // STATUS_SUCCESS
				return true;
			}
			case 'RtlSubscribeWnfStateChangeNotification': {
				const pSub = readArg(cpu, 0) >>> 0;
				const handle = st.nextWnfSubHandle;
				st.nextWnfSubHandle = (st.nextWnfSubHandle + 4) >>> 0;
				writePtrValue(cpu, mem, pSub, handle);
				returnStdcall(cpu, 0, 9); // STATUS_SUCCESS
				return true;
			}
			case 'RtlUnsubscribeWnfNotificationWaitForCompletion':
				returnStdcall(cpu, 0, 1);
				return true;
			case 'NtSetThreadExecutionState':
			case 'ZwSetThreadExecutionState': {
				const pPrev = readArg(cpu, 1) >>> 0;
				if (pPrev !== 0 && mem.isMapped(pPrev, 4)) {
					mem.writeU32(pPrev, 0x8000_0000); // ES_CONTINUOUS
				}
				returnStdcall(cpu, 0, 2); // STATUS_SUCCESS
				return true;
			}
			case 'NtPowerInformation':
			case 'ZwPowerInformation': {
				const outBuf = readArg(cpu, 3) >>> 0;
				const outLen = readArg(cpu, 4) >>> 0;
				if (outBuf !== 0 && outLen > 0 && outLen <= 65536 && mem.isMapped(outBuf, outLen)) {
					mem.zero(outBuf, outLen);
				}
				returnStdcall(cpu, 0, 5); // STATUS_SUCCESS
				return true;
			}
			case 'RtlQueryResourcePolicy': {
				const pOut = readArg(cpu, 2) >>> 0;
				if (pOut !== 0 && mem.isMapped(pOut, 4)) {
					mem.writeU32(pOut, 0);
				}
				returnStdcall(cpu, 0, 4); // STATUS_SUCCESS
				return true;
			}
			default:
				return false;
		}
	}

	if (fn === 'DllGetActivationFactory') {
		const ppFactory = readArg(cpu, 1);
		if (ppFactory !== 0) mem.writeU32(ppFactory, 0);
		returnStdcall(cpu, 0x8004_0111, 2); // CLASS_E_CLASSNOTAVAILABLE
		return true;
	}
	if (fn === 'DllGetClassObject') {
		const ppv = readArg(cpu, 2);
		if (ppv !== 0) mem.writeU32(ppv, 0);
		returnStdcall(cpu, 0x8004_0111, 3); // CLASS_E_CLASSNOTAVAILABLE
		return true;
	}

	return false;
}

// Keep unused error constant exported for callers/tests if needed
export { E_OUTOFMEMORY };

// =============================================================================
// comctl32.dll DSA / DPA / Subclass ordinals (#320..#342, #385..#388, #410..#413)
// =============================================================================

function dispatchComctl32Explorer(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	// struct _DSA { int cItem; void *aItem; int cItemAlloc; int cbItem; int cItemGrow; } (20 bytes)
	// struct _DPA { int cp; void **pp; HANDLE hHeap; int cpAlloc; int cpGrow; } (20 bytes)
	switch (fn) {
		case 'Ordinal#20':
			// comctl32!#20 (1 stdcall arg)
			returnStdcall(cpu, 1, 1);
			return true;
		case 'Ordinal#320':
		case 'DSA_Create': {
			const cbItem = Math.max(1, readArg(cpu, 0) | 0);
			const cItemGrow = Math.max(1, readArg(cpu, 1) | 0);
			const hdsa = mem.heapAlloc(20, true);
			mem.writeU32(hdsa + 0, 0); // cItem
			mem.writeU32(hdsa + 4, 0); // aItem
			mem.writeU32(hdsa + 8, 0); // cItemAlloc
			mem.writeU32(hdsa + 12, cbItem >>> 0);
			mem.writeU32(hdsa + 16, cItemGrow >>> 0);
			returnStdcall(cpu, hdsa, 2);
			return true;
		}
		case 'Ordinal#321':
		case 'DSA_Destroy': {
			const hdsa = readArg(cpu, 0);
			if (hdsa !== 0) {
				const aItem = mem.readU32(hdsa + 4);
				if (aItem !== 0) mem.heapFree(aItem);
				mem.heapFree(hdsa);
			}
			returnStdcall(cpu, 1, 1);
			return true;
		}
		case 'Ordinal#322':
		case 'DSA_GetItem': {
			const hdsa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			const pitem = readArg(cpu, 2);
			if (hdsa === 0 || pitem === 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			const cItem = mem.readI32(hdsa + 0);
			const aItem = mem.readU32(hdsa + 4);
			const cbItem = mem.readU32(hdsa + 12);
			if (idx < 0 || idx >= cItem || aItem === 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			mem.copyBlock(pitem, (aItem + idx * cbItem) >>> 0, cbItem);
			returnStdcall(cpu, 1, 3);
			return true;
		}
		case 'Ordinal#323':
		case 'DSA_GetItemPtr': {
			const hdsa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			if (hdsa === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const cItem = mem.readI32(hdsa + 0);
			const aItem = mem.readU32(hdsa + 4);
			const cbItem = mem.readU32(hdsa + 12);
			if (idx < 0 || idx >= cItem || aItem === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			returnStdcall(cpu, (aItem + idx * cbItem) >>> 0, 2);
			return true;
		}
		case 'Ordinal#324':
		case 'DSA_InsertItem': {
			const hdsa = readArg(cpu, 0);
			let idx = readArg(cpu, 1) | 0;
			const pitem = readArg(cpu, 2);
			if (hdsa === 0 || pitem === 0) {
				returnStdcall(cpu, 0xffff_ffff, 3);
				return true;
			}
			const cItem = mem.readI32(hdsa + 0);
			let aItem = mem.readU32(hdsa + 4);
			let cAlloc = mem.readI32(hdsa + 8);
			const cbItem = mem.readU32(hdsa + 12);
			const cGrow = Math.max(1, mem.readI32(hdsa + 16));
			if (idx < 0 || idx > cItem) idx = cItem;
			if (cItem + 1 > cAlloc) {
				const nextAlloc = Math.max(cAlloc + cGrow, cAlloc + (cAlloc >> 1));
				const nextBuf = mem.heapAlloc(nextAlloc * cbItem, true);
				if (aItem !== 0 && cItem > 0) {
					mem.copyBlock(nextBuf, aItem, cItem * cbItem);
					mem.heapFree(aItem);
				}
				aItem = nextBuf;
				cAlloc = nextAlloc;
				mem.writeU32(hdsa + 4, aItem);
				mem.writeU32(hdsa + 8, cAlloc >>> 0);
			}
			if (idx < cItem) {
				mem.copyBlock((aItem + (idx + 1) * cbItem) >>> 0, (aItem + idx * cbItem) >>> 0, (cItem - idx) * cbItem);
			}
			mem.copyBlock((aItem + idx * cbItem) >>> 0, pitem, cbItem);
			mem.writeU32(hdsa + 0, (cItem + 1) >>> 0);
			returnStdcall(cpu, idx >>> 0, 3);
			return true;
		}
		case 'Ordinal#325':
		case 'DSA_SetItem': {
			const hdsa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			const pitem = readArg(cpu, 2);
			if (hdsa === 0 || pitem === 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			const cItem = mem.readI32(hdsa + 0);
			const aItem = mem.readU32(hdsa + 4);
			const cbItem = mem.readU32(hdsa + 12);
			if (idx < 0 || idx >= cItem || aItem === 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			mem.copyBlock((aItem + idx * cbItem) >>> 0, pitem, cbItem);
			returnStdcall(cpu, 1, 3);
			return true;
		}
		case 'Ordinal#326':
		case 'DSA_DeleteItem': {
			const hdsa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			if (hdsa === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const cItem = mem.readI32(hdsa + 0);
			const aItem = mem.readU32(hdsa + 4);
			const cbItem = mem.readU32(hdsa + 12);
			if (idx < 0 || idx >= cItem || aItem === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			if (idx + 1 < cItem) {
				mem.copyBlock((aItem + idx * cbItem) >>> 0, (aItem + (idx + 1) * cbItem) >>> 0, (cItem - idx - 1) * cbItem);
			}
			mem.writeU32(hdsa + 0, (cItem - 1) >>> 0);
			returnStdcall(cpu, 1, 2);
			return true;
		}
		case 'Ordinal#327':
		case 'DSA_DeleteAllItems': {
			const hdsa = readArg(cpu, 0);
			if (hdsa !== 0) mem.writeU32(hdsa + 0, 0);
			returnStdcall(cpu, 1, 1);
			return true;
		}
		case 'Ordinal#328':
		case 'DPA_Create': {
			const cpGrow = Math.max(8, readArg(cpu, 0) | 0);
			const hdpa = mem.heapAlloc(20, true);
			mem.writeU32(hdpa + 0, 0);
			mem.writeU32(hdpa + 4, 0);
			mem.writeU32(hdpa + 8, 0);
			mem.writeU32(hdpa + 12, 0);
			mem.writeU32(hdpa + 16, cpGrow >>> 0);
			returnStdcall(cpu, hdpa, 1);
			return true;
		}
		case 'Ordinal#340':
		case 'DPA_CreateEx': {
			const cpGrow = Math.max(8, readArg(cpu, 0) | 0);
			const hHeap = readArg(cpu, 1);
			const hdpa = mem.heapAlloc(20, true);
			mem.writeU32(hdpa + 0, 0);
			mem.writeU32(hdpa + 4, 0);
			mem.writeU32(hdpa + 8, hHeap >>> 0);
			mem.writeU32(hdpa + 12, 0);
			mem.writeU32(hdpa + 16, cpGrow >>> 0);
			returnStdcall(cpu, hdpa, 2);
			return true;
		}
		case 'Ordinal#329':
		case 'DPA_Destroy': {
			const hdpa = readArg(cpu, 0);
			if (hdpa !== 0) {
				const pp = mem.readU32(hdpa + 4);
				if (pp !== 0) mem.heapFree(pp);
				mem.heapFree(hdpa);
			}
			returnStdcall(cpu, 1, 1);
			return true;
		}
		case 'Ordinal#330':
		case 'DPA_Grow': {
			const hdpa = readArg(cpu, 0);
			const cp = readArg(cpu, 1) | 0;
			if (hdpa === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const cpAlloc = mem.readI32(hdpa + 12);
			if (cp > cpAlloc) {
				const nextAlloc = Math.max(cp, cpAlloc + Math.max(8, mem.readI32(hdpa + 16)));
				const nextPp = mem.heapAlloc(nextAlloc * 4, true);
				const oldPp = mem.readU32(hdpa + 4);
				const curCp = mem.readI32(hdpa + 0);
				if (oldPp !== 0 && curCp > 0) {
					mem.copyBlock(nextPp, oldPp, curCp * 4);
					mem.heapFree(oldPp);
				}
				mem.writeU32(hdpa + 4, nextPp);
				mem.writeU32(hdpa + 12, nextAlloc >>> 0);
			}
			returnStdcall(cpu, 1, 2);
			return true;
		}
		case 'Ordinal#332':
		case 'DPA_GetPtr': {
			const hdpa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			if (hdpa === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const cp = mem.readI32(hdpa + 0);
			const pp = mem.readU32(hdpa + 4);
			if (idx < 0 || idx >= cp || pp === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			returnStdcall(cpu, mem.readU32((pp + idx * 4) >>> 0), 2);
			return true;
		}
		case 'Ordinal#333':
		case 'DPA_GetPtrIndex': {
			const hdpa = readArg(cpu, 0);
			const target = readArg(cpu, 1) >>> 0;
			if (hdpa === 0) {
				returnStdcall(cpu, 0xffff_ffff, 2);
				return true;
			}
			const cp = mem.readI32(hdpa + 0);
			const pp = mem.readU32(hdpa + 4);
			for (let i = 0; i < cp; i++) {
				if (mem.readU32((pp + i * 4) >>> 0) === target) {
					returnStdcall(cpu, i >>> 0, 2);
					return true;
				}
			}
			returnStdcall(cpu, 0xffff_ffff, 2);
			return true;
		}
		case 'Ordinal#334':
		case 'DPA_InsertPtr': {
			const hdpa = readArg(cpu, 0);
			let idx = readArg(cpu, 1) | 0;
			const ptr = readArg(cpu, 2) >>> 0;
			if (hdpa === 0) {
				returnStdcall(cpu, 0xffff_ffff, 3);
				return true;
			}
			const cp = mem.readI32(hdpa + 0);
			let pp = mem.readU32(hdpa + 4);
			let cpAlloc = mem.readI32(hdpa + 12);
			const cpGrow = Math.max(8, mem.readI32(hdpa + 16));
			if (idx < 0 || idx > cp) idx = cp;
			if (cp + 1 > cpAlloc) {
				const nextAlloc = Math.max(cpAlloc + cpGrow, cpAlloc + (cpAlloc >> 1));
				const nextPp = mem.heapAlloc(nextAlloc * 4, true);
				if (pp !== 0 && cp > 0) {
					mem.copyBlock(nextPp, pp, cp * 4);
					mem.heapFree(pp);
				}
				pp = nextPp;
				cpAlloc = nextAlloc;
				mem.writeU32(hdpa + 4, pp);
				mem.writeU32(hdpa + 12, cpAlloc >>> 0);
			}
			if (idx < cp) {
				mem.copyBlock((pp + (idx + 1) * 4) >>> 0, (pp + idx * 4) >>> 0, (cp - idx) * 4);
			}
			mem.writeU32((pp + idx * 4) >>> 0, ptr);
			mem.writeU32(hdpa + 0, (cp + 1) >>> 0);
			returnStdcall(cpu, idx >>> 0, 3);
			return true;
		}
		case 'Ordinal#335':
		case 'DPA_SetPtr': {
			const hdpa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			const ptr = readArg(cpu, 2) >>> 0;
			if (hdpa === 0 || idx < 0) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			const cp = mem.readI32(hdpa + 0);
			let pp = mem.readU32(hdpa + 4);
			let cpAlloc = mem.readI32(hdpa + 12);
			if (idx >= cpAlloc) {
				const nextAlloc = Math.max(idx + 1, cpAlloc + Math.max(8, mem.readI32(hdpa + 16)));
				const nextPp = mem.heapAlloc(nextAlloc * 4, true);
				if (pp !== 0 && cp > 0) {
					mem.copyBlock(nextPp, pp, cp * 4);
					mem.heapFree(pp);
				}
				pp = nextPp;
				mem.writeU32(hdpa + 4, pp);
				mem.writeU32(hdpa + 12, nextAlloc >>> 0);
			}
			mem.writeU32((pp + idx * 4) >>> 0, ptr);
			if (idx >= cp) mem.writeU32(hdpa + 0, (idx + 1) >>> 0);
			returnStdcall(cpu, 1, 3);
			return true;
		}
		case 'Ordinal#336':
		case 'DPA_DeletePtr': {
			const hdpa = readArg(cpu, 0);
			const idx = readArg(cpu, 1) | 0;
			if (hdpa === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const cp = mem.readI32(hdpa + 0);
			const pp = mem.readU32(hdpa + 4);
			if (idx < 0 || idx >= cp || pp === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const oldVal = mem.readU32((pp + idx * 4) >>> 0);
			if (idx + 1 < cp) {
				mem.copyBlock((pp + idx * 4) >>> 0, (pp + (idx + 1) * 4) >>> 0, (cp - idx - 1) * 4);
			}
			mem.writeU32(hdpa + 0, (cp - 1) >>> 0);
			returnStdcall(cpu, oldVal, 2);
			return true;
		}
		case 'Ordinal#337':
		case 'DPA_DeleteAllPtrs': {
			const hdpa = readArg(cpu, 0);
			if (hdpa !== 0) mem.writeU32(hdpa + 0, 0);
			returnStdcall(cpu, 1, 1);
			return true;
		}
		case 'Ordinal#338':
		case 'DPA_Sort':
			returnStdcall(cpu, 1, 3);
			return true;
		case 'Ordinal#339':
		case 'DPA_Search':
			returnStdcall(cpu, 0xffff_ffff, 6);
			return true;
		case 'Ordinal#342':
		case 'Str_SetPtrW': {
			const ppsz = readArg(cpu, 0);
			const psz = readArg(cpu, 1);
			if (ppsz === 0) {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			const oldPtr = mem.readU32(ppsz);
			if (oldPtr !== 0) mem.heapFree(oldPtr);
			if (psz === 0) {
				mem.writeU32(ppsz, 0);
			} else {
				const s = mem.readWString(psz);
				const buf = mem.heapAlloc((s.length + 1) * 2, true);
				mem.writeWString(buf, s);
				mem.writeU32(ppsz, buf);
			}
			returnStdcall(cpu, 1, 2);
			return true;
		}
		case 'Ordinal#385':
		case 'DPA_EnumCallback':
		case 'Ordinal#387':
		case 'DSA_EnumCallback':
			returnStdcall(cpu, 0, 3);
			return true;
		case 'Ordinal#386':
		case 'DPA_DestroyCallback':
		case 'Ordinal#388':
		case 'DSA_DestroyCallback': {
			const h = readArg(cpu, 0);
			if (h !== 0) {
				const buf = mem.readU32(h + 4);
				if (buf !== 0) mem.heapFree(buf);
				mem.heapFree(h);
			}
			returnStdcall(cpu, 0, 3);
			return true;
		}
		case 'Ordinal#410':
		case 'SetWindowSubclass':
			returnStdcall(cpu, 1, 4);
			return true;
		case 'Ordinal#411':
		case 'GetWindowSubclass': {
			const pData = readArg(cpu, 3);
			if (pData !== 0) mem.writeU32(pData, 0);
			returnStdcall(cpu, 0, 4);
			return true;
		}
		case 'Ordinal#412':
		case 'RemoveWindowSubclass':
			returnStdcall(cpu, 1, 3);
			return true;
		case 'Ordinal#413':
		case 'DefSubclassProc':
			returnStdcall(cpu, 0, 4);
			return true;
		default:
			return false;
	}
}

function writePtrValue(cpu: X86Cpu, mem: GuestMemory, addr: number, val: number): void {
	if (addr === 0) return;
	if ((cpu as unknown as { isX64?: boolean }).isX64) {
		mem.writeU64(addr, BigInt(val >>> 0));
	} else {
		mem.writeU32(addr, val >>> 0);
	}
}

function dispatchDwmRuntimeDll(
	d: string,
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: ExplorerReadArgFn,
	returnStdcall: ExplorerReturnStdcallFn,
): boolean {
	const st = getExplorerState(mem);
	// dwmcore.dll / milcore.dll
	if (d === 'dwmcore.dll' || d === 'milcore.dll') {
		switch (fn) {
			case 'MilCompositionEngine_Initialize':
			case 'MilCompositionEngine_UpdateSchedulerSettings':
			case 'MilChannel_CommitChannel':
			case 'MilChannel_GetMarshalType':
			case 'MilResource_SendCommand':
			case 'MilConnection_DestroyChannel':
			case 'MilConnection_HandleSfmEventOnPartition':
			case 'MilConnection_ClearSfmEventOnPartition':
			case 'MilComposition_WaitForNextMessage':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'MilConnection_CreateChannel': {
				const phChannel = readArg(cpu, 1);
				const handle = st.nextDwmSyntheticHandle;
				st.nextDwmSyntheticHandle = (st.nextDwmSyntheticHandle + 4) >>> 0;
				writePtrValue(cpu, mem, phChannel, handle);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'MilComposition_PeekNextMessage':
				returnStdcall(cpu, S_FALSE, 3);
				return true;
			default:
				return false;
		}
	}

	// dwmredir.dll / dwminit.dll / api-ms-win-composition-redirection-*
	if (d === 'dwmredir.dll' || d === 'dwminit.dll' || d.startsWith('api-ms-win-composition-redirection-')) {
		switch (fn) {
			case 'DwmInitializePort':
			case 'DwmInitializeEngine':
			case 'DwmInitializeTransport': {
				const pOut = readArg(cpu, 0);
				if (pOut !== 0 && mem.isMapped(pOut, 8)) {
					const handle = st.nextDwmSyntheticHandle;
					st.nextDwmSyntheticHandle = (st.nextDwmSyntheticHandle + 4) >>> 0;
					writePtrValue(cpu, mem, pOut, handle);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'DWMGhostInitialize':
			case 'DWMGhostShutdown':
			case 'DWMGhostSetInShutdown':
			case 'DWMGhostCleanup':
				returnStdcall(cpu, S_OK, 0);
				return true;
			case 'DwmShutdownTransport':
			case 'DwmVersionCheck':
			case 'DwmRedirectionManagerLockMemoryAllocations':
			case 'DwmRedirectionManagerEnableMMCSS':
			case 'DwmRedirectionManagerPlayingVideo':
			case 'DwmRedirectionManagerShutdown':
			case 'DwmRedirectionManagerShouldRemainOnHibernate':
			case 'DwmRedirectionManagerDispatchMessage':
			case 'DwmRedirectionManagerFailMessage':
			case 'DwmRedirectionManagerWaitForMultipleObjects':
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	// udwm.dll / api-ms-win-composition-windowmanager-*
	if (d === 'udwm.dll' || d.startsWith('api-ms-win-composition-windowmanager-')) {
		if (fn === 'Ordinal#101' || fn === 'DwmClientStartup') {
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}

	// coremessaging.dll
	if (d === 'coremessaging.dll') {
		if (fn === 'CoreUICreate' || fn === 'CoreUICreateEx') {
			const ppOut = readArg(cpu, 0);
			if (ppOut !== 0 && mem.isMapped(ppOut, 8)) {
				const obj = mem.heapAlloc(32, true);
				writePtrValue(cpu, mem, ppOut, obj);
			}
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}

	// win32u.dll
	if (d === 'win32u.dll') {
		if (fn === 'NtDesktopCaptureBits') {
			returnStdcall(cpu, 0, 8);
			return true;
		}
		if (fn === 'NtDCompositionGetFrameStatistics') {
			returnStdcall(cpu, 0, 2);
			return true;
		}
		return false;
	}

	// dxgi.dll
	if (d === 'dxgi.dll') {
		if (fn === 'DXGIDeclareAdapterRemovalSupport') {
			returnStdcall(cpu, S_OK, 0);
			return true;
		}
		return false;
	}

	// imm32.dll
	if (d === 'imm32.dll') {
		if (fn === 'ImmDisableIME') {
			returnStdcall(cpu, 1, 1);
			return true;
		}
		return false;
	}

	// msvcp_win.dll
	if (d === 'msvcp_win.dll') {
		if (fn === '_Query_perf_counter') {
			returnStdcall(cpu, (Date.now() * 10000) >>> 0, 0);
			return true;
		}
		if (fn === '_Query_perf_frequency') {
			returnStdcall(cpu, 10_000_000, 0);
			return true;
		}
		return false;
	}

	// D3DKMT (gdi32.dll or api-ms-win-dx-d3dkmt-*)
	if (d === 'gdi32.dll' || d.startsWith('api-ms-win-dx-d3dkmt-')) {
		switch (fn) {
			case 'D3DKMTSetProcessSchedulingPriorityClass':
				returnStdcall(cpu, 0, 2);
				return true;
			case 'D3DKMTCheckVidPnExclusiveOwnership':
			case 'D3DKMTEscape':
			case 'D3DKMTOpenAdapterFromLuid':
				returnStdcall(cpu, 0, 1);
				return true;
			default:
				return false;
		}
	}

	// user32.dll / api-ms-win-rtcore-ntuser-private-*
	if (d === 'user32.dll' || d.startsWith('api-ms-win-rtcore-ntuser-private-')) {
		switch (fn) {
			case 'DwmKernelStartup':
			case 'DwmStartRedirection':
			case 'DwmStopRedirection':
			case 'RegisterSessionPort':
			case 'UnregisterSessionPort':
				returnStdcall(cpu, 1, 2);
				return true;
			case 'GetCaretBlinkTime':
				returnStdcall(cpu, 530, 0);
				return true;
			case 'IsProcessDPIAware':
				returnStdcall(cpu, 1, 0);
				return true;
			case 'GetPointerDevices': {
				const pCount = readArg(cpu, 0) >>> 0;
				if (pCount !== 0 && mem.isMapped(pCount, 4)) mem.writeU32(pCount, 0);
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'SetGestureConfig':
				returnStdcall(cpu, 1, 5);
				return true;
			case 'RegisterPowerSettingNotification': {
				const handle = st.nextPowerNotifyHandle;
				st.nextPowerNotifyHandle = (st.nextPowerNotifyHandle + 4) >>> 0;
				returnStdcall(cpu, handle, 3);
				return true;
			}
			case 'UnregisterPowerSettingNotification':
			case 'RegisterShellHookWindow':
			case 'DeregisterShellHookWindow':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'GetLastInputInfo': {
				const plii = readArg(cpu, 0) >>> 0;
				if (plii !== 0 && mem.isMapped(plii, 8)) {
					mem.writeU32((plii + 4) >>> 0, (Date.now() & 0xffff_ffff) >>> 0);
				}
				returnStdcall(cpu, 1, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// kernel32.dll WER, ApiSet, SLIST, and Win7/10/11 explorer/cmd helpers
	if (d === 'kernel32.dll') {
		switch (fn) {
			case 'WerSetFlags':
			case 'WerSetMaxProcessHoldMilliseconds':
			case 'WerUnregisterCustomMetadata':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'WerRegisterCustomMetadata':
			case 'WerRegisterMemoryBlock':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'ApiSetQueryApiSetPresence': {
				const pPresent = readArg(cpu, 1);
				if (pPresent !== 0 && mem.isMapped(pPresent, 1)) {
					mem.writeU8(pPresent, 1);
				}
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'SetProcessDEPPolicy':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'SetProcessInformation':
				returnStdcall(cpu, 1, 4);
				return true;
			case 'OpenFileMappingW':
			case 'OpenFileMappingA':
				returnStdcall(cpu, 0, 3);
				return true;
			case 'InterlockedPushEntrySList': {
				// PSLIST_ENTRY InterlockedPushEntrySList(PSLIST_HEADER ListHead, PSLIST_ENTRY ListEntry)
				const head = readArg(cpu, 0) >>> 0;
				const entry = readArg(cpu, 1) >>> 0;
				if (head === 0 || entry === 0 || !mem.isMapped(head, 8) || !mem.isMapped(entry, 4)) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const prevFirst = mem.readU32(head);
				mem.writeU32(entry, prevFirst);
				mem.writeU32(head, entry);
				const depth = (mem.readU16((head + 4) >>> 0) + 1) & 0xffff;
				const seq = (mem.readU16((head + 6) >>> 0) + 1) & 0xffff;
				mem.writeU16((head + 4) >>> 0, depth);
				mem.writeU16((head + 6) >>> 0, seq);
				returnStdcall(cpu, prevFirst, 2);
				return true;
			}
			case 'InterlockedPopEntrySList': {
				const head = readArg(cpu, 0) >>> 0;
				if (head === 0 || !mem.isMapped(head, 8)) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const first = mem.readU32(head);
				if (first !== 0 && mem.isMapped(first, 4)) {
					const next = mem.readU32(first);
					mem.writeU32(head, next);
					const depth = Math.max(0, mem.readU16((head + 4) >>> 0) - 1) & 0xffff;
					const seq = (mem.readU16((head + 6) >>> 0) + 1) & 0xffff;
					mem.writeU16((head + 4) >>> 0, depth);
					mem.writeU16((head + 6) >>> 0, seq);
				}
				returnStdcall(cpu, first, 1);
				return true;
			}
			case 'InterlockedFlushSList': {
				const head = readArg(cpu, 0) >>> 0;
				if (head === 0 || !mem.isMapped(head, 8)) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const first = mem.readU32(head);
				mem.writeU32(head, 0);
				mem.writeU16((head + 4) >>> 0, 0);
				returnStdcall(cpu, first, 1);
				return true;
			}
			case 'QueryDepthSList': {
				const head = readArg(cpu, 0) >>> 0;
				const depth = head !== 0 && mem.isMapped(head, 6) ? mem.readU16((head + 4) >>> 0) : 0;
				returnStdcall(cpu, depth, 1);
				return true;
			}
			case 'GetLocaleInfoEx': {
				// int GetLocaleInfoEx(LPCWSTR lpLocaleName, LCTYPE LCType, LPWSTR lpLCData, int cchData)
				const lpLCData = readArg(cpu, 2) >>> 0;
				const cchData = readArg(cpu, 3) | 0;
				const val = 'en-US';
				if (lpLCData !== 0 && cchData > 0) {
					mem.writeWString(lpLCData, val, cchData);
				}
				returnStdcall(cpu, (val.length + 1) >>> 0, 4);
				return true;
			}
			case 'RegOpenKeyExW':
			case 'RegOpenKeyExA': {
				const isWide = fn === 'RegOpenKeyExW';
				const hKey = readArg(cpu, 0) >>> 0;
				const lpSubKey = readArg(cpu, 1) >>> 0;
				const phkResult = readArg(cpu, 4) >>> 0;
				const status = explorerRegOpenKey(mem, hKey, lpSubKey, phkResult, isWide, true);
				returnStdcall(cpu, status, 5);
				return true;
			}
			case 'RegQueryValueExW':
			case 'RegQueryValueExA': {
				const isWide = fn === 'RegQueryValueExW';
				const hKey = readArg(cpu, 0) >>> 0;
				const lpValueName = readArg(cpu, 1) >>> 0;
				const lpType = readArg(cpu, 3) >>> 0;
				const lpData = readArg(cpu, 4) >>> 0;
				const lpcbData = readArg(cpu, 5) >>> 0;
				const status = explorerRegQueryValueEx(mem, hKey, lpValueName, lpType, lpData, lpcbData, isWide);
				returnStdcall(cpu, status, 6);
				return true;
			}
			case 'RegCloseKey': {
				const hKey = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, explorerRegCloseKey(mem, hKey), 1);
				return true;
			}
			default:
				return false;
		}
	}

	return false;
}
