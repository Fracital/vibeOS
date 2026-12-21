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
}

let cachedExports: VibeGfxWasmExports | null = null;
let wasmEnabled = true;
let failureWarned = false;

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
}

export async function initWinGraphicsWasmFromBytes(
	bytes: ArrayBuffer | Uint8Array,
): Promise<VibeGfxWasmExports> {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
	cachedExports = instance.exports as unknown as VibeGfxWasmExports;
	failureWarned = false;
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
	const rgbaLen = rgba.length;
	const rgbaPtr = ex.gfx_alloc(rgbaLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(rgba);
		ex.gfx_d2d_blend_pixel_wasm(rgbaPtr, rgbaLen, width | 0, height | 0, x | 0, y | 0, r, g, b, a);
		rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen));
		return true;
	} finally {
		ex.gfx_free(rgbaPtr, rgbaLen);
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
	const rgbaLen = rgba.length;
	const rgbaPtr = ex.gfx_alloc(rgbaLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(rgba);
		ex.gfx_d2d_fill_rect_wasm(
			rgbaPtr,
			rgbaLen,
			width | 0,
			height | 0,
			left,
			top,
			right,
			bottom,
			r,
			g,
			b,
			alpha,
		);
		rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen));
		return true;
	} finally {
		ex.gfx_free(rgbaPtr, rgbaLen);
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
	const rgbaLen = rgba.length;
	const rgbaPtr = ex.gfx_alloc(rgbaLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen).set(rgba);
		ex.gfx_d2d_draw_line_wasm(
			rgbaPtr,
			rgbaLen,
			width | 0,
			height | 0,
			x0,
			y0,
			x1,
			y1,
			r,
			g,
			b,
			alpha,
			strokeWidth,
		);
		rgba.set(new Uint8Array(ex.memory.buffer, rgbaPtr, rgbaLen));
		return true;
	} finally {
		ex.gfx_free(rgbaPtr, rgbaLen);
	}
}
