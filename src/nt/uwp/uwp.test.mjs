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

	return { mem, cpu, imports, host, callStdcall, callCom };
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
