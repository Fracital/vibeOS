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

const { X86Cpu } = await import('./cpu.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const {
	Win3dEngine,
	EGL_TRUE,
	EGL_FALSE,
	EGL_SUCCESS,
	EGL_BAD_SURFACE,
	EGL_DRAW,
	EGL_READ,
	GL_COLOR_BUFFER_BIT,
} = await import('./win3d.ts');

function f32Bits(v) {
	const buf = new ArrayBuffer(4);
	new DataView(buf).setFloat32(0, v, true);
	return new DataView(buf).getUint32(0, true);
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

test('Win3dEngine isolates distinct EGL contexts, surfaces, swaps, and errors across two guest TIDs', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const presented = [];
	const tidA = 0x4b4;
	const tidB = 0x4e0;
	let currentTid = tidA;

	const engine = new Win3dEngine(imports, {
		defaultWidth: 8,
		defaultHeight: 8,
		onPresent: (f) => presented.push(f),
		getCurrentTid: () => currentTid,
	});

	const callStdcall = (dll, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(engine.dispatch(dll, fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	const dpy = callStdcall('libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callStdcall('libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = mem.heapAlloc(4, true);
	const numCfg = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = mem.readU32(cfgOut);

	const hwndA = 0x10074;
	const hwndB = 0x10078;
	const surfA = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwndA, 0]);
	const surfB = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwndB, 0]);
	const ctxA = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	const ctxB = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.notEqual(ctxA, ctxB);
	assert.notEqual(surfA, surfB);

	// Thread A makes (surfA, ctxA) current.
	currentTid = tidA;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surfA, surfA, ctxA]), EGL_TRUE);

	// Thread B makes a different context and surface (surfB, ctxB) current.
	currentTid = tidB;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surfB, surfB, ctxB]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentContext', []), ctxB);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentSurface', [EGL_DRAW]), surfB);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentSurface', [EGL_READ]), surfB);

	// Thread A's binding is still ctxA / surfA.
	currentTid = tidA;
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentContext', []), ctxA);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentSurface', [EGL_DRAW]), surfA);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentSurface', [EGL_READ]), surfA);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentDisplay', []), dpy);

	// Thread B draws green and swaps: targets surfB / hwndB.
	currentTid = tidB;
	callStdcall('libGLESv2.dll', 'glClearColor', [f32Bits(0), f32Bits(1), f32Bits(0), f32Bits(1)]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surfB]), EGL_TRUE);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].surface, surfB);
	assert.equal(presented[0].hwnd, hwndB);
	assert.deepEqual(Array.from(presented[0].rgba.slice(0, 4)), [0, 255, 0, 255]);

	// Fallback swap with surface=0 on Thread B still resolves Thread B's drawSurface (surfB).
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, 0]), EGL_TRUE);
	assert.equal(presented.length, 2);
	assert.equal(presented[1].surface, surfB);
	assert.equal(presented[1].hwnd, hwndB);

	// Thread A draws red and swaps: targets surfA / hwndA without affecting surfB.
	currentTid = tidA;
	callStdcall('libGLESv2.dll', 'glClearColor', [f32Bits(1), f32Bits(0), f32Bits(0), f32Bits(1)]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surfA]), EGL_TRUE);
	assert.equal(presented.length, 3);
	assert.equal(presented[2].surface, surfA);
	assert.equal(presented[2].hwnd, hwndA);
	assert.deepEqual(Array.from(presented[2].rgba.slice(0, 4)), [255, 0, 0, 255]);

	// Per-thread eglGetError isolation: error on Thread A is not cleared by Thread B's EGL call.
	currentTid = tidA;
	assert.equal(callStdcall('libEGL.dll', 'eglQuerySurface', [dpy, 0xdead_beef, 0x3057, 0]), EGL_FALSE);
	currentTid = tidB;
	assert.equal(callStdcall('libEGL.dll', 'eglSwapInterval', [dpy, 1]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
	currentTid = tidA;
	assert.equal(callStdcall('libEGL.dll', 'eglGetError', []), EGL_BAD_SURFACE);

	const stats = engine.getEglStats();
	assert.deepEqual(stats.eglMakeCurrentTids, [tidA, tidB]);
	assert.deepEqual(stats.eglSwapBuffersHwnds, [hwndB, hwndA]);
});

test('X86HleKernel wires Win3dEngine per-TID state to ThreadManager across two guest threads', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});

	const clsPtr = kernel.mem.allocStaticStringW('Qt5159QWindowIcon');
	const titlePtr = kernel.mem.allocStaticStringW('RobloxStudio');
	const hwndA = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, 0x10cf_0000, 0, 0, 8, 8, 0, 0, 0, 0,
	]);
	const hwndB = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, 0x10cf_0000, 0, 0, 8, 8, 0, 0, 0, 0,
	]);

	const initialFbA = kernel.getWindowFramebuffer(hwndA);
	assert.ok(initialFbA);
	const initialPxA = Array.from(initialFbA.rgba.slice(0, 4));

	const tidA = kernel.win32.threads.getCurrentTid();
	const createdB = kernel.win32.threads.createThread(0x0040_1000, 0, 0, true);
	const tidB = createdB.tid;
	assert.notEqual(tidA, tidB);

	const dpy = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = kernel.mem.heapAlloc(4, true);
	const numCfg = kernel.mem.heapAlloc(4, true);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = kernel.mem.readU32(cfgOut);

	const surfA = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwndA, 0]);
	const surfB = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwndB, 0]);
	const ctxA = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	const ctxB = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);

	// Thread A binds (surfA, ctxA).
	kernel.win32.threads.setCurrentTid(tidA);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surfA, surfA, ctxA]), EGL_TRUE);

	// Thread B binds (surfB, ctxB), clears to blue, and swaps.
	kernel.win32.threads.setCurrentTid(tidB);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surfB, surfB, ctxB]), EGL_TRUE);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [f32Bits(0), f32Bits(0), f32Bits(1), f32Bits(1)]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surfB]), EGL_TRUE);

	// Thread A's binding is preserved, and hwndB got Thread B's blue frame while hwndA stayed #f0f0f0.
	kernel.win32.threads.setCurrentTid(tidA);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetCurrentContext', []), ctxA);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetCurrentSurface', [EGL_DRAW]), surfA);

	const fbB = kernel.getWindowFramebuffer(hwndB);
	const fbA = kernel.getWindowFramebuffer(hwndA);
	assert.ok(fbA && fbB);
	assert.deepEqual(Array.from(fbB.rgba.slice(0, 4)), [0, 0, 255, 255]);
	assert.deepEqual(Array.from(fbA.rgba.slice(0, 4)), initialPxA);

	const stats = kernel.win32.libernt.win3d.getEglStats();
	assert.deepEqual(stats.eglMakeCurrentTids, [tidA, tidB]);
});
