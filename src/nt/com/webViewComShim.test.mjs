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
const {
	E_NOINTERFACE,
	InprocServerActivator,
	S_OK,
	writeClsid,
} = await import('./inprocServer.ts');
const {
	CLSID_COREWEBVIEW2_ENV,
	CLSID_SUPERMIUM_BROWSER_WINDOW,
	CLSID_WEBBROWSER,
	IID_ICOREWEBVIEW2,
	IID_ISUPERMIUM_WINDOW,
	IID_IWEBBROWSER2,
	encodeStompProxyUrl,
	registerWebViewComShims,
} = await import('./webViewComShim.ts');
const { V8Js2WasmRuntime } = await import('./v8Js2WasmShim.ts');

function makeActivator(bridge = null, jsRuntime = undefined) {
	const mem = new GuestMemory();
	const activator = new InprocServerActivator({
		mem,
		queryString: () => null,
		expandEnv: (s) => s,
		loadLibrary: async () => 0,
		realProcAddress: () => 0,
		invokeStdcall: async () => 0,
	});
	const registry = registerWebViewComShims(activator, bridge, jsRuntime);
	return { mem, activator, registry };
}

async function coCreate(activator, mem, clsid, iid) {
	const buf = mem.heapAlloc(36, true);
	writeClsid(mem, buf, clsid);
	writeClsid(mem, buf + 16, iid);
	mem.writeU32(buf + 32, 0);
	const hr = await activator.createInstance(buf, 0, buf + 16, buf + 32);
	const objPtr = mem.readU32(buf + 32) >>> 0;
	mem.heapFree(buf);
	return { hr, objPtr };
}

test('CoCreateInstance(CLSID_WebBrowser) activates WebBrowser2, navigates via Stomp proxy, and drives host lifecycle', async () => {
	const events = [];
	const bridge = {
		onCreate: (id, kind, hwnd, rect) => events.push({ op: 'create', id, kind, hwnd, rect }),
		onNavigate: (id, url, proxied) => events.push({ op: 'nav', id, url, proxied }),
		onNavigateToString: (id, html) => events.push({ op: 'html', id, html }),
		onResize: (id, rect, visible) => events.push({ op: 'resize', id, rect, visible }),
		onClose: (id) => events.push({ op: 'close', id }),
	};
	const { mem, activator, registry } = makeActivator(bridge);

	// Unsupported IID returns E_NOINTERFACE
	const bad = await coCreate(activator, mem, CLSID_WEBBROWSER, '{11111111-2222-3333-4444-555555555555}');
	assert.equal(bad.hr, E_NOINTERFACE);
	assert.equal(bad.objPtr, 0);

	// Valid IID_IWEBBROWSER2 returns S_OK + guest COM object pointer
	const created = await coCreate(activator, mem, CLSID_WEBBROWSER, IID_IWEBBROWSER2);
	assert.equal(created.hr, S_OK);
	assert.notEqual(created.objPtr, 0);

	const browser = registry.getWebBrowser2(created.objPtr);
	assert.ok(browser);
	assert.equal(browser.navigate('https://example.com/hello'), S_OK);
	assert.equal(browser.getLocationURL(), 'https://example.com/hello');
	assert.equal(
		browser.getProxiedURL(),
		encodeStompProxyUrl('https://example.com/hello'),
	);
	assert.ok(browser.getProxiedURL().startsWith('/scripts/stomp/process/'));

	// History navigation + client rect resize
	assert.equal(browser.navigate('http://frogfind.com/'), S_OK);
	assert.equal(browser.goBack(), S_OK);
	assert.equal(browser.getLocationURL(), 'https://example.com/hello');
	assert.equal(browser.goForward(), S_OK);
	assert.equal(browser.getLocationURL(), 'http://frogfind.com/');

	browser.setClientRect({ x: 12, y: 48, width: 760, height: 500 });

	// IHTMLDocument2::write + IHTMLWindow2::execScript
	const doc = browser.getDocument();
	doc.write('<h1>Hello XP</h1>');
	const win = doc.getParentWindow();
	const sum = win.execScript('document.title = "vibeOS IE"; 6 * 7');
	assert.equal(sum, 42);
	assert.equal(doc.getTitle(), 'vibeOS IE');

	assert.equal(browser.quit(), S_OK);

	assert.equal(events[0].op, 'create');
	assert.equal(events[0].kind, 'webbrowser2');
	assert.equal(events[1].op, 'nav');
	assert.equal(events[1].proxied, '/scripts/stomp/process/https%3A%2F%2Fexample.com%2Fhello');
	assert.ok(events.some((e) => e.op === 'resize' && e.rect.width === 760 && e.rect.height === 500));
	assert.ok(events.some((e) => e.op === 'html' && e.html === '<h1>Hello XP</h1>'));
	assert.equal(events[events.length - 1].op, 'close');
});

test('CoreWebView2 shim supports Navigate, NavigateToString, ExecuteScript, and bidirectional PostWebMessageAsJson', async () => {
	const posted = [];
	const bridge = {
		onPostWebMessage: (_id, json) => posted.push(json),
	};
	const { mem, activator, registry } = makeActivator(bridge);
	const created = await coCreate(activator, mem, CLSID_COREWEBVIEW2_ENV, IID_ICOREWEBVIEW2);
	assert.equal(created.hr, S_OK);

	const wv = registry.getCoreWebView2(created.objPtr);
	assert.ok(wv);
	assert.equal(wv.navigate('https://claude.ai'), S_OK);
	assert.equal(wv.getProxiedSource(), '/scripts/stomp/process/https%3A%2F%2Fclaude.ai');

	assert.equal(wv.navigateToString('<div>WebView2 Ready</div>'), S_OK);
	assert.equal(wv.getSource(), 'about:srcdoc');

	const received = [];
	wv.addWebMessageReceivedListener((msg) => received.push(msg));
	const scriptOut = await wv.executeScript('chrome.webview.postMessage({ ok: true, n: 9 }); 2 + 3');
	assert.equal(scriptOut, '5');
	assert.deepEqual(received, ['{"ok":true,"n":9}']);

	assert.equal(wv.postWebMessageAsJson('{"host":"ack"}'), S_OK);
	assert.deepEqual(posted, ['{"host":"ack"}']);
	assert.deepEqual(wv.getPostedMessages(), ['{"host":"ack"}']);
	wv.close();
});

test('Supermium BrowserWindow shim bridges loadURL, bounds, and IPC channels', async () => {
	const resized = [];
	const bridge = {
		onResize: (_id, rect) => resized.push(rect),
	};
	const { mem, activator, registry } = makeActivator(bridge);
	const created = await coCreate(activator, mem, CLSID_SUPERMIUM_BROWSER_WINDOW, IID_ISUPERMIUM_WINDOW);
	assert.equal(created.hr, S_OK);

	const win = registry.getSupermiumWindow(created.objPtr);
	assert.ok(win);
	assert.equal(win.loadURL('http://127.0.0.1:41234/index.html'), S_OK);
	// Local loopback URL stays direct (not double-proxied through Stomp)
	assert.equal(win.getProxiedURL(), 'http://127.0.0.1:41234/index.html');

	win.setBounds({ x: 20, y: 30, width: 900, height: 640 });
	assert.deepEqual(resized[0], { x: 20, y: 30, width: 900, height: 640 });

	const ipcPayloads = [];
	win.onIpc('app:ping', (p) => ipcPayloads.push(p));
	win.sendIpc('app:ping', { ts: 123 });
	assert.deepEqual(ipcPayloads, [{ ts: 123 }]);
	win.close();
});

test('V8Js2WasmRuntime compiles & executes guest JS, Stomp fetch bridge, and inline WebAssembly directly on host', async () => {
	const fetchedUrls = [];
	const rt = new V8Js2WasmRuntime(async (url) => {
		fetchedUrls.push(url);
		return {
			status: 200,
			ok: true,
			text: async () => `proxied:${url}`,
			json: async () => ({ url }),
		};
	});

	const iso = rt.createIsolate();
	const ctx = rt.createContext(iso, { appVersion: 'vibeOS-1.0' });

	// v8::Script::Compile + Run
	const c1 = rt.compileScript(ctx, 'var x = 21; x * 2;');
	assert.equal(c1.ok, true);
	if (c1.ok) {
		const r1 = rt.runScript(c1.scriptId);
		assert.equal(r1.ok, true);
		assert.equal(rt.getContextGlobal(ctx, 'x'), 21);
	}

	// Expression evaluation + sandboxed binding access
	const r2 = rt.evalJScript(ctx, 'appVersion + ":" + (x + 1)');
	assert.equal(r2.ok, true);
	assert.equal(r2.value, 'vibeOS-1.0:22');

	// Host process global is NOT leaked into the sandbox
	const rLeak = rt.evalJScript(ctx, 'typeof process');
	assert.equal(rLeak.ok, true);
	assert.equal(rLeak.value, 'undefined');

	// Stomp fetch bridge inside guest context
	const rFetch = rt.evalJScript(ctx, 'fetch("https://example.com").then(r => r.text())');
	assert.equal(rFetch.ok, true);
	assert.equal(await rFetch.value, 'proxied:https://example.com');
	assert.deepEqual(fetchedUrls, ['https://example.com']);

	// Inline WebAssembly instantiation inside sandbox (minimal add(a,b) -> i32 module)
	const addWasm = new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
		0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
		0x03, 0x02, 0x01, 0x00,
		0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
		0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
	]);
	rt.setContextGlobal(ctx, 'addWasmBytes', addWasm);
	const rWasm = rt.evalJScript(
		ctx,
		'WebAssembly.instantiate(addWasmBytes).then(r => r.instance.exports.add(19, 23))',
	);
	assert.equal(rWasm.ok, true);
	assert.equal(await rWasm.value, 42);
	assert.equal(rt.stats.wasmInstantiations, 1);

	assert.equal(rt.disposeIsolate(iso), true);
	assert.equal(rt.disposeIsolate(iso), false);
});
