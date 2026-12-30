// Dedicated GPU render worker for vibeDOS.
// Receives a transferred OffscreenCanvas and SharedArrayBuffer control/video buffers,
// uploads only dirty scanlines from SharedArrayBuffer directly to the GPU, and presents
// with WebGPU (primary), WebGL2 (automatic fallback), or OffscreenCanvas 2D (final fallback).

import {
	CTRL_DIRTY_Y0,
	CTRL_DIRTY_Y1,
	CTRL_FRAME_SEQ,
	CTRL_VIDEO_HEIGHT,
	CTRL_VIDEO_WIDTH,
	SharedControlBridge,
} from '../../dos/worker';
import type {
	VibeDosGpuBackend,
	VibeDosGpuInfo,
	VibeDosGraphicsController,
	VibeDosShaderMode,
} from './vibeDosProtocol';

export type { VibeDosGpuBackend, VibeDosGpuInfo, VibeDosGraphicsController, VibeDosShaderMode };
export type VibeDosGpuFilter = 'nearest' | 'linear';

export type VibeDosGpuWorkerInMsg =
	| {
		type: 'init';
		canvas: OffscreenCanvas;
		controlBuffer: SharedArrayBuffer;
		videoBuffer: SharedArrayBuffer;
		filter?: VibeDosGpuFilter;
		shaderMode?: VibeDosShaderMode;
		enable3d?: boolean;
		graphicsController?: VibeDosGraphicsController;
		vramMb?: number;
	}
	| {
		type: 'rebind';
		controlBuffer: SharedArrayBuffer;
		videoBuffer: SharedArrayBuffer;
		enable3d?: boolean;
		graphicsController?: VibeDosGraphicsController;
		vramMb?: number;
	}
	| { type: 'reset' }
	| { type: 'redraw' }
	| { type: 'set-active'; active: boolean }
	| { type: 'set-filter'; filter: VibeDosGpuFilter }
	| { type: 'set-shader-mode'; mode: VibeDosShaderMode }
	| {
		type: 'capture';
		reqId: number;
		kind?: 'preview' | 'screenshot';
		maxWidth?: number;
		maxHeight?: number;
	}
	| { type: 'detach' }
	| { type: 'stop' };

export type VibeDosGpuWorkerOutMsg =
	| { type: 'ready'; backend: VibeDosGpuBackend; gpuInfo: VibeDosGpuInfo }
	| { type: 'gpu-info'; gpuInfo: VibeDosGpuInfo }
	| { type: 'resize'; width: number; height: number }
	| { type: 'capture-result'; reqId: number; dataUrl: string | null }
	| { type: 'error'; message: string };

// Minimal WebGPU interfaces so this worker compiles under tsconfig.dom.json without @webgpu/types.
interface GpuTextureViewLike {
	readonly label?: string;
}

interface GpuTextureLike {
	createView(): GpuTextureViewLike;
	destroy(): void;
}

interface GpuSamplerLike {
	readonly label?: string;
}

interface GpuBufferLike {
	destroy(): void;
}

interface GpuBindGroupLayoutLike {
	readonly label?: string;
}

interface GpuBindGroupLike {
	readonly label?: string;
}

interface GpuRenderPipelineLike {
	getBindGroupLayout(index: number): GpuBindGroupLayoutLike;
}

interface GpuRenderPassEncoderLike {
	setPipeline(pipeline: GpuRenderPipelineLike): void;
	setBindGroup(index: number, bindGroup: GpuBindGroupLike): void;
	draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
	end(): void;
}

interface GpuCommandBufferLike {
	readonly label?: string;
}

interface GpuCommandEncoderLike {
	beginRenderPass(descriptor: {
		colorAttachments: Array<{
			view: GpuTextureViewLike;
			loadOp: 'clear' | 'load';
			storeOp: 'store' | 'discard';
			clearValue?: { r: number; g: number; b: number; a: number };
		}>;
	}): GpuRenderPassEncoderLike;
	finish(): GpuCommandBufferLike;
}

interface GpuQueueLike {
	writeTexture(
		destination: {
			texture: GpuTextureLike;
			origin?: { x?: number; y?: number; z?: number };
		},
		data: ArrayBufferView,
		dataLayout: {
			offset?: number;
			bytesPerRow?: number;
			rowsPerImage?: number;
		},
		size: {
			width: number;
			height: number;
			depthOrArrayLayers?: number;
		}
	): void;
	writeBuffer(buffer: GpuBufferLike, bufferOffset: number, data: ArrayBufferView): void;
	submit(commandBuffers: GpuCommandBufferLike[]): void;
}

interface GpuDeviceLike {
	readonly queue: GpuQueueLike;
	readonly limits?: { readonly maxTextureDimension2D?: number };
	readonly lost?: Promise<{ reason?: string; message?: string }>;
	createShaderModule(descriptor: { code: string }): unknown;
	createBuffer(descriptor: { size: number; usage: number }): GpuBufferLike;
	createRenderPipeline(descriptor: {
		layout: 'auto';
		vertex: { module: unknown; entryPoint: string };
		fragment: {
			module: unknown;
			entryPoint: string;
			targets: Array<{ format: string }>;
		};
		primitive: { topology: 'triangle-list' };
	}): GpuRenderPipelineLike;
	createSampler(descriptor: {
		magFilter: 'nearest' | 'linear';
		minFilter: 'nearest' | 'linear';
		addressModeU: 'clamp-to-edge';
		addressModeV: 'clamp-to-edge';
	}): GpuSamplerLike;
	createTexture(descriptor: {
		size: { width: number; height: number; depthOrArrayLayers: number };
		format: 'rgba8unorm';
		usage: number;
	}): GpuTextureLike;
	createBindGroup(descriptor: {
		layout: GpuBindGroupLayoutLike;
		entries: Array<{
			binding: number;
			resource: GpuSamplerLike | GpuTextureViewLike | { buffer: GpuBufferLike };
		}>;
	}): GpuBindGroupLike;
	createCommandEncoder(): GpuCommandEncoderLike;
	destroy(): void;
}

interface GpuAdapterInfoLike {
	readonly vendor?: string;
	readonly architecture?: string;
	readonly device?: string;
	readonly description?: string;
}

interface GpuAdapterLike {
	readonly info?: GpuAdapterInfoLike;
	requestAdapterInfo?(): Promise<GpuAdapterInfoLike>;
	requestDevice(): Promise<GpuDeviceLike>;
}

interface GpuCanvasContextLike {
	configure(config: {
		device: GpuDeviceLike;
		format: string;
		alphaMode: 'opaque' | 'premultiplied';
	}): void;
	unconfigure?(): void;
	getCurrentTexture(): GpuTextureLike;
}

interface GpuNavigatorLike {
	gpu?: {
		requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GpuAdapterLike | null>;
		getPreferredCanvasFormat(): string;
	};
}

interface WorkerScopeLike {
	onmessage: ((ev: MessageEvent<VibeDosGpuWorkerInMsg>) => void) | null;
	postMessage(message: VibeDosGpuWorkerOutMsg): void;
	requestAnimationFrame?: (cb: (ts: number) => void) => number;
	cancelAnimationFrame?: (id: number) => void;
}

const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x04;
const GPU_BUFFER_USAGE_COPY_DST = 0x08;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const WEBGPU_INIT_TIMEOUT_MS = 2500;
const PREVIEW_MAX_WIDTH = 640;
const PREVIEW_MAX_HEIGHT = 480;

// Downscale an OffscreenCanvas with iterative 2x mip steps so thin 1px strokes
// of 8pt/9pt guest UI fonts stay legible instead of aliasing in a single pass.
function downscaleOffscreenCanvas(
	source: OffscreenCanvas,
	maxWidth: number,
	maxHeight: number
): OffscreenCanvas {
	const srcW = source.width;
	const srcH = source.height;
	if (srcW <= 0 || srcH <= 0 || (srcW <= maxWidth && srcH <= maxHeight)) {
		return source;
	}
	const scale = Math.min(maxWidth / srcW, maxHeight / srcH);
	const destW = Math.max(1, Math.round(srcW * scale));
	const destH = Math.max(1, Math.round(srcH * scale));
	if (destW >= srcW && destH >= srcH) {
		return source;
	}

	let curCanvas: OffscreenCanvas = source;
	let curW = srcW;
	let curH = srcH;

	while (curW > destW * 2 || curH > destH * 2) {
		const nextW = curW > destW * 2 ? Math.max(destW, Math.ceil(curW / 2)) : curW;
		const nextH = curH > destH * 2 ? Math.max(destH, Math.ceil(curH / 2)) : curH;
		const step = new OffscreenCanvas(nextW, nextH);
		const stepCtx = step.getContext('2d', { alpha: false });
		if (!stepCtx) break;
		stepCtx.imageSmoothingEnabled = true;
		stepCtx.imageSmoothingQuality = 'high';
		stepCtx.drawImage(curCanvas, 0, 0, curW, curH, 0, 0, nextW, nextH);
		curCanvas = step;
		curW = nextW;
		curH = nextH;
	}

	const out = new OffscreenCanvas(destW, destH);
	const outCtx = out.getContext('2d', { alpha: false });
	if (!outCtx) return curCanvas;
	outCtx.imageSmoothingEnabled = true;
	outCtx.imageSmoothingQuality = 'high';
	outCtx.drawImage(curCanvas, 0, 0, curW, curH, 0, 0, destW, destH);
	return out;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
	return new Promise<T | null>((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			resolve(null);
		}, ms);
		promise.then(
			(val) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(val);
			},
			(err) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				reject(err);
			}
		);
	});
}

const WGSL_FULLSCREEN_SHADER = /* wgsl */ `
struct VsOut {
	@builtin(position) pos: vec4<f32>,
	@location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
	var positions = array<vec2<f32>, 3>(
		vec2<f32>(-1.0, -1.0),
		vec2<f32>(3.0, -1.0),
		vec2<f32>(-1.0, 3.0),
	);
	var uvs = array<vec2<f32>, 3>(
		vec2<f32>(0.0, 1.0),
		vec2<f32>(2.0, 1.0),
		vec2<f32>(0.0, -1.0),
	);
	var out: VsOut;
	out.pos = vec4<f32>(positions[vid], 0.0, 1.0);
	out.uv = uvs[vid];
	return out;
}

@group(0) @binding(0) var uNearestSampler: sampler;
@group(0) @binding(1) var uLinearSampler: sampler;
@group(0) @binding(2) var uTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u_params: vec4<f32>;

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
	let mode = u_params.z;
	if (mode < 0.5) {
		return textureSampleLevel(uTex, uNearestSampler, in.uv, 0.0);
	}
	let color = textureSampleLevel(uTex, uLinearSampler, in.uv, 0.0);
	if (mode < 1.5) {
		return color;
	}

	let texW = max(u_params.x, 1.0);
	let texH = max(u_params.y, 1.0);
	let scanline = 0.84 + 0.16 * cos(in.uv.y * texH * 6.2831853);

	let subpixel = fract(in.uv.x * texW) * 3.0;
	var grille = vec3<f32>(0.96, 0.96, 0.96);
	if (subpixel < 1.0) {
		grille = vec3<f32>(1.04, 0.95, 0.95);
	} else if (subpixel < 2.0) {
		grille = vec3<f32>(0.95, 1.04, 0.95);
	} else {
		grille = vec3<f32>(0.95, 0.95, 1.04);
	}

	let centered = in.uv * 2.0 - vec2<f32>(1.0, 1.0);
	let vignette = clamp(1.0 - dot(centered, centered) * 0.16, 0.72, 1.0);
	let rgb = clamp(color.rgb * scanline * grille * vignette * 1.08, vec3<f32>(0.0), vec3<f32>(1.0));
	return vec4<f32>(rgb, 1.0);
}
`;

const GLSL_VERTEX_SHADER = `#version 300 es
out vec2 vUv;
void main() {
	vec2 pos = vec2(
		gl_VertexID == 1 ? 3.0 : -1.0,
		gl_VertexID == 2 ? 3.0 : -1.0
	);
	vUv = vec2(
		gl_VertexID == 1 ? 2.0 : 0.0,
		gl_VertexID == 2 ? -1.0 : 1.0
	);
	gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const GLSL_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;
void main() {
	vec4 color = texture(uTex, vUv);
	if (uParams.z < 1.5) {
		fragColor = color;
		return;
	}
	float texW = max(uParams.x, 1.0);
	float texH = max(uParams.y, 1.0);
	float scanline = 0.84 + 0.16 * cos(vUv.y * texH * 6.2831853);

	float subpixel = fract(vUv.x * texW) * 3.0;
	vec3 grille = vec3(0.96);
	if (subpixel < 1.0) {
		grille = vec3(1.04, 0.95, 0.95);
	} else if (subpixel < 2.0) {
		grille = vec3(0.95, 1.04, 0.95);
	} else {
		grille = vec3(0.95, 0.95, 1.04);
	}

	vec2 centered = vUv * 2.0 - vec2(1.0);
	float vignette = clamp(1.0 - dot(centered, centered) * 0.16, 0.72, 1.0);
	vec3 rgb = clamp(color.rgb * scanline * grille * vignette * 1.08, vec3(0.0), vec3(1.0));
	fragColor = vec4(rgb, 1.0);
}
`;

export const GPU_PIXEL_FMT = {
	BGRA32: 0,
	BGR24: 1,
	RGB565: 2,
	RGB555: 3,
	R8_PALETTE: 4,
} as const;

export const MAX_GPU_CMDS_PER_FRAME = 1024;
export const MAX_GPU_PIXELS_PER_FRAME = 16_777_216;

// WGSL pixel-format unpack shader matching rust/crates/vibe-dev/src/gpu_cmd.rs (GpuPixelFmt)
// and svga.rs::convert_line bit-for-bit. All offsets are bounds-checked against uUnpack.vramBytes.
export const WGSL_UNPACK_SHADER = /* wgsl */ `
struct UnpackUniforms {
	dstWidth: u32,
	dstHeight: u32,
	srcOffset: u32,
	srcStride: u32,
	fmt: u32,
	vramBytes: u32,
	_pad0: u32,
	_pad1: u32,
};

@group(0) @binding(0) var<storage, read> uVram: array<u32>;
@group(0) @binding(1) var<uniform> uPalette: array<u32, 256>;
@group(0) @binding(2) var<uniform> uUnpack: UnpackUniforms;

fn read_vram_byte(byteOff: u32) -> u32 {
	if (byteOff >= uUnpack.vramBytes) {
		return 0u;
	}
	let wordIdx = byteOff >> 2u;
	let shift = (byteOff & 3u) << 3u;
	return (uVram[wordIdx] >> shift) & 0xFFu;
}

fn unpack_pixel(x: u32, y: u32) -> vec4<f32> {
	let rowBase = uUnpack.srcOffset + y * uUnpack.srcStride;
	let fmt = uUnpack.fmt;
	if (fmt == 0u) {
		// BGRA32 -> opaque RGBA
		let off = rowBase + x * 4u;
		if (off + 3u >= uUnpack.vramBytes) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
		let b = f32(read_vram_byte(off)) / 255.0;
		let g = f32(read_vram_byte(off + 1u)) / 255.0;
		let r = f32(read_vram_byte(off + 2u)) / 255.0;
		return vec4<f32>(r, g, b, 1.0);
	}
	if (fmt == 1u) {
		// BGR24 -> opaque RGBA
		let off = rowBase + x * 3u;
		if (off + 2u >= uUnpack.vramBytes) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
		let b = f32(read_vram_byte(off)) / 255.0;
		let g = f32(read_vram_byte(off + 1u)) / 255.0;
		let r = f32(read_vram_byte(off + 2u)) / 255.0;
		return vec4<f32>(r, g, b, 1.0);
	}
	if (fmt == 2u) {
		// RGB565 little-endian
		let off = rowBase + x * 2u;
		if (off + 1u >= uUnpack.vramBytes) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
		let px = read_vram_byte(off) | (read_vram_byte(off + 1u) << 8u);
		let r5 = (px >> 11u) & 0x1Fu;
		let g6 = (px >> 5u) & 0x3Fu;
		let b5 = px & 0x1Fu;
		let r8 = (r5 << 3u) | (r5 >> 2u);
		let g8 = (g6 << 2u) | (g6 >> 4u);
		let b8 = (b5 << 3u) | (b5 >> 2u);
		return vec4<f32>(f32(r8) / 255.0, f32(g8) / 255.0, f32(b8) / 255.0, 1.0);
	}
	if (fmt == 3u) {
		// RGB555 little-endian
		let off = rowBase + x * 2u;
		if (off + 1u >= uUnpack.vramBytes) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
		let px = read_vram_byte(off) | (read_vram_byte(off + 1u) << 8u);
		let r5 = (px >> 10u) & 0x1Fu;
		let g5 = (px >> 5u) & 0x1Fu;
		let b5 = px & 0x1Fu;
		let r8 = (r5 << 3u) | (r5 >> 2u);
		let g8 = (g5 << 3u) | (g5 >> 2u);
		let b8 = (b5 << 3u) | (b5 >> 2u);
		return vec4<f32>(f32(r8) / 255.0, f32(g8) / 255.0, f32(b8) / 255.0, 1.0);
	}
	// R8 palette lookup (packed RGBA u32: R in low byte, G, B, A)
	let off = rowBase + x;
	if (off >= uUnpack.vramBytes) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
	let idx = read_vram_byte(off);
	let p = uPalette[idx];
	let r = f32(p & 0xFFu) / 255.0;
	let g = f32((p >> 8u) & 0xFFu) / 255.0;
	let b = f32((p >> 16u) & 0xFFu) / 255.0;
	return vec4<f32>(r, g, b, 1.0);
}

@fragment
fn fs_unpack(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
	let x = u32(pos.x);
	let y = u32(pos.y);
	if (x >= uUnpack.dstWidth || y >= uUnpack.dstHeight) {
		return vec4<f32>(0.0, 0.0, 0.0, 1.0);
	}
	return unpack_pixel(x, y);
}
`;

// GLSL ES 3.0 pixel-format unpack shaders for WebGL2 (R8UI raw VRAM texture + 256x1 RGBA8 palette).
export const GLSL_UNPACK_VERTEX_SHADER = `#version 300 es
void main() {
	vec2 pos = vec2(
		gl_VertexID == 1 ? 3.0 : -1.0,
		gl_VertexID == 2 ? 3.0 : -1.0
	);
	gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const GLSL_UNPACK_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uRawVram;
uniform sampler2D uPalette;
uniform uvec4 uRect;   // dstW, dstH, srcOffset, srcStride
uniform uvec2 uParams; // fmt (0..4), vramTexWidth
out vec4 fragColor;

uint readVramByte(uint byteOff) {
	uint texW = max(uParams.y, 1u);
	int tx = int(byteOff % texW);
	int ty = int(byteOff / texW);
	return texelFetch(uRawVram, ivec2(tx, ty), 0).r;
}

void main() {
	uint x = uint(gl_FragCoord.x);
	uint y = uint(gl_FragCoord.y);
	if (x >= uRect.x || y >= uRect.y) {
		fragColor = vec4(0.0, 0.0, 0.0, 1.0);
		return;
	}
	uint rowBase = uRect.z + y * uRect.w;
	uint fmt = uParams.x;
	if (fmt == 0u) {
		uint off = rowBase + x * 4u;
		float b = float(readVramByte(off)) / 255.0;
		float g = float(readVramByte(off + 1u)) / 255.0;
		float r = float(readVramByte(off + 2u)) / 255.0;
		fragColor = vec4(r, g, b, 1.0);
		return;
	}
	if (fmt == 1u) {
		uint off = rowBase + x * 3u;
		float b = float(readVramByte(off)) / 255.0;
		float g = float(readVramByte(off + 1u)) / 255.0;
		float r = float(readVramByte(off + 2u)) / 255.0;
		fragColor = vec4(r, g, b, 1.0);
		return;
	}
	if (fmt == 2u) {
		uint off = rowBase + x * 2u;
		uint px = readVramByte(off) | (readVramByte(off + 1u) << 8u);
		uint r5 = (px >> 11u) & 0x1Fu;
		uint g6 = (px >> 5u) & 0x3Fu;
		uint b5 = px & 0x1Fu;
		uint r8 = (r5 << 3u) | (r5 >> 2u);
		uint g8 = (g6 << 2u) | (g6 >> 4u);
		uint b8 = (b5 << 3u) | (b5 >> 2u);
		fragColor = vec4(float(r8) / 255.0, float(g8) / 255.0, float(b8) / 255.0, 1.0);
		return;
	}
	if (fmt == 3u) {
		uint off = rowBase + x * 2u;
		uint px = readVramByte(off) | (readVramByte(off + 1u) << 8u);
		uint r5 = (px >> 10u) & 0x1Fu;
		uint g5 = (px >> 5u) & 0x1Fu;
		uint b5 = px & 0x1Fu;
		uint r8 = (r5 << 3u) | (r5 >> 2u);
		uint g8 = (g5 << 3u) | (g5 >> 2u);
		uint b8 = (b5 << 3u) | (b5 >> 2u);
		fragColor = vec4(float(r8) / 255.0, float(g8) / 255.0, float(b8) / 255.0, 1.0);
		return;
	}
	uint idx = readVramByte(rowBase + x);
	fragColor = vec4(texelFetch(uPalette, ivec2(int(idx), 0), 0).rgb, 1.0);
}
`;

function normalizeShaderMode(mode: unknown): VibeDosShaderMode {
	if (mode === 'linear' || mode === 'crt') return mode;
	return 'nearest';
}

function shaderModeIndex(mode: VibeDosShaderMode): number {
	if (mode === 'linear') return 1;
	if (mode === 'crt') return 2;
	return 0;
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
	return new Promise((resolve) => {
		const reader = new FileReader();
		reader.onloadend = () => {
			resolve(typeof reader.result === 'string' ? reader.result : null);
		};
		reader.onerror = () => {
			resolve(null);
		};
		reader.readAsDataURL(blob);
	});
}

class VibeDosGpuRenderer {
	private readonly post: (msg: VibeDosGpuWorkerOutMsg) => void;
	private readonly scope: WorkerScopeLike;

	private canvas: OffscreenCanvas | null = null;
	private bridge: SharedControlBridge | null = null;
	private videoBytes: Uint8Array | null = null;
	private videoU32: Uint32Array | null = null;
	private shadowU32 = new Uint32Array(0);
	private shadowBytes = new Uint8Array(0);
	private shadowF64: Float64Array | null = null;
	private shadowF64Len = 0;
	private videoF64: Float64Array | null = null;
	private videoF64Buf: ArrayBufferLike | null = null;
	private videoF64Offset = -1;
	private videoF64Len = 0;
	private uploadScratchBytes = new Uint8Array(0);
	private shadowValid = false;

	private backend: VibeDosGpuBackend | null = null;
	private shaderMode: VibeDosShaderMode = 'nearest';
	private enable3d = true;
	private graphicsController: VibeDosGraphicsController = 'VBoxSVGA';
	private vramMb = 8;
	private gpuInfo: VibeDosGpuInfo | null = null;
	private active = true;
	private stopped = false;
	private initPromise: Promise<void> | null = null;

	private width = 0;
	private height = 0;
	private lastSeq = 0;
	private hasRenderedFrame = false;
	private uploadCount = 0;
	private uploadWindowStartMs = performance.now();

	private rafId = 0;
	private timeoutId: ReturnType<typeof setTimeout> | null = null;

	// WebGPU state
	private gpuDevice: GpuDeviceLike | null = null;
	private gpuCtx: GpuCanvasContextLike | null = null;
	private gpuFormat = 'bgra8unorm';
	private gpuPipeline: GpuRenderPipelineLike | null = null;
	private gpuNearestSampler: GpuSamplerLike | null = null;
	private gpuLinearSampler: GpuSamplerLike | null = null;
	private gpuUniformBuffer: GpuBufferLike | null = null;
	private readonly gpuParamsData = new Float32Array(4);
	private gpuTexture: GpuTextureLike | null = null;
	private gpuBindGroup: GpuBindGroupLike | null = null;
	private lastGpuUniformW = -1;
	private lastGpuUniformH = -1;
	private lastGpuUniformMode = -1;

	// WebGL2 state
	private gl: WebGL2RenderingContext | null = null;
	private glProgram: WebGLProgram | null = null;
	private glVao: WebGLVertexArrayObject | null = null;
	private glTexture: WebGLTexture | null = null;
	private glParamsLoc: WebGLUniformLocation | null = null;
	private glTexWidth = 0;
	private glTexHeight = 0;
	private lastGlUniformW = -1;
	private lastGlUniformH = -1;
	private lastGlUniformMode = -1;

	// OffscreenCanvas 2D fallback state
	private ctx2d: OffscreenCanvasRenderingContext2D | null = null;
	private imageData2d: ImageData | null = null;

	constructor(scope: WorkerScopeLike) {
		this.scope = scope;
		this.post = (msg) => scope.postMessage(msg);
	}

	handleMessage(msg: VibeDosGpuWorkerInMsg): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'init': {
				this.stopped = false;
				this.canvas = msg.canvas;
				this.shaderMode = normalizeShaderMode(msg.shaderMode ?? msg.filter);
				this.graphicsController = msg.graphicsController ?? 'VBoxSVGA';
				this.enable3d = this.graphicsController !== 'None' && (msg.enable3d ?? true);
				this.vramMb = Math.max(2, Math.min(128, Math.round(msg.vramMb ?? 8)));
				this.uploadCount = 0;
				this.uploadWindowStartMs = performance.now();
				this.bindBuffers(msg.controlBuffer, msg.videoBuffer);
				this.active = true;
				this.initPromise = this.initBackend();
				return;
			}

			case 'rebind': {
				if (this.stopped) return;
				if (msg.graphicsController) this.graphicsController = msg.graphicsController;
				if (typeof msg.enable3d === 'boolean') {
					this.enable3d = this.graphicsController !== 'None' && msg.enable3d;
				}
				if (typeof msg.vramMb === 'number') {
					this.vramMb = Math.max(2, Math.min(128, Math.round(msg.vramMb)));
				}
				this.bindBuffers(msg.controlBuffer, msg.videoBuffer);
				this.active = true;
				if (this.backend) {
					if (this.gpuInfo) {
						this.gpuInfo = {
							...this.gpuInfo,
							enable3d: this.enable3d && (this.backend === 'webgpu' || this.backend === 'webgl2'),
							graphicsController: this.graphicsController,
							vramMb: this.vramMb,
						};
					}
					this.presentLatestIfChanged();
					this.scheduleLoop();
				}
				return;
			}

			case 'reset': {
				this.lastSeq = 0;
				this.shadowValid = false;
				return;
			}

			case 'redraw': {
				if (this.backend && this.bridge) {
					const presented = this.presentLatestIfChanged();
					if (!presented && this.hasRenderedFrame) {
						this.drawCurrentTexture();
					}
				}
				return;
			}

			case 'set-active': {
				this.active = Boolean(msg.active);
				if (this.active) {
					if (this.backend && this.bridge) {
						const presented = this.presentLatestIfChanged();
						if (!presented && this.hasRenderedFrame) {
							this.drawCurrentTexture();
						}
						this.scheduleLoop();
					}
				} else {
					this.cancelLoop();
				}
				return;
			}

			case 'set-filter': {
				const nextMode = normalizeShaderMode(msg.filter);
				this.setShaderMode(nextMode);
				return;
			}

			case 'set-shader-mode': {
				const nextMode = normalizeShaderMode(msg.mode);
				this.setShaderMode(nextMode);
				return;
			}

			case 'capture': {
				void this.handleCapture(msg.reqId, msg.kind, msg.maxWidth, msg.maxHeight);
				return;
			}

			case 'detach': {
				this.cancelLoop();
				this.bridge = null;
				this.videoBytes = null;
				this.videoU32 = null;
				this.shadowValid = false;
				this.lastSeq = 0;
				this.active = false;
				return;
			}

			case 'stop': {
				this.stopped = true;
				this.active = false;
				this.cancelLoop();
				this.releaseResources();
				return;
			}
		}
	}

	private bindBuffers(controlBuffer: SharedArrayBuffer, videoBuffer: SharedArrayBuffer): void {
		this.bridge = new SharedControlBridge(controlBuffer, videoBuffer);
		this.videoBytes = new Uint8Array(videoBuffer);
		this.videoU32 = new Uint32Array(videoBuffer);
		this.videoF64 = null;
		this.videoF64Buf = null;
		this.videoF64Offset = -1;
		this.videoF64Len = 0;
		this.shadowValid = false;
		this.lastSeq = 0;
	}

	private async initBackend(): Promise<void> {
		if (!this.canvas || this.stopped) return;

		if (this.enable3d && (await this.tryInitWebGpu(this.canvas))) {
			if (this.stopped) {
				this.releaseResources();
				return;
			}
			this.backend = 'webgpu';
			if (this.gpuInfo) {
				this.post({ type: 'ready', backend: 'webgpu', gpuInfo: { ...this.gpuInfo } });
			}
			if (this.active && this.bridge) {
				this.presentLatestIfChanged();
				this.scheduleLoop();
			}
			return;
		}

		if (this.stopped) return;

		if (this.enable3d && this.tryInitWebGl2(this.canvas)) {
			this.backend = 'webgl2';
			if (this.gpuInfo) {
				this.post({ type: 'ready', backend: 'webgl2', gpuInfo: { ...this.gpuInfo } });
			}
			if (this.active && this.bridge) {
				this.presentLatestIfChanged();
				this.scheduleLoop();
			}
			return;
		}

		if (this.tryInit2d(this.canvas)) {
			this.backend = '2d';
			if (this.gpuInfo) {
				this.post({ type: 'ready', backend: '2d', gpuInfo: { ...this.gpuInfo } });
			}
			if (this.active && this.bridge) {
				this.presentLatestIfChanged();
				this.scheduleLoop();
			}
			return;
		}

		this.post({
			type: 'error',
			message: 'Failed to initialize WebGPU, WebGL2, or 2D context on OffscreenCanvas.',
		});
	}

	private async tryInitWebGpu(canvas: OffscreenCanvas): Promise<boolean> {
		try {
			const nav = (globalThis as unknown as { navigator?: GpuNavigatorLike }).navigator;
			if (!nav?.gpu) return false;

			const adapter = await withTimeout(
				nav.gpu.requestAdapter({ powerPreference: 'high-performance' }),
				WEBGPU_INIT_TIMEOUT_MS
			);
			if (!adapter || this.stopped) return false;

			let adapterInfo = adapter.info;
			const hasAdapterFields = Boolean(
				adapterInfo?.description || adapterInfo?.device || adapterInfo?.vendor || adapterInfo?.architecture
			);
			if (!hasAdapterFields && typeof adapter.requestAdapterInfo === 'function') {
				try {
					adapterInfo = (await withTimeout(adapter.requestAdapterInfo(), 1000)) ?? undefined;
				} catch {
					// Ignore optional requestAdapterInfo failures.
				}
			}
			if (this.stopped) return false;

			const device = await withTimeout(adapter.requestDevice(), WEBGPU_INIT_TIMEOUT_MS);
			if (!device || this.stopped) {
				device?.destroy();
				return false;
			}

			const ctx = canvas.getContext('webgpu' as unknown as '2d') as unknown as GpuCanvasContextLike | null;
			if (!ctx) {
				device.destroy();
				return false;
			}

			const format = nav.gpu.getPreferredCanvasFormat();
			this.gpuFormat = format;
			ctx.configure({
				device,
				format,
				alphaMode: 'opaque',
			});

			const shaderModule = device.createShaderModule({ code: WGSL_FULLSCREEN_SHADER });
			const pipeline = device.createRenderPipeline({
				layout: 'auto',
				vertex: { module: shaderModule, entryPoint: 'vs_main' },
				fragment: {
					module: shaderModule,
					entryPoint: 'fs_main',
					targets: [{ format }],
				},
				primitive: { topology: 'triangle-list' },
			});

			const nearestSampler = device.createSampler({
				magFilter: 'nearest',
				minFilter: 'nearest',
				addressModeU: 'clamp-to-edge',
				addressModeV: 'clamp-to-edge',
			});
			const linearSampler = device.createSampler({
				magFilter: 'linear',
				minFilter: 'linear',
				addressModeU: 'clamp-to-edge',
				addressModeV: 'clamp-to-edge',
			});

			const bufUsageObj = (globalThis as unknown as {
				GPUBufferUsage?: { UNIFORM?: number; COPY_DST?: number };
			}).GPUBufferUsage;
			const bufUsage =
				(bufUsageObj?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM) |
				(bufUsageObj?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST);
			const uniformBuffer = device.createBuffer({
				size: 16,
				usage: bufUsage,
			});

			const vendor = adapterInfo?.vendor?.trim() || 'Unknown';
			const architecture = adapterInfo?.architecture?.trim() || 'Unknown';
			const deviceName = adapterInfo?.device?.trim() || '';
			const description = adapterInfo?.description?.trim() || '';
			const adapterName =
				description ||
				deviceName ||
				(vendor !== 'Unknown'
					? `${vendor}${architecture !== 'Unknown' ? ` ${architecture}` : ''}`
					: 'WebGPU Adapter');
			const maxTextureSize = device.limits?.maxTextureDimension2D ?? 8192;

			this.gpuDevice = device;
			this.gpuCtx = ctx;
			this.gpuPipeline = pipeline;
			this.gpuNearestSampler = nearestSampler;
			this.gpuLinearSampler = linearSampler;
			this.gpuUniformBuffer = uniformBuffer;
			this.gpuInfo = {
				backend: 'webgpu',
				adapterName,
				vendor,
				architecture,
				maxTextureSize,
				shaderMode: this.shaderMode,
				uploadsPerSec: 0,
				enable3d: true,
				graphicsController: this.graphicsController,
				vramMb: this.vramMb,
			};

			if (device.lost) {
				void device.lost.then((info) => {
					if (this.stopped || this.gpuDevice !== device) return;
					this.cancelLoop();
					this.post({
						type: 'error',
						message: `WebGPU device lost (${info?.reason ?? 'unknown'}): ${info?.message ?? ''}`.trim(),
					});
				});
			}

			return true;
		} catch {
			this.releaseWebGpu();
			return false;
		}
	}

	private tryInitWebGl2(canvas: OffscreenCanvas): boolean {
		try {
			const gl = canvas.getContext('webgl2', {
				alpha: false,
				antialias: false,
				depth: false,
				stencil: false,
				preserveDrawingBuffer: false,
				powerPreference: 'high-performance',
			});
			if (!gl) return false;

			const vs = gl.createShader(gl.VERTEX_SHADER);
			const fs = gl.createShader(gl.FRAGMENT_SHADER);
			if (!vs || !fs) return false;

			gl.shaderSource(vs, GLSL_VERTEX_SHADER);
			gl.compileShader(vs);
			if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
				gl.deleteShader(vs);
				gl.deleteShader(fs);
				return false;
			}

			gl.shaderSource(fs, GLSL_FRAGMENT_SHADER);
			gl.compileShader(fs);
			if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
				gl.deleteShader(vs);
				gl.deleteShader(fs);
				return false;
			}

			const program = gl.createProgram();
			if (!program) {
				gl.deleteShader(vs);
				gl.deleteShader(fs);
				return false;
			}

			gl.attachShader(program, vs);
			gl.attachShader(program, fs);
			gl.linkProgram(program);
			gl.deleteShader(vs);
			gl.deleteShader(fs);

			if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
				gl.deleteProgram(program);
				return false;
			}

			const vao = gl.createVertexArray();
			const texture = gl.createTexture();
			if (!vao || !texture) {
				if (vao) gl.deleteVertexArray(vao);
				if (texture) gl.deleteTexture(texture);
				gl.deleteProgram(program);
				return false;
			}

			gl.useProgram(program);
			gl.bindVertexArray(vao);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

			const glFilter = this.shaderMode === 'nearest' ? gl.NEAREST : gl.LINEAR;
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glFilter);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glFilter);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

			const uTex = gl.getUniformLocation(program, 'uTex');
			if (uTex) gl.uniform1i(uTex, 0);
			const uParams = gl.getUniformLocation(program, 'uParams');

			let adapterName = String(gl.getParameter(gl.RENDERER) || 'WebGL2 Renderer');
			let vendor = String(gl.getParameter(gl.VENDOR) || 'Unknown');
			const debugExt = gl.getExtension('WEBGL_debug_renderer_info') as {
				UNMASKED_RENDERER_WEBGL: number;
				UNMASKED_VENDOR_WEBGL: number;
			} | null;
			if (debugExt) {
				const unmaskedRenderer = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
				const unmaskedVendor = gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL);
				if (typeof unmaskedRenderer === 'string' && unmaskedRenderer.trim()) {
					adapterName = unmaskedRenderer.trim();
				}
				if (typeof unmaskedVendor === 'string' && unmaskedVendor.trim()) {
					vendor = unmaskedVendor.trim();
				}
			}
			const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;

			this.gl = gl;
			this.glProgram = program;
			this.glVao = vao;
			this.glTexture = texture;
			this.glParamsLoc = uParams;
			this.glTexWidth = 0;
			this.glTexHeight = 0;
			canvas.addEventListener?.(
				'webglcontextlost',
				(ev) => {
					ev.preventDefault();
					if (this.stopped || this.gl !== gl) return;
					this.cancelLoop();
					this.post({ type: 'error', message: 'WebGL2 context lost on OffscreenCanvas.' });
				},
				{ once: true }
			);
			this.gpuInfo = {
				backend: 'webgl2',
				adapterName,
				vendor,
				architecture: 'WebGL2',
				maxTextureSize,
				shaderMode: this.shaderMode,
				uploadsPerSec: 0,
				enable3d: true,
				graphicsController: this.graphicsController,
				vramMb: this.vramMb,
			};
			return true;
		} catch {
			this.releaseWebGl2();
			return false;
		}
	}

	private tryInit2d(canvas: OffscreenCanvas): boolean {
		try {
			const ctx = canvas.getContext('2d', { alpha: false });
			if (!ctx) return false;
			ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
			this.ctx2d = ctx;
			this.gpuInfo = {
				backend: '2d',
				adapterName: 'OffscreenCanvas 2D',
				vendor: 'Browser',
				architecture: 'Software',
				maxTextureSize: 4096,
				shaderMode: this.shaderMode,
				uploadsPerSec: 0,
				enable3d: false,
				graphicsController: this.graphicsController,
				vramMb: this.vramMb,
			};
			return true;
		} catch {
			this.ctx2d = null;
			return false;
		}
	}

	private setShaderMode(nextMode: VibeDosShaderMode): void {
		if (nextMode === this.shaderMode) return;
		this.shaderMode = nextMode;
		if (this.gpuInfo) {
			this.gpuInfo = { ...this.gpuInfo, shaderMode: nextMode };
			this.post({ type: 'gpu-info', gpuInfo: { ...this.gpuInfo } });
		}
		this.applyShaderMode();
		if (this.hasRenderedFrame) {
			this.drawCurrentTexture();
		}
	}

	private applyShaderMode(): void {
		if (this.backend === 'webgl2' && this.gl && this.glTexture) {
			const glFilter = this.shaderMode === 'nearest' ? this.gl.NEAREST : this.gl.LINEAR;
			this.gl.bindTexture(this.gl.TEXTURE_2D, this.glTexture);
			this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, glFilter);
			this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, glFilter);
			return;
		}

		if (this.backend === '2d' && this.ctx2d) {
			this.ctx2d.imageSmoothingEnabled = this.shaderMode !== 'nearest';
		}
	}

	private maybeEmitUploadTelemetry(now = performance.now()): void {
		const dt = now - this.uploadWindowStartMs;
		if (dt < 1000) return;
		const rate = Math.round((this.uploadCount * 1000) / dt);
		this.uploadCount = 0;
		this.uploadWindowStartMs = now;
		if (this.gpuInfo && this.gpuInfo.uploadsPerSec !== rate) {
			this.gpuInfo = { ...this.gpuInfo, uploadsPerSec: rate };
			this.post({ type: 'gpu-info', gpuInfo: { ...this.gpuInfo } });
		}
	}

	private stepRenderTick(): void {
		try {
			this.presentLatestIfChanged();
			this.maybeEmitUploadTelemetry();
		} catch (error) {
			this.cancelLoop();
			const message = error instanceof Error ? error.message : String(error);
			this.post({
				type: 'error',
				message: `GPU render loop failed (${this.backend ?? 'unknown'}): ${message}`,
			});
			return;
		}
		this.scheduleLoop();
	}

	private readonly onRafTick = (): void => {
		this.rafId = 0;
		if (this.stopped || !this.active || !this.bridge) return;
		this.stepRenderTick();
	};

	private readonly onTimeoutTick = (): void => {
		this.timeoutId = null;
		if (this.stopped || !this.active || !this.bridge) return;
		this.stepRenderTick();
	};

	private scheduleLoop(): void {
		if (this.stopped || !this.active || !this.bridge || !this.backend) return;
		if (this.rafId || this.timeoutId !== null) return;

		if (typeof this.scope.requestAnimationFrame === 'function') {
			this.rafId = this.scope.requestAnimationFrame(this.onRafTick);
		} else {
			this.timeoutId = setTimeout(this.onTimeoutTick, 8);
		}
	}

	private cancelLoop(): void {
		if (this.rafId && typeof this.scope.cancelAnimationFrame === 'function') {
			this.scope.cancelAnimationFrame(this.rafId);
		}
		this.rafId = 0;
		if (this.timeoutId !== null) {
			clearTimeout(this.timeoutId);
			this.timeoutId = null;
		}
	}

	private presentLatestIfChanged(): boolean {
		const bridge = this.bridge;
		const videoBytes = this.videoBytes;
		const videoU32 = this.videoU32;
		const canvas = this.canvas;
		if (!bridge || !videoBytes || !videoU32 || !canvas || !this.backend) return false;

		const ctrl = bridge.ctrl;
		const seq = Atomics.load(ctrl, CTRL_FRAME_SEQ);
		if (seq === this.lastSeq) return false;

		let metaSeq = Atomics.load(ctrl, CTRL_FRAME_SEQ);
		let width = Atomics.load(ctrl, CTRL_VIDEO_WIDTH);
		let height = Atomics.load(ctrl, CTRL_VIDEO_HEIGHT);
		let dirtyY0 = Atomics.load(ctrl, CTRL_DIRTY_Y0);
		let dirtyY1 = Atomics.load(ctrl, CTRL_DIRTY_Y1);
		let seqAfter = Atomics.load(ctrl, CTRL_FRAME_SEQ);
		if (seqAfter !== metaSeq) {
			metaSeq = Atomics.load(ctrl, CTRL_FRAME_SEQ);
			width = Atomics.load(ctrl, CTRL_VIDEO_WIDTH);
			height = Atomics.load(ctrl, CTRL_VIDEO_HEIGHT);
			dirtyY0 = Atomics.load(ctrl, CTRL_DIRTY_Y0);
			dirtyY1 = Atomics.load(ctrl, CTRL_DIRTY_Y1);
			seqAfter = Atomics.load(ctrl, CTRL_FRAME_SEQ);
		}
		const tornMeta = seqAfter !== metaSeq;
		if (tornMeta) return false;
		const maxTex = this.gpuInfo?.maxTextureSize ?? 4096;
		if (width <= 0 || height <= 0 || width > maxTex || height > maxTex) return false;

		const pixelCount = width * height;
		if (!Number.isSafeInteger(pixelCount) || pixelCount * 4 > videoBytes.byteLength) return false;

		const resized = width !== this.width || height !== this.height;
		const consecutive = !tornMeta && this.lastSeq !== 0 && metaSeq === this.lastSeq + 1;
		const forceFull = resized || !this.shadowValid || this.lastSeq === 0;

		let dx0 = 0;
		let dy0 = 0;
		let dw = width;
		let dh = height;

		if (resized) {
			// Stage and verify the full frame before resizing the OffscreenCanvas so a torn
			// producer swap mid-resize never clears the visible surface to black.
			const staged = new Uint32Array(pixelCount);
			staged.set(videoU32.subarray(0, pixelCount));
			if (Atomics.load(ctrl, CTRL_FRAME_SEQ) !== metaSeq) {
				return false;
			}
			this.width = width;
			this.height = height;
			this.resizeTarget(canvas, width, height);
			this.post({ type: 'resize', width, height });
			if (this.shadowU32.length < pixelCount) return false;
			this.shadowU32.set(staged);
			this.lastSeq = metaSeq;
			this.shadowValid = true;
		} else if (forceFull) {
			const shadowU32 = this.shadowU32;
			if (shadowU32.length < pixelCount) return false;
			shadowU32.set(videoU32.subarray(0, pixelCount));
			if (Atomics.load(ctrl, CTRL_FRAME_SEQ) !== metaSeq) {
				// Re-read on next tick if the producer swapped frames mid-copy to avoid tearing.
				this.shadowValid = false;
				return false;
			}
			this.lastSeq = metaSeq;
			this.shadowValid = true;
		} else {
			const shadowU32 = this.shadowU32;
			if (shadowU32.length < pixelCount) return false;
			this.lastSeq = metaSeq;
			// Scan only the published dirty band when consecutive; otherwise diff the whole shadow
			// framebuffer so skipped CPU frames still upload only the tight changed rectangle.
			const scanY0 = consecutive ? Math.max(0, Math.min(height, dirtyY0)) : 0;
			const scanY1 = consecutive ? Math.max(scanY0, Math.min(height, dirtyY1)) : height;
			if (scanY1 <= scanY0) {
				if (this.backend === 'webgl2') {
					this.drawCurrentTexture();
				}
				return false;
			}

			let minX = width;
			let maxX = -1;
			let minY = height;
			let maxY = -1;
			const halfCount = pixelCount >>> 1;
			const useF64 =
				(width & 1) === 0 &&
				(videoU32.byteOffset & 7) === 0 &&
				(shadowU32.byteOffset & 7) === 0;
			if (useF64) {
				// Cache Float64Array views so the hot loop does zero per-frame view allocations.
				// Float64Array gives 64-bit (2 pixels/step) comparison in V8 without BigInt boxing.
				let videoF64 = this.videoF64;
				if (
					!videoF64 ||
					this.videoF64Buf !== videoU32.buffer ||
					this.videoF64Offset !== videoU32.byteOffset ||
					this.videoF64Len < halfCount
				) {
					videoF64 = new Float64Array(videoU32.buffer, videoU32.byteOffset, halfCount);
					this.videoF64 = videoF64;
					this.videoF64Buf = videoU32.buffer;
					this.videoF64Offset = videoU32.byteOffset;
					this.videoF64Len = halfCount;
				}
				let shadowF64 = this.shadowF64;
				if (!shadowF64 || shadowF64.buffer !== shadowU32.buffer || this.shadowF64Len < halfCount) {
					shadowF64 = new Float64Array(shadowU32.buffer, shadowU32.byteOffset, halfCount);
					this.shadowF64 = shadowF64;
					this.shadowF64Len = halfCount;
				}
				const w64 = width >>> 1;
				for (let y = scanY0; y < scanY1; y++) {
					const rowBase64 = y * w64;
					let qx = 0;
					while (qx < w64 && videoF64[rowBase64 + qx] === shadowF64[rowBase64 + qx]) qx++;
					if (qx === w64) continue;
					let rqx = w64 - 1;
					while (rqx > qx && videoF64[rowBase64 + rqx] === shadowF64[rowBase64 + rqx]) rqx--;
					const rowBase = y * width;
					let x = qx << 1;
					if (videoU32[rowBase + x] === shadowU32[rowBase + x]) x++;
					let rx = (rqx << 1) + 1;
					if (rx > x && videoU32[rowBase + rx] === shadowU32[rowBase + rx]) rx--;
					const end64 = rowBase64 + rqx;
					for (let i = rowBase64 + qx; i <= end64; i++) {
						shadowF64[i] = videoF64[i];
					}
					if (x < minX) minX = x;
					if (rx > maxX) maxX = rx;
					if (y < minY) minY = y;
					maxY = y;
				}
			} else {
				for (let y = scanY0; y < scanY1; y++) {
					const rowBase = y * width;
					let x = 0;
					while (x < width && videoU32[rowBase + x] === shadowU32[rowBase + x]) x++;
					if (x === width) continue;
					let rx = width - 1;
					while (rx > x && videoU32[rowBase + rx] === shadowU32[rowBase + rx]) rx--;
					const end = rowBase + rx;
					for (let i = rowBase + x; i <= end; i++) {
						shadowU32[i] = videoU32[i];
					}
					if (x < minX) minX = x;
					if (rx > maxX) maxX = rx;
					if (y < minY) minY = y;
					maxY = y;
				}
			}
			if (maxY < minY || maxX < minX) return false;
			dx0 = minX;
			dy0 = minY;
			dw = maxX - minX + 1;
			dh = maxY - minY + 1;
		}

		this.uploadDirtyRect(this.shadowBytes, width, height, dx0, dy0, dw, dh, resized, width);
		this.drawCurrentTexture();
		this.hasRenderedFrame = true;
		return true;
	}

	private resizeTarget(canvas: OffscreenCanvas, width: number, height: number): void {
		const maxTex = this.gpuInfo?.maxTextureSize ?? 4096;
		width = Math.max(1, Math.min(Math.trunc(width), maxTex));
		height = Math.max(1, Math.min(Math.trunc(height), maxTex));
		canvas.width = width;
		canvas.height = height;
		this.shadowValid = false;

		if (
			this.backend === 'webgpu' &&
			this.gpuDevice &&
			this.gpuCtx &&
			this.gpuPipeline &&
			this.gpuNearestSampler &&
			this.gpuLinearSampler &&
			this.gpuUniformBuffer
		) {
			// Reconfigure the WebGPU swapchain after OffscreenCanvas resize so Dawn/Vulkan
			// drivers never present a cleared black surface at the new dimensions.
			this.gpuCtx.configure({
				device: this.gpuDevice,
				format: this.gpuFormat,
				alphaMode: 'opaque',
			});
			if (this.gpuTexture) {
				this.gpuTexture.destroy();
			}
			const usageObj = (globalThis as unknown as {
				GPUTextureUsage?: { COPY_DST?: number; TEXTURE_BINDING?: number };
			}).GPUTextureUsage;
			const usage =
				(usageObj?.TEXTURE_BINDING ?? GPU_TEX_USAGE_TEXTURE_BINDING) |
				(usageObj?.COPY_DST ?? GPU_TEX_USAGE_COPY_DST);

			this.gpuTexture = this.gpuDevice.createTexture({
				size: { width, height, depthOrArrayLayers: 1 },
				format: 'rgba8unorm',
				usage,
			});
			this.gpuBindGroup = this.gpuDevice.createBindGroup({
				layout: this.gpuPipeline.getBindGroupLayout(0),
				entries: [
					{ binding: 0, resource: this.gpuNearestSampler },
					{ binding: 1, resource: this.gpuLinearSampler },
					{ binding: 2, resource: this.gpuTexture.createView() },
					{ binding: 3, resource: { buffer: this.gpuUniformBuffer } },
				],
			});
			const pixelCount = width * height;
			if (this.shadowU32.length !== pixelCount) {
				this.shadowU32 = new Uint32Array(pixelCount);
				this.shadowBytes = new Uint8Array(this.shadowU32.buffer);
				this.shadowF64 = null;
				this.shadowF64Len = 0;
			}
			return;
		}

		if (this.backend === 'webgl2' && this.gl) {
			this.gl.viewport(0, 0, width, height);
			if (this.glProgram) this.gl.useProgram(this.glProgram);
			if (this.glVao) this.gl.bindVertexArray(this.glVao);
			if (this.glTexture) {
				const glFilter = this.shaderMode === 'nearest' ? this.gl.NEAREST : this.gl.LINEAR;
				this.gl.bindTexture(this.gl.TEXTURE_2D, this.glTexture);
				this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, glFilter);
				this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, glFilter);
			}
			// Invalidate tracked GL texture size so the next upload allocates the new size via texImage2D.
			this.glTexWidth = 0;
			this.glTexHeight = 0;
			const pixelCount = width * height;
			if (this.shadowU32.length !== pixelCount) {
				this.shadowU32 = new Uint32Array(pixelCount);
				this.shadowBytes = new Uint8Array(this.shadowU32.buffer);
				this.shadowF64 = null;
				this.shadowF64Len = 0;
			}
			return;
		}

		if (this.backend === '2d' && this.ctx2d) {
			this.ctx2d.imageSmoothingEnabled = this.shaderMode !== 'nearest';
			this.imageData2d = this.ctx2d.createImageData(width, height);
			this.shadowU32 = new Uint32Array(this.imageData2d.data.buffer);
			this.shadowBytes = new Uint8Array(this.imageData2d.data.buffer);
			this.shadowF64 = null;
			this.shadowF64Len = 0;
		}
	}

	private packTightRect(
		src: Uint8Array,
		srcRowBytes: number,
		x: number,
		y: number,
		w: number,
		h: number
	): Uint8Array {
		const dstRowBytes = w * 4;
		const needed = dstRowBytes * h;
		if (this.uploadScratchBytes.byteLength < needed) {
			const nextCap = Math.max(needed, (this.uploadScratchBytes.byteLength << 1) || 65536);
			this.uploadScratchBytes = new Uint8Array(nextCap);
		}
		const dst = this.uploadScratchBytes;
		const srcColByte = x * 4;
		for (let row = 0; row < h; row++) {
			const sOff = (y + row) * srcRowBytes + srcColByte;
			dst.set(src.subarray(sOff, sOff + dstRowBytes), row * dstRowBytes);
		}
		return dst.subarray(0, needed);
	}

	private uploadDirtyRect(
		shadowBytes: Uint8Array,
		width: number,
		height: number,
		x: number,
		y: number,
		w: number,
		h: number,
		resized: boolean,
		srcStridePixels = width
	): void {
		// Clamp rectangle strictly inside the destination texture bounds.
		if (x < 0) {
			w += x;
			x = 0;
		}
		if (y < 0) {
			h += y;
			y = 0;
		}
		if (x + w > width) w = width - x;
		if (y + h > height) h = height - y;
		if (w <= 0 || h <= 0) return;

		const stridePixels = Math.max(width, Math.trunc(srcStridePixels) || width);
		const rowBytes = stridePixels * 4;
		if (shadowBytes.byteLength < (y + h - 1) * rowBytes + (x + w) * 4) return;
		this.uploadCount++;

		if (this.backend === 'webgpu' && this.gpuDevice && this.gpuTexture) {
			const byteOffset = y * rowBytes + x * 4;
			this.gpuDevice.queue.writeTexture(
				{ texture: this.gpuTexture, origin: { x, y, z: 0 } },
				shadowBytes,
				{ offset: byteOffset, bytesPerRow: rowBytes, rowsPerImage: h },
				{ width: w, height: h, depthOrArrayLayers: 1 }
			);
			return;
		}

		if (this.backend === 'webgl2' && this.gl && this.glTexture) {
			const gl = this.gl;
			const mustRealloc = resized || this.glTexWidth !== width || this.glTexHeight !== height;
			gl.bindTexture(gl.TEXTURE_2D, this.glTexture);
			// Always reset unpack state and pass tightly packed rows so ANGLE/SwiftShader never
			// apply stale or misaligned UNPACK_ROW_LENGTH / UNPACK_SKIP_ROWS (diagonal taskbar shear).
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
			gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
			gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
			gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
			if (mustRealloc) {
				const payload =
					stridePixels === width
						? shadowBytes.subarray(0, height * rowBytes)
						: this.packTightRect(shadowBytes, rowBytes, 0, 0, width, height);
				gl.texImage2D(
					gl.TEXTURE_2D,
					0,
					gl.RGBA8,
					width,
					height,
					0,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					payload
				);
				this.glTexWidth = width;
				this.glTexHeight = height;
			} else if (x === 0 && w === width && stridePixels === width) {
				const byteOffset = y * rowBytes;
				gl.texSubImage2D(
					gl.TEXTURE_2D,
					0,
					0,
					y,
					width,
					h,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					shadowBytes.subarray(byteOffset, byteOffset + h * rowBytes)
				);
			} else {
				const payload = this.packTightRect(shadowBytes, rowBytes, x, y, w, h);
				gl.texSubImage2D(
					gl.TEXTURE_2D,
					0,
					x,
					y,
					w,
					h,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					payload
				);
			}
			return;
		}

		if (this.backend === '2d' && this.ctx2d && this.imageData2d) {
			this.ctx2d.putImageData(this.imageData2d, 0, 0, x, y, w, h);
		}
	}

	private drawCurrentTexture(): void {
		const modeNum = shaderModeIndex(this.shaderMode);
		const w = Math.max(1, this.width);
		const h = Math.max(1, this.height);

		if (
			this.backend === 'webgpu' &&
			this.gpuDevice &&
			this.gpuCtx &&
			this.gpuPipeline &&
			this.gpuBindGroup &&
			this.gpuUniformBuffer
		) {
			if (
				w !== this.lastGpuUniformW ||
				h !== this.lastGpuUniformH ||
				modeNum !== this.lastGpuUniformMode
			) {
				this.gpuParamsData[0] = w;
				this.gpuParamsData[1] = h;
				this.gpuParamsData[2] = modeNum;
				this.gpuParamsData[3] = 0;
				this.gpuDevice.queue.writeBuffer(this.gpuUniformBuffer, 0, this.gpuParamsData);
				this.lastGpuUniformW = w;
				this.lastGpuUniformH = h;
				this.lastGpuUniformMode = modeNum;
			}

			let currentTex: GpuTextureLike;
			try {
				currentTex = this.gpuCtx.getCurrentTexture();
			} catch {
				// Retry once after reconfiguring if the swapchain went stale during resize.
				this.gpuCtx.configure({
					device: this.gpuDevice,
					format: this.gpuFormat,
					alphaMode: 'opaque',
				});
				currentTex = this.gpuCtx.getCurrentTexture();
			}
			const encoder = this.gpuDevice.createCommandEncoder();
			const pass = encoder.beginRenderPass({
				colorAttachments: [
					{
						view: currentTex.createView(),
						loadOp: 'clear',
						storeOp: 'store',
						clearValue: { r: 0, g: 0, b: 0, a: 1 },
					},
				],
			});
			pass.setPipeline(this.gpuPipeline);
			pass.setBindGroup(0, this.gpuBindGroup);
			pass.draw(3, 1, 0, 0);
			pass.end();
			this.gpuDevice.queue.submit([encoder.finish()]);
			return;
		}

		if (this.backend === 'webgl2' && this.gl && this.glProgram && this.glVao) {
			if (this.glTexWidth !== w || this.glTexHeight !== h) return;
			if (
				this.glParamsLoc &&
				(w !== this.lastGlUniformW ||
					h !== this.lastGlUniformH ||
					modeNum !== this.lastGlUniformMode)
			) {
				this.gl.uniform4f(this.glParamsLoc, w, h, modeNum, 0);
				this.lastGlUniformW = w;
				this.lastGlUniformH = h;
				this.lastGlUniformMode = modeNum;
			}
			this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
		}
	}

	public async capturePreview(
		maxWidth = PREVIEW_MAX_WIDTH,
		maxHeight = PREVIEW_MAX_HEIGHT
	): Promise<string | null> {
		if (this.initPromise) {
			await this.initPromise;
		}
		if (this.stopped || !this.canvas || this.width <= 0 || this.height <= 0) {
			return null;
		}
		const targetMaxW = Math.max(1, Math.round(maxWidth));
		const targetMaxH = Math.max(1, Math.round(maxHeight));
		return this.captureCanvasDataUrl(targetMaxW, targetMaxH);
	}

	private async captureCanvasDataUrl(maxWidth?: number, maxHeight?: number): Promise<string | null> {
		if (!this.canvas || this.width <= 0 || this.height <= 0) return null;
		const needsDownscale =
			typeof maxWidth === 'number' &&
			typeof maxHeight === 'number' &&
			(this.width > maxWidth || this.height > maxHeight);

		let dataUrl: string | null = null;
		try {
			// Redraw right before convertToBlob so swapchain / preserveDrawingBuffer:false
			// contexts always hold a fresh image in the drawing buffer.
			if (this.hasRenderedFrame) {
				this.drawCurrentTexture();
			}
			if (needsDownscale && maxWidth && maxHeight) {
				const scaled = downscaleOffscreenCanvas(this.canvas, maxWidth, maxHeight);
				const blob = await scaled.convertToBlob({ type: 'image/png' });
				dataUrl = await blobToDataUrl(blob);
			} else {
				const blob = await this.canvas.convertToBlob({ type: 'image/png' });
				dataUrl = await blobToDataUrl(blob);
			}
		} catch {
			dataUrl = await this.captureFromSharedFallback(maxWidth, maxHeight);
		}

		if (!dataUrl) {
			dataUrl = await this.captureFromSharedFallback(maxWidth, maxHeight);
		}
		return dataUrl;
	}

	private async handleCapture(
		reqId: number,
		kind?: 'preview' | 'screenshot',
		maxWidth?: number,
		maxHeight?: number
	): Promise<void> {
		if (this.initPromise) {
			await this.initPromise;
		}
		if (this.stopped || !this.canvas || this.width <= 0 || this.height <= 0) {
			this.post({ type: 'capture-result', reqId, dataUrl: null });
			return;
		}

		const isPreview = kind === 'preview' || maxWidth !== undefined || maxHeight !== undefined;
		const targetMaxW = isPreview ? Math.max(1, Math.round(maxWidth ?? PREVIEW_MAX_WIDTH)) : undefined;
		const targetMaxH = isPreview ? Math.max(1, Math.round(maxHeight ?? PREVIEW_MAX_HEIGHT)) : undefined;
		const dataUrl = await this.captureCanvasDataUrl(targetMaxW, targetMaxH);
		this.post({ type: 'capture-result', reqId, dataUrl });
	}

	private async captureFromSharedFallback(maxWidth?: number, maxHeight?: number): Promise<string | null> {
		if (!this.videoBytes || this.width <= 0 || this.height <= 0) return null;
		try {
			const byteLen = this.width * this.height * 4;
			if (byteLen > this.videoBytes.byteLength) return null;
			const scratch = new OffscreenCanvas(this.width, this.height);
			const ctx = scratch.getContext('2d', { alpha: false });
			if (!ctx) return null;
			const img = ctx.createImageData(this.width, this.height);
			img.data.set(this.videoBytes.subarray(0, byteLen));
			ctx.putImageData(img, 0, 0);
			const out =
				typeof maxWidth === 'number' && typeof maxHeight === 'number'
					? downscaleOffscreenCanvas(scratch, maxWidth, maxHeight)
					: scratch;
			const blob = await out.convertToBlob({ type: 'image/png' });
			return await blobToDataUrl(blob);
		} catch {
			return null;
		}
	}

	private releaseWebGpu(): void {
		if (this.gpuTexture) {
			try {
				this.gpuTexture.destroy();
			} catch {
				// Ignore teardown errors.
			}
			this.gpuTexture = null;
		}
		if (this.gpuUniformBuffer) {
			try {
				this.gpuUniformBuffer.destroy();
			} catch {
				// Ignore teardown errors.
			}
			this.gpuUniformBuffer = null;
		}
		if (this.gpuCtx?.unconfigure) {
			try {
				this.gpuCtx.unconfigure();
			} catch {
				// Ignore teardown errors.
			}
		}
		if (this.gpuDevice) {
			try {
				this.gpuDevice.destroy();
			} catch {
				// Ignore teardown errors.
			}
			this.gpuDevice = null;
		}
		this.gpuCtx = null;
		this.gpuPipeline = null;
		this.gpuNearestSampler = null;
		this.gpuLinearSampler = null;
		this.gpuBindGroup = null;
		this.lastGpuUniformW = -1;
		this.lastGpuUniformH = -1;
		this.lastGpuUniformMode = -1;
	}

	private releaseWebGl2(): void {
		const gl = this.gl;
		if (gl) {
			try {
				if (this.glTexture) gl.deleteTexture(this.glTexture);
				if (this.glVao) gl.deleteVertexArray(this.glVao);
				if (this.glProgram) gl.deleteProgram(this.glProgram);
				gl.getExtension('WEBGL_lose_context')?.loseContext();
			} catch {
				// Ignore teardown errors.
			}
		}
		this.gl = null;
		this.glTexture = null;
		this.glVao = null;
		this.glProgram = null;
		this.glParamsLoc = null;
		this.glTexWidth = 0;
		this.glTexHeight = 0;
		this.lastGlUniformW = -1;
		this.lastGlUniformH = -1;
		this.lastGlUniformMode = -1;
	}

	private releaseResources(): void {
		this.releaseWebGpu();
		this.releaseWebGl2();
		this.ctx2d = null;
		this.imageData2d = null;
		this.bridge = null;
		this.videoBytes = null;
		this.videoU32 = null;
		this.videoF64 = null;
		this.videoF64Buf = null;
		this.videoF64Offset = -1;
		this.videoF64Len = 0;
		this.shadowU32 = new Uint32Array(0);
		this.shadowBytes = new Uint8Array(0);
		this.shadowF64 = null;
		this.shadowF64Len = 0;
		this.uploadScratchBytes = new Uint8Array(0);
		this.shadowValid = false;
		this.width = 0;
		this.height = 0;
		this.lastSeq = 0;
		this.canvas = null;
		this.backend = null;
		this.gpuInfo = null;
		this.hasRenderedFrame = false;
	}
}

const isWorkerScope =
	typeof globalThis !== 'undefined' &&
	typeof (globalThis as { window?: unknown }).window === 'undefined' &&
	typeof (globalThis as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerScope) {
	const scope = globalThis as unknown as WorkerScopeLike;
	const renderer = new VibeDosGpuRenderer(scope);
	scope.onmessage = (ev: MessageEvent<VibeDosGpuWorkerInMsg>) => {
		renderer.handleMessage(ev.data);
	};
}
