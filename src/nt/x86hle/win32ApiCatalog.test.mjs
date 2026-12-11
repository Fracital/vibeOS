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

const {
	lookupWin32StdcallArgCount,
	getWin32FallbackBehavior,
	normalizeWin32DllName,
	getWin32CatalogStats,
	Win32FallbackWarningTracker,
	ERROR_SUCCESS,
	ERROR_CALL_NOT_IMPLEMENTED,
	E_NOTIMPL,
	STATUS_NOT_IMPLEMENTED,
	SEC_E_UNSUPPORTED_FUNCTION,
	NTE_NOT_SUPPORTED,
	CR_CALL_NOT_IMPLEMENTED,
	MMSYSERR_NOTSUPPORTED,
	GDIPLUS_NOT_IMPLEMENTED,
} = await import('./win32ApiCatalog.ts');

test('catalog covers 120+ Windows DLLs with 19,000+ stdcall exports', () => {
	const stats = getWin32CatalogStats();
	assert.ok(stats.dllCount >= 120, `expected >= 120 DLLs, got ${stats.dllCount}`);
	assert.ok(stats.exportCount >= 19000, `expected >= 19000 exports, got ${stats.exportCount}`);
	assert.ok(stats.perDll.kernel32 >= 1500);
	assert.ok(stats.perDll.user32 >= 900);
	assert.ok(stats.perDll.gdi32 >= 800);
	assert.ok(stats.perDll.ntdll >= 2000);
	assert.ok(stats.perDll.opengl32 >= 300);
	assert.ok(stats.perDll.mpr >= 50);
	assert.ok(stats.perDll.msacm32 >= 30);
	assert.ok(stats.perDll.avifil32 >= 50);
	assert.ok(stats.perDll.msvfw32 >= 30);
	assert.ok(stats.perDll.tapi32 >= 200);
	assert.ok(stats.perDll.odbc32 >= 150);
});

test('exact stdcall arg counts for known Win32 APIs across core DLLs', () => {
	const cases = [
		// kernel32
		['kernel32', 'GetTickCount', 0],
		['kernel32', 'GetCurrentProcessId', 0],
		['kernel32', 'CloseHandle', 1],
		['kernel32', 'ProcessIdToSessionId', 2],
		['kernel32', 'VirtualAlloc', 4],
		['kernel32', 'ReadFile', 5],
		['kernel32', 'CreateFileW', 7],
		['kernel32', 'CreateProcessW', 10],
		// user32
		['user32', 'MessageBoxW', 4],
		['user32', 'GetMessageW', 4],
		['user32', 'SendMessageW', 4],
		['user32', 'CreateWindowExW', 12],
		['user32', 'GetSystemMetrics', 1],
		['user32', 'RegisterRawInputDevices', 3],
		// gdi32
		['gdi32', 'BitBlt', 9],
		['gdi32', 'StretchBlt', 11],
		['gdi32', 'CreateCompatibleDC', 1],
		['gdi32', 'SelectObject', 2],
		['gdi32', 'DeleteObject', 1],
		// advapi32
		['advapi32', 'RegOpenKeyExW', 5],
		['advapi32', 'RegCloseKey', 1],
		['advapi32', 'OpenProcessToken', 3],
		['advapi32', 'EventRegister', 4],
		['advapi32', 'EventWriteTransfer', 7],
		// shell32
		['shell32', 'ShellExecuteW', 6],
		['shell32', 'SHGetFolderPathW', 5],
		['shell32', 'SHGetKnownFolderPath', 4],
		['shell32', 'CommandLineToArgvW', 2],
		// ntdll
		['ntdll', 'NtQuerySystemInformation', 4],
		['ntdll', 'NtQueryInformationProcess', 5],
		['ntdll', 'NtClose', 1],
		['ntdll', 'RtlGetVersion', 1],
		['ntdll', 'NtCreateFile', 11],
		// ws2_32
		['ws2_32', 'WSAStartup', 2],
		['ws2_32', 'WSACleanup', 0],
		['ws2_32', 'socket', 3],
		['ws2_32', 'send', 4],
		['ws2_32', 'recv', 4],
		['ws2_32', 'select', 5],
		// crypt32
		['crypt32', 'CertOpenStore', 5],
		['crypt32', 'CertCloseStore', 2],
		['crypt32', 'CryptProtectData', 7],
		['crypt32', 'CryptUnprotectData', 7],
		// other core DLLs
		['ole32', 'CoInitializeEx', 2],
		['ole32', 'CoCreateInstance', 5],
		['oleaut32', 'SysAllocString', 1],
		['comctl32', 'InitCommonControlsEx', 1],
		['comdlg32', 'GetOpenFileNameW', 1],
		['shlwapi', 'PathFileExistsW', 1],
		['winmm', 'timeGetTime', 0],
		['winmm', 'timeBeginPeriod', 1],
		['psapi', 'EnumProcesses', 3],
		['version', 'GetFileVersionInfoSizeW', 2],
		['iphlpapi', 'GetAdaptersAddresses', 5],
		['bcrypt', 'BCryptGenRandom', 4],
		['uxtheme', 'SetWindowTheme', 3],
		['wininet', 'InternetOpenW', 5],
		['winhttp', 'WinHttpOpen', 5],
		['imm32', 'ImmGetContext', 1],
		['winspool.drv', 'OpenPrinterW', 3],
		['rpcrt4', 'UuidCreate', 1],
		['secur32', 'GetUserNameExW', 3],
		['netapi32', 'NetApiBufferFree', 1],
		['dbghelp', 'MiniDumpWriteDump', 7],
		['setupapi', 'SetupDiGetClassDevsW', 4],
		['powrprof', 'CallNtPowerInformation', 5],
		['wtsapi32', 'WTSFreeMemory', 1],
		['userenv', 'GetUserProfileDirectoryW', 3],
		['dwmapi', 'DwmSetWindowAttribute', 4],
		['dxgi', 'CreateDXGIFactory1', 2],
		['oleacc', 'AccessibleObjectFromWindow', 4],
		['urlmon', 'URLDownloadToFileW', 5],
		['propsys', 'PSGetPropertyDescription', 3],
		['dnsapi', 'DnsQuery_W', 6],
		['msimg32', 'AlphaBlend', 11],
		['gdiplus', 'GdiplusStartup', 3],
		['avrt', 'AvSetMmThreadCharacteristicsW', 2],
		['cfgmgr32', 'CM_Get_Device_IDW', 4],
		['hid', 'HidD_GetHidGuid', 1],
		['ncrypt', 'NCryptOpenStorageProvider', 3],
	];

	for (const [dll, fn, expected] of cases) {
		assert.equal(
			lookupWin32StdcallArgCount(dll, fn),
			expected,
			`${dll}!${fn} should have ${expected} stdcall args`,
		);
	}
});

test('DLL name normalization, API sets, aliases, and Nt/Zw equivalence', () => {
	assert.equal(normalizeWin32DllName('KERNEL32.DLL'), 'kernel32');
	assert.equal(normalizeWin32DllName('C:\\Windows\\System32\\WINSPOOL.DRV'), 'winspool');
	assert.equal(normalizeWin32DllName('/usr/lib/User32.dll'), 'user32');

	assert.equal(lookupWin32StdcallArgCount('KERNEL32.DLL', 'CreateFileW'), 7);
	assert.equal(lookupWin32StdcallArgCount('kernelbase.dll', 'CreateFileW'), 7);
	assert.equal(lookupWin32StdcallArgCount('wsock32.dll', 'WSAStartup'), 2);
	assert.equal(
		lookupWin32StdcallArgCount('api-ms-win-core-file-l1-2-0.dll', 'CreateFileW'),
		7,
	);
	assert.equal(
		lookupWin32StdcallArgCount('api-ms-win-eventing-provider-l1-1-0.dll', 'EventRegister'),
		4,
	);

	// Zw* and Nt* share identical stdcall arity in ntdll.
	assert.equal(
		lookupWin32StdcallArgCount('ntdll', 'ZwQuerySystemInformation'),
		lookupWin32StdcallArgCount('ntdll', 'NtQuerySystemInformation'),
	);

	// Newly added DLLs and ordinal imports
	assert.equal(lookupWin32StdcallArgCount('mpr.dll', 'WNetGetConnectionA'), 3);
	assert.equal(lookupWin32StdcallArgCount('msacm32.dll', 'acmStreamOpen'), 8);
	assert.equal(lookupWin32StdcallArgCount('avifil32.dll', 'AVIFileInit'), 0);
	assert.equal(lookupWin32StdcallArgCount('msvfw32.dll', 'ICOpen'), 3);
	assert.equal(lookupWin32StdcallArgCount('vfw32.dll', 'ICOpen'), 3);
	assert.equal(lookupWin32StdcallArgCount('lz32.dll', 'LZOpenFileA'), 3);
	assert.equal(lookupWin32StdcallArgCount('opengl32.dll', 'glLineWidth'), 1);
	assert.equal(lookupWin32StdcallArgCount('glu32.dll', 'gluPerspective'), 8);
	assert.equal(lookupWin32StdcallArgCount('tapi32.dll', 'lineInitialize'), 5);
	assert.equal(lookupWin32StdcallArgCount('api-ms-win-core-path-l1-1-0.dll', 'PathCchAddBackslash'), 2);
	assert.equal(lookupWin32StdcallArgCount('comctl32.dll', 'Ordinal#17'), 0);
	assert.equal(lookupWin32StdcallArgCount('comctl32.dll', '#17'), 0);
	assert.equal(lookupWin32StdcallArgCount('wsock32.dll', 'Ordinal#115'), 2);
	assert.equal(lookupWin32StdcallArgCount('ws2_32.dll', 'Ordinal#23'), 3);
	assert.equal(lookupWin32StdcallArgCount('oleaut32.dll', 'Ordinal#2'), 1);
	assert.equal(lookupWin32StdcallArgCount('shlwapi.dll', 'Ordinal#437'), 1);

	// cdecl varargs and unknown exports must return undefined (never guess stack pops).
	assert.equal(lookupWin32StdcallArgCount('user32', 'wsprintfA'), undefined);
	assert.equal(lookupWin32StdcallArgCount('ntdll', 'DbgPrint'), undefined);
	assert.equal(lookupWin32StdcallArgCount('kernel32', 'TotallyFakeExportXYZ'), undefined);
	assert.equal(lookupWin32StdcallArgCount('unknown_custom.dll', 'Foo'), undefined);
});

test('getWin32FallbackBehavior classifies benign no-ops and error conventions', () => {
	// Benign ETW telemetry no-op
	const etw = getWin32FallbackBehavior('advapi32.dll', 'EventRegister');
	assert.deepEqual(etw, {
		argCount: 4,
		returnValue: ERROR_SUCCESS,
		category: 'noop-ok',
	});

	// Benign feature probe returning FALSE so caller skips optional work
	const probe = getWin32FallbackBehavior('uxtheme.dll', 'IsThemeActive');
	assert.deepEqual(probe, {
		argCount: 0,
		returnValue: 0,
		category: 'noop-false',
	});

	// Benign DPI / security descriptor setter returning TRUE
	const dpi = getWin32FallbackBehavior('user32.dll', 'SetProcessDPIAware');
	assert.deepEqual(dpi, {
		argCount: 0,
		returnValue: 1,
		category: 'noop-true',
	});

	const sd = getWin32FallbackBehavior('advapi32.dll', 'InitializeSecurityDescriptor');
	assert.deepEqual(sd, {
		argCount: 2,
		returnValue: 1,
		category: 'noop-true',
	});

	// Benign DWM setter returning S_OK (0)
	const dwm = getWin32FallbackBehavior('dwmapi.dll', 'DwmSetWindowAttribute');
	assert.deepEqual(dwm, {
		argCount: 4,
		returnValue: 0,
		category: 'noop-ok',
	});

	// Standard Win32 unimplemented API -> return 0 + ERROR_CALL_NOT_IMPLEMENTED
	const k32 = getWin32FallbackBehavior('kernel32.dll', 'CreateJobObjectW');
	assert.deepEqual(k32, {
		argCount: 2,
		returnValue: 0,
		lastError: ERROR_CALL_NOT_IMPLEMENTED,
		category: 'not-implemented',
	});

	// NTSTATUS APIs
	const nt = getWin32FallbackBehavior('ntdll.dll', 'NtQuerySystemInformation');
	assert.equal(nt?.argCount, 4);
	assert.equal(nt?.returnValue, STATUS_NOT_IMPLEMENTED);

	const bc = getWin32FallbackBehavior('bcrypt.dll', 'BCryptGenRandom');
	assert.equal(bc?.argCount, 4);
	assert.equal(bc?.returnValue, STATUS_NOT_IMPLEMENTED);

	// COM / HRESULT DLLs
	const ole = getWin32FallbackBehavior('ole32.dll', 'CoCreateInstance');
	assert.equal(ole?.argCount, 5);
	assert.equal(ole?.returnValue, E_NOTIMPL);

	// WinError / specialized error code DLLs
	assert.equal(getWin32FallbackBehavior('secur32', 'GetUserNameExW')?.returnValue, SEC_E_UNSUPPORTED_FUNCTION);
	assert.equal(getWin32FallbackBehavior('ncrypt', 'NCryptOpenStorageProvider')?.returnValue, NTE_NOT_SUPPORTED);
	assert.equal(getWin32FallbackBehavior('cfgmgr32', 'CM_Get_Device_IDW')?.returnValue, CR_CALL_NOT_IMPLEMENTED);
	assert.equal(getWin32FallbackBehavior('winmm', 'joyGetPosEx')?.returnValue, MMSYSERR_NOTSUPPORTED);
	assert.equal(getWin32FallbackBehavior('gdiplus', 'GdipCreateFromHDC')?.returnValue, GDIPLUS_NOT_IMPLEMENTED);
	assert.equal(getWin32FallbackBehavior('advapi32', 'RegDeleteTreeW')?.returnValue, ERROR_CALL_NOT_IMPLEMENTED);

	// Unknown export returns undefined
	assert.equal(getWin32FallbackBehavior('kernel32', 'DoesNotExist123'), undefined);
});

test('Win32FallbackWarningTracker logs once per normalized (dll, fn)', () => {
	const tracker = new Win32FallbackWarningTracker();
	const behavior = getWin32FallbackBehavior('kernel32', 'CreateJobObjectW');
	assert.ok(behavior);

	const msg1 = tracker.recordOnce('KERNEL32.DLL', 'CreateJobObjectW', behavior);
	assert.ok(msg1 && msg1.includes('kernel32!CreateJobObjectW@8'));
	assert.equal(tracker.hasWarned('kernel32', 'CreateJobObjectW'), true);
	assert.equal(tracker.count, 1);

	const msg2 = tracker.recordOnce('kernel32', 'CreateJobObjectW', behavior);
	assert.equal(msg2, null);
	assert.equal(tracker.count, 1);

	tracker.clear();
	assert.equal(tracker.count, 0);
});
