// Supermium / ANGLE / Chromium 3D, composition, and modern Win32 HLE bridge.
// Implements:
//   1. dxgi.dll (CreateDXGIFactory/1/2, IDXGIFactory, IDXGIAdapter, IDXGISwapChain)
//   2. libEGL.dll & libGLESv2.dll (ANGLE / WebGL / WebGPU bridge with RGBA framebuffer present)
//   3. d2d1.dll & dwrite.dll (D2D1CreateFactory, DWriteCreateFactory COM vtables)
//   4. dwmapi.dll (DWM composition status, timing, window attributes)
//   5. shcore.dll (Process & monitor DPI awareness)
//   6. vulkan-1.dll (Vulkan 1.3 instance, physical device, properties, logical device)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';
import { isWebGL2Available, WebGL2EglBackend, type WebGL2EglSnapshotState } from './webgl2EglBackend';
import {
	rasterizeTriangleScreen,
	type RasterTarget,
	type ScreenVertex,
	type SoftwareTexture,
} from './winGraphics';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

export interface Win3dPresentedFrame {
	api: 'dxgi' | 'egl';
	hwnd: number;
	surface: number;
	width: number;
	height: number;
	rgba: Uint8Array;
}

export interface Win3dEglStats {
	eglInitializeCount: number;
	eglChooseConfigCount: number;
	eglCreateWindowSurfaceCount: number;
	eglCreateWindowSurfaceHwnds: number[];
	eglMakeCurrentCount: number;
	eglMakeCurrentTids: number[];
	eglSwapBuffersCount: number;
	eglSwapBuffersHwnds: number[];
	eglDestroySurfaceCount: number;
	eglGetErrorCount: number;
	lastEglError: number;
	webgl2Active: boolean;
	shaderCompileCount: number;
	shaderCompileErrors: string[];
	drawCount: number;
	lastGlError: number;
	contextCreateCount: number;
	contextLostCount: number;
	swapBuffersCount: number;
}

export interface Win3dEglDisplaySnapshot {
	handle: number;
	nativeDisplay: number;
	initialized: boolean;
}

export interface Win3dEglSurfaceSnapshot {
	handle: number;
	display: number;
	hwnd: number;
	isPbuffer: boolean;
	width: number;
	height: number;
}

export interface Win3dEglContextSnapshot {
	handle: number;
	display: number;
	clearColor: [number, number, number, number];
	viewport: [number, number, number, number];
	scissor: [number, number, number, number];
	enabledCaps: number[];
	boundBuffers: Array<[number, number]>;
	boundTextures: Array<[number, number]>;
	activeTextureUnit: number;
	textureUnits: Array<[number, Array<[number, number]>]>;
	vertexAttribs: Array<[number, EglVertexAttribState]>;
	blendSrc: number;
	blendDst: number;
	depthMask: boolean;
	depthFunc: number;
	cullMode: number;
	frontFace: number;
	boundFramebuffer: number;
	currentProgram: number;
	glError: number;
}

export interface Win3dEglThreadStateSnapshot {
	display: number;
	drawSurface: number;
	readSurface: number;
	context: number;
	api: number;
	lastError: number;
}

export interface Win3dEglStateSnapshot {
	nextHandle: number;
	nextGlObjectId: number;
	eglConfigs: number[];
	eglDisplays: Win3dEglDisplaySnapshot[];
	eglSurfaces: Win3dEglSurfaceSnapshot[];
	eglContexts: Win3dEglContextSnapshot[];
	eglCurrentByTid: Array<[number, Win3dEglThreadStateSnapshot]>;
	eglLastRecordedError?: number;
	eglInitializeCount?: number;
	eglChooseConfigCount?: number;
	eglCreateWindowSurfaceCount?: number;
	eglCreateWindowSurfaceHwnds?: number[];
	eglMakeCurrentCount?: number;
	eglMakeCurrentTids?: number[];
	eglSwapBuffersCount?: number;
	eglSwapBuffersHwnds?: number[];
	eglDestroySurfaceCount?: number;
	eglGetErrorCount?: number;
	webgl2?: WebGL2EglSnapshotState;
}

export interface Win3dEngineOptions {
	defaultWidth?: number;
	defaultHeight?: number;
	onPresent?: (frame: Win3dPresentedFrame) => void;
	getWindowSize?: (hwnd: number) => { width: number; height: number } | null;
	getCurrentTid?: () => number;
	webgl2Backend?: WebGL2EglBackend;
}

// Common HRESULT / status constants
export const S_OK = 0x0000_0000;
export const E_INVALIDARG = 0x8007_0057;
export const DXGI_ERROR_NOT_FOUND = 0x887a_0002;

// EGL constants
export const EGL_FALSE = 0;
export const EGL_TRUE = 1;
export const EGL_SUCCESS = 0x3000;
export const EGL_NOT_INITIALIZED = 0x3001;
export const EGL_BAD_CONFIG = 0x3005;
export const EGL_BAD_CONTEXT = 0x3006;
export const EGL_BAD_DISPLAY = 0x3008;
export const EGL_BAD_SURFACE = 0x300d;
export const EGL_CONTEXT_LOST = 0x300e;
export const EGL_BUFFER_SIZE = 0x3020;
export const EGL_ALPHA_SIZE = 0x3021;
export const EGL_BLUE_SIZE = 0x3022;
export const EGL_GREEN_SIZE = 0x3023;
export const EGL_RED_SIZE = 0x3024;
export const EGL_DEPTH_SIZE = 0x3025;
export const EGL_STENCIL_SIZE = 0x3026;
export const EGL_CONFIG_ID = 0x3028;
export const EGL_MAX_PBUFFER_HEIGHT = 0x302a;
export const EGL_MAX_PBUFFER_WIDTH = 0x302c;
export const EGL_NATIVE_VISUAL_ID = 0x302e;
export const EGL_SAMPLES = 0x3031;
export const EGL_SAMPLE_BUFFERS = 0x3032;
export const EGL_SURFACE_TYPE = 0x3033;
export const EGL_NONE = 0x3038;
export const EGL_RENDERABLE_TYPE = 0x3040;
export const EGL_CONFORMANT = 0x3042;
export const EGL_VENDOR = 0x3053;
export const EGL_VERSION = 0x3054;
export const EGL_EXTENSIONS = 0x3055;
export const EGL_HEIGHT = 0x3056;
export const EGL_WIDTH = 0x3057;
export const EGL_DRAW = 0x3059;
export const EGL_READ = 0x305a;
export const EGL_CLIENT_APIS = 0x308d;
export const EGL_OPENGL_ES_API = 0x30a0;
export const EGL_PBUFFER_BIT = 0x0001;
export const EGL_WINDOW_BIT = 0x0004;
export const EGL_OPENGL_ES2_BIT = 0x0004;
export const EGL_OPENGL_ES3_BIT = 0x0040;

// GLESv2 constants
export const GL_NO_ERROR = 0;
export const GL_COLOR_BUFFER_BIT = 0x4000;
export const GL_DEPTH_BUFFER_BIT = 0x0100;
export const GL_STENCIL_BUFFER_BIT = 0x0400;
export const GL_VIEWPORT = 0x0ba2;
export const GL_MAX_TEXTURE_SIZE = 0x0d33;
export const GL_MAX_VIEWPORT_DIMS = 0x0d3a;
export const GL_RED_BITS = 0x0d52;
export const GL_GREEN_BITS = 0x0d53;
export const GL_BLUE_BITS = 0x0d54;
export const GL_ALPHA_BITS = 0x0d55;
export const GL_DEPTH_BITS = 0x0d56;
export const GL_STENCIL_BITS = 0x0d57;
export const GL_VENDOR = 0x1f00;
export const GL_RENDERER = 0x1f01;
export const GL_VERSION = 0x1f02;
export const GL_EXTENSIONS = 0x1f03;
export const GL_MAJOR_VERSION = 0x821b;
export const GL_MINOR_VERSION = 0x821c;
export const GL_MAX_RENDERBUFFER_SIZE = 0x84e8;
export const GL_MAX_VERTEX_ATTRIBS = 0x8869;
export const GL_MAX_TEXTURE_IMAGE_UNITS = 0x8872;
export const GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS = 0x8b4d;
export const GL_SHADING_LANGUAGE_VERSION = 0x8b8c;

// Vulkan constants
export const VK_SUCCESS = 0;
export const VK_INCOMPLETE = 5;
export const VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU = 2;
export const VK_API_VERSION_1_3 = (1 << 22) | (3 << 12);

const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);

function bitsToF32(bits: number): number {
	u32View[0] = bits >>> 0;
	return f32View[0];
}

function clampByte(v: number): number {
	if (!Number.isFinite(v)) return 0;
	if (v <= 0) return 0;
	if (v >= 1) return 255;
	return Math.round(v * 255);
}

function normalizeDllName(dll: string): string {
	const lower = dll.trim().toLowerCase();
	return lower.endsWith('.dll') ? lower.slice(0, -4) : lower;
}

interface ComObjectState {
	addr: number;
	refCount: number;
}

interface DxgiSwapChainState extends ComObjectState {
	hwnd: number;
	width: number;
	height: number;
	format: number;
	presentCount: number;
	rgba: Uint8Array;
}

interface EglDisplayState {
	handle: number;
	nativeDisplay: number;
	initialized: boolean;
}

interface EglSurfaceState {
	handle: number;
	display: number;
	hwnd: number;
	isPbuffer: boolean;
	width: number;
	height: number;
	rgba: Uint8Array;
}

interface DWriteBitmapRenderTargetState extends ComObjectState {
	hdc: number;
	width: number;
	height: number;
	pixelsPerDip: number;
	transform: Float32Array;
	rgba: Uint8Array;
}

interface DWriteFontState extends ComObjectState {
	logFont: Uint8Array;
	faceName: string;
	weight: number;
	italic: boolean;
}

interface EglBufferState {
	id: number;
	target: number;
	data: Uint8Array;
	usage: number;
}

interface EglTextureState {
	id: number;
	target: number;
	width: number;
	height: number;
	rgba: Uint8Array;
}

interface EglVertexAttribState {
	enabled: boolean;
	size: number;
	type: number;
	normalized: boolean;
	stride: number;
	pointer: number;
	bufferId: number;
	divisor: number;
}

interface EglProgramState {
	id: number;
	attribs: Map<string, number>;
	uniforms: Map<string, number>;
	uniformValues: Map<number, Float32Array>;
	nextAttribLoc: number;
	nextUniformLoc: number;
	mvpLoc: number;
	colorLoc: number;
}

interface EglFramebufferState {
	id: number;
	colorTexId: number;
}

interface EglContextState {
	handle: number;
	display: number;
	clearColor: [number, number, number, number];
	viewport: [number, number, number, number];
	scissor: [number, number, number, number];
	enabledCaps: Set<number>;
	boundBuffers: Map<number, number>;
	boundTextures: Map<number, number>;
	activeTextureUnit: number;
	textureUnits: Map<number, Map<number, number>>;
	vertexAttribs: Map<number, EglVertexAttribState>;
	blendSrc: number;
	blendDst: number;
	depthMask: boolean;
	depthFunc: number;
	cullMode: number;
	frontFace: number;
	depthBuffer: Float32Array;
	boundFramebuffer: number;
	currentProgram: number;
	glError: number;
}

export class Win3dEngine {
	private readonly imports: HleImportRegistry;
	private readonly defaultWidth: number;
	private readonly defaultHeight: number;
	private readonly onPresent?: (frame: Win3dPresentedFrame) => void;
	private readonly getWindowSize?: (hwnd: number) => { width: number; height: number } | null;

	private nextHandle = 0x5100_0000;
	private readonly comVtables = new Map<string, number>();
	private readonly staticStrings = new Map<string, number>();

	// DXGI state
	private readonly dxgiFactories = new Map<number, ComObjectState>();
	private readonly dxgiAdapters = new Map<number, ComObjectState>();
	private readonly dxgiSwapChains = new Map<number, DxgiSwapChainState>();

	// D2D1 / DWrite state
	private readonly d2dFactories = new Map<number, ComObjectState>();
	private readonly dwriteFactories = new Map<number, ComObjectState>();
	private readonly dwriteFontCollections = new Map<number, ComObjectState>();
	private readonly dwriteFontFamilies = new Map<number, ComObjectState & { familyName: string }>();
	private readonly dwriteGdiInterops = new Map<number, ComObjectState>();
	private readonly dwriteBitmapRenderTargets = new Map<number, DWriteBitmapRenderTargetState>();
	private readonly dwriteFonts = new Map<number, DWriteFontState>();
	private readonly dwriteFontFaces = new Map<number, DWriteFontState>();
	private readonly eglPrograms = new Map<number, EglProgramState>();
	private readonly eglFramebuffers = new Map<number, EglFramebufferState>();
	private readonly eglBuffers = new Map<number, EglBufferState>();
	private readonly eglTextures = new Map<number, EglTextureState>();

	// EGL / GLESv2 state
	private readonly eglDisplays = new Map<number, EglDisplayState>();
	private readonly eglSurfaces = new Map<number, EglSurfaceState>();
	private readonly eglContexts = new Map<number, EglContextState>();
	private readonly eglDefaultConfig = 0x5100_00f0;
	// Per-thread EGL current context/surface/error state keyed by guest TID so threaded QSG render
	// loops (QSG_RENDER_LOOP=threaded) cannot clobber QSGRenderThread's state from the GUI thread.
	private readonly eglThreadStates = new Map<
		number,
		{ display: number; drawSurface: number; readSurface: number; context: number; api: number; lastError: number }
	>();
	private readonly getCurrentTid?: () => number;
	private getEglThreadState(): {
		display: number;
		drawSurface: number;
		readSurface: number;
		context: number;
		api: number;
		lastError: number;
	} {
		const tid = this.getCurrentTid?.() ?? 0;
		let st = this.eglThreadStates.get(tid);
		if (!st) {
			st = {
				display: 0,
				drawSurface: 0,
				readSurface: 0,
				context: 0,
				api: EGL_OPENGL_ES_API,
				lastError: EGL_SUCCESS,
			};
			this.eglThreadStates.set(tid, st);
		}
		return st;
	}
	private get eglCurrentDisplay(): number { return this.getEglThreadState().display; }
	private set eglCurrentDisplay(v: number) { this.getEglThreadState().display = v; }
	private get eglCurrentDrawSurface(): number { return this.getEglThreadState().drawSurface; }
	private set eglCurrentDrawSurface(v: number) { this.getEglThreadState().drawSurface = v; }
	private get eglCurrentReadSurface(): number { return this.getEglThreadState().readSurface; }
	private set eglCurrentReadSurface(v: number) { this.getEglThreadState().readSurface = v; }
	private get eglCurrentContext(): number { return this.getEglThreadState().context; }
	private set eglCurrentContext(v: number) { this.getEglThreadState().context = v; }
	private get eglCurrentApi(): number { return this.getEglThreadState().api; }
	private set eglCurrentApi(v: number) { this.getEglThreadState().api = v; }
	private get eglLastError(): number { return this.getEglThreadState().lastError; }
	private set eglLastError(v: number) { this.getEglThreadState().lastError = v; }
	private eglLastRecordedError = EGL_SUCCESS;
	private eglInitializeCount = 0;
	private eglChooseConfigCount = 0;
	private eglCreateWindowSurfaceCount = 0;
	private readonly eglCreateWindowSurfaceHwnds: number[] = [];
	private eglMakeCurrentCount = 0;
	private readonly eglMakeCurrentTids: number[] = [];
	private eglSwapBuffersCount = 0;
	private readonly eglSwapBuffersHwnds: number[] = [];
	private eglDestroySurfaceCount = 0;
	private eglGetErrorCount = 0;
	private nextGlObjectId = 1;
	private webgl2Backend: WebGL2EglBackend | null = null;
	private pendingContextLostAfterRestore = false;
	private pendingWebgl2State: WebGL2EglSnapshotState | null = null;

	// SHCore state
	private processDpiAwareness = 2; // PROCESS_PER_MONITOR_DPI_AWARE

	// Vulkan state
	private readonly vkInstances = new Set<number>();
	private readonly vkDevices = new Set<number>();
	private readonly vkPhysicalDevice = 0x5200_0001;

	// Last presented RGBA framebuffers keyed by HWND and surface handle
	private readonly lastFramesByHwnd = new Map<number, Win3dPresentedFrame>();
	private readonly lastFramesBySurface = new Map<number, Win3dPresentedFrame>();

	constructor(imports?: HleImportRegistry | null, options: Win3dEngineOptions = {}) {
		this.imports = imports ?? new HleImportRegistry();
		this.defaultWidth = Math.max(1, options.defaultWidth ?? 640);
		this.defaultHeight = Math.max(1, options.defaultHeight ?? 480);
		this.onPresent = options.onPresent;
		this.getWindowSize = options.getWindowSize;
		this.getCurrentTid = options.getCurrentTid;
		if (options.webgl2Backend) {
			this.webgl2Backend = options.webgl2Backend;
		}
	}

	getImportRegistry(): HleImportRegistry {
		return this.imports;
	}

	hasRealWebGL2Backend(): boolean {
		return isWebGL2Available();
	}

	private ensureWebGL2Backend(width: number, height: number): WebGL2EglBackend | null {
		const w = Math.max(1, width | 0);
		const h = Math.max(1, height | 0);
		if (!this.webgl2Backend) {
			if (!isWebGL2Available()) return null;
			this.webgl2Backend = new WebGL2EglBackend(w, h);
		} else {
			this.webgl2Backend.resize(w, h);
		}
		if (this.pendingWebgl2State && this.webgl2Backend.isReady) {
			const glState = this.pendingWebgl2State;
			this.pendingWebgl2State = null;
			this.webgl2Backend.importGlState(glState);
		}
		return this.webgl2Backend;
	}

	exportEglState(): Win3dEglStateSnapshot {
		const eglDisplays: Win3dEglDisplaySnapshot[] = [];
		for (const dpy of this.eglDisplays.values()) {
			eglDisplays.push({
				handle: dpy.handle >>> 0,
				nativeDisplay: dpy.nativeDisplay >>> 0,
				initialized: Boolean(dpy.initialized),
			});
		}

		const eglSurfaces: Win3dEglSurfaceSnapshot[] = [];
		for (const surf of this.eglSurfaces.values()) {
			eglSurfaces.push({
				handle: surf.handle >>> 0,
				display: surf.display >>> 0,
				hwnd: surf.hwnd >>> 0,
				isPbuffer: Boolean(surf.isPbuffer),
				width: Math.max(1, surf.width | 0),
				height: Math.max(1, surf.height | 0),
			});
		}

		const eglContexts: Win3dEglContextSnapshot[] = [];
		for (const ctx of this.eglContexts.values()) {
			eglContexts.push({
				handle: ctx.handle >>> 0,
				display: ctx.display >>> 0,
				clearColor: [ctx.clearColor[0], ctx.clearColor[1], ctx.clearColor[2], ctx.clearColor[3]],
				viewport: [ctx.viewport[0], ctx.viewport[1], ctx.viewport[2], ctx.viewport[3]],
				scissor: [ctx.scissor[0], ctx.scissor[1], ctx.scissor[2], ctx.scissor[3]],
				enabledCaps: Array.from(ctx.enabledCaps.values()).map((c) => c >>> 0),
				boundBuffers: Array.from(ctx.boundBuffers.entries()).map(([t, b]) => [t >>> 0, b >>> 0]),
				boundTextures: Array.from(ctx.boundTextures.entries()).map(([t, tex]) => [t >>> 0, tex >>> 0]),
				activeTextureUnit: ctx.activeTextureUnit | 0,
				textureUnits: Array.from(ctx.textureUnits.entries()).map(([unit, map]) => [
					unit | 0,
					Array.from(map.entries()).map(([t, tex]) => [t >>> 0, tex >>> 0]),
				]),
				vertexAttribs: Array.from(ctx.vertexAttribs.entries()).map(([idx, attr]) => [
					idx >>> 0,
					{ ...attr },
				]),
				blendSrc: ctx.blendSrc >>> 0,
				blendDst: ctx.blendDst >>> 0,
				depthMask: Boolean(ctx.depthMask),
				depthFunc: ctx.depthFunc >>> 0,
				cullMode: ctx.cullMode >>> 0,
				frontFace: ctx.frontFace >>> 0,
				boundFramebuffer: ctx.boundFramebuffer >>> 0,
				currentProgram: ctx.currentProgram >>> 0,
				glError: ctx.glError >>> 0,
			});
		}

		const eglCurrentByTid: Array<[number, Win3dEglThreadStateSnapshot]> = [];
		for (const [tid, st] of this.eglThreadStates.entries()) {
			eglCurrentByTid.push([
				tid >>> 0,
				{
					display: st.display >>> 0,
					drawSurface: st.drawSurface >>> 0,
					readSurface: st.readSurface >>> 0,
					context: st.context >>> 0,
					api: st.api >>> 0,
					lastError: st.lastError >>> 0,
				},
			]);
		}

		return {
			nextHandle: this.nextHandle >>> 0,
			nextGlObjectId: this.nextGlObjectId | 0,
			eglConfigs: [this.eglDefaultConfig >>> 0],
			eglDisplays,
			eglSurfaces,
			eglContexts,
			eglCurrentByTid,
			eglLastRecordedError: this.eglLastRecordedError >>> 0,
			eglInitializeCount: this.eglInitializeCount | 0,
			eglChooseConfigCount: this.eglChooseConfigCount | 0,
			eglCreateWindowSurfaceCount: this.eglCreateWindowSurfaceCount | 0,
			eglCreateWindowSurfaceHwnds: [...this.eglCreateWindowSurfaceHwnds],
			eglMakeCurrentCount: this.eglMakeCurrentCount | 0,
			eglMakeCurrentTids: [...this.eglMakeCurrentTids],
			eglSwapBuffersCount: this.eglSwapBuffersCount | 0,
			eglSwapBuffersHwnds: [...this.eglSwapBuffersHwnds],
			eglDestroySurfaceCount: this.eglDestroySurfaceCount | 0,
			eglGetErrorCount: this.eglGetErrorCount | 0,
			...(this.webgl2Backend?.isReady && this.webgl2Backend.hasGlObjects
				? { webgl2: this.webgl2Backend.exportGlState() }
				: {}),
		};
	}

	importEglState(state: Win3dEglStateSnapshot | null | undefined): void {
		if (!state) return;
		this.eglDisplays.clear();
		this.eglSurfaces.clear();
		this.eglContexts.clear();
		this.eglThreadStates.clear();
		this.eglCreateWindowSurfaceHwnds.length = 0;
		this.eglMakeCurrentTids.length = 0;
		this.eglSwapBuffersHwnds.length = 0;

		let maxHandle = state.nextHandle >>> 0;
		const trackHandle = (h: number) => {
			const v = h >>> 0;
			if (v >= maxHandle) {
				maxHandle = (v + 4) >>> 0;
			}
		};

		for (const dpy of state.eglDisplays ?? []) {
			const handle = dpy.handle >>> 0;
			this.eglDisplays.set(handle, {
				handle,
				nativeDisplay: dpy.nativeDisplay >>> 0,
				initialized: Boolean(dpy.initialized),
			});
			trackHandle(handle);
		}

		for (const surf of state.eglSurfaces ?? []) {
			const handle = surf.handle >>> 0;
			const width = Math.max(1, surf.width | 0);
			const height = Math.max(1, surf.height | 0);
			this.eglSurfaces.set(handle, {
				handle,
				display: surf.display >>> 0,
				hwnd: surf.hwnd >>> 0,
				isPbuffer: Boolean(surf.isPbuffer),
				width,
				height,
				rgba: new Uint8Array(width * height * 4),
			});
			trackHandle(handle);
		}

		for (const ctx of state.eglContexts ?? []) {
			const handle = ctx.handle >>> 0;
			const textureUnits = new Map<number, Map<number, number>>();
			for (const [unit, entries] of ctx.textureUnits ?? []) {
				const unitMap = new Map<number, number>();
				for (const [target, texId] of entries) {
					unitMap.set(target >>> 0, texId >>> 0);
				}
				textureUnits.set(unit | 0, unitMap);
			}
			const vertexAttribs = new Map<number, EglVertexAttribState>();
			for (const [idx, attr] of ctx.vertexAttribs ?? []) {
				vertexAttribs.set(idx >>> 0, {
					enabled: Boolean(attr.enabled),
					size: attr.size | 0,
					type: attr.type >>> 0,
					normalized: Boolean(attr.normalized),
					stride: attr.stride | 0,
					pointer: attr.pointer >>> 0,
					bufferId: attr.bufferId >>> 0,
					divisor: attr.divisor >>> 0,
				});
			}
			this.eglContexts.set(handle, {
				handle,
				display: ctx.display >>> 0,
				clearColor: [
					ctx.clearColor?.[0] ?? 0,
					ctx.clearColor?.[1] ?? 0,
					ctx.clearColor?.[2] ?? 0,
					ctx.clearColor?.[3] ?? 0,
				],
				viewport: [
					ctx.viewport?.[0] ?? 0,
					ctx.viewport?.[1] ?? 0,
					ctx.viewport?.[2] ?? 0,
					ctx.viewport?.[3] ?? 0,
				],
				scissor: [
					ctx.scissor?.[0] ?? 0,
					ctx.scissor?.[1] ?? 0,
					ctx.scissor?.[2] ?? 0,
					ctx.scissor?.[3] ?? 0,
				],
				enabledCaps: new Set((ctx.enabledCaps ?? []).map((c) => c >>> 0)),
				boundBuffers: new Map((ctx.boundBuffers ?? []).map(([t, b]) => [t >>> 0, b >>> 0])),
				boundTextures: new Map((ctx.boundTextures ?? []).map(([t, tex]) => [t >>> 0, tex >>> 0])),
				activeTextureUnit: ctx.activeTextureUnit | 0,
				textureUnits,
				vertexAttribs,
				blendSrc: (ctx.blendSrc ?? 0x0302) >>> 0,
				blendDst: (ctx.blendDst ?? 0x0303) >>> 0,
				depthMask: ctx.depthMask !== false,
				depthFunc: (ctx.depthFunc ?? 0x0201) >>> 0,
				cullMode: (ctx.cullMode ?? 0x0405) >>> 0,
				frontFace: (ctx.frontFace ?? 0x0901) >>> 0,
				depthBuffer: new Float32Array(0),
				boundFramebuffer: (ctx.boundFramebuffer ?? 0) >>> 0,
				currentProgram: (ctx.currentProgram ?? 0) >>> 0,
				glError: (ctx.glError ?? GL_NO_ERROR) >>> 0,
			});
			trackHandle(handle);
		}

		for (const [tid, st] of state.eglCurrentByTid ?? []) {
			this.eglThreadStates.set(tid >>> 0, {
				display: st.display >>> 0,
				drawSurface: st.drawSurface >>> 0,
				readSurface: st.readSurface >>> 0,
				context: st.context >>> 0,
				api: (st.api || EGL_OPENGL_ES_API) >>> 0,
				lastError: (st.lastError ?? EGL_SUCCESS) >>> 0,
			});
		}

		if (maxHandle > (this.nextHandle >>> 0)) {
			this.nextHandle = maxHandle >>> 0;
		}
		if (typeof state.nextGlObjectId === 'number' && state.nextGlObjectId > 0) {
			this.nextGlObjectId = Math.max(this.nextGlObjectId, state.nextGlObjectId | 0);
		}
		this.eglLastRecordedError = (state.eglLastRecordedError ?? EGL_SUCCESS) >>> 0;
		this.eglInitializeCount = state.eglInitializeCount ?? 0;
		this.eglChooseConfigCount = state.eglChooseConfigCount ?? 0;
		this.eglCreateWindowSurfaceCount = state.eglCreateWindowSurfaceCount ?? 0;
		for (const h of state.eglCreateWindowSurfaceHwnds ?? []) {
			this.recordUnique(this.eglCreateWindowSurfaceHwnds, h);
		}
		this.eglMakeCurrentCount = state.eglMakeCurrentCount ?? 0;
		for (const tid of state.eglMakeCurrentTids ?? []) {
			this.recordUnique(this.eglMakeCurrentTids, tid);
		}
		this.eglSwapBuffersCount = state.eglSwapBuffersCount ?? 0;
		for (const h of state.eglSwapBuffersHwnds ?? []) {
			this.recordUnique(this.eglSwapBuffersHwnds, h);
		}
		this.eglDestroySurfaceCount = state.eglDestroySurfaceCount ?? 0;
		this.eglGetErrorCount = state.eglGetErrorCount ?? 0;
		const hasRestoredContexts = (state.eglContexts?.length ?? 0) > 0;
		if (state.webgl2) {
			if (this.webgl2Backend?.isReady) {
				this.pendingWebgl2State = null;
				this.webgl2Backend.importGlState(state.webgl2);
			} else {
				this.pendingWebgl2State = state.webgl2;
			}
			this.pendingContextLostAfterRestore = false;
		} else {
			this.pendingWebgl2State = null;
			this.pendingContextLostAfterRestore = hasRestoredContexts && !(this.webgl2Backend?.hasGlObjects ?? false);
		}
	}

	private maybeEmitContextLostAfterRestore(
		where: 'eglMakeCurrent' | 'eglSwapBuffers',
		width: number,
		height: number,
	): boolean {
		if (!this.pendingContextLostAfterRestore) return false;
		const backend = this.webgl2Backend?.isReady ? this.webgl2Backend : this.ensureWebGL2Backend(width, height);
		if (!backend?.isReady) return false;
		if (width > 0 && height > 0) {
			backend.resize(width, height);
		}
		this.pendingContextLostAfterRestore = false;
		this.setEglError(EGL_CONTEXT_LOST);
		console.warn(
			`[egl-context-lost] emitting EGL_CONTEXT_LOST (0x300e) on ${where} after snapshot restore onto empty WebGL2 backend (size=${width}x${height}, tid=0x${(this.getCurrentTid?.() ?? 0).toString(16)})`,
		);
		return true;
	}

	private setEglError(err: number): void {
		this.eglLastError = err;
		if (err !== EGL_SUCCESS) {
			this.eglLastRecordedError = err;
		}
	}

	private recordUnique(arr: number[], value: number): void {
		const v = value >>> 0;
		if (arr.length < 32 && !arr.includes(v)) {
			arr.push(v);
		}
	}

	getEglStats(): Win3dEglStats {
		const backend = this.webgl2Backend?.getStats();
		return {
			eglInitializeCount: this.eglInitializeCount,
			eglChooseConfigCount: this.eglChooseConfigCount,
			eglCreateWindowSurfaceCount: this.eglCreateWindowSurfaceCount,
			eglCreateWindowSurfaceHwnds: [...this.eglCreateWindowSurfaceHwnds],
			eglMakeCurrentCount: this.eglMakeCurrentCount,
			eglMakeCurrentTids: [...this.eglMakeCurrentTids],
			eglSwapBuffersCount: this.eglSwapBuffersCount,
			eglSwapBuffersHwnds: [...this.eglSwapBuffersHwnds],
			eglDestroySurfaceCount: this.eglDestroySurfaceCount,
			eglGetErrorCount: this.eglGetErrorCount,
			lastEglError: this.eglLastRecordedError,
			webgl2Active: backend?.active ?? false,
			shaderCompileCount: backend?.shaderCompileCount ?? 0,
			shaderCompileErrors: backend ? [...backend.shaderCompileErrors] : [],
			drawCount: backend?.drawCount ?? 0,
			lastGlError: backend?.lastGlError ?? 0,
			contextCreateCount: backend?.contextCreateCount ?? 0,
			contextLostCount: backend?.contextLostCount ?? 0,
			swapBuffersCount: backend?.swapBuffersCount ?? 0,
		};
	}

	getWindowFramebuffer(hwnd: number): Win3dPresentedFrame | undefined {
		return this.lastFramesByHwnd.get(hwnd >>> 0);
	}

	getSurfaceFramebuffer(surface: number): Win3dPresentedFrame | undefined {
		return this.lastFramesBySurface.get(surface >>> 0);
	}

	private allocHandle(): number {
		const h = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + 4) >>> 0;
		return h;
	}

	private getStaticStringA(mem: GuestMemory, text: string): number {
		const cached = this.staticStrings.get(text);
		if (cached !== undefined) return cached;
		const addr = mem.allocStaticStringA(text);
		this.staticStrings.set(text, addr);
		return addr;
	}

	private registerComVtable(
		mem: GuestMemory,
		dllName: string,
		ifaceName: string,
		methods: readonly string[],
	): number {
		const key = `${dllName}!${ifaceName}`;
		const cached = this.comVtables.get(key);
		if (cached !== undefined) return cached;
		const vtableAddr = mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register(dllName, `${ifaceName}::${methods[i]}`);
			mem.writeU32(vtableAddr + i * 4, entry.thunkAddr);
		}
		this.comVtables.set(key, vtableAddr);
		return vtableAddr;
	}

	private allocComObject(mem: GuestMemory, vtableAddr: number): number {
		const obj = mem.heapAlloc(16, true);
		mem.writeU32(obj, vtableAddr);
		mem.writeU32(obj + 4, 1);
		return obj;
	}

	private emitPresent(frame: Win3dPresentedFrame): void {
		const snapshot: Win3dPresentedFrame = {
			api: frame.api,
			hwnd: frame.hwnd >>> 0,
			surface: frame.surface >>> 0,
			width: frame.width,
			height: frame.height,
			rgba: new Uint8Array(frame.rgba),
		};
		if (snapshot.hwnd !== 0) {
			this.lastFramesByHwnd.set(snapshot.hwnd, snapshot);
		}
		if (snapshot.surface !== 0) {
			this.lastFramesBySurface.set(snapshot.surface, snapshot);
		}
		this.onPresent?.(snapshot);
	}

	dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		_returnCdecl?: ReturnCdeclFn,
	): boolean {
		const d = normalizeDllName(dll);
		switch (d) {
			case 'dxgi':
				return this.dispatchDxgi(fn, cpu, mem, readArg, returnStdcall);
			case 'libegl':
				return this.dispatchEgl(fn, cpu, mem, readArg, returnStdcall);
			case 'libglesv2':
				return this.dispatchGlesv2(fn, cpu, mem, readArg, returnStdcall);
			case 'd2d1':
				return this.dispatchD2d1(fn, cpu, mem, readArg, returnStdcall);
			case 'dwrite':
				return this.dispatchDwrite(fn, cpu, mem, readArg, returnStdcall);
			case 'dwmapi':
				return this.dispatchDwmapi(fn, cpu, mem, readArg, returnStdcall);
			case 'shcore':
				return this.dispatchShcore(fn, cpu, mem, readArg, returnStdcall);
			case 'vulkan-1':
				return this.dispatchVulkan(fn, cpu, mem, readArg, returnStdcall);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. dxgi.dll
	// =========================================================================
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
			'IsWindowedStereoEnabled',
			'CreateSwapChainForHwnd',
		];
		const adapterMethods = [
			...dxgiObj,
			'EnumOutputs',
			'GetDesc',
			'CheckInterfaceSupport',
			'GetDesc1',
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
		};
	}

	private createDxgiSwapChain(mem: GuestMemory, pDesc: number, overrideHwnd = 0): DxgiSwapChainState {
		const vt = this.ensureDxgiVtables(mem);
		let width = this.defaultWidth;
		let height = this.defaultHeight;
		let format = 28; // DXGI_FORMAT_R8G8B8A8_UNORM
		let hwnd = overrideHwnd >>> 0;
		if (pDesc !== 0) {
			const dw = mem.readU32(pDesc + 0);
			const dh = mem.readU32(pDesc + 4);
			const df = mem.readU32(pDesc + 16);
			const h = mem.readU32(pDesc + 44);
			if (dw > 0 && dw <= 8192) width = dw;
			if (dh > 0 && dh <= 8192) height = dh;
			if (df !== 0) format = df;
			if (hwnd === 0 && h !== 0) hwnd = h >>> 0;
		}
		const addr = this.allocComObject(mem, vt.swapChain);
		const sc: DxgiSwapChainState = {
			addr,
			refCount: 1,
			hwnd,
			width,
			height,
			format,
			presentCount: 0,
			rgba: new Uint8Array(width * height * 4),
		};
		this.dxgiSwapChains.set(addr, sc);
		return sc;
	}

	private writeAdapterDesc(mem: GuestMemory, pDesc: number, isDesc1: boolean): void {
		const size = isDesc1 ? 296 : 292;
		mem.zero(pDesc, size);
		mem.writeWString(pDesc + 0, 'vibeOS WebGPU/ANGLE 3D Adapter', 128);
		mem.writeU32(pDesc + 256, 0x1414); // VendorId
		mem.writeU32(pDesc + 260, 0x008c); // DeviceId
		mem.writeU32(pDesc + 264, 0x0000); // SubSysId
		mem.writeU32(pDesc + 268, 1); // Revision
		mem.writeU32(pDesc + 272, 1024 * 1024 * 1024); // DedicatedVideoMemory (1024 MiB)
		mem.writeU32(pDesc + 276, 0); // DedicatedSystemMemory
		mem.writeU32(pDesc + 280, 512 * 1024 * 1024); // SharedSystemMemory (512 MiB)
		mem.writeU32(pDesc + 284, 1); // AdapterLuid.LowPart
		mem.writeU32(pDesc + 288, 0); // AdapterLuid.HighPart
		if (isDesc1) {
			mem.writeU32(pDesc + 292, 0); // Flags (DXGI_ADAPTER_FLAG_NONE)
		}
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
			case 'CreateDXGIFactory2': {
				// (UINT Flags, REFIID riid, void **ppFactory)
				const ppFactory = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dxgiFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 3);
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
				const self = readArg(cpu, 0);
				const obj =
					this.dxgiFactories.get(self) ??
					this.dxgiAdapters.get(self) ??
					this.dxgiSwapChains.get(self);
				const rc = obj ? ++obj.refCount : 2;
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDXGIFactory::Release':
			case 'IDXGIAdapter::Release':
			case 'IDXGISwapChain::Release': {
				const self = readArg(cpu, 0);
				const obj =
					this.dxgiFactories.get(self) ??
					this.dxgiAdapters.get(self) ??
					this.dxgiSwapChains.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDXGIFactory::SetPrivateData':
			case 'IDXGIAdapter::SetPrivateData':
			case 'IDXGISwapChain::SetPrivateData':
			case 'IDXGIFactory::GetPrivateData':
			case 'IDXGIAdapter::GetPrivateData':
			case 'IDXGISwapChain::GetPrivateData': {
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGIFactory::SetPrivateDataInterface':
			case 'IDXGIAdapter::SetPrivateDataInterface':
			case 'IDXGISwapChain::SetPrivateDataInterface':
			case 'IDXGIFactory::GetParent':
			case 'IDXGIAdapter::GetParent':
			case 'IDXGISwapChain::GetParent': {
				returnStdcall(cpu, S_OK, 3);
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
			case 'IDXGIFactory::MakeWindowAssociation': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::GetWindowAssociation': {
				const pHwnd = readArg(cpu, 1);
				if (pHwnd !== 0) mem.writeU32(pHwnd, 0);
				returnStdcall(cpu, S_OK, 2);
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
			case 'IDXGIFactory::CreateSoftwareAdapter': {
				const ppAdapter = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppAdapter !== 0) mem.writeU32(ppAdapter, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::IsCurrent': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDXGIFactory::IsWindowedStereoEnabled': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDXGIFactory::CreateSwapChainForHwnd': {
				// (this, pDevice, hWnd, pDesc, pFullscreenDesc, pRestrictToOutput, ppSwapChain)
				const hwnd = readArg(cpu, 2);
				const pDesc = readArg(cpu, 3);
				const ppSc = readArg(cpu, 6);
				const sc = this.createDxgiSwapChain(mem, pDesc, hwnd);
				if (ppSc !== 0) mem.writeU32(ppSc, sc.addr);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDXGIAdapter::EnumOutputs': {
				returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 3);
				return true;
			}
			case 'IDXGIAdapter::GetDesc': {
				const pDesc = readArg(cpu, 1);
				if (pDesc !== 0) this.writeAdapterDesc(mem, pDesc, false);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIAdapter::GetDesc1': {
				const pDesc = readArg(cpu, 1);
				if (pDesc !== 0) this.writeAdapterDesc(mem, pDesc, true);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIAdapter::CheckInterfaceSupport': {
				const pUmd = readArg(cpu, 2);
				if (pUmd !== 0) {
					mem.writeU32(pUmd, 0x0001_0000);
					mem.writeU32(pUmd + 4, 0x000a_0000);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetDevice': {
				const ppDev = readArg(cpu, 2);
				if (ppDev !== 0) mem.writeU32(ppDev, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::Present': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				if (sc) {
					sc.presentCount++;
					this.emitPresent({
						api: 'dxgi',
						hwnd: sc.hwnd,
						surface: sc.addr,
						width: sc.width,
						height: sc.height,
						rgba: sc.rgba,
					});
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetBuffer': {
				const ppSurface = readArg(cpu, 3);
				if (ppSurface !== 0) mem.writeU32(ppSurface, readArg(cpu, 0));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGISwapChain::SetFullscreenState': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetFullscreenState': {
				const pFullscreen = readArg(cpu, 1);
				const ppTarget = readArg(cpu, 2);
				if (pFullscreen !== 0) mem.writeU32(pFullscreen, 0);
				if (ppTarget !== 0) mem.writeU32(ppTarget, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetDesc': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const pDesc = readArg(cpu, 1);
				if (sc && pDesc !== 0) {
					mem.zero(pDesc, 60);
					mem.writeU32(pDesc + 0, sc.width);
					mem.writeU32(pDesc + 4, sc.height);
					mem.writeU32(pDesc + 8, 60);
					mem.writeU32(pDesc + 12, 1);
					mem.writeU32(pDesc + 16, sc.format);
					mem.writeU32(pDesc + 28, 1); // SampleDesc.Count
					mem.writeU32(pDesc + 40, 2); // BufferCount
					mem.writeU32(pDesc + 44, sc.hwnd);
					mem.writeU32(pDesc + 48, 1); // Windowed
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGISwapChain::ResizeBuffers': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const width = readArg(cpu, 2);
				const height = readArg(cpu, 3);
				if (sc && width > 0 && height > 0 && width <= 8192 && height <= 8192) {
					sc.width = width;
					sc.height = height;
					sc.rgba = new Uint8Array(width * height * 4);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IDXGISwapChain::ResizeTarget':
			case 'IDXGISwapChain::GetFrameStatistics': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGISwapChain::GetContainingOutput': {
				returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 2);
				return true;
			}
			case 'IDXGISwapChain::GetLastPresentCount': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const pCount = readArg(cpu, 1);
				if (pCount !== 0) mem.writeU32(pCount, sc?.presentCount ?? 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2a. libEGL.dll (ANGLE / WebGL / WebGPU bridge)
	// =========================================================================
	private getOrCreateEglDisplay(nativeDisplay: number): EglDisplayState {
		for (const dpy of this.eglDisplays.values()) {
			if (dpy.nativeDisplay === (nativeDisplay >>> 0)) return dpy;
		}
		const handle = this.allocHandle();
		const dpy: EglDisplayState = {
			handle,
			nativeDisplay: nativeDisplay >>> 0,
			initialized: false,
		};
		this.eglDisplays.set(handle, dpy);
		return dpy;
	}

	private dispatchEgl(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'eglGetDisplay': {
				const nativeDisplay = readArg(cpu, 0);
				const dpy = this.getOrCreateEglDisplay(nativeDisplay);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, dpy.handle, 1);
				return true;
			}
			case 'eglGetPlatformDisplay':
			case 'eglGetPlatformDisplayEXT': {
				const nativeDisplay = readArg(cpu, 1);
				const dpy = this.getOrCreateEglDisplay(nativeDisplay);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, dpy.handle, 3);
				return true;
			}
			case 'eglInitialize': {
				this.eglInitializeCount++;
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pMajor = readArg(cpu, 1);
				const pMinor = readArg(cpu, 2);
				const dpy = this.eglDisplays.get(dpyHandle);
				if (!dpy) {
					this.setEglError(EGL_BAD_DISPLAY);
					returnStdcall(cpu, EGL_FALSE, 3);
					return true;
				}
				dpy.initialized = true;
				if (pMajor !== 0) mem.writeU32(pMajor, 1);
				if (pMinor !== 0) mem.writeU32(pMinor, 5);
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, EGL_TRUE, 3);
				return true;
			}
			case 'eglGetConfigs': {
				// (dpy, configs, config_size, num_config)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pConfigs = readArg(cpu, 1);
				const configSize = readArg(cpu, 2) | 0;
				const pNumConfig = readArg(cpu, 3);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (pConfigs !== 0 && configSize >= 1) {
					mem.writeU32(pConfigs, this.eglDefaultConfig);
				}
				if (pNumConfig !== 0) mem.writeU32(pNumConfig, 1);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglChooseConfig': {
				// (dpy, attrib_list, configs, config_size, num_config)
				this.eglChooseConfigCount++;
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pConfigs = readArg(cpu, 2);
				const configSize = readArg(cpu, 3) | 0;
				const pNumConfig = readArg(cpu, 4);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.setEglError(EGL_BAD_DISPLAY);
					returnStdcall(cpu, EGL_FALSE, 5);
					return true;
				}
				if (pConfigs !== 0 && configSize >= 1) {
					mem.writeU32(pConfigs, this.eglDefaultConfig);
				}
				if (pNumConfig !== 0) mem.writeU32(pNumConfig, 1);
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, EGL_TRUE, 5);
				return true;
			}
			case 'eglGetConfigAttrib': {
				// (dpy, config, attribute, value)
				const attribute = readArg(cpu, 2) >>> 0;
				const pValue = readArg(cpu, 3);
				let val = 0;
				switch (attribute) {
					case EGL_BUFFER_SIZE:
						val = 32;
						break;
					case EGL_RED_SIZE:
					case EGL_GREEN_SIZE:
					case EGL_BLUE_SIZE:
					case EGL_ALPHA_SIZE:
						val = 8;
						break;
					case EGL_DEPTH_SIZE:
						val = 24;
						break;
					case EGL_STENCIL_SIZE:
						val = 8;
						break;
					case EGL_CONFIG_ID:
						val = 1;
						break;
					case EGL_SURFACE_TYPE:
						val = EGL_WINDOW_BIT | EGL_PBUFFER_BIT;
						break;
					case EGL_RENDERABLE_TYPE:
					case EGL_CONFORMANT:
						val = EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT;
						break;
					case EGL_MAX_PBUFFER_WIDTH:
					case EGL_MAX_PBUFFER_HEIGHT:
						val = 4096;
						break;
					case EGL_NATIVE_VISUAL_ID:
					case EGL_SAMPLES:
					case EGL_SAMPLE_BUFFERS:
					default:
						val = 0;
						break;
				}
				if (pValue !== 0) mem.writeU32(pValue, val >>> 0);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglCreateWindowSurface': {
				// (dpy, config, win, attrib_list)
				this.eglCreateWindowSurfaceCount++;
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const hwnd = readArg(cpu, 2) >>> 0;
				this.recordUnique(this.eglCreateWindowSurfaceHwnds, hwnd);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.setEglError(EGL_BAD_DISPLAY);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const winSize = this.getWindowSize?.(hwnd);
				const width = Math.max(1, winSize?.width ?? this.defaultWidth);
				const height = Math.max(1, winSize?.height ?? this.defaultHeight);
				const handle = this.allocHandle();
				console.warn(
					`[egl-surf] create handle=0x${handle.toString(16)} hwnd=0x${hwnd.toString(16)} winSize=${winSize ? `${winSize.width}x${winSize.height}` : 'null'} surfSize=${width}x${height} tid=0x${(this.getCurrentTid?.() ?? 0).toString(16)}`,
				);
				this.eglSurfaces.set(handle, {
					handle,
					display: dpyHandle,
					hwnd,
					isPbuffer: false,
					width,
					height,
					rgba: new Uint8Array(width * height * 4),
				});
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, handle, 4);
				return true;
			}
			case 'eglCreatePbufferSurface': {
				// (dpy, config, attrib_list)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const attribPtr = readArg(cpu, 2);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, 0, 3);
					return true;
				}
				let width = this.defaultWidth;
				let height = this.defaultHeight;
				if (attribPtr !== 0) {
					for (let i = 0; i < 64; i++) {
						const k = mem.readU32(attribPtr + i * 8);
						if (k === EGL_NONE) break;
						const v = mem.readU32(attribPtr + i * 8 + 4);
						if (k === EGL_WIDTH && v > 0 && v <= 8192) width = v;
						if (k === EGL_HEIGHT && v > 0 && v <= 8192) height = v;
					}
				}
				const handle = this.allocHandle();
				this.eglSurfaces.set(handle, {
					handle,
					display: dpyHandle,
					hwnd: 0,
					isPbuffer: true,
					width,
					height,
					rgba: new Uint8Array(width * height * 4),
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, handle, 3);
				return true;
			}
			case 'eglCreateContext': {
				// (dpy, config, share_context, attrib_list)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const handle = this.allocHandle();
				this.eglContexts.set(handle, {
					handle,
					display: dpyHandle,
					clearColor: [0, 0, 0, 0],
					viewport: [0, 0, 0, 0],
					scissor: [0, 0, 0, 0],
					enabledCaps: new Set<number>(),
					boundBuffers: new Map<number, number>(),
					boundTextures: new Map<number, number>(),
					activeTextureUnit: 0,
					textureUnits: new Map<number, Map<number, number>>(),
					vertexAttribs: new Map<number, EglVertexAttribState>(),
					blendSrc: 0x0302 /* GL_SRC_ALPHA */,
					blendDst: 0x0303 /* GL_ONE_MINUS_SRC_ALPHA */,
					depthMask: true,
					depthFunc: 0x0201 /* GL_LESS */,
					cullMode: 0x0405 /* GL_BACK */,
					frontFace: 0x0901 /* GL_CCW */,
					depthBuffer: new Float32Array(0),
					boundFramebuffer: 0,
					currentProgram: 0,
					glError: GL_NO_ERROR,
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, handle, 4);
				return true;
			}
			case 'eglMakeCurrent': {
				// (dpy, draw, read, ctx)
				this.eglMakeCurrentCount++;
				this.recordUnique(this.eglMakeCurrentTids, this.getCurrentTid?.() ?? 0);
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const draw = readArg(cpu, 1) >>> 0;
				const read = readArg(cpu, 2) >>> 0;
				const ctxHandle = readArg(cpu, 3) >>> 0;
				if (!this.eglDisplays.has(dpyHandle)) {
					this.setEglError(EGL_BAD_DISPLAY);
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (ctxHandle !== 0 && !this.eglContexts.has(ctxHandle)) {
					this.setEglError(EGL_BAD_CONTEXT);
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (draw !== 0 && !this.eglSurfaces.has(draw)) {
					this.setEglError(EGL_BAD_SURFACE);
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				const ctx = this.eglContexts.get(ctxHandle);
				const surf = this.eglSurfaces.get(draw);
				if (surf && !surf.isPbuffer && surf.hwnd) {
					const live = this.getWindowSize?.(surf.hwnd);
					if (live && live.width > 0 && live.height > 0 && (live.width !== surf.width || live.height !== surf.height)) {
						surf.width = live.width;
						surf.height = live.height;
						surf.rgba = new Uint8Array(surf.width * surf.height * 4);
					}
				}
				if (ctxHandle !== 0 && surf) {
					if (!surf.isPbuffer && this.webgl2Backend?.isReady) {
						this.webgl2Backend.resize(surf.width, surf.height);
					}
					if (this.maybeEmitContextLostAfterRestore('eglMakeCurrent', surf.width, surf.height)) {
						returnStdcall(cpu, EGL_FALSE, 4);
						return true;
					}
					this.ensureWebGL2Backend(surf.width, surf.height);
				}
				this.eglCurrentDisplay = dpyHandle;
				this.eglCurrentDrawSurface = draw;
				this.eglCurrentReadSurface = read;
				this.eglCurrentContext = ctxHandle;
				if (ctx && surf && ctx.viewport[2] === 0 && ctx.viewport[3] === 0) {
					ctx.viewport = [0, 0, surf.width, surf.height];
				}
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglSwapBuffers': {
				// (dpy, surface)
				this.eglSwapBuffersCount++;
				const surfHandle = readArg(cpu, 1) >>> 0;
				const surf = this.eglSurfaces.get(surfHandle) ?? this.eglSurfaces.get(this.eglCurrentDrawSurface);
				if (!surf) {
					this.setEglError(EGL_BAD_SURFACE);
					returnStdcall(cpu, EGL_FALSE, 2);
					return true;
				}
				this.recordUnique(this.eglSwapBuffersHwnds, surf.hwnd);
				if (!surf.isPbuffer && surf.hwnd) {
					const live = this.getWindowSize?.(surf.hwnd);
					if (live && live.width > 0 && live.height > 0 && (live.width !== surf.width || live.height !== surf.height)) {
						surf.width = live.width;
						surf.height = live.height;
					}
				}
				if (this.eglCurrentContext !== 0 && !this.webgl2Backend) {
					this.ensureWebGL2Backend(surf.width, surf.height);
				} else if (!surf.isPbuffer && this.webgl2Backend?.isReady) {
					this.webgl2Backend.resize(surf.width, surf.height);
				}
				if (this.maybeEmitContextLostAfterRestore('eglSwapBuffers', surf.width, surf.height)) {
					returnStdcall(cpu, EGL_FALSE, 2);
					return true;
				}
				if (this.webgl2Backend?.isReady) {
					const frame = this.webgl2Backend.swapBuffers(surf.width, surf.height);
					if (frame) {
						if (this.eglSwapBuffersCount <= 10) {
							console.warn(
								`[egl-swap #${this.eglSwapBuffersCount}] handle=0x${surf.handle.toString(16)} hwnd=0x${surf.hwnd.toString(16)} size=${frame.width}x${frame.height} draws=${this.webgl2Backend.totalDraws} tid=0x${(this.getCurrentTid?.() ?? 0).toString(16)}`,
							);
						}
						this.emitPresent({
							api: 'egl',
							hwnd: surf.hwnd,
							surface: surf.handle,
							width: frame.width,
							height: frame.height,
							rgba: frame.rgba,
						});
						this.setEglError(EGL_SUCCESS);
						returnStdcall(cpu, EGL_TRUE, 2);
						return true;
					}
				}
				this.emitPresent({
					api: 'egl',
					hwnd: surf.hwnd,
					surface: surf.handle,
					width: surf.width,
					height: surf.height,
					rgba: surf.rgba,
				});
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglGetProcAddress': {
				const pName = readArg(cpu, 0);
				if (pName === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const procName = mem.readCString(pName, 256);
				const targetDll = procName.startsWith('egl') ? 'libEGL.dll' : 'libGLESv2.dll';
				const entry = this.imports.register(targetDll, procName);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, entry.thunkAddr, 1);
				return true;
			}
			case 'eglQueryString': {
				const name = readArg(cpu, 1) >>> 0;
				let text = '';
				switch (name) {
					case EGL_CLIENT_APIS:
						text = 'OpenGL_ES';
						break;
					case EGL_VENDOR:
						text = 'vibeOS ANGLE (WebGPU/WebGL Bridge)';
						break;
					case EGL_VERSION:
						text = '1.5 (ANGLE vibeOS)';
						break;
					case EGL_EXTENSIONS:
						text =
							'EGL_KHR_create_context EGL_KHR_surfaceless_context EGL_EXT_platform_base EGL_ANGLE_platform_angle';
						break;
					default:
						text = '';
						break;
				}
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, this.getStaticStringA(mem, text), 2);
				return true;
			}
			case 'eglGetError': {
				this.eglGetErrorCount++;
				const err = this.eglLastError;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, err, 0);
				return true;
			}
			case 'eglDestroySurface': {
				this.eglDestroySurfaceCount++;
				const surfHandle = readArg(cpu, 1) >>> 0;
				this.eglSurfaces.delete(surfHandle);
				for (const st of this.eglThreadStates.values()) {
					if (st.drawSurface === surfHandle) st.drawSurface = 0;
					if (st.readSurface === surfHandle) st.readSurface = 0;
				}
				this.setEglError(EGL_SUCCESS);
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglDestroyContext': {
				const ctxHandle = readArg(cpu, 1) >>> 0;
				this.eglContexts.delete(ctxHandle);
				for (const st of this.eglThreadStates.values()) {
					if (st.context === ctxHandle) st.context = 0;
				}
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglTerminate': {
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const dpy = this.eglDisplays.get(dpyHandle);
				if (dpy) dpy.initialized = false;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 1);
				return true;
			}
			case 'eglBindAPI': {
				this.eglCurrentApi = readArg(cpu, 0) >>> 0;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 1);
				return true;
			}
			case 'eglQueryAPI': {
				returnStdcall(cpu, this.eglCurrentApi, 0);
				return true;
			}
			case 'eglSwapInterval': {
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglQuerySurface': {
				const surf = this.eglSurfaces.get(readArg(cpu, 1) >>> 0);
				const attr = readArg(cpu, 2) >>> 0;
				const pVal = readArg(cpu, 3);
				if (!surf) {
					this.eglLastError = EGL_BAD_SURFACE;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (!surf.isPbuffer && surf.hwnd) {
					const live = this.getWindowSize?.(surf.hwnd);
					if (live && live.width > 0 && live.height > 0) {
						surf.width = live.width;
						surf.height = live.height;
					}
					if (surf.handle === this.eglCurrentDrawSurface && this.webgl2Backend?.isReady) {
						this.webgl2Backend.resize(surf.width, surf.height);
					}
				}
				let val = 0;
				if (attr === EGL_WIDTH) val = surf.width;
				else if (attr === EGL_HEIGHT) val = surf.height;
				if (pVal !== 0) mem.writeU32(pVal, val >>> 0);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglGetCurrentContext': {
				returnStdcall(cpu, this.eglCurrentContext, 0);
				return true;
			}
			case 'eglGetCurrentDisplay': {
				returnStdcall(cpu, this.eglCurrentDisplay, 0);
				return true;
			}
			case 'eglGetCurrentSurface': {
				const which = readArg(cpu, 0) >>> 0;
				const h = which === EGL_READ ? this.eglCurrentReadSurface : this.eglCurrentDrawSurface;
				returnStdcall(cpu, h, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2b. libGLESv2.dll
	// =========================================================================
	private dispatchGlesv2(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		// While EGL_CONTEXT_LOST is pending after snapshot restore, short-circuit draw/upload
		// calls before touching the empty browser WebGL2 context so Chromium logs zero
		// WebGL: INVALID_OPERATION / 0x502 warnings.
		if (this.pendingContextLostAfterRestore) {
			if (fn === 'glBufferData' || fn === 'glBufferSubData') {
				returnStdcall(cpu, 0, 4);
				return true;
			}
			if (fn === 'glDrawArrays') {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			if (fn === 'glDrawElements') {
				returnStdcall(cpu, 0, 4);
				return true;
			}
			if (fn === 'glVertexAttribPointer') {
				returnStdcall(cpu, 0, 6);
				return true;
			}
			if (fn === 'glTexSubImage2D') {
				returnStdcall(cpu, 0, 9);
				return true;
			}
			if (fn === 'glPixelStorei') {
				returnStdcall(cpu, 0, 2);
				return true;
			}
		}
		if (this.eglCurrentContext !== 0 && !this.webgl2Backend && isWebGL2Available()) {
			const surf = this.eglSurfaces.get(this.eglCurrentDrawSurface);
			this.ensureWebGL2Backend(surf?.width ?? this.defaultWidth, surf?.height ?? this.defaultHeight);
		}
		if (this.webgl2Backend?.isReady) {
			if (this.webgl2Backend.dispatch(fn, cpu, mem, readArg, returnStdcall)) {
				return true;
			}
		}
		switch (fn) {
			case 'glGetString': {
				const name = readArg(cpu, 0) >>> 0;
				let text = '';
				switch (name) {
					case GL_VENDOR:
						text = 'Google Inc. (vibeOS WebGPU)';
						break;
					case GL_RENDERER:
						text = 'ANGLE (vibeOS WebGPU/ANGLE 3D Adapter, OpenGL ES 3.0)';
						break;
					case GL_VERSION:
						text = 'OpenGL ES 3.0 (ANGLE vibeOS)';
						break;
					case GL_SHADING_LANGUAGE_VERSION:
						text = 'OpenGL ES GLSL ES 3.00';
						break;
					case GL_EXTENSIONS:
						text = 'GL_OES_texture_float GL_OES_element_index_uint GL_EXT_color_buffer_float';
						break;
					default:
						text = '';
						break;
				}
				returnStdcall(cpu, this.getStaticStringA(mem, text), 1);
				return true;
			}
			case 'glGetIntegerv': {
				const pname = readArg(cpu, 0) >>> 0;
				const pData = readArg(cpu, 1);
				if (pData !== 0) {
					const ctx = this.eglContexts.get(this.eglCurrentContext);
					switch (pname) {
						case GL_VIEWPORT: {
							const vp = ctx?.viewport ?? [0, 0, this.defaultWidth, this.defaultHeight];
							mem.writeU32(pData + 0, vp[0] | 0);
							mem.writeU32(pData + 4, vp[1] | 0);
							mem.writeU32(pData + 8, vp[2] | 0);
							mem.writeU32(pData + 12, vp[3] | 0);
							break;
						}
						case GL_MAX_VIEWPORT_DIMS:
							mem.writeU32(pData + 0, 8192);
							mem.writeU32(pData + 4, 8192);
							break;
						case GL_MAX_TEXTURE_SIZE:
						case GL_MAX_RENDERBUFFER_SIZE:
							mem.writeU32(pData, 8192);
							break;
						case GL_MAX_VERTEX_ATTRIBS:
						case GL_MAX_TEXTURE_IMAGE_UNITS:
							mem.writeU32(pData, 16);
							break;
						case GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS:
							mem.writeU32(pData, 32);
							break;
						case GL_MAJOR_VERSION:
							mem.writeU32(pData, 3);
							break;
						case GL_MINOR_VERSION:
							mem.writeU32(pData, 0);
							break;
						case GL_RED_BITS:
						case GL_GREEN_BITS:
						case GL_BLUE_BITS:
						case GL_ALPHA_BITS:
						case GL_STENCIL_BITS:
							mem.writeU32(pData, 8);
							break;
						case GL_DEPTH_BITS:
							mem.writeU32(pData, 24);
							break;
						default:
							mem.writeU32(pData, 0);
							break;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glViewport': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = Math.max(0, readArg(cpu, 2) | 0);
				const height = Math.max(0, readArg(cpu, 3) | 0);
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.viewport = [x, y, width, height];
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearColor': {
				const r = clampByte(bitsToF32(readArg(cpu, 0)));
				const g = clampByte(bitsToF32(readArg(cpu, 1)));
				const b = clampByte(bitsToF32(readArg(cpu, 2)));
				const a = clampByte(bitsToF32(readArg(cpu, 3)));
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.clearColor = [r, g, b, a];
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glScissor': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = Math.max(0, readArg(cpu, 2) | 0);
				const height = Math.max(0, readArg(cpu, 3) | 0);
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.scissor = [x, y, width, height];
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glEnable': {
				const cap = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.enabledCaps.add(cap);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisable': {
				const cap = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.enabledCaps.delete(cap);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsEnabled': {
				const cap = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				returnStdcall(cpu, ctx && ctx.enabledCaps.has(cap) ? 1 : 0, 1);
				return true;
			}
			case 'glBindBuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const buffer = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.boundBuffers.set(target, buffer);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBufferData': {
				// (target, size, data, usage)
				const target = readArg(cpu, 0) >>> 0;
				const size = readArg(cpu, 1) >>> 0;
				const pData = readArg(cpu, 2) >>> 0;
				const usage = readArg(cpu, 3) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const id = ctx ? (ctx.boundBuffers.get(target) ?? 0) : 0;
				if (id !== 0 && size <= 64 * 1024 * 1024) {
					const buf = new Uint8Array(size);
					if (pData !== 0 && size > 0) {
						buf.set(mem.readBytes(pData, size));
					}
					this.eglBuffers.set(id, { id, target, data: buf, usage });
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBufferSubData': {
				// (target, offset, size, data)
				const target = readArg(cpu, 0) >>> 0;
				const offset = readArg(cpu, 1) >>> 0;
				const size = readArg(cpu, 2) >>> 0;
				const pData = readArg(cpu, 3) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const id = ctx ? (ctx.boundBuffers.get(target) ?? 0) : 0;
				const buf = id !== 0 ? this.eglBuffers.get(id) : undefined;
				if (buf && pData !== 0 && size > 0 && offset + size <= buf.data.length) {
					buf.data.set(mem.readBytes(pData, size), offset);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDeleteBuffers': {
				const count = Math.min(4096, readArg(cpu, 0) >>> 0);
				const pBuffers = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (pBuffers !== 0) {
					for (let i = 0; i < count; i++) {
						const id = mem.readU32(pBuffers + i * 4) >>> 0;
						this.eglBuffers.delete(id);
						if (ctx) {
							for (const [t, b] of ctx.boundBuffers) {
								if (b === id) ctx.boundBuffers.set(t, 0);
							}
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glActiveTexture': {
				const unit = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.activeTextureUnit = unit >= 0x84c0 && unit < 0x84c0 + 32 ? unit - 0x84c0 : 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBindTexture': {
				const target = readArg(cpu, 0) >>> 0;
				const texture = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					let unitMap = ctx.textureUnits.get(ctx.activeTextureUnit);
					if (!unitMap) {
						unitMap = new Map();
						ctx.textureUnits.set(ctx.activeTextureUnit, unitMap);
					}
					unitMap.set(target, texture);
					if (ctx.activeTextureUnit === 0) ctx.boundTextures.set(target, texture);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glTexSubImage2D': {
				// (target, level, xoffset, yoffset, width, height, format, type, pixels)
				const target = readArg(cpu, 0) >>> 0;
				const xoff = readArg(cpu, 2) | 0;
				const yoff = readArg(cpu, 3) | 0;
				const width = Math.max(0, readArg(cpu, 4) | 0);
				const height = Math.max(0, readArg(cpu, 5) | 0);
				const format = readArg(cpu, 6) >>> 0;
				const pPixels = readArg(cpu, 8) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const id = ctx ? (ctx.textureUnits.get(ctx.activeTextureUnit)?.get(target) ?? 0) : 0;
				const tex = id !== 0 ? this.eglTextures.get(id) : undefined;
				if (tex && pPixels !== 0 && width > 0 && height > 0 && width <= 8192 && height <= 8192) {
					const bpp = format === 0x1907 ? 3 : format === 0x1906 || format === 0x1909 || format === 0x1903 ? 1 : 4;
					const src = mem.readBytes(pPixels, width * height * bpp);
					for (let row = 0; row < height; row++) {
						const dy = yoff + row;
						if (dy < 0 || dy >= tex.height) continue;
						for (let col = 0; col < width; col++) {
							const dx = xoff + col;
							if (dx < 0 || dx >= tex.width) continue;
							const di = (dy * tex.width + dx) * 4;
							const si = (row * width + col) * bpp;
							if (bpp === 1) {
								tex.rgba[di] = 255;
								tex.rgba[di + 1] = 255;
								tex.rgba[di + 2] = 255;
								tex.rgba[di + 3] = src[si];
							} else if (bpp === 3) {
								tex.rgba[di] = src[si];
								tex.rgba[di + 1] = src[si + 1];
								tex.rgba[di + 2] = src[si + 2];
								tex.rgba[di + 3] = 255;
							} else if (format === 0x80e1) {
								tex.rgba[di] = src[si + 2];
								tex.rgba[di + 1] = src[si + 1];
								tex.rgba[di + 2] = src[si];
								tex.rgba[di + 3] = src[si + 3];
							} else {
								tex.rgba[di] = src[si];
								tex.rgba[di + 1] = src[si + 1];
								tex.rgba[di + 2] = src[si + 2];
								tex.rgba[di + 3] = src[si + 3];
							}
						}
					}
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glFramebufferTexture2D': {
				// (target, attachment, textarget, texture, level)
				const attachment = readArg(cpu, 1) >>> 0;
				const texId = readArg(cpu, 3) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx && ctx.boundFramebuffer !== 0 && attachment === 0x8ce0 /* GL_COLOR_ATTACHMENT0 */) {
					this.eglFramebuffers.set(ctx.boundFramebuffer, { id: ctx.boundFramebuffer, colorTexId: texId });
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glBlitFramebuffer': {
				// (srcX0, srcY0, srcX1, srcY1, dstX0, dstY0, dstX1, dstY1, mask, filter)
				const sx0 = readArg(cpu, 0) | 0;
				const sy0 = readArg(cpu, 1) | 0;
				const sx1 = readArg(cpu, 2) | 0;
				const sy1 = readArg(cpu, 3) | 0;
				const dx0 = readArg(cpu, 4) | 0;
				const dy0 = readArg(cpu, 5) | 0;
				const dx1 = readArg(cpu, 6) | 0;
				const dy1 = readArg(cpu, 7) | 0;
				const surf = this.eglSurfaces.get(this.eglCurrentDrawSurface);
				const readSurf = this.eglSurfaces.get(this.eglCurrentReadSurface || this.eglCurrentDrawSurface);
				if (surf && readSurf && dx1 > dx0 && dy1 > dy0 && sx1 > sx0 && sy1 > sy0) {
					const sw = sx1 - sx0;
					const sh = sy1 - sy0;
					const dw = dx1 - dx0;
					const dh = dy1 - dy0;
					for (let y = 0; y < dh; y++) {
						const ty = dy0 + y;
						if (ty < 0 || ty >= surf.height) continue;
						const fy = Math.min(readSurf.height - 1, Math.max(0, sy0 + Math.floor((y * sh) / dh)));
						for (let x = 0; x < dw; x++) {
							const tx = dx0 + x;
							if (tx < 0 || tx >= surf.width) continue;
							const fx = Math.min(readSurf.width - 1, Math.max(0, sx0 + Math.floor((x * sw) / dw)));
							const si = (fy * readSurf.width + fx) * 4;
							const di = (ty * surf.width + tx) * 4;
							surf.rgba[di] = readSurf.rgba[si];
							surf.rgba[di + 1] = readSurf.rgba[si + 1];
							surf.rgba[di + 2] = readSurf.rgba[si + 2];
							surf.rgba[di + 3] = readSurf.rgba[si + 3];
						}
					}
				}
				returnStdcall(cpu, 0, 10);
				return true;
			}
			case 'glBlendFunc': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.blendSrc = readArg(cpu, 0) >>> 0;
					ctx.blendDst = readArg(cpu, 1) >>> 0;
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendFuncSeparate': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.blendSrc = readArg(cpu, 0) >>> 0;
					ctx.blendDst = readArg(cpu, 1) >>> 0;
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDepthFunc': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.depthFunc = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthMask': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.depthMask = (readArg(cpu, 0) & 0xff) !== 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glCullFace': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.cullMode = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFrontFace': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.frontFace = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBindAttribLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const index = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				const prog = this.eglPrograms.get(progId);
				if (prog && pName !== 0) {
					prog.attribs.set(mem.readCString(pName, 128), index);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glVertexAttribPointer': {
				// (index, size, type, normalized, stride, pointer)
				const index = readArg(cpu, 0) >>> 0;
				const size = readArg(cpu, 1) | 0;
				const type = readArg(cpu, 2) >>> 0;
				const normalized = (readArg(cpu, 3) & 0xff) !== 0;
				const stride = readArg(cpu, 4) | 0;
				const pointer = readArg(cpu, 5) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx && index < 32) {
					const prev = ctx.vertexAttribs.get(index);
					ctx.vertexAttribs.set(index, {
						enabled: prev?.enabled ?? false,
						size,
						type,
						normalized,
						stride,
						pointer,
						bufferId: ctx.boundBuffers.get(0x8892 /* GL_ARRAY_BUFFER */) ?? 0,
						divisor: prev?.divisor ?? 0,
					});
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'glEnableVertexAttribArray':
			case 'glDisableVertexAttribArray': {
				const index = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx && index < 32) {
					const prev = ctx.vertexAttribs.get(index);
					const enabled = fn === 'glEnableVertexAttribArray';
					if (prev) prev.enabled = enabled;
					else {
						ctx.vertexAttribs.set(index, {
							enabled,
							size: 4,
							type: 0x1406 /* GL_FLOAT */,
							normalized: false,
							stride: 0,
							pointer: 0,
							bufferId: 0,
							divisor: 0,
						});
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glVertexAttribDivisor': {
				const index = readArg(cpu, 0) >>> 0;
				const divisor = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const prev = ctx?.vertexAttribs.get(index);
				if (prev) prev.divisor = divisor;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUniform1f':
			case 'glUniform2f':
			case 'glUniform3f':
			case 'glUniform4f': {
				const loc = readArg(cpu, 0) | 0;
				const count = fn === 'glUniform1f' ? 1 : fn === 'glUniform2f' ? 2 : fn === 'glUniform3f' ? 3 : 4;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const prog = ctx ? this.eglPrograms.get(ctx.currentProgram) : undefined;
				if (prog && loc >= 0) {
					const arr = new Float32Array(count);
					for (let i = 0; i < count; i++) arr[i] = bitsToF32(readArg(cpu, 1 + i));
					prog.uniformValues.set(loc, arr);
				}
				returnStdcall(cpu, 0, 1 + count);
				return true;
			}
			case 'glUniform4fv': {
				const loc = readArg(cpu, 0) | 0;
				const count = Math.min(64, Math.max(0, readArg(cpu, 1) | 0));
				const pVal = readArg(cpu, 2) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const prog = ctx ? this.eglPrograms.get(ctx.currentProgram) : undefined;
				if (prog && loc >= 0 && pVal !== 0 && count > 0) {
					const arr = new Float32Array(count * 4);
					for (let i = 0; i < arr.length; i++) arr[i] = mem.readF32(pVal + i * 4);
					prog.uniformValues.set(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniformMatrix4fv': {
				// (location, count, transpose, value)
				const loc = readArg(cpu, 0) | 0;
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const transpose = (readArg(cpu, 2) & 0xff) !== 0;
				const pVal = readArg(cpu, 3) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const prog = ctx ? this.eglPrograms.get(ctx.currentProgram) : undefined;
				if (prog && loc >= 0 && pVal !== 0 && count > 0) {
					const mat = new Float32Array(16);
					for (let i = 0; i < 16; i++) mat[i] = mem.readF32(pVal + i * 4);
					if (transpose) {
						const t = new Float32Array(16);
						for (let r = 0; r < 4; r++) {
							for (let c = 0; c < 4; c++) t[c * 4 + r] = mat[r * 4 + c];
						}
						prog.uniformValues.set(loc, t);
					} else {
						prog.uniformValues.set(loc, mat);
					}
					if (prog.mvpLoc < 0) prog.mvpLoc = loc;
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDrawArrays':
			case 'glDrawArraysInstanced': {
				const isInstanced = fn === 'glDrawArraysInstanced';
				const mode = readArg(cpu, 0) >>> 0;
				const first = Math.max(0, readArg(cpu, 1) | 0);
				const count = Math.max(0, readArg(cpu, 2) | 0);
				const primCount = isInstanced ? Math.max(0, readArg(cpu, 3) | 0) : 1;
				if (count > 0 && primCount > 0) {
					this.rasterizeGlesDraw(mem, mode, first, count, false, 0, 0);
				}
				returnStdcall(cpu, 0, isInstanced ? 4 : 3);
				return true;
			}
			case 'glDrawElements':
			case 'glDrawElementsInstanced': {
				const isInstanced = fn === 'glDrawElementsInstanced';
				const mode = readArg(cpu, 0) >>> 0;
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const indexType = readArg(cpu, 2) >>> 0;
				const indicesPtr = readArg(cpu, 3) >>> 0;
				const primCount = isInstanced ? Math.max(0, readArg(cpu, 4) | 0) : 1;
				if (count > 0 && primCount > 0) {
					this.rasterizeGlesDraw(mem, mode, 0, count, true, indexType, indicesPtr);
				}
				returnStdcall(cpu, 0, isInstanced ? 5 : 4);
				return true;
			}
			case 'glTexImage2D': {
				// (target, level, internalformat, width, height, border, format, type, pixels)
				const target = readArg(cpu, 0) >>> 0;
				const width = Math.max(0, readArg(cpu, 3) | 0);
				const height = Math.max(0, readArg(cpu, 4) | 0);
				const format = readArg(cpu, 6) >>> 0;
				const pPixels = readArg(cpu, 8) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const id = ctx ? (ctx.textureUnits.get(ctx.activeTextureUnit)?.get(target) ?? 0) : 0;
				if (id !== 0 && width > 0 && height > 0 && width <= 8192 && height <= 8192) {
					const rgba = new Uint8Array(width * height * 4);
					if (pPixels !== 0) {
						// GL_RGBA = 0x1908, GL_RGB = 0x1907, GL_BGRA_EXT = 0x80e1, GL_ALPHA = 0x1906, GL_LUMINANCE = 0x1909, GL_RED = 0x1903
						if (format === 0x1906 || format === 0x1909 || format === 0x1903) {
							const src = mem.readBytes(pPixels, width * height);
							for (let i = 0, j = 0; i < src.length; i++, j += 4) {
								if (format === 0x1906) {
									rgba[j] = 255;
									rgba[j + 1] = 255;
									rgba[j + 2] = 255;
									rgba[j + 3] = src[i];
								} else {
									rgba[j] = src[i];
									rgba[j + 1] = src[i];
									rgba[j + 2] = src[i];
									rgba[j + 3] = 255;
								}
							}
						} else if (format === 0x1907) {
							const src = mem.readBytes(pPixels, width * height * 3);
							for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
								rgba[j] = src[i];
								rgba[j + 1] = src[i + 1];
								rgba[j + 2] = src[i + 2];
								rgba[j + 3] = 255;
							}
						} else if (format === 0x80e1) {
							const src = mem.readBytes(pPixels, rgba.length);
							for (let i = 0; i < rgba.length; i += 4) {
								rgba[i] = src[i + 2];
								rgba[i + 1] = src[i + 1];
								rgba[i + 2] = src[i];
								rgba[i + 3] = src[i + 3];
							}
						} else {
							rgba.set(mem.readBytes(pPixels, rgba.length));
						}
					}
					this.eglTextures.set(id, { id, target, width, height, rgba });
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glDeleteTextures': {
				const count = Math.min(4096, readArg(cpu, 0) >>> 0);
				const pTextures = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (pTextures !== 0) {
					for (let i = 0; i < count; i++) {
						const id = mem.readU32(pTextures + i * 4) >>> 0;
						this.eglTextures.delete(id);
						if (ctx) {
							for (const [t, b] of ctx.boundTextures) {
								if (b === id) ctx.boundTextures.set(t, 0);
							}
							for (const unitMap of ctx.textureUnits.values()) {
								for (const [t, b] of unitMap) {
									if (b === id) unitMap.set(t, 0);
								}
							}
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindFramebuffer': {
				const framebuffer = readArg(cpu, 1) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.boundFramebuffer = framebuffer;
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUseProgram': {
				const program = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) ctx.currentProgram = program;
				returnStdcall(cpu, 0, 1);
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
				const surf = this.eglSurfaces.get(this.eglCurrentReadSurface || this.eglCurrentDrawSurface);
				if (surf && pPixels !== 0 && width > 0 && height > 0) {
					const bpp =
						format === 0x1907 || format === 0x80e0
							? 3
							: format === 0x1906 || format === 0x1903 || format === 0x1909
								? 1
								: 4;
					for (let row = 0; row < height; row++) {
						const sy = y + row;
						if (sy < 0 || sy >= surf.height) continue;
						for (let col = 0; col < width; col++) {
							const sx = x + col;
							if (sx < 0 || sx >= surf.width) continue;
							const si = (sy * surf.width + sx) * 4;
							const di = (pPixels + (row * width + col) * bpp) >>> 0;
							if (bpp === 1) {
								mem.writeU8(di, format === 0x1906 ? surf.rgba[si + 3] : surf.rgba[si]);
							} else if (bpp === 3) {
								if (format === 0x80e0) {
									mem.writeU8(di, surf.rgba[si + 2]);
									mem.writeU8(di + 1, surf.rgba[si + 1]);
									mem.writeU8(di + 2, surf.rgba[si]);
								} else {
									mem.writeU8(di, surf.rgba[si]);
									mem.writeU8(di + 1, surf.rgba[si + 1]);
									mem.writeU8(di + 2, surf.rgba[si + 2]);
								}
							} else if (format === 0x80e1) {
								mem.writeU8(di, surf.rgba[si + 2]);
								mem.writeU8(di + 1, surf.rgba[si + 1]);
								mem.writeU8(di + 2, surf.rgba[si]);
								mem.writeU8(di + 3, surf.rgba[si + 3]);
							} else {
								mem.writeU8(di, surf.rgba[si]);
								mem.writeU8(di + 1, surf.rgba[si + 1]);
								mem.writeU8(di + 2, surf.rgba[si + 2]);
								mem.writeU8(di + 3, surf.rgba[si + 3]);
							}
						}
					}
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'glClear': {
				const mask = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				let targetWidth = 0;
				let targetHeight = 0;
				let targetBuf: Uint8Array | null = null;
				if (ctx && ctx.boundFramebuffer !== 0) {
					const fbo = this.eglFramebuffers.get(ctx.boundFramebuffer);
					const tex = fbo ? this.eglTextures.get(fbo.colorTexId) : undefined;
					if (tex) {
						targetWidth = tex.width;
						targetHeight = tex.height;
						targetBuf = tex.rgba;
					}
				}
				if (!targetBuf) {
					const surf = this.eglSurfaces.get(this.eglCurrentDrawSurface);
					if (surf) {
						targetWidth = surf.width;
						targetHeight = surf.height;
						targetBuf = surf.rgba;
					}
				}
				if (ctx && targetBuf && targetWidth > 0 && targetHeight > 0) {
					const scissorOn = ctx.enabledCaps.has(0x0c11 /* GL_SCISSOR_TEST */);
					const [sx, sy, sw, sh] = ctx.scissor;
					const x0 = scissorOn ? Math.max(0, sx) : 0;
					const y0 = scissorOn ? Math.max(0, sy) : 0;
					const x1 = scissorOn ? Math.min(targetWidth, sx + sw) : targetWidth;
					const y1 = scissorOn ? Math.min(targetHeight, sy + sh) : targetHeight;
					if ((mask & GL_COLOR_BUFFER_BIT) !== 0) {
						const [r, g, b, a] = ctx.clearColor;
						if (scissorOn) {
							for (let row = y0; row < y1; row++) {
								for (let col = x0; col < x1; col++) {
									const i = (row * targetWidth + col) * 4;
									targetBuf[i] = r;
									targetBuf[i + 1] = g;
									targetBuf[i + 2] = b;
									targetBuf[i + 3] = a;
								}
							}
						} else {
							for (let i = 0; i < targetBuf.length; i += 4) {
								targetBuf[i] = r;
								targetBuf[i + 1] = g;
								targetBuf[i + 2] = b;
								targetBuf[i + 3] = a;
							}
						}
					}
					if ((mask & 0x0100 /* GL_DEPTH_BUFFER_BIT */) !== 0) {
						if (ctx.depthBuffer.length !== targetWidth * targetHeight) {
							ctx.depthBuffer = new Float32Array(targetWidth * targetHeight).fill(1.0);
						} else if (scissorOn) {
							for (let row = y0; row < y1; row++) {
								for (let col = x0; col < x1; col++) {
									ctx.depthBuffer[row * targetWidth + col] = 1.0;
								}
							}
						} else {
							ctx.depthBuffer.fill(1.0);
						}
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFlush':
			case 'glFinish': {
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glGetError': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const err = ctx ? ctx.glError : GL_NO_ERROR;
				if (ctx) ctx.glError = GL_NO_ERROR;
				returnStdcall(cpu, err, 0);
				return true;
			}
			case 'glGenFramebuffers':
			case 'glGenRenderbuffers':
			case 'glGenTextures':
			case 'glGenBuffers':
			case 'glGenVertexArrays':
			case 'glGenQueries':
			case 'glGenSamplers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						mem.writeU32(ids + i * 4, this.nextGlObjectId++);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCreateShader': {
				returnStdcall(cpu, this.nextGlObjectId++, 1);
				return true;
			}
			case 'glCreateProgram': {
				const id = this.nextGlObjectId++;
				this.eglPrograms.set(id, {
					id,
					attribs: new Map<string, number>(),
					uniforms: new Map<string, number>(),
					uniformValues: new Map<number, Float32Array>(),
					nextAttribLoc: 3,
					nextUniformLoc: 1,
					mvpLoc: -1,
					colorLoc: -1,
				});
				returnStdcall(cpu, id, 0);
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
			case 'glGetAttribLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const pName = readArg(cpu, 1) >>> 0;
				const prog = this.eglPrograms.get(progId);
				let loc = 0;
				if (prog && pName !== 0) {
					const name = mem.readCString(pName, 128);
					const existing = prog.attribs.get(name);
					if (existing !== undefined) {
						loc = existing;
					} else {
						const lower = name.toLowerCase();
						if (lower.includes('pos') || lower.includes('vert')) loc = 0;
						else if (lower.includes('tex') || lower.includes('uv') || lower.includes('coord')) loc = 1;
						else if (lower.includes('col')) loc = 2;
						else loc = prog.nextAttribLoc++;
						prog.attribs.set(name, loc);
					}
				}
				returnStdcall(cpu, loc, 2);
				return true;
			}
			case 'glGetUniformLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const pName = readArg(cpu, 1) >>> 0;
				const prog = this.eglPrograms.get(progId);
				let loc = 0;
				if (prog && pName !== 0) {
					const name = mem.readCString(pName, 128);
					const existing = prog.uniforms.get(name);
					if (existing !== undefined) {
						loc = existing;
					} else {
						loc = prog.nextUniformLoc++;
						prog.uniforms.set(name, loc);
						const lower = name.toLowerCase();
						if (lower.includes('matrix') || lower.includes('mvp') || lower.includes('proj')) {
							prog.mvpLoc = loc;
						} else if (lower.includes('color') || lower.includes('tint')) {
							prog.colorLoc = loc;
						}
					}
				}
				returnStdcall(cpu, loc, 2);
				return true;
			}
			case 'glCheckFramebufferStatus': {
				returnStdcall(cpu, 0x8cd5 /* GL_FRAMEBUFFER_COMPLETE */, 1);
				return true;
			}
			case 'glGetShaderPrecisionFormat': {
				const rangePtr = readArg(cpu, 2) >>> 0;
				const precPtr = readArg(cpu, 3) >>> 0;
				if (rangePtr !== 0) {
					mem.writeU32(rangePtr, 127);
					mem.writeU32(rangePtr + 4, 127);
				}
				if (precPtr !== 0) {
					mem.writeU32(precPtr, 23);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetBooleanv': {
				const dataPtr = readArg(cpu, 1) >>> 0;
				if (dataPtr !== 0) mem.writeU8(dataPtr, 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetFloatv': {
				const pname = readArg(cpu, 0) >>> 0;
				const dataPtr = readArg(cpu, 1) >>> 0;
				if (dataPtr !== 0) {
					// GL_LINE_WIDTH (0x0b21)
					const val = pname === 0x0b21 ? 0x3f80_0000 : 0;
					mem.writeU32(dataPtr, val);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetStringi': {
				returnStdcall(cpu, this.getStaticStringA(mem, ''), 2);
				return true;
			}
			case 'glIsBuffer':
			case 'glIsFramebuffer':
			case 'glIsProgram':
			case 'glIsRenderbuffer':
			case 'glIsShader':
			case 'glIsTexture':
			case 'glIsVertexArray': {
				const id = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, id !== 0 ? 1 : 0, 1);
				return true;
			}
			default: {
				const gles2Arity: Record<string, number> = {
					glActiveTexture: 1, glAttachShader: 2, glBindAttribLocation: 3,
					glBindBuffer: 2, glBindFramebuffer: 2, glBindRenderbuffer: 2, glBindTexture: 2,
					glBindVertexArray: 1, glBlendColor: 4, glBlendEquation: 1, glBlendEquationSeparate: 2,
					glBlendFunc: 2, glBlendFuncSeparate: 4, glBufferData: 4, glBufferSubData: 4,
					glCheckFramebufferStatus: 1, glClear: 1, glClearColor: 4, glClearDepthf: 1,
					glClearStencil: 1, glColorMask: 4, glCompileShader: 1,
					glCompressedTexImage2D: 8, glCompressedTexSubImage2D: 9,
					glCopyTexImage2D: 8, glCopyTexSubImage2D: 8,
					glCreateProgram: 0, glCreateShader: 1, glCullFace: 1,
					glDeleteBuffers: 2, glDeleteFramebuffers: 2, glDeleteProgram: 1,
					glDeleteRenderbuffers: 2, glDeleteShader: 1, glDeleteTextures: 2,
					glDeleteVertexArrays: 2, glDepthFunc: 1, glDepthMask: 1, glDepthRangef: 2,
					glDetachShader: 2, glDisable: 1, glDisableVertexAttribArray: 1,
					glDrawArrays: 3, glDrawArraysInstanced: 4, glDrawBuffers: 2,
					glDrawElements: 4, glDrawElementsInstanced: 5,
					glEnable: 1, glEnableVertexAttribArray: 1, glFinish: 0, glFlush: 0,
					glFramebufferRenderbuffer: 4, glFramebufferTexture2D: 5, glFrontFace: 1,
					glGenBuffers: 2, glGenerateMipmap: 1, glGenFramebuffers: 2, glGenQueries: 2,
					glGenRenderbuffers: 2, glGenSamplers: 2, glGenTextures: 2, glGenVertexArrays: 2,
					glGetActiveAttrib: 7, glGetActiveUniform: 7, glGetAttachedShaders: 4,
					glGetAttribLocation: 2, glGetBooleanv: 2, glGetBufferParameteriv: 3,
					glGetError: 0, glGetFloatv: 2, glGetFramebufferAttachmentParameteriv: 4,
					glGetIntegerv: 2, glGetProgramiv: 3, glGetProgramInfoLog: 4,
					glGetRenderbufferParameteriv: 3, glGetShaderiv: 3, glGetShaderInfoLog: 4,
					glGetShaderPrecisionFormat: 4, glGetShaderSource: 4, glGetString: 1, glGetStringi: 2,
					glGetTexParameterfv: 3, glGetTexParameteriv: 3, glGetUniformfv: 3, glGetUniformiv: 3,
					glGetUniformLocation: 2, glGetVertexAttribfv: 3, glGetVertexAttribiv: 3,
					glGetVertexAttribPointerv: 3, glHint: 2, glIsBuffer: 1, glIsEnabled: 1,
					glIsFramebuffer: 1, glIsProgram: 1, glIsRenderbuffer: 1, glIsShader: 1,
					glIsTexture: 1, glIsVertexArray: 1, glLineWidth: 1, glLinkProgram: 1,
					glMapBufferRange: 4, glPixelStorei: 2, glPolygonOffset: 2,
					glReadBuffer: 1, glReadPixels: 7, glReleaseShaderCompiler: 0,
					glRenderbufferStorage: 4, glRenderbufferStorageMultisample: 5,
					glSampleCoverage: 2, glScissor: 4, glShaderBinary: 5, glShaderSource: 4,
					glStencilFunc: 3, glStencilFuncSeparate: 4, glStencilMask: 1, glStencilMaskSeparate: 2,
					glStencilOp: 3, glStencilOpSeparate: 4,
					glTexImage2D: 9, glTexImage3D: 10, glTexParameterf: 3, glTexParameterfv: 3,
					glTexParameteri: 3, glTexParameteriv: 3, glTexStorage2D: 5,
					glTexSubImage2D: 9, glTexSubImage3D: 11,
					glUniform1f: 2, glUniform1fv: 3, glUniform1i: 2, glUniform1iv: 3,
					glUniform2f: 3, glUniform2fv: 3, glUniform2i: 3, glUniform2iv: 3,
					glUniform3f: 4, glUniform3fv: 3, glUniform3i: 4, glUniform3iv: 3,
					glUniform4f: 5, glUniform4fv: 3, glUniform4i: 5, glUniform4iv: 3,
					glUniformMatrix2fv: 4, glUniformMatrix3fv: 4, glUniformMatrix4fv: 4,
					glUnmapBuffer: 1, glUseProgram: 1, glValidateProgram: 1,
					glVertexAttrib1f: 2, glVertexAttrib1fv: 2, glVertexAttrib2f: 3, glVertexAttrib2fv: 2,
					glVertexAttrib3f: 4, glVertexAttrib3fv: 2, glVertexAttrib4f: 5, glVertexAttrib4fv: 2,
					glVertexAttribDivisor: 2, glVertexAttribPointer: 6, glViewport: 4,
					glBlitFramebuffer: 10, glBindSampler: 2, glSamplerParameteri: 3, glSamplerParameterf: 3,
					glDeleteQueries: 2, glDeleteSamplers: 2, glBeginQuery: 2, glEndQuery: 1,
					glGetQueryObjectuiv: 3, glInvalidateFramebuffer: 3,
				};
				if (fn in gles2Arity) {
					returnStdcall(cpu, 0, gles2Arity[fn]);
					return true;
				}
				return false;
			}
		}
	}

	private rasterizeGlesDraw(
		mem: GuestMemory,
		mode: number,
		first: number,
		count: number,
		indexed: boolean,
		indexType: number,
		indicesPtr: number,
	): void {
		const ctx = this.eglContexts.get(this.eglCurrentContext);
		if (!ctx) return;

		let outWidth = 0;
		let outHeight = 0;
		let outRgba: Uint8Array | null = null;
		if (ctx.boundFramebuffer !== 0) {
			const fbo = this.eglFramebuffers.get(ctx.boundFramebuffer);
			const tex = fbo ? this.eglTextures.get(fbo.colorTexId) : undefined;
			if (tex) {
				outWidth = tex.width;
				outHeight = tex.height;
				outRgba = tex.rgba;
			}
		}
		if (!outRgba) {
			const surf = this.eglSurfaces.get(this.eglCurrentDrawSurface);
			if (!surf) return;
			outWidth = surf.width;
			outHeight = surf.height;
			outRgba = surf.rgba;
		}
		if (outWidth <= 0 || outHeight <= 0) return;

		const posAttrib = ctx.vertexAttribs.get(0);
		if (!posAttrib || !posAttrib.enabled) return;
		const uvAttrib = ctx.vertexAttribs.get(1);
		const colAttrib = ctx.vertexAttribs.get(2);

		const makeAttribReader = (attr: EglVertexAttribState | undefined) => {
			if (!attr || attr.size <= 0) {
				return (_vertIdx: number, comp: number): number => (comp === 3 ? 1 : 0);
			}
			const size = attr.size;
			const type = attr.type;
			const normalized = attr.normalized;
			const pointer = attr.pointer;
			const compBytes = type === 0x1401 /* GL_UNSIGNED_BYTE */ ? 1 : type === 0x1402 || type === 0x1403 ? 2 : 4;
			const stride = attr.stride > 0 ? attr.stride : size * compBytes;
			if (attr.bufferId !== 0) {
				const buf = this.eglBuffers.get(attr.bufferId);
				if (!buf) {
					return (_vertIdx: number, comp: number): number => (comp === 3 ? 1 : 0);
				}
				const len = buf.data.length;
				const dv = new DataView(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength);
				if (type === 0x1401) {
					return (vertIdx: number, comp: number): number => {
						if (comp >= size || vertIdx < 0) return comp === 3 ? 1 : 0;
						const byteOff = pointer + vertIdx * stride + comp;
						if (byteOff < 0 || byteOff >= len) return comp === 3 ? 1 : 0;
						const v = dv.getUint8(byteOff);
						return normalized ? v / 255 : v;
					};
				}
				if (type === 0x1402) {
					return (vertIdx: number, comp: number): number => {
						if (comp >= size || vertIdx < 0) return comp === 3 ? 1 : 0;
						const byteOff = pointer + vertIdx * stride + comp * 2;
						if (byteOff < 0 || byteOff + 2 > len) return comp === 3 ? 1 : 0;
						const v = dv.getInt16(byteOff, true);
						return normalized ? v / 32767 : v;
					};
				}
				if (type === 0x1403) {
					return (vertIdx: number, comp: number): number => {
						if (comp >= size || vertIdx < 0) return comp === 3 ? 1 : 0;
						const byteOff = pointer + vertIdx * stride + comp * 2;
						if (byteOff < 0 || byteOff + 2 > len) return comp === 3 ? 1 : 0;
						const v = dv.getUint16(byteOff, true);
						return normalized ? v / 65535 : v;
					};
				}
				return (vertIdx: number, comp: number): number => {
					if (comp >= size || vertIdx < 0) return comp === 3 ? 1 : 0;
					const byteOff = pointer + vertIdx * stride + comp * 4;
					if (byteOff < 0 || byteOff + 4 > len) return comp === 3 ? 1 : 0;
					return dv.getFloat32(byteOff, true);
				};
			}
			if (pointer === 0) {
				return (_vertIdx: number, comp: number): number => (comp === 3 ? 1 : 0);
			}
			return (vertIdx: number, comp: number): number => {
				if (comp >= size || vertIdx < 0) return comp === 3 ? 1 : 0;
				const byteOff = pointer + vertIdx * stride + comp * compBytes;
				if (byteOff < 0) return comp === 3 ? 1 : 0;
				const guestAddr = byteOff >>> 0;
				if (type === 0x1401) return normalized ? mem.readU8(guestAddr) / 255 : mem.readU8(guestAddr);
				if (type === 0x1402) {
					const raw = mem.readU16(guestAddr);
					const s16 = raw >= 0x8000 ? raw - 0x10000 : raw;
					return normalized ? s16 / 32767 : s16;
				}
				if (type === 0x1403) return normalized ? mem.readU16(guestAddr) / 65535 : mem.readU16(guestAddr);
				return mem.readF32(guestAddr);
			};
		};
		const readPos = makeAttribReader(posAttrib);
		const readUv = makeAttribReader(uvAttrib);
		const readCol = makeAttribReader(colAttrib);
		const readAttribFloat = (attr: EglVertexAttribState, vertIdx: number, comp: number): number => {
			if (attr === posAttrib) return readPos(vertIdx, comp);
			if (attr === uvAttrib) return readUv(vertIdx, comp);
			return readCol(vertIdx, comp);
		};

		const prog = this.eglPrograms.get(ctx.currentProgram);
		const mvp = prog && prog.mvpLoc >= 0 ? prog.uniformValues.get(prog.mvpLoc) : undefined;
		const uColor = prog && prog.colorLoc >= 0 ? prog.uniformValues.get(prog.colorLoc) : undefined;
		const boundTexId =
			ctx.textureUnits.get(0)?.get(0x0de1 /* GL_TEXTURE_2D */) ??
			ctx.boundTextures.get(0x0de1 /* GL_TEXTURE_2D */) ??
			0;
		const boundTex = boundTexId !== 0 ? this.eglTextures.get(boundTexId) : undefined;
		const swTex: SoftwareTexture | null = boundTex
			? { width: boundTex.width, height: boundTex.height, data: boundTex.rgba, minFilter: 0x2601, magFilter: 0x2601, wrapS: 0x812f, wrapT: 0x812f }
			: null;

		const vpX = ctx.viewport[0];
		const vpY = ctx.viewport[1];
		const vpW = ctx.viewport[2] || outWidth;
		const vpH = ctx.viewport[3] || outHeight;
		if (ctx.depthBuffer.length !== outWidth * outHeight) {
			ctx.depthBuffer = new Float32Array(outWidth * outHeight).fill(1.0);
		}
		const target: RasterTarget = {
			width: outWidth,
			height: outHeight,
			rgba: outRgba,
			depth: ctx.depthBuffer,
			viewportX: vpX,
			viewportY: vpY,
			viewportW: vpW,
			viewportH: vpH,
			scissorEnabled: ctx.enabledCaps.has(0x0c11 /* GL_SCISSOR_TEST */),
			scissorX: ctx.scissor[0],
			scissorY: ctx.scissor[1],
			scissorW: ctx.scissor[2],
			scissorH: ctx.scissor[3],
			depthTest: ctx.enabledCaps.has(0x0b71 /* GL_DEPTH_TEST */),
			depthMask: ctx.depthMask,
			depthFunc: ctx.depthFunc,
			blendEnabled: ctx.enabledCaps.has(0x0be2 /* GL_BLEND */),
			blendSrc: ctx.blendSrc,
			blendDst: ctx.blendDst,
			cullEnabled: ctx.enabledCaps.has(0x0b44 /* GL_CULL_FACE */),
			cullMode: ctx.cullMode,
			frontFace: ctx.frontFace,
			texture: swTex,
		};

		const eboId = ctx.boundBuffers.get(0x8893 /* GL_ELEMENT_ARRAY_BUFFER */) ?? 0;
		const ebo = eboId !== 0 ? this.eglBuffers.get(eboId) : undefined;
		if (indexed && eboId !== 0 && !ebo) return;
		const eboView = ebo ? new DataView(ebo.data.buffer, ebo.data.byteOffset, ebo.data.byteLength) : null;
		const idxBytes = indexType === 0x1401 ? 1 : indexType === 0x1405 ? 4 : 2;
		const capped = Math.min(count, 65536);
		const verts: ScreenVertex[] = [];
		for (let i = 0; i < capped; i++) {
			let vIdx = first + i;
			if (indexed) {
				const off = indicesPtr + i * idxBytes;
				if (eboView) {
					if (off < 0 || off + idxBytes > eboView.byteLength) break;
					vIdx = idxBytes === 1 ? eboView.getUint8(off) : idxBytes === 4 ? eboView.getUint32(off, true) : eboView.getUint16(off, true);
				} else if (indicesPtr !== 0) {
					vIdx = idxBytes === 1 ? mem.readU8(off >>> 0) : idxBytes === 4 ? mem.readU32(off >>> 0) : mem.readU16(off >>> 0);
				} else {
					break;
				}
			}
			const x = readAttribFloat(posAttrib, vIdx, 0);
			const y = readAttribFloat(posAttrib, vIdx, 1);
			const z = posAttrib.size >= 3 ? readAttribFloat(posAttrib, vIdx, 2) : 0;
			const w = posAttrib.size >= 4 ? readAttribFloat(posAttrib, vIdx, 3) : 1;
			let cx = x;
			let cy = y;
			let cz = z;
			let cw = w;
			if (mvp && mvp.length === 16) {
				cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12] * w;
				cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13] * w;
				cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14] * w;
				cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15] * w;
			}
			const invW = Math.abs(cw) > 1e-6 ? 1 / cw : 1;
			const ndcX = cx * invW;
			const ndcY = cy * invW;
			const ndcZ = cz * invW;
			const sx = vpX + (ndcX * 0.5 + 0.5) * vpW;
			const sy = vpY + (0.5 - ndcY * 0.5) * vpH;
			let r = uColor && uColor.length >= 3 ? uColor[0] : 1;
			let g = uColor && uColor.length >= 3 ? uColor[1] : 1;
			let b = uColor && uColor.length >= 3 ? uColor[2] : 1;
			let a = uColor && uColor.length >= 4 ? uColor[3] : 1;
			if (colAttrib?.enabled) {
				r = readAttribFloat(colAttrib, vIdx, 0);
				g = readAttribFloat(colAttrib, vIdx, 1);
				b = readAttribFloat(colAttrib, vIdx, 2);
				a = colAttrib.size >= 4 ? readAttribFloat(colAttrib, vIdx, 3) : 1;
			}
			const u = uvAttrib?.enabled ? readAttribFloat(uvAttrib, vIdx, 0) : 0;
			const v = uvAttrib?.enabled ? readAttribFloat(uvAttrib, vIdx, 1) : 0;
			verts.push({ sx, sy, z: Math.max(0, Math.min(1, ndcZ * 0.5 + 0.5)), invW, r, g, b, a, u, v });
		}

		if (mode === 0x0005 /* GL_TRIANGLE_STRIP */) {
			for (let i = 0; i + 2 < verts.length; i++) {
				if ((i & 1) === 0) rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
				else rasterizeTriangleScreen(target, verts[i + 1], verts[i], verts[i + 2]);
			}
		} else if (mode === 0x0006 /* GL_TRIANGLE_FAN */) {
			for (let i = 1; i + 1 < verts.length; i++) {
				rasterizeTriangleScreen(target, verts[0], verts[i], verts[i + 1]);
			}
		} else if (mode === 0x0004 /* GL_TRIANGLES */) {
			for (let i = 0; i + 2 < verts.length; i += 3) {
				rasterizeTriangleScreen(target, verts[i], verts[i + 1], verts[i + 2]);
			}
		}
	}

	// =========================================================================
	// 3a. d2d1.dll
	// =========================================================================
	private ensureD2d1Vtable(mem: GuestMemory): number {
		const methods = [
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
		];
		return this.registerComVtable(mem, 'd2d1.dll', 'ID2D1Factory', methods);
	}

	private dispatchD2d1(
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
				const vtable = this.ensureD2d1Vtable(mem);
				const addr = this.allocComObject(mem, vtable);
				this.d2dFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID2D1Factory::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1Factory::AddRef': {
				const obj = this.d2dFactories.get(readArg(cpu, 0));
				returnStdcall(cpu, obj ? ++obj.refCount : 2, 1);
				return true;
			}
			case 'ID2D1Factory::Release': {
				const obj = this.d2dFactories.get(readArg(cpu, 0));
				returnStdcall(cpu, obj ? Math.max(0, --obj.refCount) : 0, 1);
				return true;
			}
			case 'ID2D1Factory::ReloadSystemMetrics': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'ID2D1Factory::GetDesktopDpi': {
				// (this, float* dpiX, float* dpiY)
				const pDpiX = readArg(cpu, 1);
				const pDpiY = readArg(cpu, 2);
				if (pDpiX !== 0) mem.writeF32(pDpiX, 96.0);
				if (pDpiY !== 0) mem.writeF32(pDpiY, 96.0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 3b. dwrite.dll
	// =========================================================================
	private ensureDwriteVtables(mem: GuestMemory): {
		factory: number;
		fontCollection: number;
		fontFamily: number;
		gdiInterop: number;
		bitmapRenderTarget: number;
		font: number;
		fontFace: number;
	} {
		const factoryMethods = [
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
			'CreateEllipsisTrimmingSign',
			'CreateTextAnalyzer',
			'CreateNumberSubstitution',
			'CreateGlyphRunAnalysis',
		];
		const fontCollectionMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFontFamilyCount',
			'GetFontFamily',
			'FindFamilyName',
			'GetFontFromFontFace',
		];
		const gdiInteropMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateFontFromLOGFONT',
			'ConvertFontToLOGFONT',
			'ConvertFontFaceToLOGFONT',
			'CreateFontFaceFromHdc',
			'CreateBitmapRenderTarget',
		];
		const bitmapRenderTargetMethods = [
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
		];
		const fontMethods = [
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
		];
		const fontFaceMethods = [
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
		];
		const fontFamilyMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFontCollection',
			'GetFontCount',
			'GetFont',
			'GetFamilyNames',
			'GetFirstMatchingFont',
			'GetMatchingFonts',
		];
		return {
			factory: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFactory', factoryMethods),
			fontCollection: this.registerComVtable(
				mem,
				'dwrite.dll',
				'IDWriteFontCollection',
				fontCollectionMethods,
			),
			fontFamily: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFontFamily', fontFamilyMethods),
			gdiInterop: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteGdiInterop', gdiInteropMethods),
			bitmapRenderTarget: this.registerComVtable(
				mem,
				'dwrite.dll',
				'IDWriteBitmapRenderTarget',
				bitmapRenderTargetMethods,
			),
			font: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFont', fontMethods),
			fontFace: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFontFace', fontFaceMethods),
		};
	}

	private readLogFontW(mem: GuestMemory, pLogFont: number): {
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
		view.setInt32(0, -12, true); // lfHeight
		view.setInt32(16, 400, true); // lfWeight = FW_NORMAL
		const name = 'Segoe UI';
		for (let i = 0; i < name.length; i++) {
			view.setUint16(28 + i * 2, name.charCodeAt(i), true);
		}
		return { bytes, faceName: name, weight: 400, italic: false };
	}

	private dispatchDwrite(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DWriteCreateFactory': {
				// (factoryType, iid, factory)
				const ppFactory = readArg(cpu, 2);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dwriteFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFactory::QueryInterface':
			case 'IDWriteFontCollection::QueryInterface':
			case 'IDWriteGdiInterop::QueryInterface':
			case 'IDWriteBitmapRenderTarget::QueryInterface':
			case 'IDWriteFont::QueryInterface':
			case 'IDWriteFontFace::QueryInterface': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1) >>> 0;
				const ppv = readArg(cpu, 2);
				// Only succeed for IUnknown or the base v1 interface; return E_NOINTERFACE
				// for IDWriteFactory1/2/3/4/5 so callers (e.g. Skia) do not invoke vtable
				// slots beyond the v1 vtable.
				let matches = false;
				if (riid !== 0) {
					const d1 = mem.readU32(riid) >>> 0;
					const d2 = mem.readU16(riid + 4);
					const d3 = mem.readU16(riid + 6);
					const isIUnknown = d1 === 0x00000000 && d2 === 0x0000 && d3 === 0x0000;
					const isFactory1 = d1 === 0xb859ee5a && d2 === 0xd838 && d3 === 0x4b5b;
					const isFontColl = d1 === 0xa84cee02 && d2 === 0x3eea && d3 === 0x4eee;
					const isGdiInterop = d1 === 0x1edd9491 && d2 === 0x9853 && d3 === 0x4299;
					const isBmpRt = d1 === 0x5e5a32a3 && d2 === 0x8dff && d3 === 0x4773;
					const isFont = d1 === 0xacd16696 && d2 === 0x8c14 && d3 === 0x4f5d;
					const isFontFace = d1 === 0x5f49804d && d2 === 0x7024 && d3 === 0x4d43;
					matches =
						isIUnknown ||
						(fn === 'IDWriteFactory::QueryInterface' && isFactory1) ||
						(fn === 'IDWriteFontCollection::QueryInterface' && isFontColl) ||
						(fn === 'IDWriteGdiInterop::QueryInterface' && isGdiInterop) ||
						(fn === 'IDWriteBitmapRenderTarget::QueryInterface' && isBmpRt) ||
						(fn === 'IDWriteFont::QueryInterface' && isFont) ||
						(fn === 'IDWriteFontFace::QueryInterface' && isFontFace);
				}
				if (matches) {
					if (ppv !== 0) mem.writeU32(ppv, self);
					const obj =
						this.dwriteFactories.get(self) ??
						this.dwriteFontCollections.get(self) ??
						this.dwriteGdiInterops.get(self) ??
						this.dwriteBitmapRenderTargets.get(self) ??
						this.dwriteFonts.get(self) ??
						this.dwriteFontFaces.get(self);
					if (obj) obj.refCount++;
					returnStdcall(cpu, S_OK, 3);
				} else {
					if (ppv !== 0) mem.writeU32(ppv, 0);
					returnStdcall(cpu, 0x80004002 /* E_NOINTERFACE */, 3);
				}
				return true;
			}
			case 'IDWriteFactory::AddRef':
			case 'IDWriteFontCollection::AddRef':
			case 'IDWriteGdiInterop::AddRef':
			case 'IDWriteBitmapRenderTarget::AddRef':
			case 'IDWriteFont::AddRef':
			case 'IDWriteFontFace::AddRef': {
				const self = readArg(cpu, 0);
				const obj =
					this.dwriteFactories.get(self) ??
					this.dwriteFontCollections.get(self) ??
					this.dwriteGdiInterops.get(self) ??
					this.dwriteBitmapRenderTargets.get(self) ??
					this.dwriteFonts.get(self) ??
					this.dwriteFontFaces.get(self);
				returnStdcall(cpu, obj ? ++obj.refCount : 2, 1);
				return true;
			}
			case 'IDWriteFactory::Release':
			case 'IDWriteFontCollection::Release':
			case 'IDWriteGdiInterop::Release':
			case 'IDWriteBitmapRenderTarget::Release':
			case 'IDWriteFont::Release':
			case 'IDWriteFontFace::Release': {
				const self = readArg(cpu, 0);
				const obj =
					this.dwriteFactories.get(self) ??
					this.dwriteFontCollections.get(self) ??
					this.dwriteGdiInterops.get(self) ??
					this.dwriteBitmapRenderTargets.get(self) ??
					this.dwriteFonts.get(self) ??
					this.dwriteFontFaces.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				if (rc === 0) {
					this.dwriteFactories.delete(self);
					this.dwriteFontCollections.delete(self);
					this.dwriteGdiInterops.delete(self);
					this.dwriteBitmapRenderTargets.delete(self);
					this.dwriteFonts.delete(self);
					this.dwriteFontFaces.delete(self);
				}
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDWriteFactory::GetGdiInterop': {
				// (this, IDWriteGdiInterop **gdiInterop)
				const ppInterop = readArg(cpu, 1);
				if (ppInterop === 0) {
					returnStdcall(cpu, 0x80004003 /* E_POINTER */, 2);
					return true;
				}
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.gdiInterop);
				this.dwriteGdiInterops.set(addr, { addr, refCount: 1 });
				mem.writeU32(ppInterop, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteGdiInterop::CreateFontFromLOGFONT': {
				// (this, const LOGFONTW *logFont, IDWriteFont **font)
				const pLogFont = readArg(cpu, 1);
				const ppFont = readArg(cpu, 2);
				if (ppFont === 0) {
					returnStdcall(cpu, 0x80004003 /* E_POINTER */, 3);
					return true;
				}
				const lf = this.readLogFontW(mem, pLogFont);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.font);
				this.dwriteFonts.set(addr, {
					addr,
					refCount: 1,
					logFont: lf.bytes,
					faceName: lf.faceName,
					weight: lf.weight,
					italic: lf.italic,
				});
				mem.writeU32(ppFont, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::ConvertFontToLOGFONT': {
				// (this, IDWriteFont *font, LOGFONTW *logFont, BOOL *isSystemFont)
				const fontAddr = readArg(cpu, 1);
				const pLogFont = readArg(cpu, 2);
				const pIsSystem = readArg(cpu, 3);
				const font = this.dwriteFonts.get(fontAddr);
				const lf = font ? font.logFont : this.readLogFontW(mem, 0).bytes;
				if (pLogFont !== 0) mem.writeBytes(pLogFont, lf);
				if (pIsSystem !== 0) mem.writeU32(pIsSystem, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDWriteGdiInterop::ConvertFontFaceToLOGFONT': {
				// (this, IDWriteFontFace *font, LOGFONTW *logFont)
				const faceAddr = readArg(cpu, 1);
				const pLogFont = readArg(cpu, 2);
				const face = this.dwriteFontFaces.get(faceAddr);
				const lf = face ? face.logFont : this.readLogFontW(mem, 0).bytes;
				if (pLogFont !== 0) mem.writeBytes(pLogFont, lf);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::CreateFontFaceFromHdc': {
				// (this, HDC hdc, IDWriteFontFace **fontFace)
				const ppFace = readArg(cpu, 2);
				if (ppFace === 0) {
					returnStdcall(cpu, 0x80004003 /* E_POINTER */, 3);
					return true;
				}
				const lf = this.readLogFontW(mem, 0);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.fontFace);
				this.dwriteFontFaces.set(addr, {
					addr,
					refCount: 1,
					logFont: lf.bytes,
					faceName: lf.faceName,
					weight: lf.weight,
					italic: lf.italic,
				});
				mem.writeU32(ppFace, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteGdiInterop::CreateBitmapRenderTarget': {
				// (this, HDC hdc, UINT32 width, UINT32 height, IDWriteBitmapRenderTarget **renderTarget)
				const hdc = readArg(cpu, 1) >>> 0;
				const width = Math.max(0, Math.min(8192, readArg(cpu, 2) >>> 0));
				const height = Math.max(0, Math.min(8192, readArg(cpu, 3) >>> 0));
				const ppRt = readArg(cpu, 4);
				if (ppRt === 0) {
					returnStdcall(cpu, 0x80004003 /* E_POINTER */, 5);
					return true;
				}
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.bitmapRenderTarget);
				const memHdc = hdc !== 0 ? hdc : this.allocHandle();
				this.dwriteBitmapRenderTargets.set(addr, {
					addr,
					refCount: 1,
					hdc: memHdc,
					width,
					height,
					pixelsPerDip: 1.0,
					transform: new Float32Array([1, 0, 0, 1, 0, 0]),
					rgba: new Uint8Array(width * height * 4),
				});
				mem.writeU32(ppRt, addr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::DrawGlyphRun': {
				// (this, baselineOriginX, baselineOriginY, measuringMode, glyphRun, renderingParams, textColor, blackBoxRect)
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				const originX = bitsToF32(readArg(cpu, 1));
				const originY = bitsToF32(readArg(cpu, 2));
				const pRun = readArg(cpu, 4) >>> 0;
				const colorRef = readArg(cpu, 6) >>> 0;
				const pBlackBox = readArg(cpu, 7) >>> 0;
				const cr = colorRef & 0xff;
				const cg = (colorRef >>> 8) & 0xff;
				const cb = (colorRef >>> 16) & 0xff;

				let minX = rt ? rt.width : 0;
				let minY = rt ? rt.height : 0;
				let maxX = 0;
				let maxY = 0;

				if (
					rt &&
					rt.width > 0 &&
					rt.height > 0 &&
					rt.rgba.length >= rt.width * rt.height * 4 &&
					pRun !== 0 &&
					Number.isFinite(originX) &&
					Number.isFinite(originY)
				) {
					const rawEm = mem.readF32(pRun + 4);
					const emSize = Math.max(6, Math.min(128, Number.isFinite(rawEm) && rawEm > 0 ? rawEm : 12));
					const glyphCount = Math.min(512, mem.readU32(pRun + 8) >>> 0);
					const pIndices = mem.readU32(pRun + 12) >>> 0;
					const pAdvances = mem.readU32(pRun + 16) >>> 0;
					const cellW = Math.max(4, Math.round(emSize * 0.58));
					const cellH = Math.max(6, Math.round(emSize * 0.85));
					let penX = originX;
					for (let i = 0; i < glyphCount; i++) {
						const glyphId = pIndices !== 0 ? mem.readU16(pIndices + i * 2) : 0;
						const adv = pAdvances !== 0 ? mem.readF32(pAdvances + i * 4) : cellW;
						if (glyphId !== 0 && glyphId !== 0x20 && Number.isFinite(penX)) {
							const gx0 = Math.floor(penX);
							const gy0 = Math.floor(originY - cellH * 0.8);
							const stroke = Math.max(1, Math.round(emSize / 12));
							for (let py = 0; py < cellH; py++) {
								const dy = gy0 + py;
								if (dy < 0 || dy >= rt.height) continue;
								for (let px = 0; px < cellW - 1; px++) {
									const dx = gx0 + px;
									if (dx < 0 || dx >= rt.width) continue;
									const onBorder =
										px < stroke ||
										px >= cellW - 1 - stroke ||
										py < stroke ||
										py >= cellH - stroke ||
										((glyphId & 1) !== 0 && Math.abs(py - (cellH >> 1)) < stroke);
									if (!onBorder) continue;
									const idx = (dy * rt.width + dx) * 4;
									rt.rgba[idx] = cr;
									rt.rgba[idx + 1] = cg;
									rt.rgba[idx + 2] = cb;
									rt.rgba[idx + 3] = 255;
									if (dx < minX) minX = dx;
									if (dy < minY) minY = dy;
									if (dx + 1 > maxX) maxX = dx + 1;
									if (dy + 1 > maxY) maxY = dy + 1;
								}
							}
						}
						penX += Number.isFinite(adv) && adv > 0 ? adv : cellW;
					}
				}
				if (pBlackBox !== 0) {
					if (maxX > minX && maxY > minY) {
						mem.writeU32(pBlackBox, minX >>> 0);
						mem.writeU32(pBlackBox + 4, minY >>> 0);
						mem.writeU32(pBlackBox + 8, maxX >>> 0);
						mem.writeU32(pBlackBox + 12, maxY >>> 0);
					} else {
						mem.zero(pBlackBox, 16);
					}
				}
				returnStdcall(cpu, S_OK, 8);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetMemoryDC': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				returnStdcall(cpu, rt ? rt.hdc : 0, 1);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetPixelsPerDip': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				f32View[0] = rt ? rt.pixelsPerDip : 1.0;
				returnStdcall(cpu, u32View[0] >>> 0, 1);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::SetPixelsPerDip': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				const ppd = bitsToF32(readArg(cpu, 1));
				if (rt && ppd > 0) rt.pixelsPerDip = ppd;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetCurrentTransform': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				const pTx = readArg(cpu, 1);
				if (pTx !== 0) {
					const m = rt ? rt.transform : [1, 0, 0, 1, 0, 0];
					for (let i = 0; i < 6; i++) mem.writeF32(pTx + i * 4, m[i]);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::SetCurrentTransform': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				const pTx = readArg(cpu, 1);
				if (rt) {
					if (pTx !== 0) {
						for (let i = 0; i < 6; i++) rt.transform[i] = mem.readF32(pTx + i * 4);
					} else {
						rt.transform.set([1, 0, 0, 1, 0, 0]);
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::GetSize': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
				const pSize = readArg(cpu, 1);
				if (pSize !== 0) {
					mem.writeU32(pSize, rt ? rt.width : 0);
					mem.writeU32(pSize + 4, rt ? rt.height : 0);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteBitmapRenderTarget::Resize': {
				const rt = this.dwriteBitmapRenderTargets.get(readArg(cpu, 0));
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
				const font = this.dwriteFonts.get(readArg(cpu, 0));
				returnStdcall(cpu, font ? font.weight : 400, 1);
				return true;
			}
			case 'IDWriteFont::GetStretch': {
				returnStdcall(cpu, 5 /* DWRITE_FONT_STRETCH_NORMAL */, 1);
				return true;
			}
			case 'IDWriteFont::GetStyle': {
				const font = this.dwriteFonts.get(readArg(cpu, 0));
				returnStdcall(cpu, font?.italic ? 2 /* ITALIC */ : 0 /* NORMAL */, 1);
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
				const font = this.dwriteFonts.get(readArg(cpu, 0));
				const ppFace = readArg(cpu, 1);
				if (ppFace === 0) {
					returnStdcall(cpu, 0x80004003 /* E_POINTER */, 2);
					return true;
				}
				const lf = font
					? { bytes: new Uint8Array(font.logFont), faceName: font.faceName, weight: font.weight, italic: font.italic }
					: this.readLogFontW(mem, 0);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.fontFace);
				this.dwriteFontFaces.set(addr, {
					addr,
					refCount: 1,
					logFont: lf.bytes,
					faceName: lf.faceName,
					weight: lf.weight,
					italic: lf.italic,
				});
				mem.writeU32(ppFace, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteFontFace::GetType': {
				returnStdcall(cpu, 1 /* DWRITE_FONT_FACE_TYPE_TRUETYPE */, 1);
				return true;
			}
			case 'IDWriteFontFace::GetGlyphCount': {
				returnStdcall(cpu, 65535, 1);
				return true;
			}
			case 'IDWriteFontFace::GetMetrics':
			case 'IDWriteFont::GetMetrics': {
				// (this, DWRITE_FONT_METRICS *fontFaceMetrics) - 20 bytes
				const pMetrics = readArg(cpu, 1) >>> 0;
				if (pMetrics !== 0) {
					mem.writeU16(pMetrics, 2048); // designUnitsPerEm
					mem.writeU16(pMetrics + 2, 1854); // ascent
					mem.writeU16(pMetrics + 4, 434); // descent
					mem.writeU16(pMetrics + 6, 67); // lineGap
					mem.writeU16(pMetrics + 8, 1434); // capHeight
					mem.writeU16(pMetrics + 10, 1024); // xHeight
					mem.writeU16(pMetrics + 12, (-217) & 0xffff); // underlinePosition
					mem.writeU16(pMetrics + 14, 105); // underlineThickness
					mem.writeU16(pMetrics + 16, 530); // strikethroughPosition
					mem.writeU16(pMetrics + 18, 105); // strikethroughThickness
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'IDWriteFontFace::GetGdiCompatibleMetrics': {
				// (this, emSize, pixelsPerDip, transform, fontFaceMetrics)
				const pMetrics = readArg(cpu, 4) >>> 0;
				if (pMetrics !== 0) {
					mem.writeU16(pMetrics, 2048);
					mem.writeU16(pMetrics + 2, 1854);
					mem.writeU16(pMetrics + 4, 434);
					mem.writeU16(pMetrics + 6, 67);
					mem.writeU16(pMetrics + 8, 1434);
					mem.writeU16(pMetrics + 10, 1024);
					mem.writeU16(pMetrics + 12, (-217) & 0xffff);
					mem.writeU16(pMetrics + 14, 105);
					mem.writeU16(pMetrics + 16, 530);
					mem.writeU16(pMetrics + 18, 105);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDWriteFontFace::GetGlyphIndices': {
				// (this, codePoints, codePointCount, glyphIndices)
				const pCodePoints = readArg(cpu, 1) >>> 0;
				const count = Math.min(4096, readArg(cpu, 2) >>> 0);
				const pOut = readArg(cpu, 3) >>> 0;
				if (pCodePoints !== 0 && pOut !== 0) {
					for (let i = 0; i < count; i++) {
						const cp = mem.readU32(pCodePoints + i * 4) >>> 0;
						mem.writeU16(pOut + i * 2, cp & 0xffff);
					}
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDWriteFontFace::GetDesignGlyphMetrics': {
				// (this, glyphIndices, glyphCount, glyphMetrics, isSideways) - 28 bytes each
				const count = Math.min(4096, readArg(cpu, 2) >>> 0);
				const pOut = readArg(cpu, 3) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < count; i++) {
						const base = pOut + i * 28;
						mem.writeU32(base, 64); // leftSideBearing
						mem.writeU32(base + 4, 1228); // advanceWidth
						mem.writeU32(base + 8, 64); // rightSideBearing
						mem.writeU32(base + 12, 200); // topSideBearing
						mem.writeU32(base + 16, 2288); // advanceHeight
						mem.writeU32(base + 20, 200); // bottomSideBearing
						mem.writeU32(base + 24, 1854); // verticalOriginY
					}
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IDWriteFontFace::GetGdiCompatibleGlyphMetrics': {
				// (this, emSize, pixelsPerDip, transform, useGdiNatural, glyphIndices, glyphCount, glyphMetrics, isSideways)
				const count = Math.min(4096, readArg(cpu, 6) >>> 0);
				const pOut = readArg(cpu, 7) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < count; i++) {
						const base = pOut + i * 28;
						mem.writeU32(base, 64);
						mem.writeU32(base + 4, 1228);
						mem.writeU32(base + 8, 64);
						mem.writeU32(base + 12, 200);
						mem.writeU32(base + 16, 2288);
						mem.writeU32(base + 20, 200);
						mem.writeU32(base + 24, 1854);
					}
				}
				returnStdcall(cpu, S_OK, 9);
				return true;
			}
			case 'IDWriteFontCollection::GetFontFamily': {
				// (this, index, IDWriteFontFamily **fontFamily)
				const ppFamily = readArg(cpu, 2) >>> 0;
				if (ppFamily === 0) {
					returnStdcall(cpu, 0x80004003, 3);
					return true;
				}
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.fontFamily);
				this.dwriteFontFamilies.set(addr, { addr, refCount: 1, familyName: 'Segoe UI' });
				mem.writeU32(ppFamily, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFontFamily::AddRef': {
				const fam = this.dwriteFontFamilies.get(readArg(cpu, 0));
				returnStdcall(cpu, fam ? ++fam.refCount : 2, 1);
				return true;
			}
			case 'IDWriteFontFamily::Release': {
				const self = readArg(cpu, 0);
				const fam = this.dwriteFontFamilies.get(self);
				const rc = fam ? Math.max(0, --fam.refCount) : 0;
				if (rc === 0) this.dwriteFontFamilies.delete(self);
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDWriteFontFamily::GetFontCount': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDWriteFontFamily::GetFont':
			case 'IDWriteFontFamily::GetFirstMatchingFont': {
				// GetFont: (this, index, ppFont)
				// GetFirstMatchingFont: (this, weight, stretch, style, ppFont)
				const isFirst = fn === 'IDWriteFontFamily::GetFirstMatchingFont';
				const ppFont = readArg(cpu, isFirst ? 4 : 2) >>> 0;
				if (ppFont === 0) {
					returnStdcall(cpu, 0x80004003, isFirst ? 5 : 3);
					return true;
				}
				const weight = isFirst ? (readArg(cpu, 1) || 400) : 400;
				const italic = isFirst ? readArg(cpu, 3) !== 0 : false;
				const lf = this.readLogFontW(mem, 0);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.font);
				this.dwriteFonts.set(addr, {
					addr,
					refCount: 1,
					logFont: lf.bytes,
					faceName: lf.faceName,
					weight,
					italic,
				});
				mem.writeU32(ppFont, addr);
				returnStdcall(cpu, S_OK, isFirst ? 5 : 3);
				return true;
			}
			case 'IDWriteFontFace::ReleaseFontTable': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDWriteFactory::GetSystemFontCollection': {
				// (this, IDWriteFontCollection **fontCollection, BOOL checkForUpdates)
				const ppCollection = readArg(cpu, 1);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.fontCollection);
				this.dwriteFontCollections.set(addr, { addr, refCount: 1 });
				if (ppCollection !== 0) mem.writeU32(ppCollection, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFontCollection::GetFontFamilyCount': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDWriteFontCollection::FindFamilyName': {
				const pIndex = readArg(cpu, 2);
				const pExists = readArg(cpu, 3);
				if (pIndex !== 0) mem.writeU32(pIndex, 0);
				if (pExists !== 0) mem.writeU32(pExists, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 4. dwmapi.dll
	// =========================================================================
	private dispatchDwmapi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DwmIsCompositionEnabled': {
				const pfEnabled = readArg(cpu, 0);
				if (pfEnabled !== 0) mem.writeU32(pfEnabled, 1);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'DwmExtendFrameIntoClientArea': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'DwmFlush': {
				returnStdcall(cpu, S_OK, 0);
				return true;
			}
			case 'DwmSetWindowAttribute': {
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DwmGetWindowAttribute': {
				const pvAttr = readArg(cpu, 2);
				const cbAttr = readArg(cpu, 3) >>> 0;
				if (pvAttr !== 0 && cbAttr > 0 && cbAttr <= 4096) {
					mem.zero(pvAttr, cbAttr);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DwmGetCompositionTimingInfo': {
				const pTimingInfo = readArg(cpu, 1);
				if (pTimingInfo !== 0) {
					const cbSize = mem.readU32(pTimingInfo);
					const total = cbSize >= 24 && cbSize <= 512 ? cbSize : 292;
					if (total > 4) mem.zero(pTimingInfo + 4, total - 4);
					mem.writeU32(pTimingInfo + 4, 60); // rateRefresh.uiNumerator
					mem.writeU32(pTimingInfo + 8, 1); // rateRefresh.uiDenominator
					if (total >= 24) {
						mem.writeU32(pTimingInfo + 16, 60); // rateCompose.uiNumerator
						mem.writeU32(pTimingInfo + 20, 1); // rateCompose.uiDenominator
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 5. shcore.dll
	// =========================================================================
	private dispatchShcore(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'SetProcessDpiAwareness': {
				this.processDpiAwareness = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'GetProcessDpiAwareness': {
				const pValue = readArg(cpu, 1);
				if (pValue !== 0) mem.writeU32(pValue, this.processDpiAwareness);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetDpiForMonitor': {
				// (hmonitor, dpiType, dpiX, dpiY)
				const pDpiX = readArg(cpu, 2);
				const pDpiY = readArg(cpu, 3);
				if (pDpiX !== 0) mem.writeU32(pDpiX, 96);
				if (pDpiY !== 0) mem.writeU32(pDpiY, 96);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'GetScaleFactorForMonitor': {
				const pScale = readArg(cpu, 1);
				if (pScale !== 0) mem.writeU32(pScale, 100);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 6. vulkan-1.dll
	// =========================================================================
	private dispatchVulkan(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'vkGetInstanceProcAddr': {
				// (VkInstance instance, const char* pName)
				const pName = readArg(cpu, 1);
				if (pName === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const procName = mem.readCString(pName, 256);
				const entry = this.imports.register('vulkan-1.dll', procName);
				returnStdcall(cpu, entry.thunkAddr, 2);
				return true;
			}
			case 'vkCreateInstance': {
				// (pCreateInfo, pAllocator, pInstance)
				const pInstance = readArg(cpu, 2);
				const handle = this.allocHandle();
				this.vkInstances.add(handle);
				if (pInstance !== 0) mem.writeU32(pInstance, handle);
				returnStdcall(cpu, VK_SUCCESS, 3);
				return true;
			}
			case 'vkDestroyInstance': {
				const instance = readArg(cpu, 0) >>> 0;
				this.vkInstances.delete(instance);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'vkEnumeratePhysicalDevices': {
				// (instance, pPhysicalDeviceCount, pPhysicalDevices)
				const pCount = readArg(cpu, 1);
				const pDevices = readArg(cpu, 2);
				if (pCount === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				if (pDevices === 0) {
					mem.writeU32(pCount, 1);
					returnStdcall(cpu, VK_SUCCESS, 3);
					return true;
				}
				const capacity = mem.readU32(pCount);
				if (capacity < 1) {
					mem.writeU32(pCount, 0);
					returnStdcall(cpu, VK_INCOMPLETE, 3);
					return true;
				}
				mem.writeU32(pDevices, this.vkPhysicalDevice);
				mem.writeU32(pCount, 1);
				returnStdcall(cpu, VK_SUCCESS, 3);
				return true;
			}
			case 'vkGetPhysicalDeviceProperties': {
				// (physicalDevice, pProperties)
				const pProps = readArg(cpu, 1);
				if (pProps !== 0) {
					mem.zero(pProps, 824);
					mem.writeU32(pProps + 0, VK_API_VERSION_1_3);
					mem.writeU32(pProps + 4, 1); // driverVersion
					mem.writeU32(pProps + 8, 0x1414); // vendorID
					mem.writeU32(pProps + 12, 0x0001); // deviceID
					mem.writeU32(pProps + 16, VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU);
					mem.writeCString(pProps + 20, 'vibeOS WebGPU Vulkan 1.3 Bridge', 256);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'vkCreateDevice': {
				// (physicalDevice, pCreateInfo, pAllocator, pDevice)
				const pDevice = readArg(cpu, 3);
				const handle = this.allocHandle();
				this.vkDevices.add(handle);
				if (pDevice !== 0) mem.writeU32(pDevice, handle);
				returnStdcall(cpu, VK_SUCCESS, 4);
				return true;
			}
			case 'vkDestroyDevice': {
				const device = readArg(cpu, 0) >>> 0;
				this.vkDevices.delete(device);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			default:
				return false;
		}
	}
}
