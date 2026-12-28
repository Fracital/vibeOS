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

const { normalizeWin32FramebufferRgba, prepareHleSnapshotTransfer, Win32SessionWorker } = await import('./win32SessionWorker.ts');

function createHarness(serviceOverrides = {}) {
	let capturedWorker = null;
	const OrigWorker = globalThis.Worker;

	class HarnessWorker {
		constructor(url, options) {
			this.url = url;
			this.options = options;
			this.onmessage = null;
			this.onerror = null;
			this.posted = [];
			this.terminated = false;
			capturedWorker = this;
		}
		postMessage(msg, transfer = []) {
			this.posted.push({ msg, transfer });
		}
		terminate() {
			this.terminated = true;
		}
		emitFromWorker(data) {
			this.onmessage?.({ data });
		}
	}

	globalThis.Worker = HarnessWorker;
	const events = [];
	const noopFs = {};
	const services = {
		fs: { kernel: noopFs, vibe: noopFs },
		fileDialog: async () => null,
		fontDialog: async () => null,
		colorDialog: async () => null,
		shellExecute: () => false,
		runDialog: async () => null,
		browseFolder: async () => null,
		resolveDll: async () => null,
		fetch: async () => new Response(null, { status: 204 }),
		listProcesses: () => [],
		terminateProcess: () => {},
		...serviceOverrides,
	};

	const session = new Win32SessionWorker(
		{
			hives: [],
			exeName: 'RobloxStudioBeta.exe',
			files: {},
			commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
			cwd: 'C:\\RobloxStudio',
			pid: 1200,
			maxWallMs: 14,
		},
		services,
		(ev) => events.push(ev),
	);

	const cleanup = () => {
		session.stop();
		globalThis.Worker = OrigWorker;
	};

	return { session, worker: capturedWorker, events, cleanup };
}

function flushMicrotasks() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

test('Win32SessionWorker handles file-dialog RPC selection and returns rpc-result', async () => {
	const received = [];
	const req = {
		mode: 'open',
		title: 'Open Roblox File',
		filters: [{ name: 'Roblox Place Files', patterns: ['*.rbxl', '*.rbxlx'] }],
		defaultFile: '',
		defaultExt: 'rbxl',
		initialDir: 'C:\\Users\\user\\Documents',
	};
	const { worker, cleanup } = createHarness({
		fileDialog: async (r) => {
			received.push(r);
			return 'C:\\Users\\user\\Documents\\Crossroads.rbxl';
		},
	});
	try {
		worker.emitFromWorker({ type: 'rpc', id: 7, op: 'file-dialog', args: [req] });
		await flushMicrotasks();

		assert.deepEqual(received, [req]);
		const reply = worker.posted.find((p) => p.msg.type === 'rpc-result' && p.msg.id === 7);
		assert.ok(reply, 'expected rpc-result reply for file-dialog');
		assert.deepEqual(reply.msg, {
			type: 'rpc-result',
			id: 7,
			ok: true,
			value: 'C:\\Users\\user\\Documents\\Crossroads.rbxl',
		});
	} finally {
		cleanup();
	}
});

test('Win32SessionWorker handles file-dialog RPC cancellation and errors', async () => {
	const { worker, cleanup } = createHarness({
		fileDialog: async (r) => {
			if (r.mode === 'save') throw new Error('portal unavailable');
			return null;
		},
	});
	try {
		worker.emitFromWorker({
			type: 'rpc',
			id: 11,
			op: 'file-dialog',
			args: [{ mode: 'open', title: 'Open', filters: [], defaultFile: '', defaultExt: '', initialDir: '' }],
		});
		worker.emitFromWorker({
			type: 'rpc',
			id: 12,
			op: 'file-dialog',
			args: [{ mode: 'save', title: 'Save As', filters: [], defaultFile: '', defaultExt: '', initialDir: '' }],
		});
		await flushMicrotasks();

		const cancelReply = worker.posted.find((p) => p.msg.type === 'rpc-result' && p.msg.id === 11);
		assert.deepEqual(cancelReply?.msg, { type: 'rpc-result', id: 11, ok: true, value: null });

		const errReply = worker.posted.find((p) => p.msg.type === 'rpc-result' && p.msg.id === 12);
		assert.deepEqual(errReply?.msg, { type: 'rpc-result', id: 12, ok: false, error: 'portal unavailable' });
	} finally {
		cleanup();
	}
});

test('Win32SessionWorker handles shell-execute RPC for sync, async, false, and error outcomes', async () => {
	const received = [];
	const { worker, cleanup } = createHarness({
		shellExecute: (r) => {
			received.push(r);
			if (r.file.startsWith('https://apis.roblox.com/oauth/')) return true;
			if (r.file === 'async-app.exe') return Promise.resolve(true);
			if (r.file === 'boom.exe') throw new Error('launch failed');
			return false;
		},
	});
	try {
		const oauthReq = {
			verb: 'open',
			file: 'https://apis.roblox.com/oauth/v1/authorize?client_id=1',
			parameters: '',
			directory: 'C:\\RobloxStudio',
			showCmd: 1,
		};
		const asyncReq = { verb: 'open', file: 'async-app.exe', parameters: '--flag', directory: '', showCmd: 1 };
		const missingReq = { verb: 'open', file: 'missing.exe', parameters: '', directory: '', showCmd: 1 };
		const boomReq = { verb: 'open', file: 'boom.exe', parameters: '', directory: '', showCmd: 1 };

		worker.emitFromWorker({ type: 'rpc', id: 21, op: 'shell-execute', args: [oauthReq] });
		worker.emitFromWorker({ type: 'rpc', id: 22, op: 'shell-execute', args: [asyncReq] });
		worker.emitFromWorker({ type: 'rpc', id: 23, op: 'shell-execute', args: [missingReq] });
		worker.emitFromWorker({ type: 'rpc', id: 24, op: 'shell-execute', args: [boomReq] });
		await flushMicrotasks();

		assert.deepEqual(received, [oauthReq, asyncReq, missingReq, boomReq]);
		assert.deepEqual(worker.posted.find((p) => p.msg.id === 21)?.msg, {
			type: 'rpc-result',
			id: 21,
			ok: true,
			value: true,
		});
		assert.deepEqual(worker.posted.find((p) => p.msg.id === 22)?.msg, {
			type: 'rpc-result',
			id: 22,
			ok: true,
			value: true,
		});
		assert.deepEqual(worker.posted.find((p) => p.msg.id === 23)?.msg, {
			type: 'rpc-result',
			id: 23,
			ok: true,
			value: false,
		});
		assert.deepEqual(worker.posted.find((p) => p.msg.id === 24)?.msg, {
			type: 'rpc-result',
			id: 24,
			ok: false,
			error: 'launch failed',
		});
	} finally {
		cleanup();
	}
});

test('Win32SessionWorker rejects unknown RPC ops and suppresses replies after stop()', async () => {
	let resolveLate;
	const { session, worker, cleanup } = createHarness({
		fileDialog: () => new Promise((resolve) => { resolveLate = resolve; }),
	});
	try {
		worker.emitFromWorker({ type: 'rpc', id: 31, op: 'not-a-real-op', args: [] });
		worker.emitFromWorker({ type: 'rpc', id: 32, op: 'file-dialog', args: [{ mode: 'open' }] });
		await flushMicrotasks();

		const unknownReply = worker.posted.find((p) => p.msg.id === 31);
		assert.deepEqual(unknownReply?.msg, {
			type: 'rpc-result',
			id: 31,
			ok: false,
			error: 'unknown session request not-a-real-op',
		});

		session.stop();
		assert.equal(worker.terminated, true);
		resolveLate('C:\\late.rbxl');
		await flushMicrotasks();

		const lateReply = worker.posted.find((p) => p.msg.id === 32);
		assert.equal(lateReply, undefined);
	} finally {
		cleanup();
	}
});

test('normalizeWin32FramebufferRgba promotes RGBX alpha, skips blank frames, and avoids copy when inPlace=true', () => {
	const blank = new Uint8Array(4 * 4 * 4);
	assert.equal(normalizeWin32FramebufferRgba(blank, 4, 4, true), null);

	// RGBX (alpha=0, non-zero RGB) should promote alpha to 255 in place without reallocating.
	const rgbx = new Uint8Array([10, 20, 30, 0, 40, 50, 60, 0]);
	const origBuffer = rgbx.buffer;
	const inPlaceOut = normalizeWin32FramebufferRgba(rgbx, 2, 1, true);
	assert.ok(inPlaceOut);
	assert.equal(inPlaceOut.buffer, origBuffer);
	assert.deepEqual([...inPlaceOut], [10, 20, 30, 255, 40, 50, 60, 255]);

	// Default (inPlace=false) must not mutate the caller buffer.
	const src = new Uint8Array([1, 2, 3, 0, 4, 5, 6, 0]);
	const copiedOut = normalizeWin32FramebufferRgba(src, 2, 1);
	assert.ok(copiedOut);
	assert.notEqual(copiedOut.buffer, src.buffer);
	assert.deepEqual([...src], [1, 2, 3, 0, 4, 5, 6, 0]);
	assert.deepEqual([...copiedOut], [1, 2, 3, 255, 4, 5, 6, 255]);

	// Already-opaque RGBA keeps existing alpha bytes untouched.
	const rgba = new Uint8Array([10, 20, 30, 128, 40, 50, 60, 255]);
	const opaqueOut = normalizeWin32FramebufferRgba(rgba, 2, 1, true);
	assert.ok(opaqueOut);
	assert.equal(opaqueOut.buffer, rgba.buffer);
	assert.deepEqual([...opaqueOut], [10, 20, 30, 128, 40, 50, 60, 255]);
});

test('prepareHleSnapshotTransfer transfers unique exact-sized buffers and skips shared/subview buffers', () => {
	const pageBlob = new Uint8Array(16);
	const bitmapBlob = new Uint8Array(8);
	const sharedBacking = new ArrayBuffer(32);
	const chunk0 = new Uint8Array(sharedBacking, 0, 16);
	const chunk1 = new Uint8Array(sharedBacking, 16, 16);
	const heapBlob = new Uint8Array(new ArrayBuffer(20), 4, 8);

	const { transfer } = prepareHleSnapshotTransfer({
		header: {},
		pageBlob,
		bitmapBlob,
		pageChunks: [chunk0, chunk1],
		heapBlob,
	});

	assert.equal(transfer.length, 2);
	assert.ok(transfer.includes(pageBlob.buffer));
	assert.ok(transfer.includes(bitmapBlob.buffer));
	assert.ok(!transfer.includes(sharedBacking));
	assert.ok(!transfer.includes(heapBlob.buffer));
});
