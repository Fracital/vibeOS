// Modular Proton/DXVK-inspired Win32 3D/2D graphics and game-input HLE engine.
// Implements:
//   1. opengl32.dll & glu32.dll (WGL + fixed-function OpenGL software rasterizer)
//   2. d3d9.dll & d3d8.dll (DXVK-style Direct3D 8/9 COM vtables + software rasterizer)
//   3. dxgi.dll & d3d11.dll (DXVK-style DXGI + Direct3D 11 COM vtables)
//   4. dinput8.dll & xinput1_3.dll / xinput1_4.dll / xinput9_1_0.dll (game input)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import type { HleImportRegistry } from './peLoader';
import {
	wasmD2dBlendPixel,
	wasmD2dDrawLine,
	wasmD2dFillRect,
	wasmDecodeBmpToRgba,
	wasmMat4Frustum,
	wasmMat4Identity,
	wasmMat4LookAt,
	wasmMat4Multiply,
	wasmMat4Ortho,
	wasmMat4Rotate,
	wasmMat4Scale,
	wasmMat4TransformVec4,
	wasmMat4Translate,
	wasmRasterizeLineScreen,
	wasmRasterizeTriangleScreen,
} from './winGraphicsWasm';
import {
	WebGL2OpenGLBridge,
	type WglBridgeStateSnapshot,
	type WglBufferSnapshot,
	type WglContextSnapshot,
	type WglFramebufferSnapshot,
	type WglProgramSnapshot,
	type WglRenderbufferSnapshot,
	type WglSamplerSnapshot,
	type WglShaderSnapshot,
	type WglStateSnapshot,
	type WglTextureSnapshot,
} from './webgl2Bridge';

export type {
	WglBridgeStateSnapshot,
	WglBufferSnapshot,
	WglContextSnapshot,
	WglFramebufferSnapshot,
	WglProgramSnapshot,
	WglRenderbufferSnapshot,
	WglSamplerSnapshot,
	WglShaderSnapshot,
	WglStateSnapshot,
	WglTextureSnapshot,
};

function cloneWglExtendedBridgeState(src: WglBridgeStateSnapshot): Pick<
	WglBridgeStateSnapshot,
	'framebuffers' | 'renderbuffers' | 'textures' | 'buffers' | 'samplers'
> {
	const out: Pick<
		WglBridgeStateSnapshot,
		'framebuffers' | 'renderbuffers' | 'textures' | 'buffers' | 'samplers'
	> = {};
	if (src.framebuffers !== undefined) {
		out.framebuffers = src.framebuffers.map((f) => ({
			id: f.id >>> 0,
			attachments: (f.attachments ?? []).map((a) => ({
				attachment: a.attachment >>> 0,
				kind: a.kind,
				target: a.target >>> 0,
				objectId: a.objectId >>> 0,
				...(a.level !== undefined ? { level: a.level | 0 } : {}),
				...(a.layer !== undefined ? { layer: a.layer | 0 } : {}),
			})),
			...(f.drawBuffers !== undefined ? { drawBuffers: f.drawBuffers.map((b) => b >>> 0) } : {}),
		}));
	}
	if (src.renderbuffers !== undefined) {
		out.renderbuffers = src.renderbuffers.map((r) => ({
			id: r.id >>> 0,
			target: (r.target ?? 0) >>> 0,
			internalFormat: (r.internalFormat ?? 0) >>> 0,
			width: r.width | 0,
			height: r.height | 0,
			samples: r.samples | 0,
		}));
	}
	if (src.textures !== undefined) {
		out.textures = src.textures.map((t) => ({
			id: t.id >>> 0,
			target: (t.target ?? 0) >>> 0,
			internalFormat: (t.internalFormat ?? 0) >>> 0,
			width: t.width | 0,
			height: t.height | 0,
			...(t.depth !== undefined ? { depth: t.depth | 0 } : {}),
			levels: t.levels | 0,
			...(t.storage !== undefined ? { storage: t.storage } : {}),
			params: (t.params ?? []).map((p) => ({
				pname: p.pname >>> 0,
				value: p.value,
				...(p.isFloat ? { isFloat: true } : {}),
			})),
		}));
	}
	if (src.buffers !== undefined) {
		out.buffers = src.buffers.map((b) => ({
			id: b.id >>> 0,
			target: (b.target ?? 0) >>> 0,
			size: b.size | 0,
			...(b.shadow !== undefined
				? {
					shadow: b.shadow instanceof Uint8Array
						? Array.from(b.shadow)
						: Array.isArray(b.shadow)
							? [...b.shadow]
							: undefined,
				}
				: {}),
		}));
	}
	if (src.samplers !== undefined) {
		out.samplers = src.samplers.map((s) => ({
			id: s.id >>> 0,
			params: (s.params ?? []).map((p) => ({
				pname: p.pname >>> 0,
				value: p.value,
				...(p.isFloat ? { isFloat: true } : {}),
			})),
		}));
	}
	return out;
}

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

export interface PresentedFrame {
	rgba: Uint8Array;
	width: number;
	height: number;
	hwnd: number;
	api: 'opengl' | 'd3d9' | 'd3d8' | 'd3d11' | 'd2d1';
}

export interface Win32GraphicsOptions {
	defaultWidth?: number;
	defaultHeight?: number;
	onPresent?: (frame: PresentedFrame) => void;
	getWindowSize?: (hwnd: number) => { width: number; height: number } | null;
	readFileBytes?: (path: string) => Uint8Array | null;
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

function f32ToU32(val: number): number {
	scratchF32[0] = val;
	return scratchF32U32[0] >>> 0;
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
export function mat4Identity(): Float32Array {
	const w = wasmMat4Identity();
	if (w) return w;
	const m = new Float32Array(16);
	m[0] = 1;
	m[5] = 1;
	m[10] = 1;
	m[15] = 1;
	return m;
}

export function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
	const w = wasmMat4Multiply(a, b);
	if (w) return w;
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

export function mat4TransformVec4(
	m: Float32Array,
	x: number,
	y: number,
	z: number,
	w: number,
): [number, number, number, number] {
	const wr = wasmMat4TransformVec4(m, x, y, z, w);
	if (wr) return wr;
	return [
		m[0] * x + m[4] * y + m[8] * z + m[12] * w,
		m[1] * x + m[5] * y + m[9] * z + m[13] * w,
		m[2] * x + m[6] * y + m[10] * z + m[14] * w,
		m[3] * x + m[7] * y + m[11] * z + m[15] * w,
	];
}

export function mat4Ortho(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array {
	const w = wasmMat4Ortho(left, right, bottom, top, zNear, zFar);
	if (w) return w;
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

export function mat4Frustum(
	left: number,
	right: number,
	bottom: number,
	top: number,
	zNear: number,
	zFar: number,
): Float32Array {
	const w = wasmMat4Frustum(left, right, bottom, top, zNear, zFar);
	if (w) return w;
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

export function mat4Translate(x: number, y: number, z: number): Float32Array {
	const w = wasmMat4Translate(x, y, z);
	if (w) return w;
	const m = mat4Identity();
	m[12] = x;
	m[13] = y;
	m[14] = z;
	return m;
}

export function mat4Scale(x: number, y: number, z: number): Float32Array {
	const w = wasmMat4Scale(x, y, z);
	if (w) return w;
	const m = mat4Identity();
	m[0] = x;
	m[5] = y;
	m[10] = z;
	return m;
}

export function mat4Rotate(angleDeg: number, x: number, y: number, z: number): Float32Array {
	const w = wasmMat4Rotate(angleDeg, x, y, z);
	if (w) return w;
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

export function mat4LookAt(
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
	const w = wasmMat4LookAt(eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ);
	if (w) return w;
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

export interface ScreenVertex {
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

export interface SoftwareTexture {
	width: number;
	height: number;
	data: Uint8Array;
	minFilter: number;
	magFilter: number;
	wrapS: number;
	wrapT: number;
}

export interface RasterTarget {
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
	if (
		tex.width <= 0 ||
		tex.height <= 0 ||
		tex.data.length < tex.width * tex.height * 4 ||
		!Number.isFinite(u) ||
		!Number.isFinite(v)
	) {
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

export function rasterizeTriangleScreen(
	target: RasterTarget,
	v0: ScreenVertex,
	v1: ScreenVertex,
	v2: ScreenVertex,
): void {
	if (
		target.width <= 0 ||
		target.height <= 0 ||
		target.rgba.length < target.width * target.height * 4 ||
		(target.depthTest && target.depth.length < target.width * target.height)
	) {
		return;
	}
	if (
		!Number.isFinite(v0.sx) ||
		!Number.isFinite(v0.sy) ||
		!Number.isFinite(v1.sx) ||
		!Number.isFinite(v1.sy) ||
		!Number.isFinite(v2.sx) ||
		!Number.isFinite(v2.sy)
	) {
		return;
	}
	let area = edgeFn(v0.sx, v0.sy, v1.sx, v1.sy, v2.sx, v2.sy);
	if (!Number.isFinite(area) || Math.abs(area) < 1e-6) return;
	if (wasmRasterizeTriangleScreen(target, v0, v1, v2)) return;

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

export function rasterizeLineScreen(target: RasterTarget, v0: ScreenVertex, v1: ScreenVertex): void {
	if (wasmRasterizeLineScreen(target, v0, v1)) return;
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
	nextGlObjectId: number;
	sharedGroupId: number;
	vaos: Set<number>;
	boundVao: number;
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
	webgl2?: WebGL2OpenGLBridge;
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

interface D3D11InputElement {
	semantic: string;
	semanticIndex: number;
	format: number;
	inputSlot: number;
	alignedByteOffset: number;
}

interface D3D11GenericObj {
	addr: number;
	refCount: number;
	kind: 'srv' | 'vs' | 'ps' | 'il' | 'blend' | 'depth' | 'raster' | 'sampler';
	resourceAddr?: number;
	bytecode?: Uint8Array;
	elements?: D3D11InputElement[];
	blendEnabled?: boolean;
	depthTest?: boolean;
	depthMask?: boolean;
	cullEnabled?: boolean;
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
	scissorX: number;
	scissorY: number;
	scissorW: number;
	scissorH: number;
	scissorEnabled: boolean;
	topology: number;
	vbAddr: number;
	vbStride: number;
	vbOffset: number;
	ibAddr: number;
	ibFormat: number;
	ibOffset: number;
	vsAddr: number;
	psAddr: number;
	ilAddr: number;
	vsConstantBuffers: number[];
	psConstantBuffers: number[];
	psSrvs: number[];
	blendStateAddr: number;
	depthStencilStateAddr: number;
	rasterizerStateAddr: number;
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
// WIC (windowscodecs.dll), Direct2D (d2d1.dll), and DirectWrite (dwrite.dll)
// ---------------------------------------------------------------------------
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const WINCODEC_ERR_BADIMAGE = 0x8898_2f60;

interface WicStreamObj {
	addr: number;
	refCount: number;
	bytes: Uint8Array;
	pos: number;
}

interface WicBitmapSourceObj {
	addr: number;
	refCount: number;
	width: number;
	height: number;
	rgba: Uint8Array;
	pixelFormat: 'rgba' | 'bgra';
}

interface WicDecoderObj {
	addr: number;
	refCount: number;
	width: number;
	height: number;
	rgba: Uint8Array;
	containerFormat: 'png' | 'bmp' | 'jpeg';
	frameAddr: number;
}

interface D2D1RenderTargetObj {
	addr: number;
	refCount: number;
	factoryAddr: number;
	hwnd: number;
	width: number;
	height: number;
	rgba: Uint8Array;
	inDraw: boolean;
	dpiX: number;
	dpiY: number;
}

interface D2D1BrushObj {
	addr: number;
	refCount: number;
	factoryAddr: number;
	r: number;
	g: number;
	b: number;
	a: number;
	opacity: number;
}

interface D2D1BitmapObj {
	addr: number;
	refCount: number;
	factoryAddr: number;
	width: number;
	height: number;
	rgba: Uint8Array;
}

interface DWriteBitmapRenderTargetObj {
	addr: number;
	refCount: number;
	hdc: number;
	width: number;
	height: number;
	pixelsPerDip: number;
	transform: Float32Array;
	rgba: Uint8Array;
}

interface DWriteFontObj {
	addr: number;
	refCount: number;
	logFont: Uint8Array;
	faceName: string;
	weight: number;
	italic: boolean;
}

interface DWriteTextFormatObj {
	addr: number;
	refCount: number;
	fontFamily: string;
	fontSize: number;
	fontWeight: number;
}

interface DWriteTextLayoutObj {
	addr: number;
	refCount: number;
	text: string;
	fontSize: number;
	maxWidth: number;
	maxHeight: number;
}

// WIC pixel format GUIDs (first DWORD data1 is sufficient to distinguish 32bpp RGBA vs BGRA)
const WIC_GUID_32BPP_BGRA_BYTES = new Uint8Array([
	0x24, 0xc3, 0xdd, 0x6f, 0x03, 0x4e, 0xfe, 0x4b, 0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x0f,
]);
const WIC_GUID_32BPP_RGBA_BYTES = new Uint8Array([
	0x2d, 0xad, 0xc7, 0xf5, 0x8d, 0x6a, 0xdd, 0x43, 0xa7, 0xa8, 0xa2, 0x99, 0x35, 0x26, 0x1a, 0xe9,
]);

function detectWicPixelFormat(mem: GuestMemory, guidPtr: number): 'rgba' | 'bgra' {
	if (!guidPtr) return 'rgba';
	const d1 = mem.readU32(guidPtr) >>> 0;
	// GUID_WICPixelFormat32bppBGRA (0x6fddc324) or 32bppPBGRA (0x6fddc324)
	if (d1 === 0x6fdd_c324) return 'bgra';
	return 'rgba';
}

// Compact RFC 1951 raw DEFLATE decompressor for pure-TS PNG decoding
function inflateRawDeflate(src: Uint8Array): Uint8Array | null {
	let bitPos = 0;
	const totalBits = src.length * 8;
	const out: number[] = [];

	const readBits = (n: number): number => {
		let val = 0;
		for (let i = 0; i < n; i++) {
			if (bitPos >= totalBits) return -1;
			const byteIdx = bitPos >> 3;
			const bitIdx = bitPos & 7;
			val |= ((src[byteIdx] >> bitIdx) & 1) << i;
			bitPos++;
		}
		return val;
	};

	const buildHuffman = (lengths: number[]): { counts: number[]; symbols: number[]; maxLen: number } => {
		let maxLen = 0;
		for (const l of lengths) if (l > maxLen) maxLen = l;
		const counts = new Array<number>(maxLen + 1).fill(0);
		for (const l of lengths) if (l > 0) counts[l]++;
		const offsets = new Array<number>(maxLen + 1).fill(0);
		for (let i = 1; i <= maxLen; i++) offsets[i] = offsets[i - 1] + counts[i - 1];
		const symbols = new Array<number>(lengths.length).fill(0);
		for (let sym = 0; sym < lengths.length; sym++) {
			const l = lengths[sym];
			if (l > 0) symbols[offsets[l]++] = sym;
		}
		return { counts, symbols, maxLen };
	};

	const decodeSymbol = (tree: { counts: number[]; symbols: number[]; maxLen: number }): number => {
		let code = 0;
		let first = 0;
		let index = 0;
		for (let len = 1; len <= tree.maxLen; len++) {
			const bit = readBits(1);
			if (bit < 0) return -1;
			code |= bit;
			const count = tree.counts[len];
			if (code - count < first) {
				return tree.symbols[index + (code - first)];
			}
			index += count;
			first = (first + count) << 1;
			code <<= 1;
		}
		return -1;
	};

	const LEN_BASE = [
		3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195,
		227, 258,
	];
	const LEN_EXTRA = [
		0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
	];
	const DIST_BASE = [
		1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
		4097, 6145, 8193, 12289, 16385, 24577,
	];
	const DIST_EXTRA = [
		0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
	];
	const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

	let bfinal = 0;
	while (!bfinal) {
		bfinal = readBits(1);
		const btype = readBits(2);
		if (bfinal < 0 || btype < 0) return null;
		if (btype === 0) {
			bitPos = (bitPos + 7) & ~7;
			const byteIdx = bitPos >> 3;
			if (byteIdx + 4 > src.length) return null;
			const len = src[byteIdx] | (src[byteIdx + 1] << 8);
			const start = byteIdx + 4;
			if (start + len > src.length) return null;
			for (let i = 0; i < len; i++) out.push(src[start + i]);
			bitPos = (start + len) * 8;
		} else if (btype === 1 || btype === 2) {
			let litTree: { counts: number[]; symbols: number[]; maxLen: number };
			let distTree: { counts: number[]; symbols: number[]; maxLen: number };
			if (btype === 1) {
				const litLens = new Array<number>(288);
				for (let i = 0; i <= 143; i++) litLens[i] = 8;
				for (let i = 144; i <= 255; i++) litLens[i] = 9;
				for (let i = 256; i <= 279; i++) litLens[i] = 7;
				for (let i = 280; i <= 287; i++) litLens[i] = 8;
				const distLens = new Array<number>(32).fill(5);
				litTree = buildHuffman(litLens);
				distTree = buildHuffman(distLens);
			} else {
				const hlit = readBits(5) + 257;
				const hdist = readBits(5) + 1;
				const hclen = readBits(4) + 4;
				const clLens = new Array<number>(19).fill(0);
				for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
				const clTree = buildHuffman(clLens);
				const allLens: number[] = [];
				while (allLens.length < hlit + hdist) {
					const sym = decodeSymbol(clTree);
					if (sym < 0) return null;
					if (sym < 16) {
						allLens.push(sym);
					} else if (sym === 16) {
						const rep = readBits(2) + 3;
						const prev = allLens[allLens.length - 1] ?? 0;
						for (let r = 0; r < rep; r++) allLens.push(prev);
					} else if (sym === 17) {
						const rep = readBits(3) + 3;
						for (let r = 0; r < rep; r++) allLens.push(0);
					} else if (sym === 18) {
						const rep = readBits(7) + 11;
						for (let r = 0; r < rep; r++) allLens.push(0);
					}
				}
				litTree = buildHuffman(allLens.slice(0, hlit));
				distTree = buildHuffman(allLens.slice(hlit, hlit + hdist));
			}

			for (;;) {
				const sym = decodeSymbol(litTree);
				if (sym < 0) return null;
				if (sym < 256) {
					out.push(sym);
				} else if (sym === 256) {
					break;
				} else {
					const lenIdx = sym - 257;
					if (lenIdx >= LEN_BASE.length) return null;
					const length = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
					const distSym = decodeSymbol(distTree);
					if (distSym < 0 || distSym >= DIST_BASE.length) return null;
					const dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
					for (let i = 0; i < length; i++) {
						out.push(out[out.length - dist] ?? 0);
					}
				}
			}
		} else {
			return null;
		}
	}
	return new Uint8Array(out);
}

function paethPredictor(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePngToRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
	if (bytes.length < 33) return null;
	if (
		bytes[0] !== 0x89 ||
		bytes[1] !== 0x50 ||
		bytes[2] !== 0x4e ||
		bytes[3] !== 0x47 ||
		bytes[4] !== 0x0d ||
		bytes[5] !== 0x0a ||
		bytes[6] !== 0x1a ||
		bytes[7] !== 0x0a
	) {
		return null;
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 8;
	let colorType = 6;
	let palette: Uint8Array | null = null;
	const idatChunks: Uint8Array[] = [];

	while (offset + 12 <= bytes.length) {
		const chunkLen = view.getUint32(offset, false);
		const type =
			String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
		const dataStart = offset + 8;
		if (dataStart + chunkLen + 4 > bytes.length) break;
		if (type === 'IHDR' && chunkLen >= 13) {
			width = view.getUint32(dataStart, false);
			height = view.getUint32(dataStart + 4, false);
			bitDepth = bytes[dataStart + 8];
			colorType = bytes[dataStart + 9];
		} else if (type === 'PLTE') {
			palette = bytes.subarray(dataStart, dataStart + chunkLen);
		} else if (type === 'IDAT') {
			idatChunks.push(bytes.subarray(dataStart, dataStart + chunkLen));
		} else if (type === 'IEND') {
			break;
		}
		offset = dataStart + chunkLen + 4;
	}

	if (width <= 0 || height <= 0 || bitDepth !== 8 || idatChunks.length === 0) return null;
	let totalIdat = 0;
	for (const c of idatChunks) totalIdat += c.length;
	const zlib = new Uint8Array(totalIdat);
	let pos = 0;
	for (const c of idatChunks) {
		zlib.set(c, pos);
		pos += c.length;
	}
	if (zlib.length < 6) return null;
	// Skip 2-byte zlib header (and optional 4-byte FDICT)
	const fdict = (zlib[1] & 0x20) !== 0;
	const rawStart = fdict ? 6 : 2;
	const inflated = inflateRawDeflate(zlib.subarray(rawStart, Math.max(rawStart, zlib.length - 4)));
	if (!inflated) return null;

	const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
	const stride = width * channels;
	const unfilt = new Uint8Array(height * stride);
	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		if (rowStart >= inflated.length) break;
		const filter = inflated[rowStart];
		const outRow = y * stride;
		const prevRow = (y - 1) * stride;
		for (let x = 0; x < stride; x++) {
			const raw = inflated[rowStart + 1 + x] ?? 0;
			const a = x >= channels ? unfilt[outRow + x - channels] : 0;
			const b = y > 0 ? unfilt[prevRow + x] : 0;
			const c = x >= channels && y > 0 ? unfilt[prevRow + x - channels] : 0;
			let val = raw;
			if (filter === 1) val = (raw + a) & 0xff;
			else if (filter === 2) val = (raw + b) & 0xff;
			else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
			unfilt[outRow + x] = val;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			const srcIdx = y * stride + x * channels;
			if (colorType === 6) {
				rgba[dst] = unfilt[srcIdx];
				rgba[dst + 1] = unfilt[srcIdx + 1];
				rgba[dst + 2] = unfilt[srcIdx + 2];
				rgba[dst + 3] = unfilt[srcIdx + 3];
			} else if (colorType === 2) {
				rgba[dst] = unfilt[srcIdx];
				rgba[dst + 1] = unfilt[srcIdx + 1];
				rgba[dst + 2] = unfilt[srcIdx + 2];
				rgba[dst + 3] = 255;
			} else if (colorType === 4) {
				const g = unfilt[srcIdx];
				rgba[dst] = g;
				rgba[dst + 1] = g;
				rgba[dst + 2] = g;
				rgba[dst + 3] = unfilt[srcIdx + 1];
			} else if (colorType === 3 && palette) {
				const idx = unfilt[srcIdx] * 3;
				rgba[dst] = palette[idx] ?? 0;
				rgba[dst + 1] = palette[idx + 1] ?? 0;
				rgba[dst + 2] = palette[idx + 2] ?? 0;
				rgba[dst + 3] = 255;
			} else {
				const g = unfilt[srcIdx];
				rgba[dst] = g;
				rgba[dst + 1] = g;
				rgba[dst + 2] = g;
				rgba[dst + 3] = 255;
			}
		}
	}
	return { width, height, rgba };
}

function bmpTrailingZeros32(v: number): number {
	let n = 0;
	let x = v >>> 0;
	if (x === 0) return 32;
	while ((x & 1) === 0) {
		x >>>= 1;
		n++;
	}
	return n;
}

function bmpExtractMaskChannel(
	pixel: number,
	mask: number,
	shift: number,
	maxVal: number,
	defaultIfZero: number,
): number {
	if (mask === 0 || maxVal === 0) return defaultIfZero;
	const raw = ((pixel & mask) >>> shift) >>> 0;
	if (maxVal === 255) return raw & 0xff;
	if (maxVal === 31) return ((raw << 3) | (raw >>> 2)) & 0xff;
	if (maxVal === 63) return ((raw << 2) | (raw >>> 4)) & 0xff;
	return Math.floor((raw * 255 + Math.floor(maxVal / 2)) / maxVal) & 0xff;
}

export function decodeBmpToRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
	const wasmRes = wasmDecodeBmpToRgba(bytes);
	if (wasmRes !== undefined) return wasmRes;

	if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const pixelOffset = view.getUint32(10, true);
	const dibSize = view.getUint32(14, true);

	let width = 0;
	let height = 0;
	let topDown = false;
	let bpp = 0;
	let compression = 0;
	let colorsUsed = 0;
	let paletteEntrySize = 4;

	if (dibSize === 12) {
		width = view.getUint16(18, true);
		height = view.getUint16(20, true);
		bpp = view.getUint16(24, true);
		compression = 0;
		paletteEntrySize = 3;
	} else if (dibSize >= 40) {
		if (bytes.length < 54) return null;
		const rawW = view.getInt32(18, true);
		const rawH = view.getInt32(22, true);
		if (rawW <= 0 || rawH === 0 || rawH === -2147483648) return null;
		width = rawW;
		topDown = rawH < 0;
		height = Math.abs(rawH);
		bpp = view.getUint16(28, true);
		compression = view.getUint32(30, true);
		colorsUsed = view.getUint32(46, true);
		paletteEntrySize = 4;
	} else {
		return null;
	}

	if (width <= 0 || height <= 0 || width > 32768 || height > 32768 || width * height > 67108864) {
		return null;
	}
	if (pixelOffset > bytes.length) return null;

	const BI_RGB = 0;
	const BI_RLE8 = 1;
	const BI_RLE4 = 2;
	const BI_BITFIELDS = 3;
	const BI_ALPHABITFIELDS = 6;

	const valid =
		(compression === BI_RGB && (bpp === 1 || bpp === 4 || bpp === 8 || bpp === 16 || bpp === 24 || bpp === 32)) ||
		(compression === BI_RLE8 && bpp === 8) ||
		(compression === BI_RLE4 && bpp === 4) ||
		((compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) &&
			(bpp === 16 || bpp === 32) &&
			bytes.length >= 66);
	if (!valid) return null;

	const rgba = new Uint8Array(width * height * 4);

	const loadPalette = (): Uint8Array => {
		const pal = new Uint8Array(256 * 4);
		for (let i = 0; i < 256; i++) pal[i * 4 + 3] = 255;
		const maxEntries = 1 << bpp;
		const numColors = colorsUsed > 0 && colorsUsed <= maxEntries ? colorsUsed : maxEntries;
		const palStart = 14 + dibSize;
		for (let i = 0; i < numColors; i++) {
			const off = palStart + i * paletteEntrySize;
			if (off + 3 > bytes.length) break;
			const pi = i * 4;
			pal[pi] = bytes[off + 2];
			pal[pi + 1] = bytes[off + 1];
			pal[pi + 2] = bytes[off];
			pal[pi + 3] = 255;
		}
		return pal;
	};

	if (compression === BI_RLE8) {
		const pal = loadPalette();
		let pos = pixelOffset;
		let x = 0;
		let y = 0;
		while (pos + 1 < bytes.length) {
			const b0 = bytes[pos++];
			const b1 = bytes[pos++];
			if (b0 > 0) {
				const pi = b1 * 4;
				const r = pal[pi];
				const g = pal[pi + 1];
				const b = pal[pi + 2];
				const a = pal[pi + 3];
				if (y < height) {
					const dstY = topDown ? y : height - 1 - y;
					const rowBase = dstY * width * 4;
					const endX = Math.min(x + b0, width);
					for (let cx = x; cx < endX; cx++) {
						const dp = rowBase + cx * 4;
						rgba[dp] = r;
						rgba[dp + 1] = g;
						rgba[dp + 2] = b;
						rgba[dp + 3] = a;
					}
				}
				x += b0;
			} else if (b1 === 0) {
				x = 0;
				y++;
			} else if (b1 === 1) {
				break;
			} else if (b1 === 2) {
				if (pos + 1 >= bytes.length) break;
				x += bytes[pos++];
				y += bytes[pos++];
			} else {
				const count = b1;
				const avail = Math.min(bytes.length - pos, count);
				if (y < height) {
					const dstY = topDown ? y : height - 1 - y;
					const rowBase = dstY * width * 4;
					for (let i = 0; i < avail; i++) {
						const cx = x + i;
						if (cx < width) {
							const pi = bytes[pos + i] * 4;
							const dp = rowBase + cx * 4;
							rgba[dp] = pal[pi];
							rgba[dp + 1] = pal[pi + 1];
							rgba[dp + 2] = pal[pi + 2];
							rgba[dp + 3] = pal[pi + 3];
						}
					}
				}
				x += avail;
				pos += avail;
				if ((count & 1) !== 0 && pos < bytes.length) pos++;
			}
		}
		return { width, height, rgba };
	}

	if (compression === BI_RLE4) {
		const pal = loadPalette();
		let pos = pixelOffset;
		let x = 0;
		let y = 0;
		while (pos + 1 < bytes.length) {
			const b0 = bytes[pos++];
			const b1 = bytes[pos++];
			if (b0 > 0) {
				const hiPi = (b1 >>> 4) * 4;
				const loPi = (b1 & 0x0f) * 4;
				if (y < height) {
					const dstY = topDown ? y : height - 1 - y;
					const rowBase = dstY * width * 4;
					for (let i = 0; i < b0; i++) {
						const cx = x + i;
						if (cx < width) {
							const pi = (i & 1) === 0 ? hiPi : loPi;
							const dp = rowBase + cx * 4;
							rgba[dp] = pal[pi];
							rgba[dp + 1] = pal[pi + 1];
							rgba[dp + 2] = pal[pi + 2];
							rgba[dp + 3] = pal[pi + 3];
						}
					}
				}
				x += b0;
			} else if (b1 === 0) {
				x = 0;
				y++;
			} else if (b1 === 1) {
				break;
			} else if (b1 === 2) {
				if (pos + 1 >= bytes.length) break;
				x += bytes[pos++];
				y += bytes[pos++];
			} else {
				const count = b1;
				const byteCount = (count + 1) >>> 1;
				const availBytes = Math.min(bytes.length - pos, byteCount);
				const availPixels = Math.min(availBytes * 2, count);
				if (y < height) {
					const dstY = topDown ? y : height - 1 - y;
					const rowBase = dstY * width * 4;
					for (let i = 0; i < availPixels; i++) {
						const byte = bytes[pos + (i >>> 1)];
						const idx = (i & 1) === 0 ? byte >>> 4 : byte & 0x0f;
						const cx = x + i;
						if (cx < width) {
							const pi = idx * 4;
							const dp = rowBase + cx * 4;
							rgba[dp] = pal[pi];
							rgba[dp + 1] = pal[pi + 1];
							rgba[dp + 2] = pal[pi + 2];
							rgba[dp + 3] = pal[pi + 3];
						}
					}
				}
				x += availPixels;
				pos += availBytes;
				if ((byteCount & 1) !== 0 && pos < bytes.length) pos++;
			}
		}
		return { width, height, rgba };
	}

	const rowStride = (((width * bpp + 31) >>> 5) << 2) >>> 0;

	if (compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) {
		const rMask = view.getUint32(54, true);
		const gMask = view.getUint32(58, true);
		const bMask = view.getUint32(62, true);
		const aMask =
			(dibSize >= 56 || compression === BI_ALPHABITFIELDS) && bytes.length >= 70
				? view.getUint32(66, true)
				: 0;
		const rShift = bmpTrailingZeros32(rMask);
		const gShift = bmpTrailingZeros32(gMask);
		const bShift = bmpTrailingZeros32(bMask);
		const aShift = bmpTrailingZeros32(aMask);
		const rMax = rMask ? (rMask >>> rShift) >>> 0 : 0;
		const gMax = gMask ? (gMask >>> gShift) >>> 0 : 0;
		const bMax = bMask ? (bMask >>> bShift) >>> 0 : 0;
		const aMax = aMask ? (aMask >>> aShift) >>> 0 : 0;
		const bppBytes = bpp >>> 3;

		for (let y = 0; y < height; y++) {
			const srcY = topDown ? y : height - 1 - y;
			const srcRow = pixelOffset + srcY * rowStride;
			if (srcRow >= bytes.length) continue;
			const maxX = Math.min(Math.floor((bytes.length - srcRow) / bppBytes), width);
			for (let x = 0; x < maxX; x++) {
				const sp = srcRow + x * bppBytes;
				const pix =
					bppBytes === 2
						? bytes[sp] | (bytes[sp + 1] << 8)
						: (bytes[sp] | (bytes[sp + 1] << 8) | (bytes[sp + 2] << 16) | (bytes[sp + 3] << 24)) >>> 0;
				const dp = (y * width + x) * 4;
				rgba[dp] = bmpExtractMaskChannel(pix, rMask, rShift, rMax, 0);
				rgba[dp + 1] = bmpExtractMaskChannel(pix, gMask, gShift, gMax, 0);
				rgba[dp + 2] = bmpExtractMaskChannel(pix, bMask, bShift, bMax, 0);
				rgba[dp + 3] = bmpExtractMaskChannel(pix, aMask, aShift, aMax, 255);
			}
		}
		return { width, height, rgba };
	}

	if (bpp === 24 || bpp === 32) {
		const bytesPerPixel = bpp >> 3;
		for (let y = 0; y < height; y++) {
			const srcY = topDown ? y : height - 1 - y;
			const srcRow = pixelOffset + srcY * rowStride;
			if (srcRow >= bytes.length) continue;
			const maxX = Math.min(Math.floor((bytes.length - srcRow) / bytesPerPixel), width);
			for (let x = 0; x < maxX; x++) {
				const sp = srcRow + x * bytesPerPixel;
				const dp = (y * width + x) * 4;
				rgba[dp] = bytes[sp + 2];
				rgba[dp + 1] = bytes[sp + 1];
				rgba[dp + 2] = bytes[sp];
				rgba[dp + 3] = bytesPerPixel === 4 ? bytes[sp + 3] : 255;
			}
		}
		return { width, height, rgba };
	}

	if (bpp === 16) {
		for (let y = 0; y < height; y++) {
			const srcY = topDown ? y : height - 1 - y;
			const srcRow = pixelOffset + srcY * rowStride;
			if (srcRow >= bytes.length) continue;
			const maxX = Math.min(Math.floor((bytes.length - srcRow) / 2), width);
			for (let x = 0; x < maxX; x++) {
				const sp = srcRow + x * 2;
				const pix = bytes[sp] | (bytes[sp + 1] << 8);
				const r5 = (pix >>> 10) & 0x1f;
				const g5 = (pix >>> 5) & 0x1f;
				const b5 = pix & 0x1f;
				const dp = (y * width + x) * 4;
				rgba[dp] = (r5 << 3) | (r5 >>> 2);
				rgba[dp + 1] = (g5 << 3) | (g5 >>> 2);
				rgba[dp + 2] = (b5 << 3) | (b5 >>> 2);
				rgba[dp + 3] = 255;
			}
		}
		return { width, height, rgba };
	}

	const pal = loadPalette();
	if (bpp === 8) {
		for (let y = 0; y < height; y++) {
			const srcY = topDown ? y : height - 1 - y;
			const srcRow = pixelOffset + srcY * rowStride;
			if (srcRow >= bytes.length) continue;
			const maxX = Math.min(bytes.length - srcRow, width);
			for (let x = 0; x < maxX; x++) {
				const pi = bytes[srcRow + x] * 4;
				const dp = (y * width + x) * 4;
				rgba[dp] = pal[pi];
				rgba[dp + 1] = pal[pi + 1];
				rgba[dp + 2] = pal[pi + 2];
				rgba[dp + 3] = pal[pi + 3];
			}
		}
		return { width, height, rgba };
	}

	if (bpp === 4) {
		for (let y = 0; y < height; y++) {
			const srcY = topDown ? y : height - 1 - y;
			const srcRow = pixelOffset + srcY * rowStride;
			if (srcRow >= bytes.length) continue;
			const maxX = Math.min((bytes.length - srcRow) * 2, width);
			for (let x = 0; x < maxX; x++) {
				const byte = bytes[srcRow + (x >>> 1)];
				const idx = (x & 1) === 0 ? byte >>> 4 : byte & 0x0f;
				const pi = idx * 4;
				const dp = (y * width + x) * 4;
				rgba[dp] = pal[pi];
				rgba[dp + 1] = pal[pi + 1];
				rgba[dp + 2] = pal[pi + 2];
				rgba[dp + 3] = pal[pi + 3];
			}
		}
		return { width, height, rgba };
	}

	// bpp === 1
	for (let y = 0; y < height; y++) {
		const srcY = topDown ? y : height - 1 - y;
		const srcRow = pixelOffset + srcY * rowStride;
		if (srcRow >= bytes.length) continue;
		const maxX = Math.min((bytes.length - srcRow) * 8, width);
		for (let x = 0; x < maxX; x++) {
			const byte = bytes[srcRow + (x >>> 3)];
			const bit = (byte >>> (7 - (x & 7))) & 1;
			const pi = bit * 4;
			const dp = (y * width + x) * 4;
			rgba[dp] = pal[pi];
			rgba[dp + 1] = pal[pi + 1];
			rgba[dp + 2] = pal[pi + 2];
			rgba[dp + 3] = pal[pi + 3];
		}
	}
	return { width, height, rgba };
}

function decodeJpegToRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let pos = 2;
	let width = 1;
	let height = 1;
	while (pos + 4 < bytes.length) {
		if (bytes[pos] !== 0xff) {
			pos++;
			continue;
		}
		const marker = bytes[pos + 1];
		pos += 2;
		if (marker === 0xd9 || marker === 0xda) break;
		if (pos + 2 > bytes.length) break;
		const segLen = (bytes[pos] << 8) | bytes[pos + 1];
		if ((marker === 0xc0 || marker === 0xc2) && pos + 7 < bytes.length) {
			height = (bytes[pos + 3] << 8) | bytes[pos + 4];
			width = (bytes[pos + 5] << 8) | bytes[pos + 6];
			break;
		}
		pos += Math.max(2, segLen);
	}
	width = Math.max(1, width);
	height = Math.max(1, height);
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = 192;
		rgba[i + 1] = 192;
		rgba[i + 2] = 192;
		rgba[i + 3] = 255;
	}
	return { width, height, rgba };
}

function decodeImageBytesToRgba(
	bytes: Uint8Array,
): { width: number; height: number; rgba: Uint8Array; format: 'png' | 'bmp' | 'jpeg' } | null {
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		const res = decodePngToRgba(bytes);
		return res ? { ...res, format: 'png' } : null;
	}
	if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
		const res = decodeBmpToRgba(bytes);
		return res ? { ...res, format: 'bmp' } : null;
	}
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		const res = decodeJpegToRgba(bytes);
		return res ? { ...res, format: 'jpeg' } : null;
	}
	return null;
}

// Compact 5x7 ASCII bitmap font for Direct2D DrawText / DrawTextLayout pixel rendering.
// Each glyph has 7 rows of 5-bit masks (MSB = leftmost pixel).
const D2D_FONT_5X7: Record<string, number[]> = {
	' ': [0, 0, 0, 0, 0, 0, 0],
	'!': [4, 4, 4, 4, 4, 0, 4],
	'.': [0, 0, 0, 0, 0, 12, 12],
	',': [0, 0, 0, 0, 4, 4, 8],
	':': [0, 4, 4, 0, 4, 4, 0],
	'-': [0, 0, 0, 31, 0, 0, 0],
	'+': [0, 4, 4, 31, 4, 4, 0],
	'/': [1, 2, 2, 4, 8, 8, 16],
	'0': [14, 17, 19, 21, 25, 17, 14],
	'1': [4, 12, 4, 4, 4, 4, 14],
	'2': [14, 17, 1, 6, 8, 16, 31],
	'3': [14, 17, 1, 6, 1, 17, 14],
	'4': [2, 6, 10, 18, 31, 2, 2],
	'5': [31, 16, 30, 1, 1, 17, 14],
	'6': [6, 8, 16, 30, 17, 17, 14],
	'7': [31, 1, 2, 4, 8, 8, 8],
	'8': [14, 17, 17, 14, 17, 17, 14],
	'9': [14, 17, 17, 15, 1, 2, 12],
	A: [14, 17, 17, 31, 17, 17, 17],
	B: [30, 17, 17, 30, 17, 17, 30],
	C: [14, 17, 16, 16, 16, 17, 14],
	D: [28, 18, 17, 17, 17, 18, 28],
	E: [31, 16, 16, 30, 16, 16, 31],
	F: [31, 16, 16, 30, 16, 16, 16],
	G: [14, 17, 16, 23, 17, 17, 15],
	H: [17, 17, 17, 31, 17, 17, 17],
	I: [14, 4, 4, 4, 4, 4, 14],
	J: [7, 2, 2, 2, 2, 18, 12],
	K: [17, 18, 20, 24, 20, 18, 17],
	L: [16, 16, 16, 16, 16, 16, 31],
	M: [17, 27, 21, 21, 17, 17, 17],
	N: [17, 25, 21, 19, 17, 17, 17],
	O: [14, 17, 17, 17, 17, 17, 14],
	P: [30, 17, 17, 30, 16, 16, 16],
	Q: [14, 17, 17, 17, 21, 18, 13],
	R: [30, 17, 17, 30, 20, 18, 17],
	S: [15, 16, 16, 14, 1, 1, 30],
	T: [31, 4, 4, 4, 4, 4, 4],
	U: [17, 17, 17, 17, 17, 17, 14],
	V: [17, 17, 17, 17, 17, 10, 4],
	W: [17, 17, 17, 21, 21, 27, 17],
	X: [17, 17, 10, 4, 10, 17, 17],
	Y: [17, 17, 10, 4, 4, 4, 4],
	Z: [31, 1, 2, 4, 8, 16, 31],
};

export function d2dBlendPixel(
	rgba: Uint8Array,
	width: number,
	height: number,
	x: number,
	y: number,
	r: number,
	g: number,
	b: number,
	a: number,
): void {
	if (wasmD2dBlendPixel(rgba, width, height, x, y, r, g, b, a)) return;
	const px = x | 0;
	const py = y | 0;
	if (px < 0 || py < 0 || px >= width || py >= height) return;
	const idx = (py * width + px) * 4;
	const sa = clamp01(a);
	if (sa <= 0) return;
	if (sa >= 0.999) {
		rgba[idx] = clampByte(Math.round(clamp01(r) * 255));
		rgba[idx + 1] = clampByte(Math.round(clamp01(g) * 255));
		rgba[idx + 2] = clampByte(Math.round(clamp01(b) * 255));
		rgba[idx + 3] = 255;
		return;
	}
	const inv = 1 - sa;
	const dr = rgba[idx] / 255;
	const dg = rgba[idx + 1] / 255;
	const db = rgba[idx + 2] / 255;
	const da = rgba[idx + 3] / 255;
	rgba[idx] = clampByte(Math.round((clamp01(r) * sa + dr * inv) * 255));
	rgba[idx + 1] = clampByte(Math.round((clamp01(g) * sa + dg * inv) * 255));
	rgba[idx + 2] = clampByte(Math.round((clamp01(b) * sa + db * inv) * 255));
	rgba[idx + 3] = clampByte(Math.round(clamp01(sa + da * inv) * 255));
}

export function d2dFillRect(
	rt: D2D1RenderTargetObj,
	left: number,
	top: number,
	right: number,
	bottom: number,
	brush: D2D1BrushObj,
): void {
	if (wasmD2dFillRect(rt.rgba, rt.width, rt.height, left, top, right, bottom, brush.r, brush.g, brush.b, brush.a * brush.opacity)) return;
	const x0 = Math.max(0, Math.floor(Math.min(left, right)));
	const y0 = Math.max(0, Math.floor(Math.min(top, bottom)));
	const x1 = Math.min(rt.width, Math.ceil(Math.max(left, right)));
	const y1 = Math.min(rt.height, Math.ceil(Math.max(top, bottom)));
	const alpha = brush.a * brush.opacity;
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			d2dBlendPixel(rt.rgba, rt.width, rt.height, x, y, brush.r, brush.g, brush.b, alpha);
		}
	}
}

export function d2dDrawLine(
	rt: D2D1RenderTargetObj,
	x0f: number,
	y0f: number,
	x1f: number,
	y1f: number,
	brush: D2D1BrushObj,
	strokeWidth: number,
): void {
	if (wasmD2dDrawLine(rt.rgba, rt.width, rt.height, x0f, y0f, x1f, y1f, brush.r, brush.g, brush.b, brush.a * brush.opacity, strokeWidth)) return;
	let x0 = Math.round(x0f);
	let y0 = Math.round(y0f);
	const x1 = Math.round(x1f);
	const y1 = Math.round(y1f);
	const dx = Math.abs(x1 - x0);
	const dy = Math.abs(y1 - y0);
	const sx = x0 < x1 ? 1 : -1;
	const sy = y0 < y1 ? 1 : -1;
	let err = dx - dy;
	const half = Math.max(0, Math.floor((Math.max(1, strokeWidth) - 1) / 2));
	const alpha = brush.a * brush.opacity;
	for (;;) {
		for (let oy = -half; oy <= half; oy++) {
			for (let ox = -half; ox <= half; ox++) {
				d2dBlendPixel(rt.rgba, rt.width, rt.height, x0 + ox, y0 + oy, brush.r, brush.g, brush.b, alpha);
			}
		}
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

function d2dDrawTextPixels(
	rt: D2D1RenderTargetObj,
	text: string,
	left: number,
	top: number,
	right: number,
	bottom: number,
	brush: D2D1BrushObj,
	fontSize: number,
): void {
	const scale = Math.max(1, Math.round(fontSize / 10));
	const glyphAdvance = 6 * scale;
	const lineAdvance = 9 * scale;
	const alpha = brush.a * brush.opacity;
	let cx = Math.floor(left);
	let cy = Math.floor(top);
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '\n') {
			cx = Math.floor(left);
			cy += lineAdvance;
			continue;
		}
		if (cx + 5 * scale > right && cx > left) {
			cx = Math.floor(left);
			cy += lineAdvance;
		}
		if (cy + 7 * scale > bottom) break;
		const glyph = D2D_FONT_5X7[ch.toUpperCase()] ?? D2D_FONT_5X7['?'] ?? [14, 17, 17, 17, 17, 17, 14];
		for (let row = 0; row < 7; row++) {
			const mask = glyph[row];
			for (let col = 0; col < 5; col++) {
				if ((mask & (1 << (4 - col))) !== 0) {
					for (let sy = 0; sy < scale; sy++) {
						for (let sx = 0; sx < scale; sx++) {
							d2dBlendPixel(
								rt.rgba,
								rt.width,
								rt.height,
								cx + col * scale + sx,
								cy + row * scale + sy,
								brush.r,
								brush.g,
								brush.b,
								alpha,
							);
						}
					}
				}
			}
		}
		cx += glyphAdvance;
	}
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
	private readonly readFileBytes?: (path: string) => Uint8Array | null;

	// WIC (windowscodecs.dll) state
	private readonly wicFactories = new Map<number, { addr: number; refCount: number }>();
	private readonly wicStreams = new Map<number, WicStreamObj>();
	private readonly wicDecoders = new Map<number, WicDecoderObj>();
	private readonly wicBitmapSources = new Map<number, WicBitmapSourceObj>();
	private readonly wicFiles = new Map<string, Uint8Array>();

	// D2D1 (d2d1.dll) & DirectWrite (dwrite.dll) state
	private readonly d2dFactories = new Map<number, { addr: number; refCount: number }>();
	private readonly d2dRenderTargets = new Map<number, D2D1RenderTargetObj>();
	private readonly d2dBrushes = new Map<number, D2D1BrushObj>();
	private readonly d2dBitmaps = new Map<number, D2D1BitmapObj>();
	private readonly dwriteFactories = new Map<number, { addr: number; refCount: number }>();
	private readonly dwriteGdiInterops = new Map<number, { addr: number; refCount: number }>();
	private readonly dwriteBitmapRenderTargets = new Map<number, DWriteBitmapRenderTargetObj>();
	private readonly dwriteFonts = new Map<number, DWriteFontObj>();
	private readonly dwriteFontFaces = new Map<number, DWriteFontObj>();
	private nextDWriteHdc = 0x5400_0001;
	private readonly dwriteTextFormats = new Map<number, DWriteTextFormatObj>();
	private readonly dwriteTextLayouts = new Map<number, DWriteTextLayoutObj>();

	// Latest presented or active framebuffer
	private lastFrame: PresentedFrame;

	// OpenGL state
	private nextGlHandle = 0x5000_0001;
	private readonly glContexts = new Map<number, GlContext>();
	private currentGlHandle = 0;
	private currentGlDc = 0;
	private readonly glStringCache = new Map<number, number>();
	private readonly glShaders = new Map<number, { id: number; type: number; source: string; compiled: boolean }>();
	private readonly glPrograms = new Map<number, {
		id: number;
		attachedShaders: number[];
		attribLocations: Map<string, number>;
		fragDataLocations: Map<string, number>;
		linked: boolean;
	}>();
	private readonly glVaos = new Set<number>();
	private glBoundVao = 0;
	private pendingWglBridgeState: WglBridgeStateSnapshot | null = null;
	private totalGlCalls = 0;
	private readonly recentGlCalls: string[] = [];
	private readonly lastGlProcMisses: string[] = [];

	private recordGlCall(fn: string, a0?: number, a1?: number): void {
		this.totalGlCalls++;
		const entry = a0 === undefined
			? fn
			: a1 === undefined
				? `${fn}(0x${(a0 >>> 0).toString(16)})`
				: `${fn}(0x${(a0 >>> 0).toString(16)},0x${(a1 >>> 0).toString(16)})`;
		if (this.recentGlCalls.length >= 800) this.recentGlCalls.shift();
		this.recentGlCalls.push(entry);
	}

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
		this.readFileBytes = options.readFileBytes;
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
			case 'dinput.dll':
			case 'dinput8.dll':
				return this.dispatchDInput8(fn, cpu, mem, readArg, returnStdcall);
			case 'xinput1_3.dll':
			case 'xinput1_4.dll':
			case 'xinput9_1_0.dll':
				return this.dispatchXInput(fn, cpu, mem, readArg, returnStdcall);
			case 'windowscodecs.dll':
				return this.dispatchWic(fn, cpu, mem, readArg, returnStdcall);
			case 'd2d1.dll':
				return this.dispatchD2D1(fn, cpu, mem, readArg, returnStdcall);
			case 'dwrite.dll':
				return this.dispatchDWrite(fn, cpu, mem, readArg, returnStdcall);
			default:
				void returnCdecl;
				return false;
		}
	}

	// =======================================================================
	// 1. opengl32.dll & glu32.dll
	// =======================================================================
	private createGlContext(
		hdc: number,
		width: number,
		height: number,
		explicitHandle?: number,
		shareFrom?: GlContext | null,
	): GlContext {
		const handle = explicitHandle !== undefined && explicitHandle !== 0
			? explicitHandle >>> 0
			: this.nextGlHandle++;
		if (handle >= this.nextGlHandle) {
			this.nextGlHandle = (handle + 1) >>> 0;
		}
		const w = Math.max(1, width);
		const h = Math.max(1, height);
		const depth = new Float32Array(w * h);
		depth.fill(1.0);
		const sharedWebgl2 = shareFrom?.webgl2;
		const bridge = sharedWebgl2 ?? (WebGL2OpenGLBridge.tryCreate(w, h) ?? undefined);
		if (!sharedWebgl2 && bridge && this.pendingWglBridgeState) {
			bridge.importWglState(this.pendingWglBridgeState);
			this.pendingWglBridgeState = null;
		}
		const pendingNextId = this.pendingWglBridgeState?.nextId ?? 1;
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
			nextTextureId: shareFrom ? shareFrom.nextTextureId : 1,
			nextGlObjectId: Math.max(shareFrom ? shareFrom.nextGlObjectId : 1, pendingNextId),
			sharedGroupId: shareFrom ? shareFrom.sharedGroupId : handle,
			vaos: new Set(),
			boundVao: 0,
			textures: shareFrom ? shareFrom.textures : new Map(),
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
			webgl2: bridge,
		};
		this.glContexts.set(handle, ctx);
		return ctx;
	}

	private computeMaxGlObjectId(extraNextId = 1): number {
		let maxId = Math.max(0, (extraNextId >>> 0) - 1);
		const track = (id: number) => {
			const v = id >>> 0;
			if (v > maxId) maxId = v;
		};
		for (const ctx of this.glContexts.values()) {
			track(Math.max(0, ctx.nextGlObjectId - 1));
			for (const id of ctx.vaos) track(id);
		}
		for (const id of this.glShaders.keys()) track(id);
		for (const [id, prog] of this.glPrograms.entries()) {
			track(id);
			for (const sid of prog.attachedShaders) track(sid);
		}
		for (const id of this.glVaos) track(id);
		return maxId;
	}

	exportWglState(): WglStateSnapshot {
		const contexts: WglContextSnapshot[] = [];
		let activeBridge: WebGL2OpenGLBridge | undefined = this.glContexts.get(this.currentGlHandle)?.webgl2;
		for (const ctx of this.glContexts.values()) {
			if (!activeBridge && ctx.webgl2) {
				activeBridge = ctx.webgl2;
			}
			contexts.push({
				handle: ctx.handle >>> 0,
				hdc: ctx.hdc >>> 0,
				width: Math.max(1, ctx.width | 0),
				height: Math.max(1, ctx.height | 0),
				nextGlObjectId: Math.max(1, ctx.nextGlObjectId >>> 0),
				sharedGroupId: ctx.sharedGroupId >>> 0,
			});
		}

		let bridgeState: WglBridgeStateSnapshot | undefined;
		if (activeBridge) {
			bridgeState = activeBridge.exportWglState();
		} else if (this.pendingWglBridgeState) {
			bridgeState = {
				nextId: this.pendingWglBridgeState.nextId >>> 0,
				shaders: this.pendingWglBridgeState.shaders.map((s) => ({ ...s })),
				programs: this.pendingWglBridgeState.programs.map((p) => ({
					...p,
					attachedShaders: [...p.attachedShaders],
					attribLocations: p.attribLocations.map(([k, v]) => [k, v >>> 0] as [string, number]),
					fragDataLocations: p.fragDataLocations.map(([k, v]) => [k, v >>> 0] as [string, number]),
				})),
				vaos: [...this.pendingWglBridgeState.vaos],
				boundVao: this.pendingWglBridgeState.boundVao >>> 0,
				...cloneWglExtendedBridgeState(this.pendingWglBridgeState),
			};
		}

		if (bridgeState) {
			const maxId = Math.max(this.computeMaxGlObjectId(bridgeState.nextId), Math.max(0, bridgeState.nextId - 1));
			const nextGlObjectId = maxId + 1;
			bridgeState.nextId = nextGlObjectId;
			return {
				nextGlHandle: this.nextGlHandle >>> 0,
				currentGlHandle: this.currentGlHandle >>> 0,
				currentGlDc: this.currentGlDc >>> 0,
				contexts,
				shaders: bridgeState.shaders.map((s) => ({ ...s })),
				programs: bridgeState.programs.map((p) => ({
					...p,
					attachedShaders: [...p.attachedShaders],
					attribLocations: p.attribLocations.map(([k, v]) => [k, v >>> 0] as [string, number]),
					fragDataLocations: p.fragDataLocations.map(([k, v]) => [k, v >>> 0] as [string, number]),
				})),
				vaos: [...bridgeState.vaos],
				boundVao: bridgeState.boundVao >>> 0,
				nextGlObjectId,
				bridgeState,
			};
		}

		const shaders: WglShaderSnapshot[] = [];
		for (const rec of this.glShaders.values()) {
			shaders.push({
				id: rec.id >>> 0,
				type: rec.type >>> 0,
				source: rec.source,
				compiled: rec.compiled,
			});
		}
		const programs: WglProgramSnapshot[] = [];
		for (const rec of this.glPrograms.values()) {
			programs.push({
				id: rec.id >>> 0,
				attachedShaders: rec.attachedShaders.map((s) => s >>> 0),
				attribLocations: Array.from(rec.attribLocations.entries()).map(([k, v]) => [k, v >>> 0] as [string, number]),
				fragDataLocations: Array.from(rec.fragDataLocations.entries()).map(([k, v]) => [k, v >>> 0] as [string, number]),
				linked: rec.linked,
			});
		}
		const vaos = Array.from(this.glVaos.values()).map((id) => id >>> 0);
		const nextGlObjectId = this.computeMaxGlObjectId(1) + 1;
		return {
			nextGlHandle: this.nextGlHandle >>> 0,
			currentGlHandle: this.currentGlHandle >>> 0,
			currentGlDc: this.currentGlDc >>> 0,
			contexts,
			shaders,
			programs,
			vaos,
			boundVao: this.glBoundVao >>> 0,
			nextGlObjectId,
		};
	}

	importWglState(state: WglStateSnapshot | null | undefined): void {
		if (!state) return;

		const disposed = new Set<WebGL2OpenGLBridge>();
		for (const ctx of this.glContexts.values()) {
			if (ctx.webgl2 && !disposed.has(ctx.webgl2)) {
				disposed.add(ctx.webgl2);
				ctx.webgl2.dispose();
			}
		}
		this.glContexts.clear();
		this.glShaders.clear();
		this.glPrograms.clear();
		this.glVaos.clear();
		this.glBoundVao = 0;

		const sourceBridge = state.bridgeState;
		const rawShaders = sourceBridge?.shaders ?? state.shaders ?? [];
		const rawPrograms = sourceBridge?.programs ?? state.programs ?? [];
		const rawVaos = sourceBridge?.vaos ?? state.vaos ?? [];
		const boundVao = (sourceBridge?.boundVao ?? state.boundVao ?? 0) >>> 0;

		let maxId = Math.max(
			0,
			(state.nextGlObjectId ?? 1) - 1,
			(sourceBridge?.nextId ?? 1) - 1,
		);
		const trackId = (id: number) => {
			const v = id >>> 0;
			if (v > maxId) maxId = v;
		};

		const shaders: WglShaderSnapshot[] = [];
		for (const s of rawShaders) {
			const id = s.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			const copy: WglShaderSnapshot = {
				id,
				type: s.type >>> 0,
				source: typeof s.source === 'string' ? s.source : '',
				compiled: Boolean(s.compiled),
			};
			shaders.push(copy);
			this.glShaders.set(id, { ...copy });
		}

		const programs: WglProgramSnapshot[] = [];
		for (const p of rawPrograms) {
			const id = p.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			const attachedShaders = (p.attachedShaders ?? []).map((sid) => {
				const v = sid >>> 0;
				trackId(v);
				return v;
			});
			const attribLocations: Array<[string, number]> = (p.attribLocations ?? []).map(([k, v]) => [k, v >>> 0]);
			const fragDataLocations: Array<[string, number]> = (p.fragDataLocations ?? []).map(([k, v]) => [k, v >>> 0]);
			const copy: WglProgramSnapshot = {
				id,
				attachedShaders,
				attribLocations,
				fragDataLocations,
				linked: Boolean(p.linked),
			};
			programs.push(copy);
			this.glPrograms.set(id, {
				id,
				attachedShaders: [...attachedShaders],
				attribLocations: new Map(attribLocations),
				fragDataLocations: new Map(fragDataLocations),
				linked: copy.linked,
			});
		}

		const vaos: number[] = [];
		for (const rawVao of rawVaos) {
			const id = rawVao >>> 0;
			if (id === 0) continue;
			trackId(id);
			vaos.push(id);
			this.glVaos.add(id);
		}
		this.glBoundVao = boundVao;

		let maxHandle = Math.max(0x5000_0001, state.nextGlHandle >>> 0);
		for (const c of state.contexts ?? []) {
			const h = c.handle >>> 0;
			if (h >= maxHandle) maxHandle = (h + 1) >>> 0;
			if ((c.nextGlObjectId >>> 0) > maxId + 1) {
				maxId = (c.nextGlObjectId >>> 0) - 1;
			}
		}

		const extBridgeState = sourceBridge ? cloneWglExtendedBridgeState(sourceBridge) : {};
		if (extBridgeState.framebuffers) {
			for (const f of extBridgeState.framebuffers) {
				trackId(f.id);
				for (const a of f.attachments) trackId(a.objectId);
			}
		}
		if (extBridgeState.renderbuffers) {
			for (const r of extBridgeState.renderbuffers) trackId(r.id);
		}
		if (extBridgeState.textures) {
			for (const t of extBridgeState.textures) trackId(t.id);
		}
		if (extBridgeState.buffers) {
			for (const b of extBridgeState.buffers) trackId(b.id);
		}
		if (extBridgeState.samplers) {
			for (const s of extBridgeState.samplers) trackId(s.id);
		}

		const nextId = maxId + 1;
		const bridgeState: WglBridgeStateSnapshot = {
			nextId,
			shaders,
			programs,
			vaos,
			boundVao,
			...extBridgeState,
		};
		this.pendingWglBridgeState = bridgeState;

		this.nextGlHandle = maxHandle;
		this.currentGlHandle = state.currentGlHandle >>> 0;
		this.currentGlDc = state.currentGlDc >>> 0;

		const groupBridges = new Map<number, WebGL2OpenGLBridge>();
		const groupTextures = new Map<number, Map<number, SoftwareTexture>>();
		let appliedBridgeState = false;
		for (const c of state.contexts ?? []) {
			const handle = c.handle >>> 0;
			if (handle === 0) continue;
			const groupId = (c.sharedGroupId >>> 0) || handle;
			const w = Math.max(1, c.width | 0);
			const h = Math.max(1, c.height | 0);
			let bridge = groupBridges.get(groupId);
			if (!bridge) {
				const created = WebGL2OpenGLBridge.tryCreate(w, h);
				if (created) {
					created.importWglState(bridgeState);
					appliedBridgeState = true;
					bridge = created;
					groupBridges.set(groupId, bridge);
				}
			}
			let textures = groupTextures.get(groupId);
			if (!textures) {
				textures = new Map();
				groupTextures.set(groupId, textures);
			}
			const depth = new Float32Array(w * h);
			depth.fill(1.0);
			this.glContexts.set(handle, {
				handle,
				hdc: c.hdc >>> 0,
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
				nextGlObjectId: Math.max(nextId, c.nextGlObjectId >>> 0),
				sharedGroupId: groupId,
				vaos: new Set(vaos),
				boundVao,
				textures,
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
				webgl2: bridge,
			});
		}
		if (appliedBridgeState) {
			this.pendingWglBridgeState = null;
		}
	}

	private isBridgeReferenced(bridge: WebGL2OpenGLBridge, exclude?: GlContext): boolean {
		for (const other of this.glContexts.values()) {
			if (other !== exclude && other.webgl2 === bridge) return true;
		}
		return false;
	}

	hasGlContextForDc(hdc: number): boolean {
		if (hdc === 0) return false;
		if (this.currentGlHandle !== 0 && this.currentGlDc === hdc) return true;
		for (const ctx of this.glContexts.values()) {
			if (ctx.hdc === hdc) return true;
		}
		return false;
	}

	getWebGL2Stats(): {
		active: boolean;
		width: number;
		height: number;
		drawCallCount: number;
		swapCount: number;
		shaderCompileCount: number;
		shaderCompileErrors: string[];
		programLinkErrors: string[];
		glErrors: string[];
		frameDebug: string[];
		totalGlCalls: number;
		missingWglProcs: string[];
		recentGlCalls: string[];
	} | null {
		const ctx = this.glContexts.get(this.currentGlHandle);
		const bridge = ctx?.webgl2;
		if (!bridge) return null;
		const stats = bridge.getStats();
		return {
			...stats,
			totalGlCalls: this.totalGlCalls,
			missingWglProcs: [...this.lastGlProcMisses],
			recentGlCalls: [...this.recentGlCalls],
		};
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
		if (fn.startsWith('gl') || fn.startsWith('wgl') || fn === 'SwapBuffers') {
			const a0 =
				fn === 'glGetString' ||
				fn === 'glGetIntegerv' ||
				fn === 'glBindVertexArray' ||
				fn === 'wglMakeCurrent' ||
				fn === 'wglCreateContext' ||
				fn === 'wglCreateContextAttribsARB' ||
				fn === 'wglShareLists' ||
				fn === 'SwapBuffers' ||
				fn === 'wglSwapBuffers' ||
				fn === 'glCheckFramebufferStatus' ||
				fn === 'glClear' ||
				fn === 'glViewport' ||
				fn === 'glCreateShader' ||
				fn === 'glShaderSource' ||
				fn === 'glCompileShader' ||
				fn === 'glDeleteShader' ||
				fn === 'glAttachShader' ||
				fn === 'glLinkProgram' ||
				fn === 'glDeleteProgram' ||
				fn === 'glShaderBinary' ||
				fn === 'glProgramBinary'
					? readArg(cpu, 0)
					: undefined;
			const a1 =
				fn === 'wglMakeCurrent' ||
				fn === 'wglCreateContextAttribsARB' ||
				fn === 'wglShareLists' ||
				fn === 'glGetStringi' ||
				fn === 'glGenVertexArrays' ||
				fn === 'glAttachShader' ||
				fn === 'glShaderSource' ||
				fn === 'glShaderBinary'
					? readArg(cpu, 1)
					: undefined;
			this.recordGlCall(fn, a0, a1);
		}
		if (fn.startsWith('gl')) {
			const activeCtx = this.glContexts.get(this.currentGlHandle);
			if (activeCtx?.webgl2) {
				if (activeCtx.webgl2.dispatch(fn, cpu, mem, readArg, returnStdcall)) {
					return true;
				}
			}
		}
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
					const winSize = this.getWindowSize?.(hdc);
					const w = winSize && winSize.width > 0 ? winSize.width : this.defaultWidth;
					const h = winSize && winSize.height > 0 ? winSize.height : this.defaultHeight;
					const ctx = this.createGlContext(hdc, w, h, hglrc);
					this.currentGlHandle = ctx.handle;
				} else if (hglrc !== 0 && hdc !== 0) {
					const existing = this.glContexts.get(hglrc);
					if (existing) {
						existing.hdc = hdc;
						const winSize = this.getWindowSize?.(hdc);
						const targetW = winSize && winSize.width > 1 ? winSize.width : existing.width;
						const targetH = winSize && winSize.height > 1 ? winSize.height : existing.height;
						if (!existing.webgl2 && this.pendingWglBridgeState) {
							const bridge = WebGL2OpenGLBridge.tryCreate(targetW, targetH);
							if (bridge) {
								bridge.importWglState(this.pendingWglBridgeState);
								this.pendingWglBridgeState = null;
								existing.webgl2 = bridge;
								for (const other of this.glContexts.values()) {
									if (other !== existing && other.sharedGroupId === existing.sharedGroupId && !other.webgl2) {
										other.webgl2 = bridge;
									}
								}
							}
						}
						if (winSize && winSize.width > 1 && winSize.height > 1) {
							existing.webgl2?.resize(winSize.width, winSize.height);
							if (existing.width !== winSize.width || existing.height !== winSize.height) {
								existing.width = winSize.width;
								existing.height = winSize.height;
								existing.rgba = new Uint8Array(winSize.width * winSize.height * 4);
								existing.depth = new Float32Array(winSize.width * winSize.height);
								existing.depth.fill(existing.clearDepth);
								existing.viewportX = 0;
								existing.viewportY = 0;
								existing.viewportW = winSize.width;
								existing.viewportH = winSize.height;
							}
						}
					}
				}
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'wglDeleteContext': {
				const hglrc = readArg(cpu, 0) >>> 0;
				const ctx = this.glContexts.get(hglrc);
				this.glContexts.delete(hglrc);
				if (ctx?.webgl2 && !this.isBridgeReferenced(ctx.webgl2)) {
					ctx.webgl2.dispose();
				}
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
				if (!entry.thunkAddr && this.lastGlProcMisses.length < 32 && !this.lastGlProcMisses.includes(procName)) {
					this.lastGlProcMisses.push(procName);
				}
				returnStdcall(cpu, entry.thunkAddr, 1);
				return true;
			}
			case 'wglCreateContextAttribsARB': {
				// (hdc, hShareContext, attribList)
				const hdc = readArg(cpu, 0);
				const hShareContext = readArg(cpu, 1) >>> 0;
				const shareFrom = hShareContext !== 0 ? (this.glContexts.get(hShareContext) ?? null) : null;
				const winSize = this.getWindowSize?.(hdc);
				const w = winSize?.width ?? this.defaultWidth;
				const h = winSize?.height ?? this.defaultHeight;
				const ctx = this.createGlContext(hdc, w, h, undefined, shareFrom);
				returnStdcall(cpu, ctx.handle, 3);
				return true;
			}
			case 'wglChoosePixelFormatARB': {
				// (hdc, piAttribIList, pfAttribFList, nMaxFormats, piFormats, nNumFormats)
				const nMax = readArg(cpu, 3) | 0;
				const piFormats = readArg(cpu, 4) >>> 0;
				const nNumFormats = readArg(cpu, 5) >>> 0;
				if (piFormats !== 0 && nMax > 0) mem.writeU32(piFormats, 1);
				if (nNumFormats !== 0) mem.writeU32(nNumFormats, nMax > 0 ? 1 : 0);
				returnStdcall(cpu, 1, 6);
				return true;
			}
			case 'wglGetPixelFormatAttribivARB': {
				// (hdc, iPixelFormat, iLayerPlane, nAttributes, piAttributes, piValues)
				const nAttrs = Math.max(0, Math.min(256, readArg(cpu, 3) | 0));
				const piAttrs = readArg(cpu, 4) >>> 0;
				const piValues = readArg(cpu, 5) >>> 0;
				if (piAttrs !== 0 && piValues !== 0) {
					for (let i = 0; i < nAttrs; i++) {
						const attr = mem.readU32(piAttrs + i * 4) >>> 0;
						let val = 1;
						if (attr === 0x2014 /* WGL_COLOR_BITS_ARB */) val = 32;
						else if (attr === 0x2015 || attr === 0x2017 || attr === 0x2019 || attr === 0x201b) val = 8;
						else if (attr === 0x2022 /* WGL_DEPTH_BITS_ARB */) val = 24;
						else if (attr === 0x2023 /* WGL_STENCIL_BITS_ARB */) val = 8;
						else if (attr === 0x2003 /* WGL_ACCELERATION_ARB */) val = 0x2027 /* WGL_FULL_ACCELERATION_ARB */;
						else if (attr === 0x2013 /* WGL_PIXEL_TYPE_ARB */) val = 0x202b /* WGL_TYPE_RGBA_ARB */;
						mem.writeU32(piValues + i * 4, val >>> 0);
					}
				}
				returnStdcall(cpu, 1, 6);
				return true;
			}
			case 'wglSwapIntervalEXT': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'wglGetExtensionsStringARB':
			case 'wglGetExtensionsStringEXT': {
				let addr = this.glStringCache.get(0x70001);
				if (addr === undefined) {
					addr = mem.allocStaticStringA(
						'WGL_ARB_create_context WGL_ARB_create_context_profile WGL_ARB_pixel_format WGL_EXT_swap_control WGL_ARB_extensions_string',
					);
					this.glStringCache.set(0x70001, addr);
				}
				returnStdcall(cpu, addr, fn === 'wglGetExtensionsStringARB' ? 1 : 0);
				return true;
			}
			case 'wglShareLists': {
				// (hglrc1, hglrc2)
				const hglrc1 = readArg(cpu, 0) >>> 0;
				const hglrc2 = readArg(cpu, 1) >>> 0;
				const ctx1 = this.glContexts.get(hglrc1);
				const ctx2 = this.glContexts.get(hglrc2);
				if (!ctx1 || !ctx2) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (ctx1 !== ctx2) {
					if (ctx1.webgl2 && ctx1.webgl2 !== ctx2.webgl2) {
						const oldBridge = ctx2.webgl2;
						let nextObj = Math.max(ctx1.nextGlObjectId, ctx2.nextGlObjectId);
						if (oldBridge) {
							const primaryState = ctx1.webgl2.exportWglState();
							const oldState = oldBridge.exportWglState();
							const shadersById = new Map<number, WglShaderSnapshot>();
							for (const s of primaryState.shaders) {
								const id = s.id >>> 0;
								if (id !== 0) shadersById.set(id, s);
							}
							let hasNewEntries = false;
							const collidedShaders: number[] = [];
							for (const s of oldState.shaders) {
								const id = s.id >>> 0;
								if (id === 0) continue;
								if (!shadersById.has(id)) {
									shadersById.set(id, s);
									hasNewEntries = true;
								} else {
									collidedShaders.push(id);
								}
							}
							const programsById = new Map<number, WglProgramSnapshot>();
							for (const p of primaryState.programs) {
								const id = p.id >>> 0;
								if (id !== 0) programsById.set(id, p);
							}
							const collidedPrograms: number[] = [];
							for (const p of oldState.programs) {
								const id = p.id >>> 0;
								if (id === 0) continue;
								if (!programsById.has(id)) {
									programsById.set(id, p);
									hasNewEntries = true;
								} else {
									collidedPrograms.push(id);
								}
							}
							const vaoSet = new Set<number>();
							for (const rawId of primaryState.vaos) {
								const id = rawId >>> 0;
								if (id !== 0) vaoSet.add(id);
							}
							const collidedVaos: number[] = [];
							for (const rawId of oldState.vaos) {
								const id = rawId >>> 0;
								if (id === 0) continue;
								if (!vaoSet.has(id)) {
									vaoSet.add(id);
									hasNewEntries = true;
								} else {
									collidedVaos.push(id);
								}
							}
							if (collidedShaders.length > 0 || collidedPrograms.length > 0 || collidedVaos.length > 0) {
								console.warn(
									`[wglShareLists] ID collision merging hglrc=0x${hglrc2.toString(16)} into hglrc=0x${hglrc1.toString(16)}; keeping primary IDs (shaders=[${collidedShaders.join(',')}], programs=[${collidedPrograms.join(',')}], vaos=[${collidedVaos.join(',')}])`,
								);
							}
							const mergedNextId = Math.max(
								primaryState.nextId >>> 0,
								oldState.nextId >>> 0,
								nextObj,
							);
							if ((oldState.nextId >>> 0) > (primaryState.nextId >>> 0)) {
								hasNewEntries = true;
							}
							const mergeById = <T extends { id: number }>(
								primary: T[] | undefined,
								secondary: T[] | undefined,
							): T[] | undefined => {
								if (primary === undefined && secondary === undefined) return undefined;
								const byId = new Map<number, T>();
								for (const item of primary ?? []) {
									const id = item.id >>> 0;
									if (id !== 0) byId.set(id, item);
								}
								for (const item of secondary ?? []) {
									const id = item.id >>> 0;
									if (id === 0) continue;
									if (!byId.has(id)) {
										byId.set(id, item);
										hasNewEntries = true;
									}
								}
								return Array.from(byId.values());
							};
							const mergedFramebuffers = mergeById(primaryState.framebuffers, oldState.framebuffers);
							const mergedRenderbuffers = mergeById(primaryState.renderbuffers, oldState.renderbuffers);
							const mergedTextures = mergeById(primaryState.textures, oldState.textures);
							const mergedBuffers = mergeById(primaryState.buffers, oldState.buffers);
							const mergedSamplers = mergeById(primaryState.samplers, oldState.samplers);

							if (hasNewEntries) {
								const mergedState: WglBridgeStateSnapshot = {
									nextId: mergedNextId,
									shaders: Array.from(shadersById.values()),
									programs: Array.from(programsById.values()),
									vaos: Array.from(vaoSet.values()),
									boundVao: (primaryState.boundVao >>> 0) || (oldState.boundVao >>> 0),
									...(mergedFramebuffers !== undefined ? { framebuffers: mergedFramebuffers } : {}),
									...(mergedRenderbuffers !== undefined ? { renderbuffers: mergedRenderbuffers } : {}),
									...(mergedTextures !== undefined ? { textures: mergedTextures } : {}),
									...(mergedBuffers !== undefined ? { buffers: mergedBuffers } : {}),
									...(mergedSamplers !== undefined ? { samplers: mergedSamplers } : {}),
								};
								ctx1.webgl2.importWglState(mergedState);
							}
							nextObj = Math.max(nextObj, mergedNextId);
						}
						ctx2.webgl2 = ctx1.webgl2;
						ctx1.nextGlObjectId = nextObj;
						ctx2.nextGlObjectId = nextObj;
						if (oldBridge && !this.isBridgeReferenced(oldBridge, ctx2)) {
							oldBridge.dispose();
						}
					} else if (ctx2.webgl2 && !ctx1.webgl2) {
						ctx1.webgl2 = ctx2.webgl2;
						const nextObj = Math.max(ctx1.nextGlObjectId, ctx2.nextGlObjectId);
						ctx1.nextGlObjectId = nextObj;
						ctx2.nextGlObjectId = nextObj;
					}
					ctx2.sharedGroupId = ctx1.sharedGroupId;
					ctx2.textures = ctx1.textures;
					const nextTex = Math.max(ctx1.nextTextureId, ctx2.nextTextureId);
					ctx1.nextTextureId = nextTex;
					ctx2.nextTextureId = nextTex;
				}
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'glReadPixels': {
				// (x, y, width, height, format, type, pixels)
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = Math.min(8192, Math.max(0, readArg(cpu, 2) | 0));
				const height = Math.min(8192, Math.max(0, readArg(cpu, 3) | 0));
				const format = readArg(cpu, 4) >>> 0;
				const pPixels = readArg(cpu, 6) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (pPixels !== 0 && width > 0 && height > 0) {
					const bpp =
						format === 0x1907 || format === 0x80e0
							? 3
							: format === 0x1906 || format === 0x1903 || format === 0x1909
								? 1
								: 4;
					for (let row = 0; row < height; row++) {
						const sy = y + row;
						if (sy < 0 || sy >= ctx.height) continue;
						for (let col = 0; col < width; col++) {
							const sx = x + col;
							if (sx < 0 || sx >= ctx.width) continue;
							const si = (sy * ctx.width + sx) * 4;
							const di = (pPixels + (row * width + col) * bpp) >>> 0;
							if (bpp === 1) {
								mem.writeU8(di, format === 0x1906 ? ctx.rgba[si + 3] : ctx.rgba[si]);
							} else if (bpp === 3) {
								if (format === 0x80e0) {
									mem.writeU8(di, ctx.rgba[si + 2]);
									mem.writeU8(di + 1, ctx.rgba[si + 1]);
									mem.writeU8(di + 2, ctx.rgba[si]);
								} else {
									mem.writeU8(di, ctx.rgba[si]);
									mem.writeU8(di + 1, ctx.rgba[si + 1]);
									mem.writeU8(di + 2, ctx.rgba[si + 2]);
								}
							} else if (format === 0x80e1) {
								mem.writeU8(di, ctx.rgba[si + 2]);
								mem.writeU8(di + 1, ctx.rgba[si + 1]);
								mem.writeU8(di + 2, ctx.rgba[si]);
								mem.writeU8(di + 3, ctx.rgba[si + 3]);
							} else {
								mem.writeU8(di, ctx.rgba[si]);
								mem.writeU8(di + 1, ctx.rgba[si + 1]);
								mem.writeU8(di + 2, ctx.rgba[si + 2]);
								mem.writeU8(di + 3, ctx.rgba[si + 3]);
							}
						}
					}
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'glTexParameterf':
			case 'glTexParameterfv':
			case 'glPolygonMode':
			case 'glPolygonOffset':
			case 'glStencilFunc':
			case 'glStencilMask':
			case 'glStencilOp':
			case 'glClearStencil':
			case 'glColorMask':
			case 'glReadBuffer':
			case 'glCopyTexSubImage2D':
			case 'glGetTexImage': {
				const gl11Arity: Record<string, number> = {
					glTexParameterf: 3, glTexParameterfv: 3, glPolygonMode: 2, glPolygonOffset: 2,
					glStencilFunc: 3, glStencilMask: 1, glStencilOp: 3, glClearStencil: 1,
					glColorMask: 4, glReadBuffer: 1, glCopyTexSubImage2D: 8, glGetTexImage: 5,
				};
				returnStdcall(cpu, 0, gl11Arity[fn] ?? 1);
				return true;
			}
			case 'wglSwapBuffers':
			case 'SwapBuffers': {
				const hdc = readArg(cpu, 0);
				const ctx = this.getOrCreateActiveGlContext();
				const targetDc = hdc || ctx.hdc;
				if (ctx.webgl2) {
					// Read the rendered frame BEFORE resizing so a window size change
					// does not clear the WebGL2 drawing buffer before presentToRgba().
					const frame = ctx.webgl2.presentToRgba();
					const winSize = this.getWindowSize?.(targetDc);
					if (winSize && winSize.width > 0 && winSize.height > 0) {
						ctx.webgl2.resize(winSize.width, winSize.height);
					}
					this.emitPresent({
						rgba: frame.rgba,
						width: frame.width,
						height: frame.height,
						hwnd: targetDc,
						api: 'opengl',
					});
				} else {
					this.emitPresent({
						rgba: ctx.rgba,
						width: ctx.width,
						height: ctx.height,
						hwnd: targetDc,
						api: 'opengl',
					});
				}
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
					else if (name === GL_RENDERER) text = 'vibeOS OpenGL 3.3 Software Rasterizer';
					else if (name === GL_VERSION) text = '3.3.0 vibeOS-1.0';
					else if (name === 0x8b8c /* GL_SHADING_LANGUAGE_VERSION */) text = '3.30 vibeOS-1.0';
					else if (name === GL_EXTENSIONS) {
						text =
							'GL_ARB_multitexture GL_EXT_bgra GL_ARB_texture_non_power_of_two GL_ARB_framebuffer_object GL_ARB_vertex_buffer_object GL_ARB_vertex_array_object GL_ARB_shader_objects GL_ARB_vertex_shader GL_ARB_fragment_shader';
					}
					addr = mem.allocStaticStringA(text);
					this.glStringCache.set(name, addr);
				}
				returnStdcall(cpu, addr, 1);
				return true;
			}
			case 'glGetStringi': {
				const idx = readArg(cpu, 1) >>> 0;
				const exts = [
					'GL_ARB_framebuffer_object',
					'GL_ARB_vertex_buffer_object',
					'GL_ARB_vertex_array_object',
					'GL_ARB_shader_objects',
					'GL_ARB_texture_non_power_of_two',
					'GL_EXT_bgra',
					'GL_ARB_uniform_buffer_object',
					'GL_ARB_instanced_arrays',
					'GL_ARB_map_buffer_range',
					'GL_ARB_sampler_objects',
				];
				const text = exts[idx] ?? '';
				const key = 0x71000 + idx;
				let addr = this.glStringCache.get(key);
				if (addr === undefined) {
					addr = mem.allocStaticStringA(text);
					this.glStringCache.set(key, addr);
				}
				returnStdcall(cpu, addr, 2);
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
					} else if (pname === 0x0d3a) {
						// GL_MAX_VIEWPORT_DIMS
						mem.writeU32(params, 2048);
						mem.writeU32(params + 4, 2048);
					} else if (pname === 0x84e8) {
						// GL_MAX_RENDERBUFFER_SIZE
						mem.writeU32(params, 2048);
					} else if (pname === 0x8869) {
						// GL_MAX_VERTEX_ATTRIBS
						mem.writeU32(params, 16);
					} else if (pname === 0x8b4a || pname === 0x8b49) {
						// GL_MAX_VERTEX_UNIFORM_COMPONENTS / GL_MAX_FRAGMENT_UNIFORM_COMPONENTS
						mem.writeU32(params, 1024);
					} else if (pname === 0x8ca6 || pname === 0x8ca7 || pname === 0x8ca8 || pname === 0x8ca9) {
						// GL_FRAMEBUFFER_BINDING / RENDERBUFFER_BINDING / DRAW / READ_FRAMEBUFFER_BINDING
						mem.writeU32(params, 0);
					} else if (pname === 0x8574 || pname === 0x8894 || pname === 0x8895 || pname === 0x8b8d || pname === 0x85b5) {
						// GL_ARRAY_BUFFER_BINDING / ELEMENT_ARRAY_BUFFER_BINDING / CURRENT_PROGRAM / VERTEX_ARRAY_BINDING
						mem.writeU32(params, pname === 0x85b5 ? ctx.boundVao : 0);
					} else if (pname === 0x9126) {
						// GL_CONTEXT_PROFILE_MASK -> GL_CONTEXT_COMPATIBILITY_PROFILE_BIT (2)
						mem.writeU32(params, 2);
					} else if (pname === 0x0d56) {
						// GL_DEPTH_BITS
						mem.writeU32(params, 24);
					} else if (pname === 0x0ba0) {
						// GL_MATRIX_MODE
						mem.writeU32(params, ctx.matrixMode);
					} else if (pname === 0x8069) {
						// GL_TEXTURE_BINDING_2D
						mem.writeU32(params, ctx.boundTexture2D);
					} else if (pname === 0x821b /* GL_MAJOR_VERSION */) {
						mem.writeU32(params, 3);
					} else if (pname === 0x821c /* GL_MINOR_VERSION */) {
						mem.writeU32(params, 3);
					} else if (pname === 0x821d /* GL_NUM_EXTENSIONS */) {
						mem.writeU32(params, 10);
					} else {
						mem.writeU32(params, 0);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGenVertexArrays': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const idsPtr = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (idsPtr !== 0) {
					for (let i = 0; i < n; i++) {
						const id = ctx.nextGlObjectId++;
						ctx.vaos.add(id);
						this.glVaos.add(id);
						mem.writeU32(idsPtr + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteVertexArrays': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const idsPtr = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (idsPtr !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(idsPtr + i * 4) >>> 0;
						ctx.vaos.delete(id);
						this.glVaos.delete(id);
						if (ctx.boundVao === id) ctx.boundVao = 0;
						if (this.glBoundVao === id) this.glBoundVao = 0;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindVertexArray': {
				const ctx = this.getOrCreateActiveGlContext();
				const id = readArg(cpu, 0) >>> 0;
				ctx.boundVao = id;
				this.glBoundVao = id;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsVertexArray': {
				const ctx = this.getOrCreateActiveGlContext();
				const id = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, id !== 0 && ctx.vaos.has(id) ? 1 : 0, 1);
				return true;
			}
			case 'glGenBuffers':
			case 'glGenFramebuffers':
			case 'glGenRenderbuffers':
			case 'glGenQueries':
			case 'glGenSamplers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const idsPtr = readArg(cpu, 1) >>> 0;
				const ctx = this.getOrCreateActiveGlContext();
				if (idsPtr !== 0) {
					for (let i = 0; i < n; i++) {
						mem.writeU32(idsPtr + i * 4, ctx.nextGlObjectId++);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCreateShader': {
				const ctx = this.getOrCreateActiveGlContext();
				const type = readArg(cpu, 0) >>> 0;
				const id = ctx.nextGlObjectId++;
				this.glShaders.set(id, { id, type, source: '', compiled: false });
				returnStdcall(cpu, id, 1);
				return true;
			}
			case 'glShaderSource': {
				const id = readArg(cpu, 0) >>> 0;
				const count = readArg(cpu, 1) | 0;
				const ppStrings = readArg(cpu, 2) >>> 0;
				const pLengths = readArg(cpu, 3) >>> 0;
				const rec = this.glShaders.get(id);
				if (rec && count > 0 && ppStrings !== 0) {
					let combined = '';
					for (let i = 0; i < count; i++) {
						const pStr = mem.readU32(ppStrings + i * 4) >>> 0;
						if (pStr === 0) continue;
						const len = pLengths !== 0 ? mem.readI32(pLengths + i * 4) : -1;
						if (len >= 0) {
							const bytes = mem.readBytes(pStr, len);
							combined += new TextDecoder('latin1').decode(bytes);
						} else {
							combined += mem.readCString(pStr, 512 * 1024);
						}
					}
					rec.source = combined;
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCompileShader': {
				const id = readArg(cpu, 0) >>> 0;
				const rec = this.glShaders.get(id);
				if (rec) rec.compiled = true;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDeleteShader': {
				const id = readArg(cpu, 0) >>> 0;
				this.glShaders.delete(id);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsShader': {
				const id = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, this.glShaders.has(id) ? 1 : 0, 1);
				return true;
			}
			case 'glCreateProgram': {
				const ctx = this.getOrCreateActiveGlContext();
				const id = ctx.nextGlObjectId++;
				this.glPrograms.set(id, {
					id,
					attachedShaders: [],
					attribLocations: new Map(),
					fragDataLocations: new Map(),
					linked: false,
				});
				returnStdcall(cpu, id, 0);
				return true;
			}
			case 'glAttachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.glPrograms.get(progId);
				if (prog && !prog.attachedShaders.includes(shaderId)) {
					prog.attachedShaders.push(shaderId);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDetachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.glPrograms.get(progId);
				if (prog) {
					prog.attachedShaders = prog.attachedShaders.filter((s) => s !== shaderId);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindAttribLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const index = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				const prog = this.glPrograms.get(progId);
				if (prog && pName !== 0) {
					prog.attribLocations.set(mem.readCString(pName, 256), index);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glBindFragDataLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const colorNumber = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				const prog = this.glPrograms.get(progId);
				if (prog && pName !== 0) {
					prog.fragDataLocations.set(mem.readCString(pName, 256), colorNumber);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glLinkProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				const prog = this.glPrograms.get(progId);
				if (prog) prog.linked = true;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDeleteProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				this.glPrograms.delete(progId);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, this.glPrograms.has(progId) ? 1 : 0, 1);
				return true;
			}
			case 'glGetShaderiv':
			case 'glGetProgramiv': {
				const pname = readArg(cpu, 1) >>> 0;
				const params = readArg(cpu, 2) >>> 0;
				if (params !== 0) {
					// GL_COMPILE_STATUS (0x8b81), GL_LINK_STATUS (0x8b82), GL_VALIDATE_STATUS (0x8b83)
					const val = pname === 0x8b81 || pname === 0x8b82 || pname === 0x8b83 ? 1 : 0;
					mem.writeU32(params, val);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetShaderInfoLog':
			case 'glGetProgramInfoLog': {
				const maxLen = readArg(cpu, 1) | 0;
				const lengthPtr = readArg(cpu, 2) >>> 0;
				const infoLog = readArg(cpu, 3) >>> 0;
				if (lengthPtr !== 0) mem.writeU32(lengthPtr, 0);
				if (infoLog !== 0 && maxLen > 0) mem.writeU8(infoLog, 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCheckFramebufferStatus': {
				returnStdcall(cpu, 0x8cd5 /* GL_FRAMEBUFFER_COMPLETE */, 1);
				return true;
			}
			case 'glGetError': {
				const ctx = this.getOrCreateActiveGlContext();
				const err = ctx.lastError;
				ctx.lastError = 0;
				returnStdcall(cpu, err, 0);
				return true;
			}
			default: {
				// Keep software opengl32.dll stdcall stack balanced for GL3/GLES2
				// entrypoints when WebGL2 is unavailable (e.g. headless Node) or no
				// WebGL2 bridge is bound on the active context.
				const gl3FallbackArity: Record<string, number> = {
					glActiveTexture: 1, glAttachShader: 2, glBeginQuery: 2,
					glBindAttribLocation: 3, glBindBuffer: 2, glBindBufferBase: 3,
					glBindBufferRange: 5, glBindFragDataLocation: 3, glBindFramebuffer: 2,
					glBindRenderbuffer: 2, glBindSampler: 2, glBindVertexArray: 1,
					glBlendColor: 4, glBlendEquation: 1, glBlendEquationSeparate: 2,
					glBlendFuncSeparate: 4, glBlitFramebuffer: 10, glBufferData: 4,
					glBufferSubData: 4, glCheckFramebufferStatus: 1, glClearBufferfi: 4,
					glClearBufferfv: 3, glClearBufferiv: 3, glClearBufferuiv: 3,
					glClearDepthf: 1, glClientWaitSync: 4, glColorMaski: 5,
					glCompileShader: 1, glCompressedTexImage2D: 8, glCompressedTexSubImage2D: 9,
					glCopyTexImage2D: 8, glCreateProgram: 0, glCreateShader: 1,
					glDebugMessageCallback: 2, glDebugMessageCallbackARB: 2,
					glDebugMessageControl: 6, glDebugMessageControlARB: 6,
					glDeleteBuffers: 2, glDeleteFramebuffers: 2, glDeleteProgram: 1,
					glDeleteQueries: 2, glDeleteRenderbuffers: 2, glDeleteSamplers: 2,
					glDeleteShader: 1, glDeleteSync: 1, glDeleteVertexArrays: 2,
					glDepthRange: 4, glDepthRangef: 2, glDetachShader: 2,
					glDisableVertexAttribArray: 1, glDrawArraysInstanced: 4, glDrawBuffer: 1,
					glDrawBuffers: 2, glDrawElementsInstanced: 5, glDrawRangeElements: 6,
					glEnableVertexAttribArray: 1, glEndQuery: 1, glFenceSync: 2,
					glFlushMappedBufferRange: 3, glFramebufferRenderbuffer: 4,
					glFramebufferTexture2D: 5, glFramebufferTextureLayer: 5,
					glGenBuffers: 2, glGenerateMipmap: 1, glGenFramebuffers: 2,
					glGenQueries: 2, glGenRenderbuffers: 2, glGenSamplers: 2,
					glGenVertexArrays: 2, glGetActiveAttrib: 7, glGetActiveUniform: 7,
					glGetAttachedShaders: 4, glGetAttribLocation: 2, glGetBooleanv: 2,
					glGetBufferParameteriv: 3, glGetFloatv: 2, glGetFragDataLocation: 2,
					glGetFramebufferAttachmentParameteriv: 4, glGetProgramInfoLog: 4,
					glGetProgramiv: 3, glGetQueryObjecti64v: 3, glGetQueryObjectiv: 3,
					glGetQueryObjectui64v: 3, glGetQueryObjectuiv: 3,
					glGetRenderbufferParameteriv: 3, glGetShaderInfoLog: 4,
					glGetShaderPrecisionFormat: 4, glGetShaderSource: 4, glGetShaderiv: 3,
					glGetSynciv: 5, glGetTexParameterfv: 3, glGetTexParameteriv: 3,
					glGetUniformBlockIndex: 2, glGetUniformLocation: 2, glGetUniformfv: 3,
					glGetUniformiv: 3, glGetVertexAttribPointerv: 3, glGetVertexAttribfv: 3,
					glGetVertexAttribiv: 3, glHint: 2, glInvalidateFramebuffer: 3,
					glIsBuffer: 1, glIsEnabled: 1, glIsFramebuffer: 1, glIsProgram: 1,
					glIsRenderbuffer: 1, glIsShader: 1, glIsSync: 1, glIsTexture: 1,
					glIsVertexArray: 1, glLineWidth: 1, glLinkProgram: 1,
					glMapBuffer: 2, glMapBufferRange: 4, glObjectLabel: 4, glPointSize: 1,
					glPopDebugGroup: 0, glPushDebugGroup: 4, glQueryCounter: 2,
					glReleaseShaderCompiler: 0, glRenderbufferStorage: 4,
					glRenderbufferStorageMultisample: 5, glSampleCoverage: 2,
					glSamplerParameterf: 3, glSamplerParameteri: 3, glShaderBinary: 5,
					glShaderSource: 4, glStencilFuncSeparate: 4, glStencilMaskSeparate: 2,
					glStencilOpSeparate: 4, glTexImage3D: 10, glTexParameteriv: 3,
					glTexStorage2D: 5, glTexStorage3D: 6, glTexSubImage3D: 11,
					glUniform1f: 2, glUniform1fv: 3, glUniform1i: 2, glUniform1iv: 3,
					glUniform1uiv: 3, glUniform2f: 3, glUniform2fv: 3, glUniform2i: 3,
					glUniform2iv: 3, glUniform2uiv: 3, glUniform3f: 4, glUniform3fv: 3,
					glUniform3i: 4, glUniform3iv: 3, glUniform3uiv: 3, glUniform4f: 5,
					glUniform4fv: 3, glUniform4i: 5, glUniform4iv: 3, glUniform4uiv: 3,
					glUniformBlockBinding: 3, glUniformMatrix2fv: 4, glUniformMatrix3fv: 4,
					glUniformMatrix4fv: 4, glUnmapBuffer: 1, glUseProgram: 1,
					glValidateProgram: 1, glVertexAttrib1f: 2, glVertexAttrib1fv: 2,
					glVertexAttrib2f: 3, glVertexAttrib2fv: 2, glVertexAttrib3f: 4,
					glVertexAttrib3fv: 2, glVertexAttrib4f: 5, glVertexAttrib4fv: 2,
					glVertexAttribDivisor: 2, glVertexAttribIPointer: 5,
					glVertexAttribPointer: 6, glWaitSync: 4,
				};
				if (fn in gl3FallbackArity) {
					returnStdcall(cpu, 0, gl3FallbackArity[fn]);
					return true;
				}
				return false;
			}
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
		device: number;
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
		const deviceMethods = [
			...dxgiObj,
			'GetAdapter',
			'CreateSurface',
			'QueryResourceResidency',
			'SetGPUThreadPriority',
			'GetGPUThreadPriority',
		];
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
			device: this.registerComVtable(mem, 'dxgi.dll', 'IDXGIDevice', deviceMethods),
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
			scissorX: 0,
			scissorY: 0,
			scissorW: this.defaultWidth,
			scissorH: this.defaultHeight,
			scissorEnabled: false,
			topology: D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST,
			vbAddr: 0,
			vbStride: 0,
			vbOffset: 0,
			ibAddr: 0,
			ibFormat: 57, // DXGI_FORMAT_R16_UINT
			ibOffset: 0,
			vsAddr: 0,
			psAddr: 0,
			ilAddr: 0,
			vsConstantBuffers: [],
			psConstantBuffers: [],
			psSrvs: [],
			blendStateAddr: 0,
			depthStencilStateAddr: 0,
			rasterizerStateAddr: 0,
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
			case 'IDXGISwapChain::QueryInterface':
			case 'IDXGIDevice::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::AddRef':
			case 'IDXGIAdapter::AddRef':
			case 'IDXGISwapChain::AddRef':
			case 'IDXGIDevice::AddRef': {
				returnStdcall(cpu, 2, 1);
				return true;
			}
			case 'IDXGIFactory::Release':
			case 'IDXGIAdapter::Release':
			case 'IDXGISwapChain::Release':
			case 'IDXGIDevice::Release': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDXGIDevice::GetAdapter': {
				const ppAdapter = readArg(cpu, 1);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppAdapter !== 0) mem.writeU32(ppAdapter, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIDevice::SetGPUThreadPriority': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIDevice::GetGPUThreadPriority': {
				const pPriority = readArg(cpu, 1);
				if (pPriority !== 0) mem.writeU32(pPriority, 0);
				returnStdcall(cpu, S_OK, 2);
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
			case 'IDXGIAdapter::EnumOutputs': {
				// (this, Output, ppOutput)
				const ppOut = readArg(cpu, 2);
				if (ppOut !== 0) mem.writeU32(ppOut, 0);
				returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 3);
				return true;
			}
			case 'IDXGIAdapter::GetParent': {
				// (this, riid, ppParent) -> IDXGIFactory
				const ppParent = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				if (ppParent !== 0) mem.writeU32(ppParent, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIDevice::GetParent': {
				// (this, riid, ppParent) -> IDXGIAdapter
				const ppParent = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppParent !== 0) mem.writeU32(ppParent, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIAdapter::CheckInterfaceSupport': {
				// (this, InterfaceName, pUMDVersion)
				const pVer = readArg(cpu, 2);
				if (pVer !== 0) mem.zero(pVer, 8);
				returnStdcall(cpu, S_OK, 3);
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
					fn.startsWith('IDXGIDevice::') ||
					fn.startsWith('IDXGISwapChain::')
				) {
					const dxgiArity: Record<string, number> = {
						QueryInterface: 3, AddRef: 1, Release: 1,
						SetPrivateData: 4, SetPrivateDataInterface: 3, GetPrivateData: 4, GetParent: 3,
						EnumAdapters: 3, EnumAdapters1: 3, MakeWindowAssociation: 3, GetWindowAssociation: 2,
						CreateSwapChain: 4, CreateSoftwareAdapter: 3, IsCurrent: 1,
						EnumOutputs: 3, GetDesc: 2, CheckInterfaceSupport: 3,
						GetAdapter: 2, CreateSurface: 6, QueryResourceResidency: 4,
						SetGPUThreadPriority: 2, GetGPUThreadPriority: 2,
						GetDevice: 3, Present: 3, GetBuffer: 4, SetFullscreenState: 3,
						GetFullscreenState: 3, ResizeBuffers: 6, ResizeTarget: 2,
						GetContainingOutput: 2, GetFrameStatistics: 2, GetLastPresentCount: 2,
					};
					const method = fn.slice(fn.indexOf('::') + 2);
					returnStdcall(cpu, S_OK, dxgiArity[method] ?? 1);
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
				// (this, pResource, pDesc, ppSRView)
				const resourceAddr = readArg(cpu, 1) >>> 0;
				const ppSrv = readArg(cpu, 3);
				const vt = this.ensureD3D11Vtables(mem);
				const srvAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(srvAddr, { addr: srvAddr, refCount: 1, kind: 'srv', resourceAddr });
				if (ppSrv !== 0) mem.writeU32(ppSrv, srvAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateVertexShader': {
				const pBytecode = readArg(cpu, 1) >>> 0;
				const bytecodeLen = Math.min(262144, readArg(cpu, 2) >>> 0);
				const ppVs = readArg(cpu, 4);
				const vt = this.ensureD3D11Vtables(mem);
				const vsAddr = this.allocComObject(mem, vt.resource);
				const bytecode = pBytecode !== 0 && bytecodeLen > 0 ? new Uint8Array(mem.readBytes(pBytecode, bytecodeLen)) : undefined;
				this.d3d11Generics.set(vsAddr, { addr: vsAddr, refCount: 1, kind: 'vs', bytecode });
				if (ppVs !== 0) mem.writeU32(ppVs, vsAddr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'ID3D11Device::CreatePixelShader': {
				const pBytecode = readArg(cpu, 1) >>> 0;
				const bytecodeLen = Math.min(262144, readArg(cpu, 2) >>> 0);
				const ppPs = readArg(cpu, 4);
				const vt = this.ensureD3D11Vtables(mem);
				const psAddr = this.allocComObject(mem, vt.resource);
				const bytecode = pBytecode !== 0 && bytecodeLen > 0 ? new Uint8Array(mem.readBytes(pBytecode, bytecodeLen)) : undefined;
				this.d3d11Generics.set(psAddr, { addr: psAddr, refCount: 1, kind: 'ps', bytecode });
				if (ppPs !== 0) mem.writeU32(ppPs, psAddr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'ID3D11Device::CreateInputLayout': {
				// (this, pInputElementDescs, NumElements, pShaderBytecodeWithInputSignature, BytecodeLength, ppInputLayout)
				const pDescs = readArg(cpu, 1) >>> 0;
				const numElems = Math.min(32, readArg(cpu, 2) >>> 0);
				const ppIl = readArg(cpu, 5);
				const elements: D3D11InputElement[] = [];
				let runningOffset = 0;
				if (pDescs !== 0) {
					for (let i = 0; i < numElems; i++) {
						const base = pDescs + i * 28;
						const pSem = mem.readU32(base) >>> 0;
						const semantic = pSem !== 0 ? mem.readCString(pSem, 64).toUpperCase() : '';
						const semanticIndex = mem.readU32(base + 4) >>> 0;
						const format = mem.readU32(base + 8) >>> 0;
						const inputSlot = mem.readU32(base + 12) >>> 0;
						const rawOff = mem.readU32(base + 16) >>> 0;
						const alignedByteOffset = rawOff === 0xffff_ffff ? runningOffset : rawOff;
						elements.push({ semantic, semanticIndex, format, inputSlot, alignedByteOffset });
						const elemBytes = format === 2 ? 16 : format === 6 ? 12 : format === 16 ? 8 : 4;
						runningOffset = alignedByteOffset + elemBytes;
					}
				}
				const vt = this.ensureD3D11Vtables(mem);
				const ilAddr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(ilAddr, { addr: ilAddr, refCount: 1, kind: 'il', elements });
				if (ppIl !== 0) mem.writeU32(ppIl, ilAddr);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'ID3D11Device::CreateBlendState': {
				const pDesc = readArg(cpu, 1) >>> 0;
				const ppState = readArg(cpu, 2);
				const blendEnabled = pDesc !== 0 ? mem.readU32(pDesc + 8) !== 0 : false;
				const vt = this.ensureD3D11Vtables(mem);
				const addr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(addr, { addr, refCount: 1, kind: 'blend', blendEnabled });
				if (ppState !== 0) mem.writeU32(ppState, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11Device::CreateDepthStencilState': {
				const pDesc = readArg(cpu, 1) >>> 0;
				const ppState = readArg(cpu, 2);
				const depthTest = pDesc !== 0 ? mem.readU32(pDesc) !== 0 : true;
				const depthMask = pDesc !== 0 ? mem.readU32(pDesc + 4) !== 0 : true;
				const vt = this.ensureD3D11Vtables(mem);
				const addr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(addr, { addr, refCount: 1, kind: 'depth', depthTest, depthMask });
				if (ppState !== 0) mem.writeU32(ppState, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11Device::CreateRasterizerState': {
				const pDesc = readArg(cpu, 1) >>> 0;
				const ppState = readArg(cpu, 2);
				const cullMode = pDesc !== 0 ? mem.readU32(pDesc + 4) >>> 0 : 3;
				const vt = this.ensureD3D11Vtables(mem);
				const addr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(addr, { addr, refCount: 1, kind: 'raster', cullEnabled: cullMode !== 1 });
				if (ppState !== 0) mem.writeU32(ppState, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11Device::CreateSamplerState': {
				const ppState = readArg(cpu, 2);
				const vt = this.ensureD3D11Vtables(mem);
				const addr = this.allocComObject(mem, vt.resource);
				this.d3d11Generics.set(addr, { addr, refCount: 1, kind: 'sampler' });
				if (ppState !== 0) mem.writeU32(ppState, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11DeviceContext::VSSetConstantBuffers':
			case 'ID3D11DeviceContext::PSSetConstantBuffers': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const startSlot = readArg(cpu, 1) >>> 0;
				const num = Math.min(14, readArg(cpu, 2) >>> 0);
				const ppBufs = readArg(cpu, 3) >>> 0;
				if (ctx && ppBufs !== 0) {
					const arr = fn.startsWith('ID3D11DeviceContext::VS') ? ctx.vsConstantBuffers : ctx.psConstantBuffers;
					for (let i = 0; i < num; i++) {
						arr[startSlot + i] = mem.readU32(ppBufs + i * 4) >>> 0;
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::PSSetShaderResources': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const startSlot = readArg(cpu, 1) >>> 0;
				const num = Math.min(16, readArg(cpu, 2) >>> 0);
				const ppSrvs = readArg(cpu, 3) >>> 0;
				if (ctx && ppSrvs !== 0) {
					for (let i = 0; i < num; i++) {
						ctx.psSrvs[startSlot + i] = mem.readU32(ppSrvs + i * 4) >>> 0;
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::OMSetBlendState': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.blendStateAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::OMSetDepthStencilState': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.depthStencilStateAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::RSSetState': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.rasterizerStateAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 2);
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
			case 'ID3D11DeviceContext::OMGetRenderTargets': {
				// (this, NumViews, ppRenderTargetViews, ppDepthStencilView)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 1) >>> 0;
				const ppRtvs = readArg(cpu, 2);
				const ppDsv = readArg(cpu, 3);
				if (ppRtvs !== 0) {
					for (let i = 0; i < num; i++) {
						mem.writeU32(ppRtvs + i * 4, ctx && i < ctx.rtvAddrs.length ? ctx.rtvAddrs[i] : 0);
					}
				}
				if (ppDsv !== 0) mem.writeU32(ppDsv, 0);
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
			case 'ID3D11DeviceContext::RSGetViewports': {
				// (this, pNumViewports, pViewports)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const pNum = readArg(cpu, 1);
				const pVp = readArg(cpu, 2);
				if (pNum !== 0) {
					if (pVp === 0) {
						mem.writeU32(pNum, 1);
					} else if (mem.readU32(pNum) > 0 && ctx) {
						mem.writeF32(pVp, ctx.viewportX);
						mem.writeF32(pVp + 4, ctx.viewportY);
						mem.writeF32(pVp + 8, ctx.viewportW);
						mem.writeF32(pVp + 12, ctx.viewportH);
						mem.writeF32(pVp + 16, 0.0);
						mem.writeF32(pVp + 20, 1.0);
						mem.writeU32(pNum, 1);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::RSSetScissorRects': {
				// (this, NumRects, pRects)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 1) >>> 0;
				const pRects = readArg(cpu, 2);
				if (ctx) {
					if (num > 0 && pRects !== 0) {
						const left = mem.readI32(pRects);
						const top = mem.readI32(pRects + 4);
						const right = mem.readI32(pRects + 8);
						const bottom = mem.readI32(pRects + 12);
						ctx.scissorX = left;
						ctx.scissorY = top;
						ctx.scissorW = Math.max(0, right - left);
						ctx.scissorH = Math.max(0, bottom - top);
						ctx.scissorEnabled = true;
					} else {
						ctx.scissorEnabled = false;
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::RSGetScissorRects': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const pNum = readArg(cpu, 1);
				const pRects = readArg(cpu, 2);
				if (pNum !== 0) {
					if (pRects === 0) {
						mem.writeU32(pNum, ctx?.scissorEnabled ? 1 : 0);
					} else if (mem.readU32(pNum) > 0 && ctx && ctx.scissorEnabled) {
						mem.writeU32(pRects, ctx.scissorX >>> 0);
						mem.writeU32(pRects + 4, ctx.scissorY >>> 0);
						mem.writeU32(pRects + 8, (ctx.scissorX + ctx.scissorW) >>> 0);
						mem.writeU32(pRects + 12, (ctx.scissorY + ctx.scissorH) >>> 0);
						mem.writeU32(pNum, 1);
					} else {
						mem.writeU32(pNum, 0);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID3D11DeviceContext::ClearDepthStencilView': {
				// (this, pDepthStencilView, ClearFlags, Depth, Stencil)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const flags = readArg(cpu, 2) >>> 0;
				const depthVal = clamp01(u32ToF32(readArg(cpu, 3)));
				if (ctx && (flags & 0x1 /* D3D11_CLEAR_DEPTH */) !== 0) {
					ctx.depth.fill(depthVal);
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'ID3D11DeviceContext::UpdateSubresource': {
				// (this, pDstResource, DstSubresource, pDstBox, pSrcData, SrcRowPitch, SrcDepthPitch)
				const dstAddr = readArg(cpu, 1);
				const pSrcData = readArg(cpu, 4);
				const srcRowPitch = readArg(cpu, 5) >>> 0;
				const buf = this.d3d11Buffers.get(dstAddr);
				const tex = this.d3d11Textures.get(dstAddr);
				if (pSrcData !== 0) {
					if (buf) {
						mem.writeBytes(buf.guestAddr, mem.readBytes(pSrcData, buf.byteWidth));
					} else if (tex) {
						const rowBytes = tex.width * 4;
						const pitch = srcRowPitch >= rowBytes ? srcRowPitch : rowBytes;
						for (let y = 0; y < tex.height; y++) {
							tex.rgba.set(mem.readBytes(pSrcData + y * pitch, rowBytes), y * rowBytes);
						}
					}
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'ID3D11DeviceContext::CopyResource': {
				// (this, pDstResource, pSrcResource)
				const dstAddr = readArg(cpu, 1);
				const srcAddr = readArg(cpu, 2);
				const dstBuf = this.d3d11Buffers.get(dstAddr);
				const srcBuf = this.d3d11Buffers.get(srcAddr);
				if (dstBuf && srcBuf) {
					const n = Math.min(dstBuf.byteWidth, srcBuf.byteWidth);
					mem.writeBytes(dstBuf.guestAddr, mem.readBytes(srcBuf.guestAddr, n));
				} else {
					const dstTex = this.d3d11Textures.get(dstAddr);
					const srcTex = this.d3d11Textures.get(srcAddr);
					if (dstTex && srcTex) {
						const n = Math.min(dstTex.rgba.length, srcTex.rgba.length);
						dstTex.rgba.set(srcTex.rgba.subarray(0, n));
					}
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
			case 'ID3D11DeviceContext::IAGetVertexBuffers': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const num = readArg(cpu, 2) >>> 0;
				const ppVb = readArg(cpu, 3);
				const pStrides = readArg(cpu, 4);
				const pOffsets = readArg(cpu, 5);
				if (num > 0) {
					if (ppVb !== 0) mem.writeU32(ppVb, ctx ? ctx.vbAddr : 0);
					if (pStrides !== 0) mem.writeU32(pStrides, ctx ? ctx.vbStride : 0);
					if (pOffsets !== 0) mem.writeU32(pOffsets, ctx ? ctx.vbOffset : 0);
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'ID3D11DeviceContext::IASetIndexBuffer': {
				// (this, pIndexBuffer, Format, Offset)
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) {
					ctx.ibAddr = readArg(cpu, 1) >>> 0;
					ctx.ibFormat = readArg(cpu, 2) >>> 0;
					ctx.ibOffset = readArg(cpu, 3) >>> 0;
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::IAGetIndexBuffer': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const ppIb = readArg(cpu, 1);
				const pFmt = readArg(cpu, 2);
				const pOff = readArg(cpu, 3);
				if (ppIb !== 0) mem.writeU32(ppIb, ctx ? ctx.ibAddr : 0);
				if (pFmt !== 0) mem.writeU32(pFmt, ctx ? ctx.ibFormat : 57);
				if (pOff !== 0) mem.writeU32(pOff, ctx ? ctx.ibOffset : 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'ID3D11DeviceContext::IASetPrimitiveTopology': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.topology = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID3D11DeviceContext::IAGetPrimitiveTopology': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const pTopo = readArg(cpu, 1);
				if (pTopo !== 0) mem.writeU32(pTopo, ctx ? ctx.topology : D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID3D11DeviceContext::IASetInputLayout': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				if (ctx) ctx.ilAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID3D11DeviceContext::IAGetInputLayout': {
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const ppIl = readArg(cpu, 1);
				if (ppIl !== 0) mem.writeU32(ppIl, ctx ? ctx.ilAddr : 0);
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
			case 'ID3D11DeviceContext::Draw':
			case 'ID3D11DeviceContext::DrawInstanced': {
				// Draw: (this, VertexCount, StartVertexLocation)
				// DrawInstanced: (this, VertexCountPerInstance, InstanceCount, StartVertexLocation, StartInstanceLocation)
				const isInstanced = fn === 'ID3D11DeviceContext::DrawInstanced';
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const vertCount = readArg(cpu, 1) >>> 0;
				const instCount = isInstanced ? (readArg(cpu, 2) >>> 0) : 1;
				const startVert = readArg(cpu, isInstanced ? 3 : 2) >>> 0;
				if (ctx && instCount > 0 && ctx.rtvAddrs.length > 0 && ctx.vbAddr !== 0 && ctx.vbStride >= 8) {
					const rtv = this.d3d11Rtvs.get(ctx.rtvAddrs[0]);
					const tex = rtv ? this.d3d11Textures.get(rtv.resourceAddr) : undefined;
					const vb = this.d3d11Buffers.get(ctx.vbAddr);
					if (tex && vb) {
						const blendObj = ctx.blendStateAddr ? this.d3d11Generics.get(ctx.blendStateAddr) : undefined;
						const depthObj = ctx.depthStencilStateAddr ? this.d3d11Generics.get(ctx.depthStencilStateAddr) : undefined;
						const rasterObj = ctx.rasterizerStateAddr ? this.d3d11Generics.get(ctx.rasterizerStateAddr) : undefined;
						const srvObj = ctx.psSrvs[0] ? this.d3d11Generics.get(ctx.psSrvs[0]) : undefined;
						const boundTex = srvObj?.resourceAddr ? this.d3d11Textures.get(srvObj.resourceAddr) : undefined;
						const swTex: SoftwareTexture | null = boundTex
							? { width: boundTex.width, height: boundTex.height, data: boundTex.rgba, minFilter: GL_LINEAR, magFilter: GL_LINEAR, wrapS: GL_REPEAT, wrapT: GL_REPEAT }
							: null;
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
							scissorEnabled: ctx.scissorEnabled,
							scissorX: ctx.scissorX,
							scissorY: ctx.scissorY,
							scissorW: ctx.scissorW,
							scissorH: ctx.scissorH,
							depthTest: depthObj?.depthTest ?? false,
							depthMask: depthObj?.depthMask ?? false,
							depthFunc: GL_LESS,
							blendEnabled: blendObj?.blendEnabled ?? false,
							blendSrc: GL_SRC_ALPHA,
							blendDst: GL_ONE_MINUS_SRC_ALPHA,
							cullEnabled: rasterObj?.cullEnabled ?? false,
							cullMode: GL_BACK,
							frontFace: GL_CW,
							texture: swTex,
						};
						const ilObj = ctx.ilAddr ? this.d3d11Generics.get(ctx.ilAddr) : undefined;
						const posElem = ilObj?.elements?.find((e) => e.semantic === 'POSITION' || e.semantic === 'SV_POSITION');
						const colElem = ilObj?.elements?.find((e) => e.semantic === 'COLOR');
						const uvElem = ilObj?.elements?.find((e) => e.semantic === 'TEXCOORD');
						const posOff = posElem?.alignedByteOffset ?? 0;
						const posIs2D = posElem?.format === 16 || posOff + 12 > ctx.vbStride;
						const posBytes = posIs2D ? 8 : 12;
						const colOff = colElem?.alignedByteOffset ?? (ctx.vbStride >= 28 ? 12 : -1);
						const uvOff = uvElem?.alignedByteOffset ?? -1;
						const cappedVerts = Math.min(vertCount, 65536);
						const verts: ScreenVertex[] = [];
						if (posOff + posBytes <= ctx.vbStride) {
							for (let i = 0; i < cappedVerts; i++) {
								const relOff = ctx.vbOffset + (startVert + i) * ctx.vbStride;
								if (relOff < 0 || relOff + ctx.vbStride > vb.byteWidth) break;
								const off = (vb.guestAddr + relOff) >>> 0;
								const x = mem.readF32(off + posOff);
								const y = mem.readF32(off + posOff + 4);
								const z = posIs2D ? 0 : mem.readF32(off + posOff + 8);
								let r = 1;
								let g = 1;
								let b = 1;
								let a = 1;
								if (colOff >= 0 && colOff + 4 <= ctx.vbStride && (colElem?.format === 28 || colElem?.format === 87)) {
									if (colElem.format === 87) {
										b = mem.readU8(off + colOff) / 255;
										g = mem.readU8(off + colOff + 1) / 255;
										r = mem.readU8(off + colOff + 2) / 255;
										a = mem.readU8(off + colOff + 3) / 255;
									} else {
										r = mem.readU8(off + colOff) / 255;
										g = mem.readU8(off + colOff + 1) / 255;
										b = mem.readU8(off + colOff + 2) / 255;
										a = mem.readU8(off + colOff + 3) / 255;
									}
								} else if (colOff >= 0 && colOff + 16 <= ctx.vbStride) {
									r = clamp01(mem.readF32(off + colOff));
									g = clamp01(mem.readF32(off + colOff + 4));
									b = clamp01(mem.readF32(off + colOff + 8));
									a = clamp01(mem.readF32(off + colOff + 12));
								}
								const u = uvOff >= 0 && uvOff + 8 <= ctx.vbStride ? mem.readF32(off + uvOff) : 0;
								const v = uvOff >= 0 && uvOff + 8 <= ctx.vbStride ? mem.readF32(off + uvOff + 4) : 0;
								const sx = target.viewportX + (x * 0.5 + 0.5) * target.viewportW;
								const sy = target.viewportY + (0.5 - y * 0.5) * target.viewportH;
								verts.push({ sx, sy, z: clamp01(z), invW: 1, r, g, b, a, u, v });
							}
						}
						if (ctx.topology === D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP) {
							for (let i = 0; i + 2 < verts.length; i++) {
								if ((i & 1) === 0) rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
								else rasterizeTriangleScreen(target, verts[i + 1], verts[i], verts[i + 2]);
							}
						} else {
							for (let i = 0; i + 2 < verts.length; i += 3) {
								rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
							}
						}
					}
				}
				returnStdcall(cpu, 0, isInstanced ? 5 : 3);
				return true;
			}
			case 'ID3D11DeviceContext::DrawIndexed':
			case 'ID3D11DeviceContext::DrawIndexedInstanced': {
				// DrawIndexed: (this, IndexCount, StartIndexLocation, BaseVertexLocation)
				// DrawIndexedInstanced: (this, IndexCountPerInstance, InstanceCount, StartIndexLocation, BaseVertexLocation, StartInstanceLocation)
				const isInstanced = fn === 'ID3D11DeviceContext::DrawIndexedInstanced';
				const ctx = this.d3d11Contexts.get(readArg(cpu, 0));
				const indexCount = readArg(cpu, 1) >>> 0;
				const instCount = isInstanced ? (readArg(cpu, 2) >>> 0) : 1;
				const startIndex = readArg(cpu, isInstanced ? 3 : 2) >>> 0;
				const baseVertex = readArg(cpu, isInstanced ? 4 : 3) | 0;
				if (
					ctx &&
					instCount > 0 &&
					ctx.rtvAddrs.length > 0 &&
					ctx.vbAddr !== 0 &&
					ctx.ibAddr !== 0 &&
					ctx.vbStride >= 8
				) {
					const rtv = this.d3d11Rtvs.get(ctx.rtvAddrs[0]);
					const tex = rtv ? this.d3d11Textures.get(rtv.resourceAddr) : undefined;
					const vb = this.d3d11Buffers.get(ctx.vbAddr);
					const ib = this.d3d11Buffers.get(ctx.ibAddr);
					if (tex && vb && ib) {
						const blendObj = ctx.blendStateAddr ? this.d3d11Generics.get(ctx.blendStateAddr) : undefined;
						const depthObj = ctx.depthStencilStateAddr ? this.d3d11Generics.get(ctx.depthStencilStateAddr) : undefined;
						const rasterObj = ctx.rasterizerStateAddr ? this.d3d11Generics.get(ctx.rasterizerStateAddr) : undefined;
						const srvObj = ctx.psSrvs[0] ? this.d3d11Generics.get(ctx.psSrvs[0]) : undefined;
						const boundTex = srvObj?.resourceAddr ? this.d3d11Textures.get(srvObj.resourceAddr) : undefined;
						const swTex: SoftwareTexture | null = boundTex
							? { width: boundTex.width, height: boundTex.height, data: boundTex.rgba, minFilter: GL_LINEAR, magFilter: GL_LINEAR, wrapS: GL_REPEAT, wrapT: GL_REPEAT }
							: null;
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
							scissorEnabled: ctx.scissorEnabled,
							scissorX: ctx.scissorX,
							scissorY: ctx.scissorY,
							scissorW: ctx.scissorW,
							scissorH: ctx.scissorH,
							depthTest: depthObj?.depthTest ?? false,
							depthMask: depthObj?.depthMask ?? false,
							depthFunc: GL_LESS,
							blendEnabled: blendObj?.blendEnabled ?? false,
							blendSrc: GL_SRC_ALPHA,
							blendDst: GL_ONE_MINUS_SRC_ALPHA,
							cullEnabled: rasterObj?.cullEnabled ?? false,
							cullMode: GL_BACK,
							frontFace: GL_CW,
							texture: swTex,
						};
						const ilObj = ctx.ilAddr ? this.d3d11Generics.get(ctx.ilAddr) : undefined;
						const posElem = ilObj?.elements?.find((e) => e.semantic === 'POSITION' || e.semantic === 'SV_POSITION');
						const colElem = ilObj?.elements?.find((e) => e.semantic === 'COLOR');
						const uvElem = ilObj?.elements?.find((e) => e.semantic === 'TEXCOORD');
						const posOff = posElem?.alignedByteOffset ?? 0;
						const posIs2D = posElem?.format === 16 || posOff + 12 > ctx.vbStride;
						const posBytes = posIs2D ? 8 : 12;
						const colOff = colElem?.alignedByteOffset ?? (ctx.vbStride >= 28 ? 12 : -1);
						const uvOff = uvElem?.alignedByteOffset ?? -1;
						const is32 = ctx.ibFormat === 42 /* DXGI_FORMAT_R32_UINT */;
						const idxSize = is32 ? 4 : 2;
						const cappedIndices = Math.min(indexCount, 65536);
						const verts: ScreenVertex[] = [];
						if (posOff + posBytes <= ctx.vbStride) {
							for (let i = 0; i < cappedIndices; i++) {
								const relIdxOff = ctx.ibOffset + (startIndex + i) * idxSize;
								if (relIdxOff < 0 || relIdxOff + idxSize > ib.byteWidth) break;
								const idxOff = (ib.guestAddr + relIdxOff) >>> 0;
								const vIdx = (is32 ? mem.readU32(idxOff) : mem.readU16(idxOff)) + baseVertex;
								if (vIdx < 0) continue;
								const relVbOff = ctx.vbOffset + vIdx * ctx.vbStride;
								if (relVbOff < 0 || relVbOff + ctx.vbStride > vb.byteWidth) continue;
								const off = (vb.guestAddr + relVbOff) >>> 0;
								const x = mem.readF32(off + posOff);
								const y = mem.readF32(off + posOff + 4);
								const z = posIs2D ? 0 : mem.readF32(off + posOff + 8);
								let r = 1;
								let g = 1;
								let b = 1;
								let a = 1;
								if (colOff >= 0 && colOff + 4 <= ctx.vbStride && (colElem?.format === 28 || colElem?.format === 87)) {
									if (colElem.format === 87) {
										b = mem.readU8(off + colOff) / 255;
										g = mem.readU8(off + colOff + 1) / 255;
										r = mem.readU8(off + colOff + 2) / 255;
										a = mem.readU8(off + colOff + 3) / 255;
									} else {
										r = mem.readU8(off + colOff) / 255;
										g = mem.readU8(off + colOff + 1) / 255;
										b = mem.readU8(off + colOff + 2) / 255;
										a = mem.readU8(off + colOff + 3) / 255;
									}
								} else if (colOff >= 0 && colOff + 16 <= ctx.vbStride) {
									r = clamp01(mem.readF32(off + colOff));
									g = clamp01(mem.readF32(off + colOff + 4));
									b = clamp01(mem.readF32(off + colOff + 8));
									a = clamp01(mem.readF32(off + colOff + 12));
								}
								const u = uvOff >= 0 && uvOff + 8 <= ctx.vbStride ? mem.readF32(off + uvOff) : 0;
								const v = uvOff >= 0 && uvOff + 8 <= ctx.vbStride ? mem.readF32(off + uvOff + 4) : 0;
								const sx = target.viewportX + (x * 0.5 + 0.5) * target.viewportW;
								const sy = target.viewportY + (0.5 - y * 0.5) * target.viewportH;
								verts.push({ sx, sy, z: clamp01(z), invW: 1, r, g, b, a, u, v });
							}
						}
						if (ctx.topology === D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP) {
							for (let i = 0; i + 2 < verts.length; i++) {
								if ((i & 1) === 0) rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
								else rasterizeTriangleScreen(target, verts[i + 1], verts[i], verts[i + 2]);
							}
						} else {
							for (let i = 0; i + 2 < verts.length; i += 3) {
								rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
							}
						}
					}
				}
				returnStdcall(cpu, 0, isInstanced ? 6 : 4);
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
			case 'ID3D11Device::GetCreationFlags': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'ID3D11Device::GetDeviceRemovedReason': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'ID3D11Device::CheckFormatSupport': {
				const pSupport = readArg(cpu, 2);
				if (pSupport !== 0) mem.writeU32(pSupport, 0xffff_ffff);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11Device::CheckMultisampleQualityLevels': {
				const sampleCount = readArg(cpu, 2) >>> 0;
				const pLevels = readArg(cpu, 3);
				if (pLevels !== 0) mem.writeU32(pLevels, sampleCount <= 4 ? 1 : 0);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CheckFeatureSupport': {
				const pData = readArg(cpu, 2);
				const dataSize = readArg(cpu, 3) >>> 0;
				if (pData !== 0 && dataSize > 0) mem.zero(pData, dataSize);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateUnorderedAccessView':
			case 'ID3D11Device::CreateDepthStencilView':
			case 'ID3D11Device::CreateTexture1D':
			case 'ID3D11Device::CreateTexture3D': {
				const ppOut = readArg(cpu, 3);
				if (ppOut !== 0) {
					const vt = this.ensureD3D11Vtables(mem);
					mem.writeU32(ppOut, this.allocComObject(mem, vt.resource));
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID3D11Device::CreateBlendState':
			case 'ID3D11Device::CreateDepthStencilState':
			case 'ID3D11Device::CreateRasterizerState':
			case 'ID3D11Device::CreateSamplerState':
			case 'ID3D11Device::CreateQuery':
			case 'ID3D11Device::CreatePredicate':
			case 'ID3D11Device::CreateCounter': {
				const ppOut = readArg(cpu, 2);
				if (ppOut !== 0) {
					const vt = this.ensureD3D11Vtables(mem);
					mem.writeU32(ppOut, this.allocComObject(mem, vt.resource));
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID3D11Device::CreateGeometryShader':
			case 'ID3D11Device::CreateHullShader':
			case 'ID3D11Device::CreateDomainShader':
			case 'ID3D11Device::CreateComputeShader': {
				const ppOut = readArg(cpu, 4);
				if (ppOut !== 0) {
					const vt = this.ensureD3D11Vtables(mem);
					mem.writeU32(ppOut, this.allocComObject(mem, vt.resource));
				}
				returnStdcall(cpu, S_OK, 5);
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
						const riid = readArg(cpu, 1);
						const ppv = readArg(cpu, 2);
						if (fn.startsWith('ID3D11Device::') && riid !== 0) {
							const d1 = mem.readU32(riid) >>> 0;
							const d2 = mem.readU16(riid + 4) >>> 0;
							const d3 = mem.readU16(riid + 6) >>> 0;
							// IID_IDXGIDevice / IDXGIDevice1 / IDXGIDevice2 / IDXGIDevice3
							if (
								(d1 === 0x54ec77fa && d2 === 0x1377 && d3 === 0x44e6) ||
								(d1 === 0x77db970f && d2 === 0x6276 && d3 === 0x48ba) ||
								(d1 === 0x05008617 && d2 === 0xfbfd && d3 === 0x4051) ||
								(d1 === 0x6007896c && d2 === 0x3244 && d3 === 0x4afd)
							) {
								const vt = this.ensureDxgiVtables(mem);
								const dxgiDev = this.allocComObject(mem, vt.device);
								if (ppv !== 0) mem.writeU32(ppv, dxgiDev);
								returnStdcall(cpu, S_OK, 3);
								return true;
							}
						}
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
					const d3d11Arity: Record<string, number> = {
						GetDevice: 2,
						CreateBuffer: 4, CreateTexture1D: 4, CreateTexture2D: 4, CreateTexture3D: 4,
						CreateShaderResourceView: 4, CreateUnorderedAccessView: 4,
						CreateRenderTargetView: 4, CreateDepthStencilView: 4,
						CreateInputLayout: 6,
						CreateVertexShader: 5, CreateGeometryShader: 5,
						CreateGeometryShaderWithStreamOutput: 10,
						CreatePixelShader: 5, CreateHullShader: 5, CreateDomainShader: 5, CreateComputeShader: 5,
						CreateClassLinkage: 2,
						CreateBlendState: 3, CreateDepthStencilState: 3, CreateRasterizerState: 3,
						CreateSamplerState: 3, CreateQuery: 3, CreatePredicate: 3, CreateCounter: 3,
						CreateDeferredContext: 3, OpenSharedResource: 4,
						CheckFormatSupport: 3, CheckMultisampleQualityLevels: 4, CheckCounterInfo: 2,
						CheckCounter: 10, CheckFeatureSupport: 4,
						GetPrivateData: 4, SetPrivateData: 4, SetPrivateDataInterface: 3,
						GetFeatureLevel: 1, GetCreationFlags: 1, GetDeviceRemovedReason: 1,
						GetImmediateContext: 2, SetExceptionMode: 2, GetExceptionMode: 1,
						VSSetConstantBuffers: 4, PSSetShaderResources: 4, PSSetShader: 4, PSSetSamplers: 4,
						VSSetShader: 4, DrawIndexed: 4, Draw: 3, Map: 6, Unmap: 3, PSSetConstantBuffers: 4,
						IASetInputLayout: 2, IASetVertexBuffers: 6, IASetIndexBuffer: 4,
						DrawIndexedInstanced: 6, DrawInstanced: 5, GSSetConstantBuffers: 4, GSSetShader: 4,
						IASetPrimitiveTopology: 2, VSSetShaderResources: 4, VSSetSamplers: 4,
						Begin: 2, End: 2, GetData: 5, SetPredication: 3,
						GSSetShaderResources: 4, GSSetSamplers: 4,
						OMSetRenderTargets: 4, OMSetRenderTargetsAndUnorderedAccessViews: 8,
						OMSetBlendState: 4, OMSetDepthStencilState: 3, SOSetTargets: 4,
						DrawAuto: 1, DrawIndexedInstancedIndirect: 3, DrawInstancedIndirect: 3,
						Dispatch: 4, DispatchIndirect: 3,
						RSSetState: 2, RSSetViewports: 3, RSSetScissorRects: 3,
						CopySubresourceRegion: 9, CopyResource: 3, UpdateSubresource: 7,
						CopyStructureCount: 4, ClearRenderTargetView: 3, ClearUnorderedAccessViewUint: 3,
						ClearUnorderedAccessViewFloat: 3, ClearDepthStencilView: 5,
						GenerateMips: 2, SetResourceMinLOD: 3, GetResourceMinLOD: 2,
						ResolveSubresource: 6, ExecuteCommandList: 3,
						HSSetShaderResources: 4, HSSetShader: 4, HSSetSamplers: 4, HSSetConstantBuffers: 4,
						DSSetShaderResources: 4, DSSetShader: 4, DSSetSamplers: 4, DSSetConstantBuffers: 4,
						CSSetShaderResources: 4, CSSetUnorderedAccessViews: 5, CSSetShader: 4,
						CSSetSamplers: 4, CSSetConstantBuffers: 4,
						VSGetConstantBuffers: 4, PSGetShaderResources: 4, PSGetShader: 4, PSGetSamplers: 4,
						VSGetShader: 4, PSGetConstantBuffers: 4, IAGetInputLayout: 2,
						IAGetVertexBuffers: 6, IAGetIndexBuffer: 4, GSGetConstantBuffers: 4,
						GSGetShader: 4, IAGetPrimitiveTopology: 2, VSGetShaderResources: 4,
						VSGetSamplers: 4, GetPredication: 3, GSGetShaderResources: 4, GSGetSamplers: 4,
						OMGetRenderTargets: 4, OMGetRenderTargetsAndUnorderedAccessViews: 7,
						OMGetBlendState: 4, OMGetDepthStencilState: 3, SOGetTargets: 3,
						RSGetState: 2, RSGetViewports: 3, RSGetScissorRects: 3,
						HSGetShaderResources: 4, HSGetShader: 4, HSGetSamplers: 4, HSGetConstantBuffers: 4,
						DSGetShaderResources: 4, DSGetShader: 4, DSGetSamplers: 4, DSGetConstantBuffers: 4,
						CSGetShaderResources: 4, CSGetUnorderedAccessViews: 4, CSGetShader: 4,
						CSGetSamplers: 4, CSGetConstantBuffers: 4,
						ClearState: 1, Flush: 1, GetType: 1, GetContextFlags: 1, FinishCommandList: 3,
					};
					returnStdcall(cpu, S_OK, d3d11Arity[method] ?? 1);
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
			case 'DirectInputCreateA':
			case 'DirectInputCreateW': {
				// (hinst, dwVersion, ppDI, punkOuter)
				const ppOut = readArg(cpu, 2);
				const vt = this.ensureDInput8Vtables(mem);
				const addr = this.allocComObject(mem, vt.di8);
				this.dinputObjects.set(addr, { addr, refCount: 1 });
				if (ppOut !== 0) mem.writeU32(ppOut, addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DirectInputCreateEx':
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
			case 'XInputGetState':
			case 'XInputGetStateEx':
			case 'Ordinal#100': {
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
			case 'XInputGetBatteryInformation': {
				// (dwUserIndex, devType, pBatteryInformation)
				const userIndex = readArg(cpu, 0) >>> 0;
				const pBatteryInfo = readArg(cpu, 2);
				const pad = this.gamepads[userIndex];
				if (!pad || !pad.connected) {
					returnStdcall(cpu, ERROR_DEVICE_NOT_CONNECTED, 3);
					return true;
				}
				if (pBatteryInfo !== 0) {
					mem.writeU8(pBatteryInfo, 0); // BATTERY_TYPE_DISCONNECTED
					mem.writeU8(pBatteryInfo + 1, 0); // BATTERY_LEVEL_EMPTY
				}
				returnStdcall(cpu, S_OK, 3);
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

	// =======================================================================
	// 5. windowscodecs.dll (WIC: PNG/BMP/JPEG decode -> RGBA/BGRA)
	// =======================================================================
	registerWicFile(filename: string, bytes: Uint8Array): void {
		this.wicFiles.set(filename.toLowerCase(), new Uint8Array(bytes));
	}

	getD2D1RenderTarget(addr: number): D2D1RenderTargetObj | undefined {
		return this.d2dRenderTargets.get(addr >>> 0);
	}

	private createWicFactory(mem: GuestMemory): number {
		const vt = this.registerComVtable(mem, 'windowscodecs.dll', 'IWICImagingFactory', [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateDecoderFromFilename',
			'CreateDecoderFromStream',
			'CreateDecoderFromFileHandle',
			'CreateComponentInfo',
			'CreateDecoder',
			'CreateEncoder',
			'CreatePalette',
			'CreateFormatConverter',
			'CreateBitmapScaler',
			'CreateBitmapClipper',
			'CreateBitmapFlipRotator',
			'CreateStream',
			'CreateColorContext',
			'CreateColorTransformer',
			'CreateBitmap',
			'CreateBitmapFromSource',
			'CreateBitmapFromSourceRect',
			'CreateBitmapFromMemory',
		]);
		const addr = this.allocComObject(mem, vt);
		this.wicFactories.set(addr, { addr, refCount: 1 });
		return addr;
	}

	private createWicStream(mem: GuestMemory, bytes: Uint8Array = new Uint8Array(0)): number {
		const vt = this.registerComVtable(mem, 'windowscodecs.dll', 'IWICStream', [
			'QueryInterface',
			'AddRef',
			'Release',
			'Read',
			'Write',
			'Seek',
			'SetSize',
			'CopyTo',
			'Commit',
			'Revert',
			'LockRegion',
			'UnlockRegion',
			'Stat',
			'Clone',
			'InitializeFromIStream',
			'InitializeFromFilename',
			'InitializeFromMemory',
			'InitializeFromIStreamRegion',
		]);
		const addr = this.allocComObject(mem, vt);
		this.wicStreams.set(addr, { addr, refCount: 1, bytes, pos: 0 });
		return addr;
	}

	private createWicDecoder(
		mem: GuestMemory,
		decoded: { width: number; height: number; rgba: Uint8Array; format: 'png' | 'bmp' | 'jpeg' },
	): number {
		const vt = this.registerComVtable(mem, 'windowscodecs.dll', 'IWICBitmapDecoder', [
			'QueryInterface',
			'AddRef',
			'Release',
			'QueryCapability',
			'Initialize',
			'GetContainerFormat',
			'GetDecoderInfo',
			'CopyPalette',
			'GetMetadataQueryReader',
			'GetPreview',
			'GetColorContexts',
			'GetThumbnail',
			'GetFrameCount',
			'GetFrame',
		]);
		const addr = this.allocComObject(mem, vt);
		const frameAddr = this.createWicFrame(mem, decoded.width, decoded.height, decoded.rgba, 'rgba');
		this.wicDecoders.set(addr, {
			addr,
			refCount: 1,
			width: decoded.width,
			height: decoded.height,
			rgba: decoded.rgba,
			containerFormat: decoded.format,
			frameAddr,
		});
		return addr;
	}

	private createWicFrame(
		mem: GuestMemory,
		width: number,
		height: number,
		rgba: Uint8Array,
		pixelFormat: 'rgba' | 'bgra',
	): number {
		const vt = this.registerComVtable(mem, 'windowscodecs.dll', 'IWICBitmapFrameDecode', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetSize',
			'GetPixelFormat',
			'GetResolution',
			'CopyPalette',
			'CopyPixels',
			'GetMetadataQueryReader',
			'GetColorContexts',
			'GetThumbnail',
		]);
		const addr = this.allocComObject(mem, vt);
		this.wicBitmapSources.set(addr, {
			addr,
			refCount: 1,
			width,
			height,
			rgba: new Uint8Array(rgba),
			pixelFormat,
		});
		return addr;
	}

	private createWicFormatConverter(
		mem: GuestMemory,
		width = 0,
		height = 0,
		rgba: Uint8Array = new Uint8Array(0),
		pixelFormat: 'rgba' | 'bgra' = 'rgba',
	): number {
		const vt = this.registerComVtable(mem, 'windowscodecs.dll', 'IWICFormatConverter', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetSize',
			'GetPixelFormat',
			'GetResolution',
			'CopyPalette',
			'CopyPixels',
			'Initialize',
			'CanConvert',
		]);
		const addr = this.allocComObject(mem, vt);
		this.wicBitmapSources.set(addr, {
			addr,
			refCount: 1,
			width,
			height,
			rgba: new Uint8Array(rgba),
			pixelFormat,
		});
		return addr;
	}

	private copyWicPixelsToGuest(
		mem: GuestMemory,
		src: WicBitmapSourceObj,
		prc: number,
		cbStride: number,
		cbBufferSize: number,
		pbBuffer: number,
	): number {
		if (!pbBuffer) return E_POINTER;
		let rx = 0;
		let ry = 0;
		let rw = src.width;
		let rh = src.height;
		if (prc !== 0) {
			rx = Math.max(0, mem.readI32(prc));
			ry = Math.max(0, mem.readI32(prc + 4));
			rw = Math.max(0, Math.min(src.width - rx, mem.readI32(prc + 8)));
			rh = Math.max(0, Math.min(src.height - ry, mem.readI32(prc + 12)));
		}
		const stride = cbStride > 0 ? cbStride : rw * 4;
		if (rh > 0 && stride * (rh - 1) + rw * 4 > cbBufferSize) {
			return E_INVALIDARG;
		}
		for (let y = 0; y < rh; y++) {
			const dstRow = (pbBuffer + y * stride) >>> 0;
			for (let x = 0; x < rw; x++) {
				const sIdx = ((ry + y) * src.width + (rx + x)) * 4;
				const r = src.rgba[sIdx] ?? 0;
				const g = src.rgba[sIdx + 1] ?? 0;
				const b = src.rgba[sIdx + 2] ?? 0;
				const a = src.rgba[sIdx + 3] ?? 255;
				const dPtr = (dstRow + x * 4) >>> 0;
				if (src.pixelFormat === 'bgra') {
					mem.writeU8(dPtr, b);
					mem.writeU8(dPtr + 1, g);
					mem.writeU8(dPtr + 2, r);
					mem.writeU8(dPtr + 3, a);
				} else {
					mem.writeU8(dPtr, r);
					mem.writeU8(dPtr + 1, g);
					mem.writeU8(dPtr + 2, b);
					mem.writeU8(dPtr + 3, a);
				}
			}
		}
		return S_OK;
	}

	private dispatchWic(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'WICCreateImagingFactory_Proxy': {
				// (UINT SDKVersion, IWICImagingFactory **ppIImagingFactory)
				const ppFactory = readArg(cpu, 1);
				if (!ppFactory) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const addr = this.createWicFactory(mem);
				mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'WICConvertBitmapSource': {
				// (REFWICPixelFormatGUID dstFormat, IWICBitmapSource *pISrc, IWICBitmapSource **ppIDst)
				const dstFmtPtr = readArg(cpu, 0);
				const srcAddr = readArg(cpu, 1) >>> 0;
				const ppDst = readArg(cpu, 2);
				const src = this.wicBitmapSources.get(srcAddr);
				if (!ppDst || !src) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const fmt = detectWicPixelFormat(mem, dstFmtPtr);
				const convAddr = this.createWicFormatConverter(mem, src.width, src.height, src.rgba, fmt);
				mem.writeU32(ppDst, convAddr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			// ---- IWICImagingFactory ----
			case 'IWICImagingFactory::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const obj = this.wicFactories.get(self >>> 0);
				if (obj) obj.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICImagingFactory::AddRef': {
				const obj = this.wicFactories.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, obj ? ++obj.refCount : 1, 1);
				return true;
			}
			case 'IWICImagingFactory::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const obj = this.wicFactories.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				if (rc === 0) this.wicFactories.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IWICImagingFactory::CreateStream': {
				const ppStream = readArg(cpu, 1);
				if (!ppStream) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(ppStream, this.createWicStream(mem));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IWICImagingFactory::CreateDecoderFromFilename': {
				// (this, wzFilename, pguidVendor, dwDesiredAccess, metadataOptions, ppIDecoder)
				const namePtr = readArg(cpu, 1);
				const ppDecoder = readArg(cpu, 5);
				if (!ppDecoder) {
					returnStdcall(cpu, E_POINTER, 6);
					return true;
				}
				const name = namePtr ? mem.readWString(namePtr) : '';
				const bytes = this.wicFiles.get(name.toLowerCase()) ?? this.readFileBytes?.(name) ?? null;
				if (!bytes) {
					mem.writeU32(ppDecoder, 0);
					returnStdcall(cpu, WINCODEC_ERR_BADIMAGE, 6);
					return true;
				}
				const decoded = decodeImageBytesToRgba(bytes);
				if (!decoded) {
					mem.writeU32(ppDecoder, 0);
					returnStdcall(cpu, WINCODEC_ERR_BADIMAGE, 6);
					return true;
				}
				mem.writeU32(ppDecoder, this.createWicDecoder(mem, decoded));
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IWICImagingFactory::CreateDecoderFromStream': {
				// (this, pIStream, pguidVendor, metadataOptions, ppIDecoder)
				const streamAddr = readArg(cpu, 1) >>> 0;
				const ppDecoder = readArg(cpu, 4);
				if (!ppDecoder) {
					returnStdcall(cpu, E_POINTER, 5);
					return true;
				}
				const stream = this.wicStreams.get(streamAddr);
				const decoded = stream ? decodeImageBytesToRgba(stream.bytes) : null;
				if (!decoded) {
					mem.writeU32(ppDecoder, 0);
					returnStdcall(cpu, WINCODEC_ERR_BADIMAGE, 5);
					return true;
				}
				mem.writeU32(ppDecoder, this.createWicDecoder(mem, decoded));
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IWICImagingFactory::CreateFormatConverter': {
				const ppConv = readArg(cpu, 1);
				if (!ppConv) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(ppConv, this.createWicFormatConverter(mem));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IWICImagingFactory::CreateBitmapFromMemory': {
				// (this, uiWidth, uiHeight, pixelFormat, cbStride, cbBufferSize, pbBuffer, ppIBitmap)
				const w = readArg(cpu, 1) >>> 0;
				const h = readArg(cpu, 2) >>> 0;
				const fmtPtr = readArg(cpu, 3);
				const stride = readArg(cpu, 4) >>> 0;
				const pbBuf = readArg(cpu, 6);
				const ppBmp = readArg(cpu, 7);
				if (!ppBmp || !pbBuf || w === 0 || h === 0) {
					returnStdcall(cpu, E_INVALIDARG, 8);
					return true;
				}
				const fmt = detectWicPixelFormat(mem, fmtPtr);
				const rgba = new Uint8Array(w * h * 4);
				for (let y = 0; y < h; y++) {
					for (let x = 0; x < w; x++) {
						const sp = (pbBuf + y * stride + x * 4) >>> 0;
						const dp = (y * w + x) * 4;
						if (fmt === 'bgra') {
							rgba[dp] = mem.readU8(sp + 2);
							rgba[dp + 1] = mem.readU8(sp + 1);
							rgba[dp + 2] = mem.readU8(sp);
							rgba[dp + 3] = mem.readU8(sp + 3);
						} else {
							rgba[dp] = mem.readU8(sp);
							rgba[dp + 1] = mem.readU8(sp + 1);
							rgba[dp + 2] = mem.readU8(sp + 2);
							rgba[dp + 3] = mem.readU8(sp + 3);
						}
					}
				}
				mem.writeU32(ppBmp, this.createWicFrame(mem, w, h, rgba, 'rgba'));
				returnStdcall(cpu, S_OK, 8);
				return true;
			}
			// ---- IWICStream ----
			case 'IWICStream::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const s = this.wicStreams.get(self >>> 0);
				if (s) s.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICStream::AddRef': {
				const s = this.wicStreams.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, s ? ++s.refCount : 1, 1);
				return true;
			}
			case 'IWICStream::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const s = this.wicStreams.get(self);
				const rc = s ? Math.max(0, --s.refCount) : 0;
				if (rc === 0) this.wicStreams.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IWICStream::InitializeFromMemory': {
				// (this, pbBuffer, cbBufferSize)
				const self = readArg(cpu, 0) >>> 0;
				const pbBuf = readArg(cpu, 1) >>> 0;
				const cbSize = readArg(cpu, 2) >>> 0;
				const s = this.wicStreams.get(self);
				if (!s || !pbBuf) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const copy = new Uint8Array(cbSize);
				for (let i = 0; i < cbSize; i++) {
					copy[i] = mem.readU8((pbBuf + i) >>> 0);
				}
				s.bytes = copy;
				s.pos = 0;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICStream::InitializeFromFilename': {
				const self = readArg(cpu, 0) >>> 0;
				const namePtr = readArg(cpu, 1);
				const s = this.wicStreams.get(self);
				const name = namePtr ? mem.readWString(namePtr) : '';
				const bytes = this.wicFiles.get(name.toLowerCase()) ?? this.readFileBytes?.(name) ?? null;
				if (!s || !bytes) {
					returnStdcall(cpu, E_FAIL, 3);
					return true;
				}
				s.bytes = new Uint8Array(bytes);
				s.pos = 0;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			// ---- IWICBitmapDecoder ----
			case 'IWICBitmapDecoder::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const d = this.wicDecoders.get(self >>> 0);
				if (d) d.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICBitmapDecoder::AddRef': {
				const d = this.wicDecoders.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, d ? ++d.refCount : 1, 1);
				return true;
			}
			case 'IWICBitmapDecoder::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const d = this.wicDecoders.get(self);
				const rc = d ? Math.max(0, --d.refCount) : 0;
				if (rc === 0) this.wicDecoders.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IWICBitmapDecoder::GetFrameCount': {
				const pCount = readArg(cpu, 1);
				if (pCount) mem.writeU32(pCount, 1);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IWICBitmapDecoder::GetFrame': {
				// (this, index, ppIBitmapFrame)
				const self = readArg(cpu, 0) >>> 0;
				const ppFrame = readArg(cpu, 2);
				const d = this.wicDecoders.get(self);
				if (!ppFrame || !d) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				mem.writeU32(ppFrame, d.frameAddr);
				const frame = this.wicBitmapSources.get(d.frameAddr);
				if (frame) frame.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			// ---- IWICBitmapFrameDecode & IWICFormatConverter (IWICBitmapSource) ----
			case 'IWICBitmapFrameDecode::QueryInterface':
			case 'IWICFormatConverter::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const s = this.wicBitmapSources.get(self >>> 0);
				if (s) s.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICBitmapFrameDecode::AddRef':
			case 'IWICFormatConverter::AddRef': {
				const s = this.wicBitmapSources.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, s ? ++s.refCount : 1, 1);
				return true;
			}
			case 'IWICBitmapFrameDecode::Release':
			case 'IWICFormatConverter::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const s = this.wicBitmapSources.get(self);
				const rc = s ? Math.max(0, --s.refCount) : 0;
				if (rc === 0) this.wicBitmapSources.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IWICBitmapFrameDecode::GetSize':
			case 'IWICFormatConverter::GetSize': {
				const self = readArg(cpu, 0) >>> 0;
				const pW = readArg(cpu, 1);
				const pH = readArg(cpu, 2);
				const s = this.wicBitmapSources.get(self);
				if (!s) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				if (pW) mem.writeU32(pW, s.width >>> 0);
				if (pH) mem.writeU32(pH, s.height >>> 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICBitmapFrameDecode::GetPixelFormat':
			case 'IWICFormatConverter::GetPixelFormat': {
				const self = readArg(cpu, 0) >>> 0;
				const pGuid = readArg(cpu, 1);
				const s = this.wicBitmapSources.get(self);
				if (pGuid && s) {
					const bytes = s.pixelFormat === 'bgra' ? WIC_GUID_32BPP_BGRA_BYTES : WIC_GUID_32BPP_RGBA_BYTES;
					for (let i = 0; i < 16; i++) mem.writeU8(pGuid + i, bytes[i]);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IWICBitmapFrameDecode::GetResolution':
			case 'IWICFormatConverter::GetResolution': {
				const pX = readArg(cpu, 1);
				const pY = readArg(cpu, 2);
				if (pX) mem.writeF64(pX, 96.0);
				if (pY) mem.writeF64(pY, 96.0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWICBitmapFrameDecode::CopyPixels':
			case 'IWICFormatConverter::CopyPixels': {
				// (this, prc, cbStride, cbBufferSize, pbBuffer)
				const self = readArg(cpu, 0) >>> 0;
				const s = this.wicBitmapSources.get(self);
				if (!s) {
					returnStdcall(cpu, E_INVALIDARG, 5);
					return true;
				}
				const hr = this.copyWicPixelsToGuest(
					mem,
					s,
					readArg(cpu, 1),
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) >>> 0,
					readArg(cpu, 4),
				);
				returnStdcall(cpu, hr, 5);
				return true;
			}
			case 'IWICFormatConverter::Initialize': {
				// (this, pISource, dstFormat, dither, pIPalette, alphaThreshold_lo, alphaThreshold_hi, paletteTranslate)
				const self = readArg(cpu, 0) >>> 0;
				const srcAddr = readArg(cpu, 1) >>> 0;
				const dstFmtPtr = readArg(cpu, 2);
				const conv = this.wicBitmapSources.get(self);
				const src = this.wicBitmapSources.get(srcAddr);
				if (!conv || !src) {
					returnStdcall(cpu, E_INVALIDARG, 8);
					return true;
				}
				conv.width = src.width;
				conv.height = src.height;
				conv.rgba = new Uint8Array(src.rgba);
				conv.pixelFormat = detectWicPixelFormat(mem, dstFmtPtr);
				returnStdcall(cpu, S_OK, 8);
				return true;
			}
			case 'IWICFormatConverter::CanConvert': {
				const pfCan = readArg(cpu, 3);
				if (pfCan) mem.writeU32(pfCan, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =======================================================================
	// 6. d2d1.dll (Direct2D real RGBA software framebuffer renderer)
	// =======================================================================
	private createD2D1Factory(mem: GuestMemory): number {
		const vt = this.registerComVtable(mem, 'd2d1.dll', 'ID2D1Factory', [
			'QueryInterface',
			'AddRef',
			'Release',
			'ReloadSystemMetrics',
			'GetDesktopDpi',
			'CreateRectangleGeometry',
			'CreateRoundedRectangleGeometry',
			'CreateEllipseGeometry',
			'CreateGeometryGroup',
			'CreateTransformedGeometry',
			'CreatePathGeometry',
			'CreateStrokeStyle',
			'CreateDrawingStateBlock',
			'CreateWicBitmapRenderTarget',
			'CreateHwndRenderTarget',
			'CreateDxgiSurfaceRenderTarget',
			'CreateDCRenderTarget',
		]);
		const addr = this.allocComObject(mem, vt);
		this.d2dFactories.set(addr, { addr, refCount: 1 });
		return addr;
	}

	private createD2D1RenderTarget(
		mem: GuestMemory,
		factoryAddr: number,
		hwnd: number,
		width: number,
		height: number,
	): number {
		const vt = this.registerComVtable(mem, 'd2d1.dll', 'ID2D1HwndRenderTarget', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFactory',
			'CreateBitmap',
			'CreateBitmapFromWicBitmap',
			'CreateSharedBitmap',
			'CreateBitmapBrush',
			'CreateSolidColorBrush',
			'CreateGradientStopCollection',
			'CreateLinearGradientBrush',
			'CreateRadialGradientBrush',
			'CreateCompatibleRenderTarget',
			'CreateLayer',
			'CreateMesh',
			'DrawLine',
			'DrawRectangle',
			'FillRectangle',
			'DrawRoundedRectangle',
			'FillRoundedRectangle',
			'DrawEllipse',
			'FillEllipse',
			'DrawGeometry',
			'FillGeometry',
			'FillMesh',
			'FillOpacityMask',
			'DrawBitmap',
			'DrawText',
			'DrawTextLayout',
			'DrawGlyphRun',
			'SetTransform',
			'GetTransform',
			'SetAntialiasMode',
			'GetAntialiasMode',
			'SetTextAntialiasMode',
			'GetTextAntialiasMode',
			'SetTextRenderingParams',
			'GetTextRenderingParams',
			'SetTags',
			'GetTags',
			'PushLayer',
			'PopLayer',
			'Flush',
			'SaveDrawingState',
			'RestoreDrawingState',
			'PushAxisAlignedClip',
			'PopAxisAlignedClip',
			'Clear',
			'BeginDraw',
			'EndDraw',
			'GetPixelFormat',
			'SetDpi',
			'GetDpi',
			'GetSize',
			'GetPixelSize',
			'GetMaximumBitmapSize',
			'IsSupported',
			'CheckWindowState',
			'Resize',
			'GetHwnd',
		]);
		const addr = this.allocComObject(mem, vt);
		const w = Math.max(1, width | 0);
		const h = Math.max(1, height | 0);
		this.d2dRenderTargets.set(addr, {
			addr,
			refCount: 1,
			factoryAddr,
			hwnd,
			width: w,
			height: h,
			rgba: new Uint8Array(w * h * 4),
			inDraw: false,
			dpiX: 96,
			dpiY: 96,
		});
		return addr;
	}

	private createD2D1SolidColorBrush(
		mem: GuestMemory,
		factoryAddr: number,
		r: number,
		g: number,
		b: number,
		a: number,
	): number {
		const vt = this.registerComVtable(mem, 'd2d1.dll', 'ID2D1SolidColorBrush', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFactory',
			'SetOpacity',
			'SetTransform',
			'GetOpacity',
			'GetTransform',
			'SetColor',
			'GetColor',
		]);
		const addr = this.allocComObject(mem, vt);
		this.d2dBrushes.set(addr, { addr, refCount: 1, factoryAddr, r, g, b, a, opacity: 1 });
		return addr;
	}

	private createD2D1Bitmap(
		mem: GuestMemory,
		factoryAddr: number,
		width: number,
		height: number,
		rgba: Uint8Array,
	): number {
		const vt = this.registerComVtable(mem, 'd2d1.dll', 'ID2D1Bitmap', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFactory',
			'GetSize',
			'GetPixelSize',
			'GetPixelFormat',
			'GetDpi',
			'CopyFromBitmap',
			'CopyFromRenderTarget',
			'CopyFromMemory',
		]);
		const addr = this.allocComObject(mem, vt);
		this.d2dBitmaps.set(addr, {
			addr,
			refCount: 1,
			factoryAddr,
			width,
			height,
			rgba: new Uint8Array(rgba),
		});
		return addr;
	}

	private dispatchD2D1(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'D2D1CreateFactory': {
				// (factoryType, riid, pFactoryOptions, ppIFactory)
				const ppFactory = readArg(cpu, 3);
				if (!ppFactory) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				mem.writeU32(ppFactory, this.createD2D1Factory(mem));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			// ---- ID2D1Factory ----
			case 'ID2D1Factory::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const f = this.d2dFactories.get(self >>> 0);
				if (f) f.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1Factory::AddRef': {
				const f = this.d2dFactories.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, f ? ++f.refCount : 1, 1);
				return true;
			}
			case 'ID2D1Factory::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const f = this.d2dFactories.get(self);
				const rc = f ? Math.max(0, --f.refCount) : 0;
				if (rc === 0) this.d2dFactories.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'ID2D1Factory::GetDesktopDpi': {
				const pX = readArg(cpu, 1);
				const pY = readArg(cpu, 2);
				if (pX) mem.writeF32(pX, 96.0);
				if (pY) mem.writeF32(pY, 96.0);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID2D1Factory::CreateHwndRenderTarget': {
				// (this, renderTargetProperties, hwndRenderTargetProperties, hwndRenderTarget)
				const self = readArg(cpu, 0) >>> 0;
				const hwndPropsPtr = readArg(cpu, 2);
				const ppRt = readArg(cpu, 3);
				if (!ppRt) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				let hwnd = 0;
				let w = this.defaultWidth;
				let h = this.defaultHeight;
				if (hwndPropsPtr) {
					hwnd = mem.readU32(hwndPropsPtr) >>> 0;
					const pw = mem.readU32(hwndPropsPtr + 4) >>> 0;
					const ph = mem.readU32(hwndPropsPtr + 8) >>> 0;
					if (pw > 0 && ph > 0) {
						w = pw;
						h = ph;
					} else if (hwnd && this.getWindowSize) {
						const sz = this.getWindowSize(hwnd);
						if (sz && sz.width > 0 && sz.height > 0) {
							w = sz.width;
							h = sz.height;
						}
					}
				}
				mem.writeU32(ppRt, this.createD2D1RenderTarget(mem, self, hwnd, w, h));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID2D1Factory::CreateDCRenderTarget': {
				const self = readArg(cpu, 0) >>> 0;
				const ppRt = readArg(cpu, 2);
				if (!ppRt) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				mem.writeU32(ppRt, this.createD2D1RenderTarget(mem, self, 0, this.defaultWidth, this.defaultHeight));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			// ---- ID2D1HwndRenderTarget / ID2D1RenderTarget ----
			case 'ID2D1HwndRenderTarget::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const rt = this.d2dRenderTargets.get(self >>> 0);
				if (rt) rt.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1HwndRenderTarget::AddRef': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, rt ? ++rt.refCount : 1, 1);
				return true;
			}
			case 'ID2D1HwndRenderTarget::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const rt = this.d2dRenderTargets.get(self);
				const rc = rt ? Math.max(0, --rt.refCount) : 0;
				if (rc === 0) this.d2dRenderTargets.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'ID2D1HwndRenderTarget::GetFactory': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const ppF = readArg(cpu, 1);
				if (ppF && rt) mem.writeU32(ppF, rt.factoryAddr);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID2D1HwndRenderTarget::CreateSolidColorBrush': {
				// (this, colorPtr, brushPropertiesPtr, solidColorBrushOut)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const colorPtr = readArg(cpu, 1);
				const ppBrush = readArg(cpu, 3);
				if (!rt || !ppBrush) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				const r = colorPtr ? mem.readF32(colorPtr) : 0;
				const g = colorPtr ? mem.readF32(colorPtr + 4) : 0;
				const b = colorPtr ? mem.readF32(colorPtr + 8) : 0;
				const a = colorPtr ? mem.readF32(colorPtr + 12) : 1;
				mem.writeU32(ppBrush, this.createD2D1SolidColorBrush(mem, rt.factoryAddr, r, g, b, a));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID2D1HwndRenderTarget::CreateBitmap': {
				// (this, sizeW, sizeH, srcData, pitch, bitmapProperties, bitmapOut)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const w = readArg(cpu, 1) >>> 0;
				const h = readArg(cpu, 2) >>> 0;
				const srcData = readArg(cpu, 3);
				const pitch = readArg(cpu, 4) >>> 0;
				const ppBmp = readArg(cpu, 6);
				if (!rt || !ppBmp || w === 0 || h === 0) {
					returnStdcall(cpu, E_INVALIDARG, 7);
					return true;
				}
				const rgba = new Uint8Array(w * h * 4);
				if (srcData) {
					const rowStride = pitch > 0 ? pitch : w * 4;
					for (let y = 0; y < h; y++) {
						for (let x = 0; x < w; x++) {
							const sp = (srcData + y * rowStride + x * 4) >>> 0;
							const dp = (y * w + x) * 4;
							rgba[dp] = mem.readU8(sp);
							rgba[dp + 1] = mem.readU8(sp + 1);
							rgba[dp + 2] = mem.readU8(sp + 2);
							rgba[dp + 3] = mem.readU8(sp + 3);
						}
					}
				}
				mem.writeU32(ppBmp, this.createD2D1Bitmap(mem, rt.factoryAddr, w, h, rgba));
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'ID2D1HwndRenderTarget::CreateBitmapFromWicBitmap': {
				// (this, wicBitmapSource, bitmapProperties, bitmapOut)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const wicSrc = this.wicBitmapSources.get(readArg(cpu, 1) >>> 0);
				const ppBmp = readArg(cpu, 3);
				if (!rt || !wicSrc || !ppBmp) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				mem.writeU32(
					ppBmp,
					this.createD2D1Bitmap(mem, rt.factoryAddr, wicSrc.width, wicSrc.height, wicSrc.rgba),
				);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID2D1HwndRenderTarget::BeginDraw': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				if (rt) rt.inDraw = true;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'ID2D1HwndRenderTarget::EndDraw': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const tag1Ptr = readArg(cpu, 1);
				const tag2Ptr = readArg(cpu, 2);
				if (tag1Ptr) {
					mem.writeU32(tag1Ptr, 0);
					mem.writeU32(tag1Ptr + 4, 0);
				}
				if (tag2Ptr) {
					mem.writeU32(tag2Ptr, 0);
					mem.writeU32(tag2Ptr + 4, 0);
				}
				if (rt) {
					rt.inDraw = false;
					this.emitPresent({
						rgba: rt.rgba,
						width: rt.width,
						height: rt.height,
						hwnd: rt.hwnd,
						api: 'd2d1',
					});
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1HwndRenderTarget::Clear': {
				// (this, clearColorPtr)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const colorPtr = readArg(cpu, 1);
				if (rt) {
					const r = colorPtr ? clampByte(Math.round(clamp01(mem.readF32(colorPtr)) * 255)) : 0;
					const g = colorPtr ? clampByte(Math.round(clamp01(mem.readF32(colorPtr + 4)) * 255)) : 0;
					const b = colorPtr ? clampByte(Math.round(clamp01(mem.readF32(colorPtr + 8)) * 255)) : 0;
					const a = colorPtr ? clampByte(Math.round(clamp01(mem.readF32(colorPtr + 12)) * 255)) : 255;
					for (let i = 0; i < rt.rgba.length; i += 4) {
						rt.rgba[i] = r;
						rt.rgba[i + 1] = g;
						rt.rgba[i + 2] = b;
						rt.rgba[i + 3] = a;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID2D1HwndRenderTarget::FillRectangle': {
				// (this, rectPtr, brush)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const rectPtr = readArg(cpu, 1);
				const brush = this.d2dBrushes.get(readArg(cpu, 2) >>> 0);
				if (rt && rectPtr && brush) {
					const left = mem.readF32(rectPtr);
					const top = mem.readF32(rectPtr + 4);
					const right = mem.readF32(rectPtr + 8);
					const bottom = mem.readF32(rectPtr + 12);
					d2dFillRect(rt, left, top, right, bottom, brush);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID2D1HwndRenderTarget::DrawRectangle': {
				// (this, rectPtr, brush, strokeWidth, strokeStyle)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const rectPtr = readArg(cpu, 1);
				const brush = this.d2dBrushes.get(readArg(cpu, 2) >>> 0);
				const strokeWidth = u32ToF32(readArg(cpu, 3)) || 1;
				if (rt && rectPtr && brush) {
					const left = mem.readF32(rectPtr);
					const top = mem.readF32(rectPtr + 4);
					const right = mem.readF32(rectPtr + 8);
					const bottom = mem.readF32(rectPtr + 12);
					d2dDrawLine(rt, left, top, right, top, brush, strokeWidth);
					d2dDrawLine(rt, right, top, right, bottom, brush, strokeWidth);
					d2dDrawLine(rt, right, bottom, left, bottom, brush, strokeWidth);
					d2dDrawLine(rt, left, bottom, left, top, brush, strokeWidth);
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'ID2D1HwndRenderTarget::DrawLine': {
				// (this, p0x, p0y, p1x, p1y, brush, strokeWidth, strokeStyle)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const p0x = u32ToF32(readArg(cpu, 1));
				const p0y = u32ToF32(readArg(cpu, 2));
				const p1x = u32ToF32(readArg(cpu, 3));
				const p1y = u32ToF32(readArg(cpu, 4));
				const brush = this.d2dBrushes.get(readArg(cpu, 5) >>> 0);
				const strokeWidth = u32ToF32(readArg(cpu, 6)) || 1;
				if (rt && brush) {
					d2dDrawLine(rt, p0x, p0y, p1x, p1y, brush, strokeWidth);
				}
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'ID2D1HwndRenderTarget::DrawBitmap': {
				// (this, bitmap, destRectPtr, opacity, interpolationMode, srcRectPtr)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const bmp = this.d2dBitmaps.get(readArg(cpu, 1) >>> 0);
				const destRectPtr = readArg(cpu, 2);
				const opacity = clamp01(u32ToF32(readArg(cpu, 3)) || 1);
				const srcRectPtr = readArg(cpu, 5);
				if (rt && bmp && bmp.width > 0 && bmp.height > 0) {
					const dl = destRectPtr ? mem.readF32(destRectPtr) : 0;
					const dt = destRectPtr ? mem.readF32(destRectPtr + 4) : 0;
					const dr = destRectPtr ? mem.readF32(destRectPtr + 8) : bmp.width;
					const db = destRectPtr ? mem.readF32(destRectPtr + 12) : bmp.height;
					const sl = srcRectPtr ? mem.readF32(srcRectPtr) : 0;
					const st = srcRectPtr ? mem.readF32(srcRectPtr + 4) : 0;
					const sr = srcRectPtr ? mem.readF32(srcRectPtr + 8) : bmp.width;
					const sb = srcRectPtr ? mem.readF32(srcRectPtr + 12) : bmp.height;
					const dw = Math.max(1, dr - dl);
					const dh = Math.max(1, db - dt);
					const sw = Math.max(1, sr - sl);
					const sh = Math.max(1, sb - st);
					const x0 = Math.max(0, Math.floor(dl));
					const y0 = Math.max(0, Math.floor(dt));
					const x1 = Math.min(rt.width, Math.ceil(dr));
					const y1 = Math.min(rt.height, Math.ceil(db));
					for (let y = y0; y < y1; y++) {
						const sy = Math.min(bmp.height - 1, Math.max(0, Math.floor(st + ((y - dt) / dh) * sh)));
						for (let x = x0; x < x1; x++) {
							const sx = Math.min(bmp.width - 1, Math.max(0, Math.floor(sl + ((x - dl) / dw) * sw)));
							const si = (sy * bmp.width + sx) * 4;
							d2dBlendPixel(
								rt.rgba,
								rt.width,
								rt.height,
								x,
								y,
								bmp.rgba[si] / 255,
								bmp.rgba[si + 1] / 255,
								bmp.rgba[si + 2] / 255,
								(bmp.rgba[si + 3] / 255) * opacity,
							);
						}
					}
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'ID2D1HwndRenderTarget::DrawText': {
				// (this, stringPtr, stringLength, textFormat, layoutRectPtr, defaultFillBrush, options, measuringMode)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const strPtr = readArg(cpu, 1);
				const strLen = readArg(cpu, 2) >>> 0;
				const fmt = this.dwriteTextFormats.get(readArg(cpu, 3) >>> 0);
				const rectPtr = readArg(cpu, 4);
				const brush = this.d2dBrushes.get(readArg(cpu, 5) >>> 0);
				if (rt && strPtr && rectPtr && brush) {
					let text = mem.readWString(strPtr);
					if (strLen > 0 && strLen < text.length) text = text.slice(0, strLen);
					const left = mem.readF32(rectPtr);
					const top = mem.readF32(rectPtr + 4);
					const right = mem.readF32(rectPtr + 8);
					const bottom = mem.readF32(rectPtr + 12);
					d2dDrawTextPixels(rt, text, left, top, right, bottom, brush, fmt?.fontSize ?? 12);
				}
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'ID2D1HwndRenderTarget::DrawTextLayout': {
				// (this, originX, originY, textLayout, defaultFillBrush, options)
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const ox = u32ToF32(readArg(cpu, 1));
				const oy = u32ToF32(readArg(cpu, 2));
				const layout = this.dwriteTextLayouts.get(readArg(cpu, 3) >>> 0);
				const brush = this.d2dBrushes.get(readArg(cpu, 4) >>> 0);
				if (rt && layout && brush) {
					d2dDrawTextPixels(
						rt,
						layout.text,
						ox,
						oy,
						ox + layout.maxWidth,
						oy + layout.maxHeight,
						brush,
						layout.fontSize,
					);
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'ID2D1HwndRenderTarget::Resize': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const sizePtr = readArg(cpu, 1);
				if (rt && sizePtr) {
					const nw = Math.max(1, mem.readU32(sizePtr) >>> 0);
					const nh = Math.max(1, mem.readU32(sizePtr + 4) >>> 0);
					rt.width = nw;
					rt.height = nh;
					rt.rgba = new Uint8Array(nw * nh * 4);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'ID2D1HwndRenderTarget::GetHwnd': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, rt ? rt.hwnd : 0, 1);
				return true;
			}
			case 'ID2D1HwndRenderTarget::SetDpi': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				if (rt) {
					rt.dpiX = u32ToF32(readArg(cpu, 1)) || 96;
					rt.dpiY = u32ToF32(readArg(cpu, 2)) || 96;
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID2D1HwndRenderTarget::GetDpi': {
				const rt = this.d2dRenderTargets.get(readArg(cpu, 0) >>> 0);
				const pX = readArg(cpu, 1);
				const pY = readArg(cpu, 2);
				if (pX) mem.writeF32(pX, rt?.dpiX ?? 96);
				if (pY) mem.writeF32(pY, rt?.dpiY ?? 96);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'ID2D1HwndRenderTarget::Flush': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			// ---- ID2D1SolidColorBrush ----
			case 'ID2D1SolidColorBrush::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const b = this.d2dBrushes.get(self >>> 0);
				if (b) b.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1SolidColorBrush::AddRef': {
				const b = this.d2dBrushes.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, b ? ++b.refCount : 1, 1);
				return true;
			}
			case 'ID2D1SolidColorBrush::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const b = this.d2dBrushes.get(self);
				const rc = b ? Math.max(0, --b.refCount) : 0;
				if (rc === 0) this.d2dBrushes.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'ID2D1SolidColorBrush::SetOpacity': {
				const b = this.d2dBrushes.get(readArg(cpu, 0) >>> 0);
				if (b) b.opacity = clamp01(u32ToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'ID2D1SolidColorBrush::SetColor': {
				const b = this.d2dBrushes.get(readArg(cpu, 0) >>> 0);
				const colorPtr = readArg(cpu, 1);
				if (b && colorPtr) {
					b.r = mem.readF32(colorPtr);
					b.g = mem.readF32(colorPtr + 4);
					b.b = mem.readF32(colorPtr + 8);
					b.a = mem.readF32(colorPtr + 12);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			// ---- ID2D1Bitmap ----
			case 'ID2D1Bitmap::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const bmp = this.d2dBitmaps.get(self >>> 0);
				if (bmp) bmp.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1Bitmap::AddRef': {
				const bmp = this.d2dBitmaps.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, bmp ? ++bmp.refCount : 1, 1);
				return true;
			}
			case 'ID2D1Bitmap::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const bmp = this.d2dBitmaps.get(self);
				const rc = bmp ? Math.max(0, --bmp.refCount) : 0;
				if (rc === 0) this.d2dBitmaps.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =======================================================================
	// 7. dwrite.dll (DirectWrite factory, TextFormat, TextLayout)
	// =======================================================================
	private createDWriteFactory(mem: GuestMemory): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFactory', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetSystemFontCollection',
			'CreateCustomFontCollection',
			'RegisterFontCollectionLoader',
			'UnregisterFontCollectionLoader',
			'CreateFontFileReference',
			'CreateCustomFontFileReference',
			'CreateFontFace',
			'CreateRenderingParams',
			'CreateMonitorRenderingParams',
			'CreateCustomRenderingParams',
			'RegisterFontFileLoader',
			'UnregisterFontFileLoader',
			'CreateTextFormat',
			'CreateTypography',
			'GetGdiInterop',
			'CreateTextLayout',
			'CreateGdiCompatibleTextLayout',
		]);
		const addr = this.allocComObject(mem, vt);
		this.dwriteFactories.set(addr, { addr, refCount: 1 });
		return addr;
	}

	private createDWriteGdiInterop(mem: GuestMemory): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteGdiInterop', [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateFontFromLOGFONT',
			'ConvertFontToLOGFONT',
			'ConvertFontFaceToLOGFONT',
			'CreateFontFaceFromHdc',
			'CreateBitmapRenderTarget',
		]);
		const addr = this.allocComObject(mem, vt);
		this.dwriteGdiInterops.set(addr, { addr, refCount: 1 });
		return addr;
	}

	private createDWriteBitmapRenderTarget(
		mem: GuestMemory,
		hdc: number,
		width: number,
		height: number,
	): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteBitmapRenderTarget', [
			'QueryInterface',
			'AddRef',
			'Release',
			'DrawGlyphRun',
			'GetMemoryDC',
			'GetPixelsPerDip',
			'SetPixelsPerDip',
			'GetCurrentTransform',
			'SetCurrentTransform',
			'GetSize',
			'Resize',
		]);
		const w = Math.max(0, Math.min(8192, width >>> 0));
		const h = Math.max(0, Math.min(8192, height >>> 0));
		const addr = this.allocComObject(mem, vt);
		const memHdc = hdc !== 0 ? hdc >>> 0 : this.nextDWriteHdc++;
		this.dwriteBitmapRenderTargets.set(addr, {
			addr,
			refCount: 1,
			hdc: memHdc,
			width: w,
			height: h,
			pixelsPerDip: 1.0,
			transform: new Float32Array([1, 0, 0, 1, 0, 0]),
			rgba: new Uint8Array(w * h * 4),
		});
		return addr;
	}

	private readDWriteLogFontW(mem: GuestMemory, pLogFont: number): {
		bytes: Uint8Array;
		faceName: string;
		weight: number;
		italic: boolean;
	} {
		const LOGFONTW_SIZE = 92;
		const bytes = new Uint8Array(LOGFONTW_SIZE);
		if (pLogFont !== 0) {
			bytes.set(mem.readBytes(pLogFont, LOGFONTW_SIZE));
			const weight = mem.readI32(pLogFont + 16) || 400;
			const italic = mem.readU8(pLogFont + 20) !== 0;
			const faceName = mem.readWString(pLogFont + 28, 32) || 'Segoe UI';
			return { bytes, faceName, weight, italic };
		}
		const view = new DataView(bytes.buffer);
		view.setInt32(0, -12, true);
		view.setInt32(16, 400, true);
		const name = 'Segoe UI';
		for (let i = 0; i < name.length; i++) {
			view.setUint16(28 + i * 2, name.charCodeAt(i), true);
		}
		return { bytes, faceName: name, weight: 400, italic: false };
	}

	private createDWriteFont(mem: GuestMemory, pLogFont: number): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFont', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFontFamily',
			'GetWeight',
			'GetStretch',
			'GetStyle',
			'IsSymbolFont',
			'GetFaceNames',
			'GetInformationalStrings',
			'GetSimulations',
			'GetMetrics',
			'HasCharacter',
			'CreateFontFace',
		]);
		const lf = this.readDWriteLogFontW(mem, pLogFont);
		const addr = this.allocComObject(mem, vt);
		this.dwriteFonts.set(addr, {
			addr,
			refCount: 1,
			logFont: lf.bytes,
			faceName: lf.faceName,
			weight: lf.weight,
			italic: lf.italic,
		});
		return addr;
	}

	private createDWriteFontFace(
		mem: GuestMemory,
		source?: DWriteFontObj,
	): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFontFace', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetType',
			'GetFiles',
			'GetIndex',
			'GetSimulations',
			'IsSymbolFont',
			'GetMetrics',
			'GetGlyphCount',
			'GetDesignGlyphMetrics',
			'GetGlyphIndices',
			'TryGetFontTable',
			'ReleaseFontTable',
			'GetGlyphRunOutline',
			'GetRecommendedRenderingMode',
			'GetGdiCompatibleMetrics',
			'GetGdiCompatibleGlyphMetrics',
		]);
		const lf = source
			? { bytes: new Uint8Array(source.logFont), faceName: source.faceName, weight: source.weight, italic: source.italic }
			: this.readDWriteLogFontW(mem, 0);
		const addr = this.allocComObject(mem, vt);
		this.dwriteFontFaces.set(addr, {
			addr,
			refCount: 1,
			logFont: lf.bytes,
			faceName: lf.faceName,
			weight: lf.weight,
			italic: lf.italic,
		});
		return addr;
	}

	private createDWriteTextFormat(
		mem: GuestMemory,
		fontFamily: string,
		fontSize: number,
		fontWeight: number,
	): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteTextFormat', [
			'QueryInterface',
			'AddRef',
			'Release',
		]);
		const addr = this.allocComObject(mem, vt);
		this.dwriteTextFormats.set(addr, { addr, refCount: 1, fontFamily, fontSize, fontWeight });
		return addr;
	}

	private createDWriteTextLayout(
		mem: GuestMemory,
		text: string,
		fontSize: number,
		maxWidth: number,
		maxHeight: number,
	): number {
		const vt = this.registerComVtable(mem, 'dwrite.dll', 'IDWriteTextLayout', [
			'QueryInterface',
			'AddRef',
			'Release',
		]);
		const addr = this.allocComObject(mem, vt);
		this.dwriteTextLayouts.set(addr, { addr, refCount: 1, text, fontSize, maxWidth, maxHeight });
		return addr;
	}

	private dispatchDWrite(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DWriteCreateFactory': {
				// (factoryType, iid, factoryOut)
				const ppFactory = readArg(cpu, 2);
				if (!ppFactory) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				mem.writeU32(ppFactory, this.createDWriteFactory(mem));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFactory::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv) mem.writeU32(ppv, self);
				const f = this.dwriteFactories.get(self >>> 0);
				if (f) f.refCount++;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFactory::AddRef': {
				const f = this.dwriteFactories.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, f ? ++f.refCount : 1, 1);
				return true;
			}
			case 'IDWriteFactory::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const f = this.dwriteFactories.get(self);
				const rc = f ? Math.max(0, --f.refCount) : 0;
				if (rc === 0) this.dwriteFactories.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDWriteFactory::GetGdiInterop': {
				// (this, IDWriteGdiInterop **gdiInterop)
				const ppInterop = readArg(cpu, 1);
				if (!ppInterop) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(ppInterop, this.createDWriteGdiInterop(mem));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteGdiInterop::QueryInterface':
			case 'IDWriteBitmapRenderTarget::QueryInterface':
			case 'IDWriteFont::QueryInterface':
			case 'IDWriteFontFace::QueryInterface': {
				const self = readArg(cpu, 0) >>> 0;
				const riid = readArg(cpu, 1) >>> 0;
				const ppv = readArg(cpu, 2);
				let matches = false;
				if (riid !== 0) {
					const d1 = mem.readU32(riid) >>> 0;
					const d2 = mem.readU16(riid + 4);
					const d3 = mem.readU16(riid + 6);
					const isIUnknown = d1 === 0x00000000 && d2 === 0x0000 && d3 === 0x0000;
					const isGdiInterop = d1 === 0x1edd9491 && d2 === 0x9853 && d3 === 0x4299;
					const isBmpRt = d1 === 0x5e5a32a3 && d2 === 0x8dff && d3 === 0x4773;
					const isFont = d1 === 0xacd16696 && d2 === 0x8c14 && d3 === 0x4f5d;
					const isFontFace = d1 === 0x5f49804d && d2 === 0x7024 && d3 === 0x4d43;
					matches =
						isIUnknown ||
						(fn === 'IDWriteGdiInterop::QueryInterface' && isGdiInterop) ||
						(fn === 'IDWriteBitmapRenderTarget::QueryInterface' && isBmpRt) ||
						(fn === 'IDWriteFont::QueryInterface' && isFont) ||
						(fn === 'IDWriteFontFace::QueryInterface' && isFontFace);
				}
				if (matches) {
					if (ppv) mem.writeU32(ppv, self);
					const obj =
						this.dwriteGdiInterops.get(self) ??
						this.dwriteBitmapRenderTargets.get(self) ??
						this.dwriteFonts.get(self) ??
						this.dwriteFontFaces.get(self);
					if (obj) obj.refCount++;
					returnStdcall(cpu, S_OK, 3);
				} else {
					if (ppv) mem.writeU32(ppv, 0);
					returnStdcall(cpu, 0x8000_4002 /* E_NOINTERFACE */, 3);
				}
				return true;
			}
			case 'IDWriteGdiInterop::AddRef':
			case 'IDWriteBitmapRenderTarget::AddRef':
			case 'IDWriteFont::AddRef':
			case 'IDWriteFontFace::AddRef': {
				const self = readArg(cpu, 0) >>> 0;
				const obj =
					this.dwriteGdiInterops.get(self) ??
					this.dwriteBitmapRenderTargets.get(self) ??
					this.dwriteFonts.get(self) ??
					this.dwriteFontFaces.get(self);
				returnStdcall(cpu, obj ? ++obj.refCount : 2, 1);
				return true;
			}
			case 'IDWriteGdiInterop::Release':
			case 'IDWriteBitmapRenderTarget::Release':
			case 'IDWriteFont::Release':
			case 'IDWriteFontFace::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const obj =
					this.dwriteGdiInterops.get(self) ??
					this.dwriteBitmapRenderTargets.get(self) ??
					this.dwriteFonts.get(self) ??
					this.dwriteFontFaces.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				if (rc === 0) {
					this.dwriteGdiInterops.delete(self);
					this.dwriteBitmapRenderTargets.delete(self);
					this.dwriteFonts.delete(self);
					this.dwriteFontFaces.delete(self);
				}
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDWriteGdiInterop::CreateFontFromLOGFONT': {
				const pLogFont = readArg(cpu, 1);
				const ppFont = readArg(cpu, 2);
				if (!ppFont) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				mem.writeU32(ppFont, this.createDWriteFont(mem, pLogFont));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::ConvertFontToLOGFONT': {
				const font = this.dwriteFonts.get(readArg(cpu, 1) >>> 0);
				const pLogFont = readArg(cpu, 2);
				const pIsSystem = readArg(cpu, 3);
				const lf = font ? font.logFont : this.readDWriteLogFontW(mem, 0).bytes;
				if (pLogFont) mem.writeBytes(pLogFont, lf);
				if (pIsSystem) mem.writeU32(pIsSystem, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDWriteGdiInterop::ConvertFontFaceToLOGFONT': {
				const face = this.dwriteFontFaces.get(readArg(cpu, 1) >>> 0);
				const pLogFont = readArg(cpu, 2);
				const lf = face ? face.logFont : this.readDWriteLogFontW(mem, 0).bytes;
				if (pLogFont) mem.writeBytes(pLogFont, lf);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::CreateFontFaceFromHdc': {
				const ppFace = readArg(cpu, 2);
				if (!ppFace) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				mem.writeU32(ppFace, this.createDWriteFontFace(mem));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::CreateBitmapRenderTarget': {
				const hdc = readArg(cpu, 1) >>> 0;
				const width = readArg(cpu, 2) >>> 0;
				const height = readArg(cpu, 3) >>> 0;
				const ppRt = readArg(cpu, 4);
				if (!ppRt) {
					returnStdcall(cpu, E_POINTER, 5);
					return true;
				}
				mem.writeU32(ppRt, this.createDWriteBitmapRenderTarget(mem, hdc, width, height));
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::DrawGlyphRun': {
				const pBlackBox = readArg(cpu, 7);
				if (pBlackBox) mem.zero(pBlackBox, 16);
				returnStdcall(cpu, S_OK, 8);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetMemoryDC': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, rt ? rt.hdc : 0, 1);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetPixelsPerDip': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, f32ToU32(rt ? rt.pixelsPerDip : 1.0), 1);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::SetPixelsPerDip': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				const ppd = u32ToF32(readArg(cpu, 1));
				if (rt && ppd > 0) rt.pixelsPerDip = ppd;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetCurrentTransform': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				const pTx = readArg(cpu, 1);
				if (pTx) {
					const m = rt ? rt.transform : [1, 0, 0, 1, 0, 0];
					for (let i = 0; i < 6; i++) mem.writeF32(pTx + i * 4, m[i]);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::SetCurrentTransform': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				const pTx = readArg(cpu, 1);
				if (rt) {
					if (pTx) {
						for (let i = 0; i < 6; i++) rt.transform[i] = mem.readF32(pTx + i * 4);
					} else {
						rt.transform.set([1, 0, 0, 1, 0, 0]);
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetSize': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				const pSize = readArg(cpu, 1);
				if (pSize) {
					mem.writeU32(pSize, rt ? rt.width : 0);
					mem.writeU32(pSize + 4, rt ? rt.height : 0);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::Resize': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0) >>> 0);
				const width = Math.max(0, Math.min(8192, readArg(cpu, 1) >>> 0));
				const height = Math.max(0, Math.min(8192, readArg(cpu, 2) >>> 0));
				if (rt) {
					rt.width = width;
					rt.height = height;
					rt.rgba = new Uint8Array(width * height * 4);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFont::GetWeight': {
				const font = this.dwriteFonts.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, font ? font.weight : 400, 1);
				return true;
			}
			case 'IDWriteFont::GetStretch': {
				returnStdcall(cpu, 5, 1);
				return true;
			}
			case 'IDWriteFont::GetStyle': {
				const font = this.dwriteFonts.get(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, font?.italic ? 2 : 0, 1);
				return true;
			}
			case 'IDWriteFont::IsSymbolFont':
			case 'IDWriteFont::GetSimulations':
			case 'IDWriteFontFace::IsSymbolFont':
			case 'IDWriteFontFace::GetSimulations':
			case 'IDWriteFontFace::GetIndex': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDWriteFont::CreateFontFace': {
				const font = this.dwriteFonts.get(readArg(cpu, 0) >>> 0);
				const ppFace = readArg(cpu, 1);
				if (!ppFace) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(ppFace, this.createDWriteFontFace(mem, font));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteFontFace::GetType': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDWriteFontFace::GetGlyphCount': {
				returnStdcall(cpu, 256, 1);
				return true;
			}
			case 'IDWriteFontFace::ReleaseFontTable': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteFactory::CreateTextFormat': {
				// (this, fontFamilyName, fontCollection, fontWeight, fontStyle, fontStretch, fontSize, localeName, textFormatOut)
				const familyPtr = readArg(cpu, 1);
				const weight = readArg(cpu, 3) >>> 0;
				const fontSize = u32ToF32(readArg(cpu, 6)) || 12;
				const ppFmt = readArg(cpu, 8);
				if (!ppFmt) {
					returnStdcall(cpu, E_POINTER, 9);
					return true;
				}
				const family = familyPtr ? mem.readWString(familyPtr) : 'Segoe UI';
				mem.writeU32(ppFmt, this.createDWriteTextFormat(mem, family, fontSize, weight));
				returnStdcall(cpu, S_OK, 9);
				return true;
			}
			case 'IDWriteFactory::CreateTextLayout': {
				// (this, stringPtr, stringLength, textFormat, maxWidth, maxHeight, textLayoutOut)
				const strPtr = readArg(cpu, 1);
				const strLen = readArg(cpu, 2) >>> 0;
				const fmt = this.dwriteTextFormats.get(readArg(cpu, 3) >>> 0);
				const maxW = u32ToF32(readArg(cpu, 4)) || 1000;
				const maxH = u32ToF32(readArg(cpu, 5)) || 1000;
				const ppLayout = readArg(cpu, 6);
				if (!ppLayout) {
					returnStdcall(cpu, E_POINTER, 7);
					return true;
				}
				let text = strPtr ? mem.readWString(strPtr) : '';
				if (strLen > 0 && strLen < text.length) text = text.slice(0, strLen);
				mem.writeU32(ppLayout, this.createDWriteTextLayout(mem, text, fmt?.fontSize ?? 12, maxW, maxH));
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDWriteTextFormat::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const f = this.dwriteTextFormats.get(self);
				const rc = f ? Math.max(0, --f.refCount) : 0;
				if (rc === 0) this.dwriteTextFormats.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDWriteTextLayout::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const l = this.dwriteTextLayouts.get(self);
				const rc = l ? Math.max(0, --l.refCount) : 0;
				if (rc === 0) this.dwriteTextLayouts.delete(self);
				returnStdcall(cpu, rc, 1);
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
