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
const { HleImportRegistry } = await import('./peLoader.ts');
const {
	WebView2Engine,
	createStompWebView2Host,
	getWebView2RegistryEntries,
	writeGuidToMemory,
	WEBVIEW2_IIDS,
	WEBVIEW2_RUNTIME_VERSION,
	WEBVIEW2_CLIENT_GUID,
	S_OK,
	E_NOINTERFACE,
	E_INVALIDARG,
	COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
	COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
	COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW,
	COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
	COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
} = await import('./webview2.ts');

const f64Buf = new ArrayBuffer(8);
const f64View = new Float64Array(f64Buf);
const u32Pair = new Uint32Array(f64Buf);
function f64ToPair(v) {
	f64View[0] = v;
	return [u32Pair[0] >>> 0, u32Pair[1] >>> 0];
}
function readF64(mem, addr) {
	u32Pair[0] = mem.readU32(addr);
	u32Pair[1] = mem.readU32(addr + 4);
	return f64View[0];
}

function createHarness(hostAdapter) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const guestCallbacks = new Map();
	let nextCallbackAddr = 0x0045_0000;

	const engine = new WebView2Engine(imports, {
		hostAdapter,
		invokeGuestStdcall: (funcAddr, args) => {
			const cb = guestCallbacks.get(funcAddr >>> 0);
			assert.ok(cb, `Unregistered guest callback at 0x${(funcAddr >>> 0).toString(16)}`);
			return cb(args) ?? S_OK;
		},
	});

	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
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
		const handled = engine.dispatch(dll, fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, espBefore, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	}

	function callCom(objAddr, slotIndex, extraArgs = []) {
		const vtableAddr = mem.readU32(objAddr);
		const thunkAddr = mem.readU32(vtableAddr + slotIndex * 4);
		const entry = imports.resolve(thunkAddr);
		assert.ok(entry, `COM vtable slot ${slotIndex} did not resolve to a registered thunk`);
		return callStdcall(entry.dllName, entry.funcName, [objAddr, ...extraArgs]);
	}

	function makeComHandler(invokeFn) {
		const invokeAddr = nextCallbackAddr >>> 0;
		nextCallbackAddr = (nextCallbackAddr + 16) >>> 0;
		guestCallbacks.set(invokeAddr, invokeFn);

		const vtable = mem.heapAlloc(16, true);
		mem.writeU32(vtable + 12, invokeAddr); // slot 3 = Invoke
		const obj = mem.heapAlloc(8, true);
		mem.writeU32(obj, vtable);
		return obj >>> 0;
	}

	function allocWStr(text) {
		return mem.allocStaticStringW(text);
	}

	function allocGuid(guid) {
		const ptr = mem.heapAlloc(16, true);
		writeGuidToMemory(mem, ptr, guid);
		return ptr;
	}

	return { mem, cpu, imports, engine, callStdcall, callCom, makeComHandler, allocWStr, allocGuid };
}

test('WebView2Loader version query, semantic version compare, and registry auto-detection entries', () => {
	const { mem, callStdcall, allocWStr } = createHarness();

	// GetAvailableCoreWebView2BrowserVersionString
	const outPtr = mem.heapAlloc(4, true);
	const hr = callStdcall('WebView2Loader.dll', 'GetAvailableCoreWebView2BrowserVersionString', [0, outPtr]);
	assert.equal(hr, S_OK);
	const verPtr = mem.readU32(outPtr);
	assert.notEqual(verPtr, 0);
	assert.equal(mem.readWString(verPtr), WEBVIEW2_RUNTIME_VERSION);
	assert.equal(WEBVIEW2_RUNTIME_VERSION, '132.0.2957.127');

	// CompareBrowserVersions
	const resPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('WebView2Loader.dll', 'CompareBrowserVersions', [
			allocWStr('132.0.2957.127'),
			allocWStr('132.0.2957.127'),
			resPtr,
		]),
		S_OK,
	);
	assert.equal(mem.readI32(resPtr), 0);

	assert.equal(
		callStdcall('WebView2Loader.dll', 'CompareBrowserVersions', [
			allocWStr('131.0.2903.99'),
			allocWStr('132.0.2957.127'),
			resPtr,
		]),
		S_OK,
	);
	assert.equal(mem.readI32(resPtr), -1);

	assert.equal(
		callStdcall('WebView2Loader.dll', 'CompareBrowserVersions', [
			allocWStr('132.0.2957.128'),
			allocWStr('132.0.2957.127'),
			resPtr,
		]),
		S_OK,
	);
	assert.equal(mem.readI32(resPtr), 1);

	assert.equal(
		callStdcall('WebView2Loader.dll', 'CompareBrowserVersions', [
			allocWStr('not-a-version'),
			allocWStr('132.0.2957.127'),
			resPtr,
		]),
		E_INVALIDARG,
	);

	// Registry auto-detection entries for glorp & 6ct/clientpp
	const entries = getWebView2RegistryEntries();
	assert.equal(entries.length, 3);
	assert.ok(entries.some((e) => e.root === 'HKLM' && e.subKey.includes('WOW6432Node') && e.subKey.includes(WEBVIEW2_CLIENT_GUID)));
	assert.ok(entries.some((e) => e.root === 'HKLM' && !e.subKey.includes('WOW6432Node') && e.subKey.includes(WEBVIEW2_CLIENT_GUID)));
	assert.ok(entries.some((e) => e.root === 'HKCU' && e.subKey.includes(WEBVIEW2_CLIENT_GUID)));
	for (const entry of entries) {
		assert.equal(entry.values.pv, '132.0.2957.127');
		assert.ok(entry.values.location.includes('EdgeWebView'));
	}
});

test('EmbeddedBrowserWebView.dll internal entry point creates environment', () => {
	const { callStdcall, makeComHandler, allocWStr, engine } = createHarness();
	let envAddr = 0;
	const handler = makeComHandler(([, hr, env]) => {
		assert.equal(hr, S_OK);
		envAddr = env;
		return S_OK;
	});

	const hr = callStdcall('EmbeddedBrowserWebView.dll', 'CreateWebViewEnvironmentWithOptionsInternal', [
		1,
		0,
		allocWStr('C:\\Users\\vida\\AppData\\Local\\clientpp'),
		0,
		handler,
	]);
	assert.equal(hr, S_OK);
	assert.notEqual(envAddr, 0);
	assert.equal(engine.getEnvironmentState(envAddr)?.userDataFolder, 'C:\\Users\\vida\\AppData\\Local\\clientpp');
});

test('Full slavcp/glorp WebView2 COM flow: env -> controller -> webview -> settings -> swapper -> navigate -> messages -> script', () => {
	const hostLog = {
		surfaces: [],
		navigations: [],
		scriptsAdded: [],
		postedMessages: [],
		resourceSwaps: [],
		virtualHosts: [],
	};
	let hostCallbacks = {};
	const hostAdapter = {
		createSurface(controllerId, hwnd, bounds, visible) {
			hostLog.surfaces.push({ controllerId, hwnd, bounds, visible });
		},
		updateBounds(controllerId, bounds, zoomFactor) {
			hostLog.lastBounds = { controllerId, bounds, zoomFactor };
		},
		setVisible() {},
		setBackgroundColor(controllerId, color) {
			hostLog.bgColor = { controllerId, color };
		},
		navigate(controllerId, url, virtualHostMap) {
			hostLog.navigations.push({ controllerId, url, mappedHosts: [...virtualHostMap.keys()] });
		},
		navigateToString() {},
		reload() {},
		stop() {},
		executeScript(_controllerId, script) {
			if (script === '1 + 1') return '2';
			return JSON.stringify(`ran:${script}`);
		},
		addDocumentCreatedScript(controllerId, scriptId, script) {
			hostLog.scriptsAdded.push({ controllerId, scriptId, script });
		},
		removeDocumentCreatedScript() {},
		postWebMessage(controllerId, message, isJson) {
			hostLog.postedMessages.push({ controllerId, message, isJson });
		},
		setVirtualHostMapping(controllerId, hostName, folderPath, accessKind) {
			hostLog.virtualHosts.push({ controllerId, hostName, folderPath, accessKind });
		},
		onResourceSwap(controllerId, uri, response) {
			hostLog.resourceSwaps.push({ controllerId, uri, response });
		},
		setCallbacks(cbs) {
			hostCallbacks = cbs;
		},
		close() {},
	};

	const { mem, engine, callStdcall, callCom, makeComHandler, allocWStr, allocGuid } = createHarness(hostAdapter);

	// 1. CreateCoreWebView2EnvironmentWithOptions
	let envAddr = 0;
	const envHandler = makeComHandler(([, hr, createdEnv]) => {
		assert.equal(hr, S_OK);
		envAddr = createdEnv;
		return S_OK;
	});
	assert.equal(
		callStdcall('WebView2Loader.dll', 'CreateCoreWebView2EnvironmentWithOptions', [
			allocWStr('C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\132.0.2957.127'),
			allocWStr('C:\\Users\\vida\\AppData\\Local\\glorp'),
			0,
			envHandler,
		]),
		S_OK,
	);
	assert.notEqual(envAddr, 0);

	// Verify Environment QueryInterface across versioned IIDs
	const qiOut = mem.heapAlloc(4, true);
	assert.equal(callCom(envAddr, 0, [allocGuid(WEBVIEW2_IIDS.ICoreWebView2Environment12), qiOut]), S_OK);
	assert.equal(mem.readU32(qiOut), envAddr);
	assert.equal(callCom(envAddr, 0, [allocGuid('ffffffff-ffff-ffff-ffff-ffffffffffff'), qiOut]), E_NOINTERFACE);

	// 2. env->CreateCoreWebView2Controller(hwnd, handler)
	const hwnd = 0x0001_0042;
	let ctrlAddr = 0;
	const ctrlHandler = makeComHandler(([, hr, createdCtrl]) => {
		assert.equal(hr, S_OK);
		ctrlAddr = createdCtrl;
		return S_OK;
	});
	assert.equal(callCom(envAddr, 3, [hwnd, ctrlHandler]), S_OK);
	assert.notEqual(ctrlAddr, 0);
	assert.equal(hostLog.surfaces.length, 1);
	assert.equal(hostLog.surfaces[0].hwnd, hwnd);

	// Cast to ICoreWebView2Controller4 & configure bounds, zoom, background, external drop
	assert.equal(callCom(ctrlAddr, 0, [allocGuid(WEBVIEW2_IIDS.ICoreWebView2Controller4), qiOut]), S_OK);
	assert.equal(callCom(ctrlAddr, 37, [0]), S_OK); // put_AllowExternalDrop(false)
	assert.equal(callCom(ctrlAddr, 27, [0x0000_00ff]), S_OK); // put_DefaultBackgroundColor(A=255,R=0,G=0,B=0)
	assert.equal(callCom(ctrlAddr, 6, [0, 0, 1920, 1080]), S_OK); // put_Bounds
	const [zoomLo, zoomHi] = f64ToPair(1.25);
	assert.equal(callCom(ctrlAddr, 8, [zoomLo, zoomHi]), S_OK); // put_ZoomFactor

	const rectOut = mem.heapAlloc(16, true);
	assert.equal(callCom(ctrlAddr, 5, [rectOut]), S_OK); // get_Bounds
	assert.equal(mem.readI32(rectOut + 8), 1920);
	assert.equal(mem.readI32(rectOut + 12), 1080);

	const zoomOut = mem.heapAlloc(8, true);
	assert.equal(callCom(ctrlAddr, 7, [zoomOut]), S_OK); // get_ZoomFactor
	assert.equal(readF64(mem, zoomOut), 1.25);

	// 3. ctrl->get_CoreWebView2(&webview)
	const wvOut = mem.heapAlloc(4, true);
	assert.equal(callCom(ctrlAddr, 25, [wvOut]), S_OK);
	const wvAddr = mem.readU32(wvOut);
	assert.notEqual(wvAddr, 0);
	assert.equal(callCom(wvAddr, 0, [allocGuid(WEBVIEW2_IIDS.ICoreWebView2_22), qiOut]), S_OK);

	// 4. webview->get_Settings(&settings) -> cast ICoreWebView2Settings9
	const settingsOut = mem.heapAlloc(4, true);
	assert.equal(callCom(wvAddr, 3, [settingsOut]), S_OK);
	const settingsAddr = mem.readU32(settingsOut);
	assert.equal(callCom(settingsAddr, 0, [allocGuid(WEBVIEW2_IIDS.ICoreWebView2Settings9), qiOut]), S_OK);
	assert.equal(callCom(settingsAddr, 36, [0]), S_OK); // put_IsReputationCheckingRequired(false)
	assert.equal(callCom(settingsAddr, 32, [0]), S_OK); // put_IsSwipeNavigationEnabled(false)
	assert.equal(callCom(settingsAddr, 18, [0]), S_OK); // put_IsZoomControlEnabled(false)

	const uaOut = mem.heapAlloc(4, true);
	assert.equal(callCom(settingsAddr, 21, [uaOut]), S_OK); // get_UserAgent
	const defaultUa = mem.readWString(mem.readU32(uaOut));
	assert.ok(defaultUa.includes('Edg/132.0.2957.127'));
	assert.equal(callCom(settingsAddr, 22, [allocWStr(`${defaultUa} Electron`)]), S_OK); // put_UserAgent
	assert.ok(engine.getSettingsState(settingsAddr)?.userAgent.endsWith('Electron'));

	// 5. SetVirtualHostNameToFolderMapping (ICoreWebView2_3 slot 71)
	assert.equal(
		callCom(wvAddr, 71, [
			allocWStr('glorp.local'),
			allocWStr('C:\\Users\\vida\\Documents\\glorp\\swapper'),
			COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW,
		]),
		S_OK,
	);
	assert.equal(hostLog.virtualHosts.length, 1);
	assert.equal(hostLog.virtualHosts[0].hostName, 'glorp.local');

	// 6. AddWebResourceRequestedFilter (slot 57) & AddWebResourceRequestedFilterWithRequestSourceKinds (slot 123)
	assert.equal(
		callCom(wvAddr, 57, [allocWStr('*://matchmaker.krunker.io/game-info*'), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL]),
		S_OK,
	);
	assert.equal(
		callCom(wvAddr, 123, [
			allocWStr('*://krunker.io/textures/sky.png*'),
			COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
			COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
		]),
		S_OK,
	);

	// 7. AddScriptToExecuteOnDocumentCreated (slot 27)
	let scriptId = '';
	const addScriptHandler = makeComHandler(([, hr, idPtr]) => {
		assert.equal(hr, S_OK);
		scriptId = mem.readWString(idPtr);
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 27, [allocWStr('window.__glorpInjected = true;'), addScriptHandler]), S_OK);
	assert.notEqual(scriptId, '');
	assert.equal(hostLog.scriptsAdded.length, 1);

	// 8. Register NavigationStarting (slot 7), NavigationCompleted (slot 15), WebMessageReceived (slot 34)
	const navEvents = [];
	const tokenOut = mem.heapAlloc(8, true);
	const navStartHandler = makeComHandler(([, _sender, argsAddr]) => {
		const uriPtrOut = mem.heapAlloc(4, true);
		callCom(argsAddr, 3, [uriPtrOut]); // get_Uri
		navEvents.push({ type: 'start', uri: mem.readWString(mem.readU32(uriPtrOut)) });
		return S_OK;
	});
	const navCompHandler = makeComHandler(([, _sender, argsAddr]) => {
		const okOut = mem.heapAlloc(4, true);
		callCom(argsAddr, 3, [okOut]); // get_IsSuccess
		navEvents.push({ type: 'complete', ok: mem.readI32(okOut) === 1 });
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 7, [navStartHandler, tokenOut]), S_OK);
	assert.equal(callCom(wvAddr, 15, [navCompHandler, tokenOut]), S_OK);

	const receivedMessages = [];
	const webMsgHandler = makeComHandler(([, _sender, argsAddr]) => {
		const jsonOut = mem.heapAlloc(4, true);
		callCom(argsAddr, 4, [jsonOut]); // get_WebMessageAsJson
		receivedMessages.push(mem.readWString(mem.readU32(jsonOut)));
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 34, [webMsgHandler, tokenOut]), S_OK);

	// 9. Navigate("https://krunker.io/") (slot 5)
	// With a real hostAdapter, NavigationCompleted must NOT fire synchronously before the load finishes.
	assert.equal(callCom(wvAddr, 5, [allocWStr('https://krunker.io/')]), S_OK);
	assert.deepEqual(navEvents, [{ type: 'start', uri: 'https://krunker.io/' }]);
	assert.equal(hostLog.navigations[0].url, 'https://krunker.io/');
	hostCallbacks.onNavigationCompleted(hostLog.navigations[0].controllerId, 'https://krunker.io/', true, 200, 0);
	assert.deepEqual(navEvents, [
		{ type: 'start', uri: 'https://krunker.io/' },
		{ type: 'complete', ok: true },
	]);
	assert.deepEqual(hostLog.navigations[0].mappedHosts, ['glorp.local']);

	// 10. PostWebMessageAsJson (slot 32) & host -> guest WebMessageReceived
	assert.equal(callCom(wvAddr, 32, [allocWStr('{"fpsInfo":240}')]), S_OK);
	assert.equal(hostLog.postedMessages[0].message, '{"fpsInfo":240}');
	engine.dispatchWebMessageFromHost(wvAddr, mem, '{"type":"get-info"}', true);
	assert.deepEqual(receivedMessages, ['{"type":"get-info"}']);

	// 11. ExecuteScript (slot 29)
	let scriptResult = '';
	const execHandler = makeComHandler(([, hr, resPtr]) => {
		assert.equal(hr, S_OK);
		scriptResult = mem.readWString(resPtr);
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 29, [allocWStr('1 + 1'), execHandler]), S_OK);
	assert.equal(scriptResult, '2');

	// 12. WebResourceRequested custom response swap (glorp Krunker resource swapper)
	const fakeStreamPtr = 0x7700_1234;
	const swappedBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	engine.registerStreamBytes(fakeStreamPtr, swappedBytes);

	const resourceHandler = makeComHandler(([, _sender, argsAddr]) => {
		const reqOut = mem.heapAlloc(4, true);
		assert.equal(callCom(argsAddr, 3, [reqOut]), S_OK); // get_Request
		const reqAddr = mem.readU32(reqOut);
		const uriOut = mem.heapAlloc(4, true);
		assert.equal(callCom(reqAddr, 3, [uriOut]), S_OK); // get_Uri
		const uri = mem.readWString(mem.readU32(uriOut));
		if (uri.includes('textures/sky.png')) {
			const respOut = mem.heapAlloc(4, true);
			assert.equal(
				callCom(envAddr, 4, [
					fakeStreamPtr,
					200,
					allocWStr('OK'),
					allocWStr('Access-Control-Allow-Origin: *\r\nContent-Type: image/png'),
					respOut,
				]),
				S_OK,
			);
			const respAddr = mem.readU32(respOut);
			assert.equal(callCom(argsAddr, 5, [respAddr]), S_OK); // put_Response
		}
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 55, [resourceHandler, tokenOut]), S_OK); // add_WebResourceRequested

	const swapped = engine.dispatchWebResourceRequest(wvAddr, mem, 'https://krunker.io/textures/sky.png?v=1');
	assert.ok(swapped);
	assert.equal(swapped.statusCode, 200);
	assert.equal(swapped.headers['access-control-allow-origin'], '*');
	assert.equal(swapped.headers['content-type'], 'image/png');
	assert.deepEqual(Array.from(swapped.body), Array.from(swappedBytes));
	assert.equal(hostLog.resourceSwaps.length, 1);

	// Non-matching URL should not trigger swap
	const untouched = engine.dispatchWebResourceRequest(wvAddr, mem, 'https://example.com/other.js');
	assert.equal(untouched, null);

	// 13. DevToolsProtocolEventReceiver (glorp realPing Network.webSocketCreated)
	const receiverOut = mem.heapAlloc(4, true);
	assert.equal(callCom(wvAddr, 42, [allocWStr('Network.webSocketCreated'), receiverOut]), S_OK);
	const receiverAddr = mem.readU32(receiverOut);
	let receivedWsJson = '';
	const wsHandler = makeComHandler(([, _sender, argsAddr]) => {
		const pOut = mem.heapAlloc(4, true);
		assert.equal(callCom(argsAddr, 3, [pOut]), S_OK); // get_ParameterObjectAsJson
		receivedWsJson = mem.readWString(mem.readU32(pOut));
		return S_OK;
	});
	assert.equal(callCom(receiverAddr, 3, [wsHandler, tokenOut]), S_OK);
	engine.dispatchDevToolsEvent(wvAddr, mem, 'Network.webSocketCreated', '{"url":"wss://lobby-ny.krunker.io/ws"}');
	assert.equal(receivedWsJson, '{"url":"wss://lobby-ny.krunker.io/ws"}');

	// 14. AcceleratorKeyPressed (glorp fullscreen F11 key handler)
	let pressedKey = 0;
	const accelHandler = makeComHandler(([, _sender, argsAddr]) => {
		const keyOut = mem.heapAlloc(4, true);
		assert.equal(callCom(argsAddr, 4, [keyOut]), S_OK); // get_VirtualKey
		pressedKey = mem.readU32(keyOut);
		assert.equal(callCom(argsAddr, 8, [1]), S_OK); // put_Handled(true)
		return S_OK;
	});
	assert.equal(callCom(ctrlAddr, 19, [accelHandler, tokenOut]), S_OK);
	const keyRes = engine.dispatchAcceleratorKey(ctrlAddr, mem, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, 0x7a /* VK_F11 */);
	assert.equal(pressedKey, 0x7a);
	assert.equal(keyRes.handled, true);
});

test('CookieManager, Profile, and createStompWebView2Host bridge', () => {
	const { mem, callStdcall, callCom, makeComHandler, allocWStr } = createHarness();

	let envAddr = 0;
	assert.equal(
		callStdcall('WebView2Loader.dll', 'CreateCoreWebView2Environment', [
			makeComHandler(([, _hr, e]) => {
				envAddr = e;
				return S_OK;
			}),
		]),
		S_OK,
	);

	let ctrlAddr = 0;
	assert.equal(
		callCom(envAddr, 3, [
			0x2001,
			makeComHandler(([, _hr, c]) => {
				ctrlAddr = c;
				return S_OK;
			}),
		]),
		S_OK,
	);
	const wvOut = mem.heapAlloc(4, true);
	assert.equal(callCom(ctrlAddr, 25, [wvOut]), S_OK);
	const wvAddr = mem.readU32(wvOut);

	// Profile (slot 105) & CookieManager (slot 66)
	const profOut = mem.heapAlloc(4, true);
	assert.equal(callCom(wvAddr, 105, [profOut]), S_OK);
	const profAddr = mem.readU32(profOut);
	const nameOut = mem.heapAlloc(4, true);
	assert.equal(callCom(profAddr, 3, [nameOut]), S_OK);
	assert.equal(mem.readWString(mem.readU32(nameOut)), 'Default');

	const cmOut = mem.heapAlloc(4, true);
	assert.equal(callCom(wvAddr, 66, [cmOut]), S_OK);
	const cmAddr = mem.readU32(cmOut);
	const cookieOut = mem.heapAlloc(4, true);
	assert.equal(
		callCom(cmAddr, 3, [allocWStr('sid'), allocWStr('abc123'), allocWStr('krunker.io'), allocWStr('/'), cookieOut]),
		S_OK,
	);
	const cookieAddr = mem.readU32(cookieOut);
	assert.equal(callCom(cmAddr, 6, [cookieAddr]), S_OK); // AddOrUpdateCookie
	const valOut = mem.heapAlloc(4, true);
	assert.equal(callCom(cookieAddr, 4, [valOut]), S_OK); // get_Value
	assert.equal(mem.readWString(mem.readU32(valOut)), 'abc123');

	// Verify createStompWebView2Host works cleanly without DOM (headless Node)
	const proxied = [];
	const host = createStompWebView2Host({
		getHostContainer: () => null,
		stompProxyUrl: (url) => {
			const out = `/stomp/service/${encodeURIComponent(url)}`;
			proxied.push(out);
			return out;
		},
	});
	host.createSurface(1, 0x2001, { left: 0, top: 0, right: 800, bottom: 600 }, true);
	host.navigate(1, 'https://krunker.io/', new Map());
	assert.equal(proxied.length, 1);
	assert.ok(proxied[0].includes('krunker.io'));
	assert.equal(host.executeScript(1, '1+1'), 'null');
	host.close(1);
});

function createMockDomContainer() {
	const listenersByEl = new WeakMap();
	function makeEl(tag) {
		const attrs = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			style: {},
			children: [],
			src: '',
			srcdoc: '',
			contentWindow: {
				location: { href: 'about:blank' },
				eval() {},
				postMessage() {},
			},
			ownerDocument: doc,
			setAttribute(k, v) {
				attrs.set(k, String(v));
			},
			getAttribute(k) {
				return attrs.get(k) ?? null;
			},
			removeAttribute(k) {
				attrs.delete(k);
				if (k === 'srcdoc') el.srcdoc = '';
			},
			appendChild(child) {
				el.children.push(child);
				return child;
			},
			remove() {
				const idx = container.children.indexOf(el);
				if (idx >= 0) container.children.splice(idx, 1);
			},
			addEventListener(type, fn) {
				let map = listenersByEl.get(el);
				if (!map) {
					map = new Map();
					listenersByEl.set(el, map);
				}
				const arr = map.get(type) ?? [];
				arr.push(fn);
				map.set(type, arr);
			},
			dispatchEvent(type) {
				const arr = listenersByEl.get(el)?.get(type) ?? [];
				for (const fn of arr) fn({ type });
			},
		};
		return el;
	}
	const doc = {
		createElement(tag) {
			return makeEl(tag);
		},
	};
	const container = makeEl('div');
	return { doc, container };
}

test('Real host adapter suppresses fake synchronous NavigationCompleted(200) and reports load failure accurately', () => {
	const { mem, engine, callStdcall, callCom, makeComHandler, allocWStr } = createHarness();
	const { container } = createMockDomContainer();

	let envAddr = 0;
	assert.equal(
		callStdcall('WebView2Loader.dll', 'CreateCoreWebView2Environment', [
			makeComHandler(([, _hr, e]) => {
				envAddr = e;
				return S_OK;
			}),
		]),
		S_OK,
	);
	let ctrlAddr = 0;
	assert.equal(
		callCom(envAddr, 3, [
			0x3001,
			makeComHandler(([, _hr, c]) => {
				ctrlAddr = c;
				return S_OK;
			}),
		]),
		S_OK,
	);
	const wvOut = mem.heapAlloc(4, true);
	assert.equal(callCom(ctrlAddr, 25, [wvOut]), S_OK);
	const wvAddr = mem.readU32(wvOut);

	engine.mountToContainer(container);
	const iframe = engine.getControllerIframe(1);
	assert.ok(iframe);

	const navEvents = [];
	const tokenOut = mem.heapAlloc(8, true);
	const startHandler = makeComHandler(([, _sender, argsAddr]) => {
		const uriOut = mem.heapAlloc(4, true);
		callCom(argsAddr, 3, [uriOut]);
		navEvents.push({ type: 'start', uri: mem.readWString(mem.readU32(uriOut)) });
		return S_OK;
	});
	const compHandler = makeComHandler(([, _sender, argsAddr]) => {
		const okOut = mem.heapAlloc(4, true);
		const errOut = mem.heapAlloc(4, true);
		const statusOut = mem.heapAlloc(4, true);
		callCom(argsAddr, 3, [okOut]); // get_IsSuccess
		callCom(argsAddr, 4, [errOut]); // get_WebErrorStatus
		callCom(argsAddr, 6, [statusOut]); // get_HttpStatusCode
		navEvents.push({
			type: 'complete',
			isSuccess: mem.readI32(okOut) === 1,
			webErrorStatus: mem.readU32(errOut),
			httpStatusCode: mem.readI32(statusOut),
		});
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 7, [startHandler, tokenOut]), S_OK);
	assert.equal(callCom(wvAddr, 15, [compHandler, tokenOut]), S_OK);

	// Navigate must NOT synchronously emit NavigationCompleted(200)
	assert.equal(callCom(wvAddr, 5, [allocWStr('https://authorize.roblox.com/login')]), S_OK);
	assert.deepEqual(navEvents, [{ type: 'start', uri: 'https://authorize.roblox.com/login' }]);

	// Simulate iframe load error -> NavigationCompleted(isSuccess=false, status=0, CANNOT_CONNECT)
	iframe.dispatchEvent('error');
	assert.deepEqual(navEvents, [
		{ type: 'start', uri: 'https://authorize.roblox.com/login' },
		{
			type: 'complete',
			isSuccess: false,
			webErrorStatus: COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
			httpStatusCode: 0,
		},
	]);
});

test('Redirected iframe URL is reported as final source and callbacks reach WebView2Engine', () => {
	const { mem, engine, callStdcall, callCom, makeComHandler, allocWStr } = createHarness();
	const { container } = createMockDomContainer();

	let envAddr = 0;
	callStdcall('WebView2Loader.dll', 'CreateCoreWebView2Environment', [
		makeComHandler(([, _hr, e]) => {
			envAddr = e;
			return S_OK;
		}),
	]);
	let ctrlAddr = 0;
	callCom(envAddr, 3, [
		0x3002,
		makeComHandler(([, _hr, c]) => {
			ctrlAddr = c;
			return S_OK;
		}),
	]);
	const wvOut = mem.heapAlloc(4, true);
	callCom(ctrlAddr, 25, [wvOut]);
	const wvAddr = mem.readU32(wvOut);

	const completedFromHost = [];
	engine.mountToContainer(container, {
		stompProxyUrl: (u) => `https://vibeos.local/stomp/service/${encodeURIComponent(u)}`,
		onNavigationCompleted: (cid, uri, ok, code) => {
			completedFromHost.push({ cid, uri, ok, code });
		},
	});
	const iframe = engine.getControllerIframe(1);
	assert.ok(iframe);

	const tokenOut = mem.heapAlloc(8, true);
	let compCount = 0;
	callCom(wvAddr, 15, [
		makeComHandler(() => {
			compCount++;
			return S_OK;
		}),
		tokenOut,
	]);

	const receivedMsgs = [];
	callCom(wvAddr, 34, [
		makeComHandler(([, _sender, argsAddr]) => {
			const jsonOut = mem.heapAlloc(4, true);
			callCom(argsAddr, 4, [jsonOut]);
			receivedMsgs.push(mem.readWString(mem.readU32(jsonOut)));
			return S_OK;
		}),
		tokenOut,
	]);

	// Start navigation to initial URL, then simulate server redirect to final URL inside Stomp proxy
	callCom(wvAddr, 5, [allocWStr('https://authorize.roblox.com/v1/authorize')]);
	assert.equal(compCount, 0);
	const redirectedUrl = 'https://www.roblox.com/login?returnUrl=studio';
	iframe.contentWindow.location.href = `https://vibeos.local/stomp/service/${encodeURIComponent(redirectedUrl)}`;
	iframe.dispatchEvent('load');

	assert.equal(compCount, 1);
	assert.equal(completedFromHost.length, 1);
	assert.equal(completedFromHost[0].uri, redirectedUrl);

	// ICoreWebView2::get_Source (slot 4) must reflect the redirected URL, not the initial URL
	const srcOut = mem.heapAlloc(4, true);
	assert.equal(callCom(wvAddr, 4, [srcOut]), S_OK);
	assert.equal(mem.readWString(mem.readU32(srcOut)), redirectedUrl);

	// Verify onWebMessageFromPage callback wired by mountToContainer reaches WebMessageReceived
	engine.dispatchWebMessageFromHost(wvAddr, mem, '{"event":"ready"}', true);
	assert.deepEqual(receivedMsgs, ['{"event":"ready"}']);
});

test('Custom URI scheme redirect (roblox-studio-auth:/) fires LaunchingExternalUriScheme without fake 200', () => {
	const { mem, engine, callStdcall, callCom, makeComHandler, allocWStr } = createHarness();
	const { container } = createMockDomContainer();

	let envAddr = 0;
	callStdcall('WebView2Loader.dll', 'CreateCoreWebView2Environment', [
		makeComHandler(([, _hr, e]) => {
			envAddr = e;
			return S_OK;
		}),
	]);
	let ctrlAddr = 0;
	callCom(envAddr, 3, [
		0x3003,
		makeComHandler(([, _hr, c]) => {
			ctrlAddr = c;
			return S_OK;
		}),
	]);
	const wvOut = mem.heapAlloc(4, true);
	callCom(ctrlAddr, 25, [wvOut]);
	const wvAddr = mem.readU32(wvOut);

	engine.mountToContainer(container);
	const iframe = engine.getControllerIframe(1);
	assert.ok(iframe);

	const tokenOut = mem.heapAlloc(8, true);
	const launchedSchemes = [];
	const navCompleted = [];

	// add_LaunchingExternalUriScheme is slot 117 on ICoreWebView2_18
	const extHandler = makeComHandler(([, _sender, argsAddr]) => {
		const uriOut = mem.heapAlloc(4, true);
		const originOut = mem.heapAlloc(4, true);
		const userInitOut = mem.heapAlloc(4, true);
		assert.equal(callCom(argsAddr, 3, [uriOut]), S_OK); // get_Uri
		assert.equal(callCom(argsAddr, 4, [originOut]), S_OK); // get_InitiatingOrigin
		assert.equal(callCom(argsAddr, 5, [userInitOut]), S_OK); // get_IsUserInitiated
		assert.equal(callCom(argsAddr, 7, [1]), S_OK); // put_Cancel(true)
		launchedSchemes.push({
			uri: mem.readWString(mem.readU32(uriOut)),
			origin: mem.readWString(mem.readU32(originOut)),
			isUserInitiated: mem.readI32(userInitOut) === 1,
		});
		return S_OK;
	});
	assert.equal(callCom(wvAddr, 117, [extHandler, tokenOut]), S_OK);
	assert.equal(
		callCom(wvAddr, 15, [
			makeComHandler(() => {
				navCompleted.push(true);
				return S_OK;
			}),
			tokenOut,
		]),
		S_OK,
	);

	// 1. Direct Navigate to custom scheme
	const directCallbackUri = 'roblox-studio-auth:/v1/callback?code=pkce_abc&state=s1';
	assert.equal(callCom(wvAddr, 5, [allocWStr(directCallbackUri)]), S_OK);
	assert.equal(launchedSchemes.length, 1);
	assert.equal(launchedSchemes[0].uri, directCallbackUri);
	assert.equal(navCompleted.length, 0);

	// 2. HTTP navigation that redirects to custom scheme on iframe load
	assert.equal(callCom(wvAddr, 5, [allocWStr('https://authorize.roblox.com/v1/authorize')]), S_OK);
	const redirectCallbackUri = 'roblox-studio-auth:/v1/callback?code=pkce_def&state=s2';
	iframe.contentWindow.location.href = redirectCallbackUri;
	iframe.dispatchEvent('load');

	assert.equal(launchedSchemes.length, 2);
	assert.equal(launchedSchemes[1].uri, redirectCallbackUri);
	assert.equal(launchedSchemes[1].origin, 'https://authorize.roblox.com/v1/authorize');
	assert.equal(navCompleted.length, 0);
});

test('mountToContainer wires host window message events (webMessage + externalUri) and X86HleKernel plumbs webView2HostAdapter', async () => {
	const { mem, engine, callStdcall, callCom, makeComHandler } = createHarness();
	const { container } = createMockDomContainer();

	// Install temporary mock global window for message event delivery
	const prevWindow = globalThis.window;
	const winListeners = [];
	globalThis.window = {
		addEventListener(type, fn) {
			if (type === 'message') winListeners.push(fn);
		},
		removeEventListener(type, fn) {
			if (type === 'message') {
				const idx = winListeners.indexOf(fn);
				if (idx >= 0) winListeners.splice(idx, 1);
			}
		},
	};

	try {
		let envAddr = 0;
		callStdcall('WebView2Loader.dll', 'CreateCoreWebView2Environment', [
			makeComHandler(([, _hr, e]) => {
				envAddr = e;
				return S_OK;
			}),
		]);
		let ctrlAddr = 0;
		callCom(envAddr, 3, [
			0x3004,
			makeComHandler(([, _hr, c]) => {
				ctrlAddr = c;
				return S_OK;
			}),
		]);
		const wvOut = mem.heapAlloc(4, true);
		callCom(ctrlAddr, 25, [wvOut]);
		const wvAddr = mem.readU32(wvOut);

		engine.mountToContainer(container);

		const tokenOut = mem.heapAlloc(8, true);
		const receivedMsgs = [];
		const launchedSchemes = [];
		callCom(wvAddr, 34, [
			makeComHandler(([, _sender, argsAddr]) => {
				const jsonOut = mem.heapAlloc(4, true);
				callCom(argsAddr, 4, [jsonOut]);
				receivedMsgs.push(mem.readWString(mem.readU32(jsonOut)));
				return S_OK;
			}),
			tokenOut,
		]);
		callCom(wvAddr, 117, [
			makeComHandler(([, _sender, argsAddr]) => {
				const uriOut = mem.heapAlloc(4, true);
				callCom(argsAddr, 3, [uriOut]);
				launchedSchemes.push(mem.readWString(mem.readU32(uriOut)));
				return S_OK;
			}),
			tokenOut,
		]);

		// Simulate postMessage from iframe -> host -> WebView2Engine
		for (const fn of [...winListeners]) {
			fn({
				data: {
					__vibeWv2: true,
					controllerId: 1,
					isJson: true,
					message: '{"from":"login-page"}',
				},
			});
			fn({
				data: {
					__vibeWv2ExternalUri: true,
					controllerId: 1,
					uri: 'roblox-studio-auth:/v1/callback?code=msg_pkce',
					initiatingOrigin: 'https://authorize.roblox.com',
					isUserInitiated: true,
				},
			});
		}

		assert.deepEqual(receivedMsgs, ['{"from":"login-page"}']);
		assert.deepEqual(launchedSchemes, ['roblox-studio-auth:/v1/callback?code=msg_pkce']);
	} finally {
		if (prevWindow === undefined) delete globalThis.window;
		else globalThis.window = prevWindow;
	}

	// Verify X86HleKernel forwards options.webView2HostAdapter into win32.webview2
	const { NtKernel } = await import('../ntoskrnl.ts');
	const { X86HleKernel } = await import('./runner.ts');
	const memFs = {
		async readFile() {
			throw new Error('ENOENT');
		},
		async writeFile() {},
		async readFileBytes() {
			throw new Error('ENOENT');
		},
		async writeFileBytes() {},
		async readdir() {
			return [];
		},
		async mkdir() {},
		async rm() {},
		async exists() {
			return false;
		},
		async stat() {
			return { size: 0, isDirectory: () => false, isFile: () => true, mtimeMs: 0 };
		},
		async rename() {},
	};
	const nk = new NtKernel(memFs);
	await nk.init();
	let callbacksBound = false;
	const probeAdapter = {
		createSurface() {},
		updateBounds() {},
		setVisible() {},
		navigate() {},
		navigateToString() {},
		reload() {},
		stop() {},
		executeScript() {
			return 'null';
		},
		addDocumentCreatedScript() {},
		removeDocumentCreatedScript() {},
		postWebMessage() {},
		setCallbacks() {
			callbacksBound = true;
		},
		close() {},
	};
	const k = new X86HleKernel({ kernel: nk, webView2HostAdapter: probeAdapter });
	assert.equal(callbacksBound, true);
	k.dispose();
});
