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
		assert.ok(log.some((e) => e[0] === 'bufferSubData' && e[3] === 16));
	} finally {
		setWebGL2ContextFactory(null);
	}
});
