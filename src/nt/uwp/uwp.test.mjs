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

const { GuestMemory } = await import('../x86hle/memory.ts');
const { X86Cpu } = await import('../x86hle/cpu.ts');
const { HleImportRegistry } = await import('../x86hle/peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const {
	S_OK,
	S_FALSE,
	E_NOINTERFACE,
	E_BOUNDS,
	REGDB_E_CLASSNOTREG,
	RPC_E_CHANGED_MODE,
	RO_INIT_SINGLETHREADED,
	RO_INIT_MULTITHREADED,
	IID_IUnknown,
	IID_IInspectable,
	IID_IActivationFactory,
	IID_IRestrictedErrorInfo,
	readGuid,
	writeGuid,
	writeUtf16Exact,
} = await import('./winrtCore.ts');
const {
	CoreDispatcherPriority,
	CoreProcessEventsOption,
	DecimalFormatter,
	PercentFormatter,
	CurrencyFormatter,
	UIColorType,
	WinRtEvent,
	WIN11_DEVICE_FAMILY_VERSION,
} = await import('./uwpAppModel.ts');
const {
	AcrylicBrush,
	Border,
	Button,
	CheckBox,
	ComboBox,
	ContentDialog,
	DependencyObject,
	DependencyProperty,
	Flyout,
	FontIcon,
	Grid,
	ListView,
	NavigationView,
	ResourceDictionary,
	SolidColorBrush,
	StackPanel,
	TextBlock,
	TextBox,
	ToggleButton,
	thickness,
} = await import('./xamlHost.ts');
const {
	UwpRuntimeHost,
	tryDispatchUwpDll,
} = await import('./uwpDlls.ts');
const {
	COOPERATIVE_WAIT_TIMEOUT,
	RPC_E_DISCONNECTED,
	RPC_E_WRONG_THREAD,
	normalizeCppSymbol,
} = await import('./uwpCrtDlls.ts');

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const host = new UwpRuntimeHost({ imports, ...options });

	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.eax = retVal >>> 0;
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eip = retAddr;
	};

	function callStdcall(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = tryDispatchUwpDll(dll, fn, cpu, mem, readArg, returnStdcall, host);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, espBefore, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	}

	function callCom(objAddr, slotIndex, extraArgs = []) {
		const vtableAddr = mem.readU32(objAddr);
		const thunkAddr = mem.readU32((vtableAddr + slotIndex * 4) >>> 0);
		const key = host.winrt.com.resolveThunkKey(thunkAddr);
		assert.ok(key, `Expected COM thunk 0x${thunkAddr.toString(16)} to resolve`);
		return callStdcall('winrt_com.dll', key, [objAddr, ...extraArgs]);
	}

	function callCdecl(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = tryDispatchUwpDll(dll, fn, cpu, mem, readArg, returnStdcall, host);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, (espBefore - args.length * 4) >>> 0, `${dll}!${fn} cdecl stack mismatch`);
		cpu.esp = espBefore;
		return cpu.eax >>> 0;
	}

	function callCdeclF64(dll, fn, doubles = []) {
		const espBefore = cpu.esp;
		for (let i = doubles.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 8) >>> 0;
			mem.writeF64(cpu.esp, doubles[i]);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = tryDispatchUwpDll(dll, fn, cpu, mem, readArg, returnStdcall, host);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		cpu.esp = espBefore;
		return cpu.fpuPop();
	}

	return { mem, cpu, imports, host, callStdcall, callCdecl, callCdeclF64, callCom };
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	return {
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async writeFile(p, content) {
			files.set(p, content);
		},
		async readFile(p) {
			return files.get(p) ?? '';
		},
		async readdir() {
			return [];
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0 };
			if (files.has(p)) return { isDirectory: false, size: String(files.get(p)).length };
			return null;
		},
		async unlink(p) {
			files.delete(p);
		},
		files,
	};
}

test('HSTRING lifecycle: create, reference, duplicate, concat, substring, trim, prealloc buffer', () => {
	const { mem, callStdcall } = createHarness();
	const DLL = 'api-ms-win-core-winrt-string-l1-1-0.dll';

	// Create normal HSTRING
	const src = mem.allocStaticStringW('  Hello, WinRT!  ');
	const outH1 = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsCreateString', [src, 17, outH1]), S_OK);
	const h1 = mem.readU32(outH1);
	assert.notEqual(h1, 0);
	assert.equal(callStdcall(DLL, 'WindowsGetStringLen', [h1]), 17);
	assert.equal(callStdcall(DLL, 'WindowsIsStringEmpty', [h1]), 0);
	assert.equal(callStdcall(DLL, 'WindowsIsStringEmpty', [0]), 1);

	// Raw buffer read
	const outLen = mem.heapAlloc(4, true);
	const rawPtr = callStdcall(DLL, 'WindowsGetStringRawBuffer', [h1, outLen]);
	assert.equal(mem.readU32(outLen), 17);
	assert.equal(mem.readWString(rawPtr), '  Hello, WinRT!  ');

	// Trim start & end
	const spaceSrc = mem.allocStaticStringW(' ');
	const outSpace = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsCreateString', [spaceSrc, 1, outSpace]), S_OK);
	const hSpace = mem.readU32(outSpace);

	const outTrimStart = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsTrimStringStart', [h1, hSpace, outTrimStart]), S_OK);
	const hTrimStart = mem.readU32(outTrimStart);
	const outTrimBoth = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsTrimStringEnd', [hTrimStart, hSpace, outTrimBoth]), S_OK);
	const hTrimBoth = mem.readU32(outTrimBoth);
	assert.equal(mem.readWString(callStdcall(DLL, 'WindowsGetStringRawBuffer', [hTrimBoth, 0])), 'Hello, WinRT!');

	// Substring & SubstringWithSpecifiedLength
	const outSub = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsSubstring', [hTrimBoth, 7, outSub]), S_OK);
	assert.equal(mem.readWString(callStdcall(DLL, 'WindowsGetStringRawBuffer', [mem.readU32(outSub), 0])), 'WinRT!');

	const outSub2 = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsSubstringWithSpecifiedLength', [hTrimBoth, 7, 5, outSub2]), S_OK);
	assert.equal(mem.readWString(callStdcall(DLL, 'WindowsGetStringRawBuffer', [mem.readU32(outSub2), 0])), 'WinRT');
	assert.equal(callStdcall(DLL, 'WindowsSubstring', [hTrimBoth, 99, outSub]), E_BOUNDS);

	// Fast-pass string reference & duplicate promotion
	const refSrc = mem.allocStaticStringW('FastPass');
	const header = mem.heapAlloc(20, true);
	const outRef = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsCreateStringReference', [refSrc, 8, header, outRef]), S_OK);
	const hRef = mem.readU32(outRef);
	assert.equal(hRef, header);

	const outDup = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsDuplicateString', [hRef, outDup]), S_OK);
	const hDup = mem.readU32(outDup);
	assert.notEqual(hDup, hRef, 'Duplicating a fast-pass HSTRING must allocate a heap HSTRING');

	// Concat & CompareOrdinal
	const outCat = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsConcatString', [hDup, mem.readU32(outSub2), outCat]), S_OK);
	const hCat = mem.readU32(outCat);
	assert.equal(mem.readWString(callStdcall(DLL, 'WindowsGetStringRawBuffer', [hCat, 0])), 'FastPassWinRT');

	const outCmp = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsCompareStringOrdinal', [hRef, hDup, outCmp]), S_OK);
	assert.equal(mem.readU32(outCmp) | 0, 0);

	// Preallocate -> write -> promote buffer
	const outBufPtr = mem.heapAlloc(4, true);
	const outBufHandle = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsPreallocateStringBuffer', [4, outBufPtr, outBufHandle]), S_OK);
	writeUtf16Exact(mem, mem.readU32(outBufPtr), 'CALC');
	const outPromoted = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'WindowsPromoteStringBuffer', [mem.readU32(outBufHandle), outPromoted]), S_OK);
	assert.equal(mem.readWString(callStdcall(DLL, 'WindowsGetStringRawBuffer', [mem.readU32(outPromoted), 0])), 'CALC');

	// Delete preallocated buffer without promoting
	assert.equal(callStdcall(DLL, 'WindowsPreallocateStringBuffer', [3, outBufPtr, outBufHandle]), S_OK);
	assert.equal(callStdcall(DLL, 'WindowsDeleteStringBuffer', [mem.readU32(outBufHandle)]), S_OK);

	// Delete string
	assert.equal(callStdcall(DLL, 'WindowsDeleteString', [h1]), S_OK);
});

test('WinRT activation, IInspectable COM vtables, parameterized IID, metadata & RestrictedErrorInfo', () => {
	const { mem, host, callStdcall, callCom } = createHarness();
	const WINRT = 'api-ms-win-core-winrt-l1-1-0.dll';
	const ERR = 'api-ms-win-core-winrt-error-l1-1-0.dll';

	// RoInitialize / apartment checks / RoUninitialize
	assert.equal(callStdcall(WINRT, 'RoInitialize', [RO_INIT_MULTITHREADED]), S_OK);
	assert.equal(callStdcall(WINRT, 'RoInitialize', [RO_INIT_MULTITHREADED]), S_FALSE);
	assert.equal(callStdcall(WINRT, 'RoInitialize', [RO_INIT_SINGLETHREADED]), RPC_E_CHANGED_MODE);

	// RoGetActivationFactory for Windows.UI.Xaml.Controls.Button
	const hBtn = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Controls.Button');
	const iidBuf = mem.heapAlloc(16, true);
	writeGuid(mem, iidBuf, IID_IActivationFactory);
	const outFactory = mem.heapAlloc(4, true);
	assert.equal(callStdcall(WINRT, 'RoGetActivationFactory', [hBtn, iidBuf, outFactory]), S_OK);
	const factoryAddr = mem.readU32(outFactory);
	assert.notEqual(factoryAddr, 0);

	// Call IActivationFactory::ActivateInstance (slot 6) through COM vtable
	const outInst = mem.heapAlloc(4, true);
	assert.equal(callCom(factoryAddr, 6, [outInst]), S_OK);
	const instAddr = mem.readU32(outInst);
	assert.notEqual(instAddr, 0);

	// IUnknown::AddRef (slot 1) & QueryInterface (slot 0)
	assert.equal(callCom(instAddr, 1), 2);
	const outQi = mem.heapAlloc(4, true);
	writeGuid(mem, iidBuf, IID_IInspectable);
	assert.equal(callCom(instAddr, 0, [iidBuf, outQi]), S_OK);
	assert.equal(mem.readU32(outQi), instAddr);
	assert.equal(callCom(instAddr, 2), 2); // Release back to 2

	// Unknown IID returns E_NOINTERFACE
	writeGuid(mem, iidBuf, '11111111-2222-3333-4444-555555555555');
	assert.equal(callCom(instAddr, 0, [iidBuf, outQi]), E_NOINTERFACE);

	// IInspectable::GetRuntimeClassName (slot 4) & GetTrustLevel (slot 5) & GetIids (slot 3)
	const outClassName = mem.heapAlloc(4, true);
	assert.equal(callCom(instAddr, 4, [outClassName]), S_OK);
	assert.equal(host.winrt.hstrings.readJs(mem.readU32(outClassName)), 'Windows.UI.Xaml.Controls.Button');

	const outTrust = mem.heapAlloc(4, true);
	assert.equal(callCom(instAddr, 5, [outTrust]), S_OK);
	assert.equal(mem.readU32(outTrust), 0); // BaseTrust

	const outIidCount = mem.heapAlloc(4, true);
	const outIidArray = mem.heapAlloc(4, true);
	assert.equal(callCom(instAddr, 3, [outIidCount, outIidArray]), S_OK);
	assert.ok(mem.readU32(outIidCount) >= 1);

	// RoActivateInstance for unknown class returns REGDB_E_CLASSNOTREG
	const hUnknown = host.winrt.hstrings.createFromJs(mem, 'Contoso.DoesNotExist');
	assert.equal(callStdcall(WINRT, 'RoActivateInstance', [hUnknown, outInst]), REGDB_E_CLASSNOTREG);

	// RoRegisterActivationFactories & RoRevokeActivationFactories
	const hCustom = host.winrt.hstrings.createFromJs(mem, 'Contoso.CustomWidget');
	const classIds = mem.heapAlloc(4, true);
	const cbs = mem.heapAlloc(4, true);
	mem.writeU32(classIds, hCustom);
	mem.writeU32(cbs, 0x0040_5500);
	const outCookie = mem.heapAlloc(4, true);
	assert.equal(callStdcall(WINRT, 'RoRegisterActivationFactories', [classIds, cbs, 1, outCookie]), S_OK);
	assert.equal(callStdcall(WINRT, 'RoActivateInstance', [hCustom, outInst]), S_OK);
	callStdcall(WINRT, 'RoRevokeActivationFactories', [mem.readU32(outCookie)]);
	assert.equal(callStdcall(WINRT, 'RoActivateInstance', [hCustom, outInst]), REGDB_E_CLASSNOTREG);

	// RoGetParameterizedTypeInstanceIID deterministic GUID
	const elemArr = mem.heapAlloc(8, true);
	mem.writeU32(elemArr, mem.allocStaticStringW('Windows.Foundation.Collections.IVector`1'));
	mem.writeU32(elemArr + 4, mem.allocStaticStringW('String'));
	const piid1 = mem.heapAlloc(16, true);
	const piid2 = mem.heapAlloc(16, true);
	assert.equal(
		callStdcall('api-ms-win-core-winrt-roparameterizediid-l1-1-0.dll', 'RoGetParameterizedTypeInstanceIID', [2, elemArr, 0, piid1, 0]),
		S_OK,
	);
	assert.equal(
		callStdcall('api-ms-win-core-winrt-roparameterizediid-l1-1-0.dll', 'RoGetParameterizedTypeInstanceIID', [2, elemArr, 0, piid2, 0]),
		S_OK,
	);
	assert.equal(readGuid(mem, piid1), readGuid(mem, piid2));

	// RoOriginateError -> GetRestrictedErrorInfo -> IRestrictedErrorInfo::GetErrorDetails (slot 6)
	const hErrMsg = host.winrt.hstrings.createFromJs(mem, 'Division by zero in calculator');
	assert.equal(callStdcall(ERR, 'RoOriginateError', [0x8007_0057, hErrMsg]), 1);
	const outErrInfo = mem.heapAlloc(4, true);
	assert.equal(callStdcall(ERR, 'GetRestrictedErrorInfo', [outErrInfo]), S_OK);
	const errInfoAddr = mem.readU32(outErrInfo);
	assert.notEqual(errInfoAddr, 0);

	writeGuid(mem, iidBuf, IID_IRestrictedErrorInfo);
	assert.equal(callCom(errInfoAddr, 0, [iidBuf, outQi]), S_OK);

	const descOut = mem.heapAlloc(4, true);
	const hrOut = mem.heapAlloc(4, true);
	const rdescOut = mem.heapAlloc(4, true);
	const capOut = mem.heapAlloc(4, true);
	assert.equal(callCom(errInfoAddr, 6, [descOut, hrOut, rdescOut, capOut]), S_OK);
	assert.equal(mem.readU32(hrOut), 0x8007_0057);
	assert.equal(mem.readWString(mem.readU32(descOut)), 'Division by zero in calculator');

	callStdcall(WINRT, 'RoUninitialize', []);
	callStdcall(WINRT, 'RoUninitialize', []);
});

test('AppModel DLLs, CoreMessaging, DirectComposition, twinapi & NtKernel-backed ApplicationData', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const { mem, host, callStdcall } = createHarness({ kernel });

	// AppModel runtime queries
	const lenPtr = mem.heapAlloc(4, true);
	const bufPtr = mem.heapAlloc(512, true);
	mem.writeU32(lenPtr, 256);
	assert.equal(
		callStdcall('api-ms-win-appmodel-runtime-l1-1-0.dll', 'GetCurrentPackageFullName', [lenPtr, bufPtr]),
		0,
	);
	assert.equal(mem.readWString(bufPtr), 'Microsoft.WindowsCalculator_10.2103.8.0_x64__8wekyb3d8bbwe');

	mem.writeU32(lenPtr, 256);
	assert.equal(
		callStdcall('api-ms-win-appmodel-runtime-l1-1-0.dll', 'GetCurrentPackageFamilyName', [lenPtr, bufPtr]),
		0,
	);
	assert.equal(mem.readWString(bufPtr), 'Microsoft.WindowsCalculator_8wekyb3d8bbwe');

	const policyPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('api-ms-win-appmodel-runtime-l1-1-1.dll', 'AppPolicyGetWindowingModel', [0, policyPtr]),
		0,
	);
	assert.equal(mem.readU32(policyPtr), 2); // AppPolicyWindowingModel_Universal

	// CoreMessaging::CreateDispatcherQueueController (12-byte struct by value + out ptr = 4 args)
	const outDqc = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('CoreMessaging.dll', 'CreateDispatcherQueueController', [12, 2, 0, outDqc]),
		S_OK,
	);
	assert.notEqual(mem.readU32(outDqc), 0);

	// DirectComposition::DCompositionCreateDevice & DCompositionCreateSurfaceHandle
	const outDcomp = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dcomp.dll', 'DCompositionCreateDevice', [0, 0, outDcomp]), S_OK);
	assert.notEqual(mem.readU32(outDcomp), 0);
	const outSurf = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dcomp.dll', 'DCompositionCreateSurfaceHandle', [0, 0, outSurf]), S_OK);
	assert.notEqual(mem.readU32(outSurf), 0);

	// Windows.UI.Xaml.dll::DllGetActivationFactory
	const hGrid = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Controls.Grid');
	const outGridFactory = mem.heapAlloc(4, true);
	assert.equal(callStdcall('Windows.UI.Xaml.dll', 'DllGetActivationFactory', [hGrid, outGridFactory]), S_OK);
	assert.notEqual(mem.readU32(outGridFactory), 0);

	// ApplicationData LocalFolder (VFS) + LocalSettings (NtKernel registry)
	const appData = host.appModel.applicationData;
	await appData.localFolder.writeTextAsync('history.json', '{"items":["2+2=4"]}');
	assert.equal(await appData.localFolder.readTextAsync('history.json'), '{"items":["2+2=4"]}');

	appData.localSettings.setValue('CalculatorMode', 'Scientific');
	appData.localSettings.setValue('AlwaysOnTop', 1);
	assert.equal(appData.localSettings.getValue('CalculatorMode'), 'Scientific');
	assert.equal(appData.localSettings.getValue('AlwaysOnTop'), 1);

	// CoreApplication + CoreWindow + CoreDispatcher + UISettings + AnalyticsInfo + Globalization
	const { coreApplication, coreWindow, applicationView, uiSettings, analyticsInfo } = host.appModel;
	let suspended = false;
	let resumed = false;
	coreApplication.suspending.add(() => { suspended = true; });
	coreApplication.resuming.add(() => { resumed = true; });
	coreApplication.triggerSuspend();
	coreApplication.triggerResume();
	assert.equal(suspended, true);
	assert.equal(resumed, true);

	const order = [];
	const pLow = coreWindow.dispatcher.runAsync(CoreDispatcherPriority.Low, () => order.push('low'));
	const pHigh = coreWindow.dispatcher.runAsync(CoreDispatcherPriority.High, () => order.push('high'));
	coreWindow.dispatcher.processEvents(CoreProcessEventsOption.ProcessAllIfPresent);
	await Promise.all([pLow, pHigh]);
	assert.deepEqual(order, ['high', 'low']);

	applicationView.setPreferredMinSize({ width: 320, height: 500 });
	assert.equal(applicationView.tryResizeView({ width: 400, height: 600 }), true);
	assert.equal(coreWindow.bounds.width, 400);
	assert.equal(coreWindow.bounds.height, 600);

	assert.equal(uiSettings.getColorValue(UIColorType.Accent).r, 0);
	assert.equal(uiSettings.getColorValue(UIColorType.Accent).g, 120);
	assert.equal(uiSettings.getColorValue(UIColorType.Accent).b, 212);

	assert.equal(analyticsInfo.versionInfo.deviceFamily, 'Windows.Desktop');
	assert.equal(analyticsInfo.versionInfo.deviceFamilyVersion, WIN11_DEVICE_FAMILY_VERSION);

	const decFmt = new DecimalFormatter(['en-US']);
	assert.equal(decFmt.formatInt(12345), '12,345');
	assert.equal(decFmt.parseDouble('12,345.5'), 12345.5);
	assert.equal(new PercentFormatter(['en-US']).formatDouble(0.25), '25%');
	assert.equal(new CurrencyFormatter('USD', ['en-US']).formatDouble(19.99), '$19.99');
});

test('XamlHost: DependencyProperty binding, WinUI theme resources, Grid/StackPanel/Button/TextBlock calculator tree', async () => {
	const host = new UwpRuntimeHost({ theme: 'dark' });
	const app = host.xaml.application;
	const win = host.xaml.currentWindow;

	// Observable ViewModel for OneWay/TwoWay DependencyProperty binding
	const vm = {
		display: '0',
		propertyChanged: new WinRtEvent(),
		setDisplay(val) {
			this.display = val;
			this.propertyChanged.emit('display');
		},
	};

	const root = new Grid();
	root.name = 'CalculatorRoot';
	root.background = app.resources.get('SystemControlBackgroundChromeMediumLowBrush');
	assert.ok(root.background instanceof AcrylicBrush);
	root.rowDefinitions.push({ height: { value: 1, unitType: 'Auto' } });
	root.rowDefinitions.push({ height: { value: 1, unitType: 'Star' } });
	root.columnDefinitions.push({ width: { value: 1, unitType: 'Star' } });
	root.columnDefinitions.push({ width: { value: 1, unitType: 'Star' } });
	root.rowSpacing = 4;
	root.columnSpacing = 4;
	root.padding = thickness(8);

	const display = new TextBlock();
	display.name = 'CalculatorResults';
	display.fontSize = 36;
	display.fontWeight = '600';
	display.textAlignment = 'Right';
	display.foreground = app.resources.get('SystemControlForegroundBaseHighBrush');
	display.setBinding(TextBlock.TextProperty, { source: vm, path: 'display', mode: 'OneWay' });
	Grid.setRow(display, 0);
	Grid.setColumn(display, 0);
	Grid.setColumnSpan(display, 2);
	root.addChild(display);

	const keypad = new StackPanel();
	keypad.orientation = 'Horizontal';
	keypad.spacing = 6;
	Grid.setRow(keypad, 1);
	Grid.setColumn(keypad, 0);
	Grid.setColumnSpan(keypad, 2);

	const btn7 = new Button('7');
	btn7.name = 'num7Button';
	btn7.background = app.resources.get('ButtonBackground');
	btn7.click.add(() => vm.setDisplay(vm.display === '0' ? '7' : vm.display + '7'));
	keypad.addChild(btn7);

	const btnEq = new Button(new FontIcon('\uE94E'));
	btnEq.name = 'equalButton';
	btnEq.background = app.resources.get('AccentButtonBackground');
	let eqClicks = 0;
	btnEq.click.add(() => { eqClicks++; });
	keypad.addChild(btnEq);

	root.addChild(keypad);

	// Additional WinUI controls smoke check
	const toggle = new ToggleButton('Always on top');
	toggle.invokeClick();
	assert.equal(toggle.isChecked, true);
	const chk = new CheckBox('Scientific');
	chk.invokeClick();
	assert.equal(chk.isChecked, true);

	const combo = new ComboBox();
	combo.items.push('Standard', 'Scientific', 'Programmer');
	combo.select(1);
	assert.equal(combo.selectedItem, 'Scientific');

	const list = new ListView();
	list.items.push('7 + 7 = 14');
	list.clickItem(0);
	assert.equal(list.selectedIndex, 0);

	const nav = new NavigationView();
	nav.menuItems.push({ content: 'Standard', tag: 'standard' }, { content: 'Scientific', tag: 'scientific' });
	nav.invokeItem('scientific');
	assert.equal(nav.selectedItem?.tag, 'scientific');

	const flyout = new Flyout();
	flyout.showAt(btn7);
	assert.equal(flyout.isOpen, true);
	flyout.hide();
	assert.equal(flyout.isOpen, false);

	const dialog = new ContentDialog();
	dialog.title = 'About Calculator';
	const dialogPromise = dialog.showAsync();
	assert.equal(dialog.isOpen, true);
	dialog.hide('Primary');
	assert.equal(await dialogPromise, 'Primary');

	// TwoWay binding on TextBox
	const inputModel = { query: 'init', propertyChanged: new WinRtEvent() };
	const box = new TextBox();
	box.setBinding(TextBox.TextProperty, { source: inputModel, path: 'query', mode: 'TwoWay' });
	assert.equal(box.text, 'init');
	box.text = 'updated';
	assert.equal(inputModel.query, 'updated');

	// Mount into Window, trigger clicks, verify findName and HTML output
	app.start(() => {
		win.content = root;
		win.activate();
	});
	assert.equal(app.isStarted, true);
	assert.equal(win.visible, true);
	assert.equal(root.findName('CalculatorResults'), display);

	btn7.invokeClick();
	btn7.invokeClick();
	btnEq.invokeClick();
	assert.equal(display.text, '77');
	assert.equal(eqClicks, 1);

	const html = win.renderToHtml();
	assert.ok(html.includes('data-xaml="Grid"'));
	assert.ok(html.includes('display:grid'));
	assert.ok(html.includes('backdrop-filter:blur(20px)'));
	assert.ok(html.includes('data-name="CalculatorResults"'));
	assert.ok(html.includes('>77<'));
	assert.ok(html.includes('data-xaml="FontIcon"'));

	// Custom DependencyProperty test
	const CustomProp = DependencyProperty.register('Counter', 'CustomObj', 42);
	const obj = new DependencyObject();
	assert.equal(obj.getValue(CustomProp), 42);
	let observed = null;
	const cbToken = obj.registerPropertyChangedCallback(CustomProp, (_s, _p, o, n) => { observed = [o, n]; });
	obj.setValue(CustomProp, 99);
	assert.deepEqual(observed, [42, 99]);
	obj.unregisterPropertyChangedCallback(CustomProp, cbToken);
	obj.clearValue(CustomProp);
	assert.equal(obj.getValue(CustomProp), 42);
});

test('vccorlib140_app.dll: Heap, ControlBlock, Activation, EventSource, WinRTraise, Console::WriteLine', () => {
	const { mem, host, callStdcall, callCdecl } = createHarness();
	const DLL = 'vccorlib140_app.dll';

	// MSVC symbol normalization check
	assert.equal(normalizeCppSymbol('?Allocate@Heap@Details@Platform@@SAPAXII@Z'), 'Platform::Details::Heap::Allocate');
	assert.equal(normalizeCppSymbol('?_Xout_of_range@std@@YAXPEBD@Z'), 'std::_Xout_of_range');
	assert.equal(normalizeCppSymbol('??0event@Concurrency@@QEAA@XZ'), 'Concurrency::event::ctor');

	// Heap Allocate / Free (both mangled and demangled)
	const p1 = callCdecl(DLL, '?Allocate@Heap@Details@Platform@@SAPAXII@Z', [64, 8]);
	assert.notEqual(p1, 0);
	callCdecl(DLL, '?Free@Heap@Details@Platform@@SAXPAX@Z', [p1]);
	const p2 = callCdecl(DLL, 'Platform::Details::Heap::AllocateException', [32]);
	assert.notEqual(p2, 0);
	callCdecl(DLL, 'Platform::Details::Heap::FreeException', [p2]);

	// InitializeData / UninitializeData
	assert.equal(callCdecl(DLL, 'Platform::Details::InitializeData', [1]), S_OK);
	assert.equal(host.crt.initializedData, true);
	assert.equal(host.winrt.initialized, true);

	// ControlBlock: CreateWeakReference, __abi_AddRef, ResolveWeakReference, __abi_Release
	const targetObj = mem.heapAlloc(16, true);
	const cbAddr = callCdecl(DLL, 'Platform::Details::ControlBlock::CreateWeakReference', [targetObj]);
	assert.notEqual(cbAddr, 0);
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::__abi_AddRef', [cbAddr]), 2);

	const iidBuf = mem.heapAlloc(16, true);
	writeGuid(mem, iidBuf, IID_IInspectable);
	const outResolved = mem.heapAlloc(4, true);
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::ResolveWeakReference', [cbAddr, iidBuf, outResolved]), S_OK);
	assert.equal(mem.readU32(outResolved), targetObj);

	// Release back to 0, then ResolveWeakReference should return null
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::__abi_Release', [cbAddr]), 2);
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::__abi_Release', [cbAddr]), 1);
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::__abi_Release', [cbAddr]), 0);
	assert.equal(callStdcall(DLL, 'Platform::Details::ControlBlock::ResolveWeakReference', [cbAddr, iidBuf, outResolved]), S_OK);
	assert.equal(mem.readU32(outResolved), 0);

	// GetActivationFactory, CreateValue, ReCreateException
	const hBtn = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Controls.Button');
	const outFactory = mem.heapAlloc(4, true);
	writeGuid(mem, iidBuf, IID_IActivationFactory);
	assert.equal(callStdcall(DLL, 'Platform::Details::GetActivationFactory', [hBtn, iidBuf, outFactory]), S_OK);
	assert.notEqual(mem.readU32(outFactory), 0);

	const valObj = callCdecl(DLL, 'Platform::Details::CreateValue', [4, 42]);
	assert.notEqual(valObj, 0);
	const exObj = callCdecl(DLL, 'Platform::Details::ReCreateException', [0x8007_0057]);
	assert.notEqual(exObj, 0);

	// EventSource lifecycle
	const listPtr = mem.heapAlloc(4, true);
	const tokenOut = mem.heapAlloc(8, true);
	callCdecl(DLL, 'Platform::Details::EventSourceInitialize', [listPtr]);
	const tok = callCdecl(DLL, 'Platform::Details::EventSourceAdd', [listPtr, 0, 0x0040_9900, tokenOut]);
	assert.equal(mem.readU32(tokenOut), tok);
	assert.equal(callCdecl(DLL, 'Platform::Details::EventSourceGetTargetArraySize', [listPtr]), 1);
	callCdecl(DLL, 'Platform::Details::EventSourceRemove', [listPtr, 0, tok]);
	assert.equal(callCdecl(DLL, 'Platform::Details::EventSourceGetTargetArraySize', [listPtr]), 0);
	callCdecl(DLL, 'Platform::Details::EventSourceUninitialize', [listPtr]);

	// __abi_WinRTraise* exception suite
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseException', [0x8000_4005]), 0x8000_4005);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseCOMException', [0x8007_0005]), 0x8007_0005);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseFailureException', []), 0x8000_4005);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseOutOfMemoryException', []), 0x8007_000e);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseInvalidArgumentException', []), 0x8007_0057);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseNullReferenceException', []), 0x8000_4003);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseNotImplementedException', []), 0x8000_4001);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseAccessDeniedException', []), 0x8007_0005);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseWrongThreadException', []), RPC_E_WRONG_THREAD);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseDisconnectedException', []), RPC_E_DISCONNECTED);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseChangedStateException', []), 0x8000_000c);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseOutOfBoundsException', []), 0x8000_000b);
	assert.equal(callStdcall(DLL, '__abi_WinRTraiseClassNotRegisteredException', []), REGDB_E_CLASSNOTREG);
	assert.equal(host.crt.exceptions.length, 13);

	// Console::WriteLine with HSTRING and raw UTF-16
	const hMsg = host.winrt.hstrings.createFromJs(mem, 'Hello from C++/CX');
	callCdecl(DLL, 'Platform::Details::Console::WriteLine', [hMsg]);
	const wMsg = mem.allocStaticStringW('Raw wide line');
	callCdecl(DLL, 'Platform::Details::Console::WriteLine', [wMsg]);
	assert.deepEqual(host.crt.consoleOutput, ['Hello from C++/CX', 'Raw wide line']);

	callCdecl(DLL, 'Platform::Details::UninitializeData', [0]);
	assert.equal(host.crt.initializedData, false);
});

test('vcruntime140_app.dll & vcruntime140_1_app.dll: intrinsics, EH, RTTI, VCRT helpers', () => {
	const { mem, callStdcall, callCdecl } = createHarness();
	const DLL = 'vcruntime140_app.dll';
	const DLL1 = 'vcruntime140_1_app.dll';

	// memcpy, overlapping memmove, memset, memcmp, memchr
	const bufA = mem.heapAlloc(32, true);
	const bufB = mem.heapAlloc(32, true);
	mem.writeCString(bufA, 'ABCDEFGH');
	assert.equal(callCdecl(DLL, 'memcpy', [bufB, bufA, 9]), bufB);
	assert.equal(mem.readCString(bufB), 'ABCDEFGH');
	assert.equal(callCdecl(DLL, 'memcmp', [bufA, bufB, 8]), 0);
	assert.equal(callCdecl(DLL, 'memmove', [bufB + 2, bufB, 6]), bufB + 2);
	assert.equal(mem.readCString(bufB), 'ABABCDEF');
	assert.equal(callCdecl(DLL, 'memset', [bufA, 0x5a, 4]), bufA);
	assert.equal(mem.readCString(bufA), 'ZZZZEFGH');
	assert.equal(callCdecl(DLL, 'memchr', [bufA, 0x45, 8]), bufA + 4);

	// strchr, strrchr, strstr, wcschr, wcsrchr, wcsstr
	const s = mem.allocStaticStringA('calc.exe.bak');
	assert.equal(callCdecl(DLL, 'strchr', [s, '.'.charCodeAt(0)]), s + 4);
	assert.equal(callCdecl(DLL, 'strrchr', [s, '.'.charCodeAt(0)]), s + 8);
	assert.equal(callCdecl(DLL, 'strstr', [s, mem.allocStaticStringA('exe')]), s + 5);

	const ws = mem.allocStaticStringW('calc.exe.bak');
	assert.equal(callCdecl(DLL, 'wcschr', [ws, '.'.charCodeAt(0)]), ws + 8);
	assert.equal(callCdecl(DLL, 'wcsrchr', [ws, '.'.charCodeAt(0)]), ws + 16);
	assert.equal(callCdecl(DLL, 'wcsstr', [ws, mem.allocStaticStringW('exe')]), ws + 10);

	// EH & RTTI
	assert.equal(callCdecl(DLL, '__CxxFrameHandler3', []), 1);
	assert.equal(callCdecl(DLL1, '__CxxFrameHandler4', []), 1);
	callStdcall(DLL, '_CxxThrowException', [0x1234_5678, 0]);
	const curExSlot = callCdecl(DLL, '__current_exception', []);
	assert.equal(mem.readU32(curExSlot), 0x1234_5678);
	assert.notEqual(callCdecl(DLL, '__current_exception_context', []), 0);

	const exFrom = mem.heapAlloc(8, true);
	const exTo = mem.heapAlloc(8, true);
	mem.writeU32(exFrom, mem.allocStaticStringA('boom'));
	mem.writeU8(exFrom + 4, 1);
	callCdecl(DLL, '__std_exception_copy', [exFrom, exTo]);
	assert.equal(mem.readCString(mem.readU32(exTo)), 'boom');
	callCdecl(DLL, '__std_exception_destroy', [exTo]);
	assert.equal(mem.readU32(exTo), 0);

	const tiA = mem.heapAlloc(32, true);
	const tiB = mem.heapAlloc(32, true);
	mem.writeCString(tiA + 4, '.?AVCalculator@@');
	mem.writeCString(tiB + 4, '.?AVCalculator@@');
	assert.equal(callCdecl(DLL, '__std_type_info_compare', [tiA, tiB]), 0);
	assert.equal(mem.readCString(callCdecl(DLL, '__std_type_info_name', [tiA])), '?AVCalculator@@');
	assert.equal(callCdecl(DLL, '__std_type_info_hash', [tiA]), callCdecl(DLL, '__std_type_info_hash', [tiB]));

	callCdecl(DLL, '_purecall', []);
	const cs = mem.heapAlloc(24, true);
	assert.equal(callStdcall(DLL, '__vcrt_InitializeCriticalSectionEx', [cs, 4000, 0]), 1);
	assert.equal(callStdcall(DLL, '__vcrt_GetModuleHandleW', [0]), 0x0040_0000);
	assert.notEqual(callStdcall(DLL, '__vcrt_LoadLibraryExW', [mem.allocStaticStringW('kernel32.dll'), 0, 0]), 0);
});

test('msvcp140_app.dll & concrt140_app.dll: mutex, condvar, perf, error maps, atomic wait, Concurrency', () => {
	const { mem, cpu, host, callStdcall, callCdecl } = createHarness();
	const MSVCP = 'msvcp140_app.dll';
	const ATOMIC = 'msvcp140_atomic_wait.dll';
	const CONCRT = 'concrt140_app.dll';

	// _X* throwers (including mangled std::_Xout_of_range)
	callCdecl(MSVCP, '?_Xout_of_range@std@@YAXPEBD@Z', [mem.allocStaticStringA('index out of bounds')]);
	callCdecl(MSVCP, '_Xlength_error', [mem.allocStaticStringA('vector too long')]);
	callCdecl(MSVCP, '_Xbad_alloc', []);
	callCdecl(MSVCP, '_Xbad_function_call', []);
	callCdecl(MSVCP, '_Xinvalid_argument', [mem.allocStaticStringA('bad arg')]);
	callCdecl(MSVCP, '_Xoverflow_error', [mem.allocStaticStringA('overflow')]);
	callCdecl(MSVCP, '_Xruntime_error', [mem.allocStaticStringA('runtime')]);
	assert.equal(host.crt.exceptions.length, 7);
	assert.equal(host.crt.exceptions[0].message, 'index out of bounds');

	// _Mtx_* lifecycle
	const mtx = mem.heapAlloc(48, true);
	assert.equal(callCdecl(MSVCP, '_Mtx_init_in_situ', [mtx, 1]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_current_owns', [mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_lock', [mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_current_owns', [mtx]), 1);
	assert.equal(callCdecl(MSVCP, '_Mtx_trylock', [mtx]), 3); // busy (non-recursive)
	assert.equal(callCdecl(MSVCP, '_Mtx_unlock', [mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_trylock', [mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_unlock', [mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Mtx_destroy_in_situ', [mtx]), 0);

	// _Cnd_* & _Thrd_* & _Query_perf_*
	const cnd = mem.heapAlloc(40, true);
	assert.equal(callCdecl(MSVCP, '_Cnd_init_in_situ', [cnd]), 0);
	assert.equal(callCdecl(MSVCP, '_Cnd_wait', [cnd, mtx]), 0);
	assert.equal(callCdecl(MSVCP, '_Cnd_timedwait', [cnd, mtx, 0]), 0);
	assert.equal(callCdecl(MSVCP, '_Cnd_signal', [cnd]), 0);
	assert.equal(callCdecl(MSVCP, '_Cnd_broadcast', [cnd]), 0);
	assert.equal(callCdecl(MSVCP, '_Cnd_destroy_in_situ', [cnd]), 0);

	assert.equal(callCdecl(MSVCP, '_Thrd_id', []), 1204);
	assert.equal(callCdecl(MSVCP, '_Thrd_hardware_concurrency', []), 4);
	assert.equal(callCdecl(MSVCP, '_Thrd_yield', []), 0);
	assert.equal(callCdecl(MSVCP, '_Thrd_sleep', [0]), 0);

	const freqLo = callCdecl(MSVCP, '_Query_perf_frequency', []);
	assert.equal(freqLo, 10_000_000);
	const c1Lo = callCdecl(MSVCP, '_Query_perf_counter', []);
	const c1 = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(c1Lo >>> 0);
	const c2Lo = callCdecl(MSVCP, '_Query_perf_counter', []);
	const c2 = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(c2Lo >>> 0);
	assert.ok(c2 > c1);

	// Error maps, locale, atomic wait
	assert.equal(mem.readCString(callCdecl(MSVCP, '_Syserror_map', [22])), 'invalid argument');
	assert.equal(callCdecl(MSVCP, '_Winerror_map', [5]), 13);
	assert.notEqual(callCdecl(MSVCP, 'std::locale::_Getgloballocale', []), 0);
	assert.equal(callStdcall(ATOMIC, '__std_atomic_wait_direct', [0, 0, 4, 0]), 1);
	assert.equal(callStdcall(ATOMIC, '__std_atomic_notify_one_direct', [0]), 0);
	assert.equal(callStdcall(ATOMIC, '__std_atomic_notify_all_direct', [0]), 0);

	// concrt140_app.dll: CurrentScheduler, Context, event, reader_writer_lock, critical_section, Alloc/Free
	assert.notEqual(callCdecl(CONCRT, 'Concurrency::details::CurrentScheduler::Get', []), 0);
	assert.equal(callCdecl(CONCRT, 'Concurrency::details::CurrentScheduler::GetNumberOfVirtualProcessors', []), 4);
	assert.equal(callCdecl(CONCRT, 'Concurrency::Context::Yield', []), 0);

	const ev = mem.heapAlloc(16, true);
	callCdecl(CONCRT, '??0event@Concurrency@@QEAA@XZ', [ev]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::event::_Wait', [ev, 0]), COOPERATIVE_WAIT_TIMEOUT);
	callCdecl(CONCRT, '?_Set@event@Concurrency@@QAEXXZ', [ev]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::event::_Wait', [ev, 0]), 0);
	callCdecl(CONCRT, 'Concurrency::event::_Reset', [ev]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::event::_Wait', [ev, 0]), COOPERATIVE_WAIT_TIMEOUT);
	callCdecl(CONCRT, '??1event@Concurrency@@QEAA@XZ', [ev]);

	const rw = mem.heapAlloc(16, true);
	callCdecl(CONCRT, 'Concurrency::reader_writer_lock::ctor', [rw]);
	callCdecl(CONCRT, 'Concurrency::reader_writer_lock::lock_read', [rw]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::reader_writer_lock::try_lock', [rw]), 0);
	callCdecl(CONCRT, 'Concurrency::reader_writer_lock::unlock', [rw]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::reader_writer_lock::try_lock', [rw]), 1);
	assert.equal(callCdecl(CONCRT, 'Concurrency::reader_writer_lock::try_lock_read', [rw]), 0);
	callCdecl(CONCRT, 'Concurrency::reader_writer_lock::unlock', [rw]);

	const csec = mem.heapAlloc(16, true);
	callCdecl(CONCRT, 'Concurrency::critical_section::ctor', [csec]);
	callCdecl(CONCRT, 'Concurrency::critical_section::lock', [csec]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::critical_section::try_lock', [csec]), 0);
	callCdecl(CONCRT, 'Concurrency::critical_section::unlock', [csec]);
	assert.equal(callCdecl(CONCRT, 'Concurrency::critical_section::try_lock', [csec]), 1);
	callCdecl(CONCRT, 'Concurrency::critical_section::unlock', [csec]);

	const cMem = callCdecl(CONCRT, '?Alloc@Concurrency@@YAPEAX_K@Z', [128]);
	assert.notEqual(cMem, 0);
	callCdecl(CONCRT, '?Free@Concurrency@@YAXPEAX@Z', [cMem]);
});

test('api-ms-win-crt-*-l1-1-0.dll: runtime, heap, string, stdio, math, convert, locale, time, env, fs, utility', () => {
	const { mem, callCdecl, callCdeclF64 } = createHarness();

	// Runtime
	const RT = 'api-ms-win-crt-runtime-l1-1-0.dll';
	assert.equal(callCdecl(RT, '_initterm', [0, 0]), 0);
	assert.equal(callCdecl(RT, '_initterm_e', [0, 0]), 0);
	assert.equal(callCdecl(RT, '_configure_wide_argv', [1]), 0);
	assert.equal(callCdecl(RT, '_initialize_wide_environment', []), 0);
	const wenv = callCdecl(RT, '_get_initial_wide_environment', []);
	assert.notEqual(wenv, 0);
	assert.ok(mem.readWString(mem.readU32(wenv)).includes('='));

	const argcPtr = callCdecl(RT, '__p___argc', []);
	assert.equal(mem.readU32(argcPtr), 1);
	const wargvPtrPtr = callCdecl(RT, '__p___wargv', []);
	const wargvArr = mem.readU32(wargvPtrPtr);
	assert.ok(mem.readWString(mem.readU32(wargvArr)).endsWith('.exe'));

	const onexitTbl = mem.heapAlloc(12, true);
	assert.equal(callCdecl(RT, '_initialize_onexit_table', [onexitTbl]), 0);
	assert.equal(callCdecl(RT, '_register_onexit_function', [onexitTbl, 0x0040_2200]), 0);
	assert.equal(callCdecl(RT, '_execute_onexit_table', [onexitTbl]), 0);
	assert.equal(callCdecl(RT, '_crt_atexit', [0x0040_3300]), 0);

	// Heap (+ _o_ private wrappers)
	const HEAP = 'api-ms-win-crt-heap-l1-1-0.dll';
	const m1 = callCdecl(HEAP, 'malloc', [64]);
	assert.notEqual(m1, 0);
	const m2 = callCdecl(HEAP, 'realloc', [m1, 128]);
	assert.notEqual(m2, 0);
	callCdecl(HEAP, 'free', [m2]);
	const c1 = callCdecl(HEAP, 'calloc', [4, 16]);
	assert.equal(mem.readU32(c1), 0);
	callCdecl(HEAP, '_o_free', [c1]);
	const om = callCdecl('api-ms-win-crt-private-l1-1-0.dll', '_o_malloc', [32]);
	assert.notEqual(om, 0);
	callCdecl('api-ms-win-crt-private-l1-1-0.dll', '_o_free', [om]);

	// String
	const STR = 'api-ms-win-crt-string-l1-1-0.dll';
	assert.equal(callCdecl(STR, 'strlen', [mem.allocStaticStringA('vibeOS')]), 6);
	assert.equal(callCdecl(STR, 'wcslen', [mem.allocStaticStringW('Calculator')]), 10);
	assert.equal(callCdecl(STR, '_wcsicmp', [mem.allocStaticStringW('WinUI'), mem.allocStaticStringW('winui')]), 0);

	// Stdio
	const STDIO = 'api-ms-win-crt-stdio-l1-1-0.dll';
	assert.notEqual(callCdecl(STDIO, '__acrt_iob_func', [1]), 0);

	// Math
	const MATH = 'api-ms-win-crt-math-l1-1-0.dll';
	assert.equal(callCdeclF64(MATH, 'sqrt', [81]), 9);
	assert.equal(callCdeclF64(MATH, 'pow', [2, 10]), 1024);
	assert.equal(callCdeclF64(MATH, '_o_fabs', [-42.5]), 42.5);

	// Convert
	const CVT = 'api-ms-win-crt-convert-l1-1-0.dll';
	assert.equal(callCdecl(CVT, 'atoi', [mem.allocStaticStringA('1337')]), 1337);
	assert.equal(callCdecl(CVT, '_wtoi', [mem.allocStaticStringW('-42')]) | 0, -42);
	assert.equal(callCdecl(CVT, 'strtol', [mem.allocStaticStringA('0xFF'), 0, 0]), 255);

	// Locale, Time, Environment, Filesystem, Utility
	assert.equal(mem.readCString(callCdecl('api-ms-win-crt-locale-l1-1-0.dll', 'setlocale', [0, 0])), 'C');
	const tBuf = mem.heapAlloc(8, true);
	callCdecl('api-ms-win-crt-time-l1-1-0.dll', '_time64', [tBuf]);
	assert.ok(mem.readU64(tBuf) > 1_700_000_000n);

	const ENV = 'api-ms-win-crt-environment-l1-1-0.dll';
	assert.equal(mem.readCString(callCdecl(ENV, 'getenv', [mem.allocStaticStringA('SystemRoot')])), 'C:\\Windows');
	callCdecl(ENV, '_putenv_s', [mem.allocStaticStringA('VIBE_TEST'), mem.allocStaticStringA('ok')]);
	assert.equal(mem.readWString(callCdecl(ENV, '_wgetenv', [mem.allocStaticStringW('VIBE_TEST')])), 'ok');

	const FS = 'api-ms-win-crt-filesystem-l1-1-0.dll';
	assert.equal(mem.readWString(callCdecl(FS, '_wgetcwd', [0, 64])), 'C:\\');
	assert.equal(callCdecl(FS, '_waccess', [mem.allocStaticStringW('C:\\'), 0]), 0);

	const UTIL = 'api-ms-win-crt-utility-l1-1-0.dll';
	callCdecl(UTIL, 'srand', [12345]);
	const r1 = callCdecl(UTIL, 'rand', []);
	callCdecl(UTIL, 'srand', [12345]);
	assert.equal(callCdecl(UTIL, 'rand', []), r1);
	assert.equal(callCdecl(UTIL, 'abs', [-99 >>> 0]), 99);
	assert.equal(callCdecl(UTIL, '_rotl', [0x8000_0001, 1]), 0x0000_0003);
});
