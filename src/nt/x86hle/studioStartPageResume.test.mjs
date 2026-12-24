import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ROBLOX_GUI_IDLE_EIP,
	ROBLOX_SHOW_START_PAGE_VA,
	ROBLOX_START_PAGE_HWND,
	ROBLOX_START_PAGE_QML_CONTROLLER_THIS,
	ROBLOX_TEMPLATE_CTRL_INSTANCE_VA,
	ROBLOX_TEMPLATE_CTRL_REFRESH_VA,
	countUtf16LeInMemory,
	createStudioStartPageResumeController,
	isGuiThreadIdleAtMsgWait,
	measureStartPageSurface,
} from './studioStartPageResume.ts';

function writeUtf16Le(buf, offset, text) {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		buf[offset + i * 2] = code & 0xff;
		buf[offset + i * 2 + 1] = (code >> 8) & 0xff;
	}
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
