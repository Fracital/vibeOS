// Regression guard for real software OpenGL / WebGL2 EGL capability in x86hle.
// Verifies:
//   1. isWebGL2Available() truthfully returns false in headless Node (no fake EGL).
//   2. wantsRealImportDll('opengl32sw.dll') === true so a real Mesa PE32 DLL loads from VFS.
//   3. WebGL2EglBackend marshals GLSL shader compile/link, uniforms, BGRA textures,
//      client-side vertex/index arrays, glDrawElements, and Y-flipped swapBuffers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { wantsRealImportDll } = await import('./importPrefetch.ts');
const { isWebGL2Available, WebGL2EglBackend } = await import('./webgl2EglBackend.ts');

test('headless Node truthfully reports no WebGL2 and routes opengl32sw.dll to real PE loader', () => {
	assert.equal(isWebGL2Available(), false);
	assert.equal(wantsRealImportDll('opengl32sw.dll'), true);
	assert.equal(wantsRealImportDll('opengl32.dll'), false);
});

test('WebGL2EglBackend marshals GLSL shaders, uniforms, BGRA textures, client-side draws, and Y-flip', () => {
	const log = [];
	const mockGl = {
		VENDOR: 0x1f00,
		RENDERER: 0x1f01,
		VERSION: 0x1f02,
		ARRAY_BUFFER: 0x8892,
		ELEMENT_ARRAY_BUFFER: 0x8893,
		STREAM_DRAW: 0x88e0,
		FRAMEBUFFER: 0x8d40,
		READ_FRAMEBUFFER: 0x8ca8,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		PACK_ALIGNMENT: 0x0d05,
		UNPACK_ALIGNMENT: 0x0cf5,
		MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
		getParameter: (p) => (p === 0x1f00 ? 'TestVendor' : p === 0x1f01 ? 'TestWebGL2' : 16),
		getError: () => 0,
		createShader: (type) => ({ kind: 'shader', type }),
		shaderSource: (sh, src) => log.push(['shaderSource', sh.type, src]),
		compileShader: (sh) => log.push(['compileShader', sh.type]),
		getShaderParameter: (_sh, pname) => (pname === 0x8b81 ? true : 0),
		getShaderInfoLog: () => '',
		createProgram: () => ({ kind: 'program' }),
		attachShader: (p, sh) => log.push(['attachShader', sh.type]),
		linkProgram: () => log.push(['linkProgram']),
		getProgramParameter: (_p, pname) => (pname === 0x8b82 ? true : 0),
		getProgramInfoLog: () => '',
		useProgram: (p) => log.push(['useProgram', Boolean(p)]),
		getUniformLocation: (_p, name) => ({ uniform: name }),
		uniformMatrix4fv: (loc, transpose, arr) => log.push(['uniformMatrix4fv', loc.uniform, transpose, arr.length, arr[0]]),
		createTexture: () => ({ kind: 'tex' }),
		bindTexture: () => {},
		pixelStorei: () => {},
		texImage2D: (_t, _l, internal, w, h, _b, fmt, _ty, data) => {
			log.push(['texImage2D', internal, w, h, fmt, data ? Array.from(data.slice(0, 4)) : null]);
		},
		createBuffer: () => ({ kind: 'buf' }),
		bindBuffer: (target, buf) => log.push(['bindBuffer', target, Boolean(buf)]),
		bufferData: (target, data) => log.push(['bufferData', target, data.byteLength]),
		enableVertexAttribArray: (idx) => log.push(['enableVertexAttribArray', idx]),
		vertexAttribPointer: (idx, size, type, norm, stride, off) =>
			log.push(['vertexAttribPointer', idx, size, type, norm, stride, off]),
		drawElements: (mode, count, type, off) => log.push(['drawElements', mode, count, type, off]),
		bindFramebuffer: () => {},
		readPixels: (_x, _y, w, h, _f, _t, out) => {
			// Bottom row (y=0 in GL) = red, top row (y=1 in GL) = green
			for (let x = 0; x < w; x++) {
				const b = x * 4;
				out[b] = 255; out[b + 1] = 0; out[b + 2] = 0; out[b + 3] = 255;
				const t = (w + x) * 4;
				out[t] = 0; out[t + 1] = 255; out[t + 2] = 0; out[t + 3] = 255;
			}
		},
	};

	const mem = new GuestMemory(4);
	const cpu = new X86Cpu(mem);
	const backend = new WebGL2EglBackend(2, 2, mockGl);
	assert.equal(backend.isReady, true);

	let lastRet = 0;
	const call = (fn, args) => {
		const ok = backend.dispatch(
			fn,
			cpu,
			mem,
			(_c, i) => args[i] ?? 0,
			(_c, ret) => { lastRet = ret >>> 0; },
		);
		assert.equal(ok, true, `expected ${fn} to be handled`);
		return lastRet;
	};

	// Compile VS + FS and link program
	const vs = call('glCreateShader', [0x8b31]);
	const vsStr = mem.allocStaticStringA('attribute vec2 pos; void main(){gl_Position=vec4(pos,0.,1.);}');
	const strArr = mem.virtualAlloc(0, 4096, 0x3000, 0x04);
	mem.writeU32(strArr, vsStr);
	call('glShaderSource', [vs, 1, strArr, 0]);
	call('glCompileShader', [vs]);
	const statusPtr = strArr + 64;
	call('glGetShaderiv', [vs, 0x8b81, statusPtr]);
	assert.equal(mem.readU32(statusPtr), 1);

	const prog = call('glCreateProgram', []);
	call('glAttachShader', [prog, vs]);
	call('glLinkProgram', [prog]);
	call('glUseProgram', [prog]);

	// Uniform matrix4fv
	const uName = mem.allocStaticStringA('qt_Matrix');
	const uLoc = call('glGetUniformLocation', [prog, uName]);
	assert.ok(uLoc > 0);
	const matPtr = strArr + 128;
	mem.writeF32(matPtr, 2.0);
	call('glUniformMatrix4fv', [uLoc, 1, 0, matPtr]);

	// BGRA texture upload swizzles B and R into RGBA
	const bgraPtr = strArr + 256;
	mem.writeBytes(bgraPtr, new Uint8Array([10, 20, 30, 255]));
	call('glTexImage2D', [0x0de1, 0, 0x80e1, 1, 1, 0, 0x80e1, 0x1401, bgraPtr]);
	const texCall = log.find((e) => e[0] === 'texImage2D');
	assert.deepEqual(texCall, ['texImage2D', 0x1908, 1, 1, 0x1908, [30, 20, 10, 255]]);

	// Client-side vertex + index arrays upload to scratch WebGLBuffers before drawElements
	const vertsPtr = strArr + 512;
	for (let i = 0; i < 6; i++) mem.writeF32(vertsPtr + i * 4, i * 0.5);
	const idxPtr = strArr + 640;
	mem.writeU16(idxPtr, 0);
	mem.writeU16(idxPtr + 2, 1);
	mem.writeU16(idxPtr + 4, 2);
	call('glEnableVertexAttribArray', [0]);
	call('glVertexAttribPointer', [0, 2, 0x1406, 0, 8, vertsPtr]);
	call('glDrawElements', [4, 3, 0x1403, idxPtr]);
	assert.equal(backend.totalDraws, 1);
	assert.ok(log.some((e) => e[0] === 'drawElements' && e[2] === 3 && e[4] === 0));

	// swapBuffers flips GL bottom-left row 0 (red) to DOM bottom row, GL top row (green) to DOM row 0
	const frame = backend.swapBuffers(2, 2);
	assert.ok(frame);
	assert.deepEqual(Array.from(frame.rgba.slice(0, 4)), [0, 255, 0, 255]);
	assert.deepEqual(Array.from(frame.rgba.slice(8, 12)), [255, 0, 0, 255]);

	// Binding queries return tracked integer IDs (required by QOpenGLFramebufferObject::bind)
	const outInt = strArr + 700;
	call('glGetIntegerv', [0x8b8d /* GL_CURRENT_PROGRAM */, outInt]);
	assert.equal(mem.readU32(outInt), prog);
	call('glGetVertexAttribiv', [0, 0x8622 /* GL_VERTEX_ATTRIB_ARRAY_ENABLED */, outInt]);
	assert.equal(mem.readU32(outInt), 1);
	call('glGetVertexAttribiv', [0, 0x8623 /* GL_VERTEX_ATTRIB_ARRAY_SIZE */, outInt]);
	assert.equal(mem.readU32(outInt), 2);
	call('glPointSize', [0x3f800000]);
});
