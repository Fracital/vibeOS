import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		const clean = specifier.split('?')[0];
		if (clean.endsWith('.css') || specifier.includes('?raw') || specifier.includes('?inline')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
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

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const {
	ROBLOX_GUI_DEFAULT_MAIN_TID,
	ROBLOX_GUI_IDLE_EIP,
	ROBLOX_SHOW_START_PAGE_VA,
	ROBLOX_START_PAGE_ALT_HWND,
	ROBLOX_START_PAGE_QML_CONTROLLER_THIS,
	countGuiThreadQueuedMessages,
	createStudioStartPageResumeController,
	isGuiThreadIdleAtMsgWait,
	isStartPageControllerLive,
	isStartPageSurfacePainted,
	measureStartPageSurface,
	requestStartPageExpose,
} = await import('./studioStartPageResume.ts');

const EGL_TRUE = 1;
const GL_COLOR_BUFFER_BIT = 0x0000_4000;
const GL_SCISSOR_TEST = 0x0c11;
const WM_ERASEBKGND = 0x0014;

function f32Bits(v) {
	const buf = new ArrayBuffer(4);
	new DataView(buf).setFloat32(0, v, true);
	return new DataView(buf).getUint32(0, true);
}

function countDistinctRgbColors(rgba) {
	const colors = new Set();
	for (let i = 0; i < rgba.length; i += 4) {
		colors.add((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
	}
	return colors.size;
}

function callLiberNtWin3d(kernel, dll, fn, args = []) {
	const sp = 0x001f_f000;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, 0x0040_1234);
	for (let i = 0; i < args.length; i++) {
		kernel.mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
	}
	const readArg = (c, idx) => kernel.mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, ret, argc) => {
		c.regs[0] = ret >>> 0;
		c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
	};
	const handled = kernel.win32.libernt.win3d.dispatch(dll, fn, kernel.cpu, kernel.mem, readArg, returnStdcall);
	assert.equal(handled, true, `expected ${dll}!${fn} to be dispatched`);
	return kernel.cpu.regs[0] >>> 0;
}

async function callWin32Api(kernel, dll, fn, args = []) {
	const thunkAddr = kernel.imports.register(dll, fn).thunkAddr;
	const sp = 0x001f_f000;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, 0x0040_1234);
	for (let i = 0; i < args.length; i++) {
		kernel.mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
	}
	await kernel.win32.dispatch(kernel.cpu, thunkAddr);
	return kernel.cpu.regs[0] >>> 0;
}

async function createChildQtWindow(kernel, width, height) {
	const clsPtr = kernel.mem.allocStaticStringW('Qt5159QWindowIcon');
	const titlePtr = kernel.mem.allocStaticStringW('RobloxStudio');
	const parentHwnd = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0,
		clsPtr,
		titlePtr,
		0x10cf_0000, // WS_VISIBLE | WS_OVERLAPPEDWINDOW
		0,
		0,
		width,
		height,
		0,
		0,
		0,
		0,
	]);
	const childHwnd = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0,
		clsPtr,
		titlePtr,
		0x5600_0000, // WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN
		0,
		0,
		width,
		height,
		parentHwnd,
		0,
		0,
		0,
	]);
	return childHwnd;
}

test('EGL-presented multi-color frame survives eglDestroySurface and late WM_ERASEBKGND with more than one distinct color in getWindowFramebuffer', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});

	const width = 64;
	const height = 48;
	const hwnd = await createChildQtWindow(kernel, width, height);

	// Initial GDI backing store is flat COLOR_BTNFACE (#f0f0f0, 1 distinct color).
	const initialFb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(initialFb);
	assert.equal(countDistinctRgbColors(initialFb.rgba), 1);

	const dpy = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = kernel.mem.heapAlloc(4, true);
	const numCfg = kernel.mem.heapAlloc(4, true);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = kernel.mem.readU32(cfgOut);
	const surf1 = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwnd, 0]);
	const ctx = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surf1, surf1, ctx]), EGL_TRUE);

	// Paint a multi-color frame using real libGLESv2.dll calls:
	// 1. White canvas background (#ffffff)
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [f32Bits(1), f32Bits(1), f32Bits(1), f32Bits(1)]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	// 2. Left sidebar (#07588c)
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glEnable', [GL_SCISSOR_TEST]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glScissor', [0, 0, 12, height]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(0x07 / 255),
		f32Bits(0x58 / 255),
		f32Bits(0x8c / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	// 3. Template card 1 (#2e7d32)
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glScissor', [18, 12, 16, 20]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(0x2e / 255),
		f32Bits(0x7d / 255),
		f32Bits(0x32 / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	// 4. Template card 2 (#0074bd)
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glScissor', [40, 12, 16, 20]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(0x00 / 255),
		f32Bits(0x74 / 255),
		f32Bits(0xbd / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glDisable', [GL_SCISSOR_TEST]);

	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surf1]), EGL_TRUE);

	// Guest destroys the EGL window surface (matching Qt 5.15 basic-loop hide/releaseResources).
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, 0, 0, 0]), EGL_TRUE);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglDestroySurface', [dpy, surf1]), EGL_TRUE);

	// Late WM_ERASEBKGND and empty BeginPaint/EndPaint must NOT flatten the surface to #f0f0f0.
	const hdc = await callWin32Api(kernel, 'user32.dll', 'GetDC', [hwnd]);
	assert.notEqual(hdc, 0);
	const erased = await callWin32Api(kernel, 'user32.dll', 'DefWindowProcW', [hwnd, WM_ERASEBKGND, hdc, 0]);
	assert.equal(erased, 1);
	await callWin32Api(kernel, 'user32.dll', 'ReleaseDC', [hwnd, hdc]);

	const psPtr = kernel.mem.heapAlloc(64, true);
	const paintHdc = await callWin32Api(kernel, 'user32.dll', 'BeginPaint', [hwnd, psPtr]);
	assert.notEqual(paintHdc, 0);
	await callWin32Api(kernel, 'user32.dll', 'EndPaint', [hwnd, psPtr]);

	const fbAfterErase = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fbAfterErase);
	const distinctAfterErase = countDistinctRgbColors(fbAfterErase.rgba);
	assert.ok(
		distinctAfterErase > 1,
		`expected more than one distinct color after late WM_ERASEBKGND, got ${distinctAfterErase}`,
	);
	assert.equal(distinctAfterErase, 4, 'all 4 presented colors must survive eglDestroySurface + WM_ERASEBKGND');

	// Verify post-expose surface recreation and second swap also lands in getWindowFramebuffer.
	const surf2 = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwnd, 0]);
	assert.notEqual(surf2, 0);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surf2, surf2, ctx]), EGL_TRUE);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [f32Bits(1), f32Bits(1), f32Bits(1), f32Bits(1)]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glEnable', [GL_SCISSOR_TEST]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glScissor', [16, 10, 20, 20]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(0xd8 / 255),
		f32Bits(0x43 / 255),
		f32Bits(0x15 / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glDisable', [GL_SCISSOR_TEST]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surf2]), EGL_TRUE);

	const fbAfterRecreate = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fbAfterRecreate);
	assert.equal(countDistinctRgbColors(fbAfterRecreate.rgba), 2);
	const cardPx = (15 * width + 20) * 4;
	assert.deepEqual(Array.from(fbAfterRecreate.rgba.slice(cardPx, cardPx + 4)), [0xd8, 0x43, 0x15, 0xff]);
});

test('studioStartPageResume does not skip flat #f0f0f0 surface and delivers post-transition WM_PAINT expose', async () => {
	const w = 1022;
	const h = 680;
	const flatBtnFace = new Uint8ClampedArray(w * h * 4);
	for (let i = 0; i < flatBtnFace.length; i += 4) {
		flatBtnFace[i] = 0xf0;
		flatBtnFace[i + 1] = 0xf0;
		flatBtnFace[i + 2] = 0xf0;
		flatBtnFace[i + 3] = 0xff;
	}

	const flatMetrics = measureStartPageSurface({ width: w, height: h, rgba: flatBtnFace }, ROBLOX_START_PAGE_ALT_HWND);
	assert.ok(flatMetrics);
	assert.equal(flatMetrics.cardGridRegion.distinctColors, 1);
	assert.ok(flatMetrics.lowerNw > 15_000, 'flat #f0f0f0 has lowerNw > 15000');
	assert.equal(
		isStartPageSurfacePainted(flatMetrics),
		false,
		'flat single-color #f0f0f0 surface must never be classified as already painted',
	);

	const windows = new Map([
		[0x10024, { hwnd: 0x10024, parentHwnd: 0, visible: true, width: 1024, height: 708, className: 'Qt5159QWindowIcon' }],
		[
			ROBLOX_START_PAGE_ALT_HWND,
			{
				hwnd: ROBLOX_START_PAGE_ALT_HWND,
				parentHwnd: 0x1005c,
				visible: true,
				width: w,
				height: h,
				className: 'Qt5159QWindowIcon',
				lastFramebufferSource: 'present',
				needsPaint: false,
				hasUpdateRegion: false,
				dirty: false,
			},
		],
	]);
	const calls = [];
	const kernel = {
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 100 },
		mem: { u8: new Uint8Array(64), byteLength: 64, readU32: () => 0 },
		win32: { exited: false, waitingForMessage: true, messageQueue: [], windows },
		getWindowFramebuffer: (hwnd) =>
			hwnd === ROBLOX_START_PAGE_ALT_HWND ? { width: w, height: h, rgba: flatBtnFace } : null,
		invokeGuestThiscall: async (va, thisPtr) => {
			calls.push({ va, thisPtr });
			return { retVal: 0, returnedNormally: true, instructions: 500, espDelta: 0 };
		},
	};

	const ctrl = createStudioStartPageResumeController({
		kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: () => 1,
	});

	// 1. Before showNativeStartPageWidgets, triggerNow must NOT call showStartPage()
	// even when the surface is flat #f0f0f0 (1 distinct color).
	const qvWin = windows.get(ROBLOX_START_PAGE_ALT_HWND);
	const stBeforeSignal = await ctrl.triggerNow(false);
	assert.equal(stBeforeSignal.status, 'waiting');
	assert.equal(stBeforeSignal.isStartPageShown, false);
	assert.equal(calls.length, 0, 'must not call showStartPage() before showNativeStartPageWidgets');
	const stForceBeforeSignal = await ctrl.triggerNow(true);
	assert.equal(stForceBeforeSignal.status, 'waiting');
	assert.equal(calls.length, 0, 'force=true must still wait for showNativeStartPageWidgets');

	// 2. Observing showNativeStartPageWidgets immediately delivers a WM_PAINT expose to 0x10078.
	ctrl.onGuestLog('2026-12-24T11:50:00.000Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	assert.equal(qvWin.needsPaint, true);
	assert.equal(qvWin.hasUpdateRegion, true);
	assert.equal(qvWin.dirty, true);

	// 3. Clear flags and run triggerNow(false): must NOT skip flat #f0f0f0 as already painted,
	// and must call showStartPage() exactly once.
	qvWin.needsPaint = false;
	qvWin.hasUpdateRegion = false;
	qvWin.dirty = false;
	const st = await ctrl.triggerNow(false);
	assert.equal(st.status, 'triggered');
	assert.equal(st.isStartPageShown, true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].va, ROBLOX_SHOW_START_PAGE_VA);
	assert.equal(calls[0].thisPtr, ROBLOX_START_PAGE_QML_CONTROLLER_THIS);
	assert.equal(qvWin.needsPaint, true);
	assert.equal(qvWin.hasUpdateRegion, true);
	assert.equal(qvWin.dirty, true);

	// 4. A second triggerNow (even with force=true) must NEVER call showStartPage() again,
	// while still requesting a WM_PAINT expose if the surface remains unpainted.
	qvWin.needsPaint = false;
	await ctrl.triggerNow(false);
	await ctrl.triggerNow(true);
	assert.equal(calls.length, 1, 'showStartPage() must never be called more than once');
	assert.equal(qvWin.needsPaint, true, 'subsequent triggerNow on unpainted surface only requests expose');
	ctrl.stop();

	// 5. Readiness check rejects zero/uninitialized QObject fields when full guest RAM is mapped.
	const uninitMem = {
		byteLength: ROBLOX_START_PAGE_QML_CONTROLLER_THIS + 16,
		readU32: () => 0,
	};
	assert.equal(isStartPageControllerLive(uninitMem), false);
	const liveMem = {
		byteLength: ROBLOX_START_PAGE_QML_CONTROLLER_THIS + 16,
		readU32: (addr) => (addr === ROBLOX_START_PAGE_QML_CONTROLLER_THIS ? 0x0410_2200 : 0x1234_0000),
	};
	assert.equal(isStartPageControllerLive(liveMem), true);

	// 6. Multi-color card grid surface IS recognized as painted.
	const paintedRgba = new Uint8ClampedArray(w * h * 4);
	paintedRgba.fill(0xff);
	for (let y = 280; y < 520; y++) {
		for (let x = 260; x < 760; x++) {
			const i = (y * w + x) * 4;
			const band = ((x - 260) >> 5) & 0x0f;
			paintedRgba[i] = (band * 15) & 0xff;
			paintedRgba[i + 1] = ((band * 23 + 40) & 0xff);
			paintedRgba[i + 2] = ((band * 31 + 80) & 0xff);
			paintedRgba[i + 3] = 0xff;
		}
	}
	const paintedMetrics = measureStartPageSurface({ width: w, height: h, rgba: paintedRgba }, ROBLOX_START_PAGE_ALT_HWND);
	assert.equal(isStartPageSurfacePainted(paintedMetrics), true);

	// 4. Direct helper requestStartPageExpose targets 0x10078, sets paint flags, and invokes onWake().
	qvWin.needsPaint = false;
	let wakeCalls = 0;
	kernel.win32.waitingForMessage = true;
	kernel.win32.onWake = () => {
		wakeCalls++;
	};
	assert.equal(requestStartPageExpose(kernel), ROBLOX_START_PAGE_ALT_HWND);
	assert.equal(qvWin.needsPaint, true);
	assert.equal(qvWin.hasUpdateRegion, true);
	assert.equal(qvWin.dirty, true);
	assert.equal(wakeCalls, 1);
});

test('isGuiThreadIdleAtMsgWait counts only GUI mainTid (0x4b4) messages and ignores other threads', () => {
	const windows = new Map([
		[0x10024, { hwnd: 0x10024, parentHwnd: 0, ownerTid: ROBLOX_GUI_DEFAULT_MAIN_TID, visible: true }],
		[0x10099, { hwnd: 0x10099, parentHwnd: 0, ownerTid: 0x53c, visible: false }],
	]);
	const makeKernel = (messageQueue) => ({
		cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 1 },
		mem: { byteLength: 64, readU32: () => 0 },
		threads: { mainTid: ROBLOX_GUI_DEFAULT_MAIN_TID },
		win32: {
			exited: false,
			waitingForMessage: true,
			messageQueue,
			windows,
		},
		getWindowFramebuffer: () => null,
		invokeGuestThiscall: async () => ({ retVal: 0, returnedNormally: true, instructions: 1, espDelta: 0 }),
	});

	// 11 messages belonging to non-GUI worker threads (targetTid !== 0x4b4 or ownerTid === 0x53c).
	const otherThreadMsgs = [
		...new Array(8).fill({ hwnd: 0, targetTid: 0x53c, message: 0x0400 }),
		...new Array(3).fill({ hwnd: 0x10099, targetTid: 0, message: 0x0401 }),
	];
	const idleKernel = makeKernel(otherThreadMsgs);
	assert.equal(countGuiThreadQueuedMessages(idleKernel), 0);
	assert.equal(isGuiThreadIdleAtMsgWait(idleKernel), true);

	// A message targeting mainTid directly blocks idle.
	const directGuiKernel = makeKernel([
		...otherThreadMsgs,
		{ hwnd: 0, targetTid: ROBLOX_GUI_DEFAULT_MAIN_TID, message: 0x0402 },
	]);
	assert.equal(countGuiThreadQueuedMessages(directGuiKernel), 1);
	assert.equal(isGuiThreadIdleAtMsgWait(directGuiKernel), false);

	// A message with targetTid=0 targeting a window owned by mainTid blocks idle.
	const hwndGuiKernel = makeKernel([
		...otherThreadMsgs,
		{ hwnd: 0x10024, targetTid: 0, message: 0x000f },
	]);
	assert.equal(countGuiThreadQueuedMessages(hwndGuiKernel), 1);
	assert.equal(isGuiThreadIdleAtMsgWait(hwndGuiKernel), false);
});

test('pollTick fires immediately when non-GUI messages inflate global qLen, and bounded fallback fires on stuck GUI message', async () => {
	const w = 1022;
	const h = 680;
	const flatBtnFace = new Uint8ClampedArray(w * h * 4);
	for (let i = 0; i < flatBtnFace.length; i += 4) {
		flatBtnFace[i] = 0xf0;
		flatBtnFace[i + 1] = 0xf0;
		flatBtnFace[i + 2] = 0xf0;
		flatBtnFace[i + 3] = 0xff;
	}
	const memBuf = new Uint8Array(1024);
	const writeUtf16 = (off, s) => {
		for (let i = 0; i < s.length; i++) {
			const c = s.charCodeAt(i);
			memBuf[off + i * 2] = c & 0xff;
			memBuf[off + i * 2 + 1] = (c >> 8) & 0xff;
		}
	};
	writeUtf16(32, 'Baseplate');
	writeUtf16(128, 'Classic Baseplate');

	const makeEnv = (messageQueue, waitingForMessage) => {
		const windows = new Map([
			[0x10024, { hwnd: 0x10024, parentHwnd: 0, ownerTid: ROBLOX_GUI_DEFAULT_MAIN_TID, visible: true, width: 1024, height: 708, className: 'Qt5159QWindowIcon' }],
			[
				ROBLOX_START_PAGE_ALT_HWND,
				{
					hwnd: ROBLOX_START_PAGE_ALT_HWND,
					parentHwnd: 0x1005c,
					ownerTid: ROBLOX_GUI_DEFAULT_MAIN_TID,
					visible: true,
					width: w,
					height: h,
					className: 'Qt5159QWindowIcon',
					lastFramebufferSource: 'present',
					needsPaint: false,
					hasUpdateRegion: false,
					dirty: false,
				},
			],
		]);
		const calls = [];
		let wakeCalls = 0;
		const kernel = {
			cpu: { eip: ROBLOX_GUI_IDLE_EIP, instructionCount: 5_000_000_000 },
			mem: { u8: memBuf, byteLength: memBuf.byteLength, readU32: () => 0 },
			threads: { mainTid: ROBLOX_GUI_DEFAULT_MAIN_TID },
			win32: {
				exited: false,
				waitingForMessage,
				messageQueue,
				windows,
				onWake: () => {
					wakeCalls++;
				},
			},
			getWindowFramebuffer: (hwnd) =>
				hwnd === ROBLOX_START_PAGE_ALT_HWND ? { width: w, height: h, rgba: flatBtnFace } : null,
			invokeGuestThiscall: async (va, thisPtr) => {
				calls.push({ va, thisPtr });
				return { retVal: 0, returnedNormally: true, instructions: 1000, espDelta: 0 };
			},
		};
		return { kernel, windows, calls, getWakeCalls: () => wakeCalls };
	};

	// Case 1: 11 messages for other TIDs -> GUI thread 0x4b4 is idle immediately.
	const env1 = makeEnv(new Array(11).fill({ hwnd: 0, targetTid: 0x53c, message: 0x0400 }), true);
	const ctrl1 = createStudioStartPageResumeController({
		kernel: env1.kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: () => 80,
		pollIntervalMs: 15,
	});
	ctrl1.onGuestLog('2026-12-24T14:00:00.000Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	ctrl1.start();
	await new Promise((r) => setTimeout(r, 80));
	ctrl1.stop();

	assert.equal(env1.calls.length, 1, 'pollTick must fire showStartPage() when only non-GUI messages are queued');
	assert.equal(env1.calls[0].va, ROBLOX_SHOW_START_PAGE_VA);
	assert.equal(env1.calls[0].thisPtr, ROBLOX_START_PAGE_QML_CONTROLLER_THIS);
	assert.equal(ctrl1.getState().status, 'triggered');
	assert.equal(env1.windows.get(ROBLOX_START_PAGE_ALT_HWND).needsPaint, true);
	assert.ok(env1.getWakeCalls() >= 1, 'requestStartPageExpose must invoke win32.onWake()');

	// Case 2: Stuck GUI message (targetTid === 0x4b4) while parked at MsgWait -> bounded fallback fires after N ticks.
	const env2 = makeEnv([{ hwnd: 0x10024, targetTid: ROBLOX_GUI_DEFAULT_MAIN_TID, message: 0x0400 }], true);
	const ctrl2 = createStudioStartPageResumeController({
		kernel: env2.kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: () => 80,
		pollIntervalMs: 15,
		boundedFallbackTicks: 3,
	});
	ctrl2.onGuestLog('2026-12-24T14:00:00.000Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	ctrl2.start();
	await new Promise((r) => setTimeout(r, 120));
	ctrl2.stop();

	assert.equal(env2.calls.length, 1, 'bounded fallback must fire showStartPage() after boundedFallbackTicks when parked');
	assert.equal(ctrl2.getState().status, 'triggered');

	// Case 2b: GUI thread actively running (waitingForMessage=false or non-MsgWait eip) must NEVER be hijacked.
	const env2b = makeEnv([{ hwnd: 0x10024, targetTid: ROBLOX_GUI_DEFAULT_MAIN_TID, message: 0x0400 }], false);
	const ctrl2b = createStudioStartPageResumeController({
		kernel: env2b.kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: () => 80,
		pollIntervalMs: 15,
		boundedFallbackTicks: 2,
		modelPollTimeoutMs: 10,
	});
	ctrl2b.onGuestLog('2026-12-24T14:00:00.000Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	ctrl2b.start();
	await new Promise((r) => setTimeout(r, 120));
	// Also test waitingForMessage=true with a non-MsgWait EIP (mid-execution).
	env2b.kernel.win32.waitingForMessage = true;
	env2b.kernel.cpu.eip = 0xf10004ac;
	await new Promise((r) => setTimeout(r, 80));
	ctrl2b.stop();
	assert.equal(env2b.calls.length, 0, 'pollTick must NEVER hijack a non-parked GUI thread via invokeGuestThiscall');

	// Case 3: "Cannot show start page. It isn't initialized." releases the latch for a bounded retry.
	const env3 = makeEnv([], true);
	const ctrl3 = createStudioStartPageResumeController({
		kernel: env3.kernel,
		prebakedAuthenticated: false,
		getFramebufferUpdates: () => 80,
		pollIntervalMs: 15,
		retryCooldownMs: 25,
		maxRetryAttempts: 2,
	});
	ctrl3.onGuestLog('2026-12-24T14:00:00.000Z [FLog::RobloxMainWindow] RobloxMainWindow::showNativeStartPageWidgets');
	ctrl3.start();
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(env3.calls.length, 1, 'first trigger fires normally');

	// Guest QML logs bailout because onStartPageModelsInitialized has not finished yet.
	ctrl3.onGuestLog("Cannot show start page. It isn't initialized.");
	await new Promise((r) => setTimeout(r, 90));
	assert.equal(env3.calls.length, 2, 'latch must release on QML not-initialized log and fire retry');

	// Another bailout after maxRetryAttempts=2 must NOT trigger a 3rd call.
	ctrl3.onGuestLog("Cannot show start page. It isn't initialized.");
	await new Promise((r) => setTimeout(r, 80));
	ctrl3.stop();
	assert.equal(env3.calls.length, 2, 'retry count must stay bounded by maxRetryAttempts');
});

test('roblox-studio app manifest configures QT_OPENGL=angle and QSG_RENDER_LOOP=threaded', () => {
	const appsPath = path.resolve(process.cwd(), 'src/dom/apps.ts');
	const src = fs.readFileSync(appsPath, 'utf8');
	const studioIdx = src.indexOf("id: 'roblox-studio'");
	assert.ok(studioIdx >= 0, 'expected roblox-studio entry in src/dom/apps.ts');
	const nextAppIdx = src.indexOf("id: 'roblox-player'", studioIdx);
	const studioBlock = src.slice(studioIdx, nextAppIdx > studioIdx ? nextAppIdx : studioIdx + 4000);
	assert.match(studioBlock, /QT_OPENGL:\s*['"]angle['"]/);
	assert.match(studioBlock, /QSG_RENDER_LOOP:\s*['"]threaded['"]/);
});
