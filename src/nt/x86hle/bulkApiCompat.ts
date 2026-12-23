// Bulk Win32 API compatibility pack harvested from PE import table scans across
// all 104 vibeOS .vapp.br packages (2,481 unique PE binaries).
//
// Disjoint handle range: 0x6900_0001+ (never collides with kernel/GDI/security/modern DLLs).
// Exports:
//   - tryDispatchBulkApiCompat(cpu, mem, dll, fn): boolean
//   - resetBulkApiCompatState(): void

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { normalizeWin32DllName } from './win32ApiCatalog';
import {
	CANONICAL_LOCAL_APPDATA,
	CANONICAL_ROAMING_APPDATA,
	CANONICAL_USER_NAME,
	CANONICAL_USER_PROFILE,
} from './knownFolders';

// Common status constants
const S_OK = 0x0000_0000;
const S_FALSE = 0x0000_0001;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const E_FAIL = 0x8000_4005;
const E_NOTIMPL = 0x8000_4001;
const CO_E_CLASSSTRING = 0x8004_01f3;
const DISP_E_TYPEMISMATCH = 0x8002_0005;

const ERROR_SUCCESS = 0;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_NO_DATA = 232;
const ERROR_NO_MORE_ITEMS = 259;
const ERROR_NOT_CONNECTED = 2250;
const INVALID_HANDLE_VALUE = 0xffff_ffff;

const MMSYSERR_NOERROR = 0;
const ACMERR_NOTPOSSIBLE = 512;
const ICERR_OK = 0;
const ICERR_UNSUPPORTED = 0xffff_ffff;
const AVIERR_FILEREAD = 0x8004_406d;

// VARIANT type tags
const VT_EMPTY = 0;
const VT_NULL = 1;
const VT_I2 = 2;
const VT_I4 = 3;
const VT_R4 = 4;
const VT_R8 = 5;
const VT_BSTR = 8;
const VT_BOOL = 11;
const VT_UI1 = 17;
const VT_UI2 = 18;
const VT_UI4 = 19;

// Handle bases (disjoint from all other HLE modules)
const PRINTER_HANDLE_BASE = 0x6901_0000;
const IMC_HANDLE_BASE = 0x6902_0000;
const DEVINFO_HANDLE_BASE = 0x6903_0000;
const GDIPLUS_HANDLE_BASE = 0x6904_0000;
const PROPSHEET_HANDLE_BASE = 0x6905_0000;
const DSA_HANDLE_BASE = 0x6906_0000;
const DPA_HANDLE_BASE = 0x6907_0000;
const WNET_ENUM_BASE = 0x6908_0000;

interface PrinterState {
	name: string;
	inDoc: boolean;
	bytesWritten: number;
}

interface ImcState {
	open: boolean;
	conversionMode: number;
	sentenceMode: number;
}

interface DsaState {
	itemSize: number;
	items: Uint8Array[];
}

interface DpaState {
	items: number[];
}

interface GdiplusObjectState {
	kind: string;
	smoothingMode: number;
	interpolationMode: number;
	pixelOffsetMode: number;
	textHint: number;
	color: number;
}

let nextHandleSeq = 1;
const printers = new Map<number, PrinterState>();
const imcs = new Map<number, ImcState>();
const hwndToImc = new Map<number, number>();
const devInfos = new Set<number>();
const gdiplusObjects = new Map<number, GdiplusObjectState>();
const propSheetPages = new Set<number>();
const dsaMap = new Map<number, DsaState>();
const dpaMap = new Map<number, DpaState>();
const wnetEnums = new Set<number>();
const symProcesses = new Set<number>();
let symOptions = 0x0000_0002; // SYMOPT_UNDNAME
let symSearchPath = 'C:\\Windows\\System32';
let tempFileCounter = 1;
let cachedMallocPtr = 0;

export function resetBulkApiCompatState(): void {
	nextHandleSeq = 1;
	printers.clear();
	imcs.clear();
	hwndToImc.clear();
	devInfos.clear();
	gdiplusObjects.clear();
	propSheetPages.clear();
	dsaMap.clear();
	dpaMap.clear();
	wnetEnums.clear();
	symProcesses.clear();
	symOptions = 0x0000_0002;
	symSearchPath = 'C:\\Windows\\System32';
	tempFileCounter = 1;
	cachedMallocPtr = 0;
}

function allocHandle(base: number): number {
	return (base + nextHandleSeq++) >>> 0;
}

function readArg(cpu: X86Cpu, mem: GuestMemory, index: number): number {
	const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
	if (x64.isX64 && x64.readArg) {
		return x64.readArg(index);
	}
	return mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
}

function returnStdcall(cpu: X86Cpu, mem: GuestMemory, retVal: number, argCount: number): void {
	const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
	if (x64.isX64 && x64.returnX64) {
		x64.returnX64(retVal);
		return;
	}
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
	cpu.eax = retVal >>> 0;
	cpu.eip = retAddr;
}

function zeroMemory(mem: GuestMemory, addr: number, len: number): void {
	if (addr === 0 || len <= 0) return;
	for (let i = 0; i < len; i++) {
		mem.writeU8((addr + i) >>> 0, 0);
	}
}

// --- BSTR helpers (oleaut32) ---

function allocBstrFromText(mem: GuestMemory, text: string, forcedCharLen?: number): number {
	const charLen = forcedCharLen !== undefined ? Math.max(0, forcedCharLen) : text.length;
	const byteLen = charLen * 2;
	const raw = mem.heapAlloc(4 + byteLen + 2, true);
	if (raw === 0) return 0;
	mem.writeU32(raw, byteLen >>> 0);
	const bstr = (raw + 4) >>> 0;
	const copyLen = Math.min(text.length, charLen);
	for (let i = 0; i < copyLen; i++) {
		mem.writeU16((bstr + i * 2) >>> 0, text.charCodeAt(i));
	}
	mem.writeU16((bstr + byteLen) >>> 0, 0);
	return bstr;
}

function allocBstrFromBytes(mem: GuestMemory, srcPtr: number, byteLen: number): number {
	const safeLen = Math.max(0, byteLen | 0);
	const raw = mem.heapAlloc(4 + safeLen + 2, true);
	if (raw === 0) return 0;
	mem.writeU32(raw, safeLen >>> 0);
	const bstr = (raw + 4) >>> 0;
	if (srcPtr !== 0 && safeLen > 0) {
		const data = mem.readBytes(srcPtr, safeLen);
		mem.writeBytes(bstr, data);
	}
	mem.writeU16((bstr + safeLen) >>> 0, 0);
	return bstr;
}

function freeBstr(mem: GuestMemory, bstr: number): void {
	if (bstr <= 4) return;
	mem.heapFree((bstr - 4) >>> 0);
}

function readBstrText(mem: GuestMemory, bstr: number): string {
	if (bstr <= 4) return '';
	const byteLen = mem.readU32((bstr - 4) >>> 0);
	const charLen = Math.min(byteLen >>> 1, 65536);
	let out = '';
	for (let i = 0; i < charLen; i++) {
		out += String.fromCharCode(mem.readU16((bstr + i * 2) >>> 0));
	}
	return out;
}

// --- GUID helpers (ole32) ---

function formatGuid(mem: GuestMemory, guidPtr: number): string {
	const d1 = mem.readU32(guidPtr).toString(16).toUpperCase().padStart(8, '0');
	const d2 = mem.readU16((guidPtr + 4) >>> 0).toString(16).toUpperCase().padStart(4, '0');
	const d3 = mem.readU16((guidPtr + 6) >>> 0).toString(16).toUpperCase().padStart(4, '0');
	const b = mem.readBytes((guidPtr + 8) >>> 0, 8);
	const hex = (i: number) => b[i]!.toString(16).toUpperCase().padStart(2, '0');
	return `{${d1}-${d2}-${d3}-${hex(0)}${hex(1)}-${hex(2)}${hex(3)}${hex(4)}${hex(5)}${hex(6)}${hex(7)}}`;
}

function parseGuidString(str: string, mem: GuestMemory, outPtr: number): boolean {
	const m = str
		.trim()
		.match(/^\{?([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})\}?$/);
	if (!m) return false;
	mem.writeU32(outPtr, parseInt(m[1]!, 16) >>> 0);
	mem.writeU16((outPtr + 4) >>> 0, parseInt(m[2]!, 16) & 0xffff);
	mem.writeU16((outPtr + 6) >>> 0, parseInt(m[3]!, 16) & 0xffff);
	const tail = m[4]! + m[5]!;
	for (let i = 0; i < 8; i++) {
		mem.writeU8((outPtr + 8 + i) >>> 0, parseInt(tail.slice(i * 2, i * 2 + 2), 16) & 0xff);
	}
	return true;
}

// --- Synthetic IMalloc COM object for CoGetMalloc ---

function getOrCreateIMalloc(mem: GuestMemory): number {
	if (cachedMallocPtr !== 0) return cachedMallocPtr;
	// Layout: [0..3] vtablePtr, [4..39] 9 vtable slots, [40..120] x86 stdcall stubs
	const base = mem.heapAlloc(160, true);
	const vtable = (base + 4) >>> 0;
	const stubRetZero1 = (base + 44) >>> 0; // AddRef/Release/Free/HeapMinimize: return 1 or 0
	const stubQI = (base + 60) >>> 0;
	const stubRet1 = (base + 84) >>> 0;
	const stubRet0_2 = (base + 96) >>> 0;

	// QueryInterface(this, riid, ppv): *ppv = this; return S_OK
	const qiBytes = [
		0x8b, 0x44, 0x24, 0x0c, // mov eax, [esp+12] ; ppv
		0x85, 0xc0, // test eax, eax
		0x74, 0x06, // jz +6
		0x8b, 0x4c, 0x24, 0x04, // mov ecx, [esp+4] ; this
		0x89, 0x08, // mov [eax], ecx
		0x31, 0xc0, // xor eax, eax ; S_OK
		0xc2, 0x0c, 0x00, // ret 12
	];
	// AddRef / Release(this): return 1
	const ret1Bytes = [0xb8, 0x01, 0x00, 0x00, 0x00, 0xc2, 0x04, 0x00];
	// 1-arg void/zero stub (HeapMinimize): return 0
	const ret0_1Bytes = [0x31, 0xc0, 0xc2, 0x04, 0x00];
	// 2-arg stub (Alloc/Free/GetSize/DidAlloc): return 0
	const ret0_2Bytes = [0x31, 0xc0, 0xc2, 0x08, 0x00];
	// 3-arg stub (Realloc): return 0
	const stubRet0_3 = (base + 108) >>> 0;
	const ret0_3Bytes = [0x31, 0xc0, 0xc2, 0x0c, 0x00];

	mem.writeBytes(stubQI, new Uint8Array(qiBytes));
	mem.writeBytes(stubRet1, new Uint8Array(ret1Bytes));
	mem.writeBytes(stubRetZero1, new Uint8Array(ret0_1Bytes));
	mem.writeBytes(stubRet0_2, new Uint8Array(ret0_2Bytes));
	mem.writeBytes(stubRet0_3, new Uint8Array(ret0_3Bytes));

	mem.writeU32(base, vtable);
	mem.writeU32(vtable + 0, stubQI); // QueryInterface
	mem.writeU32(vtable + 4, stubRet1); // AddRef
	mem.writeU32(vtable + 8, stubRet1); // Release
	mem.writeU32(vtable + 12, stubRet0_2); // Alloc
	mem.writeU32(vtable + 16, stubRet0_3); // Realloc
	mem.writeU32(vtable + 20, stubRet0_2); // Free
	mem.writeU32(vtable + 24, stubRet0_2); // GetSize
	mem.writeU32(vtable + 28, stubRet0_2); // DidAlloc
	mem.writeU32(vtable + 32, stubRetZero1); // HeapMinimize

	cachedMallocPtr = base;
	return base;
}

// --- Environment expansion helper (kernel32) ---

const DEFAULT_ENV_VARS: Readonly<Record<string, string>> = {
	WINDIR: 'C:\\Windows',
	SYSTEMROOT: 'C:\\Windows',
	SYSTEMDRIVE: 'C:',
	TEMP: 'C:\\Windows\\Temp',
	TMP: 'C:\\Windows\\Temp',
	USERPROFILE: CANONICAL_USER_PROFILE,
	HOMEPATH: `\\Users\\${CANONICAL_USER_NAME}`,
	HOMEDRIVE: 'C:',
	APPDATA: CANONICAL_ROAMING_APPDATA,
	LOCALAPPDATA: CANONICAL_LOCAL_APPDATA,
	PROGRAMFILES: 'C:\\Program Files',
	'PROGRAMFILES(X86)': 'C:\\Program Files',
	COMMONPROGRAMFILES: 'C:\\Program Files\\Common Files',
	COMPUTERNAME: 'VIBEOS',
	USERNAME: CANONICAL_USER_NAME,
	COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
	OS: 'Windows_NT',
	PATH: 'C:\\Windows\\System32;C:\\Windows',
};

function expandEnvVars(input: string): string {
	return input.replace(/%([^%]+)%/g, (full, name: string) => {
		const val = DEFAULT_ENV_VARS[name.toUpperCase()];
		return val !== undefined ? val : full;
	});
}

// --- DLL dispatchers ---

function dispatchWinspool(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'OpenPrinterA':
		case 'OpenPrinterW': {
			const pName = readArg(cpu, mem, 0);
			const phPrinter = readArg(cpu, mem, 1);
			const name =
				pName !== 0
					? fn.endsWith('W')
						? mem.readWString(pName)
						: mem.readCString(pName)
					: 'Microsoft Print to PDF';
			const h = allocHandle(PRINTER_HANDLE_BASE);
			printers.set(h, { name: name || 'Microsoft Print to PDF', inDoc: false, bytesWritten: 0 });
			if (phPrinter !== 0) mem.writeU32(phPrinter, h);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'ClosePrinter': {
			const h = readArg(cpu, mem, 0);
			printers.delete(h);
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'GetDefaultPrinterA':
		case 'GetDefaultPrinterW': {
			const isWide = fn.endsWith('W');
			const bufPtr = readArg(cpu, mem, 0);
			const pcchBuf = readArg(cpu, mem, 1);
			const defName = 'Microsoft Print to PDF';
			const needed = defName.length + 1;
			if (pcchBuf === 0) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			const avail = mem.readU32(pcchBuf);
			if (bufPtr === 0 || avail < needed) {
				mem.writeU32(pcchBuf, needed);
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			if (isWide) mem.writeWString(bufPtr, defName, avail);
			else mem.writeCString(bufPtr, defName, avail);
			mem.writeU32(pcchBuf, needed);
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'EnumPrintersA':
		case 'EnumPrintersW': {
			const pcbNeeded = readArg(cpu, mem, 5);
			const pcReturned = readArg(cpu, mem, 6);
			if (pcbNeeded !== 0) mem.writeU32(pcbNeeded, 0);
			if (pcReturned !== 0) mem.writeU32(pcReturned, 0);
			returnStdcall(cpu, mem, 1, 7);
			return true;
		}
		case 'DocumentPropertiesA':
		case 'DocumentPropertiesW': {
			const isWide = fn.endsWith('W');
			const pDevModeOut = readArg(cpu, mem, 3);
			const fMode = readArg(cpu, mem, 5);
			const devModeSize = isWide ? 220 : 156;
			if (fMode === 0) {
				returnStdcall(cpu, mem, devModeSize, 6);
				return true;
			}
			if (pDevModeOut !== 0 && (fMode & 2) !== 0) {
				zeroMemory(mem, pDevModeOut, devModeSize);
				if (isWide) {
					mem.writeWString(pDevModeOut, 'Microsoft Print to PDF', 32);
					mem.writeU16((pDevModeOut + 64) >>> 0, 0x0401); // dmSpecVersion
					mem.writeU16((pDevModeOut + 68) >>> 0, devModeSize); // dmSize
					mem.writeU32((pDevModeOut + 72) >>> 0, 0x0000_0003); // DM_ORIENTATION | DM_PAPERSIZE
					mem.writeU16((pDevModeOut + 76) >>> 0, 1); // DMORIENT_PORTRAIT
					mem.writeU16((pDevModeOut + 78) >>> 0, 1); // DMPAPER_LETTER
					mem.writeU16((pDevModeOut + 84) >>> 0, 100); // dmScale
					mem.writeU16((pDevModeOut + 86) >>> 0, 1); // dmCopies
					mem.writeU16((pDevModeOut + 90) >>> 0, 600); // dmPrintQuality
				} else {
					mem.writeCString(pDevModeOut, 'Microsoft Print to PDF', 32);
					mem.writeU16((pDevModeOut + 32) >>> 0, 0x0401);
					mem.writeU16((pDevModeOut + 36) >>> 0, devModeSize);
					mem.writeU32((pDevModeOut + 40) >>> 0, 0x0000_0003);
					mem.writeU16((pDevModeOut + 44) >>> 0, 1);
					mem.writeU16((pDevModeOut + 46) >>> 0, 1);
					mem.writeU16((pDevModeOut + 52) >>> 0, 100);
					mem.writeU16((pDevModeOut + 54) >>> 0, 1);
					mem.writeU16((pDevModeOut + 58) >>> 0, 600);
				}
			}
			returnStdcall(cpu, mem, 1, 6); // IDOK
			return true;
		}
		case 'DeviceCapabilitiesA':
		case 'DeviceCapabilitiesW': {
			const fwCapability = readArg(cpu, mem, 2);
			let res = 0;
			if (fwCapability === 18) res = 999; // DC_COPIES
			else if (fwCapability === 32) res = 1; // DC_COLORDEVICE
			else if (fwCapability === 7) res = 0; // DC_DUPLEX
			returnStdcall(cpu, mem, res, 5);
			return true;
		}
		case 'StartDocPrinterA':
		case 'StartDocPrinterW': {
			const h = readArg(cpu, mem, 0);
			const st = printers.get(h);
			if (st) st.inDoc = true;
			returnStdcall(cpu, mem, 1, 3); // job ID 1
			return true;
		}
		case 'EndDocPrinter':
		case 'StartPagePrinter':
		case 'EndPagePrinter': {
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'WritePrinter': {
			const h = readArg(cpu, mem, 0);
			const cbBuf = readArg(cpu, mem, 2);
			const pcWritten = readArg(cpu, mem, 3);
			const st = printers.get(h);
			if (st) st.bytesWritten += cbBuf;
			if (pcWritten !== 0) mem.writeU32(pcWritten, cbBuf);
			returnStdcall(cpu, mem, 1, 4);
			return true;
		}
		default:
			return false;
	}
}

function dispatchImm32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'ImmGetContext': {
			const hwnd = readArg(cpu, mem, 0);
			let h = hwndToImc.get(hwnd);
			if (h === undefined) {
				h = allocHandle(IMC_HANDLE_BASE);
				imcs.set(h, { open: false, conversionMode: 0, sentenceMode: 0 });
				hwndToImc.set(hwnd, h);
			}
			returnStdcall(cpu, mem, h, 1);
			return true;
		}
		case 'ImmReleaseContext':
			returnStdcall(cpu, mem, 1, 2);
			return true;
		case 'ImmCreateContext': {
			const h = allocHandle(IMC_HANDLE_BASE);
			imcs.set(h, { open: false, conversionMode: 0, sentenceMode: 0 });
			returnStdcall(cpu, mem, h, 0);
			return true;
		}
		case 'ImmDestroyContext': {
			imcs.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'ImmAssociateContext': {
			const hwnd = readArg(cpu, mem, 0);
			const newImc = readArg(cpu, mem, 1);
			const prev = hwndToImc.get(hwnd) ?? 0;
			if (newImc === 0) hwndToImc.delete(hwnd);
			else hwndToImc.set(hwnd, newImc);
			returnStdcall(cpu, mem, prev, 2);
			return true;
		}
		case 'ImmAssociateContextEx': {
			const hwnd = readArg(cpu, mem, 0);
			const newImc = readArg(cpu, mem, 1);
			const flags = readArg(cpu, mem, 2);
			if (hwnd === 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const IACE_DEFAULT = 0x0010;
			const IACE_IGNORENOCONTEXT = 0x0020;
			if (flags & IACE_DEFAULT) {
				let h = hwndToImc.get(hwnd);
				if (!h) {
					h = allocHandle(IMC_HANDLE_BASE);
					imcs.set(h, { open: false, conversionMode: 0, sentenceMode: 0 });
					hwndToImc.set(hwnd, h);
				}
			} else if (!(flags & IACE_IGNORENOCONTEXT) || hwndToImc.has(hwnd)) {
				if (newImc === 0) hwndToImc.delete(hwnd);
				else hwndToImc.set(hwnd, newImc);
			}
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'ImmGetOpenStatus': {
			const st = imcs.get(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, st?.open ? 1 : 0, 1);
			return true;
		}
		case 'ImmSetOpenStatus': {
			const h = readArg(cpu, mem, 0);
			const fOpen = readArg(cpu, mem, 1) !== 0;
			const st = imcs.get(h);
			if (st) st.open = fOpen;
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'ImmGetConversionStatus': {
			const st = imcs.get(readArg(cpu, mem, 0));
			const pConv = readArg(cpu, mem, 1);
			const pSent = readArg(cpu, mem, 2);
			if (pConv !== 0) mem.writeU32(pConv, st?.conversionMode ?? 0);
			if (pSent !== 0) mem.writeU32(pSent, st?.sentenceMode ?? 0);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'ImmSetConversionStatus': {
			const st = imcs.get(readArg(cpu, mem, 0));
			if (st) {
				st.conversionMode = readArg(cpu, mem, 1);
				st.sentenceMode = readArg(cpu, mem, 2);
			}
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'ImmGetCompositionStringA':
		case 'ImmGetCompositionStringW':
			returnStdcall(cpu, mem, 0, 4);
			return true;
		case 'ImmSetCompositionWindow':
		case 'ImmSetCompositionFontA':
		case 'ImmSetCompositionFontW':
		case 'ImmGetCompositionFontA':
		case 'ImmGetCompositionFontW':
			returnStdcall(cpu, mem, 1, 2);
			return true;
		case 'ImmSetCandidateWindow': {
			const himc = readArg(cpu, mem, 0);
			const pCand = readArg(cpu, mem, 1);
			if (himc === 0 || pCand === 0 || mem.readU32(pCand) >= 4) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'ImmNotifyIME':
			returnStdcall(cpu, mem, 1, 4);
			return true;
		case 'ImmGetDefaultIMEWnd': {
			const hwnd = readArg(cpu, mem, 0);
			returnStdcall(cpu, mem, hwnd !== 0 ? hwnd : 0, 1);
			return true;
		}
		case 'ImmIsIME':
			returnStdcall(cpu, mem, 0, 1);
			return true;

		// Cicero (Text Services Framework) queries. The HLE has no TSF, which is a Windows install
		// with CUAS off: Cicero is not enabled or started in any thread, the text frame service
		// counts as disabled, and the toolbar and CoInit skip-mode calls have nothing to act on.
		// mspaint (XP and later) calls CtfImmIsCiceroEnabled at startup.
		case 'CtfImmIsCiceroEnabled':
		case 'CtfImmIsCiceroStartedInThread':
		case 'CtfImmEnterCoInitCountSkipMode':
		case 'CtfImmLeaveCoInitCountSkipMode':
		case 'CtfImmHideToolbarWnd':
			returnStdcall(cpu, mem, 0, 0);
			return true;
		case 'CtfImmIsTextFrameServiceDisabled':
		case 'ImmDisableLegacyIME':
			returnStdcall(cpu, mem, 1, 0);
			return true;
		case 'CtfImmCoUninitialize':
			returnStdcall(cpu, mem, 0, 0);
			return true;
		case 'CtfImmRestoreToolbarWnd':
		case 'CtfImmSetCiceroStartInThread':
		case 'CtfImmSetAppCompatFlags':
		case 'CtfImmLastEnabledWndDestroy':
			returnStdcall(cpu, mem, 0, 1);
			return true;
		case 'ImmDisableTextFrameService':
			// BOOL ImmDisableTextFrameService(DWORD idThread)
			returnStdcall(cpu, mem, 1, 1);
			return true;
		default:
			return false;
	}
}

function dispatchOleaut32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	// Normalize common oleaut32 ordinals to export names
	let name = fn;
	if (fn.startsWith('Ordinal#') || fn.startsWith('#')) {
		const ord = Number(fn.startsWith('Ordinal#') ? fn.slice(8) : fn.slice(1));
		const map: Record<number, string> = {
			2: 'SysAllocString',
			3: 'SysReAllocString',
			4: 'SysAllocStringLen',
			5: 'SysReAllocStringLen',
			6: 'SysFreeString',
			7: 'SysStringLen',
			8: 'VariantInit',
			9: 'VariantClear',
			10: 'VariantCopy',
			11: 'VariantCopyInd',
			12: 'VariantChangeType',
			15: 'SafeArrayCreate',
			16: 'SafeArrayDestroy',
			17: 'SafeArrayGetDim',
			18: 'SafeArrayGetElemsize',
			19: 'SafeArrayGetUBound',
			20: 'SafeArrayGetLBound',
			21: 'SafeArrayLock',
			22: 'SafeArrayUnlock',
			23: 'SafeArrayAccessData',
			24: 'SafeArrayUnaccessData',
			147: 'VariantChangeTypeEx',
			149: 'SysStringByteLen',
			150: 'SysAllocStringByteLen',
			184: 'SystemTimeToVariantTime',
			185: 'VariantTimeToSystemTime',
		};
		if (map[ord]) name = map[ord]!;
	}

	switch (name) {
		case 'SysAllocString': {
			const psz = readArg(cpu, mem, 0);
			if (psz === 0) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			const text = mem.readWString(psz);
			returnStdcall(cpu, mem, allocBstrFromText(mem, text), 1);
			return true;
		}
		case 'SysAllocStringLen': {
			const psz = readArg(cpu, mem, 0);
			const cch = readArg(cpu, mem, 1);
			const text = psz !== 0 ? mem.readWString(psz, cch) : '';
			returnStdcall(cpu, mem, allocBstrFromText(mem, text, cch), 2);
			return true;
		}
		case 'SysAllocStringByteLen': {
			const psz = readArg(cpu, mem, 0);
			const len = readArg(cpu, mem, 1);
			returnStdcall(cpu, mem, allocBstrFromBytes(mem, psz, len), 2);
			return true;
		}
		case 'SysReAllocString': {
			const pbstr = readArg(cpu, mem, 0);
			const psz = readArg(cpu, mem, 1);
			if (pbstr === 0) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			const old = mem.readU32(pbstr);
			const next = psz !== 0 ? allocBstrFromText(mem, mem.readWString(psz)) : 0;
			if (old !== 0) freeBstr(mem, old);
			mem.writeU32(pbstr, next);
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'SysReAllocStringLen': {
			const pbstr = readArg(cpu, mem, 0);
			const psz = readArg(cpu, mem, 1);
			const cch = readArg(cpu, mem, 2);
			if (pbstr === 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const old = mem.readU32(pbstr);
			const text = psz !== 0 ? mem.readWString(psz, cch) : '';
			const next = allocBstrFromText(mem, text, cch);
			if (old !== 0) freeBstr(mem, old);
			mem.writeU32(pbstr, next);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'SysFreeString': {
			freeBstr(mem, readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'SysStringLen': {
			const bstr = readArg(cpu, mem, 0);
			const len = bstr > 4 ? (mem.readU32((bstr - 4) >>> 0) >>> 1) : 0;
			returnStdcall(cpu, mem, len, 1);
			return true;
		}
		case 'SysStringByteLen': {
			const bstr = readArg(cpu, mem, 0);
			const len = bstr > 4 ? mem.readU32((bstr - 4) >>> 0) : 0;
			returnStdcall(cpu, mem, len, 1);
			return true;
		}
		case 'VariantInit': {
			zeroMemory(mem, readArg(cpu, mem, 0), 16);
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'VariantClear': {
			const pv = readArg(cpu, mem, 0);
			if (pv === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 1);
				return true;
			}
			const vt = mem.readU16(pv);
			if (vt === VT_BSTR) {
				freeBstr(mem, mem.readU32((pv + 8) >>> 0));
			}
			zeroMemory(mem, pv, 16);
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'VariantCopy':
		case 'VariantCopyInd': {
			const dest = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			if (dest === 0 || src === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			if (dest !== src) {
				const oldVt = mem.readU16(dest);
				if (oldVt === VT_BSTR) freeBstr(mem, mem.readU32((dest + 8) >>> 0));
				const bytes = mem.readBytes(src, 16);
				mem.writeBytes(dest, bytes);
				if (mem.readU16(src) === VT_BSTR) {
					const bstr = mem.readU32((src + 8) >>> 0);
					mem.writeU32((dest + 8) >>> 0, bstr !== 0 ? allocBstrFromText(mem, readBstrText(mem, bstr)) : 0);
				}
			}
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		case 'VariantChangeType':
		case 'VariantChangeTypeEx': {
			const isEx = name === 'VariantChangeTypeEx';
			const dest = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const targetVt = readArg(cpu, mem, isEx ? 4 : 3) & 0xffff;
			const argCount = isEx ? 5 : 4;
			if (dest === 0 || src === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, argCount);
				return true;
			}
			const srcVt = mem.readU16(src);
			if (srcVt === targetVt) {
				if (dest !== src) mem.writeBytes(dest, mem.readBytes(src, 16));
				returnStdcall(cpu, mem, S_OK, argCount);
				return true;
			}
			// Extract numeric/string value
			let numVal = 0;
			let strVal = '';
			if (srcVt === VT_I2) numVal = mem.readI16((src + 8) >>> 0);
			else if (srcVt === VT_I4) numVal = mem.readI32((src + 8) >>> 0);
			else if (srcVt === VT_UI1) numVal = mem.readU8((src + 8) >>> 0);
			else if (srcVt === VT_UI2) numVal = mem.readU16((src + 8) >>> 0);
			else if (srcVt === VT_UI4) numVal = mem.readU32((src + 8) >>> 0);
			else if (srcVt === VT_R4) numVal = mem.readF32((src + 8) >>> 0);
			else if (srcVt === VT_R8) numVal = mem.readF64((src + 8) >>> 0);
			else if (srcVt === VT_BOOL) numVal = mem.readI16((src + 8) >>> 0) !== 0 ? -1 : 0;
			else if (srcVt === VT_BSTR) {
				strVal = readBstrText(mem, mem.readU32((src + 8) >>> 0));
				numVal = Number(strVal.trim());
				if (Number.isNaN(numVal)) numVal = 0;
			}
			if (srcVt !== VT_BSTR) {
				strVal = srcVt === VT_EMPTY || srcVt === VT_NULL ? '' : String(numVal);
			}

			zeroMemory(mem, dest, 16);
			mem.writeU16(dest, targetVt);
			if (targetVt === VT_I2) mem.writeU16((dest + 8) >>> 0, numVal & 0xffff);
			else if (targetVt === VT_I4 || targetVt === VT_UI4) mem.writeU32((dest + 8) >>> 0, numVal >>> 0);
			else if (targetVt === VT_UI1) mem.writeU8((dest + 8) >>> 0, numVal & 0xff);
			else if (targetVt === VT_UI2) mem.writeU16((dest + 8) >>> 0, numVal & 0xffff);
			else if (targetVt === VT_R4) mem.writeF32((dest + 8) >>> 0, numVal);
			else if (targetVt === VT_R8) mem.writeF64((dest + 8) >>> 0, numVal);
			else if (targetVt === VT_BOOL) mem.writeU16((dest + 8) >>> 0, numVal !== 0 ? 0xffff : 0);
			else if (targetVt === VT_BSTR) mem.writeU32((dest + 8) >>> 0, allocBstrFromText(mem, strVal));
			else if (targetVt !== VT_EMPTY && targetVt !== VT_NULL) {
				returnStdcall(cpu, mem, DISP_E_TYPEMISMATCH, argCount);
				return true;
			}
			returnStdcall(cpu, mem, S_OK, argCount);
			return true;
		}
		case 'SafeArrayCreate': {
			const vt = readArg(cpu, mem, 0) & 0xffff;
			const cDims = readArg(cpu, mem, 1) & 0xffff;
			const rgsabound = readArg(cpu, mem, 2);
			const elemSize =
				vt === VT_UI1 ? 1 : vt === VT_I2 || vt === VT_UI2 || vt === VT_BOOL ? 2 : vt === VT_R8 ? 8 : 4;
			let totalElems = 1;
			for (let i = 0; i < cDims; i++) {
				const cElements = rgsabound !== 0 ? mem.readU32((rgsabound + i * 8) >>> 0) : 0;
				totalElems *= cElements;
			}
			const headerSize = 16 + Math.max(1, cDims) * 8;
			const psa = mem.heapAlloc(headerSize, true);
			const pvData = mem.heapAlloc(Math.max(16, totalElems * elemSize), true);
			if (psa === 0 || pvData === 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			mem.writeU16(psa + 0, cDims);
			mem.writeU16(psa + 2, 0); // fFeatures
			mem.writeU32(psa + 4, elemSize);
			mem.writeU32(psa + 8, 0); // cLocks
			mem.writeU32(psa + 12, pvData);
			if (rgsabound !== 0) {
				mem.writeBytes((psa + 16) >>> 0, mem.readBytes(rgsabound, cDims * 8));
			}
			returnStdcall(cpu, mem, psa, 3);
			return true;
		}
		case 'SafeArrayDestroy': {
			const psa = readArg(cpu, mem, 0);
			if (psa !== 0) {
				const pvData = mem.readU32((psa + 12) >>> 0);
				if (pvData !== 0) mem.heapFree(pvData);
				mem.heapFree(psa);
			}
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'SafeArrayGetDim': {
			const psa = readArg(cpu, mem, 0);
			returnStdcall(cpu, mem, psa !== 0 ? mem.readU16(psa) : 0, 1);
			return true;
		}
		case 'SafeArrayGetElemsize': {
			const psa = readArg(cpu, mem, 0);
			returnStdcall(cpu, mem, psa !== 0 ? mem.readU32((psa + 4) >>> 0) : 0, 1);
			return true;
		}
		case 'SafeArrayGetLBound':
		case 'SafeArrayGetUBound': {
			const psa = readArg(cpu, mem, 0);
			const nDim = readArg(cpu, mem, 1);
			const pOut = readArg(cpu, mem, 2);
			if (psa === 0 || nDim === 0 || pOut === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 3);
				return true;
			}
			const cDims = mem.readU16(psa);
			if (nDim > cDims) {
				returnStdcall(cpu, mem, E_INVALIDARG, 3);
				return true;
			}
			const boundOff = (psa + 16 + (cDims - nDim) * 8) >>> 0;
			const cElements = mem.readU32(boundOff);
			const lLbound = mem.readI32((boundOff + 4) >>> 0);
			const val = name === 'SafeArrayGetLBound' ? lLbound : lLbound + cElements - 1;
			mem.writeU32(pOut, val >>> 0);
			returnStdcall(cpu, mem, S_OK, 3);
			return true;
		}
		case 'SafeArrayLock': {
			const psa = readArg(cpu, mem, 0);
			if (psa !== 0) mem.writeU32((psa + 8) >>> 0, (mem.readU32((psa + 8) >>> 0) + 1) >>> 0);
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'SafeArrayUnlock': {
			const psa = readArg(cpu, mem, 0);
			if (psa !== 0) {
				const locks = mem.readU32((psa + 8) >>> 0);
				if (locks > 0) mem.writeU32((psa + 8) >>> 0, (locks - 1) >>> 0);
			}
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'SafeArrayAccessData': {
			const psa = readArg(cpu, mem, 0);
			const ppvData = readArg(cpu, mem, 1);
			if (psa === 0 || ppvData === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			mem.writeU32((psa + 8) >>> 0, (mem.readU32((psa + 8) >>> 0) + 1) >>> 0);
			mem.writeU32(ppvData, mem.readU32((psa + 12) >>> 0));
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		case 'SafeArrayUnaccessData': {
			const psa = readArg(cpu, mem, 0);
			if (psa !== 0) {
				const locks = mem.readU32((psa + 8) >>> 0);
				if (locks > 0) mem.writeU32((psa + 8) >>> 0, (locks - 1) >>> 0);
			}
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'SystemTimeToVariantTime': {
			const stPtr = readArg(cpu, mem, 0);
			const pvtime = readArg(cpu, mem, 1);
			if (stPtr === 0 || pvtime === 0) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			const yr = mem.readU16(stPtr + 0);
			const mo = mem.readU16(stPtr + 2);
			const dy = mem.readU16(stPtr + 6);
			const hr = mem.readU16(stPtr + 8);
			const mi = mem.readU16(stPtr + 10);
			const sc = mem.readU16(stPtr + 12);
			const ms = Date.UTC(yr, mo - 1, dy, hr, mi, sc);
			const oleEpoch = Date.UTC(1899, 11, 30, 0, 0, 0);
			mem.writeF64(pvtime, (ms - oleEpoch) / 86_400_000);
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'VariantTimeToSystemTime': {
			// VariantTimeToSystemTime(double vtime, LPSYSTEMTIME lpSystemTime) -> 3 stack slots (double = 2)
			const lo = readArg(cpu, mem, 0);
			const hi = readArg(cpu, mem, 1);
			const stPtr = readArg(cpu, mem, 2);
			const buf = new ArrayBuffer(8);
			const dv = new DataView(buf);
			dv.setUint32(0, lo, true);
			dv.setUint32(4, hi, true);
			const vtime = dv.getFloat64(0, true);
			if (stPtr === 0 || !Number.isFinite(vtime)) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const oleEpoch = Date.UTC(1899, 11, 30, 0, 0, 0);
			const d = new Date(oleEpoch + Math.round(vtime * 86_400_000));
			mem.writeU16(stPtr + 0, d.getUTCFullYear());
			mem.writeU16(stPtr + 2, d.getUTCMonth() + 1);
			mem.writeU16(stPtr + 4, d.getUTCDay());
			mem.writeU16(stPtr + 6, d.getUTCDate());
			mem.writeU16(stPtr + 8, d.getUTCHours());
			mem.writeU16(stPtr + 10, d.getUTCMinutes());
			mem.writeU16(stPtr + 12, d.getUTCSeconds());
			mem.writeU16(stPtr + 14, 0);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		default:
			return false;
	}
}

function dispatchOle32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'CLSIDFromString':
		case 'IIDFromString': {
			const lpsz = readArg(cpu, mem, 0);
			const outPtr = readArg(cpu, mem, 1);
			if (outPtr === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			if (lpsz === 0) {
				zeroMemory(mem, outPtr, 16);
				returnStdcall(cpu, mem, S_OK, 2);
				return true;
			}
			const ok = parseGuidString(mem.readWString(lpsz), mem, outPtr);
			returnStdcall(cpu, mem, ok ? S_OK : CO_E_CLASSSTRING, 2);
			return true;
		}
		case 'StringFromCLSID':
		case 'StringFromIID': {
			const guidPtr = readArg(cpu, mem, 0);
			const lplpsz = readArg(cpu, mem, 1);
			if (guidPtr === 0 || lplpsz === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			const str = formatGuid(mem, guidPtr);
			const buf = mem.heapAlloc((str.length + 1) * 2, true);
			if (buf === 0) {
				returnStdcall(cpu, mem, E_OUTOFMEMORY, 2);
				return true;
			}
			mem.writeWString(buf, str);
			mem.writeU32(lplpsz, buf);
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		case 'StringFromGUID2': {
			const guidPtr = readArg(cpu, mem, 0);
			const lpsz = readArg(cpu, mem, 1);
			const cchMax = readArg(cpu, mem, 2);
			if (guidPtr === 0 || lpsz === 0 || cchMax < 39) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const str = formatGuid(mem, guidPtr);
			mem.writeWString(lpsz, str, cchMax);
			returnStdcall(cpu, mem, str.length + 1, 3);
			return true;
		}
		case 'IsEqualGUID': {
			const g1 = readArg(cpu, mem, 0);
			const g2 = readArg(cpu, mem, 1);
			let eq = g1 !== 0 && g2 !== 0;
			if (eq) {
				for (let i = 0; i < 16; i += 4) {
					if (mem.readU32((g1 + i) >>> 0) !== mem.readU32((g2 + i) >>> 0)) {
						eq = false;
						break;
					}
				}
			}
			returnStdcall(cpu, mem, eq ? 1 : 0, 2);
			return true;
		}
		case 'ReleaseStgMedium': {
			const pmedium = readArg(cpu, mem, 0);
			if (pmedium !== 0) {
				const tymed = mem.readU32(pmedium);
				const handle = mem.readU32((pmedium + 4) >>> 0);
				const punk = mem.readU32((pmedium + 8) >>> 0);
				if (punk === 0 && handle !== 0 && (tymed === 1 || tymed === 2 || tymed === 32)) {
					mem.heapFree(handle);
				}
				zeroMemory(mem, pmedium, 12);
			}
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'PropVariantClear': {
			const pvar = readArg(cpu, mem, 0);
			if (pvar !== 0) {
				const vt = mem.readU16(pvar);
				if ((vt & 0x4000) === 0) {
					const ptr = mem.readU32((pvar + 8) >>> 0);
					if (vt === VT_BSTR) freeBstr(mem, ptr);
					else if ((vt === 30 || vt === 31 || vt === 72) && ptr !== 0) mem.heapFree(ptr); // VT_LPSTR, VT_LPWSTR, VT_CLSID
					else if (vt === 65) {
						const blobPtr = mem.readU32((pvar + 12) >>> 0);
						if (blobPtr !== 0) mem.heapFree(blobPtr);
					}
				}
				zeroMemory(mem, pvar, 16);
			}
			returnStdcall(cpu, mem, S_OK, 1);
			return true;
		}
		case 'CoGetMalloc': {
			const ppMalloc = readArg(cpu, mem, 1);
			if (ppMalloc === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			mem.writeU32(ppMalloc, getOrCreateIMalloc(mem));
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		case 'CLSIDFromProgID':
		case 'CLSIDFromProgIDEx': {
			const outPtr = readArg(cpu, mem, 1);
			if (outPtr !== 0) zeroMemory(mem, outPtr, 16);
			returnStdcall(cpu, mem, CO_E_CLASSSTRING, 2);
			return true;
		}
		default:
			return false;
	}
}

function dispatchShlwapiAndPath(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'StrToIntA':
		case 'StrToIntW': {
			const ptr = readArg(cpu, mem, 0);
			const s = ptr !== 0 ? (fn.endsWith('W') ? mem.readWString(ptr) : mem.readCString(ptr)) : '';
			const m = s.trimStart().match(/^[+-]?\d+/);
			const val = m ? parseInt(m[0]!, 10) : 0;
			returnStdcall(cpu, mem, val | 0, 1);
			return true;
		}
		case 'StrToIntExA':
		case 'StrToIntExW': {
			const ptr = readArg(cpu, mem, 0);
			const flags = readArg(cpu, mem, 1);
			const piRet = readArg(cpu, mem, 2);
			const s = ptr !== 0 ? (fn.endsWith('W') ? mem.readWString(ptr) : mem.readCString(ptr)).trimStart() : '';
			const allowHex = (flags & 1) !== 0;
			const m = allowHex ? s.match(/^(?:0[xX][0-9a-fA-F]+|[+-]?\d+)/) : s.match(/^[+-]?\d+/);
			if (!m) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const tok = m[0]!;
			const val = tok.startsWith('0x') || tok.startsWith('0X') ? parseInt(tok.slice(2), 16) : parseInt(tok, 10);
			if (piRet !== 0) mem.writeU32(piRet, val >>> 0);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'StrCmpW':
		case 'StrCmpIW': {
			const s1 = mem.readWString(readArg(cpu, mem, 0));
			const s2 = mem.readWString(readArg(cpu, mem, 1));
			const a = fn === 'StrCmpIW' ? s1.toLowerCase() : s1;
			const b = fn === 'StrCmpIW' ? s2.toLowerCase() : s2;
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnStdcall(cpu, mem, cmp | 0, 2);
			return true;
		}
		case 'StrCmpNW':
		case 'StrCmpNIW': {
			const n = readArg(cpu, mem, 2);
			const s1 = mem.readWString(readArg(cpu, mem, 0), n);
			const s2 = mem.readWString(readArg(cpu, mem, 1), n);
			const a = fn === 'StrCmpNIW' ? s1.toLowerCase() : s1;
			const b = fn === 'StrCmpNIW' ? s2.toLowerCase() : s2;
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnStdcall(cpu, mem, cmp | 0, 3);
			return true;
		}
		case 'StrChrA':
		case 'StrChrW':
		case 'StrChrIA':
		case 'StrChrIW': {
			const ptr = readArg(cpu, mem, 0);
			const ch = readArg(cpu, mem, 1) & (fn.endsWith('W') ? 0xffff : 0xff);
			if (ptr === 0) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			const isWide = fn.endsWith('W');
			const isI = fn.includes('I');
			const s = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
			const target = String.fromCharCode(ch);
			const idx = isI ? s.toLowerCase().indexOf(target.toLowerCase()) : s.indexOf(target);
			const res = idx >= 0 ? (ptr + idx * (isWide ? 2 : 1)) >>> 0 : 0;
			returnStdcall(cpu, mem, res, 2);
			return true;
		}
		case 'StrRChrA':
		case 'StrRChrW':
		case 'StrRChrIA':
		case 'StrRChrIW': {
			const start = readArg(cpu, mem, 0);
			const end = readArg(cpu, mem, 1);
			const ch = readArg(cpu, mem, 2) & (fn.endsWith('W') ? 0xffff : 0xff);
			if (start === 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const isWide = fn.endsWith('W');
			const isI = fn.includes('I');
			const maxChars = end > start ? ((end - start) >>> (isWide ? 1 : 0)) : 4096;
			const s = isWide ? mem.readWString(start, maxChars) : mem.readCString(start, maxChars);
			const target = String.fromCharCode(ch);
			const idx = isI ? s.toLowerCase().lastIndexOf(target.toLowerCase()) : s.lastIndexOf(target);
			const res = idx >= 0 ? (start + idx * (isWide ? 2 : 1)) >>> 0 : 0;
			returnStdcall(cpu, mem, res, 3);
			return true;
		}
		case 'StrDupA':
		case 'StrDupW': {
			const ptr = readArg(cpu, mem, 0);
			if (ptr === 0) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			const isWide = fn.endsWith('W');
			const s = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
			const dup = mem.heapAlloc((s.length + 1) * (isWide ? 2 : 1), true);
			if (dup !== 0) {
				if (isWide) mem.writeWString(dup, s);
				else mem.writeCString(dup, s);
			}
			returnStdcall(cpu, mem, dup, 1);
			return true;
		}
		case 'PathRemoveExtensionA':
		case 'PathRemoveExtensionW': {
			const ptr = readArg(cpu, mem, 0);
			if (ptr !== 0) {
				const isWide = fn.endsWith('W');
				const s = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
				const lastSlash = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
				const dot = s.lastIndexOf('.');
				if (dot > lastSlash) {
					const trimmed = s.slice(0, dot);
					if (isWide) mem.writeWString(ptr, trimmed);
					else mem.writeCString(ptr, trimmed);
				}
			}
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'PathStripToRootA':
		case 'PathStripToRootW': {
			const ptr = readArg(cpu, mem, 0);
			if (ptr === 0) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			const isWide = fn.endsWith('W');
			const s = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
			const m = s.match(/^([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/);
			if (!m) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			if (isWide) mem.writeWString(ptr, m[1]!);
			else mem.writeCString(ptr, m[1]!);
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'PathParseIconLocationA':
		case 'PathParseIconLocationW': {
			const ptr = readArg(cpu, mem, 0);
			if (ptr === 0) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			const isWide = fn.endsWith('W');
			const s = isWide ? mem.readWString(ptr) : mem.readCString(ptr);
			const comma = s.lastIndexOf(',');
			let iconIndex = 0;
			let pathPart = s;
			if (comma >= 0) {
				iconIndex = parseInt(s.slice(comma + 1).trim(), 10) || 0;
				pathPart = s.slice(0, comma).trim();
			}
			if (pathPart.startsWith('"') && pathPart.endsWith('"') && pathPart.length >= 2) {
				pathPart = pathPart.slice(1, -1);
			}
			if (isWide) mem.writeWString(ptr, pathPart);
			else mem.writeCString(ptr, pathPart);
			returnStdcall(cpu, mem, iconIndex | 0, 1);
			return true;
		}
		case 'PathCchAddBackslash': {
			const ptr = readArg(cpu, mem, 0);
			const cch = readArg(cpu, mem, 1);
			if (ptr === 0 || cch === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			const s = mem.readWString(ptr, cch);
			if (s.endsWith('\\')) {
				returnStdcall(cpu, mem, S_FALSE, 2);
				return true;
			}
			if (s.length + 2 > cch) {
				returnStdcall(cpu, mem, 0x8007_007a, 2); // STRSAFE_E_INSUFFICIENT_BUFFER
				return true;
			}
			mem.writeWString(ptr, s + '\\', cch);
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		case 'PathCchRemoveFileSpec': {
			const ptr = readArg(cpu, mem, 0);
			const cch = readArg(cpu, mem, 1);
			if (ptr === 0 || cch === 0) {
				returnStdcall(cpu, mem, E_INVALIDARG, 2);
				return true;
			}
			const s = mem.readWString(ptr, cch);
			const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
			if (idx < 0) {
				returnStdcall(cpu, mem, S_FALSE, 2);
				return true;
			}
			const trimmed = idx <= 2 && s[1] === ':' ? s.slice(0, idx + 1) : s.slice(0, idx);
			mem.writeWString(ptr, trimmed, cch);
			returnStdcall(cpu, mem, S_OK, 2);
			return true;
		}
		default:
			return false;
	}
}

function dispatchComctl32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	// Normalize common comctl32 ordinals
	let name = fn;
	if (fn.startsWith('Ordinal#') || fn.startsWith('#')) {
		const ord = Number(fn.startsWith('Ordinal#') ? fn.slice(8) : fn.slice(1));
		const map: Record<number, string> = {
			17: 'InitCommonControls',
			320: 'DSA_Create',
			321: 'DSA_Destroy',
			322: 'DSA_GetItem',
			323: 'DSA_GetItemPtr',
			324: 'DSA_InsertItem',
			325: 'DSA_SetItem',
			326: 'DSA_DeleteItem',
			327: 'DSA_DeleteAllItems',
			328: 'DPA_Create',
			329: 'DPA_Destroy',
			332: 'DPA_GetPtr',
			334: 'DPA_InsertPtr',
			335: 'DPA_SetPtr',
			336: 'DPA_DeletePtr',
			337: 'DPA_DeleteAllPtrs',
		};
		if (map[ord]) name = map[ord]!;
	}

	switch (name) {
		case 'InitCommonControls':
			returnStdcall(cpu, mem, 0, 0);
			return true;
		case 'CreatePropertySheetPageA':
		case 'CreatePropertySheetPageW': {
			const h = allocHandle(PROPSHEET_HANDLE_BASE);
			propSheetPages.add(h);
			returnStdcall(cpu, mem, h, 1);
			return true;
		}
		case 'DestroyPropertySheetPage': {
			propSheetPages.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'PropertySheetA':
		case 'PropertySheetW':
			returnStdcall(cpu, mem, 0, 1);
			return true;
		case 'ImageList_BeginDrag':
			returnStdcall(cpu, mem, 1, 4);
			return true;
		case 'ImageList_EndDrag':
			returnStdcall(cpu, mem, 0, 0);
			return true;
		case 'ImageList_DragEnter':
			returnStdcall(cpu, mem, 1, 3);
			return true;
		case 'ImageList_DragMove':
			returnStdcall(cpu, mem, 1, 2);
			return true;
		case 'ImageList_DragLeave':
		case 'ImageList_DragShowNolock':
			returnStdcall(cpu, mem, 1, 1);
			return true;
		case 'ImageList_SetDragCursorImage':
			returnStdcall(cpu, mem, 1, 4);
			return true;
		case 'DSA_Create': {
			const cbItem = Math.max(1, readArg(cpu, mem, 0) | 0);
			const h = allocHandle(DSA_HANDLE_BASE);
			dsaMap.set(h, { itemSize: cbItem, items: [] });
			returnStdcall(cpu, mem, h, 2);
			return true;
		}
		case 'DSA_Destroy': {
			dsaMap.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'DSA_InsertItem': {
			const st = dsaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const pItem = readArg(cpu, mem, 2);
			if (!st || pItem === 0) {
				returnStdcall(cpu, mem, -1, 3);
				return true;
			}
			const copy = new Uint8Array(mem.readBytes(pItem, st.itemSize));
			const pos = idx < 0 || idx >= st.items.length ? st.items.length : idx;
			st.items.splice(pos, 0, copy);
			returnStdcall(cpu, mem, pos, 3);
			return true;
		}
		case 'DSA_GetItem': {
			const st = dsaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const pItem = readArg(cpu, mem, 2);
			if (!st || pItem === 0 || idx < 0 || idx >= st.items.length) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			mem.writeBytes(pItem, st.items[idx]!);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'DSA_SetItem': {
			const st = dsaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const pItem = readArg(cpu, mem, 2);
			if (!st || pItem === 0 || idx < 0 || idx >= st.items.length) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			st.items[idx] = new Uint8Array(mem.readBytes(pItem, st.itemSize));
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'DSA_DeleteItem': {
			const st = dsaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			if (!st || idx < 0 || idx >= st.items.length) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			st.items.splice(idx, 1);
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'DSA_DeleteAllItems': {
			const st = dsaMap.get(readArg(cpu, mem, 0));
			if (st) st.items.length = 0;
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'DPA_Create': {
			const h = allocHandle(DPA_HANDLE_BASE);
			dpaMap.set(h, { items: [] });
			returnStdcall(cpu, mem, h, 1);
			return true;
		}
		case 'DPA_Destroy': {
			dpaMap.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'DPA_InsertPtr': {
			const st = dpaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const ptr = readArg(cpu, mem, 2);
			if (!st) {
				returnStdcall(cpu, mem, -1, 3);
				return true;
			}
			const pos = idx < 0 || idx >= st.items.length ? st.items.length : idx;
			st.items.splice(pos, 0, ptr >>> 0);
			returnStdcall(cpu, mem, pos, 3);
			return true;
		}
		case 'DPA_GetPtr': {
			const st = dpaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const val = st && idx >= 0 && idx < st.items.length ? st.items[idx]! : 0;
			returnStdcall(cpu, mem, val, 2);
			return true;
		}
		case 'DPA_SetPtr': {
			const st = dpaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			const ptr = readArg(cpu, mem, 2);
			if (!st || idx < 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			while (st.items.length <= idx) st.items.push(0);
			st.items[idx] = ptr >>> 0;
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'DPA_DeletePtr': {
			const st = dpaMap.get(readArg(cpu, mem, 0));
			const idx = readArg(cpu, mem, 1) | 0;
			if (!st || idx < 0 || idx >= st.items.length) {
				returnStdcall(cpu, mem, 0, 2);
				return true;
			}
			const removed = st.items.splice(idx, 1)[0] ?? 0;
			returnStdcall(cpu, mem, removed, 2);
			return true;
		}
		case 'DPA_DeleteAllPtrs': {
			const st = dpaMap.get(readArg(cpu, mem, 0));
			if (st) st.items.length = 0;
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		default:
			return false;
	}
}

function dispatchKernel32Compat(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'DisableThreadLibraryCalls':
			returnStdcall(cpu, mem, 1, 1);
			return true;
		case 'IsBadReadPtr':
		case 'IsBadWritePtr':
		case 'IsBadStringPtrA':
		case 'IsBadStringPtrW': {
			const ptr = readArg(cpu, mem, 0);
			const len = readArg(cpu, mem, 1);
			const isBad = len > 0 && ptr < 0x10000 ? 1 : 0;
			returnStdcall(cpu, mem, isBad, 2);
			return true;
		}
		case 'IsBadCodePtr': {
			const ptr = readArg(cpu, mem, 0);
			returnStdcall(cpu, mem, ptr < 0x10000 ? 1 : 0, 1);
			return true;
		}
		case 'GetShortPathNameA':
		case 'GetShortPathNameW': {
			const isWide = fn.endsWith('W');
			const srcPtr = readArg(cpu, mem, 0);
			const dstPtr = readArg(cpu, mem, 1);
			const cchBuf = readArg(cpu, mem, 2);
			if (srcPtr === 0) {
				returnStdcall(cpu, mem, 0, 3);
				return true;
			}
			const s = isWide ? mem.readWString(srcPtr) : mem.readCString(srcPtr);
			if (dstPtr === 0 || cchBuf < s.length + 1) {
				returnStdcall(cpu, mem, s.length + 1, 3);
				return true;
			}
			if (isWide) mem.writeWString(dstPtr, s, cchBuf);
			else mem.writeCString(dstPtr, s, cchBuf);
			returnStdcall(cpu, mem, s.length, 3);
			return true;
		}
		case 'GetDiskFreeSpaceA':
		case 'GetDiskFreeSpaceW': {
			const pSectors = readArg(cpu, mem, 1);
			const pBytes = readArg(cpu, mem, 2);
			const pFree = readArg(cpu, mem, 3);
			const pTotal = readArg(cpu, mem, 4);
			if (pSectors !== 0) mem.writeU32(pSectors, 8);
			if (pBytes !== 0) mem.writeU32(pBytes, 512);
			if (pFree !== 0) mem.writeU32(pFree, 1_048_576); // ~4 GB free
			if (pTotal !== 0) mem.writeU32(pTotal, 2_097_152); // ~8 GB total
			returnStdcall(cpu, mem, 1, 5);
			return true;
		}
		case 'ExpandEnvironmentStringsA':
		case 'ExpandEnvironmentStringsW': {
			const isWide = fn.endsWith('W');
			const srcPtr = readArg(cpu, mem, 0);
			const dstPtr = readArg(cpu, mem, 1);
			const cchBuf = readArg(cpu, mem, 2);
			const src = srcPtr !== 0 ? (isWide ? mem.readWString(srcPtr) : mem.readCString(srcPtr)) : '';
			const expanded = expandEnvVars(src);
			const needed = expanded.length + 1;
			if (dstPtr !== 0 && cchBuf >= needed) {
				if (isWide) mem.writeWString(dstPtr, expanded, cchBuf);
				else mem.writeCString(dstPtr, expanded, cchBuf);
			}
			returnStdcall(cpu, mem, needed, 3);
			return true;
		}
		case 'GetTempFileNameA':
		case 'GetTempFileNameW': {
			const isWide = fn.endsWith('W');
			const pathPtr = readArg(cpu, mem, 0);
			const prefixPtr = readArg(cpu, mem, 1);
			const uUnique = readArg(cpu, mem, 2) & 0xffff;
			const outPtr = readArg(cpu, mem, 3);
			const dir = pathPtr !== 0 ? (isWide ? mem.readWString(pathPtr) : mem.readCString(pathPtr)) : 'C:\\Windows\\Temp';
			const prefix = (prefixPtr !== 0 ? (isWide ? mem.readWString(prefixPtr) : mem.readCString(prefixPtr)) : 'tmp').slice(0, 3);
			const id = uUnique !== 0 ? uUnique : (tempFileCounter++ & 0xffff) || 1;
			const sep = dir.endsWith('\\') || dir.endsWith('/') ? '' : '\\';
			const full = `${dir}${sep}${prefix}${id.toString(16).toUpperCase().padStart(4, '0')}.TMP`;
			if (outPtr !== 0) {
				if (isWide) mem.writeWString(outPtr, full, 260);
				else mem.writeCString(outPtr, full, 260);
			}
			returnStdcall(cpu, mem, id, 4);
			return true;
		}
		case 'CompareFileTime': {
			const p1 = readArg(cpu, mem, 0);
			const p2 = readArg(cpu, mem, 1);
			const t1 = p1 !== 0 ? mem.readU64(p1) : 0n;
			const t2 = p2 !== 0 ? mem.readU64(p2) : 0n;
			const cmp = t1 < t2 ? -1 : t1 > t2 ? 1 : 0;
			returnStdcall(cpu, mem, cmp | 0, 2);
			return true;
		}
		case 'FileTimeToDosDateTime': {
			const ftPtr = readArg(cpu, mem, 0);
			const pDate = readArg(cpu, mem, 1);
			const pTime = readArg(cpu, mem, 2);
			const ft = ftPtr !== 0 ? mem.readU64(ftPtr) : 0n;
			const unixMs = Number((ft - 116444736000000000n) / 10000n);
			const d = Number.isFinite(unixMs) && unixMs > 0 ? new Date(unixMs) : new Date(Date.UTC(2000, 0, 1));
			const year = Math.max(0, Math.min(127, d.getUTCFullYear() - 1980));
			const dosDate = ((year << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate()) & 0xffff;
			const dosTime = ((d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1)) & 0xffff;
			if (pDate !== 0) mem.writeU16(pDate, dosDate);
			if (pTime !== 0) mem.writeU16(pTime, dosTime);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'DosDateTimeToFileTime': {
			const dosDate = readArg(cpu, mem, 0) & 0xffff;
			const dosTime = readArg(cpu, mem, 1) & 0xffff;
			const ftPtr = readArg(cpu, mem, 2);
			const year = ((dosDate >> 9) & 0x7f) + 1980;
			const month = Math.max(1, (dosDate >> 5) & 0x0f);
			const day = Math.max(1, dosDate & 0x1f);
			const hour = (dosTime >> 11) & 0x1f;
			const min = (dosTime >> 5) & 0x3f;
			const sec = (dosTime & 0x1f) * 2;
			const unixMs = BigInt(Date.UTC(year, month - 1, day, hour, min, sec));
			const ft = unixMs * 10000n + 116444736000000000n;
			if (ftPtr !== 0) mem.writeU64(ftPtr, ft);
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'LocalFileTimeToFileTime':
		case 'FileTimeToLocalFileTime': {
			const src = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			if (src !== 0 && dst !== 0) {
				mem.writeU64(dst, mem.readU64(src));
			}
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		default:
			return false;
	}
}

function dispatchUser32Compat(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'OemToCharA':
		case 'CharToOemA': {
			const src = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			if (src !== 0 && dst !== 0) mem.writeCString(dst, mem.readCString(src));
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'OemToCharW':
		case 'CharToOemW': {
			const src = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			if (src !== 0 && dst !== 0) {
				const s = fn === 'OemToCharW' ? mem.readCString(src) : mem.readWString(src);
				if (fn === 'OemToCharW') mem.writeWString(dst, s);
				else mem.writeCString(dst, s);
			}
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'OemToCharBuffA':
		case 'CharToOemBuffA': {
			const src = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			const len = readArg(cpu, mem, 2);
			if (src !== 0 && dst !== 0 && len > 0) mem.writeBytes(dst, mem.readBytes(src, len));
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'GetMessageTime':
			returnStdcall(cpu, mem, Date.now() >>> 0, 0);
			return true;
		case 'LockWindowUpdate':
			returnStdcall(cpu, mem, 1, 1);
			return true;
		case 'WaitForInputIdle':
			returnStdcall(cpu, mem, 0, 2);
			return true;
		case 'ShowOwnedPopups':
			returnStdcall(cpu, mem, 1, 2);
			return true;
		case 'SetProcessDPIAware':
			returnStdcall(cpu, mem, 1, 0);
			return true;
		default:
			return false;
	}
}

function dispatchMpr(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		// the Windows 9x password cache: NT's mpr exports the names but answers WN_NOT_SUPPORTED;
		// the catalog fallback popped no arguments and the Plus! and Internet Explorer setups
		// on NT 4 crashed on the shifted stack
		case 'WNetGetCachedPassword':
		case 'WNetEnumCachedPasswords':
			returnStdcall(cpu, mem, 50, 5);
			return true;
		case 'WNetCachePassword':
			returnStdcall(cpu, mem, 50, 6);
			return true;
		case 'WNetRemoveCachedPassword':
			returnStdcall(cpu, mem, 50, 3);
			return true;
		case 'WNetGetConnectionA':
		case 'WNetGetConnectionW':
			returnStdcall(cpu, mem, ERROR_NOT_CONNECTED, 3);
			return true;
		case 'WNetGetUserA':
		case 'WNetGetUserW': {
			const isWide = fn.endsWith('W');
			const bufPtr = readArg(cpu, mem, 1);
			const lenPtr = readArg(cpu, mem, 2);
			const user = 'User';
			const needed = user.length + 1;
			if (lenPtr === 0) {
				returnStdcall(cpu, mem, ERROR_INSUFFICIENT_BUFFER, 3);
				return true;
			}
			const avail = mem.readU32(lenPtr);
			if (bufPtr === 0 || avail < needed) {
				mem.writeU32(lenPtr, needed);
				returnStdcall(cpu, mem, ERROR_INSUFFICIENT_BUFFER, 3);
				return true;
			}
			if (isWide) mem.writeWString(bufPtr, user, avail);
			else mem.writeCString(bufPtr, user, avail);
			mem.writeU32(lenPtr, needed);
			returnStdcall(cpu, mem, ERROR_SUCCESS, 3);
			return true;
		}
		case 'WNetOpenEnumA':
		case 'WNetOpenEnumW': {
			const phEnum = readArg(cpu, mem, 4);
			const h = allocHandle(WNET_ENUM_BASE);
			wnetEnums.add(h);
			if (phEnum !== 0) mem.writeU32(phEnum, h);
			returnStdcall(cpu, mem, ERROR_SUCCESS, 5);
			return true;
		}
		case 'WNetEnumResourceA':
		case 'WNetEnumResourceW': {
			const pCount = readArg(cpu, mem, 1);
			if (pCount !== 0) mem.writeU32(pCount, 0);
			returnStdcall(cpu, mem, ERROR_NO_MORE_ITEMS, 4);
			return true;
		}
		case 'WNetCloseEnum': {
			wnetEnums.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, ERROR_SUCCESS, 1);
			return true;
		}
		case 'WNetCancelConnection2A':
		case 'WNetCancelConnection2W':
			returnStdcall(cpu, mem, ERROR_NOT_CONNECTED, 3);
			return true;
		case 'WNetGetUniversalNameA':
		case 'WNetGetUniversalNameW':
			returnStdcall(cpu, mem, ERROR_NOT_CONNECTED, 4);
			return true;
		default:
			return false;
	}
}

function dispatchMediaAndLz(cpu: X86Cpu, mem: GuestMemory, dll: string, fn: string): boolean {
	if (dll === 'msacm32') {
		switch (fn) {
			case 'acmGetVersion':
				returnStdcall(cpu, mem, 0x0500_0000, 0);
				return true;
			case 'acmMetrics': {
				const pMetric = readArg(cpu, mem, 2);
				if (pMetric !== 0) mem.writeU32(pMetric, 0);
				returnStdcall(cpu, mem, MMSYSERR_NOERROR, 3);
				return true;
			}
			case 'acmDriverEnum':
				returnStdcall(cpu, mem, MMSYSERR_NOERROR, 3);
				return true;
			case 'acmStreamOpen':
				returnStdcall(cpu, mem, ACMERR_NOTPOSSIBLE, 8);
				return true;
			case 'acmStreamClose':
				returnStdcall(cpu, mem, MMSYSERR_NOERROR, 2);
				return true;
			default:
				return false;
		}
	}
	if (dll === 'msvfw32' || dll === 'vfw32') {
		switch (fn) {
			case 'ICInfo':
				returnStdcall(cpu, mem, 0, 3);
				return true;
			case 'ICOpen':
				returnStdcall(cpu, mem, 0, 3);
				return true;
			case 'ICClose':
				returnStdcall(cpu, mem, ICERR_OK, 1);
				return true;
			case 'ICSendMessage':
				returnStdcall(cpu, mem, ICERR_UNSUPPORTED, 4);
				return true;
			default:
				return false;
		}
	}
	if (dll === 'avifil32') {
		switch (fn) {
			case 'AVIFileInit':
			case 'AVIFileExit':
				returnStdcall(cpu, mem, 0, 0);
				return true;
			case 'AVIFileRelease':
				returnStdcall(cpu, mem, 0, 1);
				return true;
			case 'AVIFileOpenA':
			case 'AVIFileOpenW':
				returnStdcall(cpu, mem, AVIERR_FILEREAD, 4);
				return true;
			default:
				return false;
		}
	}
	if (dll === 'lz32') {
		switch (fn) {
			case 'GetExpandedNameA':
			case 'GetExpandedNameW': {
				const isWide = fn.endsWith('W');
				const src = readArg(cpu, mem, 0);
				const dst = readArg(cpu, mem, 1);
				if (src !== 0 && dst !== 0) {
					if (isWide) mem.writeWString(dst, mem.readWString(src));
					else mem.writeCString(dst, mem.readCString(src));
				}
				returnStdcall(cpu, mem, 1, 2);
				return true;
			}
			case 'LZInit':
				returnStdcall(cpu, mem, readArg(cpu, mem, 0), 1);
				return true;
			case 'LZClose':
				returnStdcall(cpu, mem, 0, 1);
				return true;
			default:
				return false;
		}
	}
	return false;
}

function dispatchSetupApi(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'SetupOpenInfFileA':
		case 'SetupOpenInfFileW':
			returnStdcall(cpu, mem, INVALID_HANDLE_VALUE, 4);
			return true;
		case 'SetupCloseInfFile':
			returnStdcall(cpu, mem, 0, 1);
			return true;
		case 'SetupDiGetClassDevsA':
		case 'SetupDiGetClassDevsW': {
			const h = allocHandle(DEVINFO_HANDLE_BASE);
			devInfos.add(h);
			returnStdcall(cpu, mem, h, 4);
			return true;
		}
		case 'SetupDiDestroyDeviceInfoList': {
			devInfos.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'SetupDiEnumDeviceInterfaces':
			returnStdcall(cpu, mem, 0, 5);
			return true;
		case 'SetupDiEnumDeviceInfo':
			returnStdcall(cpu, mem, 0, 3);
			return true;
		default:
			return false;
	}
}

function dispatchDbgHelp(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'SymInitialize':
		case 'SymInitializeW': {
			symProcesses.add(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'SymCleanup': {
			symProcesses.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 1, 1);
			return true;
		}
		case 'SymSetOptions': {
			symOptions = readArg(cpu, mem, 0) >>> 0;
			returnStdcall(cpu, mem, symOptions, 1);
			return true;
		}
		case 'SymGetOptions':
			returnStdcall(cpu, mem, symOptions, 0);
			return true;
		case 'SymSetSearchPath':
		case 'SymSetSearchPathW': {
			const ptr = readArg(cpu, mem, 1);
			if (ptr !== 0) {
				symSearchPath = fn.endsWith('W') ? mem.readWString(ptr) : mem.readCString(ptr);
			}
			returnStdcall(cpu, mem, 1, 2);
			return true;
		}
		case 'SymGetSearchPath':
		case 'SymGetSearchPathW': {
			const dst = readArg(cpu, mem, 1);
			const len = readArg(cpu, mem, 2);
			if (dst !== 0 && len > 0) {
				if (fn.endsWith('W')) mem.writeWString(dst, symSearchPath, len);
				else mem.writeCString(dst, symSearchPath, len);
			}
			returnStdcall(cpu, mem, 1, 3);
			return true;
		}
		case 'UnDecorateSymbolName':
		case 'UnDecorateSymbolNameW': {
			const isWide = fn.endsWith('W');
			const src = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			const maxLen = readArg(cpu, mem, 2);
			const s = src !== 0 ? (isWide ? mem.readWString(src) : mem.readCString(src)) : '';
			if (dst !== 0 && maxLen > 0) {
				if (isWide) mem.writeWString(dst, s, maxLen);
				else mem.writeCString(dst, s, maxLen);
			}
			returnStdcall(cpu, mem, Math.min(s.length, Math.max(0, maxLen - 1)), 4);
			return true;
		}
		case 'ImageNtHeader': {
			const base = readArg(cpu, mem, 0);
			if (base === 0 || mem.readU16(base) !== 0x5a4d) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			const peOff = mem.readU32((base + 0x3c) >>> 0);
			const ntHdr = (base + peOff) >>> 0;
			if (mem.readU32(ntHdr) !== 0x0000_4550) {
				returnStdcall(cpu, mem, 0, 1);
				return true;
			}
			returnStdcall(cpu, mem, ntHdr, 1);
			return true;
		}
		case 'MakeSureDirectoryPathExists':
			returnStdcall(cpu, mem, 1, 1);
			return true;
		default:
			return false;
	}
}

function dispatchGdiplus(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'GdiplusStartup': {
			const pToken = readArg(cpu, mem, 0);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			gdiplusObjects.set(h, { kind: 'token', smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color: 0 });
			if (pToken !== 0) mem.writeU32(pToken, h);
			returnStdcall(cpu, mem, 0, 3); // Ok
			return true;
		}
		case 'GdiplusShutdown': {
			gdiplusObjects.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'GdipCreateFromHDC':
		case 'GdipCreateSolidFill':
		case 'GdipCloneImage': {
			const pOut = readArg(cpu, mem, 1);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			const color = fn === 'GdipCreateSolidFill' ? readArg(cpu, mem, 0) : 0;
			gdiplusObjects.set(h, { kind: fn, smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color });
			if (pOut !== 0) mem.writeU32(pOut, h);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipCreatePen1': {
			const color = readArg(cpu, mem, 0);
			const pOut = readArg(cpu, mem, 3);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			gdiplusObjects.set(h, { kind: 'pen', smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color });
			if (pOut !== 0) mem.writeU32(pOut, h);
			returnStdcall(cpu, mem, 0, 4);
			return true;
		}
		case 'GdipCreateMatrix': {
			const pOut = readArg(cpu, mem, 0);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			gdiplusObjects.set(h, { kind: 'matrix', smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color: 0 });
			if (pOut !== 0) mem.writeU32(pOut, h);
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'GdipCreateFontFamilyFromName':
		case 'GdipCreateStringFormat': {
			const pOut = readArg(cpu, mem, 2);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			gdiplusObjects.set(h, { kind: fn, smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color: 0 });
			if (pOut !== 0) mem.writeU32(pOut, h);
			returnStdcall(cpu, mem, 0, 3);
			return true;
		}
		case 'GdipCreateFont': {
			const pOut = readArg(cpu, mem, 4);
			const h = allocHandle(GDIPLUS_HANDLE_BASE);
			gdiplusObjects.set(h, { kind: 'font', smoothingMode: 0, interpolationMode: 0, pixelOffsetMode: 0, textHint: 0, color: 0 });
			if (pOut !== 0) mem.writeU32(pOut, h);
			returnStdcall(cpu, mem, 0, 5);
			return true;
		}
		case 'GdipDeleteGraphics':
		case 'GdipDeletePen':
		case 'GdipDeleteBrush':
		case 'GdipDeleteFontFamily':
		case 'GdipDeleteFont':
		case 'GdipDeleteStringFormat':
		case 'GdipDeleteMatrix':
		case 'GdipDisposeImage': {
			gdiplusObjects.delete(readArg(cpu, mem, 0));
			returnStdcall(cpu, mem, 0, 1);
			return true;
		}
		case 'GdipSetSmoothingMode': {
			const st = gdiplusObjects.get(readArg(cpu, mem, 0));
			if (st) st.smoothingMode = readArg(cpu, mem, 1);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipGetSmoothingMode': {
			const st = gdiplusObjects.get(readArg(cpu, mem, 0));
			const pOut = readArg(cpu, mem, 1);
			if (pOut !== 0) mem.writeU32(pOut, st?.smoothingMode ?? 0);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipSetInterpolationMode': {
			const st = gdiplusObjects.get(readArg(cpu, mem, 0));
			if (st) st.interpolationMode = readArg(cpu, mem, 1);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipSetPixelOffsetMode': {
			const st = gdiplusObjects.get(readArg(cpu, mem, 0));
			if (st) st.pixelOffsetMode = readArg(cpu, mem, 1);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipSetTextRenderingHint': {
			const st = gdiplusObjects.get(readArg(cpu, mem, 0));
			if (st) st.textHint = readArg(cpu, mem, 1);
			returnStdcall(cpu, mem, 0, 2);
			return true;
		}
		case 'GdipGraphicsClear':
			returnStdcall(cpu, mem, 0, 2);
			return true;
		default:
			return false;
	}
}

function dispatchIphlpapi(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'GetAdaptersInfo':
			returnStdcall(cpu, mem, ERROR_NO_DATA, 2);
			return true;
		case 'GetAdaptersAddresses':
			returnStdcall(cpu, mem, ERROR_NO_DATA, 5);
			return true;
		case 'GetNetworkParams': {
			const pFixed = readArg(cpu, mem, 0);
			const pOutLen = readArg(cpu, mem, 1);
			const needed = 592; // sizeof(FIXED_INFO)
			if (pOutLen === 0) {
				returnStdcall(cpu, mem, ERROR_INSUFFICIENT_BUFFER, 2);
				return true;
			}
			if (pFixed === 0 || mem.readU32(pOutLen) < needed) {
				mem.writeU32(pOutLen, needed);
				returnStdcall(cpu, mem, 111, 2); // ERROR_BUFFER_OVERFLOW
				return true;
			}
			zeroMemory(mem, pFixed, needed);
			mem.writeCString(pFixed, 'vibeos', 132);
			mem.writeU32((pFixed + 324) >>> 0, 1); // BROADCAST_NODETYPE
			returnStdcall(cpu, mem, ERROR_SUCCESS, 2);
			return true;
		}
		case 'GetBestInterface': {
			const pdwBestIfIndex = readArg(cpu, mem, 1);
			if (pdwBestIfIndex !== 0) mem.writeU32(pdwBestIfIndex, 1);
			returnStdcall(cpu, mem, ERROR_SUCCESS, 2);
			return true;
		}
		case 'GetIfTable':
		case 'GetIpAddrTable':
		case 'GetTcpTable':
		case 'GetUdpTable':
			returnStdcall(cpu, mem, ERROR_NO_DATA, 3);
			return true;
		default:
			return false;
	}
}

function dispatchComdlg32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'CommDlgExtendedError':
			returnStdcall(cpu, mem, 0, 0);
			return true;
		case 'PageSetupDlgA':
		case 'PageSetupDlgW':
		case 'PrintDlgA':
		case 'PrintDlgW':
		case 'ChooseColorA':
		case 'ChooseColorW':
		case 'ChooseFontA':
		case 'ChooseFontW':
		case 'FindTextA':
		case 'FindTextW':
		case 'ReplaceTextA':
		case 'ReplaceTextW':
			returnStdcall(cpu, mem, 0, 1);
			return true;
		case 'PrintDlgExA':
		case 'PrintDlgExW':
			returnStdcall(cpu, mem, E_NOTIMPL, 1);
			return true;
		default:
			return false;
	}
}

function dispatchMsimg32(cpu: X86Cpu, mem: GuestMemory, fn: string): boolean {
	switch (fn) {
		case 'TransparentBlt':
		case 'AlphaBlend':
			returnStdcall(cpu, mem, 1, 11);
			return true;
		case 'GradientFill':
			returnStdcall(cpu, mem, 1, 6);
			return true;
		default:
			return false;
	}
}

export function tryDispatchBulkApiCompat(
	cpu: X86Cpu,
	mem: GuestMemory,
	dll: string,
	fn: string,
): boolean {
	const norm = normalizeWin32DllName(dll);
	if (norm === 'winspool') return dispatchWinspool(cpu, mem, fn);
	if (norm === 'imm32') return dispatchImm32(cpu, mem, fn);
	if (norm === 'msimg32') return dispatchMsimg32(cpu, mem, fn);
	if (norm === 'oleaut32') return dispatchOleaut32(cpu, mem, fn);
	if (norm === 'ole32' || norm === 'combase') return dispatchOle32(cpu, mem, fn);
	if (norm === 'shlwapi' || norm === 'pathcch' || norm.startsWith('api-ms-win-core-path')) {
		return dispatchShlwapiAndPath(cpu, mem, fn);
	}
	// NT 4.0 shell32 exported the Str* helpers before shlwapi existed, and its explorer.exe imports them from there
	if (norm === 'shell32' && fn.startsWith('Str')) return dispatchShlwapiAndPath(cpu, mem, fn);
	if (norm === 'comctl32') return dispatchComctl32(cpu, mem, fn);
	if (norm === 'kernel32' || norm === 'kernelbase') return dispatchKernel32Compat(cpu, mem, fn);
	if (norm === 'user32') return dispatchUser32Compat(cpu, mem, fn);
	if (norm === 'mpr') return dispatchMpr(cpu, mem, fn);
	if (norm === 'msacm32' || norm === 'msvfw32' || norm === 'vfw32' || norm === 'avifil32' || norm === 'lz32') {
		return dispatchMediaAndLz(cpu, mem, norm, fn);
	}
	if (norm === 'setupapi') return dispatchSetupApi(cpu, mem, fn);
	if (norm === 'dbghelp' || norm === 'imagehlp') return dispatchDbgHelp(cpu, mem, fn);
	if (norm === 'gdiplus') return dispatchGdiplus(cpu, mem, fn);
	if (norm === 'iphlpapi') return dispatchIphlpapi(cpu, mem, fn);
	if (norm === 'comdlg32') return dispatchComdlg32(cpu, mem, fn);
	return false;
}
