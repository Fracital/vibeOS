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
const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');

function f32Bits(v) {
	const buf = new ArrayBuffer(4);
	new DataView(buf).setFloat32(0, v, true);
	return new DataView(buf).getUint32(0, true);
}

class FakeClassList {
	constructor(el) {
		this.el = el;
		this.set = new Set();
	}
	syncFromString(str) {
		this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
	}
	syncToString() {
		this.el._className = [...this.set].join(' ');
	}
	add(...names) {
		for (const n of names) if (n) this.set.add(n);
		this.syncToString();
	}
	remove(...names) {
		for (const n of names) this.set.delete(n);
		this.syncToString();
	}
	contains(name) {
		return this.set.has(name);
	}
	toggle(name, force) {
		if (force === undefined) {
			if (this.set.has(name)) {
				this.set.delete(name);
				this.syncToString();
				return false;
			}
			this.set.add(name);
			this.syncToString();
			return true;
		}
		if (force) this.set.add(name);
		else this.set.delete(name);
		this.syncToString();
		return Boolean(force);
	}
}

class FakeCanvasContext2D {
	constructor(canvas) {
		this.canvas = canvas;
		this.lastPutData = null;
		this.putCalls = 0;
	}
	createImageData(w, h) {
		return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
	}
	putImageData(imageData) {
		this.putCalls += 1;
		this.lastPutData = new Uint8ClampedArray(imageData.data);
	}
	drawImage() {}
	clearRect() {}
	fillRect() {}
}

class FakeElement {
	constructor(doc, tagName) {
		this.ownerDocument = doc;
		this.tagName = tagName.toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.style = {
			getPropertyValue(k) {
				return this[k] ?? '';
			},
			setProperty(k, v) {
				this[k] = String(v);
			},
		};
		this.dataset = {};
		this._className = '';
		this.classList = new FakeClassList(this);
		this.listeners = new Map();
		this.attributes = new Map();
		this.textContent = '';
		this.tabIndex = 0;
		this.width = 0;
		this.height = 0;
		this._ctx = null;
	}
	get className() {
		return this._className;
	}
	set className(val) {
		this._className = String(val || '');
		this.classList.syncFromString(this._className);
	}
	getContext(kind) {
		if (kind !== '2d') return null;
		if (!this._ctx) this._ctx = new FakeCanvasContext2D(this);
		return this._ctx;
	}
	appendChild(child) {
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) this.appendChild(n);
	}
	insertBefore(child, ref) {
		if (child.parentNode) child.remove();
		const idx = ref ? this.children.indexOf(ref) : -1;
		child.parentNode = this;
		if (idx >= 0) this.children.splice(idx, 0, child);
		else this.children.push(child);
		return child;
	}
	remove() {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, new Set());
		this.listeners.get(type).add(fn);
	}
	removeEventListener(type, fn) {
		this.listeners.get(type)?.delete(fn);
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
	}
	getAttribute(k) {
		return this.attributes.get(k) ?? null;
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	focus() {}
	contains(node) {
		if (node === this) return true;
		for (const c of this.children) {
			if (c.contains && c.contains(node)) return true;
		}
		return false;
	}
	closest() {
		return null;
	}
	querySelector() {
		return null;
	}
	querySelectorAll() {
		return [];
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: this.width || 320, height: this.height || 240, right: this.width || 320, bottom: this.height || 240 };
	}
}

class FakeDocument {
	constructor() {
		this.head = new FakeElement(this, 'head');
		this.body = new FakeElement(this, 'body');
		this.defaultView = null;
		this.hidden = false;
	}
	createElement(tag) {
		return new FakeElement(this, tag);
	}
	createTextNode(text) {
		const el = new FakeElement(this, '#text');
		el.textContent = text;
		return el;
	}
	addEventListener() {}
	removeEventListener() {}
	getElementById() {
		return null;
	}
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

test('EGL present updates guest window GDI backing store so getWindowFramebuffer returns presented pixels', async () => {
	const ntKernel = new NtKernel();
	const updates = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				updates.push({ hwnd, width, height, firstPixel: Array.from(rgba.slice(0, 4)) });
			},
		},
	});

	const hwnd = await createChildQtWindow(kernel, 16, 12);
	const initialFb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(initialFb);
	assert.equal(initialFb.width, 16);
	assert.equal(initialFb.height, 12);
	// Initial GDI brush fill is COLOR_BTNFACE (#f0f0f0) on win10 profile.
	assert.deepEqual(Array.from(initialFb.rgba.slice(0, 4)), [0xf0, 0xf0, 0xf0, 0xff]);

	const EGL_TRUE = 1;
	const GL_COLOR_BUFFER_BIT = 0x0000_4000;
	const dpy = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = kernel.mem.heapAlloc(4, true);
	const numCfg = kernel.mem.heapAlloc(4, true);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = kernel.mem.readU32(cfgOut);
	const surf = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwnd, 0]);
	const ctx = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);

	// Clear to teal-blue (R=16, G=128, B=240, A=255) and present via eglSwapBuffers.
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(16 / 255),
		f32Bits(128 / 255),
		f32Bits(240 / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);

	assert.equal(updates.length >= 1, true);
	const fbAfter = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fbAfter);
	assert.deepEqual(Array.from(fbAfter.rgba.slice(0, 4)), [16, 128, 240, 255]);
	const lastPx = (fbAfter.width * fbAfter.height - 1) * 4;
	assert.deepEqual(Array.from(fbAfter.rgba.slice(lastPx, lastPx + 4)), [16, 128, 240, 255]);
	const win = kernel.win32.getWindow(hwnd);
	assert.ok(win);
	assert.equal(win.framebuffer, win.surface.rgba);
	assert.equal(win.lastFramebufferSource, 'present');
});

test('EGL present clips safely when presented frame size differs from window surface size', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});
	const hwnd = await createChildQtWindow(kernel, 8, 6);
	// Present a smaller 4x3 frame directly through the Win32GraphicsEngine onPresent path.
	const src = new Uint8Array(4 * 3 * 4);
	for (let i = 0; i < src.length; i += 4) {
		src[i] = 0x22;
		src[i + 1] = 0x88;
		src[i + 2] = 0xcc;
		src[i + 3] = 0xff;
	}
	kernel.win32.graphics['emitPresent']({
		api: 'egl',
		hwnd,
		surface: 1,
		width: 4,
		height: 3,
		rgba: src,
	});

	const fb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fb);
	assert.equal(fb.width, 8);
	assert.equal(fb.height, 6);
	// Inside the 4x3 clipped intersection: presented pixel.
	assert.deepEqual(Array.from(fb.rgba.slice(0, 4)), [0x22, 0x88, 0xcc, 0xff]);
	const insideOff = (2 * 8 + 3) * 4;
	assert.deepEqual(Array.from(fb.rgba.slice(insideOff, insideOff + 4)), [0x22, 0x88, 0xcc, 0xff]);
	// Outside the 4x3 intersection: untouched initial brush color (#f0f0f0).
	const outsideOff = (4 * 8 + 5) * 4;
	assert.deepEqual(Array.from(fb.rgba.slice(outsideOff, outsideOff + 4)), [0xf0, 0xf0, 0xf0, 0xff]);
});

test('Win32HtmlRenderer resize and cache-miss refill do not overwrite an EGL-presented frame with the flat GDI surface', () => {
	const doc = new FakeDocument();
	const stage = doc.createElement('div');
	const renderer = new Win32HtmlRenderer(stage, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
	});

	const hwnd = 0x10078;
	const gdiRgba = new Uint8ClampedArray(20 * 10 * 4);
	for (let i = 0; i < gdiRgba.length; i += 4) {
		gdiRgba[i] = 0xf0;
		gdiRgba[i + 1] = 0xf0;
		gdiRgba[i + 2] = 0xf0;
		gdiRgba[i + 3] = 0xff;
	}
	const presentedRgba = new Uint8ClampedArray(10 * 10 * 4);
	for (let i = 0; i < presentedRgba.length; i += 4) {
		presentedRgba[i] = 0x12;
		presentedRgba[i + 1] = 0x99;
		presentedRgba[i + 2] = 0xee;
		presentedRgba[i + 3] = 0xff;
	}

	let gdiCalls = 0;
	const mockWin = {
		hwnd,
		width: 20,
		height: 10,
		framebuffer: gdiRgba,
		lastFramebufferSource: 'present',
	};
	const mockKernel = {
		win32: {
			getWindow: (h) => (h === hwnd ? mockWin : undefined),
			getAllWindows: () => [],
			setHostCursorTarget: () => {},
			getMouseInputState: () => ({ windowOrigins: [] }),
			libernt: {
				win3d: {
					getWindowFramebuffer: (h) =>
						h === hwnd
							? {
									width: 10,
									height: 10,
									rgba: new Uint8Array(presentedRgba.buffer),
								}
							: undefined,
				},
			},
		},
		getWindowTreeSnapshot: () => ({ windows: [] }),
		getWindowFramebuffer: (h) => {
			if (h === hwnd) {
				gdiCalls += 1;
				return { width: 20, height: 10, rgba: gdiRgba };
			}
			return null;
		},
	};

	renderer.attachToKernel(mockKernel);

	// 1. Present a 10x10 EGL frame into fbCache.
	renderer.updateFramebuffer(hwnd, 10, 10, presentedRgba, 'present');

	// 2. Resize window to 20x10 and re-render window tree: cached.width !== clientW must NOT
	// refill fbCache from the flat #f0f0f0 GDI backing store.
	const resizedTree = {
		windows: [
			{
				hwnd,
				parentHwnd: 0,
				className: 'Qt5159QWindowIcon',
				isStandardControl: false,
				text: 'Roblox Studio',
				x: 0,
				y: 0,
				width: 20,
				height: 10,
				rect: { left: 0, top: 0, right: 20, bottom: 10 },
				clientRect: { left: 0, top: 0, right: 20, bottom: 10 },
				clientWidth: 20,
				clientHeight: 10,
				style: 0x1000_0000,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				children: [],
			},
		],
	};
	renderer.renderWindowTree(resizedTree);
	assert.equal(gdiCalls, 0, 'resize refill must not pull flat GDI surface for a presented window');
	const cachedAfterResize = renderer['fbCache'].get(hwnd);
	assert.ok(cachedAfterResize);
	assert.equal(cachedAfterResize.fromPresent, true);
	assert.deepEqual(Array.from(cachedAfterResize.rgba.slice(0, 4)), [0x12, 0x99, 0xee, 0xff]);

	// 3. Cache-miss path: clear fbCache and re-render with a fresh tree snapshot; renderer
	// must pull the presented frame from libernt.win3d (not the flat #f0f0f0 GDI surface).
	renderer['fbCache'].clear();
	renderer.renderWindowTree({ windows: [{ ...resizedTree.windows[0] }] });
	assert.equal(gdiCalls, 0, 'cache-miss refill must not pull flat GDI surface for a presented window');
	const cachedAfterMiss = renderer['fbCache'].get(hwnd);
	assert.ok(cachedAfterMiss);
	assert.equal(cachedAfterMiss.fromPresent, true);
	assert.deepEqual(Array.from(cachedAfterMiss.rgba.slice(0, 4)), [0x12, 0x99, 0xee, 0xff]);

	renderer.destroy();
});

test('GDI flush (WM_ERASEBKGND + BeginPaint/EndPaint without GDI draws) on a presented EGL window does not clobber presented pixels', async () => {
	const ntKernel = new NtKernel();
	const updates = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				updates.push({ hwnd, width, height, firstPixel: Array.from(rgba.slice(0, 4)) });
			},
		},
	});

	const hwnd = await createChildQtWindow(kernel, 16, 12);
	const EGL_TRUE = 1;
	const GL_COLOR_BUFFER_BIT = 0x0000_4000;
	const dpy = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = kernel.mem.heapAlloc(4, true);
	const numCfg = kernel.mem.heapAlloc(4, true);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = kernel.mem.readU32(cfgOut);
	const surf = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwnd, 0]);
	const ctx = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);

	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(32 / 255),
		f32Bits(160 / 255),
		f32Bits(96 / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);

	const updatesAfterPresent = updates.length;
	const win = kernel.win32.getWindow(hwnd);
	assert.ok(win);
	assert.equal(win.lastFramebufferSource, 'present');

	// Trigger DefWindowProcW(WM_ERASEBKGND) + BeginPaint/EndPaint with no GDI draw calls.
	const hdc = await callWin32Api(kernel, 'user32.dll', 'GetDC', [hwnd]);
	await callWin32Api(kernel, 'user32.dll', 'DefWindowProcW', [hwnd, 0x0014 /* WM_ERASEBKGND */, hdc, 0]);
	win.dirty = true;
	win.surface.dirty = true;
	const psPtr = kernel.mem.heapAlloc(64, true);
	await callWin32Api(kernel, 'user32.dll', 'BeginPaint', [hwnd, psPtr]);
	await callWin32Api(kernel, 'user32.dll', 'EndPaint', [hwnd, psPtr]);
	await callWin32Api(kernel, 'user32.dll', 'ReleaseDC', [hwnd, hdc]);

	assert.equal(updates.length, updatesAfterPresent, 'empty GDI flush must not emit a GDI update over a live EGL present');
	assert.equal(win.lastFramebufferSource, 'present');
	const fb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fb);
	assert.deepEqual(Array.from(fb.rgba.slice(0, 4)), [32, 160, 96, 255]);
});

test('GDI flush on a window that was never presented still paints and emits framebuffer updates as before', async () => {
	const ntKernel = new NtKernel();
	const updates = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				updates.push({ hwnd, width, height, firstPixel: Array.from(rgba.slice(0, 4)) });
			},
		},
	});

	const hwnd = await createChildQtWindow(kernel, 16, 12);
	const updatesBefore = updates.length;
	const psPtr = kernel.mem.heapAlloc(64, true);
	const hdc = await callWin32Api(kernel, 'user32.dll', 'BeginPaint', [hwnd, psPtr]);
	const brush = await callWin32Api(kernel, 'gdi32.dll', 'CreateSolidBrush', [0x0033_6699]); // RGB(0x99, 0x66, 0x33)
	const rcPtr = kernel.mem.heapAlloc(16, true);
	kernel.mem.writeU32(rcPtr + 0, 0);
	kernel.mem.writeU32(rcPtr + 4, 0);
	kernel.mem.writeU32(rcPtr + 8, 16);
	kernel.mem.writeU32(rcPtr + 12, 12);
	await callWin32Api(kernel, 'user32.dll', 'FillRect', [hdc, rcPtr, brush]);
	await callWin32Api(kernel, 'user32.dll', 'EndPaint', [hwnd, psPtr]);

	assert.equal(updates.length > updatesBefore, true, 'GDI EndPaint must emit framebuffer update for non-EGL window');
	const win = kernel.win32.getWindow(hwnd);
	assert.equal(win.lastFramebufferSource, 'gdi');
	const fb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fb);
	assert.deepEqual(Array.from(fb.rgba.slice(0, 4)), [0x99, 0x66, 0x33, 0xff]);
});

test('WS_CHILD QQuickView created with WS_VISIBLE under a hidden parent receives WM_PAINT only after parent is shown', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});

	const clsPtr = kernel.mem.allocStaticStringW('Qt5159QWindowIcon');
	const titlePtr = kernel.mem.allocStaticStringW('RobloxStudio');
	// Parent created HIDDEN (no WS_VISIBLE).
	const parentHwnd = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0,
		clsPtr,
		titlePtr,
		0x00cf_0000, // WS_OVERLAPPEDWINDOW (hidden)
		0,
		0,
		800,
		600,
		0,
		0,
		0,
		0,
	]);
	// Intermediate container child created with WS_VISIBLE.
	const containerHwnd = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0,
		clsPtr,
		titlePtr,
		0x5600_0000, // WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN
		0,
		0,
		800,
		600,
		parentHwnd,
		0,
		0,
		0,
	]);
	// Nested QQuickView child created with WS_VISIBLE while top-level parent is still hidden.
	const qvHwnd = await callWin32Api(kernel, 'user32.dll', 'CreateWindowExW', [
		0,
		clsPtr,
		titlePtr,
		0x5600_0000, // WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN
		0,
		0,
		800,
		600,
		containerHwnd,
		0,
		0,
		0,
	]);
	const qvWin = kernel.win32.getWindow(qvHwnd);
	const parentWin = kernel.win32.getWindow(parentHwnd);
	assert.ok(qvWin && parentWin);
	// Write a minimal stdcall WndProc (xor eax, eax; ret 16) at 0x0040_2000 so ShowWindow's
	// WM_SHOWWINDOW/WM_SIZE callbacks return cleanly and WM_PAINT synthesis applies.
	const wndProcAddr = 0x0040_2000;
	kernel.mem.writeBytes(wndProcAddr, new Uint8Array([0x31, 0xc0, 0xc2, 0x10, 0x00]));
	parentWin.wndProc = wndProcAddr;
	qvWin.wndProc = wndProcAddr;
	qvWin.needsPaint = true;
	qvWin.hasUpdateRegion = true;

	// While parent is hidden, PeekMessageW for qvHwnd must NOT consume the early WM_PAINT.
	const msgPtr = kernel.mem.heapAlloc(32, true);
	const peekHidden = await callWin32Api(kernel, 'user32.dll', 'PeekMessageW', [
		msgPtr,
		qvHwnd,
		0x000f /* WM_PAINT */,
		0x000f /* WM_PAINT */,
		1 /* PM_REMOVE */,
	]);
	assert.equal(peekHidden, 0, 'hidden-ancestor WS_CHILD must not consume WM_PAINT before parent is shown');
	assert.equal(qvWin.needsPaint, true, 'needsPaint must remain set while parent is hidden');

	// Clear needsPaint to also verify ShowWindow(parent, SW_SHOW) propagates paint flags
	// down to nested generic WS_CHILD descendants.
	qvWin.needsPaint = false;
	qvWin.hasUpdateRegion = false;

	await callWin32Api(kernel, 'user32.dll', 'ShowWindow', [parentHwnd, 5 /* SW_SHOW */]);
	assert.equal(qvWin.needsPaint, true, 'ShowWindow must propagate needsPaint to nested WS_CHILD QQuickView');
	assert.equal(qvWin.hasUpdateRegion, true, 'ShowWindow must propagate hasUpdateRegion to nested WS_CHILD QQuickView');

	// Now that the ancestor chain is visible, PeekMessageW delivers WM_PAINT for qvHwnd.
	const peekShown = await callWin32Api(kernel, 'user32.dll', 'PeekMessageW', [
		msgPtr,
		qvHwnd,
		0x000f /* WM_PAINT */,
		0x000f /* WM_PAINT */,
		1 /* PM_REMOVE */,
	]);
	assert.equal(peekShown, 1, 'WS_CHILD QQuickView must receive WM_PAINT once parent is shown');
	assert.equal(kernel.mem.readU32(msgPtr + 0), qvHwnd);
	assert.equal(kernel.mem.readU32(msgPtr + 4), 0x000f /* WM_PAINT */);
});

test('main-thread INFINITE wait on a never-signaled handle parks without spinning, logs handle, and returns WAIT_TIMEOUT within deadline', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	kernel.win32.interactiveMode = true;
	kernel.win32.mainInfiniteWaitTimeoutMs = 80;
	// Register an active timer so the park condition (timers.size > 0) holds.
	const hwnd = await createChildQtWindow(kernel, 16, 12);
	await callWin32Api(kernel, 'user32.dll', 'SetTimer', [hwnd, 1, 1000, 0]);

	const evNamePtr = kernel.mem.allocStaticStringW('StudioTestNeverSignaledEvent');
	const hEvent = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, evNamePtr]);
	assert.notEqual(hEvent, 0);

	const wfsoThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObject').thunkAddr;
	const sp = 0x001f_f000;
	const retAddr = 0x0040_1234;
	const setupCall = () => {
		kernel.cpu.eip = wfsoThunk;
		kernel.cpu.regs[4] = sp;
		kernel.mem.writeU32(sp, retAddr);
		kernel.mem.writeU32(sp + 4, hEvent >>> 0);
		kernel.mem.writeU32(sp + 8, 0xffff_ffff); // INFINITE
	};

	const insnsBefore = kernel.cpu.instructionCount;
	setupCall();
	let parkedFrames = 0;
	const t0 = Date.now();
	while (Date.now() - t0 < 500) {
		kernel.win32.waitingForMessage = false;
		await kernel.win32.dispatch(kernel.cpu, wfsoThunk);
		if (kernel.win32.waitingForMessage) {
			parkedFrames += 1;
			assert.ok(kernel.win32.waitHandleCount >= 1, 'parked wait must set waitHandleCount >= 1');
			await new Promise((r) => setTimeout(r, 15));
			continue;
		}
		break;
	}
	const insnsSpent = kernel.cpu.instructionCount - insnsBefore;

	assert.ok(parkedFrames >= 1, `expected main thread to park before deadline, got parkedFrames=${parkedFrames}`);
	assert.equal(kernel.cpu.regs[0] >>> 0, 0x0000_0102, 'must return WAIT_TIMEOUT after bounded deadline');
	assert.equal(insnsSpent, 0, `expected 0 guest spin instructions during wait, got ${insnsSpent}`);
	assert.ok(
		stderrLines.some(
			(l) => l.includes('[win32-wait]') && l.includes('timeout') && l.toLowerCase().includes('studiotestneversignaledevent'),
		),
		`expected unsignaled handle log with event name, got: ${JSON.stringify(stderrLines)}`,
	);

	// Signal check: if SetEvent is called while parked, next check immediately returns WAIT_OBJECT_0.
	setupCall();
	kernel.win32.waitingForMessage = false;
	await kernel.win32.dispatch(kernel.cpu, wfsoThunk);
	assert.equal(kernel.win32.waitingForMessage, true, 'must park while event is unsignaled');
	await callWin32Api(kernel, 'kernel32.dll', 'SetEvent', [hEvent]);
	setupCall();
	kernel.win32.waitingForMessage = false;
	await kernel.win32.dispatch(kernel.cpu, wfsoThunk);
	assert.equal(kernel.win32.waitingForMessage, false);
	assert.equal(kernel.cpu.regs[0] >>> 0, 0, 'signaled event must immediately return WAIT_OBJECT_0');

	// Verify hasSuspendedGuiThread early-return path also sets waitHandleCount and times out cleanly.
	const hEvent2 = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	kernel.win32.hasSuspendedGuiThread = true;
	kernel.win32.waitHandleCount = 0;
	let suspendedParked = 0;
	const t1 = Date.now();
	while (Date.now() - t1 < 500) {
		kernel.cpu.eip = wfsoThunk;
		kernel.cpu.regs[4] = sp;
		kernel.mem.writeU32(sp, retAddr);
		kernel.mem.writeU32(sp + 4, hEvent2 >>> 0);
		kernel.mem.writeU32(sp + 8, 0xffff_ffff);
		kernel.win32.waitingForMessage = false;
		await kernel.win32.dispatch(kernel.cpu, wfsoThunk);
		if (kernel.win32.waitingForMessage) {
			suspendedParked += 1;
			assert.ok(kernel.win32.waitHandleCount >= 1, 'hasSuspendedGuiThread park must set waitHandleCount >= 1');
			await new Promise((r) => setTimeout(r, 15));
			continue;
		}
		break;
	}
	assert.ok(suspendedParked >= 1);
	assert.equal(kernel.cpu.regs[0] >>> 0, 0x0000_0102, 'hasSuspendedGuiThread path must not stall forever');
});

test('cooperative worker INFINITE wait never spuriously times out, finite wait honors dwMilliseconds, and SetEvent releases without ResetEvent', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	// Short main-thread safety timeout (50 ms): cooperative workers must IGNORE it.
	kernel.win32.mainInfiniteWaitTimeoutMs = 50;
	const evNamePtr = kernel.mem.allocStaticStringW('CoopWorkerIdleEvent');
	const hEvent = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, evNamePtr]);
	assert.notEqual(hEvent, 0);

	const workerTidOut = kernel.mem.heapAlloc(4, true);
	const workerProc = 0x0040_2200;
	kernel.mem.writeBytes(workerProc, new Uint8Array([0x31, 0xc0, 0xc2, 0x04, 0x00]));
	const hThread = await callWin32Api(kernel, 'kernel32.dll', 'CreateThread', [
		0,
		0,
		workerProc,
		0,
		0x0000_0004 /* CREATE_SUSPENDED */,
		workerTidOut,
	]);
	assert.notEqual(hThread, 0);
	const workerTid = kernel.mem.readU32(workerTidOut) >>> 0;
	assert.notEqual(workerTid, kernel.win32.threads.getCurrentTid());

	const wfsoThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObject').thunkAddr;
	const sp = 0x001f_e800;
	const retAddr = 0x0040_1234;
	const workerThread = kernel.win32.threads.getThreadByTid(workerTid);
	assert.ok(workerThread);
	const origTid = kernel.win32.threads.getCurrentTid();
	const runWorkerWfso = async (handle, timeoutMs) => {
		kernel.win32.inCooperativeThread = true;
		kernel.win32.yieldCooperativeThread = false;
		workerThread.running = true;
		kernel.win32.threads.setCurrentTid(workerTid);
		kernel.cpu.eip = wfsoThunk;
		kernel.cpu.regs[4] = sp;
		kernel.mem.writeU32(sp, retAddr);
		kernel.mem.writeU32(sp + 4, handle >>> 0);
		kernel.mem.writeU32(sp + 8, timeoutMs >>> 0);
		try {
			await kernel.win32.dispatch(kernel.cpu, wfsoThunk);
			return {
				yielded: kernel.win32.yieldCooperativeThread,
				ret: kernel.cpu.regs[0] >>> 0,
			};
		} finally {
			workerThread.running = false;
			kernel.win32.inCooperativeThread = false;
			kernel.win32.threads.setCurrentTid(origTid);
		}
	};

	// 1. INFINITE wait on a never-signaled event must set waitBlockedUntilMs = Infinity (no 100 ms clamp)
	// and stay parked well past mainInfiniteWaitTimeoutMs (50 ms).
	const insnsBefore = kernel.cpu.instructionCount;
	let yieldedCount = 0;
	const t0 = Date.now();
	while (Date.now() - t0 < 120) {
		const r = await runWorkerWfso(hEvent, 0xffff_ffff);
		assert.equal(r.yielded, true, 'cooperative worker INFINITE wait must never spuriously time out');
		assert.equal(
			workerThread.waitBlockedUntilMs,
			Number.POSITIVE_INFINITY,
			'INFINITE cooperative wait must pass dwMilliseconds un-clamped so waitBlockedUntilMs is Infinity',
		);
		yieldedCount += 1;
		await new Promise((res) => setTimeout(res, 15));
	}
	assert.ok(yieldedCount >= 4);
	assert.equal(kernel.cpu.instructionCount - insnsBefore, 0, 'zero spin during worker INFINITE wait');
	assert.equal(
		stderrLines.some((l) => l.includes('[win32-wait]') && l.includes(`tid=0x${workerTid.toString(16)}`)),
		false,
		'cooperative worker must never trigger main-thread safety-net timeout',
	);

	// 2. INFINITE wait is released ONLY by SetEvent -> WAIT_OBJECT_0 immediately, with zero ResetEvent calls.
	await callWin32Api(kernel, 'kernel32.dll', 'SetEvent', [hEvent]);
	assert.ok(
		stderrLines.some(
			(l) =>
				l.includes('[win32-event] SetEvent') &&
				l.includes('signaled=true') &&
				l.includes(`0x${workerTid.toString(16)}`),
		),
		`expected SetEvent diagnostic with parked worker TID, got: ${JSON.stringify(stderrLines)}`,
	);
	const rWoken = await runWorkerWfso(hEvent, 0xffff_ffff);
	assert.equal(rWoken.yielded, false, 'signaled event must resume worker immediately');
	assert.equal(rWoken.ret, 0, 'signaled event must return WAIT_OBJECT_0');
	assert.equal(
		stderrLines.some((l) => l.includes('[win32-event] ResetEvent')),
		false,
		'waking a cooperative worker via SetEvent must not trigger ResetEvent',
	);

	// 3. Finite dwMilliseconds wait (e.g. 55 ms) returns WAIT_TIMEOUT once at its own deadline without double-sleeping.
	const hFiniteEvent = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	let finiteTimeoutCount = 0;
	let finiteRet = -1;
	const tFin = Date.now();
	while (Date.now() - tFin < 300) {
		const r = await runWorkerWfso(hFiniteEvent, 55);
		if (r.yielded) {
			assert.ok(
				Number.isFinite(workerThread.waitBlockedUntilMs),
				'finite cooperative wait must set a finite waitBlockedUntilMs',
			);
			await new Promise((res) => setTimeout(res, 15));
			continue;
		}
		finiteRet = r.ret;
		if (r.ret === 0x0000_0102) finiteTimeoutCount += 1;
		break;
	}
	const finiteElapsed = Date.now() - tFin;
	assert.equal(finiteRet, 0x0000_0102, 'cooperative worker finite wait must return WAIT_TIMEOUT at its own dwMilliseconds');
	assert.equal(finiteTimeoutCount, 1, 'finite wait must observe WAIT_TIMEOUT exactly once');
	assert.ok(finiteElapsed >= 45 && finiteElapsed < 160, `finite 55 ms wait should expire near 55 ms, got ${finiteElapsed} ms`);

	// Verify ResetEvent diagnostic still logs when guest explicitly calls ResetEvent.
	await callWin32Api(kernel, 'kernel32.dll', 'ResetEvent', [hEvent]);
	assert.ok(
		stderrLines.some(
			(l) => l.includes('[win32-event] ResetEvent') && l.includes('kind=event') && l.includes('signaled=false'),
		),
		`expected ResetEvent diagnostic, got: ${JSON.stringify(stderrLines)}`,
	);
});

test('SetEvent arriving BEFORE WaitForSingleObjectEx is remembered and returns WAIT_OBJECT_0 immediately on both main and worker threads', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});
	kernel.win32.interactiveMode = true;

	// Create manual-reset event (unsignaled), then call SetEvent BEFORE any waiter enters WaitForSingleObjectEx.
	const hEvent = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	assert.notEqual(hEvent, 0);
	const setOk = await callWin32Api(kernel, 'kernel32.dll', 'SetEvent', [hEvent]);
	assert.equal(setOk, 1);

	// 1. Main thread enters WaitForSingleObjectEx(hEvent, INFINITE, FALSE) AFTER SetEvent: must return WAIT_OBJECT_0 immediately without parking.
	const wfsoExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr;
	const sp = 0x001f_f000;
	kernel.cpu.eip = wfsoExThunk;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, 0x0040_1234);
	kernel.mem.writeU32(sp + 4, hEvent >>> 0);
	kernel.mem.writeU32(sp + 8, 0xffff_ffff);
	kernel.mem.writeU32(sp + 12, 0);
	kernel.win32.waitingForMessage = false;
	await kernel.win32.dispatch(kernel.cpu, wfsoExThunk);
	assert.equal(kernel.win32.waitingForMessage, false, 'pre-signaled manual-reset event must not park main thread');
	assert.equal(kernel.cpu.regs[0] >>> 0, 0, 'pre-signaled manual-reset event must return WAIT_OBJECT_0 immediately');

	// 2. Cooperative worker thread also enters WaitForSingleObjectEx on the same manual-reset event: must return WAIT_OBJECT_0 immediately without yielding.
	const workerTidOut = kernel.mem.heapAlloc(4, true);
	const workerProc = 0x0040_2300;
	kernel.mem.writeBytes(workerProc, new Uint8Array([0x31, 0xc0, 0xc2, 0x04, 0x00]));
	await callWin32Api(kernel, 'kernel32.dll', 'CreateThread', [0, 0, workerProc, 0, 4, workerTidOut]);
	const workerTid = kernel.mem.readU32(workerTidOut) >>> 0;
	const workerThread = kernel.win32.threads.getThreadByTid(workerTid);
	assert.ok(workerThread);
	const origTid = kernel.win32.threads.getCurrentTid();
	kernel.win32.inCooperativeThread = true;
	kernel.win32.yieldCooperativeThread = false;
	workerThread.running = true;
	kernel.win32.threads.setCurrentTid(workerTid);
	kernel.cpu.eip = wfsoExThunk;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, 0x0040_1234);
	kernel.mem.writeU32(sp + 4, hEvent >>> 0);
	kernel.mem.writeU32(sp + 8, 0xffff_ffff);
	kernel.mem.writeU32(sp + 12, 0);
	try {
		await kernel.win32.dispatch(kernel.cpu, wfsoExThunk);
		assert.equal(kernel.win32.yieldCooperativeThread, false, 'pre-signaled event must not yield worker');
		assert.equal(kernel.cpu.regs[0] >>> 0, 0, 'pre-signaled event must return WAIT_OBJECT_0 to worker immediately');
	} finally {
		workerThread.running = false;
		kernel.win32.inCooperativeThread = false;
		kernel.win32.threads.setCurrentTid(origTid);
	}
});

test('main thread parked on event wakes via worker SetEvent in runFrame with WAIT_OBJECT_0, zero spin, no timeout; live HTTP stream pauses deadline up to hard cap', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});
	kernel.win32.interactiveMode = true;
	kernel.win32.mainInfiniteWaitTimeoutMs = 60;
	kernel.win32.mainInfiniteWaitMaxNetCapMs = 150;
	kernel['loadedImage'] = { sizeOfImage: 0x100000 };

	const hwnd = await createChildQtWindow(kernel, 16, 12);
	await callWin32Api(kernel, 'user32.dll', 'SetTimer', [hwnd, 1, 1000, 0]);
	const hEvent = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	assert.notEqual(hEvent, 0);

	const wfsoExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr;
	const setEventThunk = kernel.imports.register('kernel32.dll', 'SetEvent').thunkAddr;

	// Park main thread at WaitForSingleObjectEx(hEvent, INFINITE, FALSE) inside runFrame.
	const mainRet = 0x0040_3000;
	kernel.mem.writeBytes(mainRet, new Uint8Array([0xf4])); // HLT so runFrame stops right after return
	const sp = 0x001f_f000;
	kernel.cpu.eip = wfsoExThunk;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, mainRet);
	kernel.mem.writeU32(sp + 4, hEvent >>> 0);
	kernel.mem.writeU32(sp + 8, 0xffff_ffff);
	kernel.mem.writeU32(sp + 12, 0);

	const insnsBefore = kernel.cpu.instructionCount;
	await kernel.runFrame(1000, 10);
	assert.equal(kernel.win32.waitingForMessage, true, 'main thread must park on unsignaled event');
	assert.ok(kernel.win32.waitHandleCount >= 1, 'parked main thread must set waitHandleCount >= 1');
	assert.equal(kernel.cpu.eip >>> 0, wfsoExThunk >>> 0, 'EIP must stay at WaitForSingleObjectEx thunk while parked');

	// Now spawn a cooperative worker thread that calls SetEvent(hEvent) and exits:
	// push hEvent; mov eax, setEventThunk; call eax; xor eax, eax; ret 4
	const workerProc = 0x0040_3100;
	const code = new Uint8Array(24);
	const dv = new DataView(code.buffer);
	code[0] = 0x68; // push imm32
	dv.setUint32(1, hEvent >>> 0, true);
	code[5] = 0xb8; // mov eax, imm32
	dv.setUint32(6, setEventThunk >>> 0, true);
	code[10] = 0xff; // call eax
	code[11] = 0xd0;
	code[12] = 0x31; // xor eax, eax
	code[13] = 0xc0;
	code[14] = 0xc2; // ret 4
	code[15] = 0x04;
	code[16] = 0x00;
	kernel.mem.writeBytes(workerProc, code);
	const tidOut = kernel.mem.heapAlloc(4, true);
	await callWin32Api(kernel, 'kernel32.dll', 'CreateThread', [0, 0, workerProc, 0, 0, tidOut]);

	// Restore main thread call frame (callWin32Api touched regs[4]) and run next frame:
	// runFrame runs the worker (which calls SetEvent), then immediately re-polls main thread -> WAIT_OBJECT_0!
	kernel.cpu.eip = wfsoExThunk;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, mainRet);
	kernel.mem.writeU32(sp + 4, hEvent >>> 0);
	kernel.mem.writeU32(sp + 8, 0xffff_ffff);
	kernel.mem.writeU32(sp + 12, 0);
	await kernel.runFrame(1000, 10);

	assert.equal(kernel.win32.waitingForMessage, false, 'main thread must wake immediately after worker SetEvent');
	assert.equal(kernel.cpu.regs[0] >>> 0, 0, 'main thread must receive WAIT_OBJECT_0 from worker SetEvent');
	assert.equal(
		stderrLines.some((l) => l.includes('[win32-wait]') && l.includes('timeout')),
		false,
		'must wake via SetEvent without any deadline timeout firing',
	);
	assert.ok(kernel.cpu.instructionCount - insnsBefore < 50, 'zero spin during park/wake');

	// Verify live HTTP stream pauses deadline past mainInfiniteWaitTimeoutMs (60 ms) without aborting early,
	// while still capping total wait at mainInfiniteWaitMaxNetCapMs (150 ms).
	const hEventNever = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	const origHasActiveStreams = kernel.win32.net.hasActiveStreams.bind(kernel.win32.net);
	kernel.win32.net.hasActiveStreams = () => true;
	let elapsedAtTimeout = 0;
	const tNet0 = Date.now();
	try {
		while (Date.now() - tNet0 < 400) {
			kernel.cpu.eip = wfsoExThunk;
			kernel.cpu.regs[4] = sp;
			kernel.mem.writeU32(sp, mainRet);
			kernel.mem.writeU32(sp + 4, hEventNever >>> 0);
			kernel.mem.writeU32(sp + 8, 0xffff_ffff);
			kernel.mem.writeU32(sp + 12, 0);
			kernel.win32.waitingForMessage = false;
			await kernel.win32.dispatch(kernel.cpu, wfsoExThunk);
			if (kernel.win32.waitingForMessage) {
				await new Promise((r) => setTimeout(r, 15));
				continue;
			}
			elapsedAtTimeout = Date.now() - tNet0;
			break;
		}
	} finally {
		kernel.win32.net.hasActiveStreams = origHasActiveStreams;
	}
	assert.equal(kernel.cpu.regs[0] >>> 0, 0x0000_0102, 'hard net cap must eventually return WAIT_TIMEOUT');
	assert.ok(
		elapsedAtTimeout >= 120,
		`live HTTP stream must extend wait past 60 ms base timeout toward 150 ms cap, got ${elapsedAtTimeout} ms`,
	);
});

test('main thread INFINITE wait still parks when all cooperative workers are INFINITE-blocked (waitBlockedUntilMs=Infinity) with zero timers', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});
	kernel.win32.interactiveMode = true;
	kernel.win32.mainInfiniteWaitTimeoutMs = 5_000;

	// Create a cooperative worker and park it on an INFINITE wait so waitBlockedUntilMs === Infinity
	// and getNextCooperativeWakeDelayMs(mainTid) === Infinity (NOT finite!).
	const hWorkerEv = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	const workerTidOut = kernel.mem.heapAlloc(4, true);
	const workerProc = 0x0040_3400;
	kernel.mem.writeBytes(workerProc, new Uint8Array([0x31, 0xc0, 0xc2, 0x04, 0x00]));
	await callWin32Api(kernel, 'kernel32.dll', 'CreateThread', [0, 0, workerProc, 0, 0, workerTidOut]);
	const workerTid = kernel.mem.readU32(workerTidOut) >>> 0;
	kernel.win32.threads.markCooperativeWaitBlocked(workerTid, 0xffff_ffff, performance.now(), hWorkerEv);
	const mainTid = kernel.win32.threads.getCurrentTid();
	const workerThread = kernel.win32.threads.getThreadByTid(workerTid);
	assert.ok(workerThread);
	assert.equal(workerThread.waitBlockedUntilMs, Number.POSITIVE_INFINITY);
	assert.equal(kernel.win32.threads.hasWaitBlockedCooperativeThread(mainTid), true);

	// Zero timers, zero active net streams, no suspended GUI thread: main thread calls
	// WaitForSingleObjectEx(hMainEv, INFINITE, FALSE) and MUST park (never immediate WAIT_TIMEOUT).
	const hMainEv = await callWin32Api(kernel, 'kernel32.dll', 'CreateEventW', [0, 1, 0, 0]);
	const wfsoExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr;
	const sp = 0x001f_f000;
	kernel.cpu.eip = wfsoExThunk;
	kernel.cpu.regs[4] = sp;
	kernel.mem.writeU32(sp, 0x0040_1234);
	kernel.mem.writeU32(sp + 4, hMainEv >>> 0);
	kernel.mem.writeU32(sp + 8, 0xffff_ffff);
	kernel.mem.writeU32(sp + 12, 0);
	kernel.win32.waitingForMessage = false;
	await kernel.win32.dispatch(kernel.cpu, wfsoExThunk);

	assert.equal(kernel.win32.waitingForMessage, true, 'main thread must park when cooperative workers are INFINITE-blocked');
	assert.ok(kernel.win32.waitHandleCount >= 1);
	assert.equal(kernel.cpu.eip >>> 0, wfsoExThunk >>> 0, 'EIP must remain at thunk instead of returning spurious WAIT_TIMEOUT');
});

test('EGL-presented pixels remain protected against WM_ERASEBKGND and empty EndPaint even after guest calls eglDestroySurface', async () => {
	const ntKernel = new NtKernel();
	const updates = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				updates.push({ hwnd, width, height, firstPixel: Array.from(rgba.slice(0, 4)) });
			},
		},
	});

	const hwnd = await createChildQtWindow(kernel, 16, 12);
	const EGL_TRUE = 1;
	const GL_COLOR_BUFFER_BIT = 0x0000_4000;
	const dpy = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = kernel.mem.heapAlloc(4, true);
	const numCfg = kernel.mem.heapAlloc(4, true);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = kernel.mem.readU32(cfgOut);
	const surf = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, hwnd, 0]);
	const ctx = callLiberNtWin3d(kernel, 'libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);

	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClearColor', [
		f32Bits(40 / 255),
		f32Bits(180 / 255),
		f32Bits(220 / 255),
		f32Bits(1),
	]);
	callLiberNtWin3d(kernel, 'libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);

	// Guest destroys the EGL window surface (eglDestroySurfaceCount === eglCreateWindowSurfaceCount === 1).
	assert.equal(callLiberNtWin3d(kernel, 'libEGL.dll', 'eglDestroySurface', [dpy, surf]), EGL_TRUE);
	const stats = kernel.win32.libernt.win3d.getEglStats();
	assert.equal(stats.eglCreateWindowSurfaceCount, 1);
	assert.equal(stats.eglDestroySurfaceCount, 1);

	const updatesAfterDestroy = updates.length;
	const win = kernel.win32.getWindow(hwnd);
	assert.ok(win);

	// Post-destroy WM_ERASEBKGND + empty BeginPaint/EndPaint must NOT wipe presented pixels to #f0f0f0.
	const hdc = await callWin32Api(kernel, 'user32.dll', 'GetDC', [hwnd]);
	await callWin32Api(kernel, 'user32.dll', 'DefWindowProcW', [hwnd, 0x0014 /* WM_ERASEBKGND */, hdc, 0]);
	win.dirty = true;
	win.surface.dirty = true;
	const psPtr = kernel.mem.heapAlloc(64, true);
	await callWin32Api(kernel, 'user32.dll', 'BeginPaint', [hwnd, psPtr]);
	await callWin32Api(kernel, 'user32.dll', 'EndPaint', [hwnd, psPtr]);
	await callWin32Api(kernel, 'user32.dll', 'ReleaseDC', [hwnd, hdc]);

	assert.equal(updates.length, updatesAfterDestroy, 'post-destroy empty GDI flush must not overwrite presented frame');
	assert.equal(win.lastFramebufferSource, 'present');
	const fb = kernel.getWindowFramebuffer(hwnd);
	assert.ok(fb);
	assert.deepEqual(Array.from(fb.rgba.slice(0, 4)), [40, 180, 220, 255]);
});

test('VirtualAlloc PAGE_READWRITE then VirtualProtect PAGE_EXECUTE_READWRITE makes isExecutableAddress true and returns oldProtect', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});
	const base = await callWin32Api(kernel, 'kernel32.dll', 'VirtualAlloc', [
		0,
		0x2000,
		0x3000 /* MEM_COMMIT | MEM_RESERVE */,
		0x04 /* PAGE_READWRITE */,
	]);
	assert.notEqual(base, 0);
	assert.equal(kernel.mem.isExecutableAddress(base), false, 'fresh PAGE_READWRITE block must not be executable');

	const oldProtPtr = kernel.mem.heapAlloc(4, true);
	const ok = await callWin32Api(kernel, 'kernel32.dll', 'VirtualProtect', [
		base,
		0x2000,
		0x40 /* PAGE_EXECUTE_READWRITE */,
		oldProtPtr,
	]);
	assert.equal(ok, 1);
	assert.equal(kernel.mem.readU32(oldProtPtr), 0x04, 'lpflOldProtect must receive previous PAGE_READWRITE');
	assert.equal(kernel.mem.isExecutableAddress(base), true, 'VirtualProtect PAGE_EXECUTE_READWRITE must make range executable');
	assert.equal(kernel.mem.isExecutableAddress(base + 0x1000), true);

	// Flip to PAGE_EXECUTE_READ (0x20) and verify oldProtect === 0x40 and still executable.
	const ok2 = await callWin32Api(kernel, 'kernel32.dll', 'VirtualProtect', [
		base,
		0x2000,
		0x20 /* PAGE_EXECUTE_READ */,
		oldProtPtr,
	]);
	assert.equal(ok2, 1);
	assert.equal(kernel.mem.readU32(oldProtPtr), 0x40);
	assert.equal(kernel.mem.isExecutableAddress(base), true);

	// Sub-range VirtualProtect must track per-page permissions without clobbering sibling pages.
	const ok3 = await callWin32Api(kernel, 'kernel32.dll', 'VirtualProtect', [
		base + 0x1000,
		0x1000,
		0x04 /* PAGE_READWRITE */,
		oldProtPtr,
	]);
	assert.equal(ok3, 1);
	assert.equal(kernel.mem.readU32(oldProtPtr), 0x20);
	assert.equal(kernel.mem.isExecutableAddress(base), true, 'first page must remain executable');
	assert.equal(kernel.mem.isExecutableAddress(base + 0x1000), false, 'second page must now be non-executable');
});

test('VirtualProtect refuses page 0 with ERROR_INVALID_PARAMETER', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});
	const oldProtPtr = kernel.mem.heapAlloc(4, true);
	const ok0 = await callWin32Api(kernel, 'kernel32.dll', 'VirtualProtect', [
		0,
		0x1000,
		0x40 /* PAGE_EXECUTE_READWRITE */,
		oldProtPtr,
	]);
	assert.equal(ok0, 0, 'VirtualProtect on address 0 must fail');
	assert.equal(kernel.mem.getLastError(), 87, 'must set ERROR_INVALID_PARAMETER (87)');

	const okLow = await callWin32Api(kernel, 'kernel32.dll', 'VirtualProtect', [
		0x800,
		0x1000,
		0x40,
		oldProtPtr,
	]);
	assert.equal(okLow, 0, 'VirtualProtect overlapping page 0 (< PAGE_SIZE) must fail');
	assert.equal(kernel.mem.getLastError(), 87);
	assert.equal(kernel.mem.isExecutableAddress(0x800), false);
});

test('CreateThreadpoolWork + SubmitThreadpoolWork + WaitForThreadpoolWorkCallbacks invokes callback with exact context and work pointer', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
	});

	// Allocate an executable page for PTP_WORK_CALLBACK(Instance, Context, Work):
	// mov eax, [esp+8]  ; Context (points to output buffer)
	// mov ecx, [esp+12] ; Work handle
	// mov dword ptr [eax], 0x13572468
	// mov dword ptr [eax+4], ecx
	// ret 12
	const cbAddr = await callWin32Api(kernel, 'kernel32.dll', 'VirtualAlloc', [
		0,
		0x1000,
		0x3000,
		0x40 /* PAGE_EXECUTE_READWRITE */,
	]);
	const cbBytes = new Uint8Array([
		0x8b, 0x44, 0x24, 0x08, // mov eax, [esp+8]
		0x8b, 0x4c, 0x24, 0x0c, // mov ecx, [esp+12]
		0xc7, 0x00, 0x68, 0x24, 0x57, 0x13, // mov dword ptr [eax], 0x13572468
		0x89, 0x48, 0x04, // mov dword ptr [eax+4], ecx
		0xc2, 0x0c, 0x00, // ret 12
	]);
	kernel.mem.writeBytes(cbAddr, cbBytes);

	const outBuf = kernel.mem.heapAlloc(16, true);
	const pwk = await callWin32Api(kernel, 'kernel32.dll', 'CreateThreadpoolWork', [cbAddr, outBuf, 0]);
	assert.notEqual(pwk, 0);
	assert.equal(kernel.mem.readU32(pwk + 0), cbAddr >>> 0);
	assert.equal(kernel.mem.readU32(pwk + 4), outBuf >>> 0);

	await callWin32Api(kernel, 'kernel32.dll', 'SubmitThreadpoolWork', [pwk]);
	await callWin32Api(kernel, 'kernel32.dll', 'WaitForThreadpoolWorkCallbacks', [pwk, 0]);

	assert.equal(kernel.mem.readU32(outBuf + 0) >>> 0, 0x1357_2468, 'threadpool work callback must execute');
	assert.equal(kernel.mem.readU32(outBuf + 4) >>> 0, pwk >>> 0, 'callback must receive exact PTP_WORK handle');

	await callWin32Api(kernel, 'kernel32.dll', 'CloseThreadpoolWork', [pwk]);

	// Also verify TrySubmitThreadpoolCallback + InitializeThreadpoolEnvironment.
	const envBuf = kernel.mem.heapAlloc(64, true);
	await callWin32Api(kernel, 'kernel32.dll', 'InitializeThreadpoolEnvironment', [envBuf]);
	assert.equal(kernel.mem.readU32(envBuf), 3);
	const simpleCb = cbAddr + 0x40;
	// PTP_SIMPLE_CALLBACK(Instance, Context): mov eax, [esp+8]; mov dword ptr [eax], 0xCAFEBABE; ret 8
	kernel.mem.writeBytes(
		simpleCb,
		new Uint8Array([
			0x8b, 0x44, 0x24, 0x08,
			0xc7, 0x00, 0xbe, 0xba, 0xfe, 0xca,
			0xc2, 0x08, 0x00,
		]),
	);
	const out2 = kernel.mem.heapAlloc(8, true);
	const submitted = await callWin32Api(kernel, 'kernel32.dll', 'TrySubmitThreadpoolCallback', [simpleCb, out2, envBuf]);
	assert.equal(submitted, 1);
	for (const ct of kernel.win32.threads.getRunnableCooperativeThreads(kernel.win32.threads.getCurrentTid())) {
		await kernel.win32.threads.runThreadCooperative(ct);
	}
	assert.equal(kernel.mem.readU32(out2) >>> 0, 0xcafe_babe, 'TrySubmitThreadpoolCallback must execute simple callback');
});

test('SubmitThreadpoolWork with unknown work pointer or null callback does not execute guest code and returns cleanly', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});
	const beforeCount = kernel.win32.threads.getRunnableCooperativeThreads(kernel.win32.threads.getCurrentTid()).length;

	// Unknown PTP_WORK pointer (not in threadpoolWorks): must log and return without creating a thread.
	await callWin32Api(kernel, 'kernel32.dll', 'SubmitThreadpoolWork', [0x0040_9999]);
	assert.equal(
		kernel.win32.threads.getRunnableCooperativeThreads(kernel.win32.threads.getCurrentTid()).length,
		beforeCount,
		'unknown pwk must not spawn a guest thread',
	);
	assert.ok(stderrLines.some((l) => l.includes('SubmitThreadpoolWork ignored unknown pwk=0x409999')));

	// NULL / non-executable callbacks must be rejected across CreateThreadpoolWork, TrySubmitThreadpoolCallback, QueueUserWorkItem.
	assert.equal(await callWin32Api(kernel, 'kernel32.dll', 'CreateThreadpoolWork', [0, 0x1234, 0]), 0);
	assert.equal(await callWin32Api(kernel, 'kernel32.dll', 'TrySubmitThreadpoolCallback', [0, 0x1234, 0]), 0);
	assert.equal(await callWin32Api(kernel, 'kernel32.dll', 'QueueUserWorkItem', [0, 0x1234, 0]), 0);
	assert.equal(
		kernel.win32.threads.getRunnableCooperativeThreads(kernel.win32.threads.getCurrentTid()).length,
		beforeCount,
	);
});

test('Threadpool trampoline preserves exact stdcall argument order (Instance, Context, Work) and stack balance', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	// Write a 3-arg stdcall callback that records all 3 args AND ESP before ret 12:
	// mov edx, [esp+8]  ; Context = outBuf
	// mov eax, [esp+4]  ; arg0 = Instance
	// mov [edx+0], eax
	// mov eax, [esp+8]  ; arg1 = Context
	// mov [edx+4], eax
	// mov eax, [esp+12] ; arg2 = Work
	// mov [edx+8], eax
	// mov [edx+12], esp
	// ret 12
	const cbAddr = await callWin32Api(kernel, 'kernel32.dll', 'VirtualAlloc', [0, 0x1000, 0x3000, 0x40]);
	kernel.mem.writeBytes(
		cbAddr,
		new Uint8Array([
			0x8b, 0x54, 0x24, 0x08, // mov edx, [esp+8]
			0x8b, 0x44, 0x24, 0x04, // mov eax, [esp+4]
			0x89, 0x02,             // mov [edx], eax
			0x8b, 0x44, 0x24, 0x08, // mov eax, [esp+8]
			0x89, 0x42, 0x04,       // mov [edx+4], eax
			0x8b, 0x44, 0x24, 0x0c, // mov eax, [esp+12]
			0x89, 0x42, 0x08,       // mov [edx+8], eax
			0x89, 0x62, 0x0c,       // mov [edx+12], esp
			0xc2, 0x0c, 0x00,       // ret 12
		]),
	);

	const outBuf = kernel.mem.heapAlloc(16, true);
	const pwk = await callWin32Api(kernel, 'kernel32.dll', 'CreateThreadpoolWork', [cbAddr, outBuf, 0x5555]);
	await callWin32Api(kernel, 'kernel32.dll', 'SubmitThreadpoolWork', [pwk]);
	await callWin32Api(kernel, 'kernel32.dll', 'WaitForThreadpoolWorkCallbacks', [pwk, 0]);

	assert.equal(kernel.mem.readU32(outBuf + 0) >>> 0, pwk >>> 0, 'arg0 (Instance) must be pwk');
	assert.equal(kernel.mem.readU32(outBuf + 4) >>> 0, outBuf >>> 0, 'arg1 (Context) must be pv');
	assert.equal(kernel.mem.readU32(outBuf + 8) >>> 0, pwk >>> 0, 'arg2 (Work) must be pwk');
	assert.notEqual(kernel.mem.readU32(outBuf + 12) >>> 0, 0, 'ESP must be recorded');
	assert.ok(stderrLines.some((l) => l.includes('[win32-thread] origin=SubmitThreadpoolWork')));
	assert.ok(stderrLines.some((l) => l.includes('[win32-tp-entry]') && l.includes('origin=SubmitThreadpoolWork')));
});

test('heapAlloc then heapFree preserves original bytes on stale read (no zeroing or poisoning)', () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });

	const addr = kernel.mem.heapAlloc(32, false);
	assert.notEqual(addr, 0);
	const pattern = new Uint8Array(32);
	for (let i = 0; i < 32; i++) pattern[i] = 0xa0 + i;
	kernel.mem.writeBytes(addr, pattern);

	assert.equal(kernel.mem.heapFree(addr), true);
	const stale = kernel.mem.readBytes(addr, 32);
	assert.deepEqual(stale, pattern, 'heapFree must not zero or poison freed memory');
});

test('HeapReAlloc preserves copied prefix and does not zero a reused tail without HEAP_ZERO_MEMORY', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });

	// Pre-seed a 64-byte free bucket block with 0x5c so the next 64-byte non-zero alloc reuses it.
	const seedBlock = kernel.mem.heapAlloc(64, false);
	const fill64 = new Uint8Array(64).fill(0x5c);
	kernel.mem.writeBytes(seedBlock, fill64);
	assert.equal(kernel.mem.heapFree(seedBlock), true);

	// Allocate a 16-byte source block and populate it with 0x11..0x20.
	const src = kernel.mem.heapAlloc(16, false);
	const prefix = new Uint8Array(16);
	for (let i = 0; i < 16; i++) prefix[i] = 0x11 + i;
	kernel.mem.writeBytes(src, prefix);

	// Grow from 16 to 64 without HEAP_ZERO_MEMORY (dwFlags = 0).
	const grown = await callWin32Api(kernel, 'kernel32.dll', 'HeapReAlloc', [0x0002_0000, 0, src, 64]);
	assert.equal(grown >>> 0, seedBlock >>> 0, 'reused 64-byte free bucket block');

	const gotPrefix = kernel.mem.readBytes(grown, 16);
	const gotTail = kernel.mem.readBytes(grown + 16, 48);
	assert.deepEqual(gotPrefix, prefix, 'copied prefix must match old content');
	assert.deepEqual(gotTail, new Uint8Array(48).fill(0x5c), 'reused tail must not be zeroed when HEAP_ZERO_MEMORY is unset');
});

test('WriteFile and ReadFile respect exact lengths and host write guard logs and clamps overruns', async () => {
	const files = new Map();
	const dirs = new Set(['/', '/c', '/drive_c', '/C', '/nt', '/nt/c']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	const memFs = {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
	const ntKernel = new NtKernel(memFs);
	const rootPosix = ntKernel.objectManager.windowsToPosix('C:\\').replace(/\/+$/, '') || '/';
	dirs.add(rootPosix);
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	const pathBuf = kernel.mem.heapAlloc(64, true);
	kernel.mem.writeBytes(pathBuf, new TextEncoder().encode('C:\\guard_test.bin\0'));
	// CreateFileA(lpFileName, GENERIC_READ|GENERIC_WRITE=0xc0000000, 0, 0, CREATE_ALWAYS=2, 0x80, 0)
	const hFile = await callWin32Api(kernel, 'kernel32.dll', 'CreateFileA', [
		pathBuf,
		0xc000_0000,
		0,
		0,
		2,
		0x80,
		0,
	]);
	assert.notEqual(hFile >>> 0, 0xffff_ffff);

	// Write exactly 10 bytes from a 16-byte buffer containing trailing sentinels.
	const srcBuf = kernel.mem.heapAlloc(16, false);
	kernel.mem.writeBytes(srcBuf, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xee, 0xee, 0xee, 0xee, 0xee, 0xee]));
	const writtenPtr = kernel.mem.heapAlloc(4, true);
	const wOk = await callWin32Api(kernel, 'kernel32.dll', 'WriteFile', [hFile, srcBuf, 10, writtenPtr, 0]);
	assert.equal(wOk, 1);
	assert.equal(kernel.mem.readU32(writtenPtr), 10);

	// Rewind to 0 via SetFilePointer(hFile, 0, 0, FILE_BEGIN=0).
	await callWin32Api(kernel, 'kernel32.dll', 'SetFilePointer', [hFile, 0, 0, 0]);

	// Read only 6 bytes into a 16-byte destination pre-filled with 0xdd sentinels.
	const dstBuf = kernel.mem.heapAlloc(16, false);
	kernel.mem.writeBytes(dstBuf, new Uint8Array(16).fill(0xdd));
	const readPtr = kernel.mem.heapAlloc(4, true);
	const rOk = await callWin32Api(kernel, 'kernel32.dll', 'ReadFile', [hFile, dstBuf, 6, readPtr, 0]);
	assert.equal(rOk, 1);
	assert.equal(kernel.mem.readU32(readPtr), 6);
	assert.deepEqual(kernel.mem.readBytes(dstBuf, 6), new Uint8Array([1, 2, 3, 4, 5, 6]));
	assert.deepEqual(kernel.mem.readBytes(dstBuf + 6, 10), new Uint8Array(10).fill(0xdd), 'bytes past nBytes must remain untouched');
	assert.equal(kernel.win32.getWriteGuardViolations(), 0);

	// Verify writeGuestBytesGuarded logs and clamps when actual > intendedLen.
	const guardBuf = kernel.mem.heapAlloc(16, false);
	kernel.mem.writeBytes(guardBuf, new Uint8Array(16).fill(0xcc));
	const clamped = kernel.win32.writeGuestBytesGuarded('TestApi', guardBuf, new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]), 4);
	assert.equal(clamped, 4);
	assert.deepEqual(kernel.mem.readBytes(guardBuf, 6), new Uint8Array([0x11, 0x22, 0x33, 0x44, 0xcc, 0xcc]));
	assert.equal(kernel.win32.getWriteGuardViolations(), 1);
	assert.ok(stderrLines.some((l) => l.includes('[win32-write-guard] overrun api=TestApi') && l.includes('intended=4 actual=6')));

	await callWin32Api(kernel, 'kernel32.dll', 'CloseHandle', [hFile]);
});

test('HeapReAlloc to a smaller size keeps the prefix and frees the old block tail', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });

	const orig = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [0x0002_0000, 0, 128]);
	assert.notEqual(orig, 0);
	const data = new Uint8Array(128);
	for (let i = 0; i < 128; i++) data[i] = (i * 3 + 7) & 0xff;
	kernel.mem.writeBytes(orig, data);

	const shrunk = await callWin32Api(kernel, 'kernel32.dll', 'HeapReAlloc', [0x0002_0000, 0, orig, 32]);
	assert.notEqual(shrunk, 0);
	assert.notEqual(shrunk >>> 0, orig >>> 0, 'shrunk realloc allocates a new block before freeing the old one');
	assert.deepEqual(kernel.mem.readBytes(shrunk, 32), data.subarray(0, 32), 'prefix must be preserved');
	// Old block must be freed (a second heapFree returns false, and the next 128-byte alloc reuses orig).
	assert.equal(kernel.mem.heapFree(orig), false, 'old block and its tail must already be freed');
	const reused = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [0x0002_0000, 0, 128]);
	assert.equal(reused >>> 0, orig >>> 0, 'freed 128-byte block must be reusable');
});

test('Two custom heaps created by HeapCreate never produce overlapping live blocks', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });

	const h1 = await callWin32Api(kernel, 'kernel32.dll', 'HeapCreate', [0, 0, 0]);
	const h2 = await callWin32Api(kernel, 'kernel32.dll', 'HeapCreate', [0, 0, 0]);
	assert.notEqual(h1, 0);
	assert.notEqual(h2, 0);
	assert.notEqual(h1, h2);

	const blocks = [];
	for (let i = 0; i < 16; i++) {
		const size = (i % 4 === 0) ? 5000 : 64 + i * 16;
		const a1 = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [h1, 0, size]);
		const a2 = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [h2, 0, size]);
		blocks.push({ addr: a1 >>> 0, size: kernel.mem.heapSize(a1) });
		blocks.push({ addr: a2 >>> 0, size: kernel.mem.heapSize(a2) });
	}
	blocks.sort((a, b) => a.addr - b.addr);
	for (let i = 1; i < blocks.length; i++) {
		const prevEnd = blocks[i - 1].addr + blocks[i - 1].size;
		assert.ok(blocks[i].addr >= prevEnd, `block 0x${blocks[i].addr.toString(16)} overlaps prev end 0x${prevEnd.toString(16)}`);
	}
	await callWin32Api(kernel, 'kernel32.dll', 'HeapDestroy', [h1]);
	await callWin32Api(kernel, 'kernel32.dll', 'HeapDestroy', [h2]);
});

test('VirtualFree MEM_RELEASE on a range holding a live heap block is refused and prevents overlapping VirtualAlloc', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	const livePtr = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [0x0002_0000, 0, 64]);
	assert.notEqual(livePtr, 0);
	const vblk = kernel.mem.getVirtualBlock(livePtr);
	assert.ok(vblk, 'heap chunk must live inside a VirtualAlloc block');

	const beforeAlerts = kernel.win32.getHeapAuditAlerts();
	// MEM_RELEASE = 0x8000 on the backing virtual block while livePtr is still live.
	const freeRet = await callWin32Api(kernel, 'kernel32.dll', 'VirtualFree', [vblk.base, 0, 0x8000]);
	assert.equal(freeRet, 1, 'VirtualFree returns TRUE so the guest does not crash');
	assert.ok(kernel.win32.getHeapAuditAlerts() > beforeAlerts, 'audit hook must alert on VirtualFree over live heap block');
	assert.ok(
		stderrLines.some((l) => l.includes('[win32-heap-audit] VirtualFree REFUSED') && l.includes(`blk=0x${(livePtr >>> 0).toString(16)}`)),
		'audit hook must log the VirtualFree REFUSED line with the live heap block address',
	);
	assert.ok(kernel.mem.getVirtualBlock(livePtr), 'backing virtual block must remain reserved after refused VirtualFree');
	// A subsequent VirtualAlloc requesting the exact same range must fail (0), preventing overlap.
	const overlapTry = await callWin32Api(kernel, 'kernel32.dll', 'VirtualAlloc', [vblk.base, vblk.size, 0x3000, 0x04]);
	assert.equal(overlapTry, 0, 'VirtualAlloc at the refused range must not overlap the live heap block');
	// A fresh VirtualAlloc(NULL, ...) must land outside the live heap block's virtual range.
	const freshAlloc = await callWin32Api(kernel, 'kernel32.dll', 'VirtualAlloc', [0, 0x10000, 0x3000, 0x04]);
	assert.notEqual(freshAlloc, 0);
	assert.ok(
		freshAlloc >= vblk.base + vblk.size || freshAlloc + 0x10000 <= vblk.base,
		'fresh VirtualAlloc must not overlap the live heap virtual block',
	);
});

test('MapViewOfFile at a non-zero file offset maps bytes starting at that offset into view base without overrun', async () => {
	const files = new Map();
	const dirs = new Set(['/', '/c', '/drive_c']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	const memFs = {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
	const ntKernel = new NtKernel(memFs);
	const rootPosix = ntKernel.objectManager.windowsToPosix('C:\\').replace(/\/+$/, '') || '/';
	dirs.add(rootPosix);
	const filePosix = ntKernel.objectManager.windowsToPosix('C:\\mapped.bin');
	const payload = new Uint8Array(0x12000);
	for (let i = 0; i < payload.length; i++) payload[i] = (i * 7 + 3) & 0xff;
	files.set(filePosix, payload);

	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });
	const pathBuf = kernel.mem.heapAlloc(64, true);
	kernel.mem.writeBytes(pathBuf, enc.encode('C:\\mapped.bin\0'));
	const hFile = await callWin32Api(kernel, 'kernel32.dll', 'CreateFileA', [pathBuf, 0x8000_0000, 1, 0, 3, 0x80, 0]);
	assert.notEqual(hFile >>> 0, 0xffff_ffff);
	const hMap = await callWin32Api(kernel, 'kernel32.dll', 'CreateFileMappingA', [hFile, 0, 0x02, 0, payload.length, 0]);
	assert.notEqual(hMap, 0);

	// Map 512 bytes starting at file offset 0x10000 (64 KiB).
	const offset = 0x10000;
	const mapLen = 512;
	const viewPtr = await callWin32Api(kernel, 'kernel32.dll', 'MapViewOfFile', [hMap, 0x04, 0, offset, mapLen]);
	assert.notEqual(viewPtr, 0);
	assert.deepEqual(
		kernel.mem.readBytes(viewPtr, mapLen),
		payload.subarray(offset, offset + mapLen),
		'mapped view must contain file bytes starting at offsetLow',
	);
	assert.equal(kernel.win32.getWriteGuardViolations(), 0);
	await callWin32Api(kernel, 'kernel32.dll', 'UnmapViewOfFile', [viewPtr]);
	await callWin32Api(kernel, 'kernel32.dll', 'CloseHandle', [hMap]);
	await callWin32Api(kernel, 'kernel32.dll', 'CloseHandle', [hFile]);
});

test('Heap adjacency audit hook detects and dumps overlapping and adjacent blocks below a fault address', async () => {
	const ntKernel = new NtKernel();
	const stderrLines = [];
	const kernel = new X86HleKernel({
		kernel: ntKernel,
		compatProfile: 'win10',
		memoryMb: 16,
		callbacks: {
			onStderr: (text) => stderrLines.push(text),
		},
	});

	const blkA = await callWin32Api(kernel, 'kernel32.dll', 'HeapAlloc', [0x0002_0000, 0, 64]);
	const sizeA = kernel.mem.heapSize(blkA);
	// Record a deliberately overlapping live block 16 bytes inside blkA to verify overlap detection.
	const overlapAddr = (blkA + 16) >>> 0;
	kernel.win32.recordHeapAlloc(overlapAddr, 64, 'DeliberateOverlapTest', 0);

	const faultAddr = (blkA + sizeA) >>> 0;
	const report = kernel.win32.auditHeapAdjacency(faultAddr, 0x007c_9d20);
	assert.ok(report.overlaps.length >= 1, 'audit hook must report the deliberate overlap');
	assert.ok(report.matches.some((m) => m.addr === (blkA >>> 0) && m.overlapsOtherLive && m.adjacent), 'blkA must be flagged adjacent and overlapping');
	assert.ok(report.matches.some((m) => m.addr === overlapAddr && m.overlapsOtherLive), 'overlapAddr must be flagged overlapping');
	assert.ok(
		stderrLines.some((l) => l.includes('[win32-heap-audit] faultAddr=') && l.includes('eip=0x7c9d20') && l.includes('overlapLive=true')),
		'audit hook must log faultAddr, eip, and overlapLive=true',
	);
});

test('Orphaned messages for terminated threads are pruned so getNextWakeDelayMs stays Infinity and WaitMessage idles; mainTid posts trigger onWake', async () => {
	const ntKernel = new NtKernel();
	const kernel = new X86HleKernel({ kernel: ntKernel, compatProfile: 'win10', memoryMb: 16 });
	kernel.win32.interactiveMode = true;

	let wakeCount = 0;
	kernel.win32.setWakeCallback(() => {
		wakeCount++;
	});

	// Create a secondary thread and a window owned by that thread, then enqueue a message
	// for both its targetTid and its window before terminating the thread.
	const created = kernel.win32.threads.createThread(0x0040_1000, 0, 0, 0);
	const deadTid = created.tid;
	const deadHwnd = 0x10054;
	kernel.win32.windows.set(deadHwnd, {
		hwnd: deadHwnd,
		parentHwnd: 0,
		ownerTid: deadTid,
		className: 'OrphanTestClass',
		text: '',
		x: 0,
		y: 0,
		width: 100,
		height: 100,
		style: 0,
		exStyle: 0,
		visible: false,
		minimized: false,
		maximized: false,
		enabled: true,
		wndProc: 0x0040_2000,
		hMenu: 0,
		hInstance: 0,
		hbrBackground: 0,
		hIcon: 0,
		hCursor: 0,
		needsPaint: false,
		hasUpdateRegion: false,
		dirty: false,
		surface: { width: 100, height: 100, rgba: new Uint8ClampedArray(100 * 100 * 4), dirty: false },
		framebuffer: new Uint8ClampedArray(100 * 100 * 4),
		lastFramebufferSource: 'gdi',
		gdiDrewSincePresent: false,
		userData: 0,
		dlgProc: 0,
		dlgResult: 0,
		extraBytes: new Uint8Array(0),
		props: new Map(),
	});

	// Queue messages while thread is alive, then terminate it.
	await callWin32Api(kernel, 'user32.dll', 'PostThreadMessageW', [deadTid, 0x0401, 1, 2]);
	await callWin32Api(kernel, 'user32.dll', 'PostMessageW', [deadHwnd, 0x0402, 3, 4]);
	assert.equal(kernel.win32.getNextWakeDelayMs(), 0, 'live secondary thread messages should wake stepLoop');

	kernel.win32.threads.exitThread(deadTid, 0);

	// Orphaned messages must be pruned so getNextWakeDelayMs no longer spins at 0 and WaitMessage idles.
	assert.equal(kernel.win32.getNextWakeDelayMs(), Number.POSITIVE_INFINITY, 'orphaned messages must not force getNextWakeDelayMs to 0');
	kernel.win32.waitingForMessage = false;
	await callWin32Api(kernel, 'user32.dll', 'WaitMessage', []);
	assert.equal(kernel.win32.waitingForMessage, true, 'main GUI thread WaitMessage must idle once orphans are pruned');

	// Verify PostMessageW, SendNotifyMessageW, PostThreadMessageW, and attachHwndDomBridge wake mainTid.
	const mainTid = kernel.win32.threads.mainTid;
	const checkWake = async (fn) => {
		kernel.win32.waitingForMessage = true;
		const before = wakeCount;
		await fn();
		assert.equal(kernel.win32.waitingForMessage, false);
		assert.equal(wakeCount, before + 1);
	};

	await checkWake(() => callWin32Api(kernel, 'user32.dll', 'PostMessageW', [0, 0x0410, 0, 0]));
	await checkWake(() => callWin32Api(kernel, 'user32.dll', 'SendNotifyMessageW', [0, 0x0411, 0, 0]));
	await checkWake(() => callWin32Api(kernel, 'user32.dll', 'PostThreadMessageW', [mainTid, 0x0412, 0, 0]));

	let bridgeDispatch = null;
	kernel.win32.attachHwndDomBridge({
		syncCreate() {},
		setCallbacks(cbs) {
			bridgeDispatch = cbs.dispatchMessage;
		},
	});
	assert.ok(bridgeDispatch, 'attachHwndDomBridge must register dispatchMessage');
	await checkWake(() => {
		bridgeDispatch({ hwnd: 0, message: 0x0413, wParam: 0, lParam: 0 });
	});
});

test('Win32HtmlRenderer releases and reattaches child canvases when a window transitions across hostModeMismatch', () => {
	const doc = new FakeDocument();
	const container = doc.createElement('div');
	doc.body.appendChild(container);
	const renderer = new Win32HtmlRenderer(container, {
		theme: 'win10',
		osProfile: 'win10',
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
	});

	const makeChild = (hwnd, parentHwnd, w, h) => ({
		hwnd,
		parentHwnd,
		className: 'Qt5159QWindowOwnDCIcon',
		isStandardControl: false,
		text: 'RobloxStudio',
		rect: { left: 0, top: 0, right: w, bottom: h },
		clientRect: { left: 0, top: 0, right: w, bottom: h },
		style: 0x5600_0000,
		exStyle: 0,
		controlId: 0,
		visible: true,
		enabled: true,
		menu: null,
		children: [],
	});

	const splashWin = {
		hwnd: 0x1001c,
		parentHwnd: 0,
		className: 'Qt5159QWindowIcon',
		isStandardControl: false,
		text: 'RobloxStudio',
		rect: { left: 0, top: 0, right: 600, bottom: 300 },
		clientRect: { left: 0, top: 0, right: 600, bottom: 300 },
		style: 0x9000_0000,
		exStyle: 0,
		controlId: 0,
		visible: true,
		enabled: true,
		menu: null,
		children: [],
	};
	const mainWin = {
		hwnd: 0x10020,
		parentHwnd: 0,
		className: 'Qt5159QWindowIcon',
		isStandardControl: false,
		text: 'Roblox Studio',
		rect: { left: 0, top: 0, right: 1024, bottom: 701 },
		clientRect: { left: 0, top: 0, right: 1024, bottom: 701 },
		style: 0x10cf_0000,
		exStyle: 0,
		controlId: 0,
		visible: true,
		enabled: true,
		menu: null,
		children: [makeChild(0x10078, 0x10020, 1022, 699)],
	};

	// Frame 1: splash is primary, mainWin (with child 0x10078) is secondary.
	renderer.renderWindowTree({ windows: [splashWin, mainWin], activeHwnd: 0x1001c });
	// Frame 2: splash closes, mainWin promotes to primary (triggers hostModeMismatch).
	renderer.renderWindowTree({ windows: [mainWin], activeHwnd: 0x10020 });

	const childRec = renderer.childCanvases.get(0x10078);
	assert.ok(childRec, 'child canvas record for 0x10078 must exist after hostModeMismatch promotion');
	const newMainRec = renderer.windows.get(0x10020);
	assert.ok(newMainRec, 'main window record for 0x10020 must exist');
	const newChildWrap = newMainRec.controls.get(0x10078);
	assert.ok(newChildWrap, 'new control wrapper for 0x10078 must exist in promoted primary window');
	assert.equal(
		childRec.canvas.parentNode,
		newChildWrap,
		'0x10078 child canvas must be attached to the live promoted wrapper, not stranded on the removed root',
	);
});
