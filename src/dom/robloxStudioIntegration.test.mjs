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
	createRobloxStudioViewportHost,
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
		baseUrl: 'https://roblox.in.net/',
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
	assert.equal(url.origin, 'https://roblox.in.net');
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
	host.navigate(7, 'https://roblox.in.net/toolbox', new Map());
	host.postWebMessage(7, '{"ready":true}', true);
	host.close(7);

	assert.ok(events.some((e) => e[0] === 'nav-start' && e[1] === 7));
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
