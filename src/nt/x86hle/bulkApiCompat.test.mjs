import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { tryDispatchBulkApiCompat, resetBulkApiCompatState } = await import('./bulkApiCompat.ts');

function setupHarness() {
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const initialEsp = 0x001f_0000;
	cpu.esp = initialEsp;
	return { mem, cpu, initialEsp };
}

function callStdcall(cpu, mem, dll, fn, args) {
	const retAddr = 0x0040_1234;
	// Push args right-to-left, then return address
	let sp = cpu.esp;
	for (let i = args.length - 1; i >= 0; i--) {
		sp = (sp - 4) >>> 0;
		mem.writeU32(sp, args[i] >>> 0);
	}
	sp = (sp - 4) >>> 0;
	mem.writeU32(sp, retAddr);
	cpu.esp = sp;
	cpu.eip = 0xdead_beef;
	const espBefore = cpu.esp;
	const handled = tryDispatchBulkApiCompat(cpu, mem, dll, fn);
	assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
	assert.equal(cpu.eip, retAddr, `${dll}!${fn} should return to retAddr`);
	assert.equal(
		cpu.esp,
		(espBefore + 4 + args.length * 4) >>> 0,
		`${dll}!${fn} should pop exactly ${args.length} stdcall args`,
	);
	return cpu.eax >>> 0;
}

beforeEach(() => {
	resetBulkApiCompatState();
});

test('winspool.drv: OpenPrinter, GetDefaultPrinter, DocumentProperties, WritePrinter, ClosePrinter', () => {
	const { mem, cpu } = setupHarness();
	const phPrinter = mem.heapAlloc(4, true);
	const ok = callStdcall(cpu, mem, 'winspool.drv', 'OpenPrinterW', [0, phPrinter, 0]);
	assert.equal(ok, 1);
	const hPrinter = mem.readU32(phPrinter);
	assert.ok(hPrinter >= 0x6901_0000);

	// DocumentPropertiesA size query (fMode=0) and DM_OUT_BUFFER (fMode=2)
	const dmSize = callStdcall(cpu, mem, 'winspool.drv', 'DocumentPropertiesA', [0, hPrinter, 0, 0, 0, 0]);
	assert.equal(dmSize, 156);
	const dmBuf = mem.heapAlloc(156, true);
	const dmOk = callStdcall(cpu, mem, 'winspool.drv', 'DocumentPropertiesA', [0, hPrinter, 0, dmBuf, 0, 2]);
	assert.equal(dmOk, 1);
	assert.equal(mem.readCString(dmBuf), 'Microsoft Print to PDF');

	// GetDefaultPrinterW
	const nameBuf = mem.heapAlloc(128, true);
	const lenPtr = mem.heapAlloc(4, true);
	mem.writeU32(lenPtr, 64);
	assert.equal(callStdcall(cpu, mem, 'winspool.drv', 'GetDefaultPrinterW', [nameBuf, lenPtr]), 1);
	assert.equal(mem.readWString(nameBuf), 'Microsoft Print to PDF');

	// WritePrinter & ClosePrinter
	const writtenPtr = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'winspool.drv', 'WritePrinter', [hPrinter, nameBuf, 16, writtenPtr]), 1);
	assert.equal(mem.readU32(writtenPtr), 16);
	assert.equal(callStdcall(cpu, mem, 'winspool.drv', 'ClosePrinter', [hPrinter]), 1);
});

test('imm32.dll: ImmGetContext, ImmSetOpenStatus, ImmGetOpenStatus, ImmSetConversionStatus', () => {
	const { mem, cpu } = setupHarness();
	const imc = callStdcall(cpu, mem, 'imm32.dll', 'ImmGetContext', [0x1234]);
	assert.ok(imc >= 0x6902_0000);
	assert.equal(callStdcall(cpu, mem, 'imm32.dll', 'ImmGetOpenStatus', [imc]), 0);
	assert.equal(callStdcall(cpu, mem, 'imm32.dll', 'ImmSetOpenStatus', [imc, 1]), 1);
	assert.equal(callStdcall(cpu, mem, 'imm32.dll', 'ImmGetOpenStatus', [imc]), 1);

	assert.equal(callStdcall(cpu, mem, 'imm32.dll', 'ImmSetConversionStatus', [imc, 0x05, 0x08]), 1);
	const pConv = mem.heapAlloc(4, true);
	const pSent = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'imm32.dll', 'ImmGetConversionStatus', [imc, pConv, pSent]), 1);
	assert.equal(mem.readU32(pConv), 0x05);
	assert.equal(mem.readU32(pSent), 0x08);
});

test('oleaut32.dll: BSTR, VARIANT, SAFEARRAY, and ordinal dispatch', () => {
	const { mem, cpu } = setupHarness();
	const srcStr = mem.heapAlloc(64, true);
	mem.writeWString(srcStr, 'Hello BSTR');

	// SysAllocString via Ordinal#2
	const bstr = callStdcall(cpu, mem, 'oleaut32.dll', 'Ordinal#2', [srcStr]);
	assert.ok(bstr > 4);
	assert.equal(callStdcall(cpu, mem, 'oleaut32.dll', 'Ordinal#7', [bstr]), 10); // SysStringLen
	assert.equal(callStdcall(cpu, mem, 'oleaut32.dll', 'SysStringByteLen', [bstr]), 20);
	assert.equal(mem.readWString(bstr), 'Hello BSTR');

	// VariantInit, VariantChangeType (VT_I4 -> VT_BSTR)
	const vSrc = mem.heapAlloc(16, true);
	const vDst = mem.heapAlloc(16, true);
	callStdcall(cpu, mem, 'oleaut32.dll', 'VariantInit', [vSrc]);
	mem.writeU16(vSrc, 3); // VT_I4
	mem.writeU32(vSrc + 8, 42);
	const hr = callStdcall(cpu, mem, 'oleaut32.dll', 'VariantChangeType', [vDst, vSrc, 0, 8]); // VT_BSTR
	assert.equal(hr, 0);
	assert.equal(mem.readU16(vDst), 8);
	assert.equal(mem.readWString(mem.readU32(vDst + 8)), '42');
	callStdcall(cpu, mem, 'oleaut32.dll', 'VariantClear', [vDst]);
	callStdcall(cpu, mem, 'oleaut32.dll', 'Ordinal#6', [bstr]); // SysFreeString

	// SafeArrayCreate / AccessData / Destroy
	const bound = mem.heapAlloc(8, true);
	mem.writeU32(bound, 5); // cElements
	mem.writeU32(bound + 4, 1); // lLbound = 1
	const psa = callStdcall(cpu, mem, 'oleaut32.dll', 'SafeArrayCreate', [3, 1, bound]); // VT_I4, 1D
	assert.ok(psa > 0);
	assert.equal(callStdcall(cpu, mem, 'oleaut32.dll', 'SafeArrayGetDim', [psa]), 1);
	const pUb = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'oleaut32.dll', 'SafeArrayGetUBound', [psa, 1, pUb]), 0);
	assert.equal(mem.readI32(pUb), 5);
	assert.equal(callStdcall(cpu, mem, 'oleaut32.dll', 'SafeArrayDestroy', [psa]), 0);
});

test('ole32.dll: CLSIDFromString, StringFromGUID2, StringFromCLSID, CoGetMalloc', () => {
	const { mem, cpu } = setupHarness();
	const guidStrPtr = mem.heapAlloc(128, true);
	mem.writeWString(guidStrPtr, '{12345678-9ABC-DEF0-1234-56789ABCDEF0}');
	const guidBuf = mem.heapAlloc(16, true);
	assert.equal(callStdcall(cpu, mem, 'ole32.dll', 'CLSIDFromString', [guidStrPtr, guidBuf]), 0);

	const outStr = mem.heapAlloc(128, true);
	const chars = callStdcall(cpu, mem, 'ole32.dll', 'StringFromGUID2', [guidBuf, outStr, 64]);
	assert.equal(chars, 39);
	assert.equal(mem.readWString(outStr), '{12345678-9ABC-DEF0-1234-56789ABCDEF0}');

	const ppMalloc = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'ole32.dll', 'CoGetMalloc', [1, ppMalloc]), 0);
	assert.ok(mem.readU32(ppMalloc) > 0);
});

test('shlwapi.dll & api-ms-win-core-path: StrToIntW, StrToIntExW, PathRemoveExtensionW, PathCchAddBackslash', () => {
	const { mem, cpu } = setupHarness();
	const s1 = mem.heapAlloc(64, true);
	mem.writeWString(s1, '  -1234abc');
	assert.equal(callStdcall(cpu, mem, 'shlwapi.dll', 'StrToIntW', [s1]) | 0, -1234);

	const sHex = mem.heapAlloc(64, true);
	const pVal = mem.heapAlloc(4, true);
	mem.writeWString(sHex, '0x1A2B');
	assert.equal(callStdcall(cpu, mem, 'shlwapi.dll', 'StrToIntExW', [sHex, 1, pVal]), 1);
	assert.equal(mem.readU32(pVal), 0x1a2b);

	const pBuf = mem.heapAlloc(128, true);
	mem.writeWString(pBuf, 'C:\\Games\\Hover.exe');
	callStdcall(cpu, mem, 'shlwapi.dll', 'PathRemoveExtensionW', [pBuf]);
	assert.equal(mem.readWString(pBuf), 'C:\\Games\\Hover');

	const pDir = mem.heapAlloc(128, true);
	mem.writeWString(pDir, 'C:\\Windows');
	assert.equal(callStdcall(cpu, mem, 'api-ms-win-core-path-l1-1-0.dll', 'PathCchAddBackslash', [pDir, 64]), 0);
	assert.equal(mem.readWString(pDir), 'C:\\Windows\\');
});

test('comctl32.dll: Ordinal#17 (InitCommonControls), DSA, and DPA', () => {
	const { mem, cpu } = setupHarness();
	assert.equal(callStdcall(cpu, mem, 'comctl32.dll', 'Ordinal#17', []), 0);

	const dpa = callStdcall(cpu, mem, 'comctl32.dll', 'Ordinal#328', [4]); // DPA_Create
	assert.ok(dpa >= 0x6907_0000);
	assert.equal(callStdcall(cpu, mem, 'comctl32.dll', 'Ordinal#334', [dpa, 0x7fff_ffff, 0x11223344]), 0);
	assert.equal(callStdcall(cpu, mem, 'comctl32.dll', 'Ordinal#332', [dpa, 0]), 0x11223344);
	assert.equal(callStdcall(cpu, mem, 'comctl32.dll', 'Ordinal#329', [dpa]), 1);
});

test('kernel32.dll: DisableThreadLibraryCalls, ExpandEnvironmentStringsW, GetDiskFreeSpaceA, DosDateTimeToFileTime', () => {
	const { mem, cpu } = setupHarness();
	assert.equal(callStdcall(cpu, mem, 'kernel32.dll', 'DisableThreadLibraryCalls', [0x0040_0000]), 1);

	const src = mem.heapAlloc(128, true);
	const dst = mem.heapAlloc(256, true);
	mem.writeWString(src, '%WINDIR%\\notepad.exe');
	const len = callStdcall(cpu, mem, 'kernel32.dll', 'ExpandEnvironmentStringsW', [src, dst, 128]);
	assert.equal(mem.readWString(dst), 'C:\\Windows\\notepad.exe');
	assert.equal(len, 'C:\\Windows\\notepad.exe'.length + 1);

	const pSec = mem.heapAlloc(4, true);
	const pBps = mem.heapAlloc(4, true);
	const pFree = mem.heapAlloc(4, true);
	const pTot = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'kernel32.dll', 'GetDiskFreeSpaceA', [0, pSec, pBps, pFree, pTot]), 1);
	assert.equal(mem.readU32(pSec), 8);
	assert.equal(mem.readU32(pBps), 512);

	const ftPtr = mem.heapAlloc(8, true);
	const pDate = mem.heapAlloc(2, true);
	const pTime = mem.heapAlloc(2, true);
	// 2020-06-15 12:30:00 -> dosDate=((40<<9)|(6<<5)|15), dosTime=((12<<11)|(30<<5)|0)
	const dosDate = (40 << 9) | (6 << 5) | 15;
	const dosTime = (12 << 11) | (30 << 5);
	assert.equal(callStdcall(cpu, mem, 'kernel32.dll', 'DosDateTimeToFileTime', [dosDate, dosTime, ftPtr]), 1);
	assert.equal(callStdcall(cpu, mem, 'kernel32.dll', 'FileTimeToDosDateTime', [ftPtr, pDate, pTime]), 1);
	assert.equal(mem.readU16(pDate), dosDate);
	assert.equal(mem.readU16(pTime), dosTime);
});

test('mpr, msacm32, msvfw32, setupapi, dbghelp, gdiplus, iphlpapi', () => {
	const { mem, cpu } = setupHarness();

	// mpr.dll
	const uBuf = mem.heapAlloc(64, true);
	const uLen = mem.heapAlloc(4, true);
	mem.writeU32(uLen, 32);
	assert.equal(callStdcall(cpu, mem, 'mpr.dll', 'WNetGetUserA', [0, uBuf, uLen]), 0);
	assert.equal(mem.readCString(uBuf), 'User');

	// msacm32 / msvfw32
	assert.equal(callStdcall(cpu, mem, 'msacm32.dll', 'acmGetVersion', []), 0x0500_0000);
	assert.equal(callStdcall(cpu, mem, 'msvfw32.dll', 'ICOpen', [0, 0, 0]), 0);

	// setupapi
	const devInfo = callStdcall(cpu, mem, 'setupapi.dll', 'SetupDiGetClassDevsW', [0, 0, 0, 0]);
	assert.ok(devInfo >= 0x6903_0000);
	assert.equal(callStdcall(cpu, mem, 'setupapi.dll', 'SetupDiDestroyDeviceInfoList', [devInfo]), 1);

	// dbghelp
	assert.equal(callStdcall(cpu, mem, 'dbghelp.dll', 'SymSetOptions', [0x1234]), 0x1234);
	assert.equal(callStdcall(cpu, mem, 'dbghelp.dll', 'SymGetOptions', []), 0x1234);

	// gdiplus
	const pTok = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'gdiplus.dll', 'GdiplusStartup', [pTok, 0, 0]), 0);
	const pGfx = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'gdiplus.dll', 'GdipCreateFromHDC', [0x100, pGfx]), 0);
	const gfx = mem.readU32(pGfx);
	assert.equal(callStdcall(cpu, mem, 'gdiplus.dll', 'GdipSetSmoothingMode', [gfx, 4]), 0);
	const pMode = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'gdiplus.dll', 'GdipGetSmoothingMode', [gfx, pMode]), 0);
	assert.equal(mem.readU32(pMode), 4);
	assert.equal(callStdcall(cpu, mem, 'gdiplus.dll', 'GdipDeleteGraphics', [gfx]), 0);

	// iphlpapi
	const pIf = mem.heapAlloc(4, true);
	assert.equal(callStdcall(cpu, mem, 'iphlpapi.dll', 'GetBestInterface', [0x0100007f, pIf]), 0);
	assert.equal(mem.readU32(pIf), 1);

	// Unhandled returns false
	assert.equal(tryDispatchBulkApiCompat(cpu, mem, 'unknown.dll', 'FakeApi'), false);
});
