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

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { LiberNtDllPack } = await import('./liberntDlls.ts');
const { WebGL2EglBackend } = await import('./webgl2EglBackend.ts');
const {
	Win3dEngine,
	S_OK,
	DXGI_ERROR_NOT_FOUND,
	EGL_FALSE,
	EGL_TRUE,
	EGL_SUCCESS,
	EGL_BAD_DISPLAY,
	EGL_BAD_SURFACE,
	EGL_CONTEXT_LOST,
	EGL_RED_SIZE,
	EGL_BUFFER_SIZE,
	EGL_WIDTH,
	EGL_HEIGHT,
	EGL_NONE,
	EGL_VENDOR,
	EGL_VERSION,
	GL_COLOR_BUFFER_BIT,
	GL_VENDOR,
	GL_RENDERER,
	GL_VIEWPORT,
	GL_MAX_TEXTURE_SIZE,
	GL_NO_ERROR,
	VK_SUCCESS,
	VK_API_VERSION_1_3,
} = await import('./win3d.ts');

const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);
function f32Bits(v) {
	f32View[0] = v;
	return u32View[0] >>> 0;
}

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const presented = [];
	const pack = new LiberNtDllPack(imports, undefined, {
		defaultWidth: 32,
		defaultHeight: 24,
		onPresent: (frame) => {
			presented.push({
				api: frame.api,
				hwnd: frame.hwnd,
				surface: frame.surface,
				width: frame.width,
				height: frame.height,
				rgba: new Uint8Array(frame.rgba),
			});
		},
		...options,
	});
	const win3d = pack.win3d;

	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const returnCdecl = (c, retVal) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};

	function callStdcall(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = win3d.dispatch(dll, fn, cpu, mem, readArg, returnStdcall, returnCdecl);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, espBefore, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	}

	async function callPack(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = await pack.dispatch(dll, fn, cpu, mem, null, readArg, returnStdcall, returnCdecl);
		assert.equal(handled, true, `Expected LiberNtDllPack to dispatch ${dll}!${fn}`);
		assert.equal(cpu.eip, 0x0040_1000);
		assert.equal(cpu.esp, espBefore);
		return cpu.eax >>> 0;
	}

	function callCom(objAddr, slotIndex, extraArgs = []) {
		const vtableAddr = mem.readU32(objAddr);
		const thunkAddr = mem.readU32(vtableAddr + slotIndex * 4);
		const entry = imports.resolve(thunkAddr);
		assert.ok(entry, `COM vtable slot ${slotIndex} did not resolve to a registered thunk`);
		return callStdcall(entry.dllName, entry.funcName, [objAddr, ...extraArgs]);
	}

	return { mem, cpu, imports, pack, win3d, presented, callStdcall, callPack, callCom };
}

test('dxgi.dll: CreateDXGIFactory1, EnumAdapters1, GetDesc (1024 MiB), CreateSwapChain', async () => {
	const { mem, presented, callStdcall, callPack, callCom } = createHarness();

	const ppFactory = mem.heapAlloc(4, true);
	const hr = await callPack('dxgi.dll', 'CreateDXGIFactory1', [0, ppFactory]);
	assert.equal(hr, S_OK);
	const factory = mem.readU32(ppFactory);
	assert.notEqual(factory, 0);

	// Also verify CreateDXGIFactory2 (3 args)
	const ppFactory2 = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dxgi.dll', 'CreateDXGIFactory2', [0, 0, ppFactory2]), S_OK);
	assert.notEqual(mem.readU32(ppFactory2), 0);

	// IDXGIFactory::EnumAdapters1 (slot 12) for adapter 0
	const ppAdapter = mem.heapAlloc(4, true);
	assert.equal(callCom(factory, 12, [0, ppAdapter]), S_OK);
	const adapter = mem.readU32(ppAdapter);
	assert.notEqual(adapter, 0);

	// Adapter index 1 returns DXGI_ERROR_NOT_FOUND
	assert.equal(callCom(factory, 12, [1, ppAdapter]), DXGI_ERROR_NOT_FOUND);

	// IDXGIAdapter::GetDesc (slot 8)
	const pDesc = mem.heapAlloc(296, true);
	assert.equal(callCom(adapter, 8, [pDesc]), S_OK);
	assert.equal(mem.readWString(pDesc, 128), 'vibeOS WebGPU/ANGLE 3D Adapter');
	assert.equal(mem.readU32(pDesc + 272), 1024 * 1024 * 1024);

	// IDXGIFactory::CreateSwapChain (slot 10)
	const scDesc = mem.heapAlloc(60, true);
	mem.writeU32(scDesc + 0, 16);
	mem.writeU32(scDesc + 4, 12);
	mem.writeU32(scDesc + 44, 0x1001);
	const ppSwapChain = mem.heapAlloc(4, true);
	assert.equal(callCom(factory, 10, [0, scDesc, ppSwapChain]), S_OK);
	const swapChain = mem.readU32(ppSwapChain);
	assert.notEqual(swapChain, 0);

	// IDXGISwapChain::Present (slot 8)
	assert.equal(callCom(swapChain, 8, [0, 0]), S_OK);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].api, 'dxgi');
	assert.equal(presented[0].hwnd, 0x1001);
	assert.equal(presented[0].width, 16);
	assert.equal(presented[0].height, 12);
});

test('libEGL.dll + libGLESv2.dll: full ANGLE lifecycle renders exact RGBA pixels on eglSwapBuffers', () => {
	const { mem, imports, win3d, presented, callStdcall } = createHarness();
	const hwnd = 0x2002;

	const dpy = callStdcall('libEGL.dll', 'eglGetDisplay', [0]);
	assert.notEqual(dpy, 0);

	const pMajor = mem.heapAlloc(4, true);
	const pMinor = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglInitialize', [dpy, pMajor, pMinor]), EGL_TRUE);
	assert.equal(mem.readU32(pMajor), 1);
	assert.equal(mem.readU32(pMinor), 5);

	const pConfig = mem.heapAlloc(4, true);
	const pNumConfig = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglChooseConfig', [dpy, 0, pConfig, 1, pNumConfig]), EGL_TRUE);
	const config = mem.readU32(pConfig);
	assert.notEqual(config, 0);
	assert.equal(mem.readU32(pNumConfig), 1);

	const pAttrVal = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglGetConfigAttrib', [dpy, config, EGL_BUFFER_SIZE, pAttrVal]), EGL_TRUE);
	assert.equal(mem.readU32(pAttrVal), 32);
	assert.equal(callStdcall('libEGL.dll', 'eglGetConfigAttrib', [dpy, config, EGL_RED_SIZE, pAttrVal]), EGL_TRUE);
	assert.equal(mem.readU32(pAttrVal), 8);

	const surface = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, config, hwnd, 0]);
	assert.notEqual(surface, 0);

	const ctx = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, config, 0, 0]);
	assert.notEqual(ctx, 0);

	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surface, surface, ctx]), EGL_TRUE);

	// Verify EGL and GLESv2 string & integer queries
	const eglVendorPtr = callStdcall('libEGL.dll', 'eglQueryString', [dpy, EGL_VENDOR]);
	assert.ok(mem.readCString(eglVendorPtr).includes('ANGLE'));
	const eglVersionPtr = callStdcall('libEGL.dll', 'eglQueryString', [dpy, EGL_VERSION]);
	assert.ok(mem.readCString(eglVersionPtr).includes('1.5'));

	const glVendorPtr = callStdcall('libGLESv2.dll', 'glGetString', [GL_VENDOR]);
	assert.ok(mem.readCString(glVendorPtr).includes('vibeOS'));
	const glRendererPtr = callStdcall('libGLESv2.dll', 'glGetString', [GL_RENDERER]);
	assert.ok(mem.readCString(glRendererPtr).includes('ANGLE'));

	callStdcall('libGLESv2.dll', 'glViewport', [0, 0, 32, 24]);
	const vpOut = mem.heapAlloc(16, true);
	callStdcall('libGLESv2.dll', 'glGetIntegerv', [GL_VIEWPORT, vpOut]);
	assert.deepEqual(
		[mem.readU32(vpOut), mem.readU32(vpOut + 4), mem.readU32(vpOut + 8), mem.readU32(vpOut + 12)],
		[0, 0, 32, 24],
	);
	const maxTexOut = mem.heapAlloc(4, true);
	callStdcall('libGLESv2.dll', 'glGetIntegerv', [GL_MAX_TEXTURE_SIZE, maxTexOut]);
	assert.equal(mem.readU32(maxTexOut), 8192);

	// Object generators, shader/program queries, framebuffer completeness, and arity-checked stubs
	const idsBuf = mem.heapAlloc(8, true);
	callStdcall('libGLESv2.dll', 'glGenFramebuffers', [2, idsBuf]);
	const fbo1 = mem.readU32(idsBuf);
	const fbo2 = mem.readU32(idsBuf + 4);
	assert.ok(fbo1 > 0 && fbo2 > fbo1);
	assert.equal(callStdcall('libGLESv2.dll', 'glIsFramebuffer', [fbo1]), 1);
	assert.equal(callStdcall('libGLESv2.dll', 'glIsFramebuffer', [0]), 0);
	assert.equal(callStdcall('libGLESv2.dll', 'glCheckFramebufferStatus', [0x8d40]), 0x8cd5);
	const shader = callStdcall('libGLESv2.dll', 'glCreateShader', [0x8b31]);
	const prog = callStdcall('libGLESv2.dll', 'glCreateProgram', []);
	assert.ok(shader > 0 && prog > 0);
	const statusOut = mem.heapAlloc(4, true);
	callStdcall('libGLESv2.dll', 'glGetShaderiv', [shader, 0x8b81, statusOut]);
	assert.equal(mem.readU32(statusOut), 1);
	callStdcall('libGLESv2.dll', 'glGetProgramiv', [prog, 0x8b82, statusOut]);
	assert.equal(mem.readU32(statusOut), 1);
	const rangeOut = mem.heapAlloc(8, true);
	const precOut = mem.heapAlloc(4, true);
	callStdcall('libGLESv2.dll', 'glGetShaderPrecisionFormat', [0x8b30, 0x8df2, rangeOut, precOut]);
	assert.equal(mem.readU32(rangeOut), 127);
	assert.equal(mem.readU32(precOut), 23);
	callStdcall('libGLESv2.dll', 'glTexParameteri', [0x0de1, 0x2801, 0x2601]);

	// Clear to exact RGBA (34, 136, 204, 255) and swap
	callStdcall('libGLESv2.dll', 'glClearColor', [
		f32Bits(34 / 255),
		f32Bits(136 / 255),
		f32Bits(204 / 255),
		f32Bits(1.0),
	]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	callStdcall('libGLESv2.dll', 'glFlush', []);
	callStdcall('libGLESv2.dll', 'glFinish', []);
	assert.equal(callStdcall('libGLESv2.dll', 'glGetError', []), GL_NO_ERROR);

	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surface]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);

	assert.equal(presented.length, 1);
	const fb = presented[0];
	assert.equal(fb.api, 'egl');
	assert.equal(fb.hwnd, hwnd);
	assert.equal(fb.width, 32);
	assert.equal(fb.height, 24);
	assert.deepEqual([fb.rgba[0], fb.rgba[1], fb.rgba[2], fb.rgba[3]], [34, 136, 204, 255]);
	const lastPixel = (32 * 24 - 1) * 4;
	assert.deepEqual(
		[fb.rgba[lastPixel], fb.rgba[lastPixel + 1], fb.rgba[lastPixel + 2], fb.rgba[lastPixel + 3]],
		[34, 136, 204, 255],
	);

	// Verify window framebuffer lookup matches
	const stored = win3d.getWindowFramebuffer(hwnd);
	assert.ok(stored);
	assert.deepEqual([stored.rgba[0], stored.rgba[1], stored.rgba[2], stored.rgba[3]], [34, 136, 204, 255]);

	// Verify pbuffer creation and eglGetProcAddress
	const pbufAttribs = mem.heapAlloc(20, true);
	mem.writeU32(pbufAttribs + 0, EGL_WIDTH);
	mem.writeU32(pbufAttribs + 4, 8);
	mem.writeU32(pbufAttribs + 8, EGL_HEIGHT);
	mem.writeU32(pbufAttribs + 12, 8);
	mem.writeU32(pbufAttribs + 16, EGL_NONE);
	const pbuf = callStdcall('libEGL.dll', 'eglCreatePbufferSurface', [dpy, config, pbufAttribs]);
	assert.notEqual(pbuf, 0);

	const procNamePtr = mem.allocStaticStringA('glClear');
	const procThunk = callStdcall('libEGL.dll', 'eglGetProcAddress', [procNamePtr]);
	const resolved = imports.resolve(procThunk);
	assert.ok(resolved);
	assert.equal(resolved.dllName, 'libglesv2.dll');
	assert.equal(resolved.funcName, 'glClear');

	// Cleanup
	assert.equal(callStdcall('libEGL.dll', 'eglDestroySurface', [dpy, pbuf]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglDestroySurface', [dpy, surface]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglDestroyContext', [dpy, ctx]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglTerminate', [dpy]), EGL_TRUE);
});

test('d2d1.dll + dwrite.dll: COM factories return valid vtables', () => {
	const { mem, callStdcall, callCom } = createHarness();

	// D2D1CreateFactory -> ID2D1Factory::GetDesktopDpi (slot 4)
	const ppD2d = mem.heapAlloc(4, true);
	assert.equal(callStdcall('d2d1.dll', 'D2D1CreateFactory', [0, 0, 0, ppD2d]), S_OK);
	const d2dFactory = mem.readU32(ppD2d);
	assert.notEqual(d2dFactory, 0);

	const pDpiX = mem.heapAlloc(4, true);
	const pDpiY = mem.heapAlloc(4, true);
	assert.equal(callCom(d2dFactory, 4, [pDpiX, pDpiY]), S_OK);
	assert.equal(mem.readF32(pDpiX), 96.0);
	assert.equal(mem.readF32(pDpiY), 96.0);
	assert.equal(callCom(d2dFactory, 1, []), 2); // AddRef
	assert.equal(callCom(d2dFactory, 2, []), 1); // Release

	// DWriteCreateFactory -> IDWriteFactory::GetSystemFontCollection (slot 3)
	const ppDwrite = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dwrite.dll', 'DWriteCreateFactory', [0, 0, ppDwrite]), S_OK);
	const dwFactory = mem.readU32(ppDwrite);
	assert.notEqual(dwFactory, 0);

	const ppCollection = mem.heapAlloc(4, true);
	assert.equal(callCom(dwFactory, 3, [ppCollection, 0]), S_OK);
	const collection = mem.readU32(ppCollection);
	assert.notEqual(collection, 0);
	assert.equal(callCom(collection, 3, []), 1); // GetFontFamilyCount
});

test('dwmapi.dll + shcore.dll: DwmIsCompositionEnabled, timing, and GetDpiForMonitor', async () => {
	const { mem, callStdcall, callPack } = createHarness();

	const pfEnabled = mem.heapAlloc(4, true);
	assert.equal(await callPack('dwmapi.dll', 'DwmIsCompositionEnabled', [pfEnabled]), S_OK);
	assert.equal(mem.readU32(pfEnabled), 1);

	assert.equal(callStdcall('dwmapi.dll', 'DwmExtendFrameIntoClientArea', [0x100, 0]), S_OK);
	assert.equal(callStdcall('dwmapi.dll', 'DwmFlush', []), S_OK);
	assert.equal(callStdcall('dwmapi.dll', 'DwmSetWindowAttribute', [0x100, 2, 0, 4]), S_OK);

	const attrBuf = mem.heapAlloc(4, true);
	mem.writeU32(attrBuf, 0xdeadbeef);
	assert.equal(callStdcall('dwmapi.dll', 'DwmGetWindowAttribute', [0x100, 2, attrBuf, 4]), S_OK);
	assert.equal(mem.readU32(attrBuf), 0);

	const timing = mem.heapAlloc(292, true);
	mem.writeU32(timing, 292);
	assert.equal(callStdcall('dwmapi.dll', 'DwmGetCompositionTimingInfo', [0, timing]), S_OK);
	assert.equal(mem.readU32(timing + 4), 60);
	assert.equal(mem.readU32(timing + 8), 1);

	// shcore.dll
	assert.equal(await callPack('shcore.dll', 'SetProcessDpiAwareness', [2]), S_OK);
	const pAware = mem.heapAlloc(4, true);
	assert.equal(callStdcall('shcore.dll', 'GetProcessDpiAwareness', [0, pAware]), S_OK);
	assert.equal(mem.readU32(pAware), 2);

	const pDpiX = mem.heapAlloc(4, true);
	const pDpiY = mem.heapAlloc(4, true);
	assert.equal(callStdcall('shcore.dll', 'GetDpiForMonitor', [0x1, 0, pDpiX, pDpiY]), S_OK);
	assert.equal(mem.readU32(pDpiX), 96);
	assert.equal(mem.readU32(pDpiY), 96);

	const pScale = mem.heapAlloc(4, true);
	assert.equal(callStdcall('shcore.dll', 'GetScaleFactorForMonitor', [0x1, pScale]), S_OK);
	assert.equal(mem.readU32(pScale), 100);
});

test('vulkan-1.dll: vkCreateInstance, vkEnumeratePhysicalDevices, vkGetPhysicalDeviceProperties', async () => {
	const { mem, imports, callStdcall, callPack } = createHarness();

	const pName = mem.allocStaticStringA('vkEnumeratePhysicalDevices');
	const procThunk = await callPack('vulkan-1.dll', 'vkGetInstanceProcAddr', [0, pName]);
	const entry = imports.resolve(procThunk);
	assert.ok(entry);
	assert.equal(entry.dllName, 'vulkan-1.dll');
	assert.equal(entry.funcName, 'vkEnumeratePhysicalDevices');

	const pInstance = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vulkan-1.dll', 'vkCreateInstance', [0, 0, pInstance]), VK_SUCCESS);
	const instance = mem.readU32(pInstance);
	assert.notEqual(instance, 0);

	const pCount = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vulkan-1.dll', 'vkEnumeratePhysicalDevices', [instance, pCount, 0]), VK_SUCCESS);
	assert.equal(mem.readU32(pCount), 1);

	const pDevices = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('vulkan-1.dll', 'vkEnumeratePhysicalDevices', [instance, pCount, pDevices]),
		VK_SUCCESS,
	);
	const physDev = mem.readU32(pDevices);
	assert.notEqual(physDev, 0);

	const pProps = mem.heapAlloc(824, true);
	callStdcall('vulkan-1.dll', 'vkGetPhysicalDeviceProperties', [physDev, pProps]);
	assert.equal(mem.readU32(pProps + 0), VK_API_VERSION_1_3);
	assert.equal(mem.readCString(pProps + 20, 256), 'vibeOS WebGPU Vulkan 1.3 Bridge');

	const pDevice = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vulkan-1.dll', 'vkCreateDevice', [physDev, 0, 0, pDevice]), VK_SUCCESS);
	const device = mem.readU32(pDevice);
	assert.notEqual(device, 0);

	callStdcall('vulkan-1.dll', 'vkDestroyDevice', [device, 0]);
	callStdcall('vulkan-1.dll', 'vkDestroyInstance', [instance, 0]);
});

test('dwrite.dll: IDWriteFactory::GetGdiInterop, LOGFONT round-trip, and IDWriteBitmapRenderTarget', () => {
	const { mem, callStdcall, callCom } = createHarness();

	const ppDwrite = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dwrite.dll', 'DWriteCreateFactory', [0, 0, ppDwrite]), S_OK);
	const dwFactory = mem.readU32(ppDwrite);

	// IDWriteFactory::GetGdiInterop (slot 17)
	const ppInterop = mem.heapAlloc(4, true);
	assert.equal(callCom(dwFactory, 17, [ppInterop]), S_OK);
	const gdiInterop = mem.readU32(ppInterop);
	assert.notEqual(gdiInterop, 0);

	// QueryInterface for IID_IDWriteGdiInterop {1edd9491-9853-4299-898f-6432983b6f3a}
	const iid = mem.heapAlloc(16, true);
	mem.writeU32(iid + 0, 0x1edd9491);
	mem.writeU16(iid + 4, 0x9853);
	mem.writeU16(iid + 6, 0x4299);
	const ppQi = mem.heapAlloc(4, true);
	assert.equal(callCom(gdiInterop, 0, [iid, ppQi]), S_OK);
	assert.equal(mem.readU32(ppQi), gdiInterop);
	assert.equal(callCom(gdiInterop, 2, []), 1); // Release QI ref

	// Unknown IID returns E_NOINTERFACE
	const badIid = mem.heapAlloc(16, true);
	mem.writeU32(badIid, 0xdeadbeef);
	assert.equal(callCom(gdiInterop, 0, [badIid, ppQi]), 0x80004002);

	// CreateFontFromLOGFONT (slot 3) with lfWeight=700, lfItalic=1, face="Consolas"
	const lfIn = mem.heapAlloc(92, true);
	mem.writeU32(lfIn + 0, (-16) >>> 0);
	mem.writeU32(lfIn + 16, 700);
	mem.writeU8(lfIn + 20, 1);
	const face = 'Consolas';
	for (let i = 0; i < face.length; i++) mem.writeU16(lfIn + 28 + i * 2, face.charCodeAt(i));

	const ppFont = mem.heapAlloc(4, true);
	assert.equal(callCom(gdiInterop, 3, [lfIn, ppFont]), S_OK);
	const font = mem.readU32(ppFont);
	assert.notEqual(font, 0);
	assert.equal(callCom(font, 4, []), 700); // GetWeight
	assert.equal(callCom(font, 6, []), 2); // GetStyle = ITALIC

	// ConvertFontToLOGFONT (slot 4)
	const lfOut = mem.heapAlloc(92, true);
	const pIsSys = mem.heapAlloc(4, true);
	assert.equal(callCom(gdiInterop, 4, [font, lfOut, pIsSys]), S_OK);
	assert.equal(mem.readI32(lfOut + 16), 700);
	assert.equal(mem.readWString(lfOut + 28, 32), 'Consolas');
	assert.equal(mem.readU32(pIsSys), 1);

	// CreateFontFaceFromHdc (slot 6) & ConvertFontFaceToLOGFONT (slot 5)
	const ppFace = mem.heapAlloc(4, true);
	assert.equal(callCom(gdiInterop, 6, [0x1234, ppFace]), S_OK);
	const fontFace = mem.readU32(ppFace);
	assert.notEqual(fontFace, 0);
	assert.equal(callCom(fontFace, 3, []), 1); // GetType = TRUETYPE
	assert.equal(callCom(gdiInterop, 5, [fontFace, lfOut]), S_OK);
	assert.equal(mem.readWString(lfOut + 28, 32), 'Segoe UI');

	// CreateBitmapRenderTarget (slot 7)
	const ppRt = mem.heapAlloc(4, true);
	assert.equal(callCom(gdiInterop, 7, [0, 128, 64, ppRt]), S_OK);
	const rt = mem.readU32(ppRt);
	assert.notEqual(rt, 0);
	assert.notEqual(callCom(rt, 4, []), 0); // GetMemoryDC

	const pSize = mem.heapAlloc(8, true);
	assert.equal(callCom(rt, 9, [pSize]), S_OK); // GetSize
	assert.equal(mem.readU32(pSize), 128);
	assert.equal(mem.readU32(pSize + 4), 64);

	assert.equal(callCom(rt, 10, [256, 32]), S_OK); // Resize
	assert.equal(callCom(rt, 9, [pSize]), S_OK);
	assert.equal(mem.readU32(pSize), 256);
	assert.equal(mem.readU32(pSize + 4), 32);

	assert.equal(callCom(rt, 6, [f32Bits(2.0)]), S_OK); // SetPixelsPerDip
	assert.equal(callCom(rt, 5, []), f32Bits(2.0)); // GetPixelsPerDip

	const pTx = mem.heapAlloc(24, true);
	assert.equal(callCom(rt, 7, [pTx]), S_OK); // GetCurrentTransform
	assert.equal(mem.readF32(pTx + 0), 1.0);
	assert.equal(mem.readF32(pTx + 12), 1.0);
});

test('libGLESv2.dll: scissor clear, readPixels, buffers, textures, and program/fbo state', () => {
	const { mem, callStdcall } = createHarness();
	const dpy = callStdcall('libEGL.dll', 'eglGetDisplay', [0]);
	callStdcall('libEGL.dll', 'eglInitialize', [dpy, 0, 0]);
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	callStdcall('libEGL.dll', 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]);
	const cfg = mem.readU32(pCfg);
	const surf = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x3333, 0]);
	const ctx = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]);

	// Clear full surface to black, then scissor-clear (0,0,2,2) to red
	callStdcall('libGLESv2.dll', 'glClearColor', [f32Bits(0), f32Bits(0), f32Bits(0), f32Bits(1)]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	callStdcall('libGLESv2.dll', 'glEnable', [0x0c11]); // GL_SCISSOR_TEST
	assert.equal(callStdcall('libGLESv2.dll', 'glIsEnabled', [0x0c11]), 1);
	callStdcall('libGLESv2.dll', 'glScissor', [0, 0, 2, 2]);
	callStdcall('libGLESv2.dll', 'glClearColor', [f32Bits(1), f32Bits(0), f32Bits(0), f32Bits(1)]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);

	const pxBuf = mem.heapAlloc(16, true);
	callStdcall('libGLESv2.dll', 'glReadPixels', [1, 1, 2, 1, 0x1908, 0x1401, pxBuf]);
	assert.deepEqual(Array.from(mem.readBytes(pxBuf, 8)), [255, 0, 0, 255, 0, 0, 0, 255]);

	// Buffer & texture state tracking
	const ids = mem.heapAlloc(4, true);
	callStdcall('libGLESv2.dll', 'glGenBuffers', [1, ids]);
	const vbo = mem.readU32(ids);
	callStdcall('libGLESv2.dll', 'glBindBuffer', [0x8892, vbo]);
	const src = mem.heapAlloc(16, true);
	callStdcall('libGLESv2.dll', 'glBufferData', [0x8892, 16, src, 0x88e4]);
	callStdcall('libGLESv2.dll', 'glBufferSubData', [0x8892, 0, 8, src]);
	callStdcall('libGLESv2.dll', 'glDeleteBuffers', [1, ids]);

	callStdcall('libGLESv2.dll', 'glGenTextures', [1, ids]);
	const tex = mem.readU32(ids);
	callStdcall('libGLESv2.dll', 'glBindTexture', [0x0de1, tex]);
	callStdcall('libGLESv2.dll', 'glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, src]);
	callStdcall('libGLESv2.dll', 'glDeleteTextures', [1, ids]);

	callStdcall('libGLESv2.dll', 'glUseProgram', [1]);
	callStdcall('libGLESv2.dll', 'glBindFramebuffer', [0x8d40, 1]);
	callStdcall('libGLESv2.dll', 'glDisable', [0x0c11]);
	assert.equal(callStdcall('libGLESv2.dll', 'glIsEnabled', [0x0c11]), 0);
});

test('libEGL.dll keeps eglMakeCurrent isolated per guest TID (GUI thread vs QSGRenderThread)', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const presented = [];
	let currentTid = 1204; // GUI thread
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

	const EGL_TRUE = 1;
	const dpy = callStdcall('libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(callStdcall('libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const cfgOut = mem.heapAlloc(4, true);
	const numCfg = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglChooseConfig', [dpy, 0, cfgOut, 1, numCfg]), EGL_TRUE);
	const cfg = mem.readU32(cfgOut);
	const surf = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x10078, 0]);
	const ctx = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);

	// QSGRenderThread (tid 1248) makes (surf, ctx) current.
	currentTid = 1248;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentContext', []), ctx);

	// GUI thread (tid 1204) releases its own context: must NOT clobber QSGRenderThread (tid 1248).
	currentTid = 1204;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, 0, 0, 0]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentContext', []), 0);

	// Switch back to QSGRenderThread (tid 1248): context, surface, clear, and eglSwapBuffers stay intact.
	currentTid = 1248;
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentContext', []), ctx);
	assert.equal(callStdcall('libEGL.dll', 'eglGetCurrentDisplay', []), dpy);
	callStdcall('libGLESv2.dll', 'glClearColor', [f32Bits(0), f32Bits(0.5), f32Bits(1), f32Bits(1)]);
	callStdcall('libGLESv2.dll', 'glClear', [GL_COLOR_BUFFER_BIT]);
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].hwnd, 0x10078);
	assert.deepEqual(Array.from(presented[0].rgba.slice(0, 4)), [0, 128, 255, 255]);
});

test('Win3dEngine.getEglStats tracks EGL lifecycle counters, hwnds, tids, and lastEglError', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	let currentTid = 1204;
	const engine = new Win3dEngine(imports, {
		defaultWidth: 16,
		defaultHeight: 16,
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
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	assert.equal(callStdcall('libEGL.dll', 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]), EGL_TRUE);
	const cfg = mem.readU32(pCfg);
	const surf1 = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x10074, 0]);
	const surf2 = callStdcall('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x10078, 0]);
	const ctx = callStdcall('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);

	currentTid = 1248;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surf1, surf1, ctx]), EGL_TRUE);
	currentTid = 1204;
	assert.equal(callStdcall('libEGL.dll', 'eglMakeCurrent', [dpy, surf2, surf2, ctx]), EGL_TRUE);

	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surf1]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, surf2]), EGL_TRUE);
	assert.equal(callStdcall('libEGL.dll', 'eglDestroySurface', [dpy, surf2]), EGL_TRUE);

	// Trigger EGL_BAD_SURFACE and read it via eglGetError; lastEglError preserves the recorded error.
	assert.equal(callStdcall('libEGL.dll', 'eglSwapBuffers', [dpy, 0xdead_beef]), EGL_FALSE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetError', []), EGL_BAD_SURFACE);

	// Trigger EGL_BAD_DISPLAY as well.
	assert.equal(callStdcall('libEGL.dll', 'eglInitialize', [0xbad0_0000, 0, 0]), EGL_FALSE);
	assert.equal(callStdcall('libEGL.dll', 'eglGetError', []), EGL_BAD_DISPLAY);

	const stats = engine.getEglStats();
	assert.equal(stats.eglInitializeCount, 2);
	assert.equal(stats.eglChooseConfigCount, 1);
	assert.equal(stats.eglCreateWindowSurfaceCount, 2);
	assert.deepEqual(stats.eglCreateWindowSurfaceHwnds, [0x10074, 0x10078]);
	assert.equal(stats.eglMakeCurrentCount, 2);
	assert.deepEqual(stats.eglMakeCurrentTids, [1248, 1204]);
	assert.equal(stats.eglSwapBuffersCount, 3);
	assert.deepEqual(stats.eglSwapBuffersHwnds, [0x10074, 0x10078]);
	assert.equal(stats.eglDestroySurfaceCount, 1);
	assert.equal(stats.eglGetErrorCount, 2);
	assert.equal(stats.lastEglError, EGL_BAD_DISPLAY);
});

test('WebGL2EglBackend exposes shaderCompileCount, shaderCompileErrors, lastGlError, and swapBuffersCount', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let shaderSeq = 1;
	let failNextShader = false;
	let queuedError = 0x0502; // GL_INVALID_OPERATION
	const glStub = {
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		createShader: () => ({ id: shaderSeq++, ok: !failNextShader }),
		compileShader: () => {},
		getShaderParameter: (shader) => shader.ok,
		getShaderInfoLog: (shader) => (shader.ok ? '' : 'ERROR: 0:1: syntax error'),
		getError: () => {
			const err = queuedError;
			queuedError = 0;
			return err;
		},
		drawArrays: () => {},
		pixelStorei: () => {},
		readPixels: (_x, _y, _w, _h, _fmt, _type, out) => {
			out.fill(0x7f);
		},
		bindFramebuffer: () => {},
	};

	const backend = new WebGL2EglBackend(4, 4, glStub);
	const callStdcall = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	const shOk = callStdcall('glCreateShader', [0x8b31]);
	callStdcall('glCompileShader', [shOk]);

	failNextShader = true;
	const shBad = callStdcall('glCreateShader', [0x8b30]);
	callStdcall('glCompileShader', [shBad]);

	callStdcall('glDrawArrays', [4, 0, 3]);
	assert.equal(callStdcall('glGetError', []), 0x0502);
	assert.equal(callStdcall('glGetError', []), 0);

	const swapped = backend.swapBuffers(4, 4);
	assert.ok(swapped);

	assert.equal(backend.contextCreateCount, 1);
	assert.equal(backend.contextLostCount, 0);
	assert.equal(backend.shaderCompileCount, 2);
	assert.deepEqual(backend.shaderCompileErrors, ['ERROR: 0:1: syntax error']);
	assert.equal(backend.totalDraws, 1);
	assert.equal(backend.lastGlError, 0x0502);
	assert.equal(backend.swapBuffersCount, 1);

	const stats = backend.getStats();
	assert.equal(stats.active, true);
	assert.equal(stats.shaderCompileCount, 2);
	assert.deepEqual(stats.shaderCompileErrors, ['ERROR: 0:1: syntax error']);
	assert.equal(stats.drawCount, 1);
	assert.equal(stats.lastGlError, 0x0502);
	assert.equal(stats.contextCreateCount, 1);
	assert.equal(stats.contextLostCount, 0);
	assert.equal(stats.swapBuffersCount, 1);
});

test('WebGL2EglBackend mirrors dual-target buffers across ARRAY_BUFFER and ELEMENT_ARRAY_BUFFER without WebGL2 target conflict', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextBufId = 1;
	const created = [];
	const deleted = [];
	let boundArray = null;
	let boundElement = null;
	const glStub = {
		createBuffer: () => {
			const b = { id: nextBufId++, boundKind: null, bytes: null };
			created.push(b);
			return b;
		},
		deleteBuffer: (b) => {
			if (b) deleted.push(b.id);
		},
		bindBuffer: (target, b) => {
			if (b) {
				const kind = target === 0x8893 ? 'element' : 'array';
				if (b.boundKind && b.boundKind !== kind) {
					throw new Error(`WebGL2 target conflict: buffer ${b.id} bound as ${b.boundKind} then ${kind}`);
				}
				b.boundKind = kind;
			}
			if (target === 0x8893) boundElement = b;
			else if (target === 0x8892) boundArray = b;
		},
		bufferData: (target, data) => {
			const b = target === 0x8893 ? boundElement : boundArray;
			assert.ok(b, `bufferData target 0x${target.toString(16)} must have a bound buffer`);
			b.bytes = typeof data === 'number' ? new Uint8Array(data) : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
		},
		bufferSubData: (target, offset, data) => {
			const b = target === 0x8893 ? boundElement : boundArray;
			assert.ok(b && b.bytes, `bufferSubData target 0x${target.toString(16)} must have allocated storage`);
			b.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
		},
	};

	const backend = new WebGL2EglBackend(4, 4, glStub);
	const callStdcall = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	const pBuf = mem.heapAlloc(4, true);
	callStdcall('glGenBuffers', [1, pBuf]);
	const guestBuf = mem.readU32(pBuf);
	assert.ok(guestBuf > 0);

	// Bind as ARRAY_BUFFER and upload initial bytes (Qt QSGBatchRenderer uploads vertices/indices on one VBO)
	callStdcall('glBindBuffer', [0x8892, guestBuf]);
	const payload = mem.heapAlloc(8, true);
	mem.writeU32(payload, 0x00010000);
	mem.writeU32(payload + 4, 0x00030002);
	callStdcall('glBufferData', [0x8892, 8, payload, 0x88e4]);

	// Now bind the same guest buffer ID to ELEMENT_ARRAY_BUFFER: must allocate a distinct mirror WebGLBuffer with identical bytes.
	callStdcall('glBindBuffer', [0x8893, guestBuf]);
	assert.ok(boundArray && boundElement);
	assert.notEqual(boundArray.id, boundElement.id);
	assert.deepEqual(Array.from(boundElement.bytes), [0, 0, 1, 0, 2, 0, 3, 0]);

	// glBufferSubData on ARRAY_BUFFER must also update the ELEMENT_ARRAY_BUFFER mirror.
	const patch = mem.heapAlloc(4, true);
	mem.writeU32(patch, 0x00050004);
	callStdcall('glBufferSubData', [0x8892, 4, 4, patch]);
	assert.deepEqual(Array.from(boundArray.bytes), [0, 0, 1, 0, 4, 0, 5, 0]);
	assert.deepEqual(Array.from(boundElement.bytes), [0, 0, 1, 0, 4, 0, 5, 0]);

	// glDeleteBuffers must delete both the array buffer and the element mirror.
	callStdcall('glDeleteBuffers', [1, pBuf]);
	assert.ok(deleted.includes(boundArray.id));
	assert.ok(deleted.includes(boundElement.id));
});

test('WebGL2EglBackend packs strided GL_UNPACK_ROW_LENGTH/SKIP_ROWS/SKIP_PIXELS uploads in JS without forwarding to WebGL2', () => {
	const mem = new GuestMemory(128, 128);
	const cpu = new X86Cpu(mem);
	const pixelStoreCalls = [];
	let uploaded = null;
	const glStub = {
		UNPACK_ALIGNMENT: 0x0cf5,
		pixelStorei: (pname, param) => {
			if (pname === 0x0cf2 || pname === 0x0cf3 || pname === 0x0cf4) {
				throw new Error(`Must not forward unpack pname 0x${pname.toString(16)} to WebGL2`);
			}
			pixelStoreCalls.push([pname, param]);
		},
		texSubImage2D: (_target, _level, _x, _y, width, height, _format, _type, data) => {
			uploaded = { width, height, bytes: Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) };
		},
		getError: () => 0,
	};

	const backend = new WebGL2EglBackend(4, 4, glStub);
	const callStdcall = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	// 4x3 RGBA source texture (row stride = 4 px = 16 bytes); upload 2x2 sub-rect at (skipPixels=1, skipRows=1).
	const srcPtr = mem.heapAlloc(4 * 3 * 4, true);
	for (let y = 0; y < 3; y++) {
		for (let x = 0; x < 4; x++) {
			const off = srcPtr + (y * 4 + x) * 4;
			mem.writeU8(off + 0, y * 10 + x);
			mem.writeU8(off + 1, 0xa0);
			mem.writeU8(off + 2, 0xb0);
			mem.writeU8(off + 3, 0xff);
		}
	}

	callStdcall('glPixelStorei', [0x0cf2, 4]); // GL_UNPACK_ROW_LENGTH
	callStdcall('glPixelStorei', [0x0cf3, 1]); // GL_UNPACK_SKIP_ROWS
	callStdcall('glPixelStorei', [0x0cf4, 1]); // GL_UNPACK_SKIP_PIXELS
	callStdcall('glTexSubImage2D', [0x0de1, 0, 0, 0, 2, 2, 0x1908, 0x1401, srcPtr]);

	assert.ok(uploaded);
	assert.equal(uploaded.width, 2);
	assert.equal(uploaded.height, 2);
	assert.deepEqual(uploaded.bytes, [
		11, 0xa0, 0xb0, 0xff, 12, 0xa0, 0xb0, 0xff,
		21, 0xa0, 0xb0, 0xff, 22, 0xa0, 0xb0, 0xff,
	]);
	// Temporary UNPACK_ALIGNMENT=1 must be restored to 4.
	assert.deepEqual(pixelStoreCalls, [
		[0x0cf5, 1],
		[0x0cf5, 4],
	]);
	assert.equal(callStdcall('glGetError', []), 0);
});

test('WebGL2EglBackend unbinds and restores FBO-attached textures during draw to prevent feedback loop 0x502', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextFb = 1;
	let nextTex = 1;
	let activeUnit = 0x84c0;
	const boundTexByUnit = new Map();
	let drawSawTex0 = undefined;
	const glStub = {
		TEXTURE_2D: 0x0de1,
		ELEMENT_ARRAY_BUFFER: 0x8893,
		STREAM_DRAW: 0x88e0,
		createFramebuffer: () => ({ id: nextFb++ }),
		deleteFramebuffer: () => {},
		bindFramebuffer: () => {},
		framebufferTexture2D: () => {},
		createTexture: () => ({ id: nextTex++ }),
		deleteTexture: () => {},
		activeTexture: (unit) => {
			activeUnit = unit;
		},
		bindTexture: (_target, tex) => {
			boundTexByUnit.set(activeUnit, tex);
		},
		createBuffer: () => ({ id: 1 }),
		bindBuffer: () => {},
		bufferData: () => {},
		drawElements: () => {
			drawSawTex0 = boundTexByUnit.get(0x84c0) ?? null;
		},
		getError: () => 0,
	};

	const backend = new WebGL2EglBackend(4, 4, glStub);
	const callStdcall = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	const pFb = mem.heapAlloc(4, true);
	const pTex = mem.heapAlloc(4, true);
	callStdcall('glGenFramebuffers', [1, pFb]);
	callStdcall('glGenTextures', [1, pTex]);
	const fbId = mem.readU32(pFb);
	const texId = mem.readU32(pTex);

	callStdcall('glBindFramebuffer', [0x8d40, fbId]);
	callStdcall('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, texId, 0]);
	callStdcall('glActiveTexture', [0x84c0]);
	callStdcall('glBindTexture', [0x0de1, texId]);
	assert.ok(boundTexByUnit.get(0x84c0) !== null);

	const pIdx = mem.heapAlloc(12, true);
	callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
	assert.equal(drawSawTex0, null, 'glDrawElements must unbind feedback-loop texture attached to bound FBO');
	assert.ok(boundTexByUnit.get(0x84c0) !== null, 'glDrawElements must restore bound texture after draw');
});

test('WebGL2EglBackend unbinds unused feedback unit when active shader samples a different unit', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextFb = 1;
	let nextTex = 1;
	let nextProg = 1;
	let activeUnit = 0x84c0;
	let copyCalls = 0;
	const boundTexByUnit = new Map();
	let drawSawTex0 = undefined;
	const samplerLoc = { name: 'qt_Texture' };
	const glStub = {
		TEXTURE_2D: 0x0de1,
		ELEMENT_ARRAY_BUFFER: 0x8893,
		STREAM_DRAW: 0x88e0,
		UNPACK_ALIGNMENT: 0x0cf5,
		createFramebuffer: () => ({ id: nextFb++ }),
		deleteFramebuffer: () => {},
		bindFramebuffer: () => {},
		framebufferTexture2D: () => {},
		createTexture: () => ({ id: nextTex++ }),
		deleteTexture: () => {},
		activeTexture: (unit) => {
			activeUnit = unit;
		},
		bindTexture: (_target, tex) => {
			boundTexByUnit.set(activeUnit, tex);
		},
		texImage2D: () => {},
		texParameteri: () => {},
		pixelStorei: () => {},
		copyTexImage2D: () => {
			copyCalls++;
		},
		createProgram: () => ({ id: nextProg++ }),
		linkProgram: () => {},
		deleteProgram: () => {},
		useProgram: () => {},
		getProgramParameter: (_prog, pname) => {
			if (pname === 0x8b82) return true; // GL_LINK_STATUS
			if (pname === 0x8b86) return 1; // GL_ACTIVE_UNIFORMS
			return 0;
		},
		getActiveUniform: () => ({ name: 'qt_Texture', size: 1, type: 0x8b5e /* GL_SAMPLER_2D */ }),
		getUniformLocation: (_prog, name) => (name === 'qt_Texture' ? samplerLoc : null),
		getUniform: (_prog, loc) => (loc === samplerLoc ? 1 : 0),
		createBuffer: () => ({ id: 1 }),
		bindBuffer: () => {},
		bufferData: () => {},
		drawElements: () => {
			drawSawTex0 = boundTexByUnit.get(0x84c0) ?? null;
		},
		getError: () => 0,
	};

	const backend = new WebGL2EglBackend(32, 24, glStub);
	const callStdcall = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};

	const progId = callStdcall('glCreateProgram', []);
	callStdcall('glLinkProgram', [progId]);
	callStdcall('glUseProgram', [progId]);

	const pFb = mem.heapAlloc(4, true);
	const pTex = mem.heapAlloc(4, true);
	callStdcall('glGenFramebuffers', [1, pFb]);
	callStdcall('glGenTextures', [1, pTex]);
	const fbId = mem.readU32(pFb);
	const texId = mem.readU32(pTex);

	callStdcall('glActiveTexture', [0x84c0]);
	callStdcall('glBindTexture', [0x0de1, texId]);
	callStdcall('glTexImage2D', [0x0de1, 0, 0x1908, 16, 12, 0, 0x1908, 0x1401, 0]);
	const originalTexObj = boundTexByUnit.get(0x84c0);

	callStdcall('glBindFramebuffer', [0x8d40, fbId]);
	callStdcall('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, texId, 0]);

	const pIdx = mem.heapAlloc(12, true);
	callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
	assert.equal(drawSawTex0, null, 'unused feedback unit should still be unbound to null');
	assert.equal(copyCalls, 0, 'unused feedback unit must not allocate or copy ping-pong texture');
	assert.equal(boundTexByUnit.get(0x84c0), originalTexObj, 'original texture must be restored after draw');
});

test('WebGL2EglBackend ping-pong copies FBO into scratch texture when active shader samples feedback unit and restores original texture', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextFb = 1;
	let nextTex = 1;
	let nextProg = 1;
	let activeUnit = 0x84c0;
	let activeUniformCalls = 0;
	let samplerUnit = 0;
	const copyFullCalls = [];
	const copySubCalls = [];
	const readFbBinds = [];
	const boundTexByUnit = new Map();
	let drawSawTex0 = undefined;
	const samplerLoc = { name: 'source' };
	const origWarn = console.warn;
	const warnings = [];
	console.warn = (...args) => warnings.push(args.join(' '));
	try {
		const glStub = {
			TEXTURE_2D: 0x0de1,
			ELEMENT_ARRAY_BUFFER: 0x8893,
			STREAM_DRAW: 0x88e0,
			UNPACK_ALIGNMENT: 0x0cf5,
			createFramebuffer: () => ({ id: nextFb++ }),
			deleteFramebuffer: () => {},
			bindFramebuffer: (target, fb) => {
				if (target === 0x8ca8) readFbBinds.push(fb?.id ?? 0);
			},
			framebufferTexture2D: () => {},
			createTexture: () => ({ id: nextTex++ }),
			deleteTexture: () => {},
			activeTexture: (unit) => {
				activeUnit = unit;
			},
			bindTexture: (_target, tex) => {
				boundTexByUnit.set(activeUnit, tex);
			},
			texImage2D: () => {},
			texParameteri: () => {},
			pixelStorei: () => {},
			copyTexImage2D: (target, level, fmt, x, y, w, h, border) => {
				copyFullCalls.push({ target, level, fmt, x, y, w, h, border, tex: boundTexByUnit.get(activeUnit) });
			},
			copyTexSubImage2D: (target, level, xoff, yoff, x, y, w, h) => {
				copySubCalls.push({ target, level, xoff, yoff, x, y, w, h, tex: boundTexByUnit.get(activeUnit) });
			},
			createProgram: () => ({ id: nextProg++ }),
			linkProgram: () => {},
			deleteProgram: () => {},
			useProgram: () => {},
			getProgramParameter: (_prog, pname) => {
				if (pname === 0x8b82) return true; // GL_LINK_STATUS
				if (pname === 0x8b86) return 1; // GL_ACTIVE_UNIFORMS
				return 0;
			},
			getActiveUniform: () => {
				activeUniformCalls++;
				return { name: 'source', size: 1, type: 0x8b5e /* GL_SAMPLER_2D */ };
			},
			getUniformLocation: (_prog, name) => (name === 'source' ? samplerLoc : null),
			getUniform: (_prog, loc) => (loc === samplerLoc ? samplerUnit : -1),
			createBuffer: () => ({ id: 1 }),
			bindBuffer: () => {},
			bufferData: () => {},
			drawElements: () => {
				drawSawTex0 = boundTexByUnit.get(0x84c0) ?? null;
			},
			getError: () => 0,
		};

		const backend = new WebGL2EglBackend(32, 24, glStub);
		const callStdcall = (fn, args = []) => {
			const sp = 0x001f_f000;
			cpu.regs[4] = sp;
			mem.writeU32(sp, 0x0040_1234);
			for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
			const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
			const returnStdcall = (c, ret, argc) => {
				c.regs[0] = ret >>> 0;
				c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
			};
			assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
			return cpu.regs[0] >>> 0;
		};

		const progId = callStdcall('glCreateProgram', []);
		callStdcall('glLinkProgram', [progId]);
		callStdcall('glUseProgram', [progId]);

		const pFb = mem.heapAlloc(4, true);
		const pTex = mem.heapAlloc(4, true);
		callStdcall('glGenFramebuffers', [1, pFb]);
		callStdcall('glGenTextures', [1, pTex]);
		const fbId = mem.readU32(pFb);
		const texId = mem.readU32(pTex);

		callStdcall('glActiveTexture', [0x84c0]);
		callStdcall('glBindTexture', [0x0de1, texId]);
		callStdcall('glTexImage2D', [0x0de1, 0, 0x1908, 16, 12, 0, 0x1908, 0x1401, 0]);
		const originalTexObj = boundTexByUnit.get(0x84c0);

		// Bind as DRAW_FRAMEBUFFER only to verify READ_FRAMEBUFFER swap and restore.
		callStdcall('glBindFramebuffer', [0x8ca9, fbId]);
		callStdcall('glFramebufferTexture2D', [0x8ca9, 0x8ce0, 0x0de1, texId, 0]);

		const pIdx = mem.heapAlloc(12, true);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);

		assert.ok(drawSawTex0 !== null, 'sampled feedback unit must bind scratch texture, not null');
		assert.notEqual(drawSawTex0, originalTexObj, 'scratch texture must be distinct from FBO attachment');
		assert.equal(boundTexByUnit.get(0x84c0), originalTexObj, 'original texture must be restored after draw');
		assert.equal(copyFullCalls.length, 1);
		assert.deepEqual(
			{ fmt: copyFullCalls[0].fmt, w: copyFullCalls[0].w, h: copyFullCalls[0].h, tex: copyFullCalls[0].tex },
			{ fmt: 0x1908, w: 16, h: 12, tex: drawSawTex0 },
		);
		assert.deepEqual(readFbBinds, [1, 0], 'READ_FRAMEBUFFER must switch to draw FBO for copy and restore');
		assert.equal(activeUniformCalls, 1);
		assert.ok(
			warnings.some(
				(w) =>
					w.includes('[webgl2-egl-feedback]') &&
					w.includes(`fb=${fbId}`) &&
					w.includes(`texId=${texId}`) &&
					w.includes('unit=0') &&
					w.includes(`prog=${progId}`) &&
					w.includes('sampled=true') &&
					w.includes('w=16') &&
					w.includes('h=12'),
			),
			`Expected [webgl2-egl-feedback] log, got: ${JSON.stringify(warnings)}`,
		);

		// Second draw with same dimensions uses cached sampler locations and copyTexSubImage2D.
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(activeUniformCalls, 1, 'sampler uniform reflection must be cached per linked program');
		assert.equal(copyFullCalls.length, 1, 'scratch texture should not be reallocated for same dimensions');
		assert.equal(copySubCalls.length, 1, 'subsequent draws at same size should use copyTexSubImage2D');
		assert.equal(copySubCalls[0].w, 16);
		assert.equal(copySubCalls[0].h, 12);
		assert.equal(boundTexByUnit.get(0x84c0), originalTexObj);

		// Re-linking invalidates the sampler cache so updated uniform reflection runs again.
		samplerUnit = 2;
		callStdcall('glLinkProgram', [progId]);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(activeUniformCalls, 2, 'glLinkProgram must invalidate cached sampler uniform locations');
		assert.equal(drawSawTex0, null, 'after uniform moves to unit 2, unit 0 should unbind to null');
		assert.equal(boundTexByUnit.get(0x84c0), originalTexObj);
	} finally {
		console.warn = origWarn;
	}
});

test('Win3dEngine exportEglState/importEglState preserves displays, surfaces, contexts, per-TID current state, and counters', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	let tid1 = 1204;
	const engine1 = new Win3dEngine(imports, {
		defaultWidth: 32,
		defaultHeight: 24,
		getCurrentTid: () => tid1,
	});
	const makeCaller = (eng) => (dll, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(eng.dispatch(dll, fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const call1 = makeCaller(engine1);

	const dpy = call1('libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(call1('libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	assert.equal(call1('libEGL.dll', 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]), EGL_TRUE);
	const cfg = mem.readU32(pCfg);
	const winSurf = call1('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x10080, 0]);
	const pbufAttribs = mem.heapAlloc(20, true);
	mem.writeU32(pbufAttribs + 0, EGL_WIDTH);
	mem.writeU32(pbufAttribs + 4, 16);
	mem.writeU32(pbufAttribs + 8, EGL_HEIGHT);
	mem.writeU32(pbufAttribs + 12, 12);
	mem.writeU32(pbufAttribs + 16, EGL_NONE);
	const pbufSurf = call1('libEGL.dll', 'eglCreatePbufferSurface', [dpy, cfg, pbufAttribs]);
	const ctx = call1('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);

	tid1 = 1248;
	assert.equal(call1('libEGL.dll', 'eglMakeCurrent', [dpy, winSurf, winSurf, ctx]), EGL_TRUE);
	tid1 = 1204;
	assert.equal(call1('libEGL.dll', 'eglMakeCurrent', [dpy, pbufSurf, pbufSurf, ctx]), EGL_TRUE);

	const serialized = JSON.parse(JSON.stringify(engine1.exportEglState()));
	assert.equal(serialized.eglDisplays.length, 1);
	assert.equal(serialized.eglSurfaces.length, 2);
	assert.equal(serialized.eglContexts.length, 1);
	assert.equal(serialized.eglCurrentByTid.length, 2);

	const presented2 = [];
	let tid2 = 1248;
	const engine2 = new Win3dEngine(new HleImportRegistry(), {
		defaultWidth: 32,
		defaultHeight: 24,
		onPresent: (f) => presented2.push(f),
		getCurrentTid: () => tid2,
	});
	engine2.importEglState(serialized);
	const call2 = makeCaller(engine2);

	// Per-TID current state restored cleanly.
	tid2 = 1248;
	assert.equal(call2('libEGL.dll', 'eglGetCurrentDisplay', []), dpy);
	assert.equal(call2('libEGL.dll', 'eglGetCurrentContext', []), ctx);

	// eglMakeCurrent, eglQuerySurface, and eglSwapBuffers succeed immediately with zero EGL_BAD_DISPLAY.
	assert.equal(call2('libEGL.dll', 'eglMakeCurrent', [dpy, winSurf, winSurf, ctx]), EGL_TRUE);
	assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);

	const pVal = mem.heapAlloc(4, true);
	assert.equal(call2('libEGL.dll', 'eglQuerySurface', [dpy, winSurf, EGL_WIDTH, pVal]), EGL_TRUE);
	assert.equal(mem.readU32(pVal), 32);
	assert.equal(call2('libEGL.dll', 'eglQuerySurface', [dpy, winSurf, EGL_HEIGHT, pVal]), EGL_TRUE);
	assert.equal(mem.readU32(pVal), 24);
	assert.equal(call2('libEGL.dll', 'eglQuerySurface', [dpy, pbufSurf, EGL_WIDTH, pVal]), EGL_TRUE);
	assert.equal(mem.readU32(pVal), 16);
	assert.equal(call2('libEGL.dll', 'eglQuerySurface', [dpy, pbufSurf, EGL_HEIGHT, pVal]), EGL_TRUE);
	assert.equal(mem.readU32(pVal), 12);

	assert.equal(call2('libEGL.dll', 'eglSwapBuffers', [dpy, winSurf]), EGL_TRUE);
	assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
	assert.equal(presented2.length, 1);
	assert.equal(presented2[0].hwnd, 0x10080);

	// Handle allocator stays past restored handles so new objects do not collide.
	const newSurf = call2('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x10084, 0]);
	assert.ok(newSurf !== 0 && newSurf !== winSurf && newSurf !== pbufSurf && newSurf !== dpy && newSurf !== ctx);
	assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);

	const stats = engine2.getEglStats();
	assert.equal(stats.eglInitializeCount, 1);
	assert.equal(stats.eglChooseConfigCount, 1);
	assert.equal(stats.eglCreateWindowSurfaceCount, 2);
	assert.equal(stats.eglMakeCurrentCount, 3);
	assert.equal(stats.eglSwapBuffersCount, 1);
});

test('Win3dEngine emits EGL_CONTEXT_LOST (0x300e) once on eglMakeCurrent after importEglState onto empty WebGL2EglBackend', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const makeCaller = (eng) => (dll, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(eng.dispatch(dll, fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const makeGlStub = () => ({
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		createShader: () => ({ id: 1 }),
		pixelStorei: () => {},
		readPixels: (_x, _y, _w, _h, _fmt, _type, out) => {
			out.fill(0x22);
		},
		bindFramebuffer: () => {},
		getError: () => 0,
	});

	const engine1 = new Win3dEngine(new HleImportRegistry(), {
		defaultWidth: 1402,
		defaultHeight: 735,
		getCurrentTid: () => 1248,
	});
	const call1 = makeCaller(engine1);
	const dpy = call1('libEGL.dll', 'eglGetDisplay', [0]);
	assert.equal(call1('libEGL.dll', 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	assert.equal(call1('libEGL.dll', 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]), EGL_TRUE);
	const cfg = mem.readU32(pCfg);
	const surf = call1('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x20001, 0]);
	const ctx = call1('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(call1('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);

	const snapshot = JSON.parse(JSON.stringify(engine1.exportEglState()));
	const origWarn = console.warn;
	const warnings = [];
	console.warn = (...args) => warnings.push(args.join(' '));
	try {
		const presented = [];
		const emptyBackend = new WebGL2EglBackend(640, 480, makeGlStub());
		assert.equal(emptyBackend.hasGlObjects, false);

		const engine2 = new Win3dEngine(new HleImportRegistry(), {
			defaultWidth: 1402,
			defaultHeight: 735,
			getWindowSize: () => ({ width: 1402, height: 735 }),
			getCurrentTid: () => 1248,
			onPresent: (f) => presented.push(f),
			webgl2Backend: emptyBackend,
		});
		engine2.importEglState(snapshot);
		const call2 = makeCaller(engine2);

		// Releasing context (ctx=0) must NOT consume the one-shot EGL_CONTEXT_LOST.
		assert.equal(call2('libEGL.dll', 'eglMakeCurrent', [dpy, 0, 0, 0]), EGL_TRUE);
		assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);

		// First real eglMakeCurrent onto the fresh empty backend emits EGL_CONTEXT_LOST (0x300e).
		assert.equal(call2('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_FALSE);
		assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_CONTEXT_LOST);
		assert.equal(engine2.getEglStats().lastEglError, EGL_CONTEXT_LOST);
		assert.ok(
			warnings.some((w) => w.includes('[egl-context-lost]') && w.includes('1402x735')),
			`Expected [egl-context-lost] warning with live size, got: ${JSON.stringify(warnings)}`,
		);

		// Subsequent eglMakeCurrent and eglSwapBuffers succeed cleanly (one-shot).
		assert.equal(call2('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);
		assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
		assert.equal(call2('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
		assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
		assert.equal(presented.length, 1);
		assert.equal(presented[0].width, 1402);
		assert.equal(presented[0].height, 735);

		// If the guest skips eglMakeCurrent and calls eglSwapBuffers directly after restore, emit once there.
		const emptyBackend2 = new WebGL2EglBackend(640, 480, makeGlStub());
		const engine3 = new Win3dEngine(new HleImportRegistry(), {
			defaultWidth: 1402,
			defaultHeight: 735,
			getWindowSize: () => ({ width: 1402, height: 735 }),
			getCurrentTid: () => 1248,
			webgl2Backend: emptyBackend2,
		});
		engine3.importEglState(snapshot);
		const call3 = makeCaller(engine3);
		assert.equal(call3('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_FALSE);
		assert.equal(call3('libEGL.dll', 'eglGetError', []), EGL_CONTEXT_LOST);
		assert.equal(call3('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
		assert.equal(call3('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);

		// Even if pre-swap GL calls populate hasGlObjects on the fresh backend after importEglState(),
		// eglSwapBuffers must still emit EGL_CONTEXT_LOST once without blitting a blank frame.
		const preSwapPresented = [];
		const preSwapBackend = new WebGL2EglBackend(640, 480, makeGlStub());
		const engine3b = new Win3dEngine(new HleImportRegistry(), {
			defaultWidth: 1402,
			defaultHeight: 735,
			getWindowSize: () => ({ width: 1402, height: 735 }),
			getCurrentTid: () => 1248,
			onPresent: (f) => preSwapPresented.push(f),
			webgl2Backend: preSwapBackend,
		});
		engine3b.importEglState(snapshot);
		const call3b = makeCaller(engine3b);
		call3b('libGLESv2.dll', 'glCreateShader', [0x8b31]);
		assert.equal(preSwapBackend.hasGlObjects, true);
		assert.equal(call3b('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_FALSE);
		assert.equal(call3b('libEGL.dll', 'eglGetError', []), EGL_CONTEXT_LOST);
		assert.equal(preSwapPresented.length, 0, 'EGL_CONTEXT_LOST must not present a blank frame');
		assert.equal(call3b('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
		assert.equal(call3b('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
		assert.equal(preSwapPresented.length, 1);

		// If the WebGL2 backend already holds live GL objects, do NOT emit EGL_CONTEXT_LOST.
		const populatedBackend = new WebGL2EglBackend(1402, 735, makeGlStub());
		const callPop = makeCaller(new Win3dEngine(new HleImportRegistry(), { webgl2Backend: populatedBackend }));
		callPop('libGLESv2.dll', 'glCreateShader', [0x8b31]);
		assert.equal(populatedBackend.hasGlObjects, true);
		const engine4 = new Win3dEngine(new HleImportRegistry(), {
			defaultWidth: 1402,
			defaultHeight: 735,
			getCurrentTid: () => 1248,
			webgl2Backend: populatedBackend,
		});
		engine4.importEglState(snapshot);
		const call4 = makeCaller(engine4);
		assert.equal(call4('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);
		assert.equal(call4('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
	} finally {
		console.warn = origWarn;
	}
});

test('WebGL2EglBackend isolates per-(fbId, texId) ping-pong scratch textures across nested multi-FBO draws', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextFb = 1;
	let nextTex = 1;
	let nextProg = 1;
	let activeUnit = 0x84c0;
	const createdTextures = [];
	const deletedTextures = [];
	const copyFullCalls = [];
	const copySubCalls = [];
	const boundTexByUnit = new Map();
	const drawSawTex0 = [];
	const samplerLoc = { name: 'source' };
	const origWarn = console.warn;
	console.warn = () => {};
	try {
		const glStub = {
			TEXTURE_2D: 0x0de1,
			ELEMENT_ARRAY_BUFFER: 0x8893,
			STREAM_DRAW: 0x88e0,
			UNPACK_ALIGNMENT: 0x0cf5,
			createFramebuffer: () => ({ id: nextFb++ }),
			deleteFramebuffer: () => {},
			bindFramebuffer: () => {},
			framebufferTexture2D: () => {},
			createTexture: () => {
				const t = { id: nextTex++ };
				createdTextures.push(t);
				return t;
			},
			deleteTexture: (t) => {
				if (t) deletedTextures.push(t.id);
			},
			activeTexture: (unit) => {
				activeUnit = unit;
			},
			bindTexture: (_target, tex) => {
				boundTexByUnit.set(activeUnit, tex);
			},
			texImage2D: () => {},
			texParameteri: () => {},
			pixelStorei: () => {},
			copyTexImage2D: (_target, _level, fmt, _x, _y, w, h) => {
				copyFullCalls.push({ texId: boundTexByUnit.get(activeUnit)?.id ?? 0, fmt, w, h });
			},
			copyTexSubImage2D: (_target, _level, _xo, _yo, _x, _y, w, h) => {
				copySubCalls.push({ texId: boundTexByUnit.get(activeUnit)?.id ?? 0, w, h });
			},
			createProgram: () => ({ id: nextProg++ }),
			linkProgram: () => {},
			deleteProgram: () => {},
			useProgram: () => {},
			getProgramParameter: (_prog, pname) => {
				if (pname === 0x8b82) return true; // GL_LINK_STATUS
				if (pname === 0x8b86) return 1; // GL_ACTIVE_UNIFORMS
				return 0;
			},
			getActiveUniform: () => ({ name: 'source', size: 1, type: 0x8b5e /* GL_SAMPLER_2D */ }),
			getUniformLocation: (_prog, name) => (name === 'source' ? samplerLoc : null),
			getUniform: (_prog, loc) => (loc === samplerLoc ? 0 : -1),
			createBuffer: () => ({ id: 1 }),
			bindBuffer: () => {},
			bufferData: () => {},
			drawElements: () => {
				drawSawTex0.push(boundTexByUnit.get(0x84c0)?.id ?? 0);
			},
			getError: () => 0,
		};

		const backend = new WebGL2EglBackend(1402, 735, glStub);
		const callStdcall = (fn, args = []) => {
			const sp = 0x001f_f000;
			cpu.regs[4] = sp;
			mem.writeU32(sp, 0x0040_1234);
			for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
			const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
			const returnStdcall = (c, ret, argc) => {
				c.regs[0] = ret >>> 0;
				c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
			};
			assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
			return cpu.regs[0] >>> 0;
		};

		const progId = callStdcall('glCreateProgram', []);
		callStdcall('glLinkProgram', [progId]);
		callStdcall('glUseProgram', [progId]);

		const pFbs = mem.heapAlloc(8, true);
		const pTexs = mem.heapAlloc(8, true);
		callStdcall('glGenFramebuffers', [2, pFbs]);
		callStdcall('glGenTextures', [2, pTexs]);
		const fbOuter = mem.readU32(pFbs);
		const fbInner = mem.readU32(pFbs + 4);
		const texOuter = mem.readU32(pTexs);
		const texInner = mem.readU32(pTexs + 4);

		callStdcall('glActiveTexture', [0x84c0]);
		callStdcall('glBindTexture', [0x0de1, texOuter]);
		callStdcall('glTexImage2D', [0x0de1, 0, 0x1908, 1402, 735, 0, 0x1908, 0x1401, 0]);
		const outerTexGlId = boundTexByUnit.get(0x84c0).id;
		callStdcall('glBindFramebuffer', [0x8d40, fbOuter]);
		callStdcall('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, texOuter, 0]);

		callStdcall('glBindTexture', [0x0de1, texInner]);
		callStdcall('glTexImage2D', [0x0de1, 0, 0x1908, 256, 256, 0, 0x1908, 0x1401, 0]);
		const innerTexGlId = boundTexByUnit.get(0x84c0).id;
		callStdcall('glBindFramebuffer', [0x8d40, fbInner]);
		callStdcall('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, texInner, 0]);

		const pIdx = mem.heapAlloc(12, true);

		// Draw 1: outer layer (1402x735)
		callStdcall('glBindFramebuffer', [0x8d40, fbOuter]);
		callStdcall('glBindTexture', [0x0de1, texOuter]);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(boundTexByUnit.get(0x84c0).id, outerTexGlId);

		// Draw 2: nested inner layer (256x256)
		callStdcall('glBindFramebuffer', [0x8d40, fbInner]);
		callStdcall('glBindTexture', [0x0de1, texInner]);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(boundTexByUnit.get(0x84c0).id, innerTexGlId);

		// Draw 3: back to outer layer (1402x735) -> must reuse outer scratch with copyTexSubImage2D, no reallocation!
		callStdcall('glBindFramebuffer', [0x8d40, fbOuter]);
		callStdcall('glBindTexture', [0x0de1, texOuter]);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(boundTexByUnit.get(0x84c0).id, outerTexGlId);

		// Draw 4: back to inner layer (256x256) -> must reuse inner scratch with copyTexSubImage2D, no reallocation!
		callStdcall('glBindFramebuffer', [0x8d40, fbInner]);
		callStdcall('glBindTexture', [0x0de1, texInner]);
		callStdcall('glDrawElements', [0x5, 6, 0x1403, pIdx]);
		assert.equal(boundTexByUnit.get(0x84c0).id, innerTexGlId);

		const [scratchOuterId, scratchInnerId] = drawSawTex0;
		assert.notEqual(scratchOuterId, 0);
		assert.notEqual(scratchInnerId, 0);
		assert.notEqual(scratchOuterId, scratchInnerId, 'outer and inner FBOs must use distinct scratch textures');
		assert.equal(drawSawTex0[2], scratchOuterId);
		assert.equal(drawSawTex0[3], scratchInnerId);
		assert.equal(copyFullCalls.length, 2, 'each (fbId, texId) pair should allocate its scratch texture only once');
		assert.deepEqual(copyFullCalls, [
			{ texId: scratchOuterId, fmt: 0x1908, w: 1402, h: 735 },
			{ texId: scratchInnerId, fmt: 0x1908, w: 256, h: 256 },
		]);
		assert.deepEqual(copySubCalls, [
			{ texId: scratchOuterId, w: 1402, h: 735 },
			{ texId: scratchInnerId, w: 256, h: 256 },
		]);

		// Deleting fbOuter deletes its scratch texture without touching fbInner's scratch texture.
		callStdcall('glDeleteFramebuffers', [1, pFbs]);
		assert.ok(deletedTextures.includes(scratchOuterId), 'glDeleteFramebuffers must free outer scratch texture');
		assert.ok(!deletedTextures.includes(scratchInnerId), 'glDeleteFramebuffers must not free inner scratch texture');

		// Deleting texInner deletes its scratch texture.
		callStdcall('glDeleteTextures', [1, pTexs + 4]);
		assert.ok(deletedTextures.includes(scratchInnerId), 'glDeleteTextures must free inner scratch texture');
	} finally {
		console.warn = origWarn;
	}
});

test('Win3dEngine exportEglState/importEglState restores full WebGL2EglBackend state without emitting EGL_CONTEXT_LOST', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const makeCaller = (eng) => (dll, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(eng.dispatch(dll, fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const makeGlStub = (log) => {
		let nextObj = 1;
		return {
			UNPACK_ALIGNMENT: 0x0cf5,
			PACK_ALIGNMENT: 0x0d05,
			READ_FRAMEBUFFER: 0x8ca8,
			RGBA: 0x1908,
			UNSIGNED_BYTE: 0x1401,
			createShader: (type) => ({ id: nextObj++, type }),
			shaderSource: () => {},
			compileShader: (sh) => log?.push({ fn: 'compileShader', id: sh.id }),
			deleteShader: () => {},
			getShaderParameter: () => true,
			createProgram: () => ({ id: nextObj++ }),
			bindAttribLocation: (_p, idx, name) => log?.push({ fn: 'bindAttribLocation', idx, name }),
			attachShader: () => {},
			linkProgram: () => log?.push({ fn: 'linkProgram' }),
			getProgramParameter: () => true,
			useProgram: () => {},
			getUniformLocation: (_p, name) => ({ name }),
			uniform1i: (loc, val) => log?.push({ fn: 'uniform1i', name: loc.name, val }),
			createBuffer: () => ({ id: nextObj++ }),
			bindBuffer: () => {},
			bufferData: (_t, data) => log?.push({ fn: 'bufferData', len: data?.byteLength ?? data }),
			createTexture: () => ({ id: nextObj++ }),
			activeTexture: () => {},
			bindTexture: () => {},
			pixelStorei: () => {},
			texImage2D: (_t, _l, _if, w, h, _b, _f, _ty, px) => log?.push({ fn: 'texImage2D', w, h, len: px?.byteLength ?? 0 }),
			texParameteri: () => {},
			createFramebuffer: () => ({ id: nextObj++ }),
			bindFramebuffer: () => {},
			framebufferTexture2D: () => {},
			viewport: () => {},
			scissor: () => {},
			clearColor: () => {},
			enable: () => {},
			readPixels: (_x, _y, _w, _h, _f, _t, out) => out.fill(0x55),
			getError: () => 0,
		};
	};

	const backend1 = new WebGL2EglBackend(1402, 735, makeGlStub());
	const eng1 = new Win3dEngine(new HleImportRegistry(), {
		defaultWidth: 1402,
		defaultHeight: 735,
		getCurrentTid: () => 1248,
		webgl2Backend: backend1,
	});
	const call1 = makeCaller(eng1);
	const dpy = call1('libEGL.dll', 'eglGetDisplay', [0]);
	call1('libEGL.dll', 'eglInitialize', [dpy, 0, 0]);
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	call1('libEGL.dll', 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]);
	const cfg = mem.readU32(pCfg);
	const surf = call1('libEGL.dll', 'eglCreateWindowSurface', [dpy, cfg, 0x20001, 0]);
	const ctx = call1('libEGL.dll', 'eglCreateContext', [dpy, cfg, 0, 0]);
	call1('libEGL.dll', 'eglMakeCurrent', [dpy, surf, surf, ctx]);

	const vs = call1('libGLESv2.dll', 'glCreateShader', [0x8b31]);
	const fs = call1('libGLESv2.dll', 'glCreateShader', [0x8b30]);
	const pVsSrc = mem.allocStaticStringA('void main(){}');
	const pVsPtr = mem.heapAlloc(4, true);
	mem.writeU32(pVsPtr, pVsSrc);
	call1('libGLESv2.dll', 'glShaderSource', [vs, 1, pVsPtr, 0]);
	call1('libGLESv2.dll', 'glCompileShader', [vs]);
	call1('libGLESv2.dll', 'glShaderSource', [fs, 1, pVsPtr, 0]);
	call1('libGLESv2.dll', 'glCompileShader', [fs]);

	const prog = call1('libGLESv2.dll', 'glCreateProgram', []);
	call1('libGLESv2.dll', 'glAttachShader', [prog, vs]);
	call1('libGLESv2.dll', 'glAttachShader', [prog, fs]);
	call1('libGLESv2.dll', 'glBindAttribLocation', [prog, 0, mem.allocStaticStringA('aPos')]);
	call1('libGLESv2.dll', 'glLinkProgram', [prog]);
	call1('libGLESv2.dll', 'glUseProgram', [prog]);
	// Qt5 commonly deletes shaders immediately after link; snapshot restore must still relink the program.
	call1('libGLESv2.dll', 'glDeleteShader', [vs]);
	call1('libGLESv2.dll', 'glDeleteShader', [fs]);

	const locSampler = call1('libGLESv2.dll', 'glGetUniformLocation', [prog, mem.allocStaticStringA('uTex')]);
	assert.equal(locSampler, 1);
	call1('libGLESv2.dll', 'glUniform1i', [locSampler, 2]);

	const pTex = mem.heapAlloc(4, true);
	call1('libGLESv2.dll', 'glGenTextures', [1, pTex]);
	const tex = mem.readU32(pTex);
	call1('libGLESv2.dll', 'glBindTexture', [0x0de1, tex]);
	const pPx = mem.heapAlloc(16, true);
	mem.writeU32(pPx, 0xff112233);
	call1('libGLESv2.dll', 'glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, pPx]);

	const pBuf = mem.heapAlloc(4, true);
	call1('libGLESv2.dll', 'glGenBuffers', [1, pBuf]);
	const buf = mem.readU32(pBuf);
	call1('libGLESv2.dll', 'glBindBuffer', [0x8892, buf]);
	call1('libGLESv2.dll', 'glBufferData', [0x8892, 16, pPx, 0x88e4]);

	const pFb = mem.heapAlloc(4, true);
	call1('libGLESv2.dll', 'glGenFramebuffers', [1, pFb]);
	const fb = mem.readU32(pFb);
	call1('libGLESv2.dll', 'glBindFramebuffer', [0x8d40, fb]);
	call1('libGLESv2.dll', 'glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, tex, 0]);

	const snap = JSON.parse(JSON.stringify(eng1.exportEglState()));
	assert.ok(snap.webgl2, 'exportEglState must include webgl2 snapshot when GL objects exist');

	const replayLog = [];
	const backend2 = new WebGL2EglBackend(640, 480, makeGlStub(replayLog));
	const eng2 = new Win3dEngine(new HleImportRegistry(), {
		defaultWidth: 1402,
		defaultHeight: 735,
		getWindowSize: () => ({ width: 1402, height: 735 }),
		getCurrentTid: () => 1248,
		webgl2Backend: backend2,
	});
	eng2.importEglState(snap);
	const call2 = makeCaller(eng2);

	assert.equal(call2('libEGL.dll', 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
	assert.equal(call2('libEGL.dll', 'eglGetError', []), EGL_SUCCESS);
	assert.ok(replayLog.some((e) => e.fn === 'linkProgram'), 'restored program must be relinked');
	assert.ok(
		replayLog.some((e) => e.fn === 'uniform1i' && e.name === 'uTex' && e.val === 2),
		'sampler uniform1i value must be replayed on restore',
	);
	assert.ok(replayLog.some((e) => e.fn === 'texImage2D' && e.w === 2 && e.h === 2 && e.len === 16));
	assert.ok(replayLog.some((e) => e.fn === 'bufferData' && e.len === 16));
	assert.equal(call2('libGLESv2.dll', 'glGetUniformLocation', [prog, mem.allocStaticStringA('uTex')]), 1);
});

test('WebGL2EglBackend.swapBuffers reads pixels before resizing canvas so shrinking does not wipe the frame', () => {
	const events = [];
	const glStub = {
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		pixelStorei: () => {},
		bindFramebuffer: () => {},
		readPixels: (_x, _y, w, h, _fmt, _type, out) => {
			events.push({ fn: 'readPixels', w, h });
			out.fill(0xab);
		},
		getError: () => 0,
	};
	const backend = new WebGL2EglBackend(1022, 678, glStub);
	const origResize = backend.resize.bind(backend);
	backend.resize = (w, h) => {
		events.push({ fn: 'resize', w, h });
		return origResize(w, h);
	};
	const frame = backend.swapBuffers(1022, 673);
	assert.ok(frame);
	assert.equal(frame.width, 1022);
	assert.equal(frame.height, 673);
	assert.equal(frame.rgba[0], 0xab);
	assert.deepEqual(events, [
		{ fn: 'readPixels', w: 1022, h: 673 },
		{ fn: 'resize', w: 1022, h: 673 },
	]);
});

test('WebGL2EglBackend lazily shadows glTexImage2D(NULL) textures when populated via glTexSubImage2D', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextObj = 1;
	const uploaded = [];
	const makeGl = () => ({
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		createTexture: () => ({ id: nextObj++ }),
		bindTexture: () => {},
		activeTexture: () => {},
		pixelStorei: () => {},
		texImage2D: (_t, _l, _if, w, h, _b, _f, _ty, px) => {
			if (px) uploaded.push({ w, h, bytes: Array.from(px) });
		},
		texSubImage2D: () => {},
		bindBuffer: () => {},
		bindFramebuffer: () => {},
		useProgram: () => {},
		getError: () => 0,
	});
	const b1 = new WebGL2EglBackend(16, 16, makeGl());
	const call = (b, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(b.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const pTex = mem.heapAlloc(4, true);
	call(b1, 'glGenTextures', [1, pTex]);
	const tex = mem.readU32(pTex);
	call(b1, 'glBindTexture', [0x0de1, tex]);
	// Allocate 2x2 RGBA atlas with NULL pixels, then upload pixel at (1, 0).
	call(b1, 'glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, 0]);
	const pPx = mem.heapAlloc(4, true);
	mem.writeU32(pPx, 0xff332211);
	call(b1, 'glTexSubImage2D', [0x0de1, 0, 1, 0, 1, 1, 0x1908, 0x1401, pPx]);

	const snap = JSON.parse(JSON.stringify(b1.exportGlState()));
	const b2 = new WebGL2EglBackend(16, 16, makeGl());
	b2.importGlState(snap);
	assert.equal(uploaded.length, 1);
	assert.equal(uploaded[0].w, 2);
	assert.equal(uploaded[0].h, 2);
	assert.deepEqual(uploaded[0].bytes.slice(4, 8), [0x11, 0x22, 0x33, 0xff]);
});

test('WebGL2EglBackend.importGlState regenerates mipmaps for textures using mipmap min filters', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextObj = 1;
	let mipmapCalls = 0;
	const makeGl = () => ({
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		createTexture: () => ({ id: nextObj++ }),
		bindTexture: () => {},
		activeTexture: () => {},
		pixelStorei: () => {},
		texImage2D: () => {},
		texParameteri: () => {},
		generateMipmap: () => {
			mipmapCalls++;
		},
		bindBuffer: () => {},
		bindFramebuffer: () => {},
		useProgram: () => {},
		getError: () => 0,
	});
	const b1 = new WebGL2EglBackend(16, 16, makeGl());
	const call = (b, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(b.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const pTex = mem.heapAlloc(4, true);
	call(b1, 'glGenTextures', [1, pTex]);
	const tex = mem.readU32(pTex);
	call(b1, 'glBindTexture', [0x0de1, tex]);
	const pPx = mem.heapAlloc(16, true);
	mem.writeU32(pPx, 0xffffffff);
	call(b1, 'glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, pPx]);
	call(b1, 'glTexParameteri', [0x0de1, 0x2801 /* GL_TEXTURE_MIN_FILTER */, 0x2703 /* GL_LINEAR_MIPMAP_LINEAR */]);
	const snap = JSON.parse(JSON.stringify(b1.exportGlState()));
	const b2 = new WebGL2EglBackend(16, 16, makeGl());
	b2.importGlState(snap);
	assert.equal(mipmapCalls, 1, 'importGlState must call generateMipmap for GL_LINEAR_MIPMAP_LINEAR textures');
});

test('WebGL2EglBackend exportGlState/importGlState round-trips uniformValues and blendColor', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextObj = 1;
	const replayed = { u2f: [], u4f: [], m4: [], blendColor: [] };
	const makeGl = (capture) => ({
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		createProgram: () => ({ id: nextObj++ }),
		linkProgram: () => {},
		useProgram: () => {},
		getProgramParameter: (_p, pname) => (pname === 0x8b82 ? true : 0),
		getUniformLocation: (_p, name) => ({ name }),
		uniform2f: (loc, x, y) => { if (capture) replayed.u2f.push([loc.name, x, y]); },
		uniform4f: (loc, x, y, z, w) => { if (capture) replayed.u4f.push([loc.name, x, y, z, w]); },
		uniformMatrix4fv: (loc, transpose, val) => {
			if (capture) replayed.m4.push([loc.name, transpose, Array.from(val)]);
		},
		blendColor: (r, g, b, a) => { if (capture) replayed.blendColor.push([r, g, b, a]); },
		bindBuffer: () => {},
		bindFramebuffer: () => {},
		activeTexture: () => {},
		bindTexture: () => {},
		getError: () => 0,
	});
	const f32Bits = (v) => {
		const buf = new ArrayBuffer(4);
		new Float32Array(buf)[0] = v;
		return new Uint32Array(buf)[0] >>> 0;
	};
	const writeCStr = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		for (let i = 0; i < s.length; i++) mem.writeU8(p + i, s.charCodeAt(i));
		mem.writeU8(p + s.length, 0);
		return p;
	};
	const b1 = new WebGL2EglBackend(16, 16, makeGl(false));
	const call = (b, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(b.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const prog = call(b1, 'glCreateProgram', []);
	call(b1, 'glLinkProgram', [prog]);
	call(b1, 'glUseProgram', [prog]);
	const locScale = call(b1, 'glGetUniformLocation', [prog, writeCStr('textureScale')]);
	const locColor = call(b1, 'glGetUniformLocation', [prog, writeCStr('color')]);
	const locMat = call(b1, 'glGetUniformLocation', [prog, writeCStr('qt_Matrix')]);
	call(b1, 'glUniform2f', [locScale, f32Bits(0.25), f32Bits(0.5)]);
	call(b1, 'glUniform4f', [locColor, f32Bits(1), f32Bits(0.5), f32Bits(0.25), f32Bits(1)]);
	const pMat = mem.heapAlloc(64, true);
	for (let i = 0; i < 16; i++) mem.writeF32(pMat + i * 4, i === 0 || i === 5 || i === 10 || i === 15 ? 1 : 0);
	call(b1, 'glUniformMatrix4fv', [locMat, 1, 0, pMat]);
	call(b1, 'glBlendColor', [f32Bits(0.2), f32Bits(0.4), f32Bits(0.6), f32Bits(0.8)]);

	const snap = JSON.parse(JSON.stringify(b1.exportGlState()));
	const b2 = new WebGL2EglBackend(16, 16, makeGl(true));
	b2.importGlState(snap);
	assert.deepEqual(replayed.u2f, [['textureScale', 0.25, 0.5]]);
	assert.deepEqual(replayed.u4f, [['color', 1, 0.5, 0.25, 1]]);
	assert.equal(replayed.m4.length, 1);
	assert.equal(replayed.m4[0][0], 'qt_Matrix');
	assert.equal(replayed.m4[0][1], false);
	assert.equal(replayed.m4[0][2][0], 1);
	assert.equal(replayed.m4[0][2][5], 1);
	assert.equal(replayed.blendColor.length, 1);
	assert.ok(Math.abs(replayed.blendColor[0][0] - 0.2) < 1e-5);
	assert.ok(Math.abs(replayed.blendColor[0][3] - 0.8) < 1e-5);
});

test('Win3dEngine resizes WebGL2EglBackend on eglMakeCurrent/eglQuerySurface before draw when host window grows', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const presented = [];
	const liveSize = { width: 1022, height: 673 };
	const glStub = {
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		pixelStorei: () => {},
		bindFramebuffer: () => {},
		bindBuffer: () => {},
		activeTexture: () => {},
		bindTexture: () => {},
		useProgram: () => {},
		readPixels: (_x, _y, w, h, _fmt, _type, dst) => {
			dst.fill(0xff, 0, w * h * 4);
		},
		getError: () => 0,
	};
	const call = (engine, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(engine.dispatch('libEGL.dll', fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const engine = new Win3dEngine(imports, {
		getWindowSize: () => ({ ...liveSize }),
		onPresent: (frame) => presented.push({ width: frame.width, height: frame.height }),
		webgl2Backend: new WebGL2EglBackend(1022, 673, glStub),
	});
	const dpy = call(engine, 'eglGetDisplay', [0]);
	call(engine, 'eglInitialize', [dpy, 0, 0]);
	const pCfg = mem.heapAlloc(4, true);
	const pNum = mem.heapAlloc(4, true);
	call(engine, 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]);
	const cfg = mem.readU32(pCfg);
	const surf = call(engine, 'eglCreateWindowSurface', [dpy, cfg, 0x10078, 0]);
	const ctx = call(engine, 'eglCreateContext', [dpy, cfg, 0, 0]);
	call(engine, 'eglMakeCurrent', [dpy, surf, surf, ctx]);

	const snap = JSON.parse(JSON.stringify(engine.exportEglState()));
	const engine2 = new Win3dEngine(new HleImportRegistry(), {
		getWindowSize: () => ({ ...liveSize }),
		onPresent: (frame) => presented.push({ width: frame.width, height: frame.height }),
		webgl2Backend: new WebGL2EglBackend(1022, 673, glStub),
	});
	engine2.importEglState(snap);

	liveSize.width = 1438;
	liveSize.height = 872;
	call(engine2, 'eglMakeCurrent', [dpy, surf, surf, ctx]);
	call(engine2, 'eglSwapBuffers', [dpy, surf]);
	assert.deepEqual(presented[presented.length - 1], { width: 1438, height: 872 });
});

test('WebGL2EglBackend.glViewport resizes default FBO 0 canvas before draw but leaves offscreen FBOs untouched', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	let nextFb = 1;
	const glStub = {
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		viewport: () => {},
		createFramebuffer: () => ({ id: nextFb++ }),
		bindFramebuffer: () => {},
		pixelStorei: () => {},
		readPixels: (_x, _y, w, h, _fmt, _type, dst) => {
			dst.fill(0xff, 0, w * h * 4);
		},
		getError: () => 0,
	};
	const backend = new WebGL2EglBackend(1022, 673, glStub);
	const call = (fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(backend.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	// Calling glViewport on a non-zero FBO must NOT resize the default canvas.
	const pFb = mem.heapAlloc(4, true);
	call('glGenFramebuffers', [1, pFb]);
	const fbId = mem.readU32(pFb);
	call('glBindFramebuffer', [0x8d40, fbId]);
	call('glViewport', [0, 0, 512, 256]);
	const fboFrame = backend.swapBuffers(1022, 673);
	assert.equal(fboFrame.width, 1022);
	assert.equal(fboFrame.height, 673);

	// Calling glViewport(0, 0, 1438, 872) on default FBO 0 must resize immediately.
	call('glBindFramebuffer', [0x8d40, 0]);
	call('glViewport', [0, 0, 1438, 872]);
	const resizedFrame = backend.swapBuffers(1438, 872);
	assert.equal(resizedFrame.width, 1438);
	assert.equal(resizedFrame.height, 872);
});

test('WebGL2EglBackend.exportGlState reads back GPU-populated GL_RGBA textures created with NULL pixels', () => {
	const mem = new GuestMemory(8, 32);
	const cpu = new X86Cpu(mem);
	const uploaded = [];
	const expected = new Uint8Array([
		10, 20, 30, 255, 40, 50, 60, 255,
		70, 80, 90, 255, 100, 110, 120, 255,
	]);
	let nextTex = 1;
	let nextFb = 1;
	let attachedTex = null;
	let deletedFbs = 0;
	const makeGl = (recordUploads) => ({
		UNPACK_ALIGNMENT: 0x0cf5,
		PACK_ALIGNMENT: 0x0d05,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		pixelStorei: () => {},
		createTexture: () => ({ id: nextTex++ }),
		bindTexture: () => {},
		activeTexture: () => {},
		texParameteri: () => {},
		texImage2D: (_target, _lvl, internalformat, w, h, _border, fmt, type, pixels) => {
			if (recordUploads && pixels) {
				uploaded.push({ internalformat, w, h, fmt, type, data: Array.from(pixels) });
			}
		},
		createFramebuffer: () => ({ id: nextFb++ }),
		bindFramebuffer: () => {},
		framebufferTexture2D: (_target, _att, _texTarget, tex) => {
			attachedTex = tex;
		},
		checkFramebufferStatus: () => (attachedTex ? 0x8cd5 : 0x8cd6),
		readPixels: (_x, _y, w, h, _fmt, _type, dst) => {
			assert.equal(w, 2);
			assert.equal(h, 2);
			assert.ok(attachedTex);
			dst.set(expected);
		},
		deleteFramebuffer: () => {
			deletedFbs++;
		},
		useProgram: () => {},
		bindBuffer: () => {},
		getError: () => 0,
	});
	const b1 = new WebGL2EglBackend(16, 16, makeGl(false));
	const call = (b, fn, args = []) => {
		const sp = 0x001f_f000;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(b.dispatch(fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.regs[0] >>> 0;
	};
	const pTex = mem.heapAlloc(4, true);
	call(b1, 'glGenTextures', [1, pTex]);
	const texId = mem.readU32(pTex);
	call(b1, 'glBindTexture', [0x0de1, texId]);
	// Created with NULL pixels (like Qt5 glyph cache / FBO texture).
	call(b1, 'glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, 0]);

	const snap = JSON.parse(JSON.stringify(b1.exportGlState()));
	assert.equal(deletedFbs, 1);
	assert.ok(snap.textures.length === 1);
	assert.ok(snap.textures[0].pixelsB64 && snap.textures[0].pixelsB64.length > 0);

	const b2 = new WebGL2EglBackend(16, 16, makeGl(true));
	b2.importGlState(snap);
	assert.equal(uploaded.length, 1);
	assert.deepEqual(uploaded[0].data, Array.from(expected));
});
