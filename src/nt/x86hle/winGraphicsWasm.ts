// Loader for public/vibedos-wasm/vibe-gfx.wasm (rust/crates/vibe-gfx-wasm).
// Default: ON. Opt out with setWinGraphicsWasmEnabled(false) or
// globalThis.__VIBE_GFX_WASM__ = false.

export interface GfxScreenVertex {
	sx: number;
	sy: number;
	z: number;
	invW: number;
	r: number;
	g: number;
	b: number;
	a: number;
	u: number;
	v: number;
}

export interface GfxSoftwareTexture {
	width: number;
	height: number;
	data: Uint8Array;
	wrapS: number;
	wrapT: number;
}

export interface GfxRasterTarget {
	width: number;
	height: number;
	rgba: Uint8Array;
	depth: Float32Array;
	scissorEnabled: boolean;
	scissorX: number;
	scissorY: number;
	scissorW: number;
	scissorH: number;
	depthTest: boolean;
	depthMask: boolean;
	depthFunc: number;
	blendEnabled: boolean;
	blendSrc: number;
	blendDst: number;
	cullEnabled: boolean;
	cullMode: number;
	frontFace: number;
	texture: GfxSoftwareTexture | null;
}

export interface DecodedBmpRgba {
	width: number;
	height: number;
	rgba: Uint8Array;
}

export interface VibeGfxWasmExports {
	memory: WebAssembly.Memory;
	gfx_alloc: (len: number) => number;
	gfx_free: (ptr: number, len: number) => void;
	gfx_alloc_f32: (len: number) => number;
	gfx_free_f32: (ptr: number, len: number) => void;
	gfx_alloc_f64: (len: number) => number;
	gfx_free_f64: (ptr: number, len: number) => void;
	gfx_alloc_i32: (len: number) => number;
	gfx_free_i32: (ptr: number, len: number) => void;
	gfx_mat4_identity_wasm: (outPtr: number) => void;
	gfx_mat4_multiply_wasm: (aPtr: number, bPtr: number, outPtr: number) => void;
	gfx_mat4_transform_vec4_wasm: (
		mPtr: number,
		x: number,
		y: number,
		z: number,
		w: number,
		outPtr: number,
	) => void;
	gfx_mat4_ortho_wasm: (
		left: number,
		right: number,
		bottom: number,
		top: number,
		zNear: number,
		zFar: number,
		outPtr: number,
	) => void;
	gfx_mat4_frustum_wasm: (
		left: number,
		right: number,
		bottom: number,
		top: number,
		zNear: number,
		zFar: number,
		outPtr: number,
	) => void;
	gfx_mat4_translate_wasm: (x: number, y: number, z: number, outPtr: number) => void;
	gfx_mat4_scale_wasm: (x: number, y: number, z: number, outPtr: number) => void;
	gfx_mat4_rotate_wasm: (
		angleDeg: number,
		x: number,
		y: number,
		z: number,
		outPtr: number,
	) => void;
	gfx_mat4_look_at_wasm: (
		eyeX: number,
		eyeY: number,
		eyeZ: number,
		centerX: number,
		centerY: number,
		centerZ: number,
		upX: number,
		upY: number,
		upZ: number,
		outPtr: number,
	) => void;
	gfx_rasterize_triangle_wasm: (
		rgbaPtr: number,
		rgbaLen: number,
		depthPtr: number,
		depthLen: number,
		paramsPtr: number,
		texPtr: number,
		texLen: number,
		v0Ptr: number,
		v1Ptr: number,
		v2Ptr: number,
	) => void;
	gfx_rasterize_line_wasm: (
		rgbaPtr: number,
		rgbaLen: number,
		depthPtr: number,
		depthLen: number,
		paramsPtr: number,
		v0Ptr: number,
		v1Ptr: number,
	) => void;
	gfx_d2d_blend_pixel_wasm: (
		rgbaPtr: number,
		rgbaLen: number,
		width: number,
		height: number,
		x: number,
		y: number,
		r: number,
		g: number,
		b: number,
		a: number,
	) => void;
	gfx_d2d_fill_rect_wasm: (
		rgbaPtr: number,
		rgbaLen: number,
		width: number,
		height: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		r: number,
		g: number,
		b: number,
		alpha: number,
	) => void;
	gfx_d2d_draw_line_wasm: (
		rgbaPtr: number,
		rgbaLen: number,
		width: number,
		height: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		r: number,
		g: number,
		b: number,
		alpha: number,
		strokeWidth: number,
	) => void;
	gfx_bmp_probe_wasm: (srcPtr: number, srcLen: number, outWhPtr: number) => number;
	gfx_bmp_decode_wasm: (srcPtr: number, srcLen: number, dstPtr: number, dstLen: number) => number;
}

let cachedExports: VibeGfxWasmExports | null = null;
let wasmEnabled = true;
let failureWarned = false;

const BMP_SCRATCH_MAX_KEEP = 8 * 1024 * 1024;
let bmpScratchEx: VibeGfxWasmExports | null = null;
let bmpSrcPtr = 0;
let bmpSrcCap = 0;
let bmpDstPtr = 0;
let bmpDstCap = 0;
let bmpWhPtr = 0;

function resetBmpScratch(): void {
	bmpScratchEx = null;
	bmpSrcPtr = 0;
	bmpSrcCap = 0;
	bmpDstPtr = 0;
	bmpDstCap = 0;
	bmpWhPtr = 0;
}

export function setWinGraphicsWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isWinGraphicsWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_GFX_WASM__?: boolean };
	if (g.__VIBE_GFX_WASM__ === false) return false;
	if (g.__VIBE_GFX_WASM__ === true) return true;
	return wasmEnabled;
}

export function isWinGraphicsWasmReady(): boolean {
	return cachedExports !== null;
}

export function getWinGraphicsWasmExports(): VibeGfxWasmExports | null {
	if (!isWinGraphicsWasmEnabled()) return null;
	return cachedExports;
}

export function resetWinGraphicsWasmForTest(): void {
	cachedExports = null;
	wasmEnabled = true;
	failureWarned = false;
	resetBmpScratch();
}

export async function initWinGraphicsWasmFromBytes(
	bytes: ArrayBuffer | Uint8Array,
): Promise<VibeGfxWasmExports> {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
	cachedExports = instance.exports as unknown as VibeGfxWasmExports;
	failureWarned = false;
	resetBmpScratch();
	return cachedExports;
}

export async function initWinGraphicsWasmFromUrl(
	url = '/vibedos-wasm/vibe-gfx.wasm',
): Promise<VibeGfxWasmExports | null> {
	if (!isWinGraphicsWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	try {
		const res = await fetch(url);
		if (!res.ok) {
			if (!failureWarned) {
				failureWarned = true;
				console.warn(`[vibe-gfx.wasm] HTTP ${res.status} loading ${url}, falling back to TS`);
			}
			return null;
		}
		if (
			typeof WebAssembly.instantiateStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			const { instance } = await WebAssembly.instantiateStreaming(res, {});
			cachedExports = instance.exports as unknown as VibeGfxWasmExports;
			failureWarned = false;
			resetBmpScratch();
			return cachedExports;
		}
		return await initWinGraphicsWasmFromBytes(await res.arrayBuffer());
	} catch (err) {
		if (!failureWarned) {
			failureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-gfx.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
		}
		return null;
	}
}

function readOutMat4(ex: VibeGfxWasmExports, outPtr: number): Float32Array {
	const out = new Float32Array(16);
	out.set(new Float32Array(ex.memory.buffer, outPtr, 16));
	return out;
}

function withOutMat4(ex: VibeGfxWasmExports, fn: (outPtr: number) => void): Float32Array {
	const outPtr = ex.gfx_alloc_f32(16) >>> 0;
	try {
		fn(outPtr);
		return readOutMat4(ex, outPtr);
	} finally {
		ex.gfx_free_f32(outPtr, 16);
	}
}

export function wasmMat4Identity(): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) => ex.gfx_mat4_identity_wasm(outPtr));
}

export function wasmMat4Multiply(a: Float32Array, b: Float32Array): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	const aPtr = ex.gfx_alloc_f32(16) >>> 0;
	const bPtr = ex.gfx_alloc_f32(16) >>> 0;
	const outPtr = ex.gfx_alloc_f32(16) >>> 0;
	try {
		new Float32Array(ex.memory.buffer, aPtr, 16).set(a);
		new Float32Array(ex.memory.buffer, bPtr, 16).set(b);
		ex.gfx_mat4_multiply_wasm(aPtr, bPtr, outPtr);
		return readOutMat4(ex, outPtr);
	} finally {
		ex.gfx_free_f32(outPtr, 16);
		ex.gfx_free_f32(bPtr, 16);
		ex.gfx_free_f32(aPtr, 16);
	}
}

export function wasmMat4TransformVec4(
	m: Float32Array,
	x: number,
	y: number,
	z: number,
	w: number,
): [number, number, number, number] | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	const mPtr = ex.gfx_alloc_f32(16) >>> 0;
	const outPtr = ex.gfx_alloc_f64(4) >>> 0;
	try {
		new Float32Array(ex.memory.buffer, mPtr, 16).set(m);
		ex.gfx_mat4_transform_vec4_wasm(mPtr, x, y, z, w, outPtr);
		const out = new Float64Array(ex.memory.buffer, outPtr, 4);
		return [out[0], out[1], out[2], out[3]];
	} finally {
		ex.gfx_free_f64(outPtr, 4);
		ex.gfx_free_f32(mPtr, 16);
	}
}

export function wasmMat4Ortho(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) =>
		ex.gfx_mat4_ortho_wasm(left, right, bottom, top, zNear, zFar, outPtr),
	);
}

export function wasmMat4Frustum(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) =>
		ex.gfx_mat4_frustum_wasm(left, right, bottom, top, zNear, zFar, outPtr),
	);
}

export function wasmMat4Translate(x: number, y: number, z: number): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) => ex.gfx_mat4_translate_wasm(x, y, z, outPtr));
}

export function wasmMat4Scale(x: number, y: number, z: number): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) => ex.gfx_mat4_scale_wasm(x, y, z, outPtr));
}

export function wasmMat4Rotate(
	angleDeg: number,
	x: number,
	y: number,
	z: number,
): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) => ex.gfx_mat4_rotate_wasm(angleDeg, x, y, z, outPtr));
}

export function wasmMat4LookAt(
	eyeX: number,
	eyeY: number,
	eyeZ: number,
	centerX: number,
	centerY: number,
	centerZ: number,
	upX: number,
	upY: number,
	upZ: number,
): Float32Array | null {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return null;
	return withOutMat4(ex, (outPtr) =>
		ex.gfx_mat4_look_at_wasm(eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ, outPtr),
	);
}

function writeRasterParams(ex: VibeGfxWasmExports, paramsPtr: number, target: GfxRasterTarget): void {
	let flags = 0;
	if (target.scissorEnabled) flags |= 1;
	if (target.depthTest) flags |= 2;
	if (target.depthMask) flags |= 4;
	if (target.blendEnabled) flags |= 8;
	if (target.cullEnabled) flags |= 16;
	if (target.texture) flags |= 32;
	const p = new Int32Array(ex.memory.buffer, paramsPtr, 18);
	p[0] = target.width | 0;
	p[1] = target.height | 0;
	p[2] = flags;
	p[3] = target.scissorX | 0;
	p[4] = target.scissorY | 0;
	p[5] = target.scissorW | 0;
	p[6] = target.scissorH | 0;
	p[7] = target.depthFunc | 0;
	p[8] = target.blendSrc | 0;
	p[9] = target.blendDst | 0;
	p[10] = target.cullMode | 0;
	p[11] = target.frontFace | 0;
	p[12] = (target.texture?.width ?? 0) | 0;
	p[13] = (target.texture?.height ?? 0) | 0;
	p[14] = (target.texture?.wrapS ?? 0) | 0;
	p[15] = (target.texture?.wrapT ?? 0) | 0;
	p[16] = 0;
	p[17] = 0;
}

function writeVertex(ex: VibeGfxWasmExports, ptr: number, v: GfxScreenVertex): void {
	const arr = new Float64Array(ex.memory.buffer, ptr, 10);
	arr[0] = v.sx;
	arr[1] = v.sy;
	arr[2] = v.z;
	arr[3] = v.invW;
	arr[4] = v.r;
	arr[5] = v.g;
	arr[6] = v.b;
	arr[7] = v.a;
	arr[8] = v.u;
	arr[9] = v.v;
}

export function wasmRasterizeTriangleScreen(
	target: GfxRasterTarget,
	v0: GfxScreenVertex,
	v1: GfxScreenVertex,
	v2: GfxScreenVertex,
): boolean {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return false;
	const minX = Math.min(v0.sx, v1.sx, v2.sx);
	const maxX = Math.max(v0.sx, v1.sx, v2.sx);
	const minY = Math.min(v0.sy, v1.sy, v2.sy);
	const maxY = Math.max(v0.sy, v1.sy, v2.sy);
	if (maxX < 0 || minX >= target.width || maxY < 0 || minY >= target.height) {
		return true;
	}
	const rgbaLen = target.rgba.length;
	const depthLen = target.depth.length;
	const tex = target.texture;
	const texLen = tex ? tex.data.length : 0;

	const rgbaPtr = ex.gfx_alloc(rgbaLen) >>> 0;
	const depthPtr = ex.gfx_alloc_f32(depthLen) >>> 0;
	const paramsPtr = ex.gfx_alloc_i32(18) >>> 0;
	const texPtr = texLen > 0 ? ex.gfx_alloc(texLen) >>> 0 : 0;
	const v0Ptr = ex.gfx_alloc_f64(10) >>> 0;
	const v1Ptr = ex.gfx_alloc_f64(10) >>> 0;
	const v2Ptr = ex.gfx_alloc_f64(10) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(target.rgba);
		new Float32Array(ex.memory.buffer, depthPtr, depthLen).set(target.depth);
		writeRasterParams(ex, paramsPtr, target);
		if (tex && texLen > 0) {
			new Uint8Array(ex.memory.buffer, texPtr, texLen).set(tex.data);
		}
		writeVertex(ex, v0Ptr, v0);
		writeVertex(ex, v1Ptr, v1);
		writeVertex(ex, v2Ptr, v2);
		ex.gfx_rasterize_triangle_wasm(
			rgbaPtr,
			rgbaLen,
			depthPtr,
			depthLen,
			paramsPtr,
			texPtr,
			texLen,
			v0Ptr,
			v1Ptr,
			v2Ptr,
		);
		target.rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen));
		target.depth.set(new Float32Array(ex.memory.buffer, depthPtr, depthLen));
		return true;
	} finally {
		ex.gfx_free_f64(v2Ptr, 10);
		ex.gfx_free_f64(v1Ptr, 10);
		ex.gfx_free_f64(v0Ptr, 10);
		if (texPtr) ex.gfx_free(texPtr, texLen);
		ex.gfx_free_i32(paramsPtr, 18);
		ex.gfx_free_f32(depthPtr, depthLen);
		ex.gfx_free(rgbaPtr, rgbaLen);
	}
}

export function wasmRasterizeLineScreen(
	target: GfxRasterTarget,
	v0: GfxScreenVertex,
	v1: GfxScreenVertex,
): boolean {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return false;
	const minX = Math.min(v0.sx, v1.sx);
	const maxX = Math.max(v0.sx, v1.sx);
	const minY = Math.min(v0.sy, v1.sy);
	const maxY = Math.max(v0.sy, v1.sy);
	if (maxX < -1 || minX > target.width || maxY < -1 || minY > target.height) {
		return true;
	}
	const rgbaLen = target.rgba.length;
	const depthLen = target.depth.length;

	const rgbaPtr = ex.gfx_alloc(rgbaLen) >>> 0;
	const depthPtr = ex.gfx_alloc_f32(depthLen) >>> 0;
	const paramsPtr = ex.gfx_alloc_i32(18) >>> 0;
	const v0Ptr = ex.gfx_alloc_f64(10) >>> 0;
	const v1Ptr = ex.gfx_alloc_f64(10) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(target.rgba);
		new Float32Array(ex.memory.buffer, depthPtr, depthLen).set(target.depth);
		writeRasterParams(ex, paramsPtr, target);
		writeVertex(ex, v0Ptr, v0);
		writeVertex(ex, v1Ptr, v1);
		ex.gfx_rasterize_line_wasm(rgbaPtr, rgbaLen, depthPtr, depthLen, paramsPtr, v0Ptr, v1Ptr);
		target.rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen));
		target.depth.set(new Float32Array(ex.memory.buffer, depthPtr, depthLen));
		return true;
	} finally {
		ex.gfx_free_f64(v1Ptr, 10);
		ex.gfx_free_f64(v0Ptr, 10);
		ex.gfx_free_i32(paramsPtr, 18);
		ex.gfx_free_f32(depthPtr, depthLen);
		ex.gfx_free(rgbaPtr, rgbaLen);
	}
}

export function wasmD2dBlendPixel(
	rgba: Uint8Array,
	width: number,
	height: number,
	x: number,
	y: number,
	r: number,
	g: number,
	b: number,
	a: number,
): boolean {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return false;
	const ix = x | 0;
	const iy = y | 0;
	const iw = width | 0;
	const ih = height | 0;
	if (ix < 0 || iy < 0 || ix >= iw || iy >= ih) return true;
	const off = (iy * iw + ix) * 4;
	if (off < 0 || off + 4 > rgba.length) return true;
	const pixPtr = ex.gfx_alloc(4) >>> 0;
	try {
		const dst = new Uint8Array(ex.memory.buffer, pixPtr, 4);
		dst[0] = rgba[off];
		dst[1] = rgba[off + 1];
		dst[2] = rgba[off + 2];
		dst[3] = rgba[off + 3];
		ex.gfx_d2d_blend_pixel_wasm(pixPtr, 4, 1, 1, 0, 0, r, g, b, a);
		const out = new Uint8Array(ex.memory.buffer, pixPtr, 4);
		rgba[off] = out[0];
		rgba[off + 1] = out[1];
		rgba[off + 2] = out[2];
		rgba[off + 3] = out[3];
		return true;
	} finally {
		ex.gfx_free(pixPtr, 4);
	}
}

export function wasmD2dFillRect(
	rgba: Uint8Array,
	width: number,
	height: number,
	left: number,
	top: number,
	right: number,
	bottom: number,
	r: number,
	g: number,
	b: number,
	alpha: number,
): boolean {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return false;
	const iw = width | 0;
	const ih = height | 0;
	const minY = Math.max(0, Math.floor(Math.min(top, bottom)) - 1);
	const maxY = Math.min(ih, Math.ceil(Math.max(top, bottom)) + 1);
	const minX = Math.max(0, Math.floor(Math.min(left, right)) - 1);
	const maxX = Math.min(iw, Math.ceil(Math.max(left, right)) + 1);
	if (minY >= maxY || minX >= maxX) return true;

	const stride = iw * 4;
	const byteStart = minY * stride;
	const byteEnd = Math.min(rgba.length, maxY * stride);
	const sliceLen = byteEnd - byteStart;
	if (sliceLen <= 0) return true;

	const subH = maxY - minY;
	const rgbaPtr = ex.gfx_alloc(sliceLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, sliceLen).set(rgba.subarray(byteStart, byteEnd));
		ex.gfx_d2d_fill_rect_wasm(
			rgbaPtr,
			sliceLen,
			iw,
			subH,
			left,
			top - minY,
			right,
			bottom - minY,
			r,
			g,
			b,
			alpha,
		);
		rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, sliceLen), byteStart);
		return true;
	} finally {
		ex.gfx_free(rgbaPtr, sliceLen);
	}
}

export function wasmD2dDrawLine(
	rgba: Uint8Array,
	width: number,
	height: number,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	r: number,
	g: number,
	b: number,
	alpha: number,
	strokeWidth: number,
): boolean {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return false;
	const iw = width | 0;
	const ih = height | 0;
	const pad = Math.max(2, Math.ceil(Math.abs(strokeWidth)) + 2);
	const minY = Math.max(0, Math.floor(Math.min(y0, y1)) - pad);
	const maxY = Math.min(ih, Math.ceil(Math.max(y0, y1)) + pad);
	const minX = Math.max(0, Math.floor(Math.min(x0, x1)) - pad);
	const maxX = Math.min(iw, Math.ceil(Math.max(x0, x1)) + pad);
	if (minY >= maxY || minX >= maxX) return true;

	const stride = iw * 4;
	const byteStart = minY * stride;
	const byteEnd = Math.min(rgba.length, maxY * stride);
	const sliceLen = byteEnd - byteStart;
	if (sliceLen <= 0) return true;

	const subH = maxY - minY;
	const rgbaPtr = ex.gfx_alloc(sliceLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, sliceLen).set(rgba.subarray(byteStart, byteEnd));
		ex.gfx_d2d_draw_line_wasm(
			rgbaPtr,
			sliceLen,
			iw,
			subH,
			x0,
			y0 - minY,
			x1,
			y1 - minY,
			r,
			g,
			b,
			alpha,
			strokeWidth,
		);
		rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, sliceLen), byteStart);
		return true;
	} finally {
		ex.gfx_free(rgbaPtr, sliceLen);
	}
}

export function wasmDecodeBmpToRgba(bytes: Uint8Array): DecodedBmpRgba | null | undefined {
	const ex = getWinGraphicsWasmExports();
	if (!ex) return undefined;
	if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;

	if (bmpScratchEx !== ex) {
		resetBmpScratch();
		bmpScratchEx = ex;
	}
	if (!bmpWhPtr) {
		bmpWhPtr = ex.gfx_alloc_i32(2) >>> 0;
	}

	const srcLen = bytes.length;
	let srcPtr: number;
	let tempSrc = false;
	if (srcLen <= BMP_SCRATCH_MAX_KEEP) {
		if (bmpSrcCap < srcLen) {
			if (bmpSrcPtr) ex.gfx_free(bmpSrcPtr, bmpSrcCap);
			bmpSrcPtr = ex.gfx_alloc(srcLen) >>> 0;
			bmpSrcCap = srcLen;
		}
		srcPtr = bmpSrcPtr;
	} else {
		srcPtr = ex.gfx_alloc(srcLen) >>> 0;
		tempSrc = true;
	}

	let dstPtr = 0;
	let rgbaLen = 0;
	let tempDst = false;
	try {
		new Uint8Array(ex.memory.buffer, srcPtr, srcLen).set(bytes);
		if (ex.gfx_bmp_probe_wasm(srcPtr, srcLen, bmpWhPtr) === 0) {
			return null;
		}
		const wh = new Int32Array(ex.memory.buffer, bmpWhPtr, 2);
		const width = wh[0];
		const height = wh[1];
		if (width <= 0 || height <= 0) return null;
		rgbaLen = width * height * 4;

		if (rgbaLen <= BMP_SCRATCH_MAX_KEEP) {
			if (bmpDstCap < rgbaLen) {
				if (bmpDstPtr) ex.gfx_free(bmpDstPtr, bmpDstCap);
				bmpDstPtr = ex.gfx_alloc(rgbaLen) >>> 0;
				bmpDstCap = rgbaLen;
			}
			dstPtr = bmpDstPtr;
		} else {
			dstPtr = ex.gfx_alloc(rgbaLen) >>> 0;
			tempDst = true;
		}

		if (ex.gfx_bmp_decode_wasm(srcPtr, srcLen, dstPtr, rgbaLen) === 0) {
			return null;
		}
		const rgba = new Uint8Array(rgbaLen);
		rgba.set(new Uint8Array(ex.memory.buffer, dstPtr, rgbaLen));
		return { width, height, rgba };
	} finally {
		if (tempDst && dstPtr) ex.gfx_free(dstPtr, rgbaLen);
		if (tempSrc) ex.gfx_free(srcPtr, srcLen);
	}
}
