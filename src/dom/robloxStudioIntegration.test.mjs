import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		const clean = specifier.split('?')[0];
		if (clean.endsWith('.css') || specifier.includes('?raw') || specifier.includes('?inline')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
		}
		if (specifier === 'chrome-tabs' || specifier.startsWith('chrome-tabs/')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default class {};' };
		}
		if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
			const dir = path.dirname(new URL(context.parentURL).pathname);
			if (clean.endsWith('.js')) {
				const jsPath = path.resolve(dir, clean);
				const tsPath = path.resolve(dir, clean.slice(0, -3) + '.ts');
				if (!fs.existsSync(jsPath) && fs.existsSync(tsPath)) {
					return next(clean.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z0-9]+$/i.test(clean)) {
				const base = path.resolve(dir, clean);
				if (fs.existsSync(base + '.ts')) {
					return next(clean + '.ts', context);
				}
				if (fs.existsSync(path.join(base, 'index.ts'))) {
					return next(clean + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
});

const {
	buildRobloxTestModeClientUrl,
	computeRobloxWebView2AuthDialogSize,
	createEmbeddedStageResizeSync,
	createRobloxStudioViewportHost,
	ROBLOX_STUDIO_HOST_GEOMETRY,
} = await import('./win32Runner.ts');
const {
	onRobloxTestModeLaunch,
	notifyRobloxTestModeLaunch,
} = await import('../nt/x86hle/robloxAuthPipe.ts');
const {
	STUDIO_GRAPHICS_MODE_NO_GRAPHICS,
	STUDIO_VIEWPORT_SCHEMA_VERSION,
} = await import('../nt/x86hle/robloxViewportBridge.ts');
const {
	ROBLOX_BINARY_EXTENDED_SIGNATURE,
	ROBLOX_BINARY_MAGIC,
	STUDIO_DND_INPUT_VAS,
	STUDIO_MIME_TYPE,
} = await import('../nt/x86hle/robloxToolboxDnd.ts');
const { createStompWebView2Host } = await import('../nt/x86hle/webview2.ts');

function makeRobloxBinaryPayload(extra = [0x00, 0x00, 0x01, 0x00]) {
	const out = new Uint8Array(
		ROBLOX_BINARY_MAGIC.byteLength + ROBLOX_BINARY_EXTENDED_SIGNATURE.byteLength + extra.length,
	);
	out.set(ROBLOX_BINARY_MAGIC, 0);
	out.set(ROBLOX_BINARY_EXTENDED_SIGNATURE, ROBLOX_BINARY_MAGIC.byteLength);
	out.set(extra, ROBLOX_BINARY_MAGIC.byteLength + ROBLOX_BINARY_EXTENDED_SIGNATURE.byteLength);
	return out;
}

function makeFakeElement(tag = 'div', rect = { left: 0, top: 0, width: 800, height: 600 }) {
	const listeners = new Map();
	const children = [];
	const el = {
		tagName: tag.toUpperCase(),
		className: '',
		tabIndex: 0,
		dataset: {},
		style: {},
		isConnected: true,
		parentNode: null,
		children,
		listeners,
		addEventListener(type, fn) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type, fn) {
			listeners.get(type)?.delete(fn);
		},
		appendChild(child) {
			child.parentNode = el;
			children.push(child);
			return child;
		},
		remove() {
			if (el.parentNode) {
				const idx = el.parentNode.children.indexOf(el);
				if (idx >= 0) el.parentNode.children.splice(idx, 1);
				el.parentNode = null;
			}
		},
		querySelector() {
			return null;
		},
		getBoundingClientRect() {
			return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height };
		},
		listenerCount() {
			let n = 0;
			for (const set of listeners.values()) n += set.size;
			return n;
		},
		emit(type, ev) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
		},
	};
	return el;
}

test('Seam 2: buildRobloxTestModeClientUrl and onRobloxTestModeLaunch lifecycle', () => {
	const received = [];
	const unregister = onRobloxTestModeLaunch((ev) => received.push(ev));

	const event = {
		baseUrl: 'https://roblox.int.eli.gift/',
		instanceId: 'inst-42',
		parentSessionGuid: 'guid-99',
		port: 53641,
		localPlaceFile: 'C:\\Temp\\place.rbxl',
		task: 'StartServer',
		channel: 'zlive',
	};
	notifyRobloxTestModeLaunch(event);
	assert.equal(received.length, 1);
	assert.equal(received[0].instanceId, 'inst-42');

	const url = new URL(buildRobloxTestModeClientUrl(event));
	assert.equal(url.origin, 'https://roblox.int.eli.gift');
	assert.equal(url.pathname, '/play');
	assert.equal(url.searchParams.get('FFlagDebugLocalRccServerConnection'), 'True');
	assert.equal(url.searchParams.get('parentSessionGuid'), 'guid-99');
	assert.equal(url.searchParams.get('instanceId'), 'inst-42');
	assert.equal(url.searchParams.get('port'), '53641');
	assert.equal(url.searchParams.get('localPlaceFile'), 'C:\\Temp\\place.rbxl');
	assert.equal(url.searchParams.get('task'), 'StartServer');
	assert.equal(url.searchParams.get('channel'), 'zlive');

	unregister();
	notifyRobloxTestModeLaunch({ ...event, instanceId: 'inst-43' });
	assert.equal(received.length, 1, 'unregistered listener does not fire');
});

test('Seam 1: createStompWebView2Host routes navigation and closes cleanly', () => {
	const events = [];
	const host = createStompWebView2Host({
		getHostContainer: () => null,
		stompProxyUrl: (url) => `/stomp/service/${encodeURIComponent(url)}`,
		onNavigationStarting: (cid, uri) => events.push(['nav-start', cid, uri]),
		onNavigationCompleted: (cid, uri, ok, code) => events.push(['nav-complete', cid, uri, ok, code]),
		onWebMessageFromPage: (cid, msg, isJson) => events.push(['msg', cid, msg, isJson]),
	});

	host.createSurface(7, 0x100, { left: 0, top: 0, right: 640, bottom: 480 }, true);
	host.navigate(7, 'https://roblox.int.eli.gift/toolbox', new Map());
	host.postWebMessage(7, '{"ready":true}', true);
	host.close(7);

	assert.ok(events.some((e) => e[0] === 'nav-start' && e[1] === 7));
});

test('Roblox Studio host geometry contract, WebView2 auth dialog sizing formula, and late container reparenting', () => {
	// Measured real Studio main window (0x10024) and login dialog (0x10078) geometry.
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.w32Class, 'Qt5159QWindowIcon');
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.clientWidth, 1024);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.clientHeight, 708);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.hostWidth, 1026);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.hostHeight, 740);
	assert.equal(
		ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.footerText,
		'Roblox Studio Version 0.578.0.5780566 https://roblox.int.eli.gift',
	);

	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.clientWidth, 480);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.clientHeight, 173);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.hostWidth, 482);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.hostHeight, 205);
	assert.equal(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.background, '#ffffff');
	assert.deepEqual(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.icon, {
		x: 39,
		y: 40,
		width: 46,
		height: 45,
		stroke: '#f06c6c',
	});
	assert.deepEqual(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.browserButton, {
		label: 'Login via Browser',
		x: 95,
		y: 107,
		width: 177,
		height: 29,
		fill: '#00a2ff',
	});
	assert.deepEqual(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.studioButton, {
		label: 'Login via Studio',
		x: 279,
		y: 106,
		width: 165,
		height: 31,
		gapAfterBrowserButton: 7,
		fill: '#ffffff',
		borderWidth: 1,
	});
	assert.equal(
		ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.studioButton.x -
			(ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.browserButton.x +
				ROBLOX_STUDIO_HOST_GEOMETRY.loginDialog.browserButton.width),
		7,
	);

	// Decompiled WebView2 auth dialog (0x1007c) sizing formula:
	// h = max((parentH / 10) * 8, 614), w = max((h / 10) * 6, 500)
	assert.deepEqual(computeRobloxWebView2AuthDialogSize(708), { width: 500, height: 614 });
	assert.deepEqual(computeRobloxWebView2AuthDialogSize(1000), { width: 500, height: 800 });
	assert.deepEqual(computeRobloxWebView2AuthDialogSize(1200), { width: 576, height: 960 });
	assert.deepEqual(computeRobloxWebView2AuthDialogSize(0), { width: 500, height: 614 });

	// apps.ts launches roblox-studio at 1026x740 (1024x708 client + 2x32 frame chrome).
	const appsSrc = fs.readFileSync(new URL('./apps.ts', import.meta.url), 'utf8');
	assert.match(
		appsSrc,
		/id:\s*'roblox-studio'[\s\S]*?width:\s*1026,\s*height:\s*740,/,
		'roblox-studio app entry must open at 1026x740 for a 1024x708 client surface',
	);

	// Hidden-until-NavigationCompleted WebView2 dialog (0x1007c) reparents iframe when container mounts.
	const stageEl = makeFakeElement('div', { left: 0, top: 0, width: 1024, height: 708 });
	const authDialogClientEl = makeFakeElement('div', { left: 0, top: 0, width: 500, height: 614 });
	const fakeDoc = {
		createElement: (tag) => {
			const el = makeFakeElement(tag);
			el.setAttribute = (k, v) => {
				el[k] = v;
			};
			el.removeAttribute = (k) => {
				delete el[k];
			};
			return el;
		},
	};
	stageEl.ownerDocument = fakeDoc;
	authDialogClientEl.ownerDocument = fakeDoc;
	const origAppend = (parent) => (child) => {
		if (child.parentElement) {
			const idx = child.parentElement.children.indexOf(child);
			if (idx >= 0) child.parentElement.children.splice(idx, 1);
		}
		child.parentNode = parent;
		child.parentElement = parent;
		parent.children.push(child);
		return child;
	};
	stageEl.appendChild = origAppend(stageEl);
	authDialogClientEl.appendChild = origAppend(authDialogClientEl);

	let authDialogMounted = false;
	const host = createStompWebView2Host({
		getHostContainer: (hwnd) => (hwnd === 0x1007c && authDialogMounted ? authDialogClientEl : stageEl),
	});
	host.createSurface(9, 0x1007c, { left: 0, top: 0, right: 500, bottom: 614 }, false);
	const iframe = host.getSurfaceIframe(9);
	assert.ok(iframe);
	assert.equal(iframe.style.display, 'none');
	assert.equal(iframe.parentElement, stageEl);

	// Dialog becomes visible after NavigationCompleted -> reparent into 0x1007c client container.
	authDialogMounted = true;
	host.syncContainers();
	assert.equal(iframe.parentElement, authDialogClientEl);
	assert.equal(stageEl.children.length, 0);
	assert.equal(authDialogClientEl.children.length, 1);
	host.setVisible(9, true);
	assert.equal(iframe.style.display, 'block');
	host.close(9);
});

test('Seam 3-5: createRobloxStudioViewportHost aligns overlay, forwards input, handles Toolbox drops, and disposes cleanly', async () => {
	const requests = [];
	const fetchImpl = async (input, init) => {
		requests.push({
			url: String(input),
			method: init?.method,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
		});
		return new Response(JSON.stringify({ ok: true, created: 2 }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	};

	const prevDocument = globalThis.document;
	const stage = makeFakeElement('div', { left: 0, top: 0, width: 1200, height: 800 });
	globalThis.document = {
		createElement: (tag) => makeFakeElement(tag),
	};

	const qogreDispatches = [];
	const toolboxDrops = [];

	try {
		const host = createRobloxStudioViewportHost(stage, {
			baseUrl: 'http://127.0.0.1:53640/',
			fetchImpl,
			devicePixelRatio: 2,
			initialRect: { x: 40, y: 60, width: 800, height: 500 },
			onQogreDispatch: (d) => qogreDispatches.push(d),
			onToolboxDrop: (d) => toolboxDrops.push(d),
		});

		assert.ok(host.overlay, 'overlay element mounted');
		assert.equal(host.overlay.className, 'roblox-qogre-viewport-overlay');
		assert.equal(host.overlay.dataset.schemaVersion, STUDIO_VIEWPORT_SCHEMA_VERSION);
		assert.equal(host.overlay.dataset.graphicsMode, String(STUDIO_GRAPHICS_MODE_NO_GRAPHICS));
		assert.equal(stage.children.length, 1);
		assert.equal(host.overlay.listenerCount(), 6);

		const aligned = host.alignToQOgreWidget({ x: 100, y: 80, width: 640, height: 360 }, 1.5);
		assert.deepEqual(aligned, {
			cssLeft: 100,
			cssTop: 80,
			cssWidth: 640,
			cssHeight: 360,
			pixelWidth: 960,
			pixelHeight: 540,
			devicePixelRatio: 1.5,
			visible: true,
		});
		assert.equal(host.overlay.style.left, '100px');
		assert.equal(host.overlay.style.width, '640px');
		assert.equal(host.overlay.dataset.pixelWidth, '960');

		// Seam 3: Delta batching and camera sync through RobloxViewportBridge
		host.bridge.enqueueDelta({ op: 'create', id: 1, class: 'Part', parent: 0 });
		host.bridge.enqueueDelta({ op: 'create', id: 2, class: 'MeshPart', parent: 1 });
		await host.bridge.flush();
		await host.bridge.syncCamera([1, 2, 3], 70);

		assert.equal(requests.length, 2);
		assert.equal(requests[0].url, 'http://127.0.0.1:53640/delta');
		assert.equal(requests[0].body.op, 'create');
		assert.equal(requests[0].body.instances.length, 2);
		assert.equal(requests[1].body.op, 'camera');
		assert.equal(requests[1].body.cframe.length, 12);

		// Seam 4: Pointer, wheel, and key forwarding
		const ptr = host.forwardPointerEvent({ kind: 'press', clientX: 420, clientY: 260, button: 0, buttons: 1 });
		assert.equal(ptr.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_PRESS);
		assert.equal(ptr.position.logicalX, 320);
		assert.equal(ptr.position.logicalY, 180);

		const whl = host.forwardWheelEvent({ clientX: 420, clientY: 260, deltaX: 0, deltaY: -120, deltaMode: 0 });
		assert.equal(whl.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_WHEEL);
		assert.equal(whl.angleDeltaY, 120);

		const key = host.forwardKeyEvent({ kind: 'press', key: 'w', code: 'KeyW' });
		assert.equal(key.targetVa, STUDIO_DND_INPUT_VAS.QOGRE_KEY);
		assert.equal(key.qtKey, 'W'.charCodeAt(0));
		assert.equal(qogreDispatches.length, 3);

		// Seam 4: Toolbox DnD validation and state machine
		const validBytes = makeRobloxBinaryPayload();
		assert.throws(() => host.handleToolboxDrop(new Uint8Array([1, 2, 3]), 'rbxm', { x: 200, y: 200 }));

		const drop = host.handleToolboxDrop(validBytes, 'rbxm', { x: 420, y: 260 }, 12345);
		assert.equal(drop.state, 'dropped');
		assert.equal(drop.payload.mimeType, STUDIO_MIME_TYPE);
		assert.equal(drop.payload.assetId, 12345);
		assert.equal(drop.dropHandlerVa, STUDIO_DND_INPUT_VAS.DROP_HANDLER);
		assert.equal(toolboxDrops.length, 1);

		// Begin a drag and verify dispose() cancels it, disposes bridge, and detaches DOM listeners
		host.beginToolboxDrag(validBytes, 'rbxm', { x: 150, y: 120 }, 99);
		assert.equal(host.dragController.getState(), 'dragging');

		host.dispose();
		assert.equal(host.disposed, true);
		assert.equal(host.bridge.disposed, true);
		assert.equal(host.dragController.getState(), 'cancelled');
		assert.equal(host.dragController.getSnapshot().cancelReason, 'disposed');
		assert.equal(host.overlay.listenerCount(), 0);
		assert.equal(stage.children.length, 0);

		// Post-dispose calls are no-ops and dispose() is idempotent
		host.bridge.enqueueDelta({ op: 'delete', id: 1 });
		assert.equal(host.bridge.pendingCount, 0);
		assert.equal(host.forwardPointerEvent({ kind: 'move', clientX: 200, clientY: 200, button: 0 }), null);
		host.dispose();
	} finally {
		globalThis.document = prevDocument;
	}
});

test('createEmbeddedStageResizeSync drives guest 0x10024 resize, re-centers 0x10078, logs clamps, and preserves 0x1007c', async () => {
	const prevRO = globalThis.ResizeObserver;
	const prevWin = globalThis.window;
	let roCallback = null;
	let roObserved = null;
	let roDisconnected = false;
	const winListeners = new Map();

	globalThis.ResizeObserver = class FakeResizeObserver {
		constructor(cb) {
			roCallback = cb;
		}
		observe(el) {
			roObserved = el;
		}
		disconnect() {
			roDisconnected = true;
		}
	};
	globalThis.window = {
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			winListeners.get(type)?.delete(fn);
		},
	};

	try {
		let stageRect = { left: 0, top: 0, width: 1440, height: 900 };
		const stage = {
			getBoundingClientRect: () => ({ ...stageRect, right: stageRect.width, bottom: stageRect.height }),
			ownerDocument: { defaultView: globalThis.window },
		};

		let mainW = 1024;
		let mainH = 708;
		let loginX = 272;
		let loginY = 268;
		const wv2Rect = { left: 100, top: 80, right: 600, bottom: 694 };
		const resizeCalls = [];
		const warnings = [];
		const applied = [];
		let recenterCalls = 0;
		let renderTreeCalls = 0;

		const kernel = {
			async resizePrimaryWindow(w, h) {
				resizeCalls.push([w, h]);
				// Simulate guest clamping widths above 1600 to 1600 via WM_GETMINMAXINFO.
				mainW = Math.min(w, 1600);
				mainH = h;
				loginX = Math.max(0, Math.round((mainW - 480) / 2));
				loginY = Math.max(0, Math.round((mainH - 173) / 2));
			},
			getWindowTreeSnapshot() {
				return {
					windows: [
						{
							hwnd: 0x10024,
							parentHwnd: 0,
							className: 'Qt5159QWindowIcon',
							text: 'Roblox Studio',
							visible: true,
							style: 0x9ecf0000,
							rect: { left: 0, top: 0, right: mainW, bottom: mainH },
							clientRect: { left: 0, top: 0, right: mainW, bottom: mainH },
							children: [],
						},
						{
							hwnd: 0x10078,
							parentHwnd: 0x10024,
							className: 'Qt5159QWindowIcon',
							text: 'Roblox Studio',
							visible: true,
							style: 0x96cc0000,
							rect: { left: loginX, top: loginY, right: loginX + 480, bottom: loginY + 173 },
							clientRect: { left: 0, top: 0, right: 480, bottom: 173 },
							children: [],
						},
						{
							hwnd: 0x1007c,
							parentHwnd: 0x10024,
							className: 'Qt5159QWindowIcon',
							text: 'Log in to Roblox',
							visible: false,
							style: 0x96cc0000,
							rect: { ...wv2Rect },
							clientRect: { left: 0, top: 0, right: 500, bottom: 614 },
							children: [],
						},
					],
				};
			},
		};

		const renderer = {
			renderWindowTree() {
				renderTreeCalls += 1;
			},
			recenterEmbeddedWindows() {
				recenterCalls += 1;
			},
		};

		const sync = createEmbeddedStageResizeSync({
			stage,
			kernel,
			renderer,
			onResizeApplied: (res) => applied.push(res),
			warn: (msg) => warnings.push(msg),
		});

		assert.equal(roObserved, stage, 'ResizeObserver observes stage element');
		assert.equal(winListeners.get('resize')?.size, 1, 'window.resize fallback registered');

		// 1. Initial sync pushes 1440x900 to 0x10024 and re-centers 0x10078.
		sync.syncNow();
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(resizeCalls, [[1440, 900]]);
		assert.equal(mainW, 1440);
		assert.equal(mainH, 900);
		assert.equal(loginX, 480);
		assert.equal(loginY, 364);
		assert.ok(recenterCalls >= 2, 'recenterEmbeddedWindows called before and after guest resize');
		assert.equal(renderTreeCalls, 1);
		assert.equal(applied[0].clamped, false);
		assert.equal(warnings.length, 0);

		// 2. ResizeObserver callback drives 1280x760 and preserves 0x1007c bounds.
		stageRect = { left: 0, top: 0, width: 1280, height: 760 };
		roCallback();
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(resizeCalls[1], [1280, 760]);
		assert.equal(loginX, 400);
		assert.equal(loginY, 294);
		assert.deepEqual(kernel.getWindowTreeSnapshot().windows[2].rect, wv2Rect);

		// 3. window.resize fallback with guest clamp (>1600) logs honestly instead of faking.
		stageRect = { left: 0, top: 0, width: 1920, height: 1080 };
		for (const fn of winListeners.get('resize')) fn();
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(resizeCalls[2], [1920, 1080]);
		assert.equal(applied[2].clamped, true);
		assert.equal(applied[2].actualWidth, 1600);
		assert.equal(applied[2].actualHeight, 1080);
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /0x10024.*1920x1080 -> 1600x1080/);

		// 4. dispose() disconnects ResizeObserver and removes window.resize listener.
		sync.dispose();
		assert.equal(roDisconnected, true);
		assert.equal(winListeners.get('resize')?.size, 0);
	} finally {
		globalThis.ResizeObserver = prevRO;
		globalThis.window = prevWin;
	}
});

test('htmlRenderer enforces strict 1:1 child canvas sizing (no stretch) and 1:1 child pointer coordinate mapping', () => {
	const htmlRendererSrc = fs.readFileSync(new URL('../nt/x86hle/htmlRenderer.ts', import.meta.url), 'utf8');
	assert.doesNotMatch(
		htmlRendererSrc,
		/\.w32-snap-flush\s*>\s*\.w32-child-canvas\s*\{/,
		'child canvases must never be CSS-stretched via .w32-snap-flush > .w32-child-canvas',
	);
	assert.doesNotMatch(
		htmlRendererSrc,
		/const\s+knownFlushed\s*=\s*rec\.flushedFullChildHwnds/,
		'snapFlush must not latch across resize mismatches',
	);
	assert.match(
		htmlRendererSrc,
		/if\s*\(surface\.targetWidth !== undefined \|\| surface\.targetHeight !== undefined\)\s*\{\s*this\.fitCanvas\(surface,\s*entry\.hwnd,\s*undefined,\s*undefined\);/,
		'syncChildControls must keep child canvases strictly 1:1 with their own guest surface',
	);
	assert.match(
		htmlRendererSrc,
		/const\s+rawX\s*=\s*Math\.floor\(ev\.clientX\s*-\s*rect\.left\);\s*const\s+rawY\s*=\s*Math\.floor\(ev\.clientY\s*-\s*rect\.top\);/,
		'bindChildCanvasMouseEvents must map pointer offsets 1:1 without scale factors',
	);
});
