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
