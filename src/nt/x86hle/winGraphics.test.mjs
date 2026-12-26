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
const {
	Win32GraphicsEngine,
	GL_COLOR_BUFFER_BIT,
	GL_DEPTH_BUFFER_BIT,
	GL_DEPTH_TEST,
	GL_TEXTURE_2D,
	GL_RGBA,
	GL_UNSIGNED_BYTE,
	GL_TRIANGLES,
	GL_QUADS,
	GL_VENDOR,
	D3DCLEAR_TARGET,
	D3DPT_TRIANGLELIST,
	D3DFVF_XYZRHW,
	D3DFVF_DIFFUSE,
} = await import('./winGraphics.ts');

const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);
function f32Bits(v) {
	f32View[0] = v;
	return u32View[0] >>> 0;
}

const f64Buf = new ArrayBuffer(8);
const f64View = new Float64Array(f64Buf);
const f64U32 = new Uint32Array(f64Buf);
function f64Pair(v) {
	f64View[0] = v;
	return [f64U32[0] >>> 0, f64U32[1] >>> 0];
}

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const presented = [];
	const gfx = new Win32GraphicsEngine(imports, {
		defaultWidth: 64,
		defaultHeight: 64,
		onPresent: (frame) => {
			presented.push({
				api: frame.api,
				width: frame.width,
				height: frame.height,
				hwnd: frame.hwnd,
				rgba: new Uint8Array(frame.rgba),
			});
		},
		...options,
	});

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
		const handled = gfx.dispatch(dll, fn, cpu, mem, readArg, returnStdcall, returnCdecl);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, espBefore, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	}

	function callCom(objAddr, slotIndex, extraArgs = []) {
		const vtableAddr = mem.readU32(objAddr);
		const thunkAddr = mem.readU32(vtableAddr + slotIndex * 4);
		const entry = imports.resolve(thunkAddr);
		assert.ok(entry, `COM vtable slot ${slotIndex} did not resolve to a registered thunk`);
		return callStdcall(entry.dllName, entry.funcName, [objAddr, ...extraArgs]);
	}

	return { mem, cpu, imports, gfx, presented, callStdcall, callCom };
}

test('OpenGL glClear + glBegin(GL_TRIANGLES) + glVertex2f + glEnd renders exact colored RGBA pixels', () => {
	const { callStdcall, presented, mem } = createHarness();

	const hglrc = callStdcall('opengl32.dll', 'wglCreateContext', [0x1234]);
	assert.notEqual(hglrc, 0);
	assert.equal(callStdcall('opengl32.dll', 'wglMakeCurrent', [0x1234, hglrc]), 1);
	assert.equal(callStdcall('opengl32.dll', 'wglGetCurrentContext', []), hglrc);

	callStdcall('opengl32.dll', 'glViewport', [0, 0, 64, 64]);
	// Clear to dark blue (16, 32, 64, 255)
	callStdcall('opengl32.dll', 'glClearColor', [
		f32Bits(16 / 255),
		f32Bits(32 / 255),
		f32Bits(64 / 255),
		f32Bits(1.0),
	]);
	callStdcall('opengl32.dll', 'glClear', [GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT]);

	// Draw a solid red triangle covering the center (0, 0) in NDC
	callStdcall('opengl32.dll', 'glBegin', [GL_TRIANGLES]);
	callStdcall('opengl32.dll', 'glColor3ub', [255, 0, 0]);
	callStdcall('opengl32.dll', 'glVertex2f', [f32Bits(-0.5), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glVertex2f', [f32Bits(0.5), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glVertex2f', [f32Bits(0.0), f32Bits(0.5)]);
	callStdcall('opengl32.dll', 'glEnd', []);
	callStdcall('opengl32.dll', 'wglSwapBuffers', [0x1234]);

	assert.equal(presented.length, 1);
	const fb = presented[0];
	assert.equal(fb.api, 'opengl');
	assert.equal(fb.width, 64);
	assert.equal(fb.height, 64);

	// Corner pixel (2, 2) must be the clear color (16, 32, 64, 255)
	const cornerIdx = (2 * 64 + 2) * 4;
	assert.deepEqual(
		[fb.rgba[cornerIdx], fb.rgba[cornerIdx + 1], fb.rgba[cornerIdx + 2], fb.rgba[cornerIdx + 3]],
		[16, 32, 64, 255],
	);

	// Center pixel (32, 32) is inside the red triangle -> (255, 0, 0, 255)
	const centerIdx = (32 * 64 + 32) * 4;
	assert.deepEqual(
		[fb.rgba[centerIdx], fb.rgba[centerIdx + 1], fb.rgba[centerIdx + 2], fb.rgba[centerIdx + 3]],
		[255, 0, 0, 255],
	);

	// glGetString returns vendor string in guest memory
	const vendorPtr = callStdcall('opengl32.dll', 'glGetString', [GL_VENDOR]);
	assert.ok(mem.readCString(vendorPtr).includes('vibeOS'));
});

test('OpenGL 2D texture mapping, depth test, and GLU transforms render correctly', () => {
	const { callStdcall, mem, gfx } = createHarness();

	const hglrc = callStdcall('opengl32.dll', 'wglCreateContext', [0x2000]);
	callStdcall('opengl32.dll', 'wglMakeCurrent', [0x2000, hglrc]);
	callStdcall('opengl32.dll', 'glViewport', [0, 0, 32, 32]);
	callStdcall('opengl32.dll', 'glEnable', [GL_DEPTH_TEST]);
	callStdcall('opengl32.dll', 'glEnable', [GL_TEXTURE_2D]);
	callStdcall('opengl32.dll', 'glClearColor', [f32Bits(0), f32Bits(0), f32Bits(0), f32Bits(1)]);
	callStdcall('opengl32.dll', 'glClearDepth', f64Pair(1.0));
	callStdcall('opengl32.dll', 'glClear', [GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT]);

	// Upload a 1x1 green texture (0, 200, 50, 255)
	const texIdPtr = mem.heapAlloc(4, true);
	callStdcall('opengl32.dll', 'glGenTextures', [1, texIdPtr]);
	const texId = mem.readU32(texIdPtr);
	callStdcall('opengl32.dll', 'glBindTexture', [GL_TEXTURE_2D, texId]);
	const texPixels = mem.heapAlloc(4, true);
	mem.writeBytes(texPixels, new Uint8Array([0, 200, 50, 255]));
	callStdcall('opengl32.dll', 'glTexImage2D', [
		GL_TEXTURE_2D,
		0,
		GL_RGBA,
		1,
		1,
		0,
		GL_RGBA,
		GL_UNSIGNED_BYTE,
		texPixels,
	]);

	// Draw near textured quad at z = -0.5, then far red quad at z = 0.5 (should be occluded by depth test)
	callStdcall('opengl32.dll', 'glColor4f', [f32Bits(1), f32Bits(1), f32Bits(1), f32Bits(1)]);
	callStdcall('opengl32.dll', 'glBegin', [GL_QUADS]);
	callStdcall('opengl32.dll', 'glTexCoord2f', [f32Bits(0), f32Bits(0)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(-1), f32Bits(-1), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glTexCoord2f', [f32Bits(1), f32Bits(0)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(1), f32Bits(-1), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glTexCoord2f', [f32Bits(1), f32Bits(1)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(1), f32Bits(1), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glTexCoord2f', [f32Bits(0), f32Bits(1)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(-1), f32Bits(1), f32Bits(-0.5)]);
	callStdcall('opengl32.dll', 'glEnd', []);

	callStdcall('opengl32.dll', 'glDisable', [GL_TEXTURE_2D]);
	callStdcall('opengl32.dll', 'glColor3ub', [255, 0, 0]);
	callStdcall('opengl32.dll', 'glBegin', [GL_QUADS]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(-1), f32Bits(-1), f32Bits(0.5)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(1), f32Bits(-1), f32Bits(0.5)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(1), f32Bits(1), f32Bits(0.5)]);
	callStdcall('opengl32.dll', 'glVertex3f', [f32Bits(-1), f32Bits(1), f32Bits(0.5)]);
	callStdcall('opengl32.dll', 'glEnd', []);

	assert.deepEqual(gfx.getPixel(16, 16), [0, 200, 50, 255]);

	// Verify gluPerspective and gluLookAt execute cleanly with exact double stack pops
	callStdcall('glu32.dll', 'gluPerspective', [
		...f64Pair(60.0),
		...f64Pair(1.0),
		...f64Pair(0.1),
		...f64Pair(100.0),
	]);
	callStdcall('glu32.dll', 'gluLookAt', [
		...f64Pair(0), ...f64Pair(0), ...f64Pair(5),
		...f64Pair(0), ...f64Pair(0), ...f64Pair(0),
		...f64Pair(0), ...f64Pair(1), ...f64Pair(0),
	]);
});

test('D3D9 Direct3DCreate9 -> CreateDevice -> Clear(0xFF112233) -> Present fills exact RGBA pixels', () => {
	const { callStdcall, callCom, mem, presented } = createHarness();

	const d3d9 = callStdcall('d3d9.dll', 'Direct3DCreate9', [32]);
	assert.notEqual(d3d9, 0);

	// IDirect3D9::GetAdapterCount (slot 4)
	assert.equal(callCom(d3d9, 4), 1);

	// D3DPRESENT_PARAMETERS (width=32, height=32, format=21)
	const ppAddr = mem.heapAlloc(64, true);
	mem.writeU32(ppAddr, 32);
	mem.writeU32(ppAddr + 4, 32);
	mem.writeU32(ppAddr + 8, 21);

	const devOutPtr = mem.heapAlloc(4, true);
	// IDirect3D9::CreateDevice (slot 16)
	const hrCreate = callCom(d3d9, 16, [0, 1, 0x3000, 0x40, ppAddr, devOutPtr]);
	assert.equal(hrCreate, 0);
	const dev = mem.readU32(devOutPtr);
	assert.notEqual(dev, 0);

	// IDirect3DDevice9::Clear (slot 43): (Count=0, pRects=0, Flags=D3DCLEAR_TARGET, Color=0xFF112233, Z=1.0, Stencil=0)
	assert.equal(callCom(dev, 43, [0, 0, D3DCLEAR_TARGET, 0xff112233, f32Bits(1.0), 0]), 0);

	// IDirect3DDevice9::BeginScene (slot 41) & EndScene (slot 42)
	assert.equal(callCom(dev, 41), 0);
	assert.equal(callCom(dev, 42), 0);

	// IDirect3DDevice9::Present (slot 17)
	assert.equal(callCom(dev, 17, [0, 0, 0, 0]), 0);

	assert.equal(presented.length, 1);
	const fb = presented[0];
	assert.equal(fb.api, 'd3d9');
	assert.equal(fb.width, 32);
	assert.equal(fb.height, 32);
	for (let i = 0; i < fb.rgba.length; i += 4) {
		assert.equal(fb.rgba[i], 0x11);
		assert.equal(fb.rgba[i + 1], 0x22);
		assert.equal(fb.rgba[i + 2], 0x33);
		assert.equal(fb.rgba[i + 3], 0xff);
	}

	// Also verify DrawPrimitiveUP (slot 83) with D3DFVF_XYZRHW | D3DFVF_DIFFUSE
	callCom(dev, 89, [D3DFVF_XYZRHW | D3DFVF_DIFFUSE]); // SetFVF
	const vertsAddr = mem.heapAlloc(3 * 20, true);
	const verts = [
		[4, 4, 0.5, 1.0, 0xff00ff00],
		[28, 4, 0.5, 1.0, 0xff00ff00],
		[16, 28, 0.5, 1.0, 0xff00ff00],
	];
	for (let i = 0; i < 3; i++) {
		const base = vertsAddr + i * 20;
		mem.writeF32(base, verts[i][0]);
		mem.writeF32(base + 4, verts[i][1]);
		mem.writeF32(base + 8, verts[i][2]);
		mem.writeF32(base + 12, verts[i][3]);
		mem.writeU32(base + 16, verts[i][4]);
	}
	assert.equal(callCom(dev, 83, [D3DPT_TRIANGLELIST, 1, vertsAddr, 20]), 0);
	assert.equal(callCom(dev, 17, [0, 0, 0, 0]), 0);

	const fb2 = presented[1];
	const mid = (12 * 32 + 16) * 4;
	assert.deepEqual(
		[fb2.rgba[mid], fb2.rgba[mid + 1], fb2.rgba[mid + 2], fb2.rgba[mid + 3]],
		[0, 255, 0, 255],
	);
});

test('D3D11 D3D11CreateDeviceAndSwapChain -> ClearRenderTargetView -> Present fills exact RGBA pixels', () => {
	const { callStdcall, callCom, mem, presented } = createHarness();

	// DXGI_SWAP_CHAIN_DESC (width=16, height=16, format=28, hwnd=0x4000)
	const descAddr = mem.heapAlloc(60, true);
	mem.writeU32(descAddr, 16);
	mem.writeU32(descAddr + 4, 16);
	mem.writeU32(descAddr + 16, 28);
	mem.writeU32(descAddr + 44, 0x4000);

	const ppSc = mem.heapAlloc(4, true);
	const ppDev = mem.heapAlloc(4, true);
	const pFl = mem.heapAlloc(4, true);
	const ppCtx = mem.heapAlloc(4, true);

	const hr = callStdcall('d3d11.dll', 'D3D11CreateDeviceAndSwapChain', [
		0, 1, 0, 0, 0, 0, 7, descAddr, ppSc, ppDev, pFl, ppCtx,
	]);
	assert.equal(hr, 0);

	const sc = mem.readU32(ppSc);
	const dev = mem.readU32(ppDev);
	const ctx = mem.readU32(ppCtx);
	assert.notEqual(sc, 0);
	assert.notEqual(dev, 0);
	assert.notEqual(ctx, 0);

	// IDXGISwapChain::GetBuffer (slot 9)
	const ppBackBuf = mem.heapAlloc(4, true);
	assert.equal(callCom(sc, 9, [0, 0, ppBackBuf]), 0);
	const backBuf = mem.readU32(ppBackBuf);
	assert.notEqual(backBuf, 0);

	// ID3D11Device::CreateRenderTargetView (slot 9)
	const ppRtv = mem.heapAlloc(4, true);
	assert.equal(callCom(dev, 9, [backBuf, 0, ppRtv]), 0);
	const rtv = mem.readU32(ppRtv);
	assert.notEqual(rtv, 0);

	// ID3D11DeviceContext::OMSetRenderTargets (slot 33)
	callCom(ctx, 33, [1, ppRtv, 0]);

	// ID3D11DeviceContext::ClearRenderTargetView (slot 50) with (0x44, 0x88, 0xCC, 0xFF)
	const colorAddr = mem.heapAlloc(16, true);
	mem.writeF32(colorAddr, 0x44 / 255);
	mem.writeF32(colorAddr + 4, 0x88 / 255);
	mem.writeF32(colorAddr + 8, 0xcc / 255);
	mem.writeF32(colorAddr + 12, 1.0);
	callCom(ctx, 50, [rtv, colorAddr]);

	// IDXGISwapChain::Present (slot 8)
	assert.equal(callCom(sc, 8, [0, 0]), 0);

	assert.equal(presented.length, 1);
	const fb = presented[0];
	assert.equal(fb.api, 'd3d11');
	assert.equal(fb.width, 16);
	assert.equal(fb.height, 16);
	for (let i = 0; i < fb.rgba.length; i += 4) {
		assert.equal(fb.rgba[i], 0x44);
		assert.equal(fb.rgba[i + 1], 0x88);
		assert.equal(fb.rgba[i + 2], 0xcc);
		assert.equal(fb.rgba[i + 3], 0xff);
	}
});

test('DirectInput8Create keyboard/mouse state and XInputGetState report live game input', () => {
	const { callStdcall, callCom, mem, gfx } = createHarness();

	// DirectInput8Create
	const ppDi = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dinput8.dll', 'DirectInput8Create', [0x400000, 0x0800, 0, ppDi, 0]), 0);
	const di = mem.readU32(ppDi);
	assert.notEqual(di, 0);

	// GUID_SysKeyboard
	const kbGuid = mem.heapAlloc(16, true);
	mem.writeU32(kbGuid, 0x6f1d2b61);
	const ppKb = mem.heapAlloc(4, true);
	// IDirectInput8::CreateDevice (slot 3)
	assert.equal(callCom(di, 3, [kbGuid, ppKb, 0]), 0);
	const kbDev = mem.readU32(ppKb);

	// Acquire (slot 7), Poll (slot 25), GetDeviceState (slot 9)
	assert.equal(callCom(kbDev, 7), 0);
	assert.equal(callCom(kbDev, 25), 0);
	gfx.setKeyState(0x11, true); // DIK_W
	gfx.setKeyState(0x39, true); // DIK_SPACE

	const kbBuf = mem.heapAlloc(256, true);
	assert.equal(callCom(kbDev, 9, [256, kbBuf]), 0);
	assert.equal(mem.readU8(kbBuf + 0x11), 0x80);
	assert.equal(mem.readU8(kbBuf + 0x39), 0x80);
	assert.equal(mem.readU8(kbBuf + 0x1e), 0x00);

	// GUID_SysMouse
	const mouseGuid = mem.heapAlloc(16, true);
	mem.writeU32(mouseGuid, 0x6f1d2b60);
	const ppMouse = mem.heapAlloc(4, true);
	assert.equal(callCom(di, 3, [mouseGuid, ppMouse, 0]), 0);
	const mouseDev = mem.readU32(ppMouse);
	gfx.setMouseDelta(15, -7, 0x01, 120);

	const mouseBuf = mem.heapAlloc(16, true);
	assert.equal(callCom(mouseDev, 9, [16, mouseBuf]), 0);
	assert.equal(mem.readI32(mouseBuf), 15);
	assert.equal(mem.readI32(mouseBuf + 4), -7);
	assert.equal(mem.readI32(mouseBuf + 8), 120);
	assert.equal(mem.readU8(mouseBuf + 12), 0x80);
	assert.equal(mem.readU8(mouseBuf + 13), 0x00);

	// XInputGetState on xinput1_3.dll and xinput9_1_0.dll
	gfx.setGamepadState(0, {
		buttons: 0x1000, // XINPUT_GAMEPAD_A
		leftTrigger: 180,
		rightTrigger: 255,
		thumbLX: 12345,
		thumbLY: -5432,
	});
	const xStateBuf = mem.heapAlloc(16, true);
	assert.equal(callStdcall('xinput1_3.dll', 'XInputGetState', [0, xStateBuf]), 0);
	assert.equal(mem.readU16(xStateBuf + 4), 0x1000);
	assert.equal(mem.readU8(xStateBuf + 6), 180);
	assert.equal(mem.readU8(xStateBuf + 7), 255);
	assert.equal(mem.readI16(xStateBuf + 8), 12345);
	assert.equal(mem.readI16(xStateBuf + 10), -5432);

	// Unconnected controller slot 1 returns ERROR_DEVICE_NOT_CONNECTED (1167)
	assert.equal(callStdcall('xinput9_1_0.dll', 'XInputGetState', [1, xStateBuf]), 1167);
});

test('dwrite.dll: IDWriteFactory::GetGdiInterop returns S_OK and real IDWriteGdiInterop vtable', () => {
	const { callStdcall, callCom, mem } = createHarness();

	const ppFactory = mem.heapAlloc(4, true);
	assert.equal(callStdcall('dwrite.dll', 'DWriteCreateFactory', [0, 0, ppFactory]), 0);
	const factory = mem.readU32(ppFactory);
	assert.notEqual(factory, 0);

	// IDWriteFactory::GetGdiInterop (slot 17)
	const ppInterop = mem.heapAlloc(4, true);
	assert.equal(callCom(factory, 17, [ppInterop]), 0);
	const interop = mem.readU32(ppInterop);
	assert.notEqual(interop, 0);

	// CreateFontFromLOGFONT (slot 3) & ConvertFontToLOGFONT (slot 4)
	const lfIn = mem.heapAlloc(92, true);
	mem.writeU32(lfIn + 16, 600);
	const face = 'Arial';
	for (let i = 0; i < face.length; i++) mem.writeU16(lfIn + 28 + i * 2, face.charCodeAt(i));

	const ppFont = mem.heapAlloc(4, true);
	assert.equal(callCom(interop, 3, [lfIn, ppFont]), 0);
	const font = mem.readU32(ppFont);
	assert.notEqual(font, 0);
	assert.equal(callCom(font, 4, []), 600);

	const lfOut = mem.heapAlloc(92, true);
	const pSys = mem.heapAlloc(4, true);
	assert.equal(callCom(interop, 4, [font, lfOut, pSys]), 0);
	assert.equal(mem.readI32(lfOut + 16), 600);
	assert.equal(mem.readWString(lfOut + 28, 32), 'Arial');
	assert.equal(mem.readU32(pSys), 1);

	// CreateBitmapRenderTarget (slot 7) -> GetSize (slot 9) -> Resize (slot 10)
	const ppRt = mem.heapAlloc(4, true);
	assert.equal(callCom(interop, 7, [0, 64, 32, ppRt]), 0);
	const rt = mem.readU32(ppRt);
	assert.notEqual(rt, 0);
	assert.notEqual(callCom(rt, 4, []), 0);

	const pSize = mem.heapAlloc(8, true);
	assert.equal(callCom(rt, 9, [pSize]), 0);
	assert.equal(mem.readU32(pSize), 64);
	assert.equal(mem.readU32(pSize + 4), 32);

	assert.equal(callCom(rt, 10, [100, 50]), 0);
	assert.equal(callCom(rt, 9, [pSize]), 0);
	assert.equal(mem.readU32(pSize), 100);
	assert.equal(mem.readU32(pSize + 4), 50);
});

test('D3D11 ID3D11DeviceContext: DrawIndexed, scissor rects, UpdateSubresource, and CopyResource', () => {
	const { callStdcall, callCom, mem, presented } = createHarness();

	const descAddr = mem.heapAlloc(60, true);
	mem.writeU32(descAddr, 16);
	mem.writeU32(descAddr + 4, 16);
	mem.writeU32(descAddr + 16, 28);
	mem.writeU32(descAddr + 44, 0x5000);

	const ppSc = mem.heapAlloc(4, true);
	const ppDev = mem.heapAlloc(4, true);
	const ppCtx = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('d3d11.dll', 'D3D11CreateDeviceAndSwapChain', [
			0, 1, 0, 0, 0, 0, 7, descAddr, ppSc, ppDev, 0, ppCtx,
		]),
		0,
	);
	const sc = mem.readU32(ppSc);
	const dev = mem.readU32(ppDev);
	const ctx = mem.readU32(ppCtx);

	const ppBackBuf = mem.heapAlloc(4, true);
	callCom(sc, 9, [0, 0, ppBackBuf]);
	const backBuf = mem.readU32(ppBackBuf);
	const ppRtv = mem.heapAlloc(4, true);
	callCom(dev, 9, [backBuf, 0, ppRtv]);
	const rtv = mem.readU32(ppRtv);
	callCom(ctx, 33, [1, ppRtv, 0]); // OMSetRenderTargets

	// Clear to black
	const black = mem.heapAlloc(16, true);
	mem.writeF32(black + 12, 1.0);
	callCom(ctx, 50, [rtv, black]); // ClearRenderTargetView

	// Set viewport 16x16
	const vp = mem.heapAlloc(24, true);
	mem.writeF32(vp + 8, 16);
	mem.writeF32(vp + 12, 16);
	callCom(ctx, 44, [1, vp]); // RSSetViewports

	// Create VB with 3 NDC red vertices (stride 28)
	const vbData = mem.heapAlloc(3 * 28, true);
	const verts = [
		[-1, -1, 0.5, 1, 0, 0, 1],
		[1, -1, 0.5, 1, 0, 0, 1],
		[0, 1, 0.5, 1, 0, 0, 1],
	];
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 7; j++) mem.writeF32(vbData + i * 28 + j * 4, verts[i][j]);
	}
	const vbDesc = mem.heapAlloc(24, true);
	mem.writeU32(vbDesc, 3 * 28);
	const vbInit = mem.heapAlloc(12, true);
	mem.writeU32(vbInit, vbData);
	const ppVb = mem.heapAlloc(4, true);
	assert.equal(callCom(dev, 3, [vbDesc, vbInit, ppVb]), 0); // CreateBuffer

	// Create IB with [0, 1, 2] as R16_UINT (57)
	const ibData = mem.heapAlloc(8, true);
	mem.writeU16(ibData + 0, 0);
	mem.writeU16(ibData + 2, 1);
	mem.writeU16(ibData + 4, 2);
	const ibDesc = mem.heapAlloc(24, true);
	mem.writeU32(ibDesc, 8);
	const ibInit = mem.heapAlloc(12, true);
	mem.writeU32(ibInit, ibData);
	const ppIb = mem.heapAlloc(4, true);
	assert.equal(callCom(dev, 3, [ibDesc, ibInit, ppIb]), 0);

	// Bind VB + IB + DrawIndexed (slot 12)
	const pStride = mem.heapAlloc(4, true);
	mem.writeU32(pStride, 28);
	const pOff = mem.heapAlloc(4, true);
	callCom(ctx, 18, [0, 1, ppVb, pStride, pOff]); // IASetVertexBuffers
	callCom(ctx, 19, [mem.readU32(ppIb), 57, 0]); // IASetIndexBuffer

	// Verify IAGetIndexBuffer (slot 80)
	const ppIbOut = mem.heapAlloc(4, true);
	const pFmtOut = mem.heapAlloc(4, true);
	const pOffOut = mem.heapAlloc(4, true);
	callCom(ctx, 80, [ppIbOut, pFmtOut, pOffOut]);
	assert.equal(mem.readU32(ppIbOut), mem.readU32(ppIb));
	assert.equal(mem.readU32(pFmtOut), 57);

	// Restrict scissor to right half [8, 0, 16, 16]
	const rect = mem.heapAlloc(16, true);
	mem.writeU32(rect + 0, 8);
	mem.writeU32(rect + 4, 0);
	mem.writeU32(rect + 8, 16);
	mem.writeU32(rect + 12, 16);
	callCom(ctx, 45, [1, rect]); // RSSetScissorRects
	callCom(ctx, 12, [3, 0, 0]); // DrawIndexed
	callCom(ctx, 53, [0, 1, 0x3f800000, 0]); // ClearDepthStencilView

	// Present and check left pixel (4, 12) is clipped (black) while right pixel (10, 12) is red
	callCom(sc, 8, [0, 0]);
	const fb = presented[0];
	const leftIdx = (12 * 16 + 4) * 4;
	const rightIdx = (12 * 16 + 10) * 4;
	assert.deepEqual([fb.rgba[leftIdx], fb.rgba[leftIdx + 1], fb.rgba[leftIdx + 2]], [0, 0, 0]);
	assert.deepEqual([fb.rgba[rightIdx], fb.rgba[rightIdx + 1], fb.rgba[rightIdx + 2]], [255, 0, 0]);

	// UpdateSubresource (slot 48) + CopyResource (slot 47) between buffers
	const pSrc = mem.heapAlloc(8, true);
	mem.writeU32(pSrc, 0x11223344);
	callCom(ctx, 48, [mem.readU32(ppIb), 0, 0, pSrc, 8, 8]);
	const ppIb2 = mem.heapAlloc(4, true);
	assert.equal(callCom(dev, 3, [ibDesc, 0, ppIb2]), 0);
	callCom(ctx, 47, [mem.readU32(ppIb2), mem.readU32(ppIb)]);
	const pMapped = mem.heapAlloc(12, true);
	assert.equal(callCom(ctx, 14, [mem.readU32(ppIb2), 0, 1, 0, pMapped]), 0); // Map
	assert.equal(mem.readU32(mem.readU32(pMapped)), 0x11223344);
});

test('OpenGL32 VAO and GL3 core entrypoints pop exact stdcall args without WebGL2', () => {
	const { callStdcall, cpu, mem } = createHarness();
	const hglrc = callStdcall('opengl32.dll', 'wglCreateContext', [0x1234]);
	assert.equal(callStdcall('opengl32.dll', 'wglMakeCurrent', [0x1234, hglrc]), 1);

	const vaoPtr = mem.heapAlloc(8, true);
	const espBeforeGen = cpu.regs[4];
	callStdcall('opengl32.dll', 'glGenVertexArrays', [2, vaoPtr]);
	assert.equal(cpu.regs[4], espBeforeGen, 'glGenVertexArrays must pop 2 args');
	const vao1 = mem.readU32(vaoPtr);
	const vao2 = mem.readU32(vaoPtr + 4);
	assert.notEqual(vao1, 0);
	assert.notEqual(vao2, 0);
	assert.notEqual(vao1, vao2);

	assert.equal(callStdcall('opengl32.dll', 'glIsVertexArray', [vao1]), 1);
	assert.equal(callStdcall('opengl32.dll', 'glIsVertexArray', [0]), 0);

	const espBeforeBind = cpu.regs[4];
	callStdcall('opengl32.dll', 'glBindVertexArray', [vao1]);
	assert.equal(cpu.regs[4], espBeforeBind, 'glBindVertexArray must pop 1 arg');

	const espBeforeDel = cpu.regs[4];
	callStdcall('opengl32.dll', 'glDeleteVertexArrays', [1, vaoPtr]);
	assert.equal(cpu.regs[4], espBeforeDel, 'glDeleteVertexArrays must pop 2 args');
	assert.equal(callStdcall('opengl32.dll', 'glIsVertexArray', [vao1]), 0);
	assert.equal(callStdcall('opengl32.dll', 'glIsVertexArray', [vao2]), 1);

	// GL3 shader/program/FBO and fallback stdcall arities
	const prog = callStdcall('opengl32.dll', 'glCreateProgram', []);
	const sh = callStdcall('opengl32.dll', 'glCreateShader', [0x8b31]);
	assert.notEqual(prog, 0);
	assert.notEqual(sh, 0);
	const statusPtr = mem.heapAlloc(4, true);
	callStdcall('opengl32.dll', 'glGetShaderiv', [sh, 0x8b81, statusPtr]);
	assert.equal(mem.readU32(statusPtr), 1);
	mem.writeU32(statusPtr, 0);
	callStdcall('opengl32.dll', 'glGetProgramiv', [prog, 0x8b82, statusPtr]);
	assert.equal(mem.readU32(statusPtr), 1);
	assert.equal(callStdcall('opengl32.dll', 'glCheckFramebufferStatus', [0x8d40]), 0x8cd5);

	// Verify GL3 fallback table pops exact stdcall stack counts
	const espBeforeFallback = cpu.regs[4];
	callStdcall('opengl32.dll', 'glBindBuffer', [0x8892, 1]);
	callStdcall('opengl32.dll', 'glDrawBuffer', [0x0405]);
	callStdcall('opengl32.dll', 'glPointSize', [0x3f800000]);
	callStdcall('opengl32.dll', 'glVertexAttribPointer', [0, 3, 0x1406, 0, 12, 0]);
	callStdcall('opengl32.dll', 'glDepthRange', [...f64Pair(0.0), ...f64Pair(1.0)]);
	assert.equal(cpu.regs[4], espBeforeFallback, 'GL3 fallback calls must preserve esp');
});

test('xinput1_4 Ordinal#100 (XInputGetStateEx) and XInputGetBatteryInformation preserve stdcall esp', () => {
	const { callStdcall, cpu, mem } = createHarness();
	const statePtr = mem.heapAlloc(16, true);
	const battPtr = mem.heapAlloc(4, true);

	const espBefore = cpu.regs[4];
	assert.equal(callStdcall('xinput1_4.dll', 'Ordinal#100', [0, statePtr]), 0);
	assert.equal(callStdcall('xinput1_4.dll', 'XInputGetBatteryInformation', [0, 0, battPtr]), 0);
	assert.equal(callStdcall('xinput1_4.dll', 'Ordinal#100', [1, statePtr]), 1167);
	assert.equal(callStdcall('xinput1_4.dll', 'XInputGetBatteryInformation', [1, 0, battPtr]), 1167);
	assert.equal(cpu.regs[4], espBefore);
});

test('wglMakeCurrent rebinding existing hglrc updates target DC and resizes context', () => {
	const sizes = new Map([
		[0x1111, { width: 32, height: 24 }],
		[0x2222, { width: 64, height: 48 }],
	]);
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry(mem);
	const presented = [];
	const gfx = new Win32GraphicsEngine(imports, {
		onPresent: (f) => presented.push(f),
		getWindowSize: (hdc) => sizes.get(hdc) ?? null,
	});
	const readArg = (c, i) => mem.readU32(c.regs[4] + 4 + i * 4) >>> 0;
	const returnStdcall = (c, ret, argc) => {
		c.regs[0] = ret >>> 0;
		c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
	};
	const callGl = (fn, args = []) => {
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], args[i] >>> 0);
		}
		cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
		mem.writeU32(cpu.regs[4], 0xdeadbeef);
		gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
		return cpu.regs[0] >>> 0;
	};

	const hglrc = callGl('wglCreateContext', [0x1111]);
	assert.equal(callGl('wglMakeCurrent', [0x2222, hglrc]), 1);
	callGl('wglSwapBuffers', [0]);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].hwnd, 0x2222);
	assert.equal(presented[0].width, 64);
	assert.equal(presented[0].height, 48);
});

test('glGetIntegerv reports accurate GL 3.3 core/compat caps and zero bindings', () => {
	const { callStdcall, mem } = createHarness();
	const hglrc = callStdcall('opengl32.dll', 'wglCreateContext', [0x1234]);
	assert.equal(callStdcall('opengl32.dll', 'wglMakeCurrent', [0x1234, hglrc]), 1);
	const out = mem.heapAlloc(16, true);
	const query = (pname) => {
		mem.writeU32(out, 0xdeadbeef);
		mem.writeU32(out + 4, 0xdeadbeef);
		callStdcall('opengl32.dll', 'glGetIntegerv', [pname, out]);
		return [mem.readU32(out), mem.readU32(out + 4)];
	};
	assert.equal(query(0x8ca6)[0], 0); // GL_FRAMEBUFFER_BINDING
	assert.deepEqual(query(0x0d3a), [2048, 2048]); // GL_MAX_VIEWPORT_DIMS
	assert.equal(query(0x84e8)[0], 2048); // GL_MAX_RENDERBUFFER_SIZE
	assert.equal(query(0x8869)[0], 16); // GL_MAX_VERTEX_ATTRIBS
	assert.equal(query(0x8b4a)[0], 1024); // GL_MAX_VERTEX_UNIFORM_COMPONENTS
	assert.equal(query(0x8b49)[0], 1024); // GL_MAX_FRAGMENT_UNIFORM_COMPONENTS
	assert.equal(query(0x9126)[0], 2); // GL_CONTEXT_PROFILE_MASK
	assert.equal(query(0x821d)[0], 10); // GL_NUM_EXTENSIONS
});

test('wglMakeCurrent restores missing saved hglrc under exact handle with window size', () => {
	const sizes = new Map([[0x401a4, { width: 1212, height: 699 }]]);
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry(mem);
	const presented = [];
	const gfx = new Win32GraphicsEngine(imports, {
		onPresent: (f) => presented.push(f),
		getWindowSize: (hdc) => sizes.get(hdc) ?? null,
	});
	const readArg = (c, i) => mem.readU32(c.regs[4] + 4 + i * 4) >>> 0;
	const returnStdcall = (c, ret, argc) => {
		c.regs[0] = ret >>> 0;
		c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
	};
	const callGl = (fn, args = []) => {
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], args[i] >>> 0);
		}
		cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
		mem.writeU32(cpu.regs[4], 0xdeadbeef);
		gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
		return cpu.regs[0] >>> 0;
	};

	const savedHglrc = 0x50000002;
	assert.equal(callGl('wglMakeCurrent', [0x401a4, savedHglrc]), 1);
	assert.equal(callGl('wglGetCurrentContext', []), savedHglrc);
	assert.equal(callGl('wglGetCurrentDC', []), 0x401a4);
	callGl('wglSwapBuffers', [0]);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].hwnd, 0x401a4);
	assert.equal(presented[0].width, 1212);
	assert.equal(presented[0].height, 699);

	// Subsequent wglCreateContext must not collide with the restored handle
	const nextHglrc = callGl('wglCreateContext', [0x401a4]);
	assert.notEqual(nextHglrc, savedHglrc);
	assert.ok(nextHglrc > savedHglrc);
});

function makeFakeWebGL2Factory() {
	let contextCount = 0;
	const instances = [];
	const factory = (width, height) => {
		const id = ++contextCount;
		const deletedShaders = [];
		const deletedPrograms = [];
		const shaders = new Set();
		const programs = new Set();
		const textures = new Set();
		let nextObj = 1;
		const canvas = { width, height };
		const gl = {
			VENDOR: 0x1f00,
			RENDERER: 0x1f01,
			COMPILE_STATUS: 0x8b81,
			LINK_STATUS: 0x8b82,
			RGBA: 0x1908,
			UNSIGNED_BYTE: 0x1401,
			READ_FRAMEBUFFER: 0x8ca8,
			READ_FRAMEBUFFER_BINDING: 0x8caa,
			MAX_SAMPLES: 0x8d57,
			PACK_ALIGNMENT: 0x0d05,
			UNPACK_ALIGNMENT: 0x0cf5,
			getParameter(p) {
				if (p === 0x1f00) return `Vendor${id}`;
				if (p === 0x1f01) return `Renderer${id}`;
				if (p === 0x8d57) return 4;
				if (p === 0x0d05 || p === 0x0cf5) return 4;
				return null;
			},
			createShader() {
				const s = { id: nextObj++, ctxId: id };
				shaders.add(s);
				return s;
			},
			deleteShader(s) {
				deletedShaders.push(s);
				shaders.delete(s);
			},
			shaderSource() {},
			compileShader() {},
			getShaderParameter(_s, p) { return p === 0x8b81 ? true : 0; },
			getShaderInfoLog() { return ''; },
			createProgram() {
				const p = { id: nextObj++, ctxId: id, attached: [] };
				programs.add(p);
				return p;
			},
			deleteProgram(p) {
				deletedPrograms.push(p);
				programs.delete(p);
			},
			createVertexArray() {
				return { id: nextObj++, ctxId: id };
			},
			deleteVertexArray() {},
			bindVertexArray() {},
			attachShader(p, s) {
				if (p && s && s.ctxId === p.ctxId) p.attached.push(s);
			},
			linkProgram() {},
			getProgramParameter(_p, param) { return param === 0x8b82 ? true : 0; },
			getProgramInfoLog() { return ''; },
			createTexture() {
				const t = { id: nextObj++, ctxId: id };
				textures.add(t);
				return t;
			},
			deleteTexture(t) { textures.delete(t); },
			bindTexture() {},
			bindFramebuffer() {},
			readPixels() {},
			pixelStorei() {},
		};
		const rec = { id, canvas, gl, shaders, programs, textures, deletedShaders, deletedPrograms };
		instances.push(rec);
		return { gl, canvas };
	};
	return { factory, instances };
}

test('wglCreateContextAttribsARB shares WebGL2 bridge and resists deleting first context', async () => {
	const { setWebGL2ContextFactory } = await import('./webgl2Bridge.ts');
	const { factory, instances } = makeFakeWebGL2Factory();
	setWebGL2ContextFactory(factory);
	try {
		const sizes = new Map([
			[0x1001, { width: 100, height: 100 }],
			[0x10070, { width: 1210, height: 699 }],
			[0x10099, { width: 1, height: 1 }],
		]);
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		const imports = new HleImportRegistry(mem);
		const gfx = new Win32GraphicsEngine(imports, {
			getWindowSize: (hdc) => sizes.get(hdc) ?? null,
		});
		const readArg = (c, i) => mem.readU32(c.regs[4] + 4 + i * 4) >>> 0;
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		const callGl = (fn, args = []) => {
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
				mem.writeU32(cpu.regs[4], args[i] >>> 0);
			}
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], 0xdeadbeef);
			gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
			return cpu.regs[0] >>> 0;
		};

		const ctx1 = callGl('wglCreateContextAttribsARB', [0x1001, 0, 0]);
		assert.equal(instances.length, 1);
		assert.equal(callGl('wglMakeCurrent', [0x1001, ctx1]), 1);

		const sh1 = callGl('glCreateShader', [0x8b31]);
		assert.ok(sh1 > 0);
		assert.equal(callGl('glIsShader', [sh1]), 1);
		const prog1 = callGl('glCreateProgram', []);
		assert.ok(prog1 > 0);
		const texOut = mem.heapAlloc(4, true);
		callGl('glGenTextures', [1, texOut]);
		const tex1 = mem.readU32(texOut);
		assert.ok(tex1 > 0);

		// Create ctx2 sharing with ctx1 on 0x10070 (1210x699)
		const ctx2 = callGl('wglCreateContextAttribsARB', [0x10070, ctx1, 0]);
		assert.equal(instances.length, 1, 'shared context must reuse existing WebGL2OpenGLBridge');
		assert.equal(callGl('wglMakeCurrent', [0x10070, ctx2]), 1);
		assert.equal(callGl('glIsShader', [sh1]), 1, 'shader created in ctx1 must be visible in ctx2');
		assert.equal(callGl('glIsProgram', [prog1]), 1, 'program created in ctx1 must be visible in ctx2');
		assert.equal(callGl('glIsTexture', [tex1]), 1, 'texture created in ctx1 must be visible in ctx2');

		const stats = gfx.getWebGL2Stats();
		assert.equal(stats?.width, 1210);
		assert.equal(stats?.height, 699);
		assert.deepEqual(stats?.programLinkErrors, []);

		// Dummy 1x1 window must not shrink the bridge
		assert.equal(callGl('wglMakeCurrent', [0x10099, ctx2]), 1);
		assert.equal(gfx.getWebGL2Stats()?.width, 1210);
		assert.equal(gfx.getWebGL2Stats()?.height, 699);

		// Deleting ctx1 must keep ctx2's shared bridge alive
		assert.equal(callGl('wglDeleteContext', [ctx1]), 1);
		assert.equal(instances[0].deletedShaders.length, 0);
		assert.equal(instances[0].deletedPrograms.length, 0);
		assert.equal(callGl('wglMakeCurrent', [0x10070, ctx2]), 1);
		assert.equal(callGl('glIsShader', [sh1]), 1);

		// Deleting ctx2 (last owner) disposes the shared bridge
		assert.equal(callGl('wglDeleteContext', [ctx2]), 1);
		assert.equal(instances[0].deletedShaders.length, 1);
		assert.equal(instances[0].deletedPrograms.length, 1);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('wglShareLists links existing contexts and disposes unused duplicate bridge', async () => {
	const { setWebGL2ContextFactory } = await import('./webgl2Bridge.ts');
	const { factory, instances } = makeFakeWebGL2Factory();
	setWebGL2ContextFactory(factory);
	try {
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		const imports = new HleImportRegistry(mem);
		const gfx = new Win32GraphicsEngine(imports, {
			defaultWidth: 320,
			defaultHeight: 240,
		});
		const readArg = (c, i) => mem.readU32(c.regs[4] + 4 + i * 4) >>> 0;
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		const callGl = (fn, args = []) => {
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
				mem.writeU32(cpu.regs[4], args[i] >>> 0);
			}
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], 0xdeadbeef);
			gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
			return cpu.regs[0] >>> 0;
		};

		const ctx1 = callGl('wglCreateContext', [0x101]);
		const ctx2 = callGl('wglCreateContext', [0x102]);
		assert.equal(instances.length, 2);

		callGl('wglMakeCurrent', [0x101, ctx1]);
		const sh1 = callGl('glCreateShader', [0x8b30]);
		assert.ok(sh1 > 0);

		callGl('wglMakeCurrent', [0x102, ctx2]);
		const unusedSh2 = callGl('glCreateShader', [0x8b31]);
		assert.ok(unusedSh2 > 0);
		assert.equal(instances[1].deletedShaders.length, 0);

		assert.equal(callGl('wglShareLists', [ctx1, ctx2]), 1);
		assert.equal(instances[1].deletedShaders.length, 1, 'unused ctx2 bridge should be disposed');
		assert.equal(callGl('glIsShader', [sh1]), 1, 'ctx2 should now see ctx1 shader');

		assert.equal(callGl('wglShareLists', [ctx1, 0x99999]), 0);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('exportWglState/importWglState replays headless shaders under exact IDs (0x4b, 0x73) and links programs with 0 errors', async () => {
	const { setWebGL2ContextFactory } = await import('./webgl2Bridge.ts');

	// Phase 1: Headless recording (no WebGL2 factory)
	setWebGL2ContextFactory(null);
	const bakeMem = new GuestMemory();
	const bakeCpu = new X86Cpu(bakeMem);
	bakeCpu.regs[4] = 0x0040_0000;
	const bakeImports = new HleImportRegistry(bakeMem);
	const bakeGfx = new Win32GraphicsEngine(bakeImports, {
		defaultWidth: 640,
		defaultHeight: 480,
	});
	const readArg = (c, i) => bakeMem.readU32((c.regs[4] + 4 + i * 4) >>> 0) >>> 0;
	const returnStdcall = (c, ret, argc) => {
		c.regs[0] = ret >>> 0;
		c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
	};
	const callBakeGl = (fn, args = []) => {
		for (let i = args.length - 1; i >= 0; i--) {
			bakeCpu.regs[4] = (bakeCpu.regs[4] - 4) >>> 0;
			bakeMem.writeU32(bakeCpu.regs[4], args[i] >>> 0);
		}
		bakeCpu.regs[4] = (bakeCpu.regs[4] - 4) >>> 0;
		bakeMem.writeU32(bakeCpu.regs[4], 0xdeadbeef);
		bakeGfx.dispatch('opengl32.dll', fn, bakeCpu, bakeMem, readArg, returnStdcall, () => {});
		return bakeCpu.regs[0] >>> 0;
	};
	const uploadAndCompileShader = (mem, callGl, type, src) => {
		const id = callGl('glCreateShader', [type]);
		const strAddr = mem.allocStaticStringA(src);
		const ppStrings = mem.heapAlloc(4, true);
		mem.writeU32(ppStrings, strAddr);
		callGl('glShaderSource', [id, 1, ppStrings, 0]);
		callGl('glCompileShader', [id]);
		return id;
	};

	const ctxHandle = callBakeGl('wglCreateContext', [0x2001]);
	callBakeGl('wglMakeCurrent', [0x2001, ctxHandle]);

	const vsSrc = '#version 150\nin vec3 aPos;\nvoid main() { gl_Position = vec4(aPos, 1.0); }';
	const fsSrc = '#version 150\nout vec4 outColor;\nvoid main() { outColor = vec4(1.0, 0.5, 0.2, 1.0); }';

	// Advance object IDs so we hit 0x4b (vertex) and 0x73 (fragment)
	let tempId = 0;
	const toDelete = [];
	while (tempId < 0x4a) {
		tempId = callBakeGl('glCreateShader', [0x8b31]);
		toDelete.push(tempId);
	}
	const sh4b = uploadAndCompileShader(bakeMem, callBakeGl, 0x8b31 /* GL_VERTEX_SHADER */, vsSrc);
	assert.equal(sh4b, 0x4b);
	for (const d of toDelete) callBakeGl('glDeleteShader', [d]);

	const fillers = [];
	while (tempId < 0x72) {
		tempId = callBakeGl('glCreateShader', [0x8b30]);
		fillers.push(tempId);
	}
	const sh73 = uploadAndCompileShader(bakeMem, callBakeGl, 0x8b30 /* GL_FRAGMENT_SHADER */, fsSrc);
	assert.equal(sh73, 0x73);
	for (const d of fillers) callBakeGl('glDeleteShader', [d]);

	// Create a program with attrib + fragData bindings and link it
	const progId = callBakeGl('glCreateProgram', []);
	callBakeGl('glAttachShader', [progId, sh4b]);
	callBakeGl('glAttachShader', [progId, sh73]);
	const attrName = bakeMem.allocStaticStringA('aPos');
	callBakeGl('glBindAttribLocation', [progId, 0, attrName]);
	const fragName = bakeMem.allocStaticStringA('outColor');
	callBakeGl('glBindFragDataLocation', [progId, 0, fragName]);
	callBakeGl('glLinkProgram', [progId]);

	// Create and bind a VAO
	const vaoOut = bakeMem.heapAlloc(4, true);
	callBakeGl('glGenVertexArrays', [1, vaoOut]);
	const vaoId = bakeMem.readU32(vaoOut);
	callBakeGl('glBindVertexArray', [vaoId]);

	const exported = bakeGfx.exportWglState();
	assert.equal(exported.contexts.length, 1);
	assert.equal(exported.contexts[0].handle, ctxHandle);
	assert.equal(exported.contexts[0].sharedGroupId, ctxHandle);
	assert.ok(exported.shaders.some((s) => s.id === 0x4b && s.compiled && s.source.includes('aPos')));
	assert.ok(exported.shaders.some((s) => s.id === 0x73 && s.compiled && s.source.includes('outColor')));
	assert.ok(exported.shaders.every((s) => !toDelete.includes(s.id) && !fillers.includes(s.id)));
	assert.ok(exported.programs.some((p) => p.id === progId && p.linked && p.attachedShaders.includes(0x4b) && p.attachedShaders.includes(0x73)));
	assert.ok(exported.vaos.includes(vaoId));
	assert.equal(exported.boundVao, vaoId);
	assert.ok(exported.nextGlObjectId > vaoId);

	// Phase 2: Restore into a fresh engine while WebGL2 is still null, then lazily create bridge on wglMakeCurrent
	const serialized = JSON.parse(JSON.stringify(exported));
	const restoreMem = new GuestMemory();
	const restoreCpu = new X86Cpu(restoreMem);
	restoreCpu.regs[4] = 0x0040_0000;
	const restoreImports = new HleImportRegistry(restoreMem);
	const restoreGfx = new Win32GraphicsEngine(restoreImports, {
		defaultWidth: 640,
		defaultHeight: 480,
	});
	// Old snapshot without wglState must be a safe no-op
	restoreGfx.importWglState(undefined);
	restoreGfx.importWglState(serialized);

	const compiledSources = [];
	const boundAttribs = [];
	const attachedPairs = [];
	const linkedPrograms = [];
	let objSeq = 1;
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		COMPILE_STATUS: 0x8b81,
		LINK_STATUS: 0x8b82,
		MAX_SAMPLES: 0x8d57,
		getParameter(p) {
			if (p === 0x1f00) return 'TestVendor';
			if (p === 0x1f01) return 'TestWebGL2';
			return 4;
		},
		createShader(type) { return { obj: objSeq++, type, src: '', compiled: false }; },
		deleteShader() {},
		shaderSource(sh, src) { sh.src = src; compiledSources.push({ type: sh.type, src }); },
		compileShader(sh) { sh.compiled = true; },
		getShaderParameter(sh, p) { return p === 0x8b81 ? sh.compiled : 0; },
		getShaderInfoLog() { return ''; },
		createProgram() { return { obj: objSeq++, attached: [], linked: false }; },
		deleteProgram() {},
		attachShader(p, s) { p.attached.push(s); attachedPairs.push([p.obj, s.type]); },
		bindAttribLocation(_p, loc, name) { boundAttribs.push([loc, name]); },
		linkProgram(p) {
			p.linked = p.attached.some((s) => s.compiled);
			linkedPrograms.push(p);
		},
		getProgramParameter(p, param) { return param === 0x8b82 ? p.linked : 0; },
		getProgramInfoLog(p) { return p.linked ? '' : 'No compiled shaders.\n'; },
		createVertexArray() { return { obj: objSeq++ }; },
		deleteVertexArray() {},
		bindVertexArray() {},
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 640, height: 480 } }));
	try {
		const readRestoreArg = (c, i) => restoreMem.readU32((c.regs[4] + 4 + i * 4) >>> 0) >>> 0;
		const callRestoreGl = (fn, args = []) => {
			for (let i = args.length - 1; i >= 0; i--) {
				restoreCpu.regs[4] = (restoreCpu.regs[4] - 4) >>> 0;
				restoreMem.writeU32(restoreCpu.regs[4], args[i] >>> 0);
			}
			restoreCpu.regs[4] = (restoreCpu.regs[4] - 4) >>> 0;
			restoreMem.writeU32(restoreCpu.regs[4], 0xdeadbeef);
			restoreGfx.dispatch('opengl32.dll', fn, restoreCpu, restoreMem, readRestoreArg, returnStdcall, () => {});
			return restoreCpu.regs[0] >>> 0;
		};

		// Trigger lazy WebGL2OpenGLBridge creation and replay
		assert.equal(callRestoreGl('wglMakeCurrent', [0x2001, ctxHandle]), 1);
		assert.equal(callRestoreGl('glIsShader', [0x4b]), 1, 'shader 0x4b must be restored under exact ID');
		assert.equal(callRestoreGl('glIsShader', [0x73]), 1, 'shader 0x73 must be restored under exact ID');
		assert.equal(callRestoreGl('glIsProgram', [progId]), 1, 'program must be restored under exact ID');
		assert.equal(callRestoreGl('glIsVertexArray', [vaoId]), 1, 'VAO must be restored under exact ID');
		assert.ok(compiledSources.every((s) => s.src.startsWith('#version 300 es\n')));
		assert.ok(boundAttribs.some(([loc, name]) => loc === 0 && name === 'aPos'));
		assert.ok(linkedPrograms.length >= 1 && linkedPrograms.every((p) => p.linked));

		// Attach restored shader 0x73 and 0x4b to a brand new program and link cleanly
		const newProg = callRestoreGl('glCreateProgram', []);
		assert.ok(newProg >= exported.nextGlObjectId, `new program id ${newProg} must not collide with restored ids (< ${exported.nextGlObjectId})`);
		callRestoreGl('glAttachShader', [newProg, 0x4b]);
		callRestoreGl('glAttachShader', [newProg, 0x73]);
		callRestoreGl('glLinkProgram', [newProg]);

		const stats = restoreGfx.getWebGL2Stats();
		assert.equal(stats?.active, true);
		assert.deepEqual(stats?.shaderCompileErrors, []);
		assert.deepEqual(stats?.programLinkErrors, []);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('wglShareLists merges oldBridge shaders, programs, vaos, and nextId into ctx1 before disposing', async () => {
	const { setWebGL2ContextFactory } = await import('./webgl2Bridge.ts');
	const { factory, instances } = makeFakeWebGL2Factory();
	setWebGL2ContextFactory(factory);
	try {
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry(mem);
		const gfx = new Win32GraphicsEngine(imports, {
			defaultWidth: 320,
			defaultHeight: 240,
		});
		const readArg = (c, i) => mem.readU32((c.regs[4] + 4 + i * 4) >>> 0) >>> 0;
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		const callGl = (fn, args = []) => {
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
				mem.writeU32(cpu.regs[4], args[i] >>> 0);
			}
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], 0xdeadbeef);
			gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
			return cpu.regs[0] >>> 0;
		};

		const ctx1 = callGl('wglCreateContext', [0x101]);
		const ctx2 = callGl('wglCreateContext', [0x102]);
		assert.equal(instances.length, 2);

		// ctx1 allocates low IDs (1, 2)
		callGl('wglMakeCurrent', [0x101, ctx1]);
		const sh1 = callGl('glCreateShader', [0x8b31]);
		const prog1 = callGl('glCreateProgram', []);
		assert.ok(sh1 > 0 && prog1 > sh1);

		// ctx2 advances past ctx1's nextId and creates shaders, a linked program, and a VAO
		callGl('wglMakeCurrent', [0x102, ctx2]);
		for (let i = 0; i < 4; i++) {
			callGl('glCreateShader', [0x8b31]);
		}
		const vs2 = callGl('glCreateShader', [0x8b31]);
		const fs2 = callGl('glCreateShader', [0x8b30]);
		const prog2 = callGl('glCreateProgram', []);
		assert.ok(prog2 > prog1, `expected prog2 (${prog2}) > prog1 (${prog1})`);
		callGl('glAttachShader', [prog2, vs2]);
		callGl('glAttachShader', [prog2, fs2]);
		callGl('glLinkProgram', [prog2]);
		const vaoBuf = 0x0030_0000;
		mem.writeU32(vaoBuf, 0);
		callGl('glGenVertexArrays', [1, vaoBuf]);
		const vao2 = mem.readU32(vaoBuf) >>> 0;
		assert.ok(vao2 > prog2);

		assert.equal(callGl('wglShareLists', [ctx1, ctx2]), 1);
		assert.ok(instances[1].deletedPrograms.length >= 1, 'old ctx2 bridge should be disposed after merge');

		// ctx1 and ctx2 now share the merged bridge containing objects from both contexts
		assert.equal(callGl('glIsShader', [sh1]), 1, 'ctx1 shader should survive merge');
		assert.equal(callGl('glIsProgram', [prog1]), 1, 'ctx1 program should survive merge');
		assert.equal(callGl('glIsShader', [vs2]), 1, 'ctx2 vertex shader should be merged under exact ID');
		assert.equal(callGl('glIsShader', [fs2]), 1, 'ctx2 fragment shader should be merged under exact ID');
		assert.equal(callGl('glIsProgram', [prog2]), 1, 'ctx2 program should be merged under exact ID');
		assert.equal(callGl('glIsVertexArray', [vao2]), 1, 'ctx2 VAO should be merged under exact ID');

		// New allocations must continue past merged nextId (no collisions with prog2 / vao2)
		const nextProg = callGl('glCreateProgram', []);
		assert.ok(nextProg > vao2, `expected nextProg (${nextProg}) > vao2 (${vao2})`);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('wglShareLists preserves ctx1 live textures, buffers, renderbuffers, and FBOs without deleting or recreating them', async () => {
	const { setWebGL2ContextFactory } = await import('./webgl2Bridge.ts');
	let contextCount = 0;
	const instances = [];
	const factory = (width, height) => {
		const id = ++contextCount;
		let nextObj = 1;
		const deleted = {
			shaders: [],
			programs: [],
			vaos: [],
			textures: [],
			buffers: [],
			renderbuffers: [],
			framebuffers: [],
			samplers: [],
		};
		const created = {
			textures: [],
			buffers: [],
			renderbuffers: [],
			framebuffers: [],
			samplers: [],
		};
		const boundTex = new Map();
		const boundBuf = new Map();
		let boundRb = null;
		let boundDrawFbo = null;
		let boundReadFbo = null;
		const texData = new Map();
		const canvas = { width, height };
		const gl = {
			VENDOR: 0x1f00,
			RENDERER: 0x1f01,
			COMPILE_STATUS: 0x8b81,
			LINK_STATUS: 0x8b82,
			RGBA: 0x1908,
			UNSIGNED_BYTE: 0x1401,
			READ_FRAMEBUFFER: 0x8ca8,
			DRAW_FRAMEBUFFER: 0x8ca9,
			FRAMEBUFFER: 0x8d40,
			RENDERBUFFER: 0x8d41,
			READ_FRAMEBUFFER_BINDING: 0x8caa,
			MAX_SAMPLES: 0x8d57,
			PACK_ALIGNMENT: 0x0d05,
			UNPACK_ALIGNMENT: 0x0cf5,
			getParameter(p) {
				if (p === 0x1f00) return `Vendor${id}`;
				if (p === 0x1f01) return `Renderer${id}`;
				if (p === 0x8d57) return 4;
				if (p === 0x0d05 || p === 0x0cf5) return 4;
				return null;
			},
			createShader() { return { id: nextObj++, ctxId: id }; },
			deleteShader(s) { deleted.shaders.push(s); },
			shaderSource() {},
			compileShader() {},
			getShaderParameter(_s, p) { return p === 0x8b81 ? true : 0; },
			getShaderInfoLog() { return ''; },
			createProgram() { return { id: nextObj++, ctxId: id, attached: [] }; },
			deleteProgram(p) { deleted.programs.push(p); },
			createVertexArray() { return { id: nextObj++, ctxId: id }; },
			deleteVertexArray(v) { deleted.vaos.push(v); },
			bindVertexArray() {},
			attachShader(p, s) { if (p && s && s.ctxId === p.ctxId) p.attached.push(s); },
			linkProgram() {},
			getProgramParameter(_p, param) { return param === 0x8b82 ? true : 0; },
			getProgramInfoLog() { return ''; },
			createTexture() {
				const t = { id: nextObj++, ctxId: id };
				created.textures.push(t);
				return t;
			},
			deleteTexture(t) { deleted.textures.push(t); },
			bindTexture(target, t) { boundTex.set(target, t); },
			activeTexture() {},
			texImage2D(target, _level, _internalFmt, _w, _h, _border, _fmt, _type, pixels) {
				const cur = boundTex.get(target);
				if (cur && pixels) texData.set(cur, new Uint8Array(pixels));
			},
			texParameteri() {},
			texParameterf() {},
			createBuffer() {
				const b = { id: nextObj++, ctxId: id };
				created.buffers.push(b);
				return b;
			},
			deleteBuffer(b) { deleted.buffers.push(b); },
			bindBuffer(target, b) { boundBuf.set(target, b); },
			bufferData() {},
			createRenderbuffer() {
				const rb = { id: nextObj++, ctxId: id };
				created.renderbuffers.push(rb);
				return rb;
			},
			deleteRenderbuffer(rb) { deleted.renderbuffers.push(rb); },
			bindRenderbuffer(_target, rb) { boundRb = rb; },
			renderbufferStorage() {},
			createFramebuffer() {
				const fb = { id: nextObj++, ctxId: id };
				created.framebuffers.push(fb);
				return fb;
			},
			deleteFramebuffer(fb) { deleted.framebuffers.push(fb); },
			bindFramebuffer(target, fb) {
				if (target === 0x8d40) { boundDrawFbo = fb; boundReadFbo = fb; }
				else if (target === 0x8ca9) { boundDrawFbo = fb; }
				else if (target === 0x8ca8) { boundReadFbo = fb; }
			},
			framebufferTexture2D() {},
			framebufferRenderbuffer() {},
			createSampler() {
				const s = { id: nextObj++, ctxId: id };
				created.samplers.push(s);
				return s;
			},
			deleteSampler(s) { deleted.samplers.push(s); },
			samplerParameteri() {},
			samplerParameterf() {},
			readPixels() {},
			pixelStorei() {},
		};
		const rec = {
			id,
			canvas,
			gl,
			deleted,
			created,
			texData,
			getBoundTex: (target) => boundTex.get(target),
			getBoundBuf: (target) => boundBuf.get(target),
			getBoundRb: () => boundRb,
			getBoundDrawFbo: () => boundDrawFbo,
			getBoundReadFbo: () => boundReadFbo,
		};
		instances.push(rec);
		return { gl, canvas };
	};
	setWebGL2ContextFactory(factory);
	try {
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry(mem);
		const gfx = new Win32GraphicsEngine(imports, {
			defaultWidth: 64,
			defaultHeight: 64,
		});
		const readArg = (c, i) => mem.readU32((c.regs[4] + 4 + i * 4) >>> 0) >>> 0;
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		const callGl = (fn, args = []) => {
			for (let i = args.length - 1; i >= 0; i--) {
				cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
				mem.writeU32(cpu.regs[4], args[i] >>> 0);
			}
			cpu.regs[4] = (cpu.regs[4] - 4) >>> 0;
			mem.writeU32(cpu.regs[4], 0xdeadbeef);
			gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {});
			return cpu.regs[0] >>> 0;
		};
		const outPtr = 0x0030_0000;
		const genOne = (fn) => {
			mem.writeU32(outPtr, 0);
			callGl(fn, [1, outPtr]);
			return mem.readU32(outPtr) >>> 0;
		};

		const ctx1 = callGl('wglCreateContext', [0x201]);
		const ctx2 = callGl('wglCreateContext', [0x202]);
		assert.equal(instances.length, 2);

		// Populate ctx1 with a live texture (with nonzero pixel data), buffer, renderbuffer, and FBO
		callGl('wglMakeCurrent', [0x201, ctx1]);
		const tex1 = genOne('glGenTextures');
		callGl('glBindTexture', [0x0de1, tex1]);
		const pixelPtr = 0x0030_0100;
		mem.writeU8(pixelPtr + 0, 0xde);
		mem.writeU8(pixelPtr + 1, 0xad);
		mem.writeU8(pixelPtr + 2, 0xbe);
		mem.writeU8(pixelPtr + 3, 0xff);
		callGl('glTexImage2D', [0x0de1, 0, 0x1908, 1, 1, 0, 0x1908, 0x1401, pixelPtr]);

		const buf1 = genOne('glGenBuffers');
		callGl('glBindBuffer', [0x8892, buf1]);
		const bufPtr = 0x0030_0200;
		mem.writeU32(bufPtr, 0x12345678);
		callGl('glBufferData', [0x8892, 4, bufPtr, 0x88e4]);

		const rb1 = genOne('glGenRenderbuffers');
		callGl('glBindRenderbuffer', [0x8d41, rb1]);
		callGl('glRenderbufferStorage', [0x8d41, 0x8058, 4, 4]);

		const fbo1 = genOne('glGenFramebuffers');
		callGl('glBindFramebuffer', [0x8d40, fbo1]);
		callGl('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, tex1, 0]);
		callGl('glFramebufferRenderbuffer', [0x8d40, 0x8d00, 0x8d41, rb1]);

		// Record exact live JS object handles owned by ctx1 before wglShareLists
		const liveTex1 = instances[0].created.textures[0];
		const liveBuf1 = instances[0].created.buffers[0];
		const liveRb1 = instances[0].created.renderbuffers[0];
		const liveFbo1 = instances[0].created.framebuffers[0];
		assert.deepEqual(Array.from(instances[0].texData.get(liveTex1) ?? []), [0xde, 0xad, 0xbe, 0xff]);

		const ctx1TexCountBefore = instances[0].created.textures.length;
		const ctx1BufCountBefore = instances[0].created.buffers.length;
		const ctx1RbCountBefore = instances[0].created.renderbuffers.length;
		const ctx1FboCountBefore = instances[0].created.framebuffers.length;

		// Populate ctx2 with higher IDs so mergeWglState imports genuinely new resources into ctx1
		callGl('wglMakeCurrent', [0x202, ctx2]);
		for (let i = 0; i < 6; i++) {
			genOne('glGenTextures');
		}
		const tex2 = genOne('glGenTextures');
		callGl('glBindTexture', [0x0de1, tex2]);
		callGl('glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, 0]);
		const buf2 = genOne('glGenBuffers');
		callGl('glBindBuffer', [0x8892, buf2]);
		callGl('glBufferData', [0x8892, 8, bufPtr, 0x88e4]);
		const rb2 = genOne('glGenRenderbuffers');
		callGl('glBindRenderbuffer', [0x8d41, rb2]);
		callGl('glRenderbufferStorage', [0x8d41, 0x8058, 2, 2]);
		const fbo2 = genOne('glGenFramebuffers');
		callGl('glBindFramebuffer', [0x8d40, fbo2]);
		callGl('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, tex2, 0]);
		assert.ok(tex2 > fbo1, `expected tex2 (${tex2}) > fbo1 (${fbo1})`);

		// Perform wglShareLists(ctx1, ctx2)
		assert.equal(callGl('wglShareLists', [ctx1, ctx2]), 1);

		// None of ctx1's existing live objects may have been deleted
		assert.equal(instances[0].deleted.shaders.length, 0, 'ctx1 shaders must not be deleted');
		assert.equal(instances[0].deleted.programs.length, 0, 'ctx1 programs must not be deleted');
		assert.equal(instances[0].deleted.vaos.length, 0, 'ctx1 VAOs must not be deleted');
		assert.equal(instances[0].deleted.textures.length, 0, 'ctx1 textures must not be deleted');
		assert.equal(instances[0].deleted.buffers.length, 0, 'ctx1 buffers must not be deleted');
		assert.equal(instances[0].deleted.renderbuffers.length, 0, 'ctx1 renderbuffers must not be deleted');
		assert.equal(instances[0].deleted.framebuffers.length, 0, 'ctx1 framebuffers must not be deleted');
		assert.equal(instances[0].deleted.samplers.length, 0, 'ctx1 samplers must not be deleted');

		// ctx1's existing live handles and texture pixel contents must be intact
		assert.equal(instances[0].created.textures[0], liveTex1);
		assert.equal(instances[0].created.buffers[0], liveBuf1);
		assert.equal(instances[0].created.renderbuffers[0], liveRb1);
		assert.equal(instances[0].created.framebuffers[0], liveFbo1);
		assert.deepEqual(Array.from(instances[0].texData.get(liveTex1) ?? []), [0xde, 0xad, 0xbe, 0xff]);

		// ctx1 bindings must be restored to what ctx1 had bound before the merge
		assert.equal(instances[0].getBoundTex(0x0de1), liveTex1);
		assert.equal(instances[0].getBoundBuf(0x8892), liveBuf1);
		assert.equal(instances[0].getBoundRb(), liveRb1);
		assert.equal(instances[0].getBoundDrawFbo(), liveFbo1);
		assert.equal(instances[0].getBoundReadFbo(), liveFbo1);

		// Only the new resources from ctx2 should have been created on ctx1
		assert.ok(instances[0].created.textures.length > ctx1TexCountBefore);
		assert.ok(instances[0].created.buffers.length === ctx1BufCountBefore + 1);
		assert.ok(instances[0].created.renderbuffers.length === ctx1RbCountBefore + 1);
		assert.ok(instances[0].created.framebuffers.length === ctx1FboCountBefore + 1);

		// Both ctx1 and ctx2 objects remain valid on the shared bridge
		assert.equal(callGl('glIsTexture', [tex1]), 1);
		assert.equal(callGl('glIsTexture', [tex2]), 1);
		assert.equal(callGl('glIsBuffer', [buf1]), 1);
		assert.equal(callGl('glIsBuffer', [buf2]), 1);
		assert.equal(callGl('glIsRenderbuffer', [rb1]), 1);
		assert.equal(callGl('glIsRenderbuffer', [rb2]), 1);
		assert.equal(callGl('glIsFramebuffer', [fbo1]), 1);
		assert.equal(callGl('glIsFramebuffer', [fbo2]), 1);
	} finally {
		setWebGL2ContextFactory(null);
	}
});
