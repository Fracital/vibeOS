import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ROBLOX_GUI_IDLE_EIP,
	ROBLOX_SHOW_START_PAGE_VA,
	ROBLOX_START_PAGE_ALT_HWND,
	ROBLOX_START_PAGE_HWND,
	ROBLOX_START_PAGE_QML_CONTROLLER_THIS,
	ROBLOX_TEMPLATE_CTRL_INSTANCE_VA,
	ROBLOX_TEMPLATE_CTRL_REFRESH_VA,
	countUtf16LeInMemory,
	countUtf8InMemory,
	createStudioStartPageResumeController,
	findStudioLoginModalWindow,
	formatStartPageWindowGeometry,
	isGuiThreadIdleAtMsgWait,
	measureStartPageSurface,
	resolveStartPageHwnd,
} from './studioStartPageResume.ts';

function writeUtf16Le(buf, offset, text) {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		buf[offset + i * 2] = code & 0xff;
		buf[offset + i * 2 + 1] = (code >> 8) & 0xff;
	}
}

function writeUtf8(buf, offset, text) {
	const encoded = new TextEncoder().encode(text);
	buf.set(encoded, offset);
}

function makeMockKernel(opts = {}) {
	const memBuf = new Uint8Array(4096);
	const w = 1402;
	const h = 732;
	const rgba = new Uint8ClampedArray(w * h * 4);
	rgba.fill(255);
	const nwCount = opts.lowerNwPixels ?? 1836;
	let painted = 0;
	for (let y = 260; y < h && painted < nwCount; y++) {
		for (let x = 260; x < w && painted < nwCount; x++) {
			const i = (y * w + x) * 4;
			if (opts.withSpinnerBlue && painted < 165) {
				rgba[i] = 0x00;
				rgba[i + 1] = 0xa2;
				rgba[i + 2] = 0xff;
				rgba[i + 3] = 255;
			} else {
				rgba[i] = 0xb8;
				rgba[i + 1] = 0xb8;
				rgba[i + 2] = 0xb8;
				rgba[i + 3] = 255;
			}
			painted++;
		}
	}
	const calls = [];
	let fbUpdates = 52;
	const kernel = {
		cpu: { eip: opts.eip ?? ROBLOX_GUI_IDLE_EIP, instructionCount: 12_375_000_000 },
		mem: {
			u8: memBuf,
			byteLength: memBuf.byteLength,
			readU32: () => 0,
		},
		win32: {
			exited: false,
			waitingForMessage: opts.waiting ?? true,
			messageQueue: new Array(opts.qLen ?? 0),
		},
		getWindowFramebuffer: (hwnd) =>
			hwnd === ROBLOX_START_PAGE_HWND ? { width: w, height: h, rgba } : null,
		invokeGuestThiscall: async (va, thisPtr, args = [], maxSteps = 5_000_000) => {
			calls.push({ va, thisPtr, args, maxSteps });
			if (va === ROBLOX_TEMPLATE_CTRL_INSTANCE_VA) {
				return { retVal: 0x307ff150, returnedNormally: true, instructions: 24, espDelta: 0 };
			}
			if (va === ROBLOX_TEMPLATE_CTRL_REFRESH_VA) {
				writeUtf16Le(memBuf, 128, 'Baseplate');
				writeUtf16Le(memBuf, 256, 'Classic Baseplate');
				return { retVal: 4, returnedNormally: true, instructions: 233_546, espDelta: 0 };
			}
			fbUpdates += 8;
			return { retVal: 0, returnedNormally: true, instructions: 1_900_000, espDelta: 0 };
		},
	};
	return {
		kernel,
		memBuf,
		calls,
		setFbUpdates: (n) => {
			fbUpdates = n;
		},
		getFbUpdates: () => fbUpdates,
	};
}

test('countUtf16LeInMemory counts exact UTF-16LE template strings', () => {
	const mem = new Uint8Array(1024);
	assert.equal(countUtf16LeInMemory({ u8: mem }, 'Baseplate'), 0);
	writeUtf16Le(mem, 64, 'Baseplate');
	writeUtf16Le(mem, 200, 'Classic Baseplate');
	assert.equal(countUtf16LeInMemory({ u8: mem }, 'Baseplate'), 2);
	assert.equal(countUtf16LeInMemory({ u8: mem }, 'Classic Baseplate'), 1);
});

test('measureStartPageSurface measures cardRegion and cardGridRegion and detects spinner', () => {
	const { kernel } = makeMockKernel({ lowerNwPixels: 1836, withSpinnerBlue: true });
	const surf = measureStartPageSurface(kernel.getWindowFramebuffer(ROBLOX_START_PAGE_HWND));
	assert.ok(surf);
	assert.equal(surf.width, 1402);
	assert.equal(surf.height, 732);
	assert.equal(surf.lowerNw, 1836);
	assert.deepEqual(surf.cardRegion.rect, { x: 252, y: 230, w: 1150, h: 502 });
	assert.deepEqual(surf.cardGridRegion.rect, { x: 252, y: 280, w: 1150, h: 452 });
	assert.equal(surf.cardRegion.c00a2ff, 165);
	assert.equal(surf.spinnerPresent, true);
});

test('controller waits for all three conditions (idle, model populated, first transition) and fires once', async () => {
	const { kernel, memBuf, calls, getFbUpdates } = makeMockKernel({
		eip: 0x06608bb8,
		waiting: false,
		qLen: 5,
		withSpinnerBlue: true,
	});
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: getFbUpdates,
		pollIntervalMs: 15,
	});
	ctrl.start();

	await new Promise((r) => setTimeout(r, 50));
	assert.equal(calls.length, 0, 'must not fire before any condition is met');

	// Condition C: guest emits showNativeStartPageWidgets log
	ctrl.onGuestLog('2026-12-23T08:32:10.715Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(calls.length, 0, 'must not fire while GUI is busy');

	// Condition A: GUI thread becomes idle with empty queue
	kernel.cpu.eip = ROBLOX_GUI_IDLE_EIP;
	kernel.win32.waitingForMessage = true;
	kernel.win32.messageQueue = [];
	assert.equal(isGuiThreadIdleAtMsgWait(kernel), true);
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(calls.length, 0, 'must not fire while template model RAM is still empty');

	// Condition B: template model populates in UTF-16LE RAM
	writeUtf16Le(memBuf, 100, 'Baseplate');
	writeUtf16Le(memBuf, 300, 'Classic Baseplate');
	await new Promise((r) => setTimeout(r, 60));

	assert.equal(calls.length, 1);
	assert.equal(calls[0].va, ROBLOX_SHOW_START_PAGE_VA);
	assert.equal(calls[0].thisPtr, ROBLOX_START_PAGE_QML_CONTROLLER_THIS);
	assert.ok(calls[0].maxSteps >= 400_000_000, `expected maxSteps >= 400M, got ${calls[0].maxSteps}`);
	const st = ctrl.getState();
	assert.equal(st.status, 'triggered');
	assert.equal(st.triggered, true);
	assert.equal(st.utf16BaseplateBefore, 2);
	assert.equal(st.utf16ClassicBaseplateBefore, 1);
	assert.equal(st.fbUpdatesBefore, 52);
	assert.equal(st.fbUpdatesAfter, 60);

	// Guard: calling triggerNow(false) again is a no-op
	await ctrl.triggerNow(false);
	assert.equal(calls.length, 1);
	ctrl.stop();
});

test('prebaked auth snapshot with empty template RAM refreshes TemplatePageController before showStartPage()', async () => {
	const { kernel, calls, getFbUpdates } = makeMockKernel({
		eip: ROBLOX_GUI_IDLE_EIP,
		waiting: true,
		qLen: 0,
		withSpinnerBlue: true,
	});
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: getFbUpdates,
		pollIntervalMs: 15,
	});
	ctrl.start();

	await new Promise((r) => setTimeout(r, 120));
	assert.equal(calls.length, 3);
	assert.equal(calls[0].va, ROBLOX_TEMPLATE_CTRL_INSTANCE_VA);
	assert.equal(calls[1].va, ROBLOX_TEMPLATE_CTRL_REFRESH_VA);
	assert.equal(calls[1].thisPtr, 0x307ff150);
	assert.equal(calls[2].va, ROBLOX_SHOW_START_PAGE_VA);
	assert.equal(calls[2].thisPtr, ROBLOX_START_PAGE_QML_CONTROLLER_THIS);
	assert.equal(ctrl.getState().status, 'triggered');
	ctrl.stop();
});

test('resolveStartPageHwnd targets 0x10078 in ANGLE/EGL boots and 0x10074 in software snapshots', async () => {
	// ANGLE/EGL boot: QQuickView child is at 0x10078 (parentHwnd !== 0), login modal at 0x10080.
	const qvRgba = new Uint8ClampedArray(1280 * 720 * 4);
	qvRgba.fill(0xff);
	const eglWindows = new Map([
		[0x10024, { hwnd: 0x10024, parentHwnd: 0, visible: true, width: 1280, height: 760, className: 'Qt5159QWindowIcon' }],
		[
			0x10078,
			{
				hwnd: 0x10078,
				parentHwnd: 0x1005c,
				visible: true,
				width: 1280,
				height: 720,
				className: 'Qt5159QWindowIcon',
				lastFramebufferSource: 'present',
				needsPaint: false,
				hasUpdateRegion: false,
				dirty: false,
			},
		],
		[0x10080, { hwnd: 0x10080, parentHwnd: 0, visible: true, width: 480, height: 172, className: 'Qt5159QWindowIcon' }],
	]);
	const eglKernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: { u8: new Uint8Array(64), byteLength: 64, readU32: () => 0 },
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows: eglWindows },
		getWindowFramebuffer: (hwnd) => (hwnd === 0x10078 ? { width: 1280, height: 720, rgba: qvRgba } : null),
		invokeGuestThiscall: async () => ({ retVal: 0, returnedNormally: true, instructions: 100, espDelta: 0 }),
	};
	assert.equal(resolveStartPageHwnd(eglKernel), ROBLOX_START_PAGE_ALT_HWND);

	const ctrl = createStudioStartPageResumeController({
		kernel: eglKernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: () => 10,
	});
	const st = await ctrl.triggerNow(true);
	assert.equal(st.surfaceBefore?.hwnd, 0x10078);
	assert.equal(st.surfaceAfter?.hwnd, 0x10078);
	assert.equal(eglWindows.get(0x10078)?.needsPaint, true);
	assert.equal(eglWindows.get(0x10078)?.dirty, true);
	ctrl.stop();

	// Software snapshot: QQuickView child is at 0x10074 and 0x10078 is the top-level login modal.
	const swWindows = new Map([
		[0x10024, { hwnd: 0x10024, parentHwnd: 0, visible: true, width: 1404, height: 763, className: 'Qt5159QWindowIcon' }],
		[0x10074, { hwnd: 0x10074, parentHwnd: 0x10058, visible: true, width: 1402, height: 732, className: 'Qt5159QWindowIcon' }],
		[0x10078, { hwnd: 0x10078, parentHwnd: 0, visible: true, width: 480, height: 172, className: 'Qt5159QWindowIcon' }],
	]);
	const swKernel = {
		...eglKernel,
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows: swWindows },
		getWindowFramebuffer: (hwnd) =>
			hwnd === 0x10074
				? { width: 1402, height: 732, rgba: new Uint8ClampedArray(1402 * 732 * 4) }
				: hwnd === 0x10078
					? { width: 480, height: 172, rgba: new Uint8ClampedArray(480 * 172 * 4) }
					: null,
	};
	assert.equal(resolveStartPageHwnd(swKernel), ROBLOX_START_PAGE_HWND);
});

test('findStudioLoginModalWindow distinguishes top-level login modal from child QQuickView at 0x10078', () => {
	// ANGLE/EGL boot where 0x10078 is a WS_CHILD QQuickView: must NOT match as login modal.
	const eglTree = [
		{ hwnd: 0x10024, parentHwnd: 0, visible: true, width: 1280, height: 760, text: 'Roblox Studio' },
		{ hwnd: 0x10078, parentHwnd: 0x1005c, visible: true, width: 1278, height: 720, text: 'RobloxStudio' },
	];
	assert.equal(findStudioLoginModalWindow(eglTree), undefined);

	// ANGLE/EGL boot where login modal is top-level at 0x10080 alongside child QQuickView 0x10078.
	const eglWithLogin = [
		...eglTree,
		{ hwnd: 0x10080, parentHwnd: 0, visible: true, width: 480, height: 172, text: 'Roblox Studio' },
	];
	assert.equal(findStudioLoginModalWindow(eglWithLogin)?.hwnd, 0x10080);

	// Software snapshot where login modal is top-level at 0x10078.
	const swWithLogin = [
		{ hwnd: 0x10024, parentHwnd: 0, visible: true, width: 1404, height: 763, text: 'Roblox Studio' },
		{ hwnd: 0x10078, parentHwnd: 0, visible: true, width: 480, height: 172, text: 'Roblox Studio' },
	];
	assert.equal(findStudioLoginModalWindow(swWithLogin)?.hwnd, 0x10078);
});

test('countUtf8InMemory counts exact UTF-8 strings and respects byteLength', () => {
	const mem = new Uint8Array(1024);
	assert.equal(countUtf8InMemory({ u8: mem }, 'Baseplate'), 0);
	assert.equal(countUtf8InMemory({ u8: mem }, ''), 0);
	// UTF-16LE bytes must not match UTF-8 search.
	writeUtf16Le(mem, 16, 'Baseplate');
	assert.equal(countUtf8InMemory({ u8: mem }, 'Baseplate'), 0);
	writeUtf8(mem, 128, 'Baseplate');
	writeUtf8(mem, 256, 'Classic Baseplate');
	writeUtf8(mem, 600, 'Baseplate');
	assert.equal(countUtf8InMemory({ u8: mem }, 'Baseplate'), 3);
	assert.equal(countUtf8InMemory({ u8: mem }, 'Classic Baseplate'), 1);
	// Clamped byteLength excludes the match at offset 600.
	assert.equal(countUtf8InMemory({ u8: mem, byteLength: 512 }, 'Baseplate'), 2);
});

test('showStartPage logs utf16, utf8 before->after counts and live QQuickView vs MainWindow rects', async () => {
	const memBuf = new Uint8Array(4096);
	writeUtf16Le(memBuf, 64, 'Baseplate');
	writeUtf16Le(memBuf, 128, 'Classic Baseplate');
	const qvRgba = new Uint8ClampedArray(934 * 720 * 4);
	qvRgba.fill(0xf3);
	const windows = new Map([
		[0x10020, { hwnd: 0x10020, parentHwnd: 0, visible: true, x: 0, y: 0, width: 1280, height: 760 }],
		[0x10058, { hwnd: 0x10058, parentHwnd: 0x10020, visible: true, x: 0, y: 40, width: 1280, height: 720 }],
		[
			0x10078,
			{
				hwnd: 0x10078,
				parentHwnd: 0x10058,
				visible: true,
				x: 0,
				y: 0,
				width: 934,
				height: 720,
				lastFramebufferSource: 'present',
			},
		],
	]);
	const logs = [];
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: { u8: memBuf, byteLength: memBuf.byteLength, readU32: () => 0 },
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows },
		getWindowFramebuffer: (hwnd) =>
			hwnd === 0x10078 ? { width: 934, height: 720, rgba: qvRgba } : null,
		invokeGuestThiscall: async () => {
			// Simulate UTF-16LE freeing and UTF-8 migration during showStartPage().
			memBuf.fill(0);
			writeUtf8(memBuf, 200, 'Baseplate');
			writeUtf8(memBuf, 300, 'Classic Baseplate');
			return { retVal: 0, returnedNormally: true, instructions: 500, espDelta: 0 };
		},
	};
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: () => 12,
		log: (msg) => logs.push(msg),
	});
	const st = await ctrl.triggerNow(true);
	assert.equal(st.utf16BaseplateBefore, 2);
	assert.equal(st.utf16ClassicBaseplateBefore, 1);
	assert.equal(st.utf16BaseplateAfter, 0);
	assert.equal(st.utf16ClassicBaseplateAfter, 0);
	assert.equal(st.utf8BaseplateBefore, 0);
	assert.equal(st.utf8ClassicBaseplateBefore, 0);
	assert.equal(st.utf8BaseplateAfter, 2);
	assert.equal(st.utf8ClassicBaseplateAfter, 1);

	const triggerLog = logs.find((l) => l.includes('showStartPage('));
	assert.ok(triggerLog, 'expected showStartPage log line');
	assert.match(triggerLog, /utf16\(BP=2->0, CBP=1->0\)/);
	assert.match(triggerLog, /utf8\(BP=0->2, CBP=0->1\)/);
	assert.match(triggerLog, /rects\[qv\(0x10078\)=0,0 934x720 fb=934x720; mw\(0x10020\)=0,0 1280x760; mw\(0x10058\)=0,40 1280x720; qvW\/mwW=73\.0%\]/);
	ctrl.stop();
});

test('formatStartPageWindowGeometry walks ancestor chain when MainWindow is not at 0x10020/0x10058', () => {
	const windows = new Map([
		[0x10024, { hwnd: 0x10024, parentHwnd: 0, visible: true, x: 10, y: 20, width: 1280, height: 760 }],
		[0x1005c, { hwnd: 0x1005c, parentHwnd: 0x10024, visible: true, x: 0, y: 30, width: 1278, height: 720 }],
		[0x10078, { hwnd: 0x10078, parentHwnd: 0x1005c, visible: true, x: 0, y: 0, width: 936, height: 720 }],
	]);
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: { u8: new Uint8Array(64), byteLength: 64, readU32: () => 0 },
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows },
		getWindowFramebuffer: () => null,
		invokeGuestThiscall: async () => ({ retVal: 0, returnedNormally: true, instructions: 0, espDelta: 0 }),
	};
	assert.equal(
		formatStartPageWindowGeometry(kernel, 0x10078),
		'rects[qv(0x10078)=0,0 936x720; parent(0x1005c)=0,30 1278x720; top(0x10024)=10,20 1280x760; qvW/mwW=73.1%]',
	);
});

test('post-showStartPage timer does not double-refresh TemplatePageController while fetch is in flight', async () => {
	const memBuf = new Uint8Array(4096);
	writeUtf16Le(memBuf, 100, 'Baseplate');
	writeUtf16Le(memBuf, 200, 'Baseplate');
	writeUtf16Le(memBuf, 300, 'Classic Baseplate');
	const calls = [];
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: {
			u8: memBuf,
			byteLength: memBuf.byteLength,
			readU32: (addr) => (addr === ROBLOX_START_PAGE_QML_CONTROLLER_THIS ? 0x0500_0000 : 0),
		},
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows: new Map() },
		getWindowFramebuffer: () => null,
		invokeGuestThiscall: async (va, thisPtr) => {
			calls.push({ va, thisPtr });
			if (va === ROBLOX_SHOW_START_PAGE_VA) {
				memBuf.fill(0);
				return { retVal: 0, returnedNormally: true, instructions: 100, espDelta: 0 };
			}
			if (va === ROBLOX_TEMPLATE_CTRL_INSTANCE_VA) {
				return { retVal: 0x0500_0000, returnedNormally: true, instructions: 10, espDelta: 0 };
			}
			return { retVal: 1, returnedNormally: true, instructions: 20, espDelta: 0 };
		},
	};
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: () => 1,
	});
	const st = await ctrl.triggerNow(true);
	assert.equal(st.utf16BaseplateBefore, 3);
	assert.equal(st.utf16BaseplateAfter, 0);
	assert.equal(st.modelRefreshAttempted, false);

	await new Promise((r) => setTimeout(r, 4200));
	const after = ctrl.getState();
	assert.equal(after.modelRefreshAttempted, false);
	assert.equal(calls.some((c) => c.va === ROBLOX_TEMPLATE_CTRL_REFRESH_VA), false);
	ctrl.stop();
});

test('skips showStartPage when prebaked sidebar is visible and template model is populated', async () => {
	const width = 400;
	const height = 420;
	const rgba = new Uint8ClampedArray(width * height * 4);
	// Fill entire canvas with flat #f5f5f5 (unpainted card grid)
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = 0xf5;
		rgba[i + 1] = 0xf5;
		rgba[i + 2] = 0xf5;
		rgba[i + 3] = 0xff;
	}
	// Paint Start Page blue left sidebar strip (x: 0..80, y: 0..420)
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < 80; x++) {
			const i = (y * width + x) * 4;
			rgba[i] = 0x00;
			rgba[i + 1] = 0x74;
			rgba[i + 2] = 0xbd;
			rgba[i + 3] = 0xff;
		}
	}
	const bpBytes = Buffer.from('Baseplate', 'utf16le');
	const cbpBytes = Buffer.from('Classic Baseplate', 'utf16le');
	const ram = new Uint8Array(bpBytes.length + cbpBytes.length + 16);
	ram.set(bpBytes, 0);
	ram.set(cbpBytes, bpBytes.length + 4);
	const logs = [];
	const showCalls = [];
	const postedMessages = [];
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: {
			u8: ram,
			byteLength: ram.byteLength,
			readU32: (addr) => (addr === ROBLOX_START_PAGE_QML_CONTROLLER_THIS ? 0x0500_0000 : 0),
		},
		win32: {
			exited: false,
			waitingForMessage: true,
			messageQueue: postedMessages,
			windows: new Map([[0x10078, { hwnd: 0x10078, width, height, visible: true }]]),
		},
		getWindowFramebuffer: () => ({ width, height, rgba }),
		invokeGuestThiscall: async (va, thisPtr) => {
			showCalls.push({ va, thisPtr });
			return { retVal: 0, returnedNormally: true, instructions: 1, espDelta: 0 };
		},
	};
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: () => 1,
		log: (m) => logs.push(m),
	});
	const st = await ctrl.triggerNow(false);
	assert.equal(st.status, 'skipped-already-painted');
	assert.equal(st.isStartPageShown, true);
	assert.equal(st.triggered, true);
	assert.equal(showCalls.length, 0);
	assert.ok(st.utf16BaseplateAfter > 0);
	assert.ok(st.utf16ClassicBaseplateAfter > 0);
	assert.ok(logs.some((l) => l.includes('skipping showStartPage()')));
	ctrl.stop();
});

test('refreshModelOnce clears stale TemplatePageModel.isFetching=1 when vecLen=0 and leaves it when vecLen>0', async () => {
	const runCase = async (vecLen) => {
		const ctrlPtr = 0x06b7_8f40;
		const modelPtr = 0x13d3_e2a0;
		const vecPtr = 0x13f1_de80;
		const u8Map = new Map([[modelPtr + 0x14, 1]]);
		const u32Map = new Map([
			[ctrlPtr + 0x0c, modelPtr],
			[modelPtr + 0x10, vecPtr],
			[vecPtr + 4, vecLen],
		]);
		const logs = [];
		let isFetchingAtRefresh = null;
		const kernel = {
			cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
			mem: {
				u8: new Uint8Array(64),
				byteLength: 64,
				readU32: (addr) => u32Map.get(addr >>> 0) ?? 0,
				readU8: (addr) => u8Map.get(addr >>> 0) ?? 0,
				writeU8: (addr, val) => u8Map.set(addr >>> 0, val & 0xff),
			},
			win32: { exited: false, waitingForMessage: true, messageQueue: [], windows: new Map() },
			getWindowFramebuffer: () => null,
			invokeGuestThiscall: async (va) => {
				if (va === ROBLOX_TEMPLATE_CTRL_INSTANCE_VA) {
					return { retVal: ctrlPtr, returnedNormally: true, instructions: 10, espDelta: 0 };
				}
				if (va === ROBLOX_TEMPLATE_CTRL_REFRESH_VA) {
					isFetchingAtRefresh = u8Map.get(modelPtr + 0x14);
				}
				return { retVal: 1, returnedNormally: true, instructions: 20, espDelta: 0 };
			},
		};
		const ctrl = createStudioStartPageResumeController({
			kernel,
			prebakedAuthenticated: true,
			getFramebufferUpdates: () => 1,
			pollIntervalMs: 10,
			log: (m) => logs.push(m),
		});
		ctrl.start();
		await new Promise((r) => setTimeout(r, 80));
		ctrl.stop();
		return { isFetchingAtRefresh, logs };
	};

	const stale = await runCase(0);
	assert.equal(stale.isFetchingAtRefresh, 0);
	assert.ok(stale.logs.some((l) => l.includes('cleared stale TemplatePageModel.isFetching=1')));

	const populated = await runCase(2);
	assert.equal(populated.isFetchingAtRefresh, 1);
	assert.equal(populated.logs.some((l) => l.includes('cleared stale TemplatePageModel.isFetching=1')), false);
});

test('refreshTemplateModel preserves prior error status when triggered refresh completes', async () => {
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: { u8: new Uint8Array(64), byteLength: 64, readU32: () => 0 },
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows: new Map() },
		getWindowFramebuffer: () => null,
		invokeGuestThiscall: async (va) => {
			if (va === ROBLOX_SHOW_START_PAGE_VA) {
				throw new Error('simulated guest fault');
			}
			return { retVal: 0, returnedNormally: true, instructions: 10, espDelta: 0 };
		},
	};
	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: true,
		getFramebufferUpdates: () => 1,
	});
	const errState = await ctrl.triggerNow(true);
	assert.equal(errState.status, 'error');
	assert.equal(errState.error, 'simulated guest fault');

	await ctrl.refreshTemplateModel(true);
	assert.equal(ctrl.getState().status, 'error');
	ctrl.stop();
});
