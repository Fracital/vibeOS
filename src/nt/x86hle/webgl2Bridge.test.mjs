import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	translateGlslToWebGL2,
	setWebGL2ContextFactory,
} = await import('./webgl2Bridge.ts');
const { Win32GraphicsEngine } = await import('./winGraphics.ts');
const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');

function makeStdcallHelper(mem) {
	const readArg = (cpu, index) => mem.readU32((cpu.regs[4] + 4 + index * 4) >>> 0) >>> 0;
	const returnStdcall = (cpu, retVal, argCount) => {
		cpu.regs[0] = retVal >>> 0;
		cpu.regs[4] = (cpu.regs[4] + 4 + argCount * 4) >>> 0;
	};
	const callStdcall = (cpu, dispatch, args) => {
		const sp = (cpu.regs[4] - (args.length + 1) * 4) >>> 0;
		cpu.regs[4] = sp;
		mem.writeU32(sp, 0xdeadbeef);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((sp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const ok = dispatch();
		assert.equal(ok, true);
		return cpu.regs[0] >>> 0;
	};
	return { readArg, returnStdcall, callStdcall };
}

test('translateGlslToWebGL2 translates all staged Roblox Studio shaders_glsl3.pack shaders cleanly', () => {
	const packPath = '/home/dev/.cache/vibeos-roblox-studio/stage/shaders/shaders_glsl3.pack';
	if (!fs.existsSync(packPath)) {
		return; // Skip if studio stage is not present on CI runner
	}
	const raw = fs.readFileSync(packPath, 'latin1');
	const parts = raw.split('#version 150');
	assert.ok(parts.length > 400, `expected >400 GLSL 150 shaders in shaders_glsl3.pack, got ${parts.length - 1}`);
	let checked = 0;
	for (let i = 1; i < parts.length; i++) {
		// Trim trailing binary record header before next shader
		const body = parts[i].split('\0')[0];
		const src = '#version 150' + body;
		const isFrag = src.includes('_entryPointOutput') || src.includes('gl_FragCoord');
		const out = translateGlslToWebGL2(src, isFrag);
		assert.ok(out.startsWith('#version 300 es\n'), `shader ${i} missing #version 300 es header`);
		assert.ok(!out.includes('#version 150'), `shader ${i} still contains #version 150`);
		assert.ok(!out.includes('sampler2DMS'), `shader ${i} still contains sampler2DMS`);
		checked++;
	}
	assert.ok(checked >= 490, `expected >= 490 translated shaders, got ${checked}`);
});

test('translateGlslToWebGL2 applies glBindFragDataLocation bindings for MRT fragment shaders', () => {
	const src = `#version 150
out vec4 outColor0;
out vec4 outColor1;
void main() {
    outColor0 = vec4(1.0, 0.0, 0.0, 1.0);
    outColor1 = vec4(0.0, 1.0, 0.0, 1.0);
}`;
	const locs = new Map([
		['outColor0', 0],
		['outColor1', 1],
	]);
	const out = translateGlslToWebGL2(src, true, locs);
	assert.ok(out.includes('layout(location = 0) out vec4 outColor0;'));
	assert.ok(out.includes('layout(location = 1) out vec4 outColor1;'));
});

test('WebGL2OpenGLBridge forwards shaders, buffers, draw calls, syncs, and Y-flipped SwapBuffers', () => {
	const log = [];
	const fakeGl = {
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
			if (p === 0x1f00) return 'TestVendor';
			if (p === 0x1f01) return 'TestWebGL2';
			if (p === 0x8caa) return null;
			if (p === 0x8d57) return 4;
			return 16;
		},
		getError() { return 0; },
		createShader(type) { log.push(['createShader', type]); return { type }; },
		shaderSource(sh, src) { log.push(['shaderSource', src.startsWith('#version 300 es')]); sh.src = src; },
		compileShader(sh) { log.push(['compileShader']); sh.compiled = true; },
		getShaderParameter(_sh, _p) { return true; },
		getShaderInfoLog() { return ''; },
		createProgram() { log.push(['createProgram']); return {}; },
		attachShader() { log.push(['attachShader']); },
		linkProgram() { log.push(['linkProgram']); },
		useProgram() { log.push(['useProgram']); },
		getProgramParameter() { return true; },
		createBuffer() { return {}; },
		bindBuffer(t) { log.push(['bindBuffer', t]); },
		bufferData(t, data) { log.push(['bufferData', t, data.byteLength ?? data]); },
		bufferSubData(t, off, data) { log.push(['bufferSubData', t, off, data.byteLength]); },
		createVertexArray() { return {}; },
		bindVertexArray() { log.push(['bindVertexArray']); },
		drawElements(mode, count, type, off) { log.push(['drawElements', mode, count, type, off]); },
		readPixels(_x, _y, w, h, _f, _t, out) {
			// Bottom row (y=0 in GL) = red (255,0,0,255); top row (y=h-1 in GL) = blue (0,0,255,255)
			for (let x = 0; x < w; x++) {
				const b = x * 4;
				out[b] = 255; out[b + 1] = 0; out[b + 2] = 0; out[b + 3] = 255;
				const top = ((h - 1) * w + x) * 4;
				out[top] = 0; out[top + 1] = 0; out[top + 2] = 255; out[top + 3] = 255;
			}
		},
	};
	const fakeCanvas = { width: 4, height: 2 };
	setWebGL2ContextFactory((w, h) => {
		fakeCanvas.width = w;
		fakeCanvas.height = h;
		return { gl: fakeGl, canvas: fakeCanvas };
	});

	try {
		const mem = new GuestMemory(8);
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry();
		const presented = [];
		const gfx = new Win32GraphicsEngine(imports, {
			defaultWidth: 4,
			defaultHeight: 2,
			onPresent: (frame) => presented.push(frame),
			getWindowSize: () => ({ width: 4, height: 2 }),
		});
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const hglrc = dispatch('wglCreateContextAttribsARB', [0x5001, 0, 0]);
		assert.ok(hglrc > 0);
		assert.equal(gfx.hasGlContextForDc(0x5001), true);
		assert.equal(gfx.hasGlContextForDc(0x9999), false);
		dispatch('wglMakeCurrent', [0x5001, hglrc]);

		// Compile shader
		const sh = dispatch('glCreateShader', [0x8b30]);
		const srcAddr = mem.allocStaticStringA('#version 150\nout vec4 c;\nvoid main(){c=vec4(1.0);}');
		const ptrArr = mem.heapAlloc(4, true);
		mem.writeU32(ptrArr, srcAddr);
		dispatch('glShaderSource', [sh, 1, ptrArr, 0]);
		dispatch('glCompileShader', [sh]);

		// Buffer + glMapBufferRange + glUnmapBuffer
		const bufOut = mem.heapAlloc(4, true);
		dispatch('glGenBuffers', [1, bufOut]);
		const bufId = mem.readU32(bufOut);
		dispatch('glBindBuffer', [0x8892, bufId]);
		dispatch('glBufferData', [0x8892, 16, 0, 0x88e4]);
		const mapped = dispatch('glMapBufferRange', [0x8892, 0, 16, 0x0002]);
		assert.ok(mapped !== 0);
		mem.writeU32(mapped, 0x12345678);
		dispatch('glUnmapBuffer', [0x8892]);

		// Draw + Sync + SwapBuffers
		dispatch('glDrawElements', [4, 6, 0x1403, 0]);
		const sync = dispatch('glFenceSync', [0x9117, 0]);
		const waitRes = dispatch('glClientWaitSync', [sync, 1, 0, 0]);
		assert.equal(waitRes, 0x911a); // GL_ALREADY_SIGNALED

		dispatch('SwapBuffers', [0x5001]);
		assert.equal(presented.length, 1);
		assert.equal(presented[0].api, 'opengl');
		assert.equal(presented[0].width, 4);
		assert.equal(presented[0].height, 2);
		// Top row (y=0 in Win32/HTML) must be blue (Y-flipped from GL top row)
		assert.equal(presented[0].rgba[0], 0);
		assert.equal(presented[0].rgba[2], 255);
		// Bottom row (y=1 in Win32/HTML) must be red (Y-flipped from GL bottom row)
		const bottomOff = 4 * 4;
		assert.equal(presented[0].rgba[bottomOff], 255);
		assert.equal(presented[0].rgba[bottomOff + 2], 0);

		const stats = gfx.getWebGL2Stats();
		assert.equal(stats?.active, true);
		assert.equal(stats?.drawCallCount, 1);
		assert.equal(stats?.swapCount, 1);
		assert.equal(stats?.shaderCompileCount, 1);
		assert.deepEqual(stats?.programLinkErrors, []);
		assert.ok(log.some((e) => e[0] === 'bufferSubData' && e[3] === 16));
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('translateGlslToWebGL2 preserves nested ivec2 in sampler2DMS texelFetch and strips layout(binding=...)', () => {
	const msSrc = `#version 150
uniform sampler2DMS DepthAATexture;
uniform vec4 CB1[1];
in vec2 VARYING0;
out vec4 outCol;
void main() {
	ivec2 c = ivec2(VARYING0 * CB1[0].xy);
	float d1 = texelFetch(DepthAATexture, ivec2(VARYING0 * CB1[0].xy), 2).x;
	vec4 d2 = texelFetch(DepthAATexture, c + ivec2(-1, 0), 3);
	outCol = vec4(d1, d2.rgb);
}`;
	const out = translateGlslToWebGL2(msSrc, true);
	assert.ok(!out.includes('sampler2DMS'));
	assert.ok(out.includes('texelFetch(DepthAATexture, ivec2(VARYING0 * CB1[0].xy), 0)'));
	assert.ok(out.includes('texelFetch(DepthAATexture, c + ivec2(-1, 0), 0)'));

	const bindingSrc = `#version 330
layout(std140, binding = 2) uniform Globals { vec4 uColor; };
layout(binding = 0) uniform sampler2D uTex;
out vec4 outCol;
void main() { outCol = uColor; }`;
	const bOut = translateGlslToWebGL2(bindingSrc, true);
	assert.ok(!bOut.includes('binding ='));
	assert.ok(bOut.includes('layout(std140) uniform Globals'));
	assert.ok(bOut.includes('uniform sampler2D uTex;'));
});

test('WebGL2OpenGLBridge records programLinkErrors in getWebGL2Stats()', () => {
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		COMPILE_STATUS: 0x8b81,
		LINK_STATUS: 0x8b82,
		MAX_SAMPLES: 0x8d57,
		getParameter(p) {
			if (p === 0x1f00) return 'V';
			if (p === 0x1f01) return 'R';
			return 4;
		},
		createProgram() { return {}; },
		linkProgram() {},
		getProgramParameter(_p, param) { return param === 0x8b82 ? false : 0; },
		getProgramInfoLog() { return 'ERROR: missing varying'; },
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 8, height: 8 } }));
	try {
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		const imports = new HleImportRegistry(mem);
		const gfx = new Win32GraphicsEngine(imports, { defaultWidth: 8, defaultHeight: 8 });
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args = []) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const ctx = dispatch('wglCreateContext', [1]);
		dispatch('wglMakeCurrent', [1, ctx]);
		const prog = dispatch('glCreateProgram', []);
		dispatch('glLinkProgram', [prog]);

		const stats = gfx.getWebGL2Stats();
		assert.equal(stats?.programLinkErrors.length, 1);
		assert.ok(stats?.programLinkErrors[0].includes('missing varying'));
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('glBindBufferRange updates bound target for glMapBufferRange/glUnmapBuffer and presentToRgba forces alpha=255', () => {
	const GL_UNIFORM_BUFFER = 0x8a11;
	const calls = [];
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		READ_FRAMEBUFFER: 0x8ca8,
		READ_FRAMEBUFFER_BINDING: 0x8caa,
		MAX_SAMPLES: 0x8d57,
		getParameter(p) {
			if (p === 0x1f00) return 'V';
			if (p === 0x1f01) return 'R';
			if (p === 0x8caa) return null;
			return 4;
		},
		createBuffer() { return {}; },
		bindBuffer(t, b) { calls.push(['bindBuffer', t, Boolean(b)]); },
		bindBufferBase(t, idx, b) { calls.push(['bindBufferBase', t, idx, Boolean(b)]); },
		bindBufferRange(t, idx, b, off, sz) { calls.push(['bindBufferRange', t, idx, Boolean(b), off, sz]); },
		bufferData(t, sz) { calls.push(['bufferData', t, sz.byteLength ?? sz]); },
		bufferSubData(t, off, data) { calls.push(['bufferSubData', t, off, data.byteLength]); },
		readPixels(_x, _y, w, h, _f, _t, out) {
			// Return alpha=0 to verify Win32 opaque SwapBuffers forces alpha=255
			for (let i = 0; i < w * h * 4; i += 4) {
				out[i] = 10; out[i + 1] = 20; out[i + 2] = 30; out[i + 3] = 0;
			}
		},
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 2, height: 2 } }));
	try {
		const mem = new GuestMemory(8);
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry();
		const presented = [];
		const gfx = new Win32GraphicsEngine(imports, {
			defaultWidth: 2,
			defaultHeight: 2,
			onPresent: (f) => presented.push(f),
			getWindowSize: () => ({ width: 2, height: 2 }),
		});
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args = []) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const ctx = dispatch('wglCreateContext', [0x5002]);
		dispatch('wglMakeCurrent', [0x5002, ctx]);

		const uboOut = mem.heapAlloc(4, true);
		dispatch('glGenBuffers', [1, uboOut]);
		const uboId = mem.readU32(uboOut);

		// Allocate buffer via glBindBuffer, then unbind generic target to 0
		dispatch('glBindBuffer', [GL_UNIFORM_BUFFER, uboId]);
		dispatch('glBufferData', [GL_UNIFORM_BUFFER, 64, 0, 0x88e8]);
		dispatch('glBindBuffer', [GL_UNIFORM_BUFFER, 0]);

		// Bind via glBindBufferRange ONLY (like Roblox Studio DeviceGL does!)
		dispatch('glBindBufferRange', [GL_UNIFORM_BUFFER, 0, uboId, 0, 64]);
		const mapped = dispatch('glMapBufferRange', [GL_UNIFORM_BUFFER, 0, 64, 0x0002]);
		assert.ok(mapped !== 0, 'glMapBufferRange must return non-null after glBindBufferRange');
		mem.writeU32(mapped, 0x3f800000);
		dispatch('glUnmapBuffer', [GL_UNIFORM_BUFFER]);
		assert.ok(calls.some((c) => c[0] === 'bufferSubData' && c[1] === GL_UNIFORM_BUFFER && c[3] === 64));

		dispatch('SwapBuffers', [0x5002]);
		assert.equal(presented.length, 1);
		assert.equal(presented[0].rgba[0], 10);
		assert.equal(presented[0].rgba[1], 20);
		assert.equal(presented[0].rgba[2], 30);
		assert.equal(presented[0].rgba[3], 255, 'SwapBuffers must force alpha=255 for opaque HWND');
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('glDrawBuffers/glReadBuffer map desktop GL_BACK_LEFT and glTexImage2D/glTexParameteri enforce WebGL2 rules', () => {
	const calls = [];
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		READ_FRAMEBUFFER_BINDING: 0x8caa,
		MAX_SAMPLES: 0x8d57,
		getParameter(p) {
			if (p === 0x1f00) return 'V';
			if (p === 0x1f01) return 'R';
			if (p === 0x8caa) return null; // default FB bound
			return 4;
		},
		getError() { return 0; },
		drawBuffers(b) { calls.push(['drawBuffers', b]); },
		readBuffer(b) { calls.push(['readBuffer', b]); },
		texImage2D(t, lv, ifmt, w, h, br, fmt, ty) { calls.push(['texImage2D', t, lv, ifmt, w, h, br, fmt, ty]); },
		texParameteri(t, p, v) { calls.push(['texParameteri', t, p, v]); },
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 4, height: 4 } }));
	try {
		const mem = new GuestMemory(8);
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry();
		const gfx = new Win32GraphicsEngine(imports, { defaultWidth: 4, defaultHeight: 4 });
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args = []) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const ctx = dispatch('wglCreateContext', [0x5003]);
		dispatch('wglMakeCurrent', [0x5003, ctx]);

		// glDrawBuffers([GL_BACK_LEFT=0x402]) -> [GL_BACK=0x405]
		const pBuf = mem.heapAlloc(4, true);
		mem.writeU32(pBuf, 0x0402);
		dispatch('glDrawBuffers', [1, pBuf]);
		assert.deepEqual(calls.find((c) => c[0] === 'drawBuffers'), ['drawBuffers', [0x0405]]);

		// glReadBuffer(GL_COLOR_ATTACHMENT0=0x8ce0) on default FB -> GL_BACK=0x405
		dispatch('glReadBuffer', [0x8ce0]);
		assert.deepEqual(calls.find((c) => c[0] === 'readBuffer'), ['readBuffer', 0x0405]);

		// glTexImage2D with mismatched RGB10_A2 + UNSIGNED_BYTE -> RGBA8 + RGBA + UNSIGNED_BYTE
		dispatch('glTexImage2D', [0x0de1, 0, 0x8059, 1210, 699, 0, 0x1908, 0x1401, 0]);
		assert.deepEqual(
			calls.find((c) => c[0] === 'texImage2D'),
			['texImage2D', 0x0de1, 0, 0x8058, 1210, 699, 0, 0x1908, 0x1401],
		);

		// glTexParameteri skips GL_GENERATE_MIPMAP (0x8191) and maps GL_CLAMP_TO_BORDER (0x812d) -> GL_CLAMP_TO_EDGE (0x812f)
		dispatch('glTexParameteri', [0x0de1, 0x8191, 1]);
		dispatch('glTexParameteri', [0x0de1, 0x2802, 0x812d]);
		assert.equal(calls.some((c) => c[0] === 'texParameteri' && c[2] === 0x8191), false);
		assert.deepEqual(
			calls.find((c) => c[0] === 'texParameteri' && c[2] === 0x2802),
			['texParameteri', 0x0de1, 0x2802, 0x812f],
		);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('glBindBuffer recreates buffer on ARRAY<->ELEMENT_ARRAY transition and glGetProgramiv handles 0x8b87', () => {
	const GL_ARRAY_BUFFER = 0x8892;
	const GL_ELEMENT_ARRAY_BUFFER = 0x8893;
	const GL_ACTIVE_UNIFORM_MAX_LENGTH = 0x8b87;
	let nextBufObj = 1;
	const log = [];
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		MAX_SAMPLES: 0x8d57,
		getParameter(p) { return p === 0x1f00 ? 'V' : p === 0x1f01 ? 'R' : 4; },
		getError() { return 0; },
		createBuffer() { const b = { id: nextBufObj++ }; log.push(['createBuffer', b.id]); return b; },
		deleteBuffer(b) { log.push(['deleteBuffer', b.id]); },
		bindBuffer(t, b) { log.push(['bindBuffer', t, b?.id ?? 0]); },
		bufferData(t, d) { log.push(['bufferData', t, d?.byteLength ?? d]); },
		createProgram() { return {}; },
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 4, height: 4 } }));
	try {
		const mem = new GuestMemory(8);
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry();
		const gfx = new Win32GraphicsEngine(imports, { defaultWidth: 4, defaultHeight: 4 });
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args = []) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const ctx = dispatch('wglCreateContext', [0x5004]);
		dispatch('wglMakeCurrent', [0x5004, ctx]);

		// Create & allocate buffer on GL_ARRAY_BUFFER, then rebind to GL_ELEMENT_ARRAY_BUFFER
		const pOut = mem.heapAlloc(4, true);
		dispatch('glGenBuffers', [1, pOut]);
		const bufId = mem.readU32(pOut);
		const pData = mem.heapAlloc(12, true);
		mem.writeU16(pData, 0); mem.writeU16(pData + 2, 1); mem.writeU16(pData + 4, 2);
		dispatch('glBindBuffer', [GL_ARRAY_BUFFER, bufId]);
		dispatch('glBufferData', [GL_ARRAY_BUFFER, 12, pData, 0x88e4]);
		dispatch('glBindBuffer', [GL_ELEMENT_ARRAY_BUFFER, bufId]);

		assert.ok(log.some((e) => e[0] === 'deleteBuffer' && e[1] === 1), 'old ARRAY_BUFFER must be deleted on ELEMENT_ARRAY transition');
		assert.ok(log.some((e) => e[0] === 'createBuffer' && e[1] === 2), 'new WebGLBuffer must be created for ELEMENT_ARRAY_BUFFER');
		assert.ok(log.some((e) => e[0] === 'bufferData' && e[1] === GL_ELEMENT_ARRAY_BUFFER && e[2] === 12), 'shadow bytes must be re-uploaded');

		// glGetProgramiv(GL_ACTIVE_UNIFORM_MAX_LENGTH) returns 64 without calling getProgramParameter
		const prog = dispatch('glCreateProgram', []);
		const pParam = mem.heapAlloc(4, true);
		dispatch('glGetProgramiv', [prog, GL_ACTIVE_UNIFORM_MAX_LENGTH, pParam]);
		assert.equal(mem.readU32(pParam), 64);

		// glInvalidateFramebuffer is a safe no-op
		dispatch('glInvalidateFramebuffer', [0x8d40, 1, pOut]);
	} finally {
		setWebGL2ContextFactory(null);
	}
});

test('lazy restore-safe materialization for unknown FBO/texture/buffer/VAO/sampler and GL_RED texSubImage2D', () => {
	const GL_FRAMEBUFFER = 0x8d40;
	const GL_COLOR_ATTACHMENT0 = 0x8ce0;
	const GL_TEXTURE_2D = 0x0de1;
	const GL_RED = 0x1903;
	const GL_R8 = 0x8229;
	const GL_UNSIGNED_BYTE = 0x1401;
	const GL_UNPACK_ALIGNMENT = 0x0cf5;
	const GL_UNPACK_ROW_LENGTH = 0x0cf2;
	const GL_UNPACK_SKIP_ROWS = 0x0cf3;
	const GL_UNPACK_SKIP_PIXELS = 0x0cf4;

	const calls = [];
	const pixelStore = new Map([
		[GL_UNPACK_ALIGNMENT, 4],
		[GL_UNPACK_ROW_LENGTH, 16],
		[GL_UNPACK_SKIP_ROWS, 2],
		[GL_UNPACK_SKIP_PIXELS, 3],
	]);
	let fboSeq = 1;
	let texSeq = 1;
	const fakeGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		MAX_SAMPLES: 0x8d57,
		UNPACK_ALIGNMENT: GL_UNPACK_ALIGNMENT,
		UNPACK_ROW_LENGTH: GL_UNPACK_ROW_LENGTH,
		UNPACK_SKIP_ROWS: GL_UNPACK_SKIP_ROWS,
		UNPACK_SKIP_PIXELS: GL_UNPACK_SKIP_PIXELS,
		getParameter(p) {
			if (p === 0x1f00) return 'V';
			if (p === 0x1f01) return 'R';
			if (pixelStore.has(p)) return pixelStore.get(p);
			return 4;
		},
		pixelStorei(p, v) {
			pixelStore.set(p, v);
			calls.push(['pixelStorei', p, v]);
		},
		getError() { return 0; },
		createFramebuffer() { const f = { fboObj: fboSeq++ }; calls.push(['createFramebuffer', f.fboObj]); return f; },
		bindFramebuffer(t, f) { calls.push(['bindFramebuffer', t, f?.fboObj ?? 0]); },
		drawBuffers(b) { calls.push(['drawBuffers', b]); },
		createTexture() { const t = { texObj: texSeq++ }; calls.push(['createTexture', t.texObj]); return t; },
		bindTexture(t, o) { calls.push(['bindTexture', t, o?.texObj ?? 0]); },
		texImage2D(t, lv, ifmt, w, h, border, fmt, ty, data) {
			calls.push(['texImage2D', t, lv, ifmt, w, h, fmt, ty, data]);
		},
		texSubImage2D(t, lv, xo, yo, w, h, fmt, ty, data) {
			calls.push(['texSubImage2D', t, lv, xo, yo, w, h, fmt, ty, data.byteLength, pixelStore.get(GL_UNPACK_ALIGNMENT), pixelStore.get(GL_UNPACK_ROW_LENGTH), pixelStore.get(GL_UNPACK_SKIP_ROWS), pixelStore.get(GL_UNPACK_SKIP_PIXELS)]);
		},
		createProgram() { return {}; },
	};
	setWebGL2ContextFactory(() => ({ gl: fakeGl, canvas: { width: 16, height: 16 } }));
	try {
		const mem = new GuestMemory(8);
		const cpu = new X86Cpu(mem);
		cpu.regs[4] = 0x0040_0000;
		const imports = new HleImportRegistry();
		const gfx = new Win32GraphicsEngine(imports, { defaultWidth: 16, defaultHeight: 16 });
		const { readArg, returnStdcall, callStdcall } = makeStdcallHelper(mem);
		const dispatch = (fn, args = []) =>
			callStdcall(cpu, () => gfx.dispatch('opengl32.dll', fn, cpu, mem, readArg, returnStdcall, () => {}), args);

		const ctx = dispatch('wglCreateContext', [0x5005]);
		dispatch('wglMakeCurrent', [0x5005, ctx]);

		// Pre-restore FBO 487 must be lazily materialized instead of binding null
		dispatch('glBindFramebuffer', [GL_FRAMEBUFFER, 487]);
		assert.equal(dispatch('glIsFramebuffer', [487]), 1);
		assert.ok(calls.some((c) => c[0] === 'bindFramebuffer' && c[1] === GL_FRAMEBUFFER && c[2] === 1));
		const pBufs = mem.heapAlloc(4, true);
		mem.writeU32(pBufs, GL_COLOR_ATTACHMENT0);
		dispatch('glDrawBuffers', [1, pBufs]);
		assert.deepEqual(calls.find((c) => c[0] === 'drawBuffers'), ['drawBuffers', [GL_COLOR_ATTACHMENT0]]);

		// Subsequent created program ID must be strictly greater than 487
		const newProg = dispatch('glCreateProgram', []);
		assert.ok(newProg > 487, `Expected new program ID > 487, got ${newProg}`);

		// Pre-restore GL_RED texture upload resets unpack state and allocates R8 storage before texSubImage2D
		dispatch('glBindTexture', [GL_TEXTURE_2D, 300]);
		assert.equal(dispatch('glIsTexture', [300]), 1);
		const pPixels = mem.heapAlloc(2048, true);
		mem.writeU8(pPixels, 0xab);
		dispatch('glTexSubImage2D', [GL_TEXTURE_2D, 0, 0, 0, 2048, 1, GL_RED, GL_UNSIGNED_BYTE, pPixels]);
		const initTex = calls.find((c) => c[0] === 'texImage2D');
		assert.ok(initTex, 'expected lazy R8 allocation for unallocated pre-restore texture');
		assert.equal(initTex[3], GL_R8);
		assert.equal(initTex[4], 2048);
		assert.equal(initTex[5], 1);
		assert.equal(initTex[6], GL_RED);
		assert.equal(initTex[8], null);
		const subTex = calls.find((c) => c[0] === 'texSubImage2D');
		assert.deepEqual(subTex.slice(9), [2048, 1, 0, 0, 0]);
		// Previous unpack state must be restored afterwards
		assert.equal(pixelStore.get(GL_UNPACK_ALIGNMENT), 4);
		assert.equal(pixelStore.get(GL_UNPACK_ROW_LENGTH), 16);
		assert.equal(pixelStore.get(GL_UNPACK_SKIP_ROWS), 2);
		assert.equal(pixelStore.get(GL_UNPACK_SKIP_PIXELS), 3);
	} finally {
		setWebGL2ContextFactory(null);
	}
});
