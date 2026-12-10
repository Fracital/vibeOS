// Modular Proton/DXVK-inspired Win32 3D/2D graphics and game-input HLE engine.
// Implements:
//   1. opengl32.dll & glu32.dll (WGL + fixed-function OpenGL software rasterizer)
//   2. d3d9.dll & d3d8.dll (DXVK-style Direct3D 8/9 COM vtables + software rasterizer)
//   3. dxgi.dll & d3d11.dll (DXVK-style DXGI + Direct3D 11 COM vtables)
//   4. dinput8.dll & xinput1_3.dll / xinput1_4.dll / xinput9_1_0.dll (game input)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import type { HleImportRegistry } from './peLoader';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

export interface PresentedFrame {
	rgba: Uint8Array;
	width: number;
	height: number;
	hwnd: number;
	api: 'opengl' | 'd3d9' | 'd3d8' | 'd3d11';
}

export interface Win32GraphicsOptions {
	defaultWidth?: number;
	defaultHeight?: number;
	onPresent?: (frame: PresentedFrame) => void;
	getWindowSize?: (hwnd: number) => { width: number; height: number } | null;
}

export interface XInputGamepadState {
	connected: boolean;
	buttons: number;
	leftTrigger: number;
	rightTrigger: number;
	thumbLX: number;
	thumbLY: number;
	thumbRX: number;
	thumbRY: number;
	leftMotorSpeed: number;
	rightMotorSpeed: number;
}

// ---------------------------------------------------------------------------
// Shared float/double bit conversion scratch buffers
// ---------------------------------------------------------------------------
const scratchF32Buf = new ArrayBuffer(4);
const scratchF32U32 = new Uint32Array(scratchF32Buf);
const scratchF32 = new Float32Array(scratchF32Buf);

const scratchF64Buf = new ArrayBuffer(8);
const scratchF64U32 = new Uint32Array(scratchF64Buf);
const scratchF64 = new Float64Array(scratchF64Buf);

function u32ToF32(bits: number): number {
	scratchF32U32[0] = bits >>> 0;
	return scratchF32[0];
}

function u32PairToF64(lo: number, hi: number): number {
	scratchF64U32[0] = lo >>> 0;
	scratchF64U32[1] = hi >>> 0;
	return scratchF64[0];
}

function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
	if (v <= 0) return 0;
	if (v >= 255) return 255;
	return v | 0;
}

// ---------------------------------------------------------------------------
// Column-major 4x4 matrix math (OpenGL convention: m[col * 4 + row])
// ---------------------------------------------------------------------------
function mat4Identity(): Float32Array {
	const m = new Float32Array(16);
	m[0] = 1;
	m[5] = 1;
	m[10] = 1;
	m[15] = 1;
	return m;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
	const out = new Float32Array(16);
	for (let col = 0; col < 4; col++) {
		const b0 = b[col * 4 + 0];
		const b1 = b[col * 4 + 1];
		const b2 = b[col * 4 + 2];
		const b3 = b[col * 4 + 3];
		out[col * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
		out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
		out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
		out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
	}
	return out;
}

function mat4TransformVec4(
	m: Float32Array,
	x: number,
	y: number,
	z: number,
	w: number,
): [number, number, number, number] {
	return [
		m[0] * x + m[4] * y + m[8] * z + m[12] * w,
		m[1] * x + m[5] * y + m[9] * z + m[13] * w,
		m[2] * x + m[6] * y + m[10] * z + m[14] * w,
		m[3] * x + m[7] * y + m[11] * z + m[15] * w,
	];
}

function mat4Ortho(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array {
	const m = new Float32Array(16);
	const rl = right - left || 1;
	const tb = top - bottom || 1;
	const fn = zFar - zNear || 1;
	m[0] = 2 / rl;
	m[5] = 2 / tb;
	m[10] = -2 / fn;
	m[12] = -(right + left) / rl;
	m[13] = -(top + bottom) / tb;
	m[14] = -(zFar + zNear) / fn;
	m[15] = 1;
	return m;
}

function mat4Frustum(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array {
	const m = new Float32Array(16);
	const rl = right - left || 1;
	const tb = top - bottom || 1;
	const fn = zFar - zNear || 1;
	m[0] = (2 * zNear) / rl;
	m[5] = (2 * zNear) / tb;
	m[8] = (right + left) / rl;
	m[9] = (top + bottom) / tb;
	m[10] = -(zFar + zNear) / fn;
	m[11] = -1;
	m[14] = -(2 * zFar * zNear) / fn;
	return m;
}

function mat4Translate(x: number, y: number, z: number): Float32Array {
	const m = mat4Identity();
	m[12] = x;
	m[13] = y;
	m[14] = z;
	return m;
}

function mat4Scale(x: number, y: number, z: number): Float32Array {
	const m = mat4Identity();
	m[0] = x;
	m[5] = y;
	m[10] = z;
	return m;
}

function mat4Rotate(angleDeg: number, x: number, y: number, z: number): Float32Array {
	const len = Math.hypot(x, y, z);
	if (len === 0) return mat4Identity();
	const nx = x / len;
	const ny = y / len;
	const nz = z / len;
	const rad = (angleDeg * Math.PI) / 180;
	const c = Math.cos(rad);
	const s = Math.sin(rad);
	const t = 1 - c;
	const m = mat4Identity();
	m[0] = nx * nx * t + c;
	m[1] = ny * nx * t + nz * s;
	m[2] = nz * nx * t - ny * s;
	m[4] = nx * ny * t - nz * s;
	m[5] = ny * ny * t + c;
	m[6] = nz * ny * t + nx * s;
	m[8] = nx * nz * t + ny * s;
	m[9] = ny * nz * t - nx * s;
	m[10] = nz * nz * t + c;
	return m;
}

function mat4LookAt(
	eyeX: number,
	eyeY: number,
	eyeZ: number,
	centerX: number,
	centerY: number,
	centerZ: number,
	upX: number,
	upY: number,
	upZ: number,
): Float32Array {
	let fx = centerX - eyeX;
	let fy = centerY - eyeY;
	let fz = centerZ - eyeZ;
	const fLen = Math.hypot(fx, fy, fz) || 1;
	fx /= fLen;
	fy /= fLen;
	fz /= fLen;

	let ux = upX;
	let uy = upY;
	let uz = upZ;
	const uLen = Math.hypot(ux, uy, uz) || 1;
	ux /= uLen;
	uy /= uLen;
	uz /= uLen;

	// s = f x u
	let sx = fy * uz - fz * uy;
	let sy = fz * ux - fx * uz;
	let sz = fx * uy - fy * ux;
	const sLen = Math.hypot(sx, sy, sz) || 1;
	sx /= sLen;
	sy /= sLen;
	sz /= sLen;

	// u' = s x f
	const ux2 = sy * fz - sz * fy;
	const uy2 = sz * fx - sx * fz;
	const uz2 = sx * fy - sy * fx;

	const m = mat4Identity();
	m[0] = sx;
	m[4] = sy;
	m[8] = sz;
	m[1] = ux2;
	m[5] = uy2;
	m[9] = uz2;
	m[2] = -fx;
	m[6] = -fy;
	m[10] = -fz;
	m[12] = -(sx * eyeX + sy * eyeY + sz * eyeZ);
	m[13] = -(ux2 * eyeX + uy2 * eyeY + uz2 * eyeZ);
	m[14] = fx * eyeX + fy * eyeY + fz * eyeZ;
	return m;
}

// ---------------------------------------------------------------------------
// OpenGL constants
// ---------------------------------------------------------------------------
export const GL_POINTS = 0x0000;
export const GL_LINES = 0x0001;
export const GL_LINE_LOOP = 0x0002;
export const GL_LINE_STRIP = 0x0003;
export const GL_TRIANGLES = 0x0004;
export const GL_TRIANGLE_STRIP = 0x0005;
export const GL_TRIANGLE_FAN = 0x0006;
export const GL_QUADS = 0x0007;
export const GL_QUAD_STRIP = 0x0008;
export const GL_POLYGON = 0x0009;

export const GL_DEPTH_BUFFER_BIT = 0x0100;
export const GL_STENCIL_BUFFER_BIT = 0x0400;
export const GL_COLOR_BUFFER_BIT = 0x4000;

export const GL_NEVER = 0x0200;
export const GL_LESS = 0x0201;
export const GL_EQUAL = 0x0202;
export const GL_LEQUAL = 0x0203;
export const GL_GREATER = 0x0204;
export const GL_NOTEQUAL = 0x0205;
export const GL_GEQUAL = 0x0206;
export const GL_ALWAYS = 0x0207;

export const GL_ZERO = 0;
export const GL_ONE = 1;
export const GL_SRC_COLOR = 0x0300;
export const GL_ONE_MINUS_SRC_COLOR = 0x0301;
export const GL_SRC_ALPHA = 0x0302;
export const GL_ONE_MINUS_SRC_ALPHA = 0x0303;
export const GL_DST_ALPHA = 0x0304;
export const GL_ONE_MINUS_DST_ALPHA = 0x0305;
export const GL_DST_COLOR = 0x0306;
export const GL_ONE_MINUS_DST_COLOR = 0x0307;

export const GL_FRONT = 0x0404;
export const GL_BACK = 0x0405;
export const GL_FRONT_AND_BACK = 0x0408;

export const GL_CW = 0x0900;
export const GL_CCW = 0x0901;

export const GL_CULL_FACE = 0x0b44;
export const GL_DEPTH_TEST = 0x0b71;
export const GL_BLEND = 0x0be2;
export const GL_SCISSOR_TEST = 0x0c11;
export const GL_TEXTURE_2D = 0x0de1;

export const GL_MODELVIEW = 0x1700;
export const GL_PROJECTION = 0x1701;
export const GL_TEXTURE = 0x1702;

export const GL_ALPHA = 0x1906;
export const GL_RGB = 0x1907;
export const GL_RGBA = 0x1908;
export const GL_LUMINANCE = 0x1909;
export const GL_LUMINANCE_ALPHA = 0x190a;
export const GL_BGR = 0x80e0;
export const GL_BGRA = 0x80e1;

export const GL_UNSIGNED_BYTE = 0x1401;
export const GL_UNSIGNED_SHORT = 0x1403;
export const GL_INT = 0x1404;
export const GL_UNSIGNED_INT = 0x1405;
export const GL_FLOAT = 0x1406;

export const GL_VENDOR = 0x1f00;
export const GL_RENDERER = 0x1f01;
export const GL_VERSION = 0x1f02;
export const GL_EXTENSIONS = 0x1f03;

export const GL_NEAREST = 0x2600;
export const GL_LINEAR = 0x2601;
export const GL_TEXTURE_MAG_FILTER = 0x2800;
export const GL_TEXTURE_MIN_FILTER = 0x2801;
export const GL_TEXTURE_WRAP_S = 0x2802;
export const GL_TEXTURE_WRAP_T = 0x2803;
export const GL_CLAMP = 0x2900;
export const GL_REPEAT = 0x2901;
export const GL_CLAMP_TO_EDGE = 0x812f;

export const GL_VERTEX_ARRAY = 0x8074;
export const GL_COLOR_ARRAY = 0x8076;
export const GL_TEXTURE_COORD_ARRAY = 0x8078;

// ---------------------------------------------------------------------------
// Direct3D / DXGI / DirectInput / XInput constants
// ---------------------------------------------------------------------------
const S_OK = 0;
const E_INVALIDARG = 0x8007_0057;
const E_NOINTERFACE = 0x8000_4002;
const DXGI_ERROR_NOT_FOUND = 0x887a_0002;
const ERROR_DEVICE_NOT_CONNECTED = 1167;

export const D3DCLEAR_TARGET = 0x1;
export const D3DCLEAR_ZBUFFER = 0x2;
export const D3DCLEAR_STENCIL = 0x4;

export const D3DPT_POINTLIST = 1;
export const D3DPT_LINELIST = 2;
export const D3DPT_LINESTRIP = 3;
export const D3DPT_TRIANGLELIST = 4;
export const D3DPT_TRIANGLESTRIP = 5;
export const D3DPT_TRIANGLEFAN = 6;

export const D3DFVF_XYZ = 0x002;
export const D3DFVF_XYZRHW = 0x004;
export const D3DFVF_NORMAL = 0x010;
export const D3DFVF_DIFFUSE = 0x040;
export const D3DFVF_SPECULAR = 0x080;
export const D3DFVF_TEXCOUNT_MASK = 0x0f00;
export const D3DFVF_TEXCOUNT_SHIFT = 8;

export const D3D_FEATURE_LEVEL_11_0 = 0xb000;
export const D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST = 4;
export const D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP = 5;

const GUID_SYSKEYBOARD_DATA1 = 0x6f1d2b61;
const GUID_SYSMOUSE_DATA1 = 0x6f1d2b60;

// ---------------------------------------------------------------------------
// Internal rasterizer structures
// ---------------------------------------------------------------------------
interface RasterVertex {
	x: number;
	y: number;
	z: number;
	w: number;
	r: number;
	g: number;
	b: number;
	a: number;
	u: number;
	v: number;
}

interface ScreenVertex {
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

interface SoftwareTexture {
	width: number;
	height: number;
	data: Uint8Array;
	minFilter: number;
	magFilter: number;
	wrapS: number;
	wrapT: number;
}

interface RasterTarget {
	width: number;
	height: number;
	rgba: Uint8Array;
	depth: Float32Array;
	viewportX: number;
	viewportY: number;
	viewportW: number;
	viewportH: number;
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
	texture: SoftwareTexture | null;
}

function evalDepthFunc(func: number, z: number, bufZ: number): boolean {
	switch (func) {
		case GL_NEVER: return false;
		case GL_LESS: return z < bufZ;
		case GL_EQUAL: return Math.abs(z - bufZ) < 1e-6;
		case GL_LEQUAL: return z <= bufZ;
		case GL_GREATER: return z > bufZ;
		case GL_NOTEQUAL: return Math.abs(z - bufZ) >= 1e-6;
		case GL_GEQUAL: return z >= bufZ;
		case GL_ALWAYS: return true;
		default: return z < bufZ;
	}
}

function blendFactor(
	factor: number,
	sr: number,
	sg: number,
	sb: number,
	sa: number,
	dr: number,
	dg: number,
	db: number,
	da: number,
): [number, number, number, number] {
	switch (factor) {
		case GL_ZERO: return [0, 0, 0, 0];
		case GL_ONE: return [1, 1, 1, 1];
		case GL_SRC_COLOR: return [sr, sg, sb, sa];
		case GL_ONE_MINUS_SRC_COLOR: return [1 - sr, 1 - sg, 1 - sb, 1 - sa];
		case GL_DST_COLOR: return [dr, dg, db, da];
		case GL_ONE_MINUS_DST_COLOR: return [1 - dr, 1 - dg, 1 - db, 1 - da];
		case GL_SRC_ALPHA: return [sa, sa, sa, sa];
		case GL_ONE_MINUS_SRC_ALPHA: return [1 - sa, 1 - sa, 1 - sa, 1 - sa];
		case GL_DST_ALPHA: return [da, da, da, da];
		case GL_ONE_MINUS_DST_ALPHA: return [1 - da, 1 - da, 1 - da, 1 - da];
		default: return [1, 1, 1, 1];
	}
}

function wrapCoord(coord: number, wrapMode: number): number {
	if (wrapMode === GL_CLAMP || wrapMode === GL_CLAMP_TO_EDGE) {
		return clamp01(coord);
	}
	const f = coord - Math.floor(coord);
	return f < 0 ? f + 1 : f;
}

function sampleTexture(tex: SoftwareTexture, u: number, v: number): [number, number, number, number] {
	if (tex.width <= 0 || tex.height <= 0 || tex.data.length === 0) {
		return [1, 1, 1, 1];
	}
	const wu = wrapCoord(u, tex.wrapS);
	const wv = wrapCoord(v, tex.wrapT);
	const tx = Math.min(tex.width - 1, Math.max(0, Math.floor(wu * tex.width)));
	const ty = Math.min(tex.height - 1, Math.max(0, Math.floor(wv * tex.height)));
	const idx = (ty * tex.width + tx) * 4;
	return [
		tex.data[idx] / 255,
		tex.data[idx + 1] / 255,
		tex.data[idx + 2] / 255,
		tex.data[idx + 3] / 255,
	];
}

function writeRasterPixel(
	target: RasterTarget,
	px: number,
	py: number,
	z: number,
	r: number,
	g: number,
	b: number,
	a: number,
): void {
	if (px < 0 || py < 0 || px >= target.width || py >= target.height) return;
	const pIdx = py * target.width + px;
	if (target.depthTest) {
		if (!evalDepthFunc(target.depthFunc, z, target.depth[pIdx])) return;
	}
	if (target.depthMask && target.depthTest) {
		target.depth[pIdx] = z;
	}
	const oIdx = pIdx * 4;
	let outR = clamp01(r);
	let outG = clamp01(g);
	let outB = clamp01(b);
	let outA = clamp01(a);
	if (target.blendEnabled) {
		const dr = target.rgba[oIdx] / 255;
		const dg = target.rgba[oIdx + 1] / 255;
		const db = target.rgba[oIdx + 2] / 255;
		const da = target.rgba[oIdx + 3] / 255;
		const sf = blendFactor(target.blendSrc, outR, outG, outB, outA, dr, dg, db, da);
		const df = blendFactor(target.blendDst, outR, outG, outB, outA, dr, dg, db, da);
		outR = clamp01(outR * sf[0] + dr * df[0]);
		outG = clamp01(outG * sf[1] + dg * df[1]);
		outB = clamp01(outB * sf[2] + db * df[2]);
		outA = clamp01(outA * sf[3] + da * df[3]);
	}
	target.rgba[oIdx] = clampByte(Math.round(outR * 255));
	target.rgba[oIdx + 1] = clampByte(Math.round(outG * 255));
	target.rgba[oIdx + 2] = clampByte(Math.round(outB * 255));
	target.rgba[oIdx + 3] = clampByte(Math.round(outA * 255));
}

function edgeFn(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
	return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}

function rasterizeTriangleScreen(
	target: RasterTarget,
	v0: ScreenVertex,
	v1: ScreenVertex,
	v2: ScreenVertex,
): void {
	let area = edgeFn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
	if (Math.abs(area) < 1e-6) return;

	if (target.cullEnabled) {
		// In screen space where Y goes downward, CCW in GL NDC has negative area.
		const isFront = target.frontFace === GL_CCW ? area < 0 : area > 0;
		if (target.cullMode === GL_FRONT_AND_BACK) return;
		if (target.cullMode === GL_BACK && !isFront) return;
		if (target.cullMode === GL_FRONT && isFront) return;
	}

	let a = v0;
	let b = v1;
	let c = v2;
	if (area < 0) {
		b = v2;
		c = v1;
		area = -area;
	}

	const invArea = 1 / area;
	let minX = Math.max(0, Math.floor(Math.min(a.sx, b.sx, c.sx)));
	let maxX = Math.min(target.width - 1, Math.ceil(Math.max(a.sx, b.sx, c.sx)));
	let minY = Math.max(0, Math.floor(Math.min(a.sy, b.sy, c.sy)));
	let maxY = Math.min(target.height - 1, Math.ceil(Math.max(a.sy, b.sy, c.sy)));

	if (target.scissorEnabled) {
		const scMinX = Math.max(0, target.scissorX);
		const scMaxX = Math.min(target.width - 1, target.scissorX + target.scissorW - 1);
		const scTop = Math.max(0, target.height - (target.scissorY + target.scissorH));
		const scBot = Math.min(target.height - 1, target.height - 1 - target.scissorY);
		minX = Math.max(minX, scMinX);
		maxX = Math.min(maxX, scMaxX);
		minY = Math.max(minY, scTop);
		maxY = Math.min(maxY, scBot);
	}

	const tex = target.texture;
	const aInvW = a.invW;
	const bInvW = b.invW;
	const cInvW = c.invW;

	for (let py = minY; py <= maxY; py++) {
		const cy = py + 0.5;
		for (let px = minX; px <= maxX; px++) {
			const cx = px + 0.5;
			const w0 = edgeFn(b.sx, b.sy, c.sx, c.sy, cx, cy);
			const w1 = edgeFn(c.sx, c.sy, a.sx, a.sy, cx, cy);
			const w2 = edgeFn(a.sx, a.sy, b.sx, b.sy, cx, cy);
			if (w0 < 0 || w1 < 0 || w2 < 0) continue;

			const l0 = w0 * invArea;
			const l1 = w1 * invArea;
			const l2 = w2 * invArea;

			const z = l0 * a.z + l1 * b.z + l2 * c.z;
			const interpInvW = l0 * aInvW + l1 * bInvW + l2 * cInvW;
			const wCorr = interpInvW > 1e-8 ? 1 / interpInvW : 1;

			let r = (l0 * a.r * aInvW + l1 * b.r * bInvW + l2 * c.r * cInvW) * wCorr;
			let g = (l0 * a.g * aInvW + l1 * b.g * bInvW + l2 * c.g * cInvW) * wCorr;
			let bl = (l0 * a.b * aInvW + l1 * b.b * bInvW + l2 * c.b * cInvW) * wCorr;
			let al = (l0 * a.a * aInvW + l1 * b.a * bInvW + l2 * c.a * cInvW) * wCorr;

			if (tex) {
				const u = (l0 * a.u * aInvW + l1 * b.u * bInvW + l2 * c.u * cInvW) * wCorr;
				const v = (l0 * a.v * aInvW + l1 * b.v * bInvW + l2 * c.v * cInvW) * wCorr;
				const [tr, tg, tb, ta] = sampleTexture(tex, u, v);
				r *= tr;
				g *= tg;
				bl *= tb;
				al *= ta;
			}

			writeRasterPixel(target, px, py, z, r, g, bl, al);
		}
	}
}

function rasterizeLineScreen(target: RasterTarget, v0: ScreenVertex, v1: ScreenVertex): void {
	let x0 = Math.round(v0.sx);
	let y0 = Math.round(v0.sy);
	const x1 = Math.round(v1.sx);
	const y1 = Math.round(v1.sy);
	const dx = Math.abs(x1 - x0);
	const dy = Math.abs(y1 - y0);
	const sx = x0 < x1 ? 1 : -1;
	const sy = y0 < y1 ? 1 : -1;
	let err = dx - dy;
	const steps = Math.max(dx, dy, 1);

	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		const z = v0.z + (v1.z - v0.z) * t;
		const r = v0.r + (v1.r - v0.r) * t;
		const g = v0.g + (v1.g - v0.g) * t;
		const b = v0.b + (v1.b - v0.b) * t;
		const a = v0.a + (v1.a - v0.a) * t;
		writeRasterPixel(target, x0, y0, z, r, g, b, a);
		if (x0 === x1 && y0 === y1) break;
		const e2 = err * 2;
		if (e2 > -dy) {
			err -= dy;
			x0 += sx;
		}
		if (e2 < dx) {
			err += dx;
			y0 += sy;
		}
	}
}

// ---------------------------------------------------------------------------
// OpenGL context state
// ---------------------------------------------------------------------------
interface GlContext {
	handle: number;
	hdc: number;
	width: number;
	height: number;
	rgba: Uint8Array;
	depth: Float32Array;
	clearColor: [number, number, number, number];
	clearDepth: number;
	viewportX: number;
	viewportY: number;
	viewportW: number;
	viewportH: number;
	scissorX: number;
	scissorY: number;
	scissorW: number;
	scissorH: number;
	scissorTest: boolean;
	depthTest: boolean;
	depthMask: boolean;
	depthFunc: number;
	blend: boolean;
	blendSrc: number;
	blendDst: number;
	cullFace: boolean;
	cullMode: number;
	frontFace: number;
	texture2D: boolean;
	boundTexture2D: number;
	nextTextureId: number;
	textures: Map<number, SoftwareTexture>;
	unpackAlignment: number;
	lastError: number;
	matrixMode: number;
	modelviewStack: Float32Array[];
	projectionStack: Float32Array[];
	textureStack: Float32Array[];
	curColor: [number, number, number, number];
	curTexCoord: [number, number];
	curNormal: [number, number, number];
	inBegin: boolean;
	beginMode: number;
	beginVerts: RasterVertex[];
	// Client-side vertex arrays for glDrawArrays / glDrawElements
	vertexArrayEnabled: boolean;
	colorArrayEnabled: boolean;
	texCoordArrayEnabled: boolean;
	vertexPtr: { size: number; type: number; stride: number; ptr: number };
	colorPtr: { size: number; type: number; stride: number; ptr: number };
	texCoordPtr: { size: number; type: number; stride: number; ptr: number };
}

// ---------------------------------------------------------------------------
// Direct3D 8/9 COM state
// ---------------------------------------------------------------------------
interface D3D9Object {
	addr: number;
	refCount: number;
	isD3D8: boolean;
	isEx: boolean;
}

interface D3D9Surface {
	addr: number;
	refCount: number;
	width: number;
	height: number;
	format: number;
	rgba: Uint8Array;
	guestAddr: number;
	pitch: number;
}

interface D3D9Texture {
	addr: number;
	refCount: number;
	width: number;
	height: number;
	levels: number;
	format: number;
	surfaces: D3D9Surface[];
}

interface D3D9Buffer {
	addr: number;
	refCount: number;
	length: number;
	usage: number;
	fvfOrFormat: number;
	guestAddr: number;
}

interface D3D9Device {
	addr: number;
	refCount: number;
	d3dAddr: number;
	isD3D8: boolean;
	hwnd: number;
	width: number;
	height: number;
	backBuffer: D3D9Surface;
	depth: Float32Array;
	renderStates: Map<number, number>;
	transforms: Map<number, Float32Array>;
	viewportX: number;
	viewportY: number;
	viewportW: number;
	viewportH: number;
	fvf: number;
	streamSource: Map<number, { vbAddr: number; offset: number; stride: number }>;
	indicesAddr: number;
	textures: Map<number, number>;
	inScene: boolean;
}

// ---------------------------------------------------------------------------
// DXGI / Direct3D 11 COM state
// ---------------------------------------------------------------------------
interface DxgiFactoryObj {
	addr: number;
	refCount: number;
}

interface DxgiAdapterObj {
	addr: number;
	refCount: number;
}

interface D3D11Texture2DObj {
	addr: number;
	refCount: number;
	width: number;
	height: number;
	format: number;
	rgba: Uint8Array;
	guestAddr: number;
	pitch: number;
}

interface D3D11BufferObj {
	addr: number;
	refCount: number;
	byteWidth: number;
	bindFlags: number;
	guestAddr: number;
}

interface D3D11RtvObj {
	addr: number;
	refCount: number;
	resourceAddr: number;
}

interface D3D11GenericObj {
	addr: number;
	refCount: number;
	kind: 'srv' | 'vs' | 'ps' | 'il';
}

interface DxgiSwapChainObj {
	addr: number;
	refCount: number;
	hwnd: number;
	width: number;
	height: number;
	backBuffer: D3D11Texture2DObj;
}

interface D3D11DeviceObj {
	addr: number;
	refCount: number;
	contextAddr: number;
}

interface D3D11ContextObj {
	addr: number;
	refCount: number;
	deviceAddr: number;
	rtvAddrs: number[];
	viewportX: number;
	viewportY: number;
	viewportW: number;
	viewportH: number;
	topology: number;
	vbAddr: number;
	vbStride: number;
	vbOffset: number;
	vsAddr: number;
	psAddr: number;
	ilAddr: number;
	depth: Float32Array;
}

// ---------------------------------------------------------------------------
// DirectInput 8 COM state
// ---------------------------------------------------------------------------
interface DirectInput8Obj {
	addr: number;
	refCount: number;
}

interface DirectInputDevice8Obj {
	addr: number;
	refCount: number;
	kind: 'keyboard' | 'mouse';
	acquired: boolean;
	coopHwnd: number;
	coopFlags: number;
	dataFormatSize: number;
}

interface DirectInputEvent {
	ofs: number;
	data: number;
	timestamp: number;
	seq: number;
}

// ---------------------------------------------------------------------------
// Win32GraphicsEngine
// ---------------------------------------------------------------------------
export class Win32GraphicsEngine {
	private readonly imports: HleImportRegistry;
	private readonly defaultWidth: number;
	private readonly defaultHeight: number;
	private readonly onPresent?: (frame: PresentedFrame) => void;
	private readonly getWindowSize?: (hwnd: number) => { width: number; height: number } | null;

	// Latest presented or active framebuffer
	private lastFrame: PresentedFrame;

	// OpenGL state
	private nextGlHandle = 0x5000_0001;
	private readonly glContexts = new Map<number, GlContext>();
	private currentGlHandle = 0;
	private currentGlDc = 0;
	private readonly glStringCache = new Map<number, number>();

	// COM vtable cache (key = `${dll}!${ifaceName}` -> guest vtable addr)
	private readonly vtableCache = new Map<string, number>();

	// D3D8/9 object registries
	private readonly d3d9Objects = new Map<number, D3D9Object>();
	private readonly d3d9Devices = new Map<number, D3D9Device>();
	private readonly d3d9Surfaces = new Map<number, D3D9Surface>();
	private readonly d3d9Textures = new Map<number, D3D9Texture>();
	private readonly d3d9VertexBuffers = new Map<number, D3D9Buffer>();
	private readonly d3d9IndexBuffers = new Map<number, D3D9Buffer>();

	// DXGI / D3D11 object registries
	private readonly dxgiFactories = new Map<number, DxgiFactoryObj>();
	private readonly dxgiAdapters = new Map<number, DxgiAdapterObj>();
	private readonly dxgiSwapChains = new Map<number, DxgiSwapChainObj>();
	private readonly d3d11Devices = new Map<number, D3D11DeviceObj>();
	private readonly d3d11Contexts = new Map<number, D3D11ContextObj>();
	private readonly d3d11Textures = new Map<number, D3D11Texture2DObj>();
	private readonly d3d11Buffers = new Map<number, D3D11BufferObj>();
	private readonly d3d11Rtvs = new Map<number, D3D11RtvObj>();
	private readonly d3d11Generics = new Map<number, D3D11GenericObj>();

	// DirectInput 8 + XInput state
	private readonly dinputObjects = new Map<number, DirectInput8Obj>();
	private readonly dinputDevices = new Map<number, DirectInputDevice8Obj>();
	private readonly keyState = new Uint8Array(256);
	private mouseDx = 0;
	private mouseDy = 0;
	private mouseDz = 0;
	private mouseButtons = 0;
	private diSequence = 1;
	private readonly diKeyEvents: DirectInputEvent[] = [];
	private readonly diMouseEvents: DirectInputEvent[] = [];

	private xinputEnabled = true;
	private xinputPacket = 1;
	private readonly gamepads: XInputGamepadState[] = [
		{
			connected: true,
			buttons: 0,
			leftTrigger: 0,
			rightTrigger: 0,
			thumbLX: 0,
			thumbLY: 0,
			thumbRX: 0,
			thumbRY: 0,
			leftMotorSpeed: 0,
			rightMotorSpeed: 0,
		},
		{
			connected: false,
			buttons: 0,
			leftTrigger: 0,
			rightTrigger: 0,
			thumbLX: 0,
			thumbLY: 0,
			thumbRX: 0,
			thumbRY: 0,
			leftMotorSpeed: 0,
			rightMotorSpeed: 0,
		},
		{
			connected: false,
			buttons: 0,
			leftTrigger: 0,
			rightTrigger: 0,
			thumbLX: 0,
			thumbLY: 0,
			thumbRX: 0,
			thumbRY: 0,
			leftMotorSpeed: 0,
			rightMotorSpeed: 0,
		},
		{
			connected: false,
			buttons: 0,
			leftTrigger: 0,
			rightTrigger: 0,
			thumbLX: 0,
			thumbLY: 0,
			thumbRX: 0,
			thumbRY: 0,
			leftMotorSpeed: 0,
			rightMotorSpeed: 0,
		},
	];

	constructor(imports: HleImportRegistry, options: Win32GraphicsOptions = {}) {
		this.imports = imports;
		this.defaultWidth = options.defaultWidth ?? 640;
		this.defaultHeight = options.defaultHeight ?? 480;
		this.onPresent = options.onPresent;
		this.getWindowSize = options.getWindowSize;
		this.lastFrame = {
			rgba: new Uint8Array(this.defaultWidth * this.defaultHeight * 4),
			width: this.defaultWidth,
			height: this.defaultHeight,
			hwnd: 0,
			api: 'opengl',
		};
	}

	// -----------------------------------------------------------------------
	// Public host-side helpers (framebuffer inspection & input injection)
	// -----------------------------------------------------------------------
	getFramebuffer(): PresentedFrame {
		const ctx = this.glContexts.get(this.currentGlHandle);
		if (ctx && this.lastFrame.api === 'opengl') {
			return {
				rgba: ctx.rgba,
				width: ctx.width,
				height: ctx.height,
				hwnd: ctx.hdc,
				api: 'opengl',
			};
		}
		return this.lastFrame;
	}

	getPixel(x: number, y: number): [number, number, number, number] {
		const fb = this.getFramebuffer();
		if (x < 0 || y < 0 || x >= fb.width || y >= fb.height) {
			return [0, 0, 0, 0];
		}
		const idx = (y * fb.width + x) * 4;
		return [fb.rgba[idx], fb.rgba[idx + 1], fb.rgba[idx + 2], fb.rgba[idx + 3]];
	}

	setKeyState(dikCode: number, pressed: boolean): void {
		const code = dikCode & 0xff;
		const val = pressed ? 0x80 : 0x00;
		if (this.keyState[code] !== val) {
			this.keyState[code] = val;
			this.diKeyEvents.push({
				ofs: code,
				data: val,
				timestamp: Date.now() >>> 0,
				seq: this.diSequence++,
			});
			if (this.diKeyEvents.length > 256) {
				this.diKeyEvents.shift();
			}
		}
	}

	setMouseDelta(dx: number, dy: number, buttons?: number, dz = 0): void {
		this.mouseDx += dx | 0;
		this.mouseDy += dy | 0;
		this.mouseDz += dz | 0;
		if (buttons !== undefined) {
			this.mouseButtons = buttons & 0xff;
		}
		const ts = Date.now() >>> 0;
		if (dx !== 0) {
			this.diMouseEvents.push({ ofs: 0, data: dx | 0, timestamp: ts, seq: this.diSequence++ });
		}
		if (dy !== 0) {
			this.diMouseEvents.push({ ofs: 4, data: dy | 0, timestamp: ts, seq: this.diSequence++ });
		}
		if (dz !== 0) {
			this.diMouseEvents.push({ ofs: 8, data: dz | 0, timestamp: ts, seq: this.diSequence++ });
		}
		while (this.diMouseEvents.length > 256) {
			this.diMouseEvents.shift();
		}
	}

	setGamepadState(userIndex: number, state: Partial<XInputGamepadState>): void {
		if (userIndex < 0 || userIndex >= this.gamepads.length) return;
		Object.assign(this.gamepads[userIndex], state);
		this.xinputPacket = (this.xinputPacket + 1) >>> 0;
	}

	getGamepadState(userIndex: number): XInputGamepadState | null {
		if (userIndex < 0 || userIndex >= this.gamepads.length) return null;
		return { ...this.gamepads[userIndex] };
	}

	// -----------------------------------------------------------------------
	// COM vtable registration helper into guest memory
	// -----------------------------------------------------------------------
	registerComVtable(mem: GuestMemory, dll: string, ifaceName: string, methods: string[]): number {
		const normDll = dll.toLowerCase();
		const key = `${normDll}!${ifaceName}`;
		const cached = this.vtableCache.get(key);
		if (cached !== undefined) return cached;

		const vtableAddr = mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register(normDll, `${ifaceName}::${methods[i]}`);
			mem.writeU32(vtableAddr + i * 4, entry.thunkAddr);
		}
		this.vtableCache.set(key, vtableAddr);
		return vtableAddr;
	}

	private allocComObject(mem: GuestMemory, vtableAddr: number): number {
		const objAddr = mem.heapAlloc(8, true);
		mem.writeU32(objAddr, vtableAddr);
		return objAddr;
	}

	private emitPresent(frame: PresentedFrame): void {
		this.lastFrame = frame;
		if (this.onPresent) {
			this.onPresent(frame);
		}
	}

	// -----------------------------------------------------------------------
	// Top-level DLL dispatch
	// -----------------------------------------------------------------------
	dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		returnCdecl: ReturnCdeclFn,
	): boolean {
		const normDll = dll.toLowerCase();
		switch (normDll) {
			case 'opengl32.dll':
				return this.dispatchOpenGL(fn, cpu, mem, readArg, returnStdcall);
			case 'glu32.dll':
				return this.dispatchGlu(fn, cpu, readArg, returnStdcall);
			case 'd3d9.dll':
			case 'd3d8.dll':
				return this.dispatchD3D9(normDll, fn, cpu, mem, readArg, returnStdcall);
			case 'dxgi.dll':
				return this.dispatchDxgi(fn, cpu, mem, readArg, returnStdcall);
			case 'd3d11.dll':
				return this.dispatchD3D11(fn, cpu, mem, readArg, returnStdcall);
			case 'dinput8.dll':
				return this.dispatchDInput8(fn, cpu, mem, readArg, returnStdcall);
			case 'xinput1_3.dll':
			case 'xinput1_4.dll':
			case 'xinput9_1_0.dll':
				return this.dispatchXInput(fn, cpu, mem, readArg, returnStdcall);
			default:
				void returnCdecl;
				return false;
		}
	}

	// =======================================================================
	// 1. opengl32.dll & glu32.dll
	// =======================================================================
	private createGlContext(hdc: number, width: number, height: number): GlContext {
		const handle = this.nextGlHandle++;
		const w = Math.max(1, width);
		const h = Math.max(1, height);
		const depth = new Float32Array(w * h);
		depth.fill(1.0);
		const ctx: GlContext = {
			handle,
			hdc,
			width: w,
			height: h,
			rgba: new Uint8Array(w * h * 4),
			depth,
			clearColor: [0, 0, 0, 1],
			clearDepth: 1.0,
			viewportX: 0,
			viewportY: 0,
			viewportW: w,
			viewportH: h,
			scissorX: 0,
			scissorY: 0,
			scissorW: w,
			scissorH: h,
			scissorTest: false,
			depthTest: false,
			depthMask: true,
			depthFunc: GL_LESS,
			blend: false,
			blendSrc: GL_ONE,
			blendDst: GL_ZERO,
			cullFace: false,
			cullMode: GL_BACK,
			frontFace: GL_CCW,
			texture2D: false,
			boundTexture2D: 0,
			nextTextureId: 1,
			textures: new Map(),
			unpackAlignment: 4,
			lastError: 0,
			matrixMode: GL_MODELVIEW,
			modelviewStack: [mat4Identity()],
			projectionStack: [mat4Identity()],
			textureStack: [mat4Identity()],
			curColor: [1, 1, 1, 1],
			curTexCoord: [0, 0],
			curNormal: [0, 0, 1],
			inBegin: false,
			beginMode: GL_TRIANGLES,
			beginVerts: [],
			vertexArrayEnabled: false,
			colorArrayEnabled: false,
			texCoordArrayEnabled: false,
			vertexPtr: { size: 4, type: GL_FLOAT, stride: 0, ptr: 0 },
			colorPtr: { size: 4, type: GL_FLOAT, stride: 0, ptr: 0 },
			texCoordPtr: { size: 2, type: GL_FLOAT, stride: 0, ptr: 0 },
		};
		this.glContexts.set(handle, ctx);
		return ctx;
	}

	private getOrCreateActiveGlContext(): GlContext {
		let ctx = this.glContexts.get(this.currentGlHandle);
		if (!ctx) {
			ctx = this.createGlContext(this.currentGlDc, this.defaultWidth, this.defaultHeight);
			this.currentGlHandle = ctx.handle;
		}
		return ctx;
	}

	private getGlMatrixStack(ctx: GlContext): Float32Array[] {
		if (ctx.matrixMode === GL_PROJECTION) return ctx.projectionStack;
		if (ctx.matrixMode === GL_TEXTURE) return ctx.textureStack;
		return ctx.modelviewStack;
	}

	private makeGlRasterTarget(ctx: GlContext): RasterTarget {
		const tex = ctx.texture2D ? (ctx.textures.get(ctx.boundTexture2D) ?? null) : null;
		return {
			width: ctx.width,
			height: ctx.height,
			rgba: ctx.rgba,
			depth: ctx.depth,
			viewportX: ctx.viewportX,
			viewportY: ctx.viewportY,
			viewportW: ctx.viewportW,
			viewportH: ctx.viewportH,
			scissorEnabled: ctx.scissorTest,
			scissorX: ctx.scissorX,
			scissorY: ctx.scissorY,
			scissorW: ctx.scissorW,
			scissorH: ctx.scissorH,
			depthTest: ctx.depthTest,
			depthMask: ctx.depthMask,
			depthFunc: ctx.depthFunc,
			blendEnabled: ctx.blend,
			blendSrc: ctx.blendSrc,
			blendDst: ctx.blendDst,
			cullEnabled: ctx.cullFace,
			cullMode: ctx.cullMode,
			frontFace: ctx.frontFace,
			texture: tex,
		};
	}

	private projectGlVertex(ctx: GlContext, mvp: Float32Array, v: RasterVertex): ScreenVertex | null {
		const [cx, cy, cz, cw] = mat4TransformVec4(mvp, v.x, v.y, v.z, v.w);
		if (Math.abs(cw) < 1e-6) return null;
		const invW = 1 / cw;
		const ndcX = cx * invW;
		const ndcY = cy * invW;
		const ndcZ = cz * invW;
		const sx = ctx.viewportX + (ndcX * 0.5 + 0.5) * ctx.viewportW;
		const syGl = ctx.viewportY + (ndcY * 0.5 + 0.5) * ctx.viewportH;
		const sy = ctx.height - syGl;
		const z = clamp01(ndcZ * 0.5 + 0.5);
		return {
			sx,
			sy,
			z,
			invW,
			r: v.r,
			g: v.g,
			b: v.b,
			a: v.a,
			u: v.u,
			v: v.v,
		};
	}

	private renderGlPrimitives(ctx: GlContext, mode: number, verts: RasterVertex[]): void {
		if (verts.length === 0) return;
		const mv = ctx.modelviewStack[ctx.modelviewStack.length - 1];
		const proj = ctx.projectionStack[ctx.projectionStack.length - 1];
		const mvp = mat4Multiply(proj, mv);
		const target = this.makeGlRasterTarget(ctx);

		const projVerts: (ScreenVertex | null)[] = new Array(verts.length);
		for (let i = 0; i < verts.length; i++) {
			projVerts[i] = this.projectGlVertex(ctx, mvp, verts[i]);
		}

		const drawTri = (i0: number, i1: number, i2: number): void => {
			const a = projVerts[i0];
			const b = projVerts[i1];
			const c = projVerts[i2];
			if (!a || !b || !c) return;
			rasterizeTriangleScreen(target, a, b, c);
		};

		switch (mode) {
			case GL_POINTS:
				for (const sv of projVerts) {
					if (!sv) continue;
					writeRasterPixel(target, Math.floor(sv.sx), Math.floor(sv.sy), sv.z, sv.r, sv.g, sv.b, sv.a);
				}
				break;
			case GL_LINES:
				for (let i = 0; i + 1 < projVerts.length; i += 2) {
					const a = projVerts[i];
					const b = projVerts[i + 1];
					if (a && b) rasterizeLineScreen(target, a, b);
				}
				break;
			case GL_LINE_STRIP:
				for (let i = 0; i + 1 < projVerts.length; i++) {
					const a = projVerts[i];
					const b = projVerts[i + 1];
					if (a && b) rasterizeLineScreen(target, a, b);
				}
				break;
			case GL_LINE_LOOP:
				for (let i = 0; i < projVerts.length; i++) {
					const a = projVerts[i];
					const b = projVerts[(i + 1) % projVerts.length];
					if (a && b) rasterizeLineScreen(target, a, b);
				}
				break;
			case GL_TRIANGLES:
				for (let i = 0; i + 2 < projVerts.length; i += 3) {
					drawTri(i, i + 1, i + 2);
				}
				break;
			case GL_TRIANGLE_STRIP:
				for (let i = 0; i + 2 < projVerts.length; i++) {
					if ((i & 1) === 0) {
						drawTri(i, i + 1, i + 2);
					} else {
						drawTri(i + 1, i, i + 2);
					}
				}
				break;
			case GL_TRIANGLE_FAN:
			case GL_POLYGON:
				for (let i = 1; i + 1 < projVerts.length; i++) {
					drawTri(0, i, i + 1);
				}
				break;
			case GL_QUADS:
				for (let i = 0; i + 3 < projVerts.length; i += 4) {
					drawTri(i, i + 1, i + 2);
					drawTri(i, i + 2, i + 3);
				}
				break;
			case GL_QUAD_STRIP:
				for (let i = 0; i + 3 < projVerts.length; i += 2) {
					drawTri(i, i + 1, i + 3);
					drawTri(i, i + 3, i + 2);
				}
				break;
		}
	}

	private readGlClientVertex(ctx: GlContext, mem: GuestMemory, index: number): RasterVertex {
		let x = 0;
		let y = 0;
		let z = 0;
		let w = 1;
		if (ctx.vertexArrayEnabled && ctx.vertexPtr.ptr !== 0) {
			const vp = ctx.vertexPtr;
			const elemSize = vp.type === GL_INT ? 4 : 4;
			const stride = vp.stride > 0 ? vp.stride : vp.size * elemSize;
			const base = (vp.ptr + index * stride) >>> 0;
			if (vp.type === GL_INT) {
				x = mem.readI32(base);
				y = vp.size >= 2 ? mem.readI32(base + 4) : 0;
				z = vp.size >= 3 ? mem.readI32(base + 8) : 0;
				w = vp.size >= 4 ? mem.readI32(base + 12) : 1;
			} else {
				x = mem.readF32(base);
				y = vp.size >= 2 ? mem.readF32(base + 4) : 0;
				z = vp.size >= 3 ? mem.readF32(base + 8) : 0;
				w = vp.size >= 4 ? mem.readF32(base + 12) : 1;
			}
		}

		let [r, g, b, a] = ctx.curColor;
		if (ctx.colorArrayEnabled && ctx.colorPtr.ptr !== 0) {
			const cp = ctx.colorPtr;
			const elemSize = cp.type === GL_UNSIGNED_BYTE ? 1 : 4;
			const stride = cp.stride > 0 ? cp.stride : cp.size * elemSize;
			const base = (cp.ptr + index * stride) >>> 0;
			if (cp.type === GL_UNSIGNED_BYTE) {
				r = mem.readU8(base) / 255;
				g = mem.readU8(base + 1) / 255;
				b = mem.readU8(base + 2) / 255;
				a = cp.size >= 4 ? mem.readU8(base + 3) / 255 : 1;
			} else {
				r = mem.readF32(base);
				g = mem.readF32(base + 4);
				b = mem.readF32(base + 8);
				a = cp.size >= 4 ? mem.readF32(base + 12) : 1;
			}
		}

		let [u, v] = ctx.curTexCoord;
		if (ctx.texCoordArrayEnabled && ctx.texCoordPtr.ptr !== 0) {
			const tp = ctx.texCoordPtr;
			const stride = tp.stride > 0 ? tp.stride : tp.size * 4;
			const base = (tp.ptr + index * stride) >>> 0;
			u = mem.readF32(base);
			v = tp.size >= 2 ? mem.readF32(base + 4) : 0;
		}

		return { x, y, z, w, r, g, b, a, u, v };
	}

	private uploadTexturePixels(
		mem: GuestMemory,
		pixelsAddr: number,
		width: number,
		height: number,
		format: number,
		unpackAlignment: number,
	): Uint8Array {
		const rgba = new Uint8Array(width * height * 4);
		if (pixelsAddr === 0 || width <= 0 || height <= 0) return rgba;

		let bpp = 4;
		if (format === GL_RGB || format === GL_BGR) bpp = 3;
		else if (format === GL_LUMINANCE_ALPHA) bpp = 2;
		else if (format === GL_LUMINANCE || format === GL_ALPHA) bpp = 1;

		const align = Math.max(1, unpackAlignment);
		const rowBytes = Math.ceil((width * bpp) / align) * align;

		for (let y = 0; y < height; y++) {
			const rowAddr = (pixelsAddr + y * rowBytes) >>> 0;
			for (let x = 0; x < width; x++) {
				const src = (rowAddr + x * bpp) >>> 0;
				const dst = (y * width + x) * 4;
				if (format === GL_RGBA) {
					rgba[dst] = mem.readU8(src);
					rgba[dst + 1] = mem.readU8(src + 1);
					rgba[dst + 2] = mem.readU8(src + 2);
					rgba[dst + 3] = mem.readU8(src + 3);
				} else if (format === GL_BGRA) {
					rgba[dst] = mem.readU8(src + 2);
					rgba[dst + 1] = mem.readU8(src + 1);
					rgba[dst + 2] = mem.readU8(src);
					rgba[dst + 3] = mem.readU8(src + 3);
				} else if (format === GL_RGB) {
					rgba[dst] = mem.readU8(src);
					rgba[dst + 1] = mem.readU8(src + 1);
					rgba[dst + 2] = mem.readU8(src + 2);
					rgba[dst + 3] = 255;
				} else if (format === GL_BGR) {
					rgba[dst] = mem.readU8(src + 2);
					rgba[dst + 1] = mem.readU8(src + 1);
					rgba[dst + 2] = mem.readU8(src);
					rgba[dst + 3] = 255;
				} else if (format === GL_LUMINANCE_ALPHA) {
					const l = mem.readU8(src);
					const a = mem.readU8(src + 1);
					rgba[dst] = l;
					rgba[dst + 1] = l;
					rgba[dst + 2] = l;
					rgba[dst + 3] = a;
				} else if (format === GL_ALPHA) {
					rgba[dst] = 255;
					rgba[dst + 1] = 255;
					rgba[dst + 2] = 255;
					rgba[dst + 3] = mem.readU8(src);
				} else {
					const l = mem.readU8(src);
					rgba[dst] = l;
					rgba[dst + 1] = l;
					rgba[dst + 2] = l;
					rgba[dst + 3] = 255;
				}
			}
		}
		return rgba;
	}

	private dispatchOpenGL(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'wglCreateContext': {
				const hdc = readArg(cpu, 0);
				const winSize = this.getWindowSize?.(hdc);
				const w = winSize?.width ?? this.defaultWidth;
				const h = winSize?.height ?? this.defaultHeight;
				const ctx = this.createGlContext(hdc, w, h);
				returnStdcall(cpu, ctx.handle, 1);
				return true;
			}
			case 'wglMakeCurrent': {
				const hdc = readArg(cpu, 0);
				const hglrc = readArg(cpu, 1);
				this.currentGlDc = hdc;
				this.currentGlHandle = hglrc;
				if (hglrc !== 0 && !this.glContexts.has(hglrc)) {
					const ctx = this.createGlContext(hdc, this.defaultWidth, this.defaultHeight);
					this.currentGlHandle = ctx.handle;
				}
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'wglDeleteContext': {
				const hglrc = readArg(cpu, 0);
				this.glContexts.delete(hglrc);
				if (this.currentGlHandle === hglrc) {
					this.currentGlHandle = 0;
				}
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'wglGetCurrentContext': {
				returnStdcall(cpu, this.currentGlHandle, 0);
				return true;
			}
			case 'wglGetCurrentDC': {
				returnStdcall(cpu, this.currentGlDc, 0);
				return true;
			}
			case 'wglGetProcAddress': {
				const nameAddr = readArg(cpu, 0);
				const procName = mem.readCString(nameAddr);
				if (!procName) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const entry = this.imports.register('opengl32.dll', procName);
				returnStdcall(cpu, entry.thunkAddr, 1);
				return true;
			}
			case 'wglSwapBuffers':
			case 'SwapBuffers': {
				const hdc = readArg(cpu, 0);
				const ctx = this.getOrCreateActiveGlContext();
				this.emitPresent({
					rgba: ctx.rgba,
					width: ctx.width,
					height: ctx.height,
					hwnd: hdc || ctx.hdc,
					api: 'opengl',
				});
				returnStdcall(cpu, 1, 1);
				return true;
			}

			case 'glViewport': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const w = Math.max(1, readArg(cpu, 2) | 0);
				const h = Math.max(1, readArg(cpu, 3) | 0);
				const ctx = this.getOrCreateActiveGlContext();
				if (x === 0 && y === 0 && (w !== ctx.width || h !== ctx.height)) {
					ctx.width = w;
					ctx.height = h;
					ctx.rgba = new Uint8Array(w * h * 4);
					ctx.depth = new Float32Array(w * h);
					ctx.depth.fill(ctx.clearDepth);
				}
				ctx.viewportX = x;
				ctx.viewportY = y;
				ctx.viewportW = w;
				ctx.viewportH = h;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glScissor': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const w = Math.max(0, readArg(cpu, 2) | 0);
				const h = Math.max(0, readArg(cpu, 3) | 0);
				const ctx = this.getOrCreateActiveGlContext();
				ctx.scissorX = x;
				ctx.scissorY = y;
				ctx.scissorW = w;
				ctx.scissorH = h;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearColor': {
				const r = clamp01(u32ToF32(readArg(cpu, 0)));
				const g = clamp01(u32ToF32(readArg(cpu, 1)));
				const b = clamp01(u32ToF32(readArg(cpu, 2)));
				const a = clamp01(u32ToF32(readArg(cpu, 3)));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.clearColor = [r, g, b, a];
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearDepth': {
				const depth = clamp01(u32PairToF64(readArg(cpu, 0), readArg(cpu, 1)));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.clearDepth = depth;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glClear': {
				const mask = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if ((mask & GL_COLOR_BUFFER_BIT) !== 0) {
					const cr = clampByte(Math.round(ctx.clearColor[0] * 255));
					const cg = clampByte(Math.round(ctx.clearColor[1] * 255));
					const cb = clampByte(Math.round(ctx.clearColor[2] * 255));
					const ca = clampByte(Math.round(ctx.clearColor[3] * 255));
					const buf = ctx.rgba;
					for (let i = 0; i < buf.length; i += 4) {
						buf[i] = cr;
						buf[i + 1] = cg;
						buf[i + 2] = cb;
						buf[i + 3] = ca;
					}
				}
				if ((mask & GL_DEPTH_BUFFER_BIT) !== 0) {
					ctx.depth.fill(ctx.clearDepth);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glMatrixMode': {
				const mode = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (mode === GL_MODELVIEW || mode === GL_PROJECTION || mode === GL_TEXTURE) {
					ctx.matrixMode = mode;
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glLoadIdentity': {
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Identity();
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glLoadMatrixf': {
				const ptr = readArg(cpu, 0);
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				const m = new Float32Array(16);
				for (let i = 0; i < 16; i++) {
					m[i] = mem.readF32(ptr + i * 4);
				}
				stack[stack.length - 1] = m;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glMultMatrixf': {
				const ptr = readArg(cpu, 0);
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				const m = new Float32Array(16);
				for (let i = 0; i < 16; i++) {
					m[i] = mem.readF32(ptr + i * 4);
				}
				stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], m);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glOrtho': {
				const left = u32PairToF64(readArg(cpu, 0), readArg(cpu, 1));
				const right = u32PairToF64(readArg(cpu, 2), readArg(cpu, 3));
				const bottom = u32PairToF64(readArg(cpu, 4), readArg(cpu, 5));
				const top = u32PairToF64(readArg(cpu, 6), readArg(cpu, 7));
				const zNear = u32PairToF64(readArg(cpu, 8), readArg(cpu, 9));
				const zFar = u32PairToF64(readArg(cpu, 10), readArg(cpu, 11));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(
					stack[stack.length - 1],
					mat4Ortho(left, right, bottom, top, zNear, zFar),
				);
				returnStdcall(cpu, 0, 12);
				return true;
			}
			case 'glFrustum': {
				const left = u32PairToF64(readArg(cpu, 0), readArg(cpu, 1));
				const right = u32PairToF64(readArg(cpu, 2), readArg(cpu, 3));
				const bottom = u32PairToF64(readArg(cpu, 4), readArg(cpu, 5));
				const top = u32PairToF64(readArg(cpu, 6), readArg(cpu, 7));
				const zNear = u32PairToF64(readArg(cpu, 8), readArg(cpu, 9));
				const zFar = u32PairToF64(readArg(cpu, 10), readArg(cpu, 11));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(
					stack[stack.length - 1],
					mat4Frustum(left, right, bottom, top, zNear, zFar),
				);
				returnStdcall(cpu, 0, 12);
				return true;
			}
			case 'glPushMatrix': {
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				if (stack.length < 64) {
					stack.push(new Float32Array(stack[stack.length - 1]));
				}
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glPopMatrix': {
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				if (stack.length > 1) {
					stack.pop();
				}
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glTranslatef': {
				const x = u32ToF32(readArg(cpu, 0));
				const y = u32ToF32(readArg(cpu, 1));
				const z = u32ToF32(readArg(cpu, 2));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], mat4Translate(x, y, z));
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glRotatef': {
				const angle = u32ToF32(readArg(cpu, 0));
				const x = u32ToF32(readArg(cpu, 1));
				const y = u32ToF32(readArg(cpu, 2));
				const z = u32ToF32(readArg(cpu, 3));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], mat4Rotate(angle, x, y, z));
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glScalef': {
				const x = u32ToF32(readArg(cpu, 0));
				const y = u32ToF32(readArg(cpu, 1));
				const z = u32ToF32(readArg(cpu, 2));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], mat4Scale(x, y, z));
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glBegin': {
				const mode = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.inBegin = true;
				ctx.beginMode = mode;
				ctx.beginVerts = [];
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glEnd': {
				const ctx = this.getOrCreateActiveGlContext();
				if (ctx.inBegin) {
					this.renderGlPrimitives(ctx, ctx.beginMode, ctx.beginVerts);
					ctx.inBegin = false;
					ctx.beginVerts = [];
				}
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glVertex2f': {
				const x = u32ToF32(readArg(cpu, 0));
				const y = u32ToF32(readArg(cpu, 1));
				const ctx = this.getOrCreateActiveGlContext();
				if (ctx.inBegin) {
					ctx.beginVerts.push({
						x,
						y,
						z: 0,
						w: 1,
						r: ctx.curColor[0],
						g: ctx.curColor[1],
						b: ctx.curColor[2],
						a: ctx.curColor[3],
						u: ctx.curTexCoord[0],
						v: ctx.curTexCoord[1],
					});
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glVertex3f': {
				const x = u32ToF32(readArg(cpu, 0));
				const y = u32ToF32(readArg(cpu, 1));
				const z = u32ToF32(readArg(cpu, 2));
				const ctx = this.getOrCreateActiveGlContext();
				if (ctx.inBegin) {
					ctx.beginVerts.push({
						x,
						y,
						z,
						w: 1,
						r: ctx.curColor[0],
						g: ctx.curColor[1],
						b: ctx.curColor[2],
						a: ctx.curColor[3],
						u: ctx.curTexCoord[0],
						v: ctx.curTexCoord[1],
					});
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glVertex2i': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (ctx.inBegin) {
					ctx.beginVerts.push({
						x,
						y,
						z: 0,
						w: 1,
						r: ctx.curColor[0],
						g: ctx.curColor[1],
						b: ctx.curColor[2],
						a: ctx.curColor[3],
						u: ctx.curTexCoord[0],
						v: ctx.curTexCoord[1],
					});
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glVertex3i': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const z = readArg(cpu, 2) | 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (ctx.inBegin) {
					ctx.beginVerts.push({
						x,
						y,
						z,
						w: 1,
						r: ctx.curColor[0],
						g: ctx.curColor[1],
						b: ctx.curColor[2],
						a: ctx.curColor[3],
						u: ctx.curTexCoord[0],
						v: ctx.curTexCoord[1],
					});
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glColor3f': {
				const r = clamp01(u32ToF32(readArg(cpu, 0)));
				const g = clamp01(u32ToF32(readArg(cpu, 1)));
				const b = clamp01(u32ToF32(readArg(cpu, 2)));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curColor = [r, g, b, 1];
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glColor4f': {
				const r = clamp01(u32ToF32(readArg(cpu, 0)));
				const g = clamp01(u32ToF32(readArg(cpu, 1)));
				const b = clamp01(u32ToF32(readArg(cpu, 2)));
				const a = clamp01(u32ToF32(readArg(cpu, 3)));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curColor = [r, g, b, a];
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glColor3ub': {
				const r = (readArg(cpu, 0) & 0xff) / 255;
				const g = (readArg(cpu, 1) & 0xff) / 255;
				const b = (readArg(cpu, 2) & 0xff) / 255;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curColor = [r, g, b, 1];
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glColor4ub': {
				const r = (readArg(cpu, 0) & 0xff) / 255;
				const g = (readArg(cpu, 1) & 0xff) / 255;
				const b = (readArg(cpu, 2) & 0xff) / 255;
				const a = (readArg(cpu, 3) & 0xff) / 255;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curColor = [r, g, b, a];
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glTexCoord2f': {
				const u = u32ToF32(readArg(cpu, 0));
				const v = u32ToF32(readArg(cpu, 1));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curTexCoord = [u, v];
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glNormal3f': {
				const nx = u32ToF32(readArg(cpu, 0));
				const ny = u32ToF32(readArg(cpu, 1));
				const nz = u32ToF32(readArg(cpu, 2));
				const ctx = this.getOrCreateActiveGlContext();
				ctx.curNormal = [nx, ny, nz];
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glEnable': {
				const cap = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (cap === GL_DEPTH_TEST) ctx.depthTest = true;
				else if (cap === GL_BLEND) ctx.blend = true;
				else if (cap === GL_CULL_FACE) ctx.cullFace = true;
				else if (cap === GL_SCISSOR_TEST) ctx.scissorTest = true;
				else if (cap === GL_TEXTURE_2D) ctx.texture2D = true;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisable': {
				const cap = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (cap === GL_DEPTH_TEST) ctx.depthTest = false;
				else if (cap === GL_BLEND) ctx.blend = false;
				else if (cap === GL_CULL_FACE) ctx.cullFace = false;
				else if (cap === GL_SCISSOR_TEST) ctx.scissorTest = false;
				else if (cap === GL_TEXTURE_2D) ctx.texture2D = false;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBlendFunc': {
				const sfactor = readArg(cpu, 0) >>> 0;
				const dfactor = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.blendSrc = sfactor;
				ctx.blendDst = dfactor;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDepthFunc': {
				const func = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.depthFunc = func;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthMask': {
				const flag = readArg(cpu, 0) !== 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.depthMask = flag;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glCullFace': {
				const mode = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.cullMode = mode;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFrontFace': {
				const mode = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				ctx.frontFace = mode;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGenTextures': {
				const n = readArg(cpu, 0) | 0;
				const ptr = readArg(cpu, 1);
				const ctx = this.getOrCreateActiveGlContext();
				for (let i = 0; i < n; i++) {
					const id = ctx.nextTextureId++;
					ctx.textures.set(id, {
						width: 0,
						height: 0,
						data: new Uint8Array(0),
						minFilter: GL_NEAREST,
						magFilter: GL_NEAREST,
						wrapS: GL_REPEAT,
						wrapT: GL_REPEAT,
					});
					if (ptr !== 0) mem.writeU32(ptr + i * 4, id);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteTextures': {
				const n = readArg(cpu, 0) | 0;
				const ptr = readArg(cpu, 1);
				const ctx = this.getOrCreateActiveGlContext();
				for (let i = 0; i < n; i++) {
					if (ptr !== 0) {
						const id = mem.readU32(ptr + i * 4);
						ctx.textures.delete(id);
						if (ctx.boundTexture2D === id) ctx.boundTexture2D = 0;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindTexture': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (target === GL_TEXTURE_2D) {
					ctx.boundTexture2D = id;
					if (id !== 0 && !ctx.textures.has(id)) {
						ctx.textures.set(id, {
							width: 0,
							height: 0,
							data: new Uint8Array(0),
							minFilter: GL_NEAREST,
							magFilter: GL_NEAREST,
							wrapS: GL_REPEAT,
							wrapT: GL_REPEAT,
						});
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glTexImage2D': {
				// (target, level, internalformat, width, height, border, format, type, pixels)
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const pixels = readArg(cpu, 8);
				const ctx = this.getOrCreateActiveGlContext();
				let tex = ctx.textures.get(ctx.boundTexture2D);
				if (!tex) {
					tex = {
						width: 0,
						height: 0,
						data: new Uint8Array(0),
						minFilter: GL_NEAREST,
						magFilter: GL_NEAREST,
						wrapS: GL_REPEAT,
						wrapT: GL_REPEAT,
					};
					ctx.textures.set(ctx.boundTexture2D, tex);
				}
				tex.width = Math.max(0, width);
				tex.height = Math.max(0, height);
				tex.data = this.uploadTexturePixels(mem, pixels, tex.width, tex.height, format, ctx.unpackAlignment);
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexSubImage2D': {
				// (target, level, xoffset, yoffset, width, height, format, type, pixels)
				const xoff = readArg(cpu, 2) | 0;
				const yoff = readArg(cpu, 3) | 0;
				const width = readArg(cpu, 4) | 0;
				const height = readArg(cpu, 5) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const pixels = readArg(cpu, 8);
				const ctx = this.getOrCreateActiveGlContext();
				const tex = ctx.textures.get(ctx.boundTexture2D);
				if (tex && tex.width > 0 && tex.height > 0 && pixels !== 0) {
					const sub = this.uploadTexturePixels(mem, pixels, width, height, format, ctx.unpackAlignment);
					for (let y = 0; y < height; y++) {
						const dy = yoff + y;
						if (dy < 0 || dy >= tex.height) continue;
						for (let x = 0; x < width; x++) {
							const dx = xoff + x;
							if (dx < 0 || dx >= tex.width) continue;
							const si = (y * width + x) * 4;
							const di = (dy * tex.width + dx) * 4;
							tex.data[di] = sub[si];
							tex.data[di + 1] = sub[si + 1];
							tex.data[di + 2] = sub[si + 2];
							tex.data[di + 3] = sub[si + 3];
						}
					}
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexParameteri': {
				const pname = readArg(cpu, 1) >>> 0;
				const param = readArg(cpu, 2) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				const tex = ctx.textures.get(ctx.boundTexture2D);
				if (tex) {
					if (pname === GL_TEXTURE_MIN_FILTER) tex.minFilter = param;
					else if (pname === GL_TEXTURE_MAG_FILTER) tex.magFilter = param;
					else if (pname === GL_TEXTURE_WRAP_S) tex.wrapS = param;
					else if (pname === GL_TEXTURE_WRAP_T) tex.wrapT = param;
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glPixelStorei': {
				const pname = readArg(cpu, 0) >>> 0;
				const param = readArg(cpu, 1) | 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (pname === 0x0cf5) {
					// GL_UNPACK_ALIGNMENT
					ctx.unpackAlignment = Math.max(1, param);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glEnableClientState': {
				const arr = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (arr === GL_VERTEX_ARRAY) ctx.vertexArrayEnabled = true;
				else if (arr === GL_COLOR_ARRAY) ctx.colorArrayEnabled = true;
				else if (arr === GL_TEXTURE_COORD_ARRAY) ctx.texCoordArrayEnabled = true;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisableClientState': {
				const arr = readArg(cpu, 0) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (arr === GL_VERTEX_ARRAY) ctx.vertexArrayEnabled = false;
				else if (arr === GL_COLOR_ARRAY) ctx.colorArrayEnabled = false;
				else if (arr === GL_TEXTURE_COORD_ARRAY) ctx.texCoordArrayEnabled = false;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glVertexPointer': {
				const ctx = this.getOrCreateActiveGlContext();
				ctx.vertexPtr = {
					size: readArg(cpu, 0) | 0,
					type: readArg(cpu, 1) >>> 0,
					stride: readArg(cpu, 2) | 0,
					ptr: readArg(cpu, 3) >>> 0,
				};
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glColorPointer': {
				const ctx = this.getOrCreateActiveGlContext();
				ctx.colorPtr = {
					size: readArg(cpu, 0) | 0,
					type: readArg(cpu, 1) >>> 0,
					stride: readArg(cpu, 2) | 0,
					ptr: readArg(cpu, 3) >>> 0,
				};
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glTexCoordPointer': {
				const ctx = this.getOrCreateActiveGlContext();
				ctx.texCoordPtr = {
					size: readArg(cpu, 0) | 0,
					type: readArg(cpu, 1) >>> 0,
					stride: readArg(cpu, 2) | 0,
					ptr: readArg(cpu, 3) >>> 0,
				};
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDrawArrays': {
				const mode = readArg(cpu, 0) >>> 0;
				const first = readArg(cpu, 1) | 0;
				const count = readArg(cpu, 2) | 0;
				const ctx = this.getOrCreateActiveGlContext();
				const verts: RasterVertex[] = [];
				for (let i = 0; i < count; i++) {
					verts.push(this.readGlClientVertex(ctx, mem, first + i));
				}
				this.renderGlPrimitives(ctx, mode, verts);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glDrawElements': {
				const mode = readArg(cpu, 0) >>> 0;
				const count = readArg(cpu, 1) | 0;
				const type = readArg(cpu, 2) >>> 0;
				const indicesPtr = readArg(cpu, 3) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				const verts: RasterVertex[] = [];
				if (indicesPtr !== 0) {
					for (let i = 0; i < count; i++) {
						let idx = 0;
						if (type === GL_UNSIGNED_BYTE) idx = mem.readU8(indicesPtr + i);
						else if (type === GL_UNSIGNED_SHORT) idx = mem.readU16(indicesPtr + i * 2);
						else idx = mem.readU32(indicesPtr + i * 4);
						verts.push(this.readGlClientVertex(ctx, mem, idx));
					}
					this.renderGlPrimitives(ctx, mode, verts);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glFlush':
			case 'glFinish': {
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glGetString': {
				const name = readArg(cpu, 0) >>> 0;
				let addr = this.glStringCache.get(name);
				if (addr === undefined) {
					let text = '';
					if (name === GL_VENDOR) text = 'vibeOS DXVK/Software';
					else if (name === GL_RENDERER) text = 'vibeOS OpenGL 2.1 Software Rasterizer';
					else if (name === GL_VERSION) text = '2.1 vibeOS-1.0';
					else if (name === GL_EXTENSIONS) {
						text = 'GL_ARB_multitexture GL_EXT_bgra GL_ARB_texture_non_power_of_two';
					}
					addr = mem.allocStaticStringA(text);
					this.glStringCache.set(name, addr);
				}
				returnStdcall(cpu, addr, 1);
				return true;
			}
			case 'glGetIntegerv': {
				const pname = readArg(cpu, 0) >>> 0;
				const params = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (params !== 0) {
					if (pname === 0x0ba2) {
						// GL_VIEWPORT
						mem.writeU32(params, ctx.viewportX >>> 0);
						mem.writeU32(params + 4, ctx.viewportY >>> 0);
						mem.writeU32(params + 8, ctx.viewportW >>> 0);
						mem.writeU32(params + 12, ctx.viewportH >>> 0);
					} else if (pname === 0x0d33) {
						// GL_MAX_TEXTURE_SIZE
						mem.writeU32(params, 2048);
					} else if (pname === 0x0d56) {
						// GL_DEPTH_BITS
						mem.writeU32(params, 24);
					} else if (pname === 0x0ba0) {
						// GL_MATRIX_MODE
						mem.writeU32(params, ctx.matrixMode);
					} else if (pname === 0x8069) {
						// GL_TEXTURE_BINDING_2D
						mem.writeU32(params, ctx.boundTexture2D);
					} else {
						mem.writeU32(params, 8);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetError': {
				const ctx = this.getOrCreateActiveGlContext();
				const err = ctx.lastError;
				ctx.lastError = 0;
				returnStdcall(cpu, err, 0);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchGlu(
		fn: string,
		cpu: X86Cpu,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'gluPerspective': {
				const fovy = u32PairToF64(readArg(cpu, 0), readArg(cpu, 1));
				const aspect = u32PairToF64(readArg(cpu, 2), readArg(cpu, 3));
				const zNear = u32PairToF64(readArg(cpu, 4), readArg(cpu, 5));
				const zFar = u32PairToF64(readArg(cpu, 6), readArg(cpu, 7));
				const top = zNear * Math.tan(((fovy * Math.PI) / 180) * 0.5);
				const right = top * (aspect || 1);
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(
					stack[stack.length - 1],
					mat4Frustum(-right, right, -top, top, zNear, zFar),
				);
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'gluOrtho2D': {
				const left = u32PairToF64(readArg(cpu, 0), readArg(cpu, 1));
				const right = u32PairToF64(readArg(cpu, 2), readArg(cpu, 3));
				const bottom = u32PairToF64(readArg(cpu, 4), readArg(cpu, 5));
				const top = u32PairToF64(readArg(cpu, 6), readArg(cpu, 7));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(
					stack[stack.length - 1],
					mat4Ortho(left, right, bottom, top, -1, 1),
				);
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'gluLookAt': {
				const eyeX = u32PairToF64(readArg(cpu, 0), readArg(cpu, 1));
				const eyeY = u32PairToF64(readArg(cpu, 2), readArg(cpu, 3));
				const eyeZ = u32PairToF64(readArg(cpu, 4), readArg(cpu, 5));
				const centerX = u32PairToF64(readArg(cpu, 6), readArg(cpu, 7));
				const centerY = u32PairToF64(readArg(cpu, 8), readArg(cpu, 9));
				const centerZ = u32PairToF64(readArg(cpu, 10), readArg(cpu, 11));
				const upX = u32PairToF64(readArg(cpu, 12), readArg(cpu, 13));
				const upY = u32PairToF64(readArg(cpu, 14), readArg(cpu, 15));
				const upZ = u32PairToF64(readArg(cpu, 16), readArg(cpu, 17));
				const ctx = this.getOrCreateActiveGlContext();
				const stack = this.getGlMatrixStack(ctx);
				stack[stack.length - 1] = mat4Multiply(
					stack[stack.length - 1],
					mat4LookAt(eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ),
				);
				returnStdcall(cpu, 0, 18);
				return true;
			}
			default:
				return false;
		}
	}

	// =======================================================================
	// 2. d3d9.dll & d3d8.dll (DXVK-style Direct3D 8/9 COM vtables)
	// =======================================================================
	private ensureD3D9Vtables(mem: GuestMemory, dll: string): {
		d3d9: number;
		device9: number;
		vb9: number;
		ib9: number;
		tex9: number;
		surf9: number;
	} {
		const d3d9Methods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'RegisterSoftwareDevice',
			'GetAdapterCount',
			'GetAdapterIdentifier',
			'GetAdapterModeCount',
			'EnumAdapterModes',
			'GetAdapterDisplayMode',
			'CheckDeviceType',
			'CheckDeviceFormat',
			'CheckDeviceMultiSampleType',
			'CheckDepthStencilMatch',
			'CheckDeviceFormatConversion',
			'GetDeviceCaps',
			'GetAdapterMonitor',
			'CreateDevice',
			// IDirect3D9Ex extensions (slots 17..21)
			'GetAdapterModeCountEx',
			'EnumAdapterModesEx',
			'GetAdapterDisplayModeEx',
			'CreateDeviceEx',
			'GetAdapterLUID',
		];

		const device9Methods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'TestCooperativeLevel',
			'GetAvailableTextureMem',
			'EvictManagedResources',
			'GetDirect3D',
			'GetDeviceCaps',
			'GetDisplayMode',
			'GetCreationParameters',
			'SetCursorProperties',
			'SetCursorPosition',
			'ShowCursor',
			'CreateAdditionalSwapChain',
			'GetSwapChain',
			'GetNumberOfSwapChains',
			'Reset',
			'Present',
			'GetBackBuffer',
			'GetRasterStatus',
			'SetDialogBoxMode',
			'SetGammaRamp',
			'GetGammaRamp',
			'CreateTexture',
			'CreateVolumeTexture',
			'CreateCubeTexture',
			'CreateVertexBuffer',
			'CreateIndexBuffer',
			'CreateRenderTarget',
			'CreateDepthStencilSurface',
			'UpdateSurface',
			'UpdateTexture',
			'GetRenderTargetData',
			'GetFrontBufferData',
			'StretchRect',
			'ColorFill',
			'CreateOffscreenPlainSurface',
			'SetRenderTarget',
			'GetRenderTarget',
			'SetDepthStencilSurface',
			'GetDepthStencilSurface',
			'BeginScene',
			'EndScene',
			'Clear',
			'SetTransform',
			'GetTransform',
			'MultiplyTransform',
			'SetViewport',
			'GetViewport',
			'SetMaterial',
			'GetMaterial',
			'SetLight',
			'GetLight',
			'LightEnable',
			'GetLightEnable',
			'SetClipPlane',
			'GetClipPlane',
			'SetRenderState',
			'GetRenderState',
			'CreateStateBlock',
			'BeginStateBlock',
			'EndStateBlock',
			'SetClipStatus',
			'GetClipStatus',
			'GetTexture',
			'SetTexture',
			'GetTextureStageState',
			'SetTextureStageState',
			'GetSamplerState',
			'SetSamplerState',
			'ValidateDevice',
			'SetPaletteEntries',
			'GetPaletteEntries',
			'SetCurrentTexturePalette',
			'GetCurrentTexturePalette',
			'SetScissorRect',
			'GetScissorRect',
			'SetSoftwareVertexProcessing',
			'GetSoftwareVertexProcessing',
			'SetNPatchMode',
			'GetNPatchMode',
			'DrawPrimitive',
			'DrawIndexedPrimitive',
			'DrawPrimitiveUP',
			'DrawIndexedPrimitiveUP',
			'ProcessVertices',
			'CreateVertexDeclaration',
			'SetVertexDeclaration',
			'GetVertexDeclaration',
			'SetFVF',
			'GetFVF',
			'CreateVertexShader',
			'SetVertexShader',
			'GetVertexShader',
			'SetVertexShaderConstantF',
			'GetVertexShaderConstantF',
			'SetVertexShaderConstantI',
			'GetVertexShaderConstantI',
			'SetVertexShaderConstantB',
			'GetVertexShaderConstantB',
			'SetStreamSource',
			'GetStreamSource',
			'SetStreamSourceFreq',
			'GetStreamSourceFreq',
			'SetIndices',
			'GetIndices',
			'CreatePixelShader',
			'SetPixelShader',
			'GetPixelShader',
			'SetPixelShaderConstantF',
			'GetPixelShaderConstantF',
			'SetPixelShaderConstantI',
			'GetPixelShaderConstantI',
			'SetPixelShaderConstantB',
			'GetPixelShaderConstantB',
			'DrawRectPatch',
			'DrawTriPatch',
			'DeletePatch',
			'CreateQuery',
		];

		const resourceBase = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetDevice',
			'SetPrivateData',
			'GetPrivateData',
			'FreePrivateData',
			'SetPriority',
			'GetPriority',
			'PreLoad',
			'GetType',
		];

		const vb9Methods = [...resourceBase, 'Lock', 'Unlock', 'GetDesc'];
		const ib9Methods = [...resourceBase, 'Lock', 'Unlock', 'GetDesc'];
		const surf9Methods = [...resourceBase, 'GetContainer', 'GetDesc', 'LockRect', 'UnlockRect', 'GetDC', 'ReleaseDC'];
		const tex9Methods = [
			...resourceBase,
			'SetLOD',
			'GetLOD',
			'GetLevelCount',
			'SetAutoGenFilterType',
			'GetAutoGenFilterType',
			'GenerateMipSubLevels',
			'GetLevelDesc',
			'GetSurfaceLevel',
			'LockRect',
			'UnlockRect',
			'AddDirtyRect',
		];

		return {
			d3d9: this.registerComVtable(mem, dll, 'IDirect3D9', d3d9Methods),
			device9: this.registerComVtable(mem, dll, 'IDirect3DDevice9', device9Methods),
			vb9: this.registerComVtable(mem, dll, 'IDirect3DVertexBuffer9', vb9Methods),
			ib9: this.registerComVtable(mem, dll, 'IDirect3DIndexBuffer9', ib9Methods),
			tex9: this.registerComVtable(mem, dll, 'IDirect3DTexture9', tex9Methods),
			surf9: this.registerComVtable(mem, dll, 'IDirect3DSurface9', surf9Methods),
		};
	}

	private createD3D9Surface(mem: GuestMemory, dll: string, width: number, height: number, format: number): D3D9Surface {
		const vt = this.ensureD3D9Vtables(mem, dll);
		const addr = this.allocComObject(mem, vt.surf9);
		const w = Math.max(1, width);
		const h = Math.max(1, height);
		const pitch = w * 4;
		const surf: D3D9Surface = {
			addr,
			refCount: 1,
			width: w,
			height: h,
			format,
			rgba: new Uint8Array(w * h * 4),
			guestAddr: 0,
			pitch,
		};
		this.d3d9Surfaces.set(addr, surf);
		return surf;
	}

	private decodeD3D9Vertex(
		mem: GuestMemory,
		baseAddr: number,
		fvf: number,
	): { sv: ScreenVertex; preTransformed: boolean } {
		let off = baseAddr >>> 0;
		let x = 0;
		let y = 0;
		let z = 0;
		let rhw = 1;
		let preTransformed = false;

		if ((fvf & D3DFVF_XYZRHW) === D3DFVF_XYZRHW) {
			x = mem.readF32(off);
			y = mem.readF32(off + 4);
			z = mem.readF32(off + 8);
			rhw = mem.readF32(off + 12) || 1;
			off += 16;
			preTransformed = true;
		} else {
			x = mem.readF32(off);
			y = mem.readF32(off + 4);
			z = mem.readF32(off + 8);
			off += 12;
		}
		if ((fvf & D3DFVF_NORMAL) !== 0) {
			off += 12;
		}
		let r = 1;
		let g = 1;
		let b = 1;
		let a = 1;
		if ((fvf & D3DFVF_DIFFUSE) !== 0) {
			const c = mem.readU32(off);
			off += 4;
			a = ((c >>> 24) & 0xff) / 255;
			r = ((c >>> 16) & 0xff) / 255;
			g = ((c >>> 8) & 0xff) / 255;
			b = (c & 0xff) / 255;
		}
		if ((fvf & D3DFVF_SPECULAR) !== 0) {
			off += 4;
		}
		let u = 0;
		let v = 0;
		const texCount = (fvf & D3DFVF_TEXCOUNT_MASK) >>> D3DFVF_TEXCOUNT_SHIFT;
		if (texCount > 0) {
			u = mem.readF32(off);
			v = mem.readF32(off + 4);
		}
		return {
			preTransformed,
			sv: { sx: x, sy: y, z: clamp01(z), invW: rhw, r, g, b, a, u, v },
		};
	}

	private renderD3D9Primitives(
		dev: D3D9Device,
		mem: GuestMemory,
		primType: number,
		primCount: number,
		vertexBase: number,
		stride: number,
		indexBase: number,
		indexIs32: boolean,
		baseVertexIndex: number,
	): void {
		if (primCount <= 0 || vertexBase === 0 || stride <= 0) return;

		let vertCount = 0;
		if (primType === D3DPT_TRIANGLELIST) vertCount = primCount * 3;
		else if (primType === D3DPT_TRIANGLESTRIP || primType === D3DPT_TRIANGLEFAN) vertCount = primCount + 2;
		else if (primType === D3DPT_LINELIST) vertCount = primCount * 2;
		else if (primType === D3DPT_LINESTRIP) vertCount = primCount + 1;
		else if (primType === D3DPT_POINTLIST) vertCount = primCount;
		else return;

		const boundTexAddr = dev.textures.get(0) ?? 0;
		const boundTexObj = this.d3d9Textures.get(boundTexAddr);
		const boundTex: SoftwareTexture | null = boundTexObj && boundTexObj.surfaces.length > 0
			? {
				width: boundTexObj.surfaces[0].width,
				height: boundTexObj.surfaces[0].height,
				data: boundTexObj.surfaces[0].rgba,
				minFilter: GL_NEAREST,
				magFilter: GL_NEAREST,
				wrapS: GL_REPEAT,
				wrapT: GL_REPEAT,
			}
			: null;

		const target: RasterTarget = {
			width: dev.width,
			height: dev.height,
			rgba: dev.backBuffer.rgba,
			depth: dev.depth,
			viewportX: dev.viewportX,
			viewportY: dev.viewportY,
			viewportW: dev.viewportW,
			viewportH: dev.viewportH,
			scissorEnabled: false,
			scissorX: 0,
			scissorY: 0,
			scissorW: dev.width,
			scissorH: dev.height,
			depthTest: (dev.renderStates.get(7) ?? 0) !== 0, // D3DRS_ZENABLE
			depthMask: (dev.renderStates.get(14) ?? 1) !== 0, // D3DRS_ZWRITEENABLE
			depthFunc: GL_LESSEQUAL_OR_LESS(dev.renderStates.get(23)),
			blendEnabled: (dev.renderStates.get(27) ?? 0) !== 0, // D3DRS_ALPHABLENDENABLE
			blendSrc: GL_SRC_ALPHA,
			blendDst: GL_ONE_MINUS_SRC_ALPHA,
			cullEnabled: false,
			cullMode: GL_BACK,
			frontFace: GL_CW,
			texture: boundTex,
		};

		const verts: ScreenVertex[] = new Array(vertCount);
		for (let i = 0; i < vertCount; i++) {
			let vIdx = i;
			if (indexBase !== 0) {
				vIdx = baseVertexIndex + (indexIs32 ? mem.readU32(indexBase + i * 4) : mem.readU16(indexBase + i * 2));
			}
			const decoded = this.decodeD3D9Vertex(mem, vertexBase + vIdx * stride, dev.fvf);
			if (!decoded.preTransformed) {
				decoded.sv.sx = dev.viewportX + (decoded.sv.sx * 0.5 + 0.5) * dev.viewportW;
				decoded.sv.sy = dev.viewportY + (0.5 - decoded.sv.sy * 0.5) * dev.viewportH;
			}
			verts[i] = decoded.sv;
		}

		if (primType === D3DPT_TRIANGLELIST) {
			for (let i = 0; i + 2 < verts.length; i += 3) {
				rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
			}
		} else if (primType === D3DPT_TRIANGLESTRIP) {
			for (let i = 0; i + 2 < verts.length; i++) {
				rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
			}
		} else if (primType === D3DPT_TRIANGLEFAN) {
			for (let i = 1; i + 1 < verts.length; i++) {
				rasterizeTriangleScreen(target, verts[0], verts[i], verts[i + 1]);
			}
		} else if (primType === D3DPT_LINELIST) {
			for (let i = 0; i + 1 < verts.length; i += 2) {
				rasterizeLineScreen(target, verts[i], verts[i + 1]);
			}
		} else if (primType === D3DPT_LINESTRIP) {
			for (let i = 0; i + 1 < verts.length; i++) {
				rasterizeLineScreen(target, verts[i], verts[i + 1]);
			}
		} else if (primType === D3DPT_POINTLIST) {
			for (const sv of verts) {
				writeRasterPixel(target, Math.floor(sv.sx), Math.floor(sv.sy), sv.z, sv.r, sv.g, sv.b, sv.a);
			}
		}
	}

	private dispatchD3D9(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'Direct3DCreate9':
			case 'Direct3DCreate8': {
				const vt = this.ensureD3D9Vtables(mem, dll);
				const objAddr = this.allocComObject(mem, vt.d3d9);
				this.d3d9Objects.set(objAddr, {
					addr: objAddr,
					refCount: 1,
					isD3D8: fn === 'Direct3DCreate8',
					isEx: false,
				});
				returnStdcall(cpu, objAddr, 1);
				return true;
			}
			case 'Direct3DCreate9Ex': {
				const ppD3D = readArg(cpu, 1);
				const vt = this.ensureD3D9Vtables(mem, dll);
				const objAddr = this.allocComObject(mem, vt.d3d9);
				this.d3d9Objects.set(objAddr, {
					addr: objAddr,
					refCount: 1,
					isD3D8: false,
					isEx: true,
				});
				if (ppD3D !== 0) mem.writeU32(ppD3D, objAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			// ----- IDirect3D9 -----
			case 'IDirect3D9::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				const obj = this.d3d9Objects.get(self);
				if (obj && ppv !== 0) {
					obj.refCount++;
					mem.writeU32(ppv, self);
					returnStdcall(cpu, S_OK, 3);
				} else {
					returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}
			case 'IDirect3D9::AddRef': {
				const obj = this.d3d9Objects.get(readArg(cpu, 0));
				const rc = obj ? ++obj.refCount : 1;
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDirect3D9::Release': {
				const self = readArg(cpu, 0);
				const obj = this.d3d9Objects.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				if (obj && rc === 0) this.d3d9Objects.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDirect3D9::GetAdapterCount': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDirect3D9::GetAdapterIdentifier': {
				const pId = readArg(cpu, 3);
				if (pId !== 0) {
					mem.zero(pId, 1100);
					mem.writeCString(pId, 'vibeos_dxvk.dll', 512);
					mem.writeCString(pId + 512, 'vibeOS DXVK Software D3D9 Adapter', 512);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDirect3D9::GetAdapterDisplayMode': {
				const pMode = readArg(cpu, 2);
				if (pMode !== 0) {
					mem.writeU32(pMode, this.defaultWidth);
					mem.writeU32(pMode + 4, this.defaultHeight);
					mem.writeU32(pMode + 8, 60);
					mem.writeU32(pMode + 12, 22); // D3DFMT_X8R8G8B8
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3D9::GetAdapterModeCount': {
				returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'IDirect3D9::EnumAdapterModes': {
				const pMode = readArg(cpu, 4);
				if (pMode !== 0) {
					mem.writeU32(pMode, this.defaultWidth);
					mem.writeU32(pMode + 4, this.defaultHeight);
					mem.writeU32(pMode + 8, 60);
					mem.writeU32(pMode + 12, 22);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3D9::CheckDeviceType': {
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IDirect3D9::CheckDeviceFormat':
			case 'IDirect3D9::CheckDeviceMultiSampleType': {
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDirect3D9::CheckDepthStencilMatch': {
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IDirect3D9::CheckDeviceFormatConversion': {
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3D9::GetDeviceCaps': {
				const pCaps = readArg(cpu, 3);
				if (pCaps !== 0) {
					mem.zero(pCaps, 304);
					mem.writeU32(pCaps, 1); // D3DDEVTYPE_HAL
					mem.writeU32(pCaps + 4, 0); // AdapterOrdinal
					mem.writeU32(pCaps + 104, 2048); // MaxTextureWidth
					mem.writeU32(pCaps + 108, 2048); // MaxTextureHeight
					mem.writeU32(pCaps + 156, 8); // MaxSimultaneousTextures
					mem.writeU32(pCaps + 200, 0xfffe_0300); // VertexShaderVersion 3.0
					mem.writeU32(pCaps + 208, 0xffff_0300); // PixelShaderVersion 3.0
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDirect3D9::GetAdapterMonitor': {
				returnStdcall(cpu, 0x0001_0001, 2);
				return true;
			}
			case 'IDirect3D9::CreateDevice':
			case 'IDirect3D9::CreateDeviceEx': {
				const self = readArg(cpu, 0);
				const hFocusWindow = readArg(cpu, 3);
				const pPP = readArg(cpu, 5);
				const isEx = fn === 'IDirect3D9::CreateDeviceEx';
				const ppDev = readArg(cpu, isEx ? 7 : 6);
				const argCount = isEx ? 8 : 7;

				let w = this.defaultWidth;
				let h = this.defaultHeight;
				let fmt = 21; // D3DFMT_A8R8G8B8
				if (pPP !== 0) {
					const ppW = mem.readU32(pPP);
					const ppH = mem.readU32(pPP + 4);
					const ppFmt = mem.readU32(pPP + 8);
					if (ppW > 0 && ppW <= 4096) w = ppW;
					if (ppH > 0 && ppH <= 4096) h = ppH;
					if (ppFmt !== 0) fmt = ppFmt;
				}
				const d3dObj = this.d3d9Objects.get(self);
				const vt = this.ensureD3D9Vtables(mem, dll);
				const devAddr = this.allocComObject(mem, vt.device9);
				const backBuffer = this.createD3D9Surface(mem, dll, w, h, fmt);
				const depth = new Float32Array(w * h);
				depth.fill(1.0);
				const dev: D3D9Device = {
					addr: devAddr,
					refCount: 1,
					d3dAddr: self,
					isD3D8: d3dObj?.isD3D8 ?? false,
					hwnd: hFocusWindow,
					width: w,
					height: h,
					backBuffer,
					depth,
					renderStates: new Map(),
					transforms: new Map(),
					viewportX: 0,
					viewportY: 0,
					viewportW: w,
					viewportH: h,
					fvf: D3DFVF_XYZRHW | D3DFVF_DIFFUSE,
					streamSource: new Map(),
					indicesAddr: 0,
					textures: new Map(),
					inScene: false,
				};
				this.d3d9Devices.set(devAddr, dev);
				if (ppDev !== 0) mem.writeU32(ppDev, devAddr);
				returnStdcall(cpu, S_OK, argCount);
				return true;
			}

			// ----- IDirect3DDevice9 -----
			case 'IDirect3DDevice9::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				const dev = this.d3d9Devices.get(self);
				if (dev && ppv !== 0) {
					dev.refCount++;
					mem.writeU32(ppv, self);
					returnStdcall(cpu, S_OK, 3);
				} else {
					returnStdcall(cpu, E_NOINTERFACE, 3);
				}
				return true;
			}
			case 'IDirect3DDevice9::AddRef': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				returnStdcall(cpu, dev ? ++dev.refCount : 1, 1);
				return true;
			}
			case 'IDirect3DDevice9::Release': {
				const self = readArg(cpu, 0);
				const dev = this.d3d9Devices.get(self);
				const rc = dev ? Math.max(0, --dev.refCount) : 0;
				if (dev && rc === 0) this.d3d9Devices.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDirect3DDevice9::TestCooperativeLevel': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirect3DDevice9::GetAvailableTextureMem': {
				returnStdcall(cpu, 256 * 1024 * 1024, 1);
				return true;
			}
			case 'IDirect3DDevice9::GetDirect3D': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const ppD3D = readArg(cpu, 1);
				if (dev && ppD3D !== 0) mem.writeU32(ppD3D, dev.d3dAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::Reset': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const pPP = readArg(cpu, 1);
				if (dev && pPP !== 0) {
					const w = mem.readU32(pPP) || dev.width;
					const h = mem.readU32(pPP + 4) || dev.height;
					dev.width = w;
					dev.height = h;
					dev.backBuffer.width = w;
					dev.backBuffer.height = h;
					dev.backBuffer.pitch = w * 4;
					dev.backBuffer.rgba = new Uint8Array(w * h * 4);
					dev.depth = new Float32Array(w * h);
					dev.depth.fill(1.0);
					dev.viewportX = 0;
					dev.viewportY = 0;
					dev.viewportW = w;
					dev.viewportH = h;
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::Clear': {
				// (this, Count, pRects, Flags, Color, Z, Stencil)
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const flags = readArg(cpu, 3) >>> 0;
				const color = readArg(cpu, 4) >>> 0;
				const zVal = u32ToF32(readArg(cpu, 5));
				if (dev) {
					if ((flags & D3DCLEAR_TARGET) !== 0) {
						const a = (color >>> 24) & 0xff;
						const r = (color >>> 16) & 0xff;
						const g = (color >>> 8) & 0xff;
						const b = color & 0xff;
						const buf = dev.backBuffer.rgba;
						for (let i = 0; i < buf.length; i += 4) {
							buf[i] = r;
							buf[i + 1] = g;
							buf[i + 2] = b;
							buf[i + 3] = a;
						}
					}
					if ((flags & D3DCLEAR_ZBUFFER) !== 0) {
						dev.depth.fill(clamp01(zVal));
					}
				}
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDirect3DDevice9::BeginScene': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				if (dev) dev.inScene = true;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirect3DDevice9::EndScene': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				if (dev) dev.inScene = false;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirect3DDevice9::Present': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const hDest = readArg(cpu, 3);
				if (dev) {
					this.emitPresent({
						rgba: dev.backBuffer.rgba,
						width: dev.width,
						height: dev.height,
						hwnd: hDest || dev.hwnd,
						api: dev.isD3D8 ? 'd3d8' : 'd3d9',
					});
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DDevice9::SetRenderState': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const state = readArg(cpu, 1) >>> 0;
				const value = readArg(cpu, 2) >>> 0;
				if (dev) dev.renderStates.set(state, value);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::GetRenderState': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const state = readArg(cpu, 1) >>> 0;
				const pVal = readArg(cpu, 2);
				if (dev && pVal !== 0) {
					mem.writeU32(pVal, dev.renderStates.get(state) ?? 0);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::SetTransform': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const state = readArg(cpu, 1) >>> 0;
				const pMat = readArg(cpu, 2);
				if (dev && pMat !== 0) {
					const m = new Float32Array(16);
					for (let i = 0; i < 16; i++) m[i] = mem.readF32(pMat + i * 4);
					dev.transforms.set(state, m);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::GetTransform': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const state = readArg(cpu, 1) >>> 0;
				const pMat = readArg(cpu, 2);
				if (dev && pMat !== 0) {
					const m = dev.transforms.get(state) ?? mat4Identity();
					for (let i = 0; i < 16; i++) mem.writeF32(pMat + i * 4, m[i]);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::SetViewport': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const pVp = readArg(cpu, 1);
				if (dev && pVp !== 0) {
					dev.viewportX = mem.readU32(pVp);
					dev.viewportY = mem.readU32(pVp + 4);
					dev.viewportW = mem.readU32(pVp + 8) || dev.width;
					dev.viewportH = mem.readU32(pVp + 12) || dev.height;
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::GetViewport': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const pVp = readArg(cpu, 1);
				if (dev && pVp !== 0) {
					mem.writeU32(pVp, dev.viewportX);
					mem.writeU32(pVp + 4, dev.viewportY);
					mem.writeU32(pVp + 8, dev.viewportW);
					mem.writeU32(pVp + 12, dev.viewportH);
					mem.writeF32(pVp + 16, 0);
					mem.writeF32(pVp + 20, 1);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::SetFVF': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				if (dev) dev.fvf = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::GetFVF': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const pFvf = readArg(cpu, 1);
				if (dev && pFvf !== 0) mem.writeU32(pFvf, dev.fvf);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::SetStreamSource': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const streamNum = readArg(cpu, 1) >>> 0;
				const vbAddr = readArg(cpu, 2) >>> 0;
				const offset = readArg(cpu, 3) >>> 0;
				const stride = readArg(cpu, 4) >>> 0;
				if (dev) dev.streamSource.set(streamNum, { vbAddr, offset, stride });
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DDevice9::SetIndices': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				if (dev) dev.indicesAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirect3DDevice9::CreateVertexBuffer': {
				// (this, Length, Usage, FVF, Pool, ppVertexBuffer, pSharedHandle)
				const length = Math.max(4, readArg(cpu, 1) >>> 0);
				const usage = readArg(cpu, 2) >>> 0;
				const fvf = readArg(cpu, 3) >>> 0;
				const ppVb = readArg(cpu, 5);
				const vt = this.ensureD3D9Vtables(mem, dll);
				const vbAddr = this.allocComObject(mem, vt.vb9);
				const guestAddr = mem.heapAlloc(length, true);
				this.d3d9VertexBuffers.set(vbAddr, {
					addr: vbAddr,
					refCount: 1,
					length,
					usage,
					fvfOrFormat: fvf,
					guestAddr,
				});
				if (ppVb !== 0) mem.writeU32(ppVb, vbAddr);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDirect3DDevice9::CreateIndexBuffer': {
				// (this, Length, Usage, Format, Pool, ppIndexBuffer, pSharedHandle)
				const length = Math.max(4, readArg(cpu, 1) >>> 0);
				const usage = readArg(cpu, 2) >>> 0;
				const format = readArg(cpu, 3) >>> 0;
				const ppIb = readArg(cpu, 5);
				const vt = this.ensureD3D9Vtables(mem, dll);
				const ibAddr = this.allocComObject(mem, vt.ib9);
				const guestAddr = mem.heapAlloc(length, true);
				this.d3d9IndexBuffers.set(ibAddr, {
					addr: ibAddr,
					refCount: 1,
					length,
					usage,
					fvfOrFormat: format,
					guestAddr,
				});
				if (ppIb !== 0) mem.writeU32(ppIb, ibAddr);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDirect3DDevice9::CreateTexture': {
				// (this, Width, Height, Levels, Usage, Format, Pool, ppTexture, pSharedHandle)
				const width = Math.max(1, readArg(cpu, 1) >>> 0);
				const height = Math.max(1, readArg(cpu, 2) >>> 0);
				const levels = Math.max(1, readArg(cpu, 3) >>> 0);
				const format = readArg(cpu, 5) >>> 0;
				const ppTex = readArg(cpu, 7);
				const vt = this.ensureD3D9Vtables(mem, dll);
				const texAddr = this.allocComObject(mem, vt.tex9);
				const surf0 = this.createD3D9Surface(mem, dll, width, height, format);
				this.d3d9Textures.set(texAddr, {
					addr: texAddr,
					refCount: 1,
					width,
					height,
					levels,
					format,
					surfaces: [surf0],
				});
				if (ppTex !== 0) mem.writeU32(ppTex, texAddr);
				returnStdcall(cpu, S_OK, 9);
				return true;
			}
			case 'IDirect3DDevice9::SetTexture': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const stage = readArg(cpu, 1) >>> 0;
				const texAddr = readArg(cpu, 2) >>> 0;
				if (dev) dev.textures.set(stage, texAddr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::GetTexture': {
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const stage = readArg(cpu, 1) >>> 0;
				const ppTex = readArg(cpu, 2);
				if (dev && ppTex !== 0) mem.writeU32(ppTex, dev.textures.get(stage) ?? 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DDevice9::DrawPrimitive': {
				// (this, PrimitiveType, StartVertex, PrimitiveCount)
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const primType = readArg(cpu, 1) >>> 0;
				const startVert = readArg(cpu, 2) >>> 0;
				const primCount = readArg(cpu, 3) >>> 0;
				if (dev) {
					const s0 = dev.streamSource.get(0);
					const vb = s0 ? this.d3d9VertexBuffers.get(s0.vbAddr) : undefined;
					if (s0 && vb) {
						const base = (vb.guestAddr + s0.offset + startVert * s0.stride) >>> 0;
						this.renderD3D9Primitives(dev, mem, primType, primCount, base, s0.stride, 0, false, 0);
					}
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDirect3DDevice9::DrawPrimitiveUP': {
				// (this, PrimitiveType, PrimitiveCount, pVertexStreamZeroData, VertexStreamZeroStride)
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const primType = readArg(cpu, 1) >>> 0;
				const primCount = readArg(cpu, 2) >>> 0;
				const pData = readArg(cpu, 3) >>> 0;
				const stride = readArg(cpu, 4) >>> 0;
				if (dev) {
					this.renderD3D9Primitives(dev, mem, primType, primCount, pData, stride, 0, false, 0);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DDevice9::DrawIndexedPrimitive': {
				// (this, Type, BaseVertexIndex, MinVertexIndex, NumVertices, startIndex, primCount)
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const primType = readArg(cpu, 1) >>> 0;
				const baseVert = readArg(cpu, 2) | 0;
				const startIdx = readArg(cpu, 5) >>> 0;
				const primCount = readArg(cpu, 6) >>> 0;
				if (dev) {
					const s0 = dev.streamSource.get(0);
					const vb = s0 ? this.d3d9VertexBuffers.get(s0.vbAddr) : undefined;
					const ib = this.d3d9IndexBuffers.get(dev.indicesAddr);
					if (s0 && vb && ib) {
						const is32 = ib.fvfOrFormat === 102; // D3DFMT_INDEX32
						const idxBytes = is32 ? 4 : 2;
						this.renderD3D9Primitives(
							dev,
							mem,
							primType,
							primCount,
							(vb.guestAddr + s0.offset) >>> 0,
							s0.stride,
							(ib.guestAddr + startIdx * idxBytes) >>> 0,
							is32,
							baseVert,
						);
					}
				}
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDirect3DDevice9::GetBackBuffer': {
				// (this, iSwapChain, iBackBuffer, Type, ppBackBuffer)
				const dev = this.d3d9Devices.get(readArg(cpu, 0));
				const ppBack = readArg(cpu, 4);
				if (dev && ppBack !== 0) {
					dev.backBuffer.refCount++;
					mem.writeU32(ppBack, dev.backBuffer.addr);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DDevice9::StretchRect': {
				// (this, pSourceSurface, pSourceRect, pDestSurface, pDestRect, Filter)
				const src = this.d3d9Surfaces.get(readArg(cpu, 1));
				const dst = this.d3d9Surfaces.get(readArg(cpu, 3));
				if (src && dst) {
					for (let y = 0; y < dst.height; y++) {
						const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dst.height));
						for (let x = 0; x < dst.width; x++) {
							const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dst.width));
							const si = (sy * src.width + sx) * 4;
							const di = (y * dst.width + x) * 4;
							dst.rgba[di] = src.rgba[si];
							dst.rgba[di + 1] = src.rgba[si + 1];
							dst.rgba[di + 2] = src.rgba[si + 2];
							dst.rgba[di + 3] = src.rgba[si + 3];
						}
					}
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			// ----- IDirect3DVertexBuffer9 & IDirect3DIndexBuffer9 -----
			case 'IDirect3DVertexBuffer9::Lock':
			case 'IDirect3DIndexBuffer9::Lock': {
				const self = readArg(cpu, 0);
				const offset = readArg(cpu, 1) >>> 0;
				const ppbData = readArg(cpu, 3);
				const buf = fn.startsWith('IDirect3DVertexBuffer9')
					? this.d3d9VertexBuffers.get(self)
					: this.d3d9IndexBuffers.get(self);
				if (buf && ppbData !== 0) {
					mem.writeU32(ppbData, (buf.guestAddr + offset) >>> 0);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DVertexBuffer9::Unlock':
			case 'IDirect3DIndexBuffer9::Unlock': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			// ----- IDirect3DTexture9 -----
			case 'IDirect3DTexture9::GetSurfaceLevel': {
				const tex = this.d3d9Textures.get(readArg(cpu, 0));
				const level = readArg(cpu, 1) >>> 0;
				const ppSurf = readArg(cpu, 2);
				if (tex && ppSurf !== 0) {
					const surf = tex.surfaces[level] ?? tex.surfaces[0];
					surf.refCount++;
					mem.writeU32(ppSurf, surf.addr);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirect3DTexture9::LockRect': {
				const tex = this.d3d9Textures.get(readArg(cpu, 0));
				const level = readArg(cpu, 1) >>> 0;
				const pLocked = readArg(cpu, 2);
				if (tex && pLocked !== 0) {
					const surf = tex.surfaces[level] ?? tex.surfaces[0];
					this.lockD3D9Surface(mem, surf, pLocked);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirect3DTexture9::UnlockRect': {
				const tex = this.d3d9Textures.get(readArg(cpu, 0));
				const level = readArg(cpu, 1) >>> 0;
				if (tex) {
					const surf = tex.surfaces[level] ?? tex.surfaces[0];
					this.unlockD3D9Surface(mem, surf);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			// ----- IDirect3DSurface9 -----
			case 'IDirect3DSurface9::LockRect': {
				const surf = this.d3d9Surfaces.get(readArg(cpu, 0));
				const pLocked = readArg(cpu, 1);
				if (surf && pLocked !== 0) {
					this.lockD3D9Surface(mem, surf, pLocked);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDirect3DSurface9::UnlockRect': {
				const surf = this.d3d9Surfaces.get(readArg(cpu, 0));
				if (surf) this.unlockD3D9Surface(mem, surf);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			default:
				return this.dispatchD3D9FallbackCom(fn, cpu, mem, readArg, returnStdcall);
		}
	}

	private lockD3D9Surface(mem: GuestMemory, surf: D3D9Surface, pLockedRect: number): void {
		if (surf.guestAddr === 0) {
			surf.guestAddr = mem.heapAlloc(surf.rgba.length, true);
		}
		// Copy RGBA -> BGRA (D3DFMT_A8R8G8B8) into guest memory
		for (let i = 0; i < surf.rgba.length; i += 4) {
			mem.writeU8(surf.guestAddr + i, surf.rgba[i + 2]);
			mem.writeU8(surf.guestAddr + i + 1, surf.rgba[i + 1]);
			mem.writeU8(surf.guestAddr + i + 2, surf.rgba[i]);
			mem.writeU8(surf.guestAddr + i + 3, surf.rgba[i + 3]);
		}
		mem.writeU32(pLockedRect, surf.pitch);
		mem.writeU32(pLockedRect + 4, surf.guestAddr);
	}

	private unlockD3D9Surface(mem: GuestMemory, surf: D3D9Surface): void {
		if (surf.guestAddr === 0) return;
		for (let i = 0; i < surf.rgba.length; i += 4) {
			surf.rgba[i + 2] = mem.readU8(surf.guestAddr + i);
			surf.rgba[i + 1] = mem.readU8(surf.guestAddr + i + 1);
			surf.rgba[i] = mem.readU8(surf.guestAddr + i + 2);
			surf.rgba[i + 3] = mem.readU8(surf.guestAddr + i + 3);
		}
	}

	private dispatchD3D9FallbackCom(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		if (
			!fn.startsWith('IDirect3D9::') &&
			!fn.startsWith('IDirect3DDevice9::') &&
			!fn.startsWith('IDirect3DVertexBuffer9::') &&
			!fn.startsWith('IDirect3DIndexBuffer9::') &&
			!fn.startsWith('IDirect3DTexture9::') &&
			!fn.startsWith('IDirect3DSurface9::')
		) {
			return false;
		}
		const method = fn.slice(fn.indexOf('::') + 2);
		if (method === 'QueryInterface') {
			const self = readArg(cpu, 0);
			const ppv = readArg(cpu, 2);
			if (ppv !== 0) mem.writeU32(ppv, self);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		if (method === 'AddRef') {
			returnStdcall(cpu, 2, 1);
			return true;
		}
		if (method === 'Release') {
			returnStdcall(cpu, 0, 1);
			return true;
		}
		// Standard arg counts for secondary COM methods
		const argCounts: Record<string, number> = {
			GetDevice: 2,
			SetPrivateData: 5,
			GetPrivateData: 4,
			FreePrivateData: 2,
			SetPriority: 2,
			GetPriority: 1,
			PreLoad: 1,
			GetType: 1,
			GetDesc: 2,
			GetLevelDesc: 3,
			GetContainer: 3,
			GetDC: 2,
			ReleaseDC: 2,
			SetLOD: 2,
			GetLOD: 1,
			GetLevelCount: 1,
			SetAutoGenFilterType: 2,
			GetAutoGenFilterType: 1,
			GenerateMipSubLevels: 1,
			AddDirtyRect: 2,
			SetSamplerState: 4,
			GetSamplerState: 4,
			SetTextureStageState: 4,
			GetTextureStageState: 4,
			SetLight: 3,
			LightEnable: 3,
			SetMaterial: 2,
			SetVertexDeclaration: 2,
			SetVertexShader: 2,
			SetPixelShader: 2,
			SetVertexShaderConstantF: 4,
			SetPixelShaderConstantF: 4,
			SetScissorRect: 2,
			ValidateDevice: 2,
			ColorFill: 4,
		};
		returnStdcall(cpu, S_OK, argCounts[method] ?? 1);
		return true;
	}

	// =======================================================================
	// 3. dxgi.dll & d3d11.dll (DXVK-style Direct3D 11 + DXGI COM vtables)
	// =======================================================================
	private ensureDxgiVtables(mem: GuestMemory): {
		factory: number;
		adapter: number;
		swapChain: number;
	} {
		const dxgiObj = [
			'QueryInterface',
			'AddRef',
			'Release',
			'SetPrivateData',
			'SetPrivateDataInterface',
			'GetPrivateData',
			'GetParent',
		];
		const factoryMethods = [
			...dxgiObj,
			'EnumAdapters',
			'MakeWindowAssociation',
			'GetWindowAssociation',
			'CreateSwapChain',
			'CreateSoftwareAdapter',
			'EnumAdapters1',
			'IsCurrent',
		];
		const adapterMethods = [...dxgiObj, 'EnumOutputs', 'GetDesc', 'CheckInterfaceSupport'];
		const swapChainMethods = [
			...dxgiObj,
			'GetDevice',
			'Present',
			'GetBuffer',
			'SetFullscreenState',
			'GetFullscreenState',
			'GetDesc',
			'ResizeBuffers',
			'ResizeTarget',
			'GetContainingOutput',
			'GetFrameStatistics',
			'GetLastPresentCount',
		];
		return {
			factory: this.registerComVtable(mem, 'dxgi.dll', 'IDXGIFactory', factoryMethods),
			adapter: this.registerComVtable(mem, 'dxgi.dll', 'IDXGIAdapter', adapterMethods),
			swapChain: this.registerComVtable(mem, 'dxgi.dll', 'IDXGISwapChain', swapChainMethods),
		};
	}

	private ensureD3D11Vtables(mem: GuestMemory): {
		device: number;
		context: number;
		resource: number;
	} {
		const deviceMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateBuffer',
			'CreateTexture1D',
			'CreateTexture2D',
			'CreateTexture3D',
			'CreateShaderResourceView',
			'CreateUnorderedAccessView',
			'CreateRenderTargetView',
			'CreateDepthStencilView',
			'CreateInputLayout',
			'CreateVertexShader',
			'CreateGeometryShader',
			'CreateGeometryShaderWithStreamOutput',
			'CreatePixelShader',
			'CreateHullShader',
			'CreateDomainShader',
			'CreateComputeShader',
			'CreateClassLinkage',
			'CreateBlendState',
			'CreateDepthStencilState',
			'CreateRasterizerState',
			'CreateSamplerState',
			'CreateQuery',
			'CreatePredicate',
			'CreateCounter',
			'CreateDeferredContext',
			'OpenSharedResource',
			'CheckFormatSupport',
			'CheckMultisampleQualityLevels',
			'CheckCounterInfo',
			'CheckCounter',
			'CheckFeatureSupport',
			'GetPrivateData',
			'SetPrivateData',
			'SetPrivateDataInterface',
			'GetFeatureLevel',
			'GetCreationFlags',
			'GetDeviceRemovedReason',
			'GetImmediateContext',
			'SetExceptionMode',
			'GetExceptionMode',
		];

		const contextMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetDevice',
			'GetPrivateData',
			'SetPrivateData',
			'SetPrivateDataInterface',
			'VSSetConstantBuffers',
			'PSSetShaderResources',
			'PSSetShader',
			'PSSetSamplers',
			'VSSetShader',
			'DrawIndexed',
			'Draw',
			'Map',
			'Unmap',
			'PSSetConstantBuffers',
			'IASetInputLayout',
			'IASetVertexBuffers',
			'IASetIndexBuffer',
			'DrawIndexedInstanced',
			'DrawInstanced',
			'GSSetConstantBuffers',
			'GSSetShader',
			'IASetPrimitiveTopology',
			'VSSetShaderResources',
			'VSSetSamplers',
			'Begin',
			'End',
			'GetData',
			'SetPredication',
			'GSSetShaderResources',
			'GSSetSamplers',
			'OMSetRenderTargets',
			'OMSetRenderTargetsAndUnorderedAccessViews',
			'OMSetBlendState',
			'OMSetDepthStencilState',
			'SOSetTargets',
			'DrawAuto',
			'DrawIndexedInstancedIndirect',
			'DrawInstancedIndirect',
			'Dispatch',
			'DispatchIndirect',
			'RSSetState',
			'RSSetViewports',
			'RSSetScissorRects',
			'CopySubresourceRegion',
			'CopyResource',
			'UpdateSubresource',
			'CopyStructureCount',
			'ClearRenderTargetView',
			'ClearUnorderedAccessViewUint',
			'ClearUnorderedAccessViewFloat',
			'ClearDepthStencilView',
			'GenerateMips',
			'SetResourceMinLOD',
			'GetResourceMinLOD',
			'ResolveSubresource',
			'ExecuteCommandList',
			'HSSetShaderResources',
			'HSSetShader',
			'HSSetSamplers',
			'HSSetConstantBuffers',
			'DSSetShaderResources',
			'DSSetShader',
			'DSSetSamplers',
			'DSSetConstantBuffers',
			'CSSetShaderResources',
			'CSSetUnorderedAccessViews',
			'CSSetShader',
			'CSSetSamplers',
			'CSSetConstantBuffers',
			'VSGetConstantBuffers',
			'PSGetShaderResources',
			'PSGetShader',
			'PSGetSamplers',
			'VSGetShader',
			'PSGetConstantBuffers',
			'IAGetInputLayout',
			'IAGetVertexBuffers',
			'IAGetIndexBuffer',
			'GSGetConstantBuffers',
			'GSGetShader',
			'IAGetPrimitiveTopology',
			'VSGetShaderResources',
			'VSGetSamplers',
			'GetPredication',
			'GSGetShaderResources',
			'GSGetSamplers',
			'OMGetRenderTargets',
			'OMGetRenderTargetsAndUnorderedAccessViews',
			'OMGetBlendState',
			'OMGetDepthStencilState',
			'SOGetTargets',
			'RSGetState',
			'RSGetViewports',
			'RSGetScissorRects',
			'HSGetShaderResources',
			'HSGetShader',
			'HSGetSamplers',
			'HSGetConstantBuffers',
			'DSGetShaderResources',
			'DSGetShader',
			'DSGetSamplers',
			'DSGetConstantBuffers',
			'CSGetShaderResources',
			'CSGetUnorderedAccessViews',
			'CSGetShader',
			'CSGetSamplers',
			'CSGetConstantBuffers',
			'ClearState',
			'Flush',
			'GetType',
			'GetContextFlags',
			'FinishCommandList',
		];

		const resourceMethods = ['QueryInterface', 'AddRef', 'Release', 'GetDevice'];

		return {
			device: this.registerComVtable(mem, 'd3d11.dll', 'ID3D11Device', deviceMethods),
			context: this.registerComVtable(mem, 'd3d11.dll', 'ID3D11DeviceContext', contextMethods),
			resource: this.registerComVtable(mem, 'd3d11.dll', 'ID3D11Resource', resourceMethods),
		};
	}

	private createD3D11Texture2D(
		mem: GuestMemory,
		width: number,
		height: number,
		format: number,
	): D3D11Texture2DObj {
		const vt = this.ensureD3D11Vtables(mem);
		const addr = this.allocComObject(mem, vt.resource);
		const w = Math.max(1, width);
		const h = Math.max(1, height);
		const tex: D3D11Texture2DObj = {
			addr,
			refCount: 1,
			width: w,
			height: h,
			format,
			rgba: new Uint8Array(w * h * 4),
			guestAddr: 0,
			pitch: w * 4,
		};
		this.d3d11Textures.set(addr, tex);
		return tex;
	}

	private createDxgiSwapChain(
		mem: GuestMemory,
		pDesc: number,
	): DxgiSwapChainObj {
		const vt = this.ensureDxgiVtables(mem);
		const addr = this.allocComObject(mem, vt.swapChain);
		let w = this.defaultWidth;
		let h = this.defaultHeight;
		let format = 28; // DXGI_FORMAT_R8G8B8A8_UNORM
		let hwnd = 0;
		if (pDesc !== 0) {
			const dw = mem.readU32(pDesc);
			const dh = mem.readU32(pDesc + 4);
			const df = mem.readU32(pDesc + 16);
			const win = mem.readU32(pDesc + 44);
			if (dw > 0 && dw <= 4096) w = dw;
			if (dh > 0 && dh <= 4096) h = dh;
			if (df !== 0) format = df;
			hwnd = win;
		}
		const backBuffer = this.createD3D11Texture2D(mem, w, h, format);
		const sc: DxgiSwapChainObj = {
			addr,
			refCount: 1,
			hwnd,
			width: w,
			height: h,
			backBuffer,
		};
		this.dxgiSwapChains.set(addr, sc);
		return sc;
	}

	private createD3D11DeviceAndContext(mem: GuestMemory): { dev: D3D11DeviceObj; ctx: D3D11ContextObj } {
		const vt = this.ensureD3D11Vtables(mem);
		const devAddr = this.allocComObject(mem, vt.device);
		const ctxAddr = this.allocComObject(mem, vt.context);
		const dev: D3D11DeviceObj = { addr: devAddr, refCount: 1, contextAddr: ctxAddr };
		const depth = new Float32Array(this.defaultWidth * this.defaultHeight);
		depth.fill(1.0);
		const ctx: D3D11ContextObj = {
			addr: ctxAddr,
			refCount: 1,
			deviceAddr: devAddr,
			rtvAddrs: [],
			viewportX: 0,
			viewportY: 0,
			viewportW: this.defaultWidth,
			viewportH: this.defaultHeight,
			topology: D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST,
			vbAddr: 0,
			vbStride: 0,
			vbOffset: 0,
			vsAddr: 0,
			psAddr: 0,
			ilAddr: 0,
			depth,
		};
		this.d3d11Devices.set(devAddr, dev);
		this.d3d11Contexts.set(ctxAddr, ctx);
		return { dev, ctx };
	}

	private dispatchDxgi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CreateDXGIFactory':
			case 'CreateDXGIFactory1': {
				const ppFactory = readArg(cpu, 1);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dxgiFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIFactory::QueryInterface':
			case 'IDXGIAdapter::QueryInterface':
			case 'IDXGISwapChain::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::AddRef':
			case 'IDXGIAdapter::AddRef':
			case 'IDXGISwapChain::AddRef': {
				returnStdcall(cpu, 2, 1);
				return true;
			}
			case 'IDXGIFactory::Release':
			case 'IDXGIAdapter::Release':
			case 'IDXGISwapChain::Release': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDXGIFactory::EnumAdapters':
			case 'IDXGIFactory::EnumAdapters1': {
				const idx = readArg(cpu, 1) >>> 0;
				const ppAdapter = readArg(cpu, 2);
				if (idx > 0) {
					returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 3);
					return true;
				}
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppAdapter !== 0) mem.writeU32(ppAdapter, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::CreateSwapChain': {
				// (this, pDevice, pDesc, ppSwapChain)
				const pDesc = readArg(cpu, 2);
				const ppSc = readArg(cpu, 3);
				const sc = this.createDxgiSwapChain(mem, pDesc);
				if (ppSc !== 0) mem.writeU32(ppSc, sc.addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGIFactory::MakeWindowAssociation': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIAdapter::GetDesc': {
				const pDesc = readArg(cpu, 1);
				if (pDesc !== 0) {
					mem.zero(pDesc, 292);
					mem.writeWString(pDesc, 'vibeOS DXVK Software DXGI Adapter', 128);
					mem.writeU32(pDesc + 256, 0x10de); // VendorId
					mem.writeU32(pDesc + 260, 0x1234); // DeviceId
					mem.writeU32(pDesc + 272, 256 * 1024 * 1024); // DedicatedVideoMemory
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGISwapChain::Present': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				if (sc) {
					this.emitPresent({
						rgba: sc.backBuffer.rgba,
						width: sc.width,
						height: sc.height,
						hwnd: sc.hwnd,
						api: 'd3d11',
					});
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetBuffer': {
				// (this, Buffer, riid, ppSurface)
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const ppSurf = readArg(cpu, 3);
				if (sc && ppSurf !== 0) {
					sc.backBuffer.refCount++;
					mem.writeU32(ppSurf, sc.backBuffer.addr);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGISwapChain::ResizeBuffers': {
				// (this, BufferCount, Width, Height, NewFormat, SwapChainFlags)
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const w = readArg(cpu, 2) >>> 0;
				const h = readArg(cpu, 3) >>> 0;
				if (sc && w > 0 && h > 0) {
					sc.width = w;
					sc.height = h;
					sc.backBuffer.width = w;
					sc.backBuffer.height = h;
					sc.backBuffer.pitch = w * 4;
					sc.backBuffer.rgba = new Uint8Array(w * h * 4);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			default:
				if (
					fn.startsWith('IDXGIFactory::') ||
					fn.startsWith('IDXGIAdapter::') ||
					fn.startsWith('IDXGISwapChain::')
				) {
					returnStdcall(cpu, S_OK, 2);
					return true;
				}
				return false;
		}
	}

	private dispatchD3D11(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'D3D11CreateDevice': {
				// (pAdapter, DriverType, Software, Flags, pFeatureLevels, FeatureLevels,
				//  SDKVersion, ppDevice, pFeatureLevel, ppImmediateContext) -> 10 args
				const ppDevice = readArg(cpu, 7);
				const pFeatureLevel = readArg(cpu, 8);
				const ppContext = readArg(cpu, 9);
				const { dev, ctx } = this.createD3D11DeviceAndContext(mem);
				if (ppDevice !== 0) mem.writeU32(ppDevice, dev.addr);
				if (pFeatureLevel !== 0) mem.writeU32(pFeatureLevel, D3D_FEATURE_LEVEL_11_0);
				if (ppContext !== 0) mem.writeU32(ppContext, ctx.addr);
				returnStdcall(cpu, S_OK, 10);
				return true;
			}
			case 'D3D11CreateDeviceAndSwapChain': {
				// (pAdapter, DriverType, Software, Flags, pFeatureLevels, FeatureLevels,
				//  SDKVersion, pSwapChainDesc, ppSwapChain, ppDevice, pFeatureLevel, ppImmediateContext) -> 12 args
				const pScDesc = readArg(cpu, 7);
				const ppSwapChain = readArg(cpu, 8);
				const ppDevice = readArg(cpu, 9);
				const pFeatureLevel = readArg(cpu, 10);
				const ppContext = readArg(cpu, 11);
				const sc = this.createDxgiSwapChain(mem, pScDesc);
				const { dev, ctx } = this.createD3D11DeviceAndContext(mem);
				ctx.viewportW = sc.width;
				ctx.viewportH = sc.height;
				ctx.depth = new Float32Array(sc.width * sc.height);
				ctx.depth.fill(1.0);
				if (ppSwapChain !== 0) mem.writeU32(ppSwapChain, sc.addr);
				if (ppDevice !== 0) mem.writeU32(ppDevice, dev.addr);
				if (pFeatureLevel !== 0) mem.writeU32(pFeatureLevel, D3D_FEATURE_LEVEL_11_0);
				if (ppContext !== 0) mem.writeU32(ppContext, ctx.addr);
				returnStdcall(cpu, S_OK, 12);
				return true;
			}

			// ----- ID3D11Device -----
			case 'ID3D11Device::CreateBuffer': {
				// (this, pDesc, pInitialData, ppBuffer)
				const pDesc = readArg(cpu, 1);
				const pInit = readArg(cpu, 2);
				const ppBuf = readArg(cpu, 3);
				const byteWidth = pDesc !== 0 ? Math.max(4, mem.readU32(pDesc)) : 64;
				const bindFlags = pDesc !== 0 ? mem.readU32(pDesc + 8) : 0;
				const vt = this.ensureD3D11Vtables(mem);
				const bufAddr = this.allocComObject(mem, vt.resource);
				const guestAddr = mem.heapAlloc(byteWidth, true);
				if (pInit !== 0) {
					const pSysMem = mem.readU32(pInit);
					if (pSysMem !== 0) {
						mem.writeBytes(guestAddr, mem.readBytes(pSysMem, byteWidth));
					}
				}
				this.d3d11Buffers.set(bufAddr, {
					addr: bufAddr,
					refCount: 1,
					byteWidth,
					bindFlags,
					guestAddr,
				});
				if (ppBuf !== 0) mem.writeU32(ppBuf, bufAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateTexture2D': {
				// (this, pDesc, pInitialData, ppTexture2D)
				const pDesc = readArg(cpu, 1);
				const pInit = readArg(cpu, 2);
				const ppTex = readArg(cpu, 3);
				const w = pDesc !== 0 ? mem.readU32(pDesc) || 64 : 64;
				const h = pDesc !== 0 ? mem.readU32(pDesc + 4) || 64 : 64;
				const fmt = pDesc !== 0 ? mem.readU32(pDesc + 16) : 28;
				const tex = this.createD3D11Texture2D(mem, w, h, fmt);
				if (pInit !== 0) {
					const pSysMem = mem.readU32(pInit);
					if (pSysMem !== 0) {
						tex.rgba.set(mem.readBytes(pSysMem, tex.rgba.length));
					}
				}
				if (ppTex !== 0) mem.writeU32(ppTex, tex.addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateRenderTargetView': {
				// (this, pResource, pDesc, ppRTView)
				const resAddr = readArg(cpu, 1);
				const ppRtv = readArg(cpu, 3);
				const vt = this.ensureD3D11Vtables(mem);
				const rtvAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Rtvs.set(rtvAddr, { addr: rtvAddr, refCount: 1, resourceAddr: resAddr });
				if (ppRtv !== 0) mem.writeU32(ppRtv, rtvAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateShaderResourceView': {
				const ppSrv = readArg(cpu, 3);
				const vt = this.ensureD3D11Vtables(mem);
				const srvAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(srvAddr, { addr: srvAddr, refCount: 1, kind: 'srv' });
				if (ppSrv !== 0) mem.writeU32(ppSrv, srvAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateVertexShader': {
				const ppVs = readArg(cpu, 4);
				const vt = this.ensureD3D11Vtables(mem);
				const vsAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(vsAddr, { addr: vsAddr, refCount: 1, kind: 'vs' });
				if (ppVs !== 0) mem.writeU32(ppVs, vsAddr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'ID3D11Device::CreatePixelShader': {
				const ppPs = readArg(cpu, 4);
				const vt = this.ensureD3D11Vtables(mem);
				const psAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(psAddr, { addr: psAddr, refCount: 1, kind: 'ps' });
				if (ppPs !== 0) mem.writeU32(ppPs, psAddr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'ID3D11Device::CreateInputLayout': {
				const ppIl = readArg(cpu, 5);
				const vt = this.ensureD3D11Vtables(mem);
				const ilAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(ilAddr, { addr: ilAddr, refCount: 1, kind: 'il' });
				if (ppIl !== 0) mem.writeU32(ppIl, ilAddr);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'ID3D11Device::GetFeatureLevel': {
				returnStdcall(cpu, D3D_FEATURE_LEVEL_11_0, 1);
				return true;
			}
			case 'ID3D11Device::GetImmediateContext': {
				const dev = this.d3d11Devices.get(readArg(cpu, 0));
				const ppCtx = readArg(cpu, 1);
				if (dev && ppCtx !== 0) mem.writeU32(ppCtx, dev.contextAddr);
				returnStdcall(cpu, 0, 2);
				return true;
			}

			// ----- ID3D11DeviceContext -----
			case 'ID3D11DeviceContext::ClearRenderTargetView': {
				// (this, pRenderTargetView, ColorRGBA)
				const rtvAddr = readArg(cpu, 1);
				const colorPtr = readArg(cpu, 2);
				const rtv = this.d3d11Rtvs.get(rtvAddr);
				const tex = rtv ? this.d3d11Textures.get(rtv.resourceAddr) : undefined;
				if (tex && colorPtr !== 0) {
					const r = clampByte(Math.round(clamp01(mem.readF32(colorPtr)) * 255));
					const g = clampByte(Math.round(clamp01(mem.readF32(colorPtr + 4)) * 255));
					const b = clampByte(Math.round(clamp01(mem.readF32(colorPtr + 8)) * 255));
					const a = clampByte(Math.round(clamp01(mem.readF32(colorPtr + 12)) * 255));
					const buf = tex.rgba;
					for (let i = 0; i < buf.length; i += 4) {
						buf[i] = r;
						buf[i + 1] = g;
						buf[i + 2] = b;
						buf[i + 3] = a;
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::OMSetRenderTargets': {
				// (this, NumViews, ppRenderTargetViews, pDepthStencilView)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 1) >>> 0;
				const ppRtvs = readArg(cpu, 2);
				if (ctx) {
					ctx.rtvAddrs = [];
					if (ppRtvs !== 0) {
						for (let i = 0; i < num; i++) {
							ctx.rtvAddrs.push(mem.readU32(ppRtvs + i * 4));
						}
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::RSSetViewports': {
				// (this, NumViewports, pViewports)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 1) >>> 0;
				const pVp = readArg(cpu, 2);
				if (ctx && num > 0 && pVp !== 0) {
					ctx.viewportX = mem.readF32(pVp);
					ctx.viewportY = mem.readF32(pVp + 4);
					ctx.viewportW = mem.readF32(pVp + 8) || this.defaultWidth;
					ctx.viewportH = mem.readF32(pVp + 12) || this.defaultHeight;
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::IASetVertexBuffers': {
				// (this, StartSlot, NumBuffers, ppVertexBuffers, pStrides, pOffsets)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 2) >>> 0;
				const ppVb = readArg(cpu, 3);
				const pStrides = readArg(cpu, 4);
				const pOffsets = readArg(cpu, 5);
				if (ctx && num > 0 && ppVb !== 0) {
					ctx.vbAddr = mem.readU32(ppVb);
					ctx.vbStride = pStrides !== 0 ? mem.readU32(pStrides) : 0;
					ctx.vbOffset = pOffsets !== 0 ? mem.readU32(pOffsets) : 0;
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'ID3D11DeviceContext::IASetPrimitiveTopology': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.topology = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID3D11DeviceContext::IASetInputLayout': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.ilAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID3D11DeviceContext::VSSetShader': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.vsAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::PSSetShader': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.psAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::Draw': {
				// (this, VertexCount, StartVertexLocation)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const vertCount = readArg(cpu, 1) >>> 0;
				const startVert = readArg(cpu, 2) >>> 0;
				if (ctx && ctx.rtvAddrs.length > 0 && ctx.vbAddr !== 0 && ctx.vbStride >= 12) {
					const rtv = this.d3d11Rtvs.get(ctx.rtvAddrs[0]);
					const tex = rtv ? this.d3d11Textures.get(rtv.resourceAddr) : undefined;
					const vb = this.d3d11Buffers.get(ctx.vbAddr);
					if (tex && vb) {
						const target: RasterTarget = {
							width: tex.width,
							height: tex.height,
							rgba: tex.rgba,
							depth: ctx.depth.length === tex.width * tex.height
								? ctx.depth
								: (ctx.depth = new Float32Array(tex.width * tex.height).fill(1.0)),
							viewportX: ctx.viewportX,
							viewportY: ctx.viewportY,
							viewportW: ctx.viewportW || tex.width,
							viewportH: ctx.viewportH || tex.height,
							scissorEnabled: false,
							scissorX: 0,
							scissorY: 0,
							scissorW: tex.width,
							scissorH: tex.height,
							depthTest: false,
							depthMask: false,
							depthFunc: GL_LESS,
							blendEnabled: false,
							blendSrc: GL_ONE,
							blendDst: GL_ZERO,
							cullEnabled: false,
							cullMode: GL_BACK,
							frontFace: GL_CW,
							texture: null,
						};
						const verts: ScreenVertex[] = [];
						for (let i = 0; i < vertCount; i++) {
							const off = (vb.guestAddr + ctx.vbOffset + (startVert + i) * ctx.vbStride) >>> 0;
							const x = mem.readF32(off);
							const y = mem.readF32(off + 4);
							const z = mem.readF32(off + 8);
							let r = 1;
							let g = 1;
							let b = 1;
							let a = 1;
							if (ctx.vbStride >= 28) {
								r = clamp01(mem.readF32(off + 12));
								g = clamp01(mem.readF32(off + 16));
								b = clamp01(mem.readF32(off + 20));
								a = clamp01(mem.readF32(off + 24));
							}
							const sx = target.viewportX + (x * 0.5 + 0.5) * target.viewportW;
							const sy = target.viewportY + (0.5 - y * 0.5) * target.viewportH;
							verts.push({ sx, sy, z: clamp01(z), invW: 1, r, g, b, a, u: 0, v: 0 });
						}
						if (ctx.topology === D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP) {
							for (let i = 0; i + 2 < verts.length; i++) {
								rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
							}
						} else {
							for (let i = 0; i + 2 < verts.length; i += 3) {
								rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
							}
						}
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::Map': {
				// (this, pResource, Subresource, MapType, MapFlags, pMappedResource)
				const resAddr = readArg(cpu, 1);
				const pMapped = readArg(cpu, 5);
				const buf = this.d3d11Buffers.get(resAddr);
				const tex = this.d3d11Textures.get(resAddr);
				if (pMapped !== 0) {
					if (buf) {
						mem.writeU32(pMapped, buf.guestAddr);
						mem.writeU32(pMapped + 4, buf.byteWidth);
						mem.writeU32(pMapped + 8, buf.byteWidth);
					} else if (tex) {
						if (tex.guestAddr === 0) {
							tex.guestAddr = mem.heapAlloc(tex.rgba.length, true);
						}
						mem.writeBytes(tex.guestAddr, tex.rgba);
						mem.writeU32(pMapped, tex.guestAddr);
						mem.writeU32(pMapped + 4, tex.pitch);
						mem.writeU32(pMapped + 8, tex.rgba.length);
					}
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'ID3D11DeviceContext::Unmap': {
				// (this, pResource, Subresource)
				const resAddr = readArg(cpu, 1);
				const tex = this.d3d11Textures.get(resAddr);
				if (tex && tex.guestAddr !== 0) {
					tex.rgba.set(mem.readBytes(tex.guestAddr, tex.rgba.length));
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::Flush': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			default: {
				if (
					fn.startsWith('ID3D11Device::') ||
					fn.startsWith('ID3D11DeviceContext::') ||
					fn.startsWith('ID3D11Resource::')
				) {
					const method = fn.slice(fn.indexOf('::') + 2);
					if (method === 'QueryInterface') {
						const self = readArg(cpu, 0);
						const ppv = readArg(cpu, 2);
						if (ppv !== 0) mem.writeU32(ppv, self);
						returnStdcall(cpu, S_OK, 3);
						return true;
					}
					if (method === 'AddRef') {
						returnStdcall(cpu, 2, 1);
						return true;
					}
					if (method === 'Release') {
						returnStdcall(cpu, 0, 1);
						return true;
					}
					returnStdcall(cpu, S_OK, 1);
					return true;
				}
				return false;
			}
		}
	}

	// =======================================================================
	// 4. dinput8.dll & xinput1_3.dll / xinput1_4.dll / xinput9_1_0.dll
	// =======================================================================
	private ensureDInput8Vtables(mem: GuestMemory): {
		di8: number;
		dev8: number;
	} {
		const di8Methods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateDevice',
			'EnumDevices',
			'GetDeviceStatus',
			'RunControlPanel',
			'Initialize',
			'FindDevice',
			'EnumDevicesBySemantics',
			'ConfigureDevices',
		];
		const dev8Methods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetCapabilities',
			'EnumObjects',
			'GetProperty',
			'SetProperty',
			'Acquire',
			'Unacquire',
			'GetDeviceState',
			'GetDeviceData',
			'SetDataFormat',
			'SetEventNotification',
			'SetCooperativeLevel',
			'GetObjectInfo',
			'GetDeviceInfo',
			'RunControlPanel',
			'Initialize',
			'CreateEffect',
			'EnumEffects',
			'GetEffectInfo',
			'GetForceFeedbackState',
			'SendForceFeedbackCommand',
			'EnumCreatedEffectObjects',
			'Escape',
			'Poll',
			'SendDeviceData',
			'EnumEffectsInFile',
			'WriteEffectToFile',
			'BuildActionMap',
			'SetActionMap',
			'GetImageInfo',
		];
		return {
			di8: this.registerComVtable(mem, 'dinput8.dll', 'IDirectInput8', di8Methods),
			dev8: this.registerComVtable(mem, 'dinput8.dll', 'IDirectInputDevice8', dev8Methods),
		};
	}

	private dispatchDInput8(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DirectInput8Create': {
				// (hinst, dwVersion, riidltf, ppvOut, punkOuter)
				const ppvOut = readArg(cpu, 3);
				const vt = this.ensureDInput8Vtables(mem);
				const addr = this.allocComObject(mem, vt.di8);
				this.dinputObjects.set(addr, { addr, refCount: 1 });
				if (ppvOut !== 0) mem.writeU32(ppvOut, addr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDirectInput8::QueryInterface':
			case 'IDirectInputDevice8::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirectInput8::AddRef':
			case 'IDirectInputDevice8::AddRef': {
				returnStdcall(cpu, 2, 1);
				return true;
			}
			case 'IDirectInput8::Release':
			case 'IDirectInputDevice8::Release': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDirectInput8::CreateDevice': {
				// (this, rguid, lplpDirectInputDevice, pUnkOuter)
				const rguid = readArg(cpu, 1);
				const ppDev = readArg(cpu, 2);
				const data1 = rguid !== 0 ? mem.readU32(rguid) >>> 0 : GUID_SYSKEYBOARD_DATA1;
				const kind: 'keyboard' | 'mouse' = data1 === GUID_SYSMOUSE_DATA1 ? 'mouse' : 'keyboard';
				const vt = this.ensureDInput8Vtables(mem);
				const devAddr = this.allocComObject(mem, vt.dev8);
				this.dinputDevices.set(devAddr, {
					addr: devAddr,
					refCount: 1,
					kind,
					acquired: false,
					coopHwnd: 0,
					coopFlags: 0,
					dataFormatSize: kind === 'keyboard' ? 256 : 16,
				});
				if (ppDev !== 0) mem.writeU32(ppDev, devAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDirectInputDevice8::SetDataFormat': {
				// (this, lpdf)
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				const lpdf = readArg(cpu, 1);
				if (dev && lpdf !== 0) {
					const dwDataSize = mem.readU32(lpdf + 12);
					if (dwDataSize > 0) dev.dataFormatSize = dwDataSize;
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDirectInputDevice8::SetCooperativeLevel': {
				// (this, hwnd, dwFlags)
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				if (dev) {
					dev.coopHwnd = readArg(cpu, 1);
					dev.coopFlags = readArg(cpu, 2);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirectInputDevice8::Acquire': {
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				if (dev) dev.acquired = true;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirectInputDevice8::Unacquire': {
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				if (dev) dev.acquired = false;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirectInputDevice8::Poll': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'IDirectInputDevice8::GetDeviceState': {
				// (this, cbData, lpvData)
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				const cbData = readArg(cpu, 1) >>> 0;
				const lpvData = readArg(cpu, 2);
				if (!dev || lpvData === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				if (dev.kind === 'keyboard' || cbData === 256) {
					const len = Math.min(256, cbData);
					mem.writeBytes(lpvData, this.keyState.subarray(0, len));
				} else {
					// DIMOUSESTATE (16 bytes) or DIMOUSESTATE2 (20 bytes)
					mem.zero(lpvData, cbData);
					if (cbData >= 16) {
						mem.writeU32(lpvData, this.mouseDx >>> 0);
						mem.writeU32(lpvData + 4, this.mouseDy >>> 0);
						mem.writeU32(lpvData + 8, this.mouseDz >>> 0);
						const btnCount = Math.min(8, cbData - 12);
						for (let b = 0; b < btnCount; b++) {
							mem.writeU8(lpvData + 12 + b, (this.mouseButtons & (1 << b)) !== 0 ? 0x80 : 0x00);
						}
						this.mouseDx = 0;
						this.mouseDy = 0;
						this.mouseDz = 0;
					}
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDirectInputDevice8::GetDeviceData': {
				// (this, cbObjectData, rgdod, pdwInOut, dwFlags)
				const dev = this.dinputDevices.get(readArg(cpu, 0));
				const cbObj = readArg(cpu, 1) >>> 0;
				const rgdod = readArg(cpu, 2);
				const pdwInOut = readArg(cpu, 3);
				const dwFlags = readArg(cpu, 4) >>> 0;
				const peek = (dwFlags & 1) !== 0;
				if (!dev || pdwInOut === 0) {
					returnStdcall(cpu, E_INVALIDARG, 5);
					return true;
				}
				const queue = dev.kind === 'keyboard' ? this.diKeyEvents : this.diMouseEvents;
				const requested = mem.readU32(pdwInOut);
				const count = Math.min(requested, queue.length);
				const stride = Math.max(16, cbObj);
				for (let i = 0; i < count; i++) {
					const ev = queue[i];
					if (rgdod !== 0) {
						const base = (rgdod + i * stride) >>> 0;
						mem.writeU32(base, ev.ofs);
						mem.writeU32(base + 4, ev.data >>> 0);
						mem.writeU32(base + 8, ev.timestamp);
						mem.writeU32(base + 12, ev.seq);
						if (stride >= 20) mem.writeU32(base + 16, 0);
					}
				}
				if (!peek && count > 0) {
					queue.splice(0, count);
				}
				mem.writeU32(pdwInOut, count);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			default:
				if (fn.startsWith('IDirectInput8::') || fn.startsWith('IDirectInputDevice8::')) {
					returnStdcall(cpu, S_OK, 2);
					return true;
				}
				return false;
		}
	}

	private dispatchXInput(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'XInputGetState': {
				// (dwUserIndex, pState)
				const userIndex = readArg(cpu, 0) >>> 0;
				const pState = readArg(cpu, 1);
				const pad = this.gamepads[userIndex];
				if (!pad || !pad.connected) {
					returnStdcall(cpu, ERROR_DEVICE_NOT_CONNECTED, 2);
					return true;
				}
				if (pState !== 0) {
					mem.writeU32(pState, this.xinputPacket);
					if (this.xinputEnabled) {
						mem.writeU16(pState + 4, pad.buttons & 0xffff);
						mem.writeU8(pState + 6, pad.leftTrigger & 0xff);
						mem.writeU8(pState + 7, pad.rightTrigger & 0xff);
						mem.writeU16(pState + 8, pad.thumbLX & 0xffff);
						mem.writeU16(pState + 10, pad.thumbLY & 0xffff);
						mem.writeU16(pState + 12, pad.thumbRX & 0xffff);
						mem.writeU16(pState + 14, pad.thumbRY & 0xffff);
					} else {
						mem.zero(pState + 4, 12);
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'XInputSetState': {
				// (dwUserIndex, pVibration)
				const userIndex = readArg(cpu, 0) >>> 0;
				const pVib = readArg(cpu, 1);
				const pad = this.gamepads[userIndex];
				if (!pad || !pad.connected) {
					returnStdcall(cpu, ERROR_DEVICE_NOT_CONNECTED, 2);
					return true;
				}
				if (pVib !== 0) {
					pad.leftMotorSpeed = mem.readU16(pVib);
					pad.rightMotorSpeed = mem.readU16(pVib + 2);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'XInputGetCapabilities': {
				// (dwUserIndex, dwFlags, pCapabilities)
				const userIndex = readArg(cpu, 0) >>> 0;
				const pCaps = readArg(cpu, 2);
				const pad = this.gamepads[userIndex];
				if (!pad || !pad.connected) {
					returnStdcall(cpu, ERROR_DEVICE_NOT_CONNECTED, 3);
					return true;
				}
				if (pCaps !== 0) {
					mem.zero(pCaps, 20);
					mem.writeU8(pCaps, 1); // XINPUT_DEVTYPE_GAMEPAD
					mem.writeU8(pCaps + 1, 1); // XINPUT_DEVSUBTYPE_GAMEPAD
					mem.writeU16(pCaps + 2, 0);
					mem.writeU16(pCaps + 4, 0xf3ff); // Supported buttons
					mem.writeU8(pCaps + 6, 0xff);
					mem.writeU8(pCaps + 7, 0xff);
					mem.writeU16(pCaps + 16, 0xffff);
					mem.writeU16(pCaps + 18, 0xffff);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'XInputEnable': {
				this.xinputEnabled = readArg(cpu, 0) !== 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			default:
				return false;
		}
	}
}

function GL_LESSEQUAL_OR_LESS(d3dCmpFunc: number | undefined): number {
	// D3DCMP_NEVER=1..D3DCMP_ALWAYS=8 maps cleanly to GL_NEVER=0x200..GL_ALWAYS=0x207
	if (d3dCmpFunc !== undefined && d3dCmpFunc >= 1 && d3dCmpFunc <= 8) {
		return GL_NEVER + (d3dCmpFunc - 1);
	}
	return GL_LEQUAL;
}
