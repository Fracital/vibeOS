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

test('WebGL2EglBackend caches GL state, avoids sync stalls, and reuses scratch buffers/textures', () => {
	const counts = {
		finish: 0,
		flush: 0,
		getUniform: 0,
		useProgram: 0,
		bindBuffer: 0,
		bindTexture: 0,
		activeTexture: 0,
		enable: 0,
		disable: 0,
		viewport: 0,
		blendFunc: 0,
		texParameteri: 0,
		texImage2D: 0,
		texSubImage2D: 0,
		bufferData: 0,
		bufferSubData: 0,
		enableVertexAttribArray: 0,
		vertexAttribPointer: 0,
		uniform1i: 0,
		uniform4f: 0,
		uniformMatrix4fv: 0,
		pixelStorei: 0,
	};
	let nextHandle = 1;
	const mockGl = {
		ARRAY_BUFFER: 0x8892,
		ELEMENT_ARRAY_BUFFER: 0x8893,
		STREAM_DRAW: 0x88e0,
		FRAMEBUFFER: 0x8d40,
		READ_FRAMEBUFFER: 0x8ca8,
		TEXTURE_2D: 0x0de1,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		PACK_ALIGNMENT: 0x0d05,
		UNPACK_ALIGNMENT: 0x0cf5,
		getError: () => 0,
		finish: () => { counts.finish++; },
		flush: () => { counts.flush++; },
		createShader: () => ({ id: nextHandle++ }),
		shaderSource: () => {},
		compileShader: () => {},
		getShaderParameter: () => true,
		createProgram: () => ({ id: nextHandle++ }),
		attachShader: () => {},
		linkProgram: () => {},
		getProgramParameter: (_p, pname) => (pname === 0x8b86 /* GL_ACTIVE_UNIFORMS */ ? 1 : true),
		getActiveUniform: () => ({ name: 'uTex', size: 1, type: 0x8b5e /* GL_SAMPLER_2D */ }),
		getUniformLocation: (_p, name) => ({ name }),
		getUniform: () => { counts.getUniform++; return 0; },
		useProgram: () => { counts.useProgram++; },
		uniform1i: () => { counts.uniform1i++; },
		uniform4f: () => { counts.uniform4f++; },
		uniformMatrix4fv: () => { counts.uniformMatrix4fv++; },
		createBuffer: () => ({ id: nextHandle++ }),
		bindBuffer: () => { counts.bindBuffer++; },
		bufferData: () => { counts.bufferData++; },
		bufferSubData: () => { counts.bufferSubData++; },
		createTexture: () => ({ id: nextHandle++ }),
		activeTexture: () => { counts.activeTexture++; },
		bindTexture: () => { counts.bindTexture++; },
		texParameteri: () => { counts.texParameteri++; },
		texImage2D: () => { counts.texImage2D++; },
		texSubImage2D: () => { counts.texSubImage2D++; },
		copyTexImage2D: () => {},
		copyTexSubImage2D: () => {},
		createFramebuffer: () => ({ id: nextHandle++ }),
		bindFramebuffer: () => {},
		framebufferTexture2D: () => {},
		enable: () => { counts.enable++; },
		disable: () => { counts.disable++; },
		viewport: () => { counts.viewport++; },
		blendFunc: () => { counts.blendFunc++; },
		enableVertexAttribArray: () => { counts.enableVertexAttribArray++; },
		vertexAttribPointer: () => { counts.vertexAttribPointer++; },
		drawElements: () => {},
		pixelStorei: () => { counts.pixelStorei++; },
		readPixels: () => {},
	};

	const mem = new GuestMemory(4);
	const cpu = new X86Cpu(mem);
	const backend = new WebGL2EglBackend(4, 4, mockGl);
	let lastRet = 0;
	const call = (fn, args = []) => {
		backend.dispatch(fn, cpu, mem, (_c, i) => args[i] ?? 0, (_c, ret) => { lastRet = ret >>> 0; });
		return lastRet;
	};
	const arena = mem.virtualAlloc(0, 4096, 0x3000, 0x04);

	// glFinish avoids hard sync stall by delegating to gl.flush().
	call('glFinish');
	assert.equal(counts.finish, 0);
	assert.equal(counts.flush, 1);

	// Program + redundant state calls.
	const prog = call('glCreateProgram');
	call('glLinkProgram', [prog]);
	call('glUseProgram', [prog]);
	call('glUseProgram', [prog]);
	assert.equal(counts.useProgram, 1);

	call('glEnable', [0x0be2 /* GL_BLEND */]);
	call('glEnable', [0x0be2 /* GL_BLEND */]);
	assert.equal(counts.enable, 1);
	call('glDisable', [0x0be2 /* GL_BLEND */]);
	call('glDisable', [0x0be2 /* GL_BLEND */]);
	assert.equal(counts.disable, 1);

	call('glViewport', [0, 0, 4, 4]);
	call('glViewport', [0, 0, 4, 4]);
	assert.equal(counts.viewport, 1);

	call('glBlendFunc', [1, 0x0303]);
	call('glBlendFunc', [1, 0x0303]);
	assert.equal(counts.blendFunc, 1);

	// Redundant uniforms are skipped; changed uniforms upload.
	const uTexName = mem.allocStaticStringA('uTex');
	const uTexLoc = call('glGetUniformLocation', [prog, uTexName]);
	call('glUniform1i', [uTexLoc, 0]);
	call('glUniform1i', [uTexLoc, 0]);
	assert.equal(counts.uniform1i, 1);

	const uColName = mem.allocStaticStringA('uCol');
	const uColLoc = call('glGetUniformLocation', [prog, uColName]);
	call('glUniform4f', [uColLoc, 0x3f800000, 0, 0, 0x3f800000]);
	call('glUniform4f', [uColLoc, 0x3f800000, 0, 0, 0x3f800000]);
	assert.equal(counts.uniform4f, 1);
	call('glUniform4f', [uColLoc, 0, 0, 0, 0x3f800000]);
	assert.equal(counts.uniform4f, 2);

	const uMatName = mem.allocStaticStringA('uMat');
	const uMatLoc = call('glGetUniformLocation', [prog, uMatName]);
	const matPtr = arena + 64;
	mem.writeF32(matPtr, 1.0);
	call('glUniformMatrix4fv', [uMatLoc, 1, 0, matPtr]);
	call('glUniformMatrix4fv', [uMatLoc, 1, 0, matPtr]);
	assert.equal(counts.uniformMatrix4fv, 1);
	mem.writeF32(matPtr, 3.0);
	call('glUniformMatrix4fv', [uMatLoc, 1, 0, matPtr]);
	assert.equal(counts.uniformMatrix4fv, 2);

	// Texture binding, texParameteri, and texSubImage2D reuse on same-size upload.
	const texIdPtr = arena + 200;
	call('glGenTextures', [1, texIdPtr]);
	const texId = mem.readU32(texIdPtr);
	call('glActiveTexture', [0x84c0]);
	call('glActiveTexture', [0x84c0]);
	assert.equal(counts.activeTexture, 1);
	call('glBindTexture', [0x0de1, texId]);
	call('glBindTexture', [0x0de1, texId]);
	assert.equal(counts.bindTexture, 1);
	call('glTexParameteri', [0x0de1, 0x2801, 0x2601]);
	call('glTexParameteri', [0x0de1, 0x2801, 0x2601]);
	assert.equal(counts.texParameteri, 1);

	const pxPtr = arena + 256;
	mem.writeBytes(pxPtr, new Uint8Array(16).fill(128));
	call('glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, pxPtr]);
	call('glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, pxPtr]);
	assert.equal(counts.texImage2D, 1);
	assert.equal(counts.texSubImage2D, 1);

	// Buffer binding + vertex attrib caching.
	const bufIdPtr = arena + 320;
	call('glGenBuffers', [1, bufIdPtr]);
	const bufId = mem.readU32(bufIdPtr);
	call('glBindBuffer', [0x8892, bufId]);
	call('glBindBuffer', [0x8892, bufId]);
	assert.equal(counts.bindBuffer, 1);
	call('glEnableVertexAttribArray', [0]);
	call('glEnableVertexAttribArray', [0]);
	assert.equal(counts.enableVertexAttribArray, 1);
	call('glVertexAttribPointer', [0, 2, 0x1406, 0, 8, 0]);
	call('glVertexAttribPointer', [0, 2, 0x1406, 0, 8, 0]);
	assert.equal(counts.vertexAttribPointer, 1);

	// Feedback draw reads cached sampler unit 0 without calling gl.getUniform().
	const fbIdPtr = arena + 340;
	call('glGenFramebuffers', [1, fbIdPtr]);
	const fbId = mem.readU32(fbIdPtr);
	call('glBindFramebuffer', [0x8d40, fbId]);
	call('glFramebufferTexture2D', [0x8d40, 0x8ce0, 0x0de1, texId, 0]);

	// Client-side scratch VBO/IBO reuse bufferSubData on second draw.
	call('glBindBuffer', [0x8892, 0]);
	const vertsPtr = arena + 512;
	const idxPtr = arena + 640;
	mem.writeU16(idxPtr, 0);
	mem.writeU16(idxPtr + 2, 1);
	mem.writeU16(idxPtr + 4, 2);
	call('glVertexAttribPointer', [0, 2, 0x1406, 0, 8, vertsPtr]);
	call('glDrawElements', [4, 3, 0x1403, idxPtr]);
	assert.equal(counts.getUniform, 0);
	const bufDataAfterFirst = counts.bufferData;
	call('glDrawElements', [4, 3, 0x1403, idxPtr]);
	assert.equal(counts.getUniform, 0);
	assert.equal(counts.bufferData, bufDataAfterFirst);
	assert.equal(counts.bufferSubData, 2);

	// swapBuffers skips redundant pixelStorei(PACK_ALIGNMENT, 4).
	const pixelStoreiBefore = counts.pixelStorei;
	backend.swapBuffers(4, 4);
	assert.equal(counts.pixelStorei, pixelStoreiBefore);
});

test('WebGL2EglBackend guards invalid glPixelStorei, skips unallocated glTexSubImage2D, and drains stale errors on importGlState', () => {
	const pixelStoreCalls = [];
	const texSubImageCalls = [];
	let pendingErrors = [0x502];
	let nextHandle = 1;
	const mockGl = {
		ARRAY_BUFFER: 0x8892,
		ELEMENT_ARRAY_BUFFER: 0x8893,
		FRAMEBUFFER: 0x8d40,
		READ_FRAMEBUFFER: 0x8ca8,
		TEXTURE_2D: 0x0de1,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		PACK_ALIGNMENT: 0x0d05,
		UNPACK_ALIGNMENT: 0x0cf5,
		getError: () => pendingErrors.shift() ?? 0,
		createTexture: () => ({ id: nextHandle++ }),
		bindTexture: () => {},
		pixelStorei: (pname, param) => { pixelStoreCalls.push([pname, param]); },
		texImage2D: () => {},
		texSubImage2D: (...args) => { texSubImageCalls.push(args); },
		bindBuffer: () => {},
		bindFramebuffer: () => {},
		activeTexture: () => {},
		createShader: () => ({ id: nextHandle++ }),
		shaderSource: () => {},
		compileShader: () => {},
		createProgram: () => ({ id: nextHandle++ }),
		attachShader: () => {},
		bindAttribLocation: () => {},
		linkProgram: () => {},
		createBuffer: () => ({ id: nextHandle++ }),
		bufferData: () => {},
		createRenderbuffer: () => ({ id: nextHandle++ }),
		createFramebuffer: () => ({ id: nextHandle++ }),
		deleteFramebuffer: () => {},
	};

	const mem = new GuestMemory(4);
	const cpu = new X86Cpu(mem);
	const backend = new WebGL2EglBackend(4, 4, mockGl);
	let lastRet = 0;
	const call = (fn, args = []) => {
		backend.dispatch(fn, cpu, mem, (_c, i) => args[i] ?? 0, (_c, ret) => { lastRet = ret >>> 0; });
		return lastRet;
	};
	const arena = mem.virtualAlloc(0, 4096, 0x3000, 0x04);

	// 1. importGlState clamps invalid alignment values and drains stale GL errors (0x502).
	const snap = backend.exportGlState();
	snap.unpackAlignment = 3;
	snap.packAlignment = 0;
	backend.importGlState(snap);
	assert.deepEqual(pixelStoreCalls, [
		[0x0cf5, 1],
		[0x0cf5, 4],
		[0x0d05, 4],
	]);
	assert.equal(backend.lastGlError, 0);
	assert.equal(call('glGetError'), 0);

	// 2. glPixelStorei ignores unsupported desktop-GL pnames, invalid alignments, and negative row/skip params.
	pixelStoreCalls.length = 0;
	call('glPixelStorei', [0x0cf5 /* GL_UNPACK_ALIGNMENT */, 3]);
	call('glPixelStorei', [0x0d05 /* GL_PACK_ALIGNMENT */, 0]);
	call('glPixelStorei', [0x0cf0 /* GL_UNPACK_SWAP_BYTES */, 1]);
	call('glPixelStorei', [0x0d00 /* GL_PACK_SWAP_BYTES */, 1]);
	call('glPixelStorei', [0x0d02 /* GL_PACK_ROW_LENGTH */, -4]);
	call('glPixelStorei', [0x806e /* GL_UNPACK_IMAGE_HEIGHT */, -1]);
	assert.deepEqual(pixelStoreCalls, []);

	// Valid alignments and non-negative WebGL2 store params are forwarded.
	call('glPixelStorei', [0x0cf5 /* GL_UNPACK_ALIGNMENT */, 1]);
	call('glPixelStorei', [0x0d05 /* GL_PACK_ALIGNMENT */, 8]);
	call('glPixelStorei', [0x0d02 /* GL_PACK_ROW_LENGTH */, 16]);
	assert.deepEqual(pixelStoreCalls, [
		[0x0cf5, 1],
		[0x0d05, 8],
		[0x0d02, 16],
	]);

	// 3. glTexSubImage2D onto a bound but unallocated 2D texture handle is skipped without calling GL.
	const pxPtr = arena + 256;
	mem.writeBytes(pxPtr, new Uint8Array(16).fill(255));
	const texIdPtr = arena + 200;
	call('glGenTextures', [1, texIdPtr]);
	const texId = mem.readU32(texIdPtr);
	call('glBindTexture', [0x0de1, texId]);
	call('glTexSubImage2D', [0x0de1, 0, 0, 0, 2, 2, 0x1908, 0x1401, pxPtr]);
	assert.equal(texSubImageCalls.length, 0);

	// After glTexImage2D allocates level 0 storage, glTexSubImage2D proceeds normally.
	call('glTexImage2D', [0x0de1, 0, 0x1908, 2, 2, 0, 0x1908, 0x1401, 0]);
	call('glTexSubImage2D', [0x0de1, 0, 0, 0, 2, 2, 0x1908, 0x1401, pxPtr]);
	assert.equal(texSubImageCalls.length, 1);
});
