import assert from 'node:assert/strict';
import { test } from 'node:test';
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
const { tryDispatchExplorerDll, resetExplorerDllState } = await import('./explorerDlls.ts');

function createHarness() {
	resetExplorerDllState();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const stackBase = mem.virtualAlloc(0x0040_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;

	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const ra = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = ra;
	};

	function call(dll, fn, args = []) {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		cpu.eax = 0xdead_beef;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const handled = tryDispatchExplorerDll(dll, fn, cpu, mem, readArg, returnStdcall);
		return {
			handled,
			eax: cpu.eax >>> 0,
			eip: cpu.eip >>> 0,
			poppedArgs: ((cpu.esp - initialEsp - 4) / 4) | 0,
		};
	}

	return { mem, cpu, retAddr, call };
}

test('shlwapi.dll StopWatch ordinals (#241..#254) return cleanly with exact stdcall arg counts', () => {
	const { call, retAddr } = createHarness();

	const mode = call('shlwapi.dll', 'Ordinal#241', []);
	assert.equal(mode.handled, true);
	assert.equal(mode.eax, 0);
	assert.equal(mode.eip, retAddr);
	assert.equal(mode.poppedArgs, 0);

	const flush = call('shlwapi.dll', 'Ordinal#242', []);
	assert.equal(flush.handled, true);
	assert.equal(flush.eax, 0);
	assert.equal(flush.poppedArgs, 0);

	const swW = call('shlwapi.dll', 'Ordinal#244', [1, 0, 0, 0, 0]);
	assert.equal(swW.handled, true);
	assert.equal(swW.eax, 0);
	assert.equal(swW.poppedArgs, 5);

	const swEx = call('shlwapi.dll', 'Ordinal#254', [1, 0, 0, 0, 0, 0]);
	assert.equal(swEx.handled, true);
	assert.equal(swEx.poppedArgs, 6);

	const perf = call('shlwapi.dll', 'Ordinal#250', []);
	assert.equal(perf.handled, true);
	assert.equal(perf.poppedArgs, 0);
});

test('shlwapi.dll string, GUID, shared memory, QISearch, mnemonic, and HLS color helpers work', () => {
	const { mem, call } = createHarness();

	// Shared memory #7/#8/#9/#10
	const srcBuf = mem.heapAlloc(16, true);
	mem.writeU32(srcBuf, 0x1122_3344);
	const alloc = call('shlwapi.dll', 'Ordinal#7', [srcBuf, 16, 1234]);
	assert.equal(alloc.handled, true);
	assert.notEqual(alloc.eax, 0);
	assert.equal(alloc.poppedArgs, 3);

	const lock = call('shlwapi.dll', 'Ordinal#8', [alloc.eax, 1234]);
	assert.equal(lock.eax, alloc.eax);
	assert.equal(mem.readU32(lock.eax), 0x1122_3344);

	assert.equal(call('shlwapi.dll', 'Ordinal#9', [lock.eax]).eax, 1);
	assert.equal(call('shlwapi.dll', 'Ordinal#10', [alloc.eax, 1234]).eax, 1);

	// GUIDFromStringW (#270) and SHStringFromGUIDW (#24) roundtrip
	const guidStrPtr = mem.allocStaticStringW('{12345678-9ABC-DEF0-1234-56789ABCDEF0}');
	const guidBuf = mem.heapAlloc(16, true);
	const parsed = call('shlwapi.dll', 'Ordinal#270', [guidStrPtr, guidBuf]);
	assert.equal(parsed.eax, 1);
	assert.equal(parsed.poppedArgs, 2);

	const outGuidStr = mem.heapAlloc(128, true);
	const fmt = call('shlwapi.dll', 'Ordinal#24', [guidBuf, outGuidStr, 64]);
	assert.equal(fmt.poppedArgs, 3);
	assert.equal(mem.readWString(outGuidStr), '{12345678-9ABC-DEF0-1234-56789ABCDEF0}');

	// QISearch (#219)
	const qitab = mem.heapAlloc(16, true);
	mem.writeU32(qitab + 0, guidBuf);
	mem.writeU32(qitab + 4, 0x20);
	mem.writeU32(qitab + 8, 0);
	mem.writeU32(qitab + 12, 0);
	const ppv = mem.heapAlloc(4, true);
	const qi = call('shlwapi.dll', 'Ordinal#219', [0x1000, qitab, guidBuf, ppv]);
	assert.equal(qi.eax, 0);
	assert.equal(mem.readU32(ppv), 0x1020);

	// SHStripMneumonicW (#225)
	const menuPtr = mem.heapAlloc(64, true);
	mem.writeWString(menuPtr, '&File');
	const mn = call('shlwapi.dll', 'Ordinal#225', [menuPtr]);
	assert.equal(mn.eax, 'F'.charCodeAt(0));
	assert.equal(mem.readWString(menuPtr), 'File');

	// ColorRGBToHLS & ColorHLSToRGB
	const hPtr = mem.heapAlloc(2, true);
	const lPtr = mem.heapAlloc(2, true);
	const sPtr = mem.heapAlloc(2, true);
	const red = 0x0000_00ff;
	assert.equal(call('shlwapi.dll', 'ColorRGBToHLS', [red, hPtr, lPtr, sPtr]).poppedArgs, 4);
	const h = mem.readU16(hPtr);
	const l = mem.readU16(lPtr);
	const s = mem.readU16(sPtr);
	const back = call('shlwapi.dll', 'ColorHLSToRGB', [h, l, s]);
	assert.equal(back.poppedArgs, 3);
	assert.equal(back.eax & 0xff, 255);
	assert.equal((back.eax >>> 8) & 0xff, 0);
	assert.equal((back.eax >>> 16) & 0xff, 0);

	// SHStrDupW
	const srcW = mem.allocStaticStringW('Explorer');
	const outDup = mem.heapAlloc(4, true);
	const dup = call('shlwapi.dll', 'SHStrDupW', [srcW, outDup]);
	assert.equal(dup.eax, 0);
	assert.equal(mem.readWString(mem.readU32(outDup)), 'Explorer');

	// SHGlobalCounterIncrement/GetValue/Decrement (#222..#224)
	assert.equal(call('shlwapi.dll', 'Ordinal#223', [7]).eax, 1);
	assert.equal(call('shlwapi.dll', 'Ordinal#222', [7]).eax, 1);
	assert.equal(call('shlwapi.dll', 'Ordinal#224', [7]).eax, 0);
});

test('browseui.dll, shdocvw.dll, and shell32.dll ordinals work with exact stdcall cleanup', () => {
	const { mem, call } = createHarness();

	assert.equal(call('browseui.dll', 'Ordinal#106', [0]).eax, 0);
	assert.equal(call('browseui.dll', 'Ordinal#107', [0]).eax, 1);
	const tp = call('browseui.dll', 'Ordinal#123', [0, 0, 0, 0]);
	assert.notEqual(tp.eax, 0);
	assert.equal(tp.poppedArgs, 4);
	assert.equal(call('browseui.dll', 'Ordinal#126', [tp.eax]).poppedArgs, 1);

	assert.equal(call('shdocvw.dll', 'Ordinal#104', []).eax, 2);
	assert.equal(call('shdocvw.dll', 'Ordinal#110', []).eax, 1);
	assert.equal(call('shdocvw.dll', 'Ordinal#121', []).eax, 0);

	assert.equal(call('shell32.dll', 'Ordinal#680', []).eax, 1);
	assert.equal(call('shell32.dll', 'Ordinal#100', [0]).eax, 0);
	const pidl = call('shell32.dll', 'Ordinal#162', [0]);
	assert.notEqual(pidl.eax, 0);
	assert.equal(call('shell32.dll', 'Ordinal#152', [pidl.eax]).eax, 2);
	assert.equal(call('shell32.dll', 'Ordinal#155', [pidl.eax]).poppedArgs, 1);

	const desk = call('shell32.dll', 'Ordinal#200', [0]);
	assert.notEqual(desk.eax, 0);
	assert.equal(desk.poppedArgs, 1);
	assert.equal(call('shell32.dll', 'Ordinal#201', [desk.eax]).eax, 1);
	const loc = call('shell32.dll', 'SHLocalAlloc', [0, 32]);
	assert.notEqual(loc.eax, 0);
	assert.equal(call('shell32.dll', 'SHLocalFree', [loc.eax]).eax, 0);
	assert.equal(call('shell32.dll', 'Ordinal#894', [0, 0]).handled, true);
});

test('uxtheme, dwmapi, slc, shcore, netapi32, powrprof, wtsapi32, winsta, dui70, and WinRT HSTRING work', () => {
	const { mem, call } = createHarness();

	assert.equal(call('uxtheme.dll', 'Ordinal#86', [0, 0]).handled, true);
	assert.equal(call('uxtheme.dll', 'Ordinal#104', []).poppedArgs, 0);
	assert.equal(call('uxtheme.dll', 'OpenThemeDataForDpi', [0, 0, 96]).poppedArgs, 3);

	const dwmParams = mem.heapAlloc(32, true);
	assert.equal(call('dwmapi.dll', 'Ordinal#127', [dwmParams]).eax, 0);
	assert.equal(mem.readU32(dwmParams), 0x6b74b8fc);

	const slVal = mem.heapAlloc(4, true);
	assert.equal(call('slc.dll', 'SLGetWindowsInformationDWORD', [0, slVal]).eax, 0);
	assert.equal(mem.readU32(slVal), 1);

	const dpiX = mem.heapAlloc(4, true);
	const dpiY = mem.heapAlloc(4, true);
	assert.equal(call('shcore.dll', 'GetDpiForMonitor', [0, 0, dpiX, dpiY]).eax, 0);
	assert.equal(mem.readU32(dpiX), 96);
	assert.equal(mem.readU32(dpiY), 96);

	const pNameBuf = mem.heapAlloc(4, true);
	const pStatus = mem.heapAlloc(4, true);
	assert.equal(call('netapi32.dll', 'NetGetJoinInformation', [0, pNameBuf, pStatus]).eax, 0);
	const namePtr = mem.readU32(pNameBuf);
	assert.equal(mem.readWString(namePtr), 'WORKGROUP');
	assert.equal(mem.readU32(pStatus), 2);
	assert.equal(call('netapi32.dll', 'NetApiBufferFree', [namePtr]).eax, 0);

	assert.equal(call('powrprof.dll', 'PowerDeterminePlatformRole', []).eax, 1);
	assert.equal(call('wtsapi32.dll', 'WTSRegisterSessionNotification', [1, 0]).eax, 1);
	assert.equal(call('winsta.dll', 'WinStationRegisterConsoleNotification', [0, 1, 0]).eax, 1);
	assert.equal(call('dui70.dll', 'InitProcessPriv', [8, 0x1000000, 1, 1]).eax, 0);

	// WinRT HSTRING lifecycle
	const wHello = mem.allocStaticStringW('HelloWinRT');
	const hStrOut = mem.heapAlloc(4, true);
	assert.equal(call('api-ms-win-core-winrt-string-l1-1-0.dll', 'WindowsCreateString', [wHello, 10, hStrOut]).eax, 0);
	const hStr = mem.readU32(hStrOut);
	const lenOut = mem.heapAlloc(4, true);
	const raw = call('api-ms-win-core-winrt-string-l1-1-0.dll', 'WindowsGetStringRawBuffer', [hStr, lenOut]);
	assert.equal(mem.readU32(lenOut), 10);
	assert.equal(mem.readWString(raw.eax), 'HelloWinRT');
	assert.equal(call('api-ms-win-core-winrt-string-l1-1-0.dll', 'WindowsDeleteString', [hStr]).eax, 0);
});

test('explorerDlls: SHGetAllAccessSA, SHCreateThreadRef, desk.cpl, ninput, shell32 #885/#899, comctl32 DSA/DPA', () => {
	const { mem, call } = createHarness();

	// shlwapi!Ordinal#563 (SHGetAllAccessSA) takes 0 args
	assert.equal(call('shlwapi.dll', 'Ordinal#563', []).eax, 0);

	// shlwapi!SHCreateThreadRef / SHSetThreadRef / SHGetThreadRef / SHReleaseThreadRef
	const pcRef = mem.heapAlloc(4, true);
	const ppunk = mem.heapAlloc(4, true);
	assert.equal(call('shlwapi.dll', 'SHCreateThreadRef', [pcRef, ppunk]).eax, 0);
	assert.equal(mem.readU32(pcRef), 1);
	const punk = mem.readU32(ppunk);
	assert.notEqual(punk, 0);
	assert.equal(call('shlwapi.dll', 'SHSetThreadRef', [punk]).eax, 0);
	const ppunkOut = mem.heapAlloc(4, true);
	assert.equal(call('shlwapi.dll', 'SHGetThreadRef', [ppunkOut]).eax, 0);
	assert.equal(mem.readU32(ppunkOut), punk);
	assert.equal(call('shlwapi.dll', 'SHReleaseThreadRef', []).eax, 0);

	// desk.cpl, ninput.dll, shell32 #885/#899
	assert.equal(call('desk.cpl.dll', 'UpdateCharsetChanges', []).eax, 1);
	assert.equal(call('ninput.dll', 'Ordinal#2506', [0x1234]).eax, 0);
	assert.equal(call('shell32.dll', 'Ordinal#885', [0]).eax, 0);
	assert.equal(call('shell32.dll', 'Ordinal#899', [2]).eax, 0);

	// comctl32.dll DSA (#320..#327) and DPA (#328..#337)
	const hdsa = call('comctl32.dll', 'Ordinal#320', [8, 4]).eax;
	assert.notEqual(hdsa, 0);
	const itemBuf = mem.heapAlloc(8, true);
	mem.writeU32(itemBuf, 0x11223344);
	mem.writeU32(itemBuf + 4, 0x55667788);
	assert.equal(call('comctl32.dll', 'Ordinal#324', [hdsa, 0x7fffffff, itemBuf]).eax, 0);
	const ptr = call('comctl32.dll', 'Ordinal#323', [hdsa, 0]).eax;
	assert.equal(mem.readU32(ptr), 0x11223344);
	assert.equal(mem.readU32(ptr + 4), 0x55667788);
	assert.equal(call('comctl32.dll', 'Ordinal#321', [hdsa]).eax, 1);

	const hdpa = call('comctl32.dll', 'Ordinal#328', [4]).eax;
	assert.notEqual(hdpa, 0);
	assert.equal(call('comctl32.dll', 'Ordinal#334', [hdpa, 0x7fffffff, 0xdeadbeef]).eax, 0);
	assert.equal(call('comctl32.dll', 'Ordinal#332', [hdpa, 0]).eax, 0xdeadbeef);
	assert.equal(call('comctl32.dll', 'Ordinal#329', [hdpa]).eax, 1);
});

test('explorerDlls: Win11 and Win8.1 explorer.exe imports (shell32, shcore, desk.cpl, dui70, winlangdb, bcp47langs, OOBE, WinRT)', () => {
	const { mem, call } = createHarness();

	// shell32 #292 (SHCreateDirectory), #904 / SetThreadFlags, SHGetKnownFolderPath
	const dirRes = call('shell32.dll', 'Ordinal#292', [0, 0]);
	assert.equal(dirRes.handled, true);
	assert.equal(dirRes.eax, 0);
	assert.equal(dirRes.poppedArgs, 2);

	const tfOrd = call('shell32.dll', 'Ordinal#904', [1, 1]);
	assert.equal(tfOrd.eax, 0);
	assert.equal(tfOrd.poppedArgs, 2);

	const tfName = call('shell32.dll', 'SetThreadFlags', [1, 1]);
	assert.equal(tfName.eax, 0);
	assert.equal(tfName.poppedArgs, 2);

	const ppszPath = mem.heapAlloc(4, true);
	const kf = call('shell32.dll', 'SHGetKnownFolderPath', [0, 0, 0, ppszPath]);
	assert.equal(kf.eax, 0);
	assert.equal(kf.poppedArgs, 4);
	assert.notEqual(mem.readU32(ppszPath), 0);

	// shcore #123 (SHRegGetBoolValueFromHKCUHKLM) takes 3 stdcall args and returns fDefault
	const regBool = call('shcore.dll', 'Ordinal#123', [0, 0, 1]);
	assert.equal(regBool.eax, 1);
	assert.equal(regBool.poppedArgs, 3);

	// shcore forwards IsOS to shlwapi and returns FALSE for OS_WOW6432 (30)
	const wow = call('shcore.dll', 'IsOS', [30]);
	assert.equal(wow.eax, 0);
	assert.equal(wow.poppedArgs, 1);

	// desk.cpl!UpdateUIfontsDueToDPIchange (2 args), comctl32!#20 (1 arg), dui70!InitProcessPriv (5 args)
	const dpi = call('desk.cpl.dll', 'UpdateUIfontsDueToDPIchange', [96, 96]);
	assert.equal(dpi.eax, 1);
	assert.equal(dpi.poppedArgs, 2);

	const cc20 = call('comctl32.dll', 'Ordinal#20', [1]);
	assert.equal(cc20.eax, 1);
	assert.equal(cc20.poppedArgs, 1);

	const duiWin7 = call('dui70.dll', 'InitProcessPriv', [8, 0x1000000, 1, 1]);
	assert.equal(duiWin7.eax, 0);
	assert.equal(duiWin7.poppedArgs, 4);

	const dui = call('dui70.dll', 'InitProcessPriv', [14, 0x400000, 1, 1, 1]);
	assert.equal(dui.eax, 0);
	assert.equal(dui.poppedArgs, 5);

	// winlangdb, bcp47langs, OOBEComplete, and WinRT DllGetActivationFactory
	assert.equal(call('winlangdb.dll', 'EnsureLanguageProfileExists', []).eax, 0);
	assert.equal(call('bcp47langs.dll', 'SqmLanguageProfileData', []).eax, 0);

	const oobeOut = mem.heapAlloc(4, true);
	const oobe = call('api-ms-win-oobe-notification-l1-1-0.dll', 'OOBEComplete', [oobeOut]);
	assert.equal(oobe.eax, 1);
	assert.equal(mem.readU32(oobeOut), 1);

	const factoryOut = mem.heapAlloc(4, true);
	const dgaf = call('windowsudk.applicationmodel.appextensions.dll', 'DllGetActivationFactory', [0, factoryOut]);
	assert.equal(dgaf.eax, 0x8004_0111);
	assert.equal(dgaf.poppedArgs, 2);
});

test('explorerDlls: Aero IsCompositionActive, SHSetValueW/SHDeleteValueW, WNF/ntdll, SLIST, ninput, and per-process state isolation', () => {
	const h1 = createHarness();
	const h2 = createHarness();

	// uxtheme!IsCompositionActive returns 1 (Aero Glass enabled)
	const comp = h1.call('uxtheme.dll', 'IsCompositionActive', []);
	assert.equal(comp.handled, true);
	assert.equal(comp.eax, 1);
	assert.equal(comp.poppedArgs, 0);

	// shcore!SHSetValueW / SHGetValueW / SHDeleteValueW round-trip
	const subKey = h1.mem.allocStaticStringW('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer');
	const valName = h1.mem.allocStaticStringW('TestFlag');
	const inBuf = h1.mem.heapAlloc(4, true);
	h1.mem.writeU32(inBuf, 0x1234_5678);
	assert.equal(h1.call('shcore.dll', 'SHSetValueW', [0x8000_0001, subKey, valName, 4, inBuf, 4]).eax, 0);

	const outType = h1.mem.heapAlloc(4, true);
	const outBuf = h1.mem.heapAlloc(4, true);
	const outSize = h1.mem.heapAlloc(4, true);
	h1.mem.writeU32(outSize, 4);
	assert.equal(h1.call('shcore.dll', 'SHGetValueW', [0x8000_0001, subKey, valName, outType, outBuf, outSize]).eax, 0);
	assert.equal(h1.mem.readU32(outType), 4);
	assert.equal(h1.mem.readU32(outBuf), 0x1234_5678);

	assert.equal(h1.call('shcore.dll', 'SHDeleteValueW', [0x8000_0001, subKey, valName]).eax, 0);
	assert.equal(h1.call('shcore.dll', 'SHGetValueW', [0x8000_0001, subKey, valName, outType, outBuf, outSize]).eax, 2);

	// Per-process isolation: SHSetThreadRef in h1 must NOT leak into h2
	const pcRef = h1.mem.heapAlloc(4, true);
	const ppunk1 = h1.mem.heapAlloc(4, true);
	assert.equal(h1.call('shlwapi.dll', 'SHCreateThreadRef', [pcRef, ppunk1]).eax, 0);
	assert.equal(h1.call('shlwapi.dll', 'SHSetThreadRef', [h1.mem.readU32(ppunk1)]).eax, 0);
	const ppunk2 = h2.mem.heapAlloc(4, true);
	const get2 = h2.call('shlwapi.dll', 'SHGetThreadRef', [ppunk2]);
	assert.equal(get2.eax, 0x8000_4002); // E_NOINTERFACE in h2
	assert.equal(h2.mem.readU32(ppunk2), 0);

	// ntdll WNF, state separation, power, resource policy
	assert.equal(h1.call('ntdll.dll', 'RtlIsStateSeparationEnabled', []).eax, 0);
	const pStamp = h1.mem.heapAlloc(4, true);
	const pSize = h1.mem.heapAlloc(4, true);
	h1.mem.writeU32(pSize, 64);
	assert.equal(h1.call('ntdll.dll', 'NtQueryWnfStateData', [0, 0, 0, pStamp, 0, pSize]).eax, 0);
	assert.equal(h1.mem.readU32(pStamp), 0);
	assert.equal(h1.mem.readU32(pSize), 0);
	const pSub = h1.mem.heapAlloc(4, true);
	assert.equal(h1.call('ntdll.dll', 'RtlSubscribeWnfStateChangeNotification', [pSub, 0, 0, 0, 0, 0, 0, 0, 0]).eax, 0);
	assert.notEqual(h1.mem.readU32(pSub), 0);
	const pPrev = h1.mem.heapAlloc(4, true);
	assert.equal(h1.call('ntdll.dll', 'NtSetThreadExecutionState', [0x8000_0000, pPrev]).eax, 0);
	assert.equal(h1.mem.readU32(pPrev), 0x8000_0000);
	assert.equal(h1.call('ntdll.dll', 'NtPowerInformation', [0, 0, 0, 0, 0]).eax, 0);
	assert.equal(h1.call('ntdll.dll', 'RtlQueryResourcePolicy', [0, 0, 0, 0]).eax, 0);

	// kernel32 InterlockedPushEntrySList / InterlockedPopEntrySList / QueryDepthSList
	const slistHead = h1.mem.heapAlloc(8, true);
	const e1 = h1.mem.heapAlloc(8, true);
	const e2 = h1.mem.heapAlloc(8, true);
	assert.equal(h1.call('kernel32.dll', 'InterlockedPushEntrySList', [slistHead, e1]).eax, 0);
	assert.equal(h1.call('kernel32.dll', 'InterlockedPushEntrySList', [slistHead, e2]).eax, e1);
	assert.equal(h1.call('kernel32.dll', 'QueryDepthSList', [slistHead]).eax, 2);
	assert.equal(h1.call('kernel32.dll', 'InterlockedPopEntrySList', [slistHead]).eax, e2);
	assert.equal(h1.call('kernel32.dll', 'InterlockedPopEntrySList', [slistHead]).eax, e1);
	assert.equal(h1.call('kernel32.dll', 'QueryDepthSList', [slistHead]).eax, 0);

	// ninput.dll interaction context and empty/ordinal fallback
	const pCtx = h1.mem.heapAlloc(4, true);
	assert.equal(h1.call('ninput.dll', 'CreateInteractionContext', [pCtx]).eax, 0);
	assert.notEqual(h1.mem.readU32(pCtx), 0);
	assert.equal(h1.call('ninput.dll', 'DestroyInteractionContext', [h1.mem.readU32(pCtx)]).eax, 0);
	assert.equal(h1.call('ninput.dll', '', [0]).eax, 0);

	// user32 / dwmapi / shell32 explorer helpers
	assert.equal(h1.call('user32.dll', 'GetCaretBlinkTime', []).eax, 530);
	assert.equal(h1.call('user32.dll', 'IsProcessDPIAware', []).eax, 1);
	assert.equal(h1.call('dwmapi.dll', 'DwmEnableBlurBehindWindow', [0x100, 0]).eax, 0);
	const ppidl = h1.mem.heapAlloc(4, true);
	assert.equal(h1.call('shell32.dll', 'SHGetFolderLocation', [0, 0, 0, 0, ppidl]).eax, 0);
	assert.notEqual(h1.mem.readU32(ppidl), 0);
});

test('explorerDlls: SHRegOpenKeyW/SHRegQueryValueExW read live NtRegistry values', () => {
	const h = createHarness();
	const allocW = (s) => {
		const p = h.mem.heapAlloc((s.length + 1) * 2, true);
		h.mem.writeWString(p, s);
		return p;
	};
	const HKEY_LOCAL_MACHINE = 0x8000_0002;
	const HKEY_CURRENT_USER = 0x8000_0001;

	// 1. Open HKLM\Software\Microsoft\Windows NT\CurrentVersion via shell32 Ordinal#507 (SHRegOpenKeyW)
	const subKeyPtr = allocW('Software\\Microsoft\\Windows NT\\CurrentVersion');
	const phk = h.mem.heapAlloc(4, true);
	assert.equal(h.call('shell32.dll', 'Ordinal#507', [HKEY_LOCAL_MACHINE, subKeyPtr, phk]).eax, 0);
	const hk = h.mem.readU32(phk);
	assert.notEqual(hk, 0);

	// 2. Query RegisteredOwner via shell32 Ordinal#511 (SHRegQueryValueExW)
	const valNamePtr = allocW('RegisteredOwner');
	const pType = h.mem.heapAlloc(4, true);
	const outBuf = h.mem.heapAlloc(128, true);
	const pcb = h.mem.heapAlloc(4, true);
	h.mem.writeU32(pcb, 128);
	assert.equal(h.call('shell32.dll', 'Ordinal#511', [hk, valNamePtr, 0, pType, outBuf, pcb]).eax, 0);
	assert.equal(h.mem.readU32(pType), 1); // REG_SZ
	assert.equal(h.mem.readWString(outBuf), 'Darcy Reed');
	assert.equal(h.call('shell32.dll', 'Ordinal#505', [hk]).eax, 0);

	// 3. Query HKCU\Software\Microsoft\Windows\CurrentVersion\AccountPicture SourceId
	const acctKeyPtr = allocW('Software\\Microsoft\\Windows\\CurrentVersion\\AccountPicture');
	const phk2 = h.mem.heapAlloc(4, true);
	assert.equal(h.call('shell32.dll', 'SHRegOpenKeyW', [HKEY_CURRENT_USER, acctKeyPtr, phk2]).eax, 0);
	const hk2 = h.mem.readU32(phk2);
	assert.notEqual(hk2, 0);
	const srcNamePtr = allocW('SourceId');
	h.mem.writeU32(pcb, 128);
	assert.equal(h.call('shell32.dll', 'SHRegQueryValueExW', [hk2, srcNamePtr, 0, pType, outBuf, pcb]).eax, 0);
	assert.ok(h.mem.readWString(outBuf).length > 0);
	assert.equal(h.call('shell32.dll', 'SHRegCloseKey', [hk2]).eax, 0);
});
