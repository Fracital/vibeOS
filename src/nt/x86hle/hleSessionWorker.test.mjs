import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
			const candidate = path.resolve(path.dirname(new URL(context.parentURL).pathname), specifier + '.ts');
			if (fs.existsSync(candidate)) {
				return next(specifier + '.ts', context);
			}
		}
		return next(specifier, context);
	},
});

const {
	attachStudioWindowListeners,
	dispatchWorkerMessageBox,
	dispatchWorkerRobloxAuthCallback,
	emitHostToast,
	guardedFilePickerRpc,
	handleStudioDropPlace,
	handleStudioLaunchPlace,
	handleStudioShortcut,
	mapDomCodeToWin32Vk,
} = await import('./hleSessionWorker.ts');
const { ToolboxDragController, ROBLOX_BINARY_MAGIC } = await import('./robloxToolboxDnd.ts');

test('dispatchWorkerMessageBox awaits RPC button id and falls back to one-way post on rejection', async () => {
	const event = { hwnd: 0x10024, text: 'Save changes?', caption: 'Roblox Studio', type: 0x23 };
	const posted = [];

	const yesId = await dispatchWorkerMessageBox(
		event,
		async (op, args) => {
			assert.equal(op, 'message-box');
			assert.deepEqual(args, [event]);
			return 6; // IDYES
		},
		(msg) => posted.push(msg),
	);
	assert.equal(yesId, 6);
	assert.equal(posted.length, 0);

	const fallbackId = await dispatchWorkerMessageBox(
		event,
		async () => {
			throw new Error('unknown session request message-box');
		},
		(msg) => posted.push(msg),
	);
	assert.equal(fallbackId, 1);
	assert.deepEqual(posted, [{ type: 'message-box', event }]);
});

test('guardedFilePickerRpc blocks picker and emits toast when userActivation.isActive is false', async () => {
	let rpcCalled = false;
	const toasts = [];
	const req = { mode: 'open', title: 'Open Place', filters: [], defaultFile: '', defaultExt: 'rbxl', initialDir: '' };

	const blocked = await guardedFilePickerRpc(
		'file-dialog',
		req,
		async () => {
			rpcCalled = true;
			return 'C:\\Users\\user\\Documents\\Crossroads.rbxl';
		},
		{
			navigator: { userActivation: { isActive: false } },
			postToast: (summary, body) => toasts.push({ summary, body }),
		},
	);
	assert.equal(blocked, null);
	assert.equal(rpcCalled, false);
	assert.equal(toasts.length, 1);
	assert.equal(toasts[0].summary, 'File picker blocked');

	const allowed = await guardedFilePickerRpc(
		'file-dialog',
		req,
		async (op, args) => {
			rpcCalled = true;
			assert.equal(op, 'file-dialog');
			assert.deepEqual(args, [req]);
			return 'C:\\Users\\user\\Documents\\Crossroads.rbxl';
		},
		{
			navigator: { userActivation: { isActive: true } },
			postToast: (summary, body) => toasts.push({ summary, body }),
		},
	);
	assert.equal(allowed, 'C:\\Users\\user\\Documents\\Crossroads.rbxl');
	assert.equal(rpcCalled, true);
	assert.equal(toasts.length, 1);

	// WorkerNavigator has no userActivation property; RPC must still proceed.
	const workerAllowed = await guardedFilePickerRpc(
		'browse-folder',
		{ title: 'Browse' },
		async () => 'C:\\Users\\user\\Documents',
		{ navigator: {} },
	);
	assert.equal(workerAllowed, 'C:\\Users\\user\\Documents');
});

test('emitHostToast dispatches vibeos:notify on window and posts toast message', () => {
	const dispatched = [];
	const posted = [];
	const fakeWindow = {
		dispatchEvent(ev) {
			dispatched.push(ev);
			return true;
		},
	};
	emitHostToast('File picker blocked', 'Click inside Studio first.', (msg) => posted.push(msg), fakeWindow);

	assert.equal(dispatched.length, 1);
	assert.equal(dispatched[0].type, 'vibeos:notify');
	assert.equal(dispatched[0].detail.summary, 'File picker blocked');
	assert.equal(posted.length, 1);
	assert.equal(posted[0].type, 'toast');
	assert.equal(posted[0].summary, 'File picker blocked');
});

test('handleStudioLaunchPlace accepts placeId and title and ignores empty payloads', () => {
	const posted = [];
	assert.equal(handleStudioLaunchPlace([{}], (m) => posted.push(m)), null);
	assert.equal(handleStudioLaunchPlace([{ placeId: '   ' }], (m) => posted.push(m)), null);

	const res = handleStudioLaunchPlace(
		[{ placeId: '1818', title: 'Classic: Crossroads' }],
		(m) => posted.push(m),
	);
	assert.deepEqual(res, { placeId: '1818', title: 'Classic: Crossroads' });
	assert.deepEqual(posted, [{ type: 'studio-launch-place', placeId: '1818', title: 'Classic: Crossroads' }]);
});

test('handleStudioDropPlace stages dropped .rbxl bytes in guest FS and notifies bridge', async () => {
	const written = new Map();
	const dirs = [];
	const snapshots = [];
	const posted = [];
	const dragController = new ToolboxDragController();
	const rbxlBytes = new Uint8Array(16);
	rbxlBytes.set(ROBLOX_BINARY_MAGIC, 0);

	const result = await handleStudioDropPlace(
		{ name: 'Crossroads.rbxl', bytes: rbxlBytes.buffer },
		{
			kernel: {
				kernel: {
					objectManager: {
						windowsToPosix: (winPath) => '/' + winPath.replace(/^C:\\/i, 'c/').replace(/\\/g, '/'),
					},
					fs: {
						mkdir: async (p) => { dirs.push(p); },
						writeFileBytes: async (p, data) => { written.set(p, data); },
					},
				},
			},
			bridge: {
				dragController,
				viewport: {
					sendSnapshot: async (bytes) => {
						snapshots.push(bytes);
						return { ok: true, status: 200 };
					},
				},
			},
			postFn: (m) => posted.push(m),
		},
	);

	assert.deepEqual(result, {
		name: 'Crossroads.rbxl',
		guestPath: 'C:\\Users\\user\\Documents\\DroppedPlaces\\Crossroads.rbxl',
		byteLength: 16,
	});
	assert.deepEqual(dirs, ['/c/Users/user/Documents/DroppedPlaces']);
	assert.equal(written.get('/c/Users/user/Documents/DroppedPlaces/Crossroads.rbxl')?.byteLength, 16);
	assert.equal(snapshots.length, 1);
	assert.equal(dragController.getState(), 'dropped');
	assert.deepEqual(posted, [
		{
			type: 'studio-drop-place',
			name: 'Crossroads.rbxl',
			guestPath: 'C:\\Users\\user\\Documents\\DroppedPlaces\\Crossroads.rbxl',
			byteLength: 16,
		},
	]);

	// Missing or empty bytes must return null cleanly.
	const empty = await handleStudioDropPlace({ name: 'empty.rbxl', bytes: new Uint8Array(0) }, {
		kernel: null,
		bridge: null,
		postFn: () => {},
	});
	assert.equal(empty, null);
});

test('handleStudioShortcut maps Ctrl+S / Ctrl+W / Ctrl+N and injects Win32 key sequence', () => {
	assert.equal(mapDomCodeToWin32Vk('KeyS'), 0x53);
	assert.equal(mapDomCodeToWin32Vk('KeyW'), 0x57);
	assert.equal(mapDomCodeToWin32Vk('KeyN'), 0x4e);
	assert.equal(mapDomCodeToWin32Vk('F5'), 0x74);
	assert.equal(mapDomCodeToWin32Vk(undefined), 0);

	const keys = [];
	const kernel = {
		win32: {
			getAllWindows: () => [
				{ hwnd: 0x10020, visible: false, parentHwnd: 0 },
				{ hwnd: 0x10024, visible: true, parentHwnd: 0 },
			],
		},
		injectKeyEvent: (hwnd, kind, keyCode, lParam) => {
			keys.push({ hwnd, kind, keyCode, lParam });
		},
	};

	const handled = handleStudioShortcut({ code: 'KeyS', ctrl: true, shift: false, alt: false }, kernel);
	assert.equal(handled, true);
	assert.deepEqual(
		keys.map((k) => [k.hwnd, k.kind, k.keyCode]),
		[
			[0x10024, 'down', 0x11],
			[0x10024, 'down', 0x53],
			[0x10024, 'up', 0x53],
			[0x10024, 'up', 0x11],
		],
	);

	assert.equal(handleStudioShortcut({ code: 'UnknownKey', ctrl: true }, kernel), false);
});

test('attachStudioWindowListeners binds __vibeStudioLaunchPlace, drop-place, and shortcut', () => {
	const listeners = new Map();
	const calls = [];
	const targetWindow = {
		__vibeStudioLaunchPlace: { placeId: '42', title: 'Baseplate' },
		addEventListener(type, fn) {
			listeners.set(type, fn);
		},
		removeEventListener(type, fn) {
			if (listeners.get(type) === fn) listeners.delete(type);
		},
	};

	const dispose = attachStudioWindowListeners(targetWindow, (method, args) => {
		calls.push({ method, args });
	});

	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0], {
		method: '__vibeStudioLaunchPlace',
		args: [{ placeId: '42', title: 'Baseplate' }],
	});
	assert.equal(typeof targetWindow.__vibeStudioOpenPlace, 'function');

	listeners.get('vibestudio:drop-place')?.({ detail: { name: 'a.rbxl', bytes: new ArrayBuffer(8) } });
	listeners.get('vibestudio:shortcut')?.({ detail: { code: 'KeyS', ctrl: true, shift: false, alt: false } });
	assert.equal(calls.length, 3);
	assert.equal(calls[1].method, 'vibestudio:drop-place');
	assert.equal(calls[2].method, 'vibestudio:shortcut');

	dispose();
	assert.equal(listeners.size, 0);
});

test('dispatchWorkerRobloxAuthCallback posts roblox-auth-result for invalid URI without crashing', () => {
	const posted = [];
	const fakeKernel = {
		mem: { u8: new Uint8Array(0) },
		win32: { pipes: { findListeningNamedPipe: () => null } },
		writeNamedPipe: () => 0,
	};
	const res = dispatchWorkerRobloxAuthCallback(
		fakeKernel,
		'not-a-valid-auth-uri',
		(msg) => posted.push(msg),
	);
	assert.equal(res.delivered, false);
	assert.equal(res.reason, 'invalid-auth-uri');
	assert.equal(posted.length, 1);
	assert.equal(posted[0].type, 'roblox-auth-result');
	assert.equal(posted[0].delivered, false);
	assert.equal(posted[0].uri, 'not-a-valid-auth-uri');
});
