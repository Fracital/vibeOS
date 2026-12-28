// Real WebGL2RenderingContext backend for libEGL.dll + libGLESv2.dll.
//
// In browser environments where OffscreenCanvas or HTMLCanvasElement provides a
// genuine WebGL2RenderingContext (ANGLE + GPU or native browser SwiftShader),
// this backend forwards guest OpenGL ES 2.0 / 3.0 calls directly to WebGL2,
// compiling real GLSL ES shaders (such as Qt5 Quick ShaderEffect /
// QtGraphicalEffects DropShadow, OpacityMask, and GaussianBlur) and rasterizing
// at native host speed instead of emulated x86-32 software rendering.
//
// In headless Node (where no WebGL2RenderingContext exists), isWebGL2Available()
// returns false so LoadLibrary("libEGL") truthfully returns ERROR_MOD_NOT_FOUND.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

type ReadArgFn = (cpu: X86Cpu, index: number) => number;
type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

const GL_ARRAY_BUFFER = 0x8892;
const GL_ELEMENT_ARRAY_BUFFER = 0x8893;
const GL_FRAMEBUFFER = 0x8d40;
const GL_READ_FRAMEBUFFER = 0x8ca8;
const GL_DRAW_FRAMEBUFFER = 0x8ca9;
const GL_RENDERBUFFER = 0x8d41;
const GL_TEXTURE0 = 0x84c0;
const GL_VENDOR = 0x1f00;
const GL_RENDERER = 0x1f01;
const GL_VERSION = 0x1f02;
const GL_EXTENSIONS = 0x1f03;
const GL_SHADING_LANGUAGE_VERSION = 0x8b8c;
const GL_BGRA_EXT = 0x80e1;
const GL_RGBA = 0x1908;
const GL_RGB = 0x1907;
const GL_ALPHA = 0x1906;
const GL_LUMINANCE = 0x1909;
const GL_LUMINANCE_ALPHA = 0x190a;
const GL_RED = 0x1903;
const GL_RG = 0x8227;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_BYTE = 0x1400;
const GL_SHORT = 0x1402;
const GL_UNSIGNED_SHORT = 0x1403;
const GL_INT = 0x1404;
const GL_UNSIGNED_INT = 0x1405;
const GL_FLOAT = 0x1406;
const GL_UNSIGNED_SHORT_5_6_5 = 0x8363;
const GL_UNSIGNED_SHORT_4_4_4_4 = 0x8033;
const GL_UNSIGNED_SHORT_5_5_5_1 = 0x8034;
const GL_UNPACK_ROW_LENGTH = 0x0cf2;
const GL_UNPACK_SKIP_ROWS = 0x0cf3;
const GL_UNPACK_SKIP_PIXELS = 0x0cf4;
const GL_UNPACK_ALIGNMENT = 0x0cf5;
const GL_PACK_ROW_LENGTH = 0x0d02;
const GL_PACK_SKIP_ROWS = 0x0d03;
const GL_PACK_SKIP_PIXELS = 0x0d04;
const GL_PACK_ALIGNMENT = 0x0d05;
const GL_UNPACK_SKIP_IMAGES = 0x806d;
const GL_UNPACK_IMAGE_HEIGHT = 0x806e;
const GL_UNPACK_FLIP_Y_WEBGL = 0x9240;
const GL_UNPACK_PREMULTIPLY_ALPHA_WEBGL = 0x9241;
const GL_UNPACK_COLORSPACE_CONVERSION_WEBGL = 0x9243;

function isValidPixelAlignment(value: number): boolean {
	return value === 1 || value === 2 || value === 4 || value === 8;
}
const GL_INFO_LOG_LENGTH = 0x8b84;
const GL_SHADER_SOURCE_LENGTH = 0x8b88;
const GL_COMPILE_STATUS = 0x8b81;
const GL_LINK_STATUS = 0x8b82;
const GL_VALIDATE_STATUS = 0x8b83;
const GL_DELETE_STATUS = 0x8b80;
const GL_SHADER_TYPE = 0x8b4f;
const GL_ATTACHED_SHADERS = 0x8b85;
const GL_ACTIVE_UNIFORMS = 0x8b86;
const GL_ACTIVE_UNIFORM_MAX_LENGTH = 0x8b87;
const GL_ACTIVE_ATTRIBUTES = 0x8b89;
const GL_ACTIVE_ATTRIBUTE_MAX_LENGTH = 0x8b8a;
const GL_TEXTURE_2D = 0x0de1;
const GL_SAMPLER_2D = 0x8b5e;
const GL_TEXTURE_MIN_FILTER = 0x2801;
const GL_TEXTURE_MAG_FILTER = 0x2800;
const GL_TEXTURE_WRAP_S = 0x2802;
const GL_TEXTURE_WRAP_T = 0x2803;
const GL_LINEAR = 0x2601;
const GL_CLAMP_TO_EDGE = 0x812f;

const f32ViewBuf = new ArrayBuffer(4);
const f32ViewU32 = new Uint32Array(f32ViewBuf);
const f32ViewF32 = new Float32Array(f32ViewBuf);
const sharedTextDecoder = new TextDecoder();
const sharedTextEncoder = new TextEncoder();

function bitsToF32(bits: number): number {
	f32ViewU32[0] = bits >>> 0;
	return f32ViewF32[0];
}

function f32ToBits(val: number): number {
	f32ViewF32[0] = val;
	return f32ViewU32[0] >>> 0;
}

function glTypeByteSize(type: number): number {
	switch (type) {
		case GL_BYTE:
		case GL_UNSIGNED_BYTE:
			return 1;
		case GL_SHORT:
		case GL_UNSIGNED_SHORT:
			return 2;
		case GL_INT:
		case GL_UNSIGNED_INT:
		case GL_FLOAT:
		default:
			return 4;
	}
}

let cachedWebGL2Support: boolean | null = null;

export function isWebGL2Available(): boolean {
	if (cachedWebGL2Support !== null) return cachedWebGL2Support;
	try {
		if (typeof OffscreenCanvas !== 'undefined') {
			const c = new OffscreenCanvas(1, 1);
			const gl = c.getContext('webgl2');
			cachedWebGL2Support = gl !== null;
			return cachedWebGL2Support;
		}
		if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
			const c = document.createElement('canvas');
			c.width = 1;
			c.height = 1;
			const gl = c.getContext('webgl2');
			cachedWebGL2Support = gl !== null;
			return cachedWebGL2Support;
		}
	} catch {
		// fall through
	}
	cachedWebGL2Support = false;
	return false;
}

interface ClientVertexAttribState {
	enabled: boolean;
	size: number;
	type: number;
	normalized: boolean;
	stride: number;
	pointer: number;
	bufferId: number;
	divisor: number;
}

interface ProgramUniformMap {
	byId: Map<number, WebGLUniformLocation>;
	byName: Map<string, number>;
	nextLoc: number;
}

interface ProgramSamplerLoc {
	locId: number | null;
	loc: WebGLUniformLocation;
}

interface AttribPointerCacheEntry {
	size: number;
	type: number;
	normalized: boolean;
	stride: number;
	pointer: number;
	bufferId: number;
}

interface FeedbackScratchEntry {
	tex: WebGLTexture;
	fbId: number;
	texId: number;
	width: number;
	height: number;
	format: number;
}

export interface WebGL2EglBackendStats {
	active: boolean;
	shaderCompileCount: number;
	shaderCompileErrors: string[];
	drawCount: number;
	lastGlError: number;
	contextCreateCount: number;
	contextLostCount: number;
	swapBuffersCount: number;
}

export interface WebGL2ShadowUniformValue {
	kind: '1i' | '2i' | '3i' | '4i' | '1f' | '2f' | '3f' | '4f' | '1iv' | '2iv' | '3iv' | '4iv' | '1fv' | '2fv' | '3fv' | '4fv' | 'm2' | 'm3' | 'm4';
	values: number[];
	transpose?: boolean;
}

export interface WebGL2EglSnapshotState {
	width: number;
	height: number;
	nextId: number;
	shaders: Array<{ id: number; type: number; source: string; compiled: boolean; live: boolean }>;
	programs: Array<{
		id: number;
		attachedShaders: number[];
		attribBindings: Array<[number, string]>;
		linked: boolean;
		uniformNames: Array<[number, string]>;
		nextLoc: number;
		uniform1i: Array<[number, number]>;
		uniformValues?: Array<[number, WebGL2ShadowUniformValue]>;
	}>;
	buffers: Array<{ id: number; usage: number; dataB64: string; elementBound?: boolean }>;
	textures: Array<{
		id: number;
		internalformat: number;
		format: number;
		type: number;
		width: number;
		height: number;
		pixelsB64: string | null;
		params: Array<[number, number]>;
	}>;
	renderbuffers: Array<{ id: number; internalformat: number; width: number; height: number }>;
	framebuffers: Array<{
		id: number;
		texAttachments: Array<[number, number]>;
		rbAttachments: Array<[number, number]>;
	}>;
	currentProgramId: number;
	boundArrayBufferId: number;
	boundElementArrayBufferId: number;
	boundFramebufferId: number;
	boundReadFramebufferId: number;
	boundRenderbufferId: number;
	activeTextureUnit: number;
	boundTexture2DByUnit: Array<[number, number]>;
	unpackAlignment: number;
	packAlignment: number;
	attribs: Array<[number, ClientVertexAttribState]>;
	viewport: [number, number, number, number] | null;
	scissor: [number, number, number, number] | null;
	clearColor: [number, number, number, number] | null;
	enabledCaps: number[];
	blendFunc: [number, number, number, number] | null;
	blendEquation: [number, number] | null;
	blendColor?: [number, number, number, number] | null;
}

function u8ToB64(bytes: Uint8Array): string {
	let binary = '';
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		binary += String.fromCharCode(...bytes.subarray(i, i + step));
	}
	return btoa(binary);
}

function b64ToU8(b64: string): Uint8Array {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function glPixelByteSize(format: number, type: number): number {
	let comps = 4;
	if (format === GL_ALPHA || format === GL_LUMINANCE || format === GL_RED) comps = 1;
	else if (format === GL_LUMINANCE_ALPHA || format === GL_RG) comps = 2;
	else if (format === GL_RGB) comps = 3;
	if (type === GL_UNSIGNED_SHORT_5_6_5 || type === GL_UNSIGNED_SHORT_4_4_4_4 || type === GL_UNSIGNED_SHORT_5_5_5_1) return 2;
	if (type === GL_FLOAT) return comps * 4;
	if (type === GL_UNSIGNED_SHORT || type === GL_SHORT) return comps * 2;
	return comps;
}

export class WebGL2EglBackend {
	private canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private width = 1;
	private height = 1;
	private nextId = 1;

	private readonly shaders = new Map<number, WebGLShader>();
	private readonly shaderSources = new Map<number, string>();
	private readonly shaderTypes = new Map<number, number>();
	private readonly shaderCompiled = new Set<number>();
	private readonly programs = new Map<number, WebGLProgram>();
	private readonly programUniforms = new Map<number, ProgramUniformMap>();
	private readonly programSamplerLocs = new Map<number, ProgramSamplerLoc[]>();
	private readonly programAttachedShaders = new Map<number, number[]>();
	private readonly programAttribBindings = new Map<number, Array<[number, string]>>();
	private readonly programLinked = new Set<number>();
	private readonly programUniform1i = new Map<number, Map<number, number>>();
	private readonly programUniformValues = new Map<number, Map<number, WebGL2ShadowUniformValue>>();
	private readonly buffers = new Map<number, WebGLBuffer>();
	private readonly elementBuffers = new Map<number, WebGLBuffer>();
	private readonly bufferShadows = new Map<number, { data: Uint8Array; usage: number }>();
	private readonly textures = new Map<number, WebGLTexture>();
	private readonly texMeta = new Map<number, { width: number; height: number; internalformat: number }>();
	private readonly texPixels = new Map<
		number,
		{ internalformat: number; format: number; type: number; width: number; height: number; pixels: Uint8Array | null }
	>();
	private readonly texParams = new Map<number, Map<number, number>>();
	private readonly feedbackScratchTexByKey = new Map<string, FeedbackScratchEntry>();
	private _loggedFeedbackCount = 0;
	private readonly framebuffers = new Map<number, WebGLFramebuffer>();
	private readonly fbAttachments = new Map<number, Map<number, number>>();
	private readonly fbRenderbufferAttachments = new Map<number, Map<number, number>>();
	private readonly renderbuffers = new Map<number, WebGLRenderbuffer>();
	private readonly renderbufferMeta = new Map<number, { internalformat: number; width: number; height: number }>();
	private viewportState: [number, number, number, number] | null = null;
	private scissorState: [number, number, number, number] | null = null;
	private clearColorState: [number, number, number, number] | null = null;
	private readonly enabledCaps = new Set<number>();
	private readonly glKnownCapState = new Map<number, boolean>();
	private blendFuncState: [number, number, number, number] | null = null;
	private blendEquationState: [number, number] | null = null;
	private blendColorState: [number, number, number, number] | null = null;
	private colorMaskState: [boolean, boolean, boolean, boolean] | null = null;
	private depthFuncState: number | null = null;
	private depthMaskState: boolean | null = null;
	private cullFaceState: number | null = null;
	private frontFaceState: number | null = null;
	private readonly vaos = new Map<number, WebGLVertexArrayObject>();
	private readonly scratchVbos = new Map<number, WebGLBuffer>();
	private readonly scratchVboCapacities = new Map<number, number>();
	private scratchIbo: WebGLBuffer | null = null;
	private scratchIboCapacity = 0;

	private currentProgramId = 0;
	private glBoundProgramId: number | null = null;
	private boundArrayBufferId = 0;
	private boundElementArrayBufferId = 0;
	private glBoundArrayBuffer: WebGLBuffer | null | undefined = undefined;
	private glBoundElementArrayBuffer: WebGLBuffer | null | undefined = undefined;
	private boundFramebufferId = 0;
	private boundReadFramebufferId = 0;
	private glBoundDrawFramebufferId: number | null = null;
	private glBoundReadFramebufferId: number | null = null;
	private boundRenderbufferId = 0;
	private glBoundRenderbufferId: number | null = null;
	private boundVaoId = 0;
	private glBoundVaoId: number | null = null;
	private activeTextureUnit = 0;
	private glActiveTextureUnit: number | null = null;
	private readonly boundTexture2DByUnit = new Map<number, number>();
	private readonly glBoundTexture2DByUnit = new Map<number, WebGLTexture | null>();
	private unpackAlignment = 4;
	private unpackRowLength = 0;
	private unpackSkipRows = 0;
	private unpackSkipPixels = 0;
	private packAlignment = 4;
	private readonly attribs = new Map<number, ClientVertexAttribState>();
	private readonly glAttribPointerState = new Map<number, AttribPointerCacheEntry>();
	private readonly stringCache = new Map<string, number>();
	private readonly scratchF32Pool = new Map<number, Float32Array>();
	private readonly scratchI32Pool = new Map<number, Int32Array>();

	private readbackRaw: Uint8Array | null = null;
	private readbackFlipped: Uint8Array | null = null;
	private readbackRawU32: Uint32Array | null = null;
	private readbackFlippedU32: Uint32Array | null = null;
	private drawCount = 0;
	private _shaderCompileCount = 0;
	private readonly _shaderCompileErrors: string[] = [];
	private _lastGlError = 0;
	private _lastGlFn = '';
	private readonly _recentGlCalls: string[] = [];
	private _loggedGlErrCount = 0;
	private _contextCreateCount = 0;
	private _contextLostCount = 0;
	private _swapBuffersCount = 0;

	constructor(width = 640, height = 480, injectedGl?: WebGL2RenderingContext) {
		this.width = Math.max(1, Math.trunc(width));
		this.height = Math.max(1, Math.trunc(height));
		if (injectedGl) {
			this.gl = injectedGl;
			this._contextCreateCount++;
		} else {
			this.initContext(this.width, this.height);
		}
	}

	private attachContextLostListener(canvas: OffscreenCanvas | HTMLCanvasElement): void {
		if (typeof canvas.addEventListener === 'function') {
			canvas.addEventListener('webglcontextlost', () => {
				this._contextLostCount++;
			});
		}
	}

	private initContext(w: number, h: number): void {
		const attrs: WebGLContextAttributes = {
			alpha: true,
			depth: true,
			stencil: true,
			antialias: false,
			premultipliedAlpha: false,
			preserveDrawingBuffer: true,
			powerPreference: 'high-performance',
		};
		if (typeof OffscreenCanvas !== 'undefined') {
			const c = new OffscreenCanvas(w, h);
			const gl = c.getContext('webgl2', attrs);
			if (gl) {
				this.canvas = c;
				this.gl = gl;
				this._contextCreateCount++;
				this.attachContextLostListener(c);
				return;
			}
		}
		if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
			const c = document.createElement('canvas');
			c.width = w;
			c.height = h;
			const gl = c.getContext('webgl2', attrs);
			if (gl) {
				this.canvas = c;
				this.gl = gl;
				this._contextCreateCount++;
				this.attachContextLostListener(c);
			}
		}
	}

	get isReady(): boolean {
		return this.gl !== null;
	}

	get hasGlObjects(): boolean {
		return (
			this.shaders.size > 0 ||
			this.programs.size > 0 ||
			this.buffers.size > 0 ||
			this.textures.size > 0 ||
			this.framebuffers.size > 0 ||
			this.renderbuffers.size > 0 ||
			this.vaos.size > 0
		);
	}

	get totalDraws(): number {
		return this.drawCount;
	}

	get shaderCompileCount(): number {
		return this._shaderCompileCount;
	}

	get shaderCompileErrors(): string[] {
		return [...this._shaderCompileErrors];
	}

	get lastGlError(): number {
		return this._lastGlError;
	}

	get contextCreateCount(): number {
		return this._contextCreateCount;
	}

	get contextLostCount(): number {
		return this._contextLostCount;
	}

	get swapBuffersCount(): number {
		return this._swapBuffersCount;
	}

	getStats(): WebGL2EglBackendStats {
		return {
			active: this.gl !== null,
			shaderCompileCount: this._shaderCompileCount,
			shaderCompileErrors: [...this._shaderCompileErrors],
			drawCount: this.drawCount,
			lastGlError: this._lastGlError,
			contextCreateCount: this._contextCreateCount,
			contextLostCount: this._contextLostCount,
			swapBuffersCount: this._swapBuffersCount,
		};
	}

	exportGlState(): WebGL2EglSnapshotState {
		const referencedShaders = new Set<number>();
		for (const sids of this.programAttachedShaders.values()) {
			for (const sid of sids) referencedShaders.add(sid);
		}
		const shaderIds = new Set<number>([...this.shaders.keys(), ...referencedShaders]);
		const shaders: WebGL2EglSnapshotState['shaders'] = [];
		for (const id of shaderIds) {
			const type = this.shaderTypes.get(id);
			if (type === undefined) continue;
			shaders.push({
				id,
				type,
				source: this.shaderSources.get(id) ?? '',
				compiled: this.shaderCompiled.has(id),
				live: this.shaders.has(id),
			});
		}

		const programs: WebGL2EglSnapshotState['programs'] = [];
		for (const id of this.programs.keys()) {
			const umap = this.programUniforms.get(id);
			const uniformNames: Array<[number, string]> = [];
			if (umap) {
				for (const [name, locId] of umap.byName.entries()) {
					uniformNames.push([locId, name]);
				}
			}
			const u1i = this.programUniform1i.get(id);
			const uvals = this.programUniformValues.get(id);
			programs.push({
				id,
				attachedShaders: [...(this.programAttachedShaders.get(id) ?? [])],
				attribBindings: [...(this.programAttribBindings.get(id) ?? [])],
				linked: this.programLinked.has(id),
				uniformNames,
				nextLoc: umap?.nextLoc ?? 1,
				uniform1i: u1i ? Array.from(u1i.entries()) : [],
				...(uvals && uvals.size > 0
					? { uniformValues: Array.from(uvals.entries(), ([k, v]) => [k, { ...v, values: [...v.values] }]) }
					: {}),
			});
		}

		const buffers: WebGL2EglSnapshotState['buffers'] = [];
		for (const id of this.buffers.keys()) {
			const sh = this.bufferShadows.get(id);
			buffers.push({
				id,
				usage: sh?.usage ?? 0x88e4 /* GL_STATIC_DRAW */,
				dataB64: sh && sh.data.byteLength > 0 ? u8ToB64(sh.data) : '',
				...(this.elementBuffers.has(id) ? { elementBound: true } : {}),
			});
		}

		const textures: WebGL2EglSnapshotState['textures'] = [];
		const gl = this.gl;
		const canReadGpuTex = Boolean(
			gl &&
				typeof gl.createFramebuffer === 'function' &&
				typeof gl.bindFramebuffer === 'function' &&
				typeof gl.framebufferTexture2D === 'function' &&
				typeof gl.checkFramebufferStatus === 'function' &&
				typeof gl.readPixels === 'function' &&
				typeof gl.deleteFramebuffer === 'function',
		);
		const readFb = canReadGpuTex && gl ? gl.createFramebuffer() : null;
		if (readFb && gl) {
			gl.bindFramebuffer(GL_READ_FRAMEBUFFER, readFb);
			if (typeof gl.pixelStorei === 'function') gl.pixelStorei(GL_PACK_ALIGNMENT, 4);
		}
		try {
			for (const [id, texObj] of this.textures.entries()) {
				const px = this.texPixels.get(id);
				const meta = this.texMeta.get(id);
				const params = this.texParams.get(id);
				const internalformat = px?.internalformat ?? meta?.internalformat ?? GL_RGBA;
				const format = px?.format ?? GL_RGBA;
				const type = px?.type ?? GL_UNSIGNED_BYTE;
				const width = px?.width ?? meta?.width ?? 0;
				const height = px?.height ?? meta?.height ?? 0;
				let pixelsB64: string | null = px?.pixels ? u8ToB64(px.pixels) : null;
				if (
					readFb &&
					gl &&
					format === GL_RGBA &&
					type === GL_UNSIGNED_BYTE &&
					width > 0 &&
					height > 0 &&
					width * height <= 2_097_152
				) {
					try {
						gl.framebufferTexture2D(GL_READ_FRAMEBUFFER, 0x8ce0 /* GL_COLOR_ATTACHMENT0 */, GL_TEXTURE_2D, texObj, 0);
						if (gl.checkFramebufferStatus(GL_READ_FRAMEBUFFER) === 0x8cd5 /* GL_FRAMEBUFFER_COMPLETE */) {
							const gpuBuf = new Uint8Array(width * height * 4);
							gl.readPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, gpuBuf);
							let nonZero = false;
							for (let i = 0; i < gpuBuf.length; i++) {
								if (gpuBuf[i] !== 0) {
									nonZero = true;
									break;
								}
							}
							if (nonZero) pixelsB64 = u8ToB64(gpuBuf);
						}
					} catch {
						// Keep shadow pixels fallback if GPU readback fails for this texture.
					} finally {
						try {
							gl.framebufferTexture2D(GL_READ_FRAMEBUFFER, 0x8ce0 /* GL_COLOR_ATTACHMENT0 */, GL_TEXTURE_2D, null, 0);
						} catch {
							// Ignore detach error on teardown.
						}
					}
				}
				textures.push({
					id,
					internalformat,
					format,
					type,
					width,
					height,
					pixelsB64,
					params: params ? Array.from(params.entries()) : [],
				});
			}
		} finally {
			if (readFb && gl) {
				try {
					const restoreReadFb = this.framebuffers.get(this.boundReadFramebufferId || this.boundFramebufferId) ?? null;
					gl.bindFramebuffer(GL_READ_FRAMEBUFFER, restoreReadFb);
					if (typeof gl.pixelStorei === 'function') gl.pixelStorei(GL_PACK_ALIGNMENT, this.packAlignment);
				} catch {
					// Ignore restore errors.
				}
				try {
					gl.deleteFramebuffer(readFb);
				} catch {
					// Ignore delete errors.
				}
			}
		}

		const renderbuffers: WebGL2EglSnapshotState['renderbuffers'] = [];
		for (const id of this.renderbuffers.keys()) {
			const meta = this.renderbufferMeta.get(id);
			renderbuffers.push({
				id,
				internalformat: meta?.internalformat ?? 0x8058 /* GL_RGBA8 */,
				width: meta?.width ?? 0,
				height: meta?.height ?? 0,
			});
		}

		const framebuffers: WebGL2EglSnapshotState['framebuffers'] = [];
		for (const id of this.framebuffers.keys()) {
			const ta = this.fbAttachments.get(id);
			const ra = this.fbRenderbufferAttachments.get(id);
			framebuffers.push({
				id,
				texAttachments: ta ? Array.from(ta.entries()) : [],
				rbAttachments: ra ? Array.from(ra.entries()) : [],
			});
		}

		return {
			width: this.width,
			height: this.height,
			nextId: this.nextId,
			shaders,
			programs,
			buffers,
			textures,
			renderbuffers,
			framebuffers,
			currentProgramId: this.currentProgramId,
			boundArrayBufferId: this.boundArrayBufferId,
			boundElementArrayBufferId: this.boundElementArrayBufferId,
			boundFramebufferId: this.boundFramebufferId,
			boundReadFramebufferId: this.boundReadFramebufferId,
			boundRenderbufferId: this.boundRenderbufferId,
			activeTextureUnit: this.activeTextureUnit,
			boundTexture2DByUnit: Array.from(this.boundTexture2DByUnit.entries()),
			unpackAlignment: this.unpackAlignment,
			packAlignment: this.packAlignment,
			attribs: Array.from(this.attribs.entries(), ([k, v]) => [k, { ...v }]),
			viewport: this.viewportState ? [...this.viewportState] : null,
			scissor: this.scissorState ? [...this.scissorState] : null,
			clearColor: this.clearColorState ? [...this.clearColorState] : null,
			enabledCaps: Array.from(this.enabledCaps),
			blendFunc: this.blendFuncState ? [...this.blendFuncState] : null,
			blendEquation: this.blendEquationState ? [...this.blendEquationState] : null,
			blendColor: this.blendColorState ? [...this.blendColorState] : null,
		};
	}

	importGlState(state: WebGL2EglSnapshotState): void {
		const gl = this.gl;
		if (!gl) return;
		this.resize(state.width, state.height);
		this.nextId = Math.max(1, state.nextId | 0);

		this.shaders.clear();
		this.shaderSources.clear();
		this.shaderTypes.clear();
		this.shaderCompiled.clear();
		this.programs.clear();
		this.programUniforms.clear();
		this.programSamplerLocs.clear();
		this.programAttachedShaders.clear();
		this.programAttribBindings.clear();
		this.programLinked.clear();
		this.programUniform1i.clear();
		this.programUniformValues.clear();
		this.buffers.clear();
		this.elementBuffers.clear();
		this.bufferShadows.clear();
		this.textures.clear();
		this.texMeta.clear();
		this.texPixels.clear();
		this.texParams.clear();
		this.feedbackScratchTexByKey.clear();
		this.framebuffers.clear();
		this.fbAttachments.clear();
		this.fbRenderbufferAttachments.clear();
		this.renderbuffers.clear();
		this.renderbufferMeta.clear();
		this.glKnownCapState.clear();
		this.glBoundProgramId = null;
		this.glBoundArrayBuffer = undefined;
		this.glBoundElementArrayBuffer = undefined;
		this.glBoundDrawFramebufferId = null;
		this.glBoundReadFramebufferId = null;
		this.glBoundRenderbufferId = null;
		this.glBoundVaoId = null;
		this.glActiveTextureUnit = null;
		this.glBoundTexture2DByUnit.clear();
		this.glAttribPointerState.clear();
		this.colorMaskState = null;
		this.depthFuncState = null;
		this.depthMaskState = null;
		this.cullFaceState = null;
		this.frontFaceState = null;
		this.scratchVboCapacities.clear();
		this.scratchIboCapacity = 0;

		// 1. Shaders (keep retired shaders temporarily so programs can link).
		const allShaders = new Map<number, WebGLShader>();
		const tempShaderIds: number[] = [];
		for (const s of state.shaders) {
			const shader = gl.createShader(s.type);
			if (!shader) continue;
			allShaders.set(s.id, shader);
			this.shaderTypes.set(s.id, s.type);
			this.shaderSources.set(s.id, s.source);
			if (s.source) gl.shaderSource(shader, s.source);
			if (s.compiled) {
				gl.compileShader(shader);
				this.shaderCompiled.add(s.id);
			}
			if (s.live) {
				this.shaders.set(s.id, shader);
			} else {
				tempShaderIds.push(s.id);
			}
		}

		// 2. Programs + uniform location maps + uniform1i replay.
		for (const p of state.programs) {
			const prog = gl.createProgram();
			if (!prog) continue;
			this.programs.set(p.id, prog);
			this.programAttachedShaders.set(p.id, [...p.attachedShaders]);
			this.programAttribBindings.set(p.id, [...p.attribBindings]);
			for (const [idx, name] of p.attribBindings) {
				gl.bindAttribLocation(prog, idx, name);
			}
			for (const sid of p.attachedShaders) {
				const sh = allShaders.get(sid);
				if (sh) gl.attachShader(prog, sh);
			}
			if (p.linked) {
				gl.linkProgram(prog);
				this.programLinked.add(p.id);
			}
			const umap: ProgramUniformMap = { byId: new Map(), byName: new Map(), nextLoc: Math.max(1, p.nextLoc | 0) };
			if (p.linked && typeof gl.getUniformLocation === 'function') {
				for (const [locId, name] of p.uniformNames) {
					const loc = gl.getUniformLocation(prog, name);
					if (loc !== null) {
						umap.byId.set(locId, loc);
						umap.byName.set(name, locId);
					}
					if (locId >= umap.nextLoc) umap.nextLoc = locId + 1;
				}
			}
			this.programUniforms.set(p.id, umap);
			if (p.uniform1i.length > 0 && typeof gl.useProgram === 'function' && typeof gl.uniform1i === 'function') {
				gl.useProgram(prog);
				const u1i = new Map<number, number>();
				for (const [locId, val] of p.uniform1i) {
					u1i.set(locId, val);
					const loc = umap.byId.get(locId);
					if (loc) gl.uniform1i(loc, val);
				}
				this.programUniform1i.set(p.id, u1i);
			}
			if (p.uniformValues && p.uniformValues.length > 0 && typeof gl.useProgram === 'function') {
				gl.useProgram(prog);
				const uvals = new Map<number, WebGL2ShadowUniformValue>();
				for (const [locId, entry] of p.uniformValues) {
					uvals.set(locId, { ...entry, values: [...entry.values] });
					const loc = umap.byId.get(locId);
					if (!loc) continue;
					const v = entry.values;
					switch (entry.kind) {
						case '1i': gl.uniform1i?.(loc, v[0] | 0); break;
						case '2i': gl.uniform2i?.(loc, v[0] | 0, v[1] | 0); break;
						case '3i': gl.uniform3i?.(loc, v[0] | 0, v[1] | 0, v[2] | 0); break;
						case '4i': gl.uniform4i?.(loc, v[0] | 0, v[1] | 0, v[2] | 0, v[3] | 0); break;
						case '1f': gl.uniform1f?.(loc, v[0]); break;
						case '2f': gl.uniform2f?.(loc, v[0], v[1]); break;
						case '3f': gl.uniform3f?.(loc, v[0], v[1], v[2]); break;
						case '4f': gl.uniform4f?.(loc, v[0], v[1], v[2], v[3]); break;
						case '1iv': gl.uniform1iv?.(loc, new Int32Array(v)); break;
						case '2iv': gl.uniform2iv?.(loc, new Int32Array(v)); break;
						case '3iv': gl.uniform3iv?.(loc, new Int32Array(v)); break;
						case '4iv': gl.uniform4iv?.(loc, new Int32Array(v)); break;
						case '1fv': gl.uniform1fv?.(loc, new Float32Array(v)); break;
						case '2fv': gl.uniform2fv?.(loc, new Float32Array(v)); break;
						case '3fv': gl.uniform3fv?.(loc, new Float32Array(v)); break;
						case '4fv': gl.uniform4fv?.(loc, new Float32Array(v)); break;
						case 'm2': gl.uniformMatrix2fv?.(loc, Boolean(entry.transpose), new Float32Array(v)); break;
						case 'm3': gl.uniformMatrix3fv?.(loc, Boolean(entry.transpose), new Float32Array(v)); break;
						case 'm4': gl.uniformMatrix4fv?.(loc, Boolean(entry.transpose), new Float32Array(v)); break;
					}
				}
				this.programUniformValues.set(p.id, uvals);
			}
		}
		for (const sid of tempShaderIds) {
			const sh = allShaders.get(sid);
			if (sh && typeof gl.deleteShader === 'function') gl.deleteShader(sh);
		}

		// 3. Buffers (ARRAY_BUFFER + ELEMENT_ARRAY_BUFFER dual-target mirror).
		for (const b of state.buffers) {
			const buf = gl.createBuffer();
			if (!buf) continue;
			const bytes = b.dataB64 ? b64ToU8(b.dataB64) : new Uint8Array(0);
			this.buffers.set(b.id, buf);
			this.bufferShadows.set(b.id, { data: bytes, usage: b.usage });
			if (bytes.byteLength > 0) {
				gl.bindBuffer(GL_ARRAY_BUFFER, buf);
				gl.bufferData(GL_ARRAY_BUFFER, bytes, b.usage);
			}
			if (b.elementBound) {
				const ebuf = gl.createBuffer();
				if (ebuf) {
					this.elementBuffers.set(b.id, ebuf);
					if (bytes.byteLength > 0) {
						gl.bindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebuf);
						gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, bytes, b.usage);
					}
				}
			}
		}

		// 4. Textures.
		if (typeof gl.pixelStorei === 'function') gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		for (const t of state.textures) {
			const tex = gl.createTexture();
			if (!tex) continue;
			this.textures.set(t.id, tex);
			const pixels = t.pixelsB64 ? b64ToU8(t.pixelsB64) : null;
			this.texMeta.set(t.id, { width: t.width, height: t.height, internalformat: t.internalformat });
			this.texPixels.set(t.id, {
				internalformat: t.internalformat,
				format: t.format,
				type: t.type,
				width: t.width,
				height: t.height,
				pixels,
			});
			gl.bindTexture(GL_TEXTURE_2D, tex);
			if (t.width > 0 && t.height > 0 && typeof gl.texImage2D === 'function') {
				gl.texImage2D(GL_TEXTURE_2D, 0, t.internalformat, t.width, t.height, 0, t.format, t.type, pixels);
			}
			if (t.params.length > 0 && typeof gl.texParameteri === 'function') {
				const pmap = new Map<number, number>();
				let needsMipmap = false;
				for (const [pname, val] of t.params) {
					pmap.set(pname, val);
					gl.texParameteri(GL_TEXTURE_2D, pname, val);
					// Textures with GL_NEAREST_MIPMAP_NEAREST..GL_LINEAR_MIPMAP_LINEAR (0x2700..0x2703)
					// sample as solid (0,0,0,1) black in WebGL2 unless mipmaps are generated.
					if (pname === GL_TEXTURE_MIN_FILTER && val >= 0x2700 && val <= 0x2703) {
						needsMipmap = true;
					}
				}
				this.texParams.set(t.id, pmap);
				if (needsMipmap && t.width > 0 && t.height > 0 && pixels && typeof gl.generateMipmap === 'function') {
					gl.generateMipmap(GL_TEXTURE_2D);
				}
			}
		}

		// 5. Renderbuffers and framebuffers.
		for (const r of state.renderbuffers) {
			const rb = gl.createRenderbuffer();
			if (!rb) continue;
			this.renderbuffers.set(r.id, rb);
			this.renderbufferMeta.set(r.id, { internalformat: r.internalformat, width: r.width, height: r.height });
			if (r.width > 0 && r.height > 0 && typeof gl.bindRenderbuffer === 'function' && typeof gl.renderbufferStorage === 'function') {
				gl.bindRenderbuffer(GL_RENDERBUFFER, rb);
				gl.renderbufferStorage(GL_RENDERBUFFER, r.internalformat, r.width, r.height);
			}
		}
		for (const fbState of state.framebuffers) {
			const fb = gl.createFramebuffer();
			if (!fb) continue;
			this.framebuffers.set(fbState.id, fb);
			gl.bindFramebuffer(GL_FRAMEBUFFER, fb);
			if (fbState.texAttachments.length > 0) {
				const ta = new Map<number, number>();
				for (const [att, texId] of fbState.texAttachments) {
					ta.set(att, texId);
					if (typeof gl.framebufferTexture2D === 'function') {
						gl.framebufferTexture2D(GL_FRAMEBUFFER, att, GL_TEXTURE_2D, this.textures.get(texId) ?? null, 0);
					}
				}
				this.fbAttachments.set(fbState.id, ta);
			}
			if (fbState.rbAttachments.length > 0) {
				const ra = new Map<number, number>();
				for (const [att, rbId] of fbState.rbAttachments) {
					ra.set(att, rbId);
					if (typeof gl.framebufferRenderbuffer === 'function') {
						gl.framebufferRenderbuffer(GL_FRAMEBUFFER, att, GL_RENDERBUFFER, this.renderbuffers.get(rbId) ?? null);
					}
				}
				this.fbRenderbufferAttachments.set(fbState.id, ra);
			}
		}

		// 6. Bindings, vertex attribs, and pipeline state.
		this.currentProgramId = state.currentProgramId;
		this.glBoundProgramId = state.currentProgramId;
		if (typeof gl.useProgram === 'function') gl.useProgram(this.programs.get(state.currentProgramId) ?? null);
		this.boundArrayBufferId = state.boundArrayBufferId;
		this.boundElementArrayBufferId = state.boundElementArrayBufferId;
		const abObj = this.buffers.get(state.boundArrayBufferId) ?? null;
		const ebObj = this.elementBuffers.get(state.boundElementArrayBufferId) ?? null;
		gl.bindBuffer(GL_ARRAY_BUFFER, abObj);
		gl.bindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebObj);
		this.glBoundArrayBuffer = abObj;
		this.glBoundElementArrayBuffer = ebObj;
		this.boundFramebufferId = state.boundFramebufferId;
		this.boundReadFramebufferId = state.boundReadFramebufferId;
		this.glBoundDrawFramebufferId = state.boundFramebufferId;
		this.glBoundReadFramebufferId = state.boundReadFramebufferId;
		gl.bindFramebuffer(GL_FRAMEBUFFER, this.framebuffers.get(state.boundFramebufferId) ?? null);
		if (state.boundReadFramebufferId !== state.boundFramebufferId) {
			gl.bindFramebuffer(GL_READ_FRAMEBUFFER, this.framebuffers.get(state.boundReadFramebufferId) ?? null);
		}
		this.boundRenderbufferId = state.boundRenderbufferId;
		this.glBoundRenderbufferId = state.boundRenderbufferId;
		if (typeof gl.bindRenderbuffer === 'function') {
			gl.bindRenderbuffer(GL_RENDERBUFFER, this.renderbuffers.get(state.boundRenderbufferId) ?? null);
		}
		this.boundTexture2DByUnit.clear();
		for (const [unit, texId] of state.boundTexture2DByUnit) {
			this.boundTexture2DByUnit.set(unit, texId);
			const texObj = this.textures.get(texId) ?? null;
			this.glBoundTexture2DByUnit.set(unit, texObj);
			if (typeof gl.activeTexture === 'function') gl.activeTexture(GL_TEXTURE0 + unit);
			gl.bindTexture(GL_TEXTURE_2D, texObj);
		}
		this.activeTextureUnit = state.activeTextureUnit;
		this.glActiveTextureUnit = state.activeTextureUnit;
		if (typeof gl.activeTexture === 'function') gl.activeTexture(GL_TEXTURE0 + state.activeTextureUnit);
		this.unpackAlignment = isValidPixelAlignment(state.unpackAlignment) ? state.unpackAlignment : 4;
		this.packAlignment = isValidPixelAlignment(state.packAlignment) ? state.packAlignment : 4;
		this.unpackRowLength = 0;
		this.unpackSkipRows = 0;
		this.unpackSkipPixels = 0;
		if (typeof gl.pixelStorei === 'function') {
			gl.pixelStorei(GL_UNPACK_ALIGNMENT, this.unpackAlignment);
			gl.pixelStorei(GL_PACK_ALIGNMENT, this.packAlignment);
		}
		this.attribs.clear();
		for (const [idx, attr] of state.attribs) this.attribs.set(idx, { ...attr });
		this.viewportState = state.viewport ? [...state.viewport] : null;
		if (this.viewportState && typeof gl.viewport === 'function') gl.viewport(...this.viewportState);
		this.scissorState = state.scissor ? [...state.scissor] : null;
		if (this.scissorState && typeof gl.scissor === 'function') gl.scissor(...this.scissorState);
		this.clearColorState = state.clearColor ? [...state.clearColor] : null;
		if (this.clearColorState && typeof gl.clearColor === 'function') gl.clearColor(...this.clearColorState);
		this.enabledCaps.clear();
		for (const cap of state.enabledCaps) {
			this.enabledCaps.add(cap);
			this.glKnownCapState.set(cap, true);
			if (typeof gl.enable === 'function') gl.enable(cap);
		}
		this.blendFuncState = state.blendFunc ? [...state.blendFunc] : null;
		if (this.blendFuncState && typeof gl.blendFuncSeparate === 'function') {
			gl.blendFuncSeparate(...this.blendFuncState);
		}
		this.blendEquationState = state.blendEquation ? [...state.blendEquation] : null;
		if (this.blendEquationState && typeof gl.blendEquationSeparate === 'function') {
			gl.blendEquationSeparate(...this.blendEquationState);
		}
		this.blendColorState = state.blendColor ? [...state.blendColor] : null;
		if (this.blendColorState && typeof gl.blendColor === 'function') {
			gl.blendColor(...this.blendColorState);
		}
		// Drain any GL errors recorded during restore so they do not bleed into
		// the first subsequent guest glGetError() call.
		if (typeof gl.getError === 'function') {
			let drained = 0;
			while (drained < 16 && (gl.getError() >>> 0) !== 0) drained++;
		}
		this._lastGlError = 0;
		this._lastGlFn = '';
		this._recentGlCalls.length = 0;
	}

	resize(width: number, height: number): void {
		const w = Math.max(1, Math.trunc(width));
		const h = Math.max(1, Math.trunc(height));
		if (w === this.width && h === this.height) return;
		this.width = w;
		this.height = h;
		if (this.canvas) {
			this.canvas.width = w;
			this.canvas.height = h;
		}
	}

	private getStaticStringA(mem: GuestMemory, text: string): number {
		const cached = this.stringCache.get(text);
		if (cached !== undefined) return cached;
		const addr = mem.allocStaticStringA(text);
		this.stringCache.set(text, addr);
		return addr;
	}

	private getUniformLocationObj(locId: number): WebGLUniformLocation | null {
		if (locId < 0) return null;
		const map = this.programUniforms.get(this.currentProgramId);
		return map?.byId.get(locId) ?? null;
	}

	private getScratchF32(length: number): Float32Array {
		let buf = this.scratchF32Pool.get(length);
		if (!buf) {
			buf = new Float32Array(length);
			this.scratchF32Pool.set(length, buf);
		}
		return buf;
	}

	private getScratchI32(length: number): Int32Array {
		let buf = this.scratchI32Pool.get(length);
		if (!buf) {
			buf = new Int32Array(length);
			this.scratchI32Pool.set(length, buf);
		}
		return buf;
	}

	private bindArrayBufferRaw(buf: WebGLBuffer | null): void {
		const gl = this.gl;
		if (!gl || this.glBoundArrayBuffer === buf) return;
		gl.bindBuffer(GL_ARRAY_BUFFER, buf);
		this.glBoundArrayBuffer = buf;
	}

	private bindElementArrayBufferRaw(buf: WebGLBuffer | null): void {
		const gl = this.gl;
		if (!gl || this.glBoundElementArrayBuffer === buf) return;
		gl.bindBuffer(GL_ELEMENT_ARRAY_BUFFER, buf);
		this.glBoundElementArrayBuffer = buf;
	}

	private activeTextureRaw(unitIdx: number): void {
		const gl = this.gl;
		if (!gl || this.glActiveTextureUnit === unitIdx) return;
		if (typeof gl.activeTexture === 'function') gl.activeTexture(GL_TEXTURE0 + unitIdx);
		this.glActiveTextureUnit = unitIdx;
	}

	private bindTexture2DRaw(unitIdx: number, tex: WebGLTexture | null): void {
		const gl = this.gl;
		if (!gl) return;
		if (this.glBoundTexture2DByUnit.has(unitIdx) && this.glBoundTexture2DByUnit.get(unitIdx) === tex) return;
		this.activeTextureRaw(unitIdx);
		gl.bindTexture(GL_TEXTURE_2D, tex);
		this.glBoundTexture2DByUnit.set(unitIdx, tex);
	}

	private recordUniformValue(locId: number, entry: WebGL2ShadowUniformValue): void {
		if (locId < 0 || this.currentProgramId === 0) return;
		let uvals = this.programUniformValues.get(this.currentProgramId);
		if (!uvals) {
			uvals = new Map<number, WebGL2ShadowUniformValue>();
			this.programUniformValues.set(this.currentProgramId, uvals);
		}
		uvals.set(locId, entry);
	}

	private getCachedUniformValue(locId: number): WebGL2ShadowUniformValue | undefined {
		if (locId < 0 || this.currentProgramId === 0) return undefined;
		return this.programUniformValues.get(this.currentProgramId)?.get(locId);
	}

	private normalizeTexUpload(
		mem: GuestMemory,
		internalformat: number,
		width: number,
		height: number,
		format: number,
		type: number,
		pPixels: number,
	): { internalformat: number; format: number; type: number; data: ArrayBufferView | null } {
		let glInternal = internalformat;
		let glFormat = format;
		let glType = type;

		if (format === GL_BGRA_EXT || internalformat === GL_BGRA_EXT) {
			glInternal = GL_RGBA;
			glFormat = GL_RGBA;
		} else if (internalformat === GL_LUMINANCE && format === GL_LUMINANCE) {
			glInternal = GL_LUMINANCE;
		} else if (internalformat === GL_LUMINANCE_ALPHA && format === GL_LUMINANCE_ALPHA) {
			glInternal = GL_LUMINANCE_ALPHA;
		} else if (internalformat === GL_ALPHA && format === GL_ALPHA) {
			glInternal = GL_ALPHA;
		} else if (internalformat === GL_RED && format === GL_RED) {
			glInternal = 0x8229; // GL_R8
		} else if (internalformat === GL_RG && format === GL_RG) {
			glInternal = 0x822b; // GL_RG8
		}

		if (pPixels === 0 || width <= 0 || height <= 0) {
			return { internalformat: glInternal, format: glFormat, type: glType, data: null };
		}

		let comps = 4;
		if (format === GL_ALPHA || format === GL_LUMINANCE || format === GL_RED) comps = 1;
		else if (format === GL_LUMINANCE_ALPHA || format === GL_RG) comps = 2;
		else if (format === GL_RGB) comps = 3;

		let bpp = comps;
		if (type === GL_UNSIGNED_SHORT_5_6_5 || type === GL_UNSIGNED_SHORT_4_4_4_4 || type === GL_UNSIGNED_SHORT_5_5_5_1) {
			bpp = 2;
		} else if (type === GL_FLOAT) {
			bpp = comps * 4;
		} else if (type === GL_UNSIGNED_SHORT || type === GL_SHORT) {
			bpp = comps * 2;
		}

		const align = Math.max(1, this.unpackAlignment);
		const srcStride = this.unpackRowLength > 0 ? this.unpackRowLength : width;
		const srcRowBytes = srcStride * bpp;
		const srcAlignedRow = Math.ceil(srcRowBytes / align) * align;
		const dstRowBytes = width * bpp;
		const srcBase = (pPixels + this.unpackSkipRows * srcAlignedRow + this.unpackSkipPixels * bpp) >>> 0;
		const srcTotalBytes = height > 0 ? srcAlignedRow * (height - 1) + dstRowBytes : 0;
		const dstTotalBytes = dstRowBytes * height;

		const raw = mem.readBytes(srcBase, srcTotalBytes);
		if (format === GL_BGRA_EXT && type === GL_UNSIGNED_BYTE) {
			const out = new Uint8Array(dstTotalBytes);
			for (let y = 0; y < height; y++) {
				const rowOff = y * srcAlignedRow;
				const dstOff = y * dstRowBytes;
				for (let x = 0; x < width; x++) {
					const si = rowOff + x * 4;
					const di = dstOff + x * 4;
					out[di] = raw[si + 2];
					out[di + 1] = raw[si + 1];
					out[di + 2] = raw[si];
					out[di + 3] = raw[si + 3];
				}
			}
			return { internalformat: glInternal, format: GL_RGBA, type: GL_UNSIGNED_BYTE, data: out };
		}

		const copy = new Uint8Array(dstTotalBytes);
		if (srcAlignedRow !== dstRowBytes) {
			for (let y = 0; y < height; y++) {
				const rowOff = y * srcAlignedRow;
				copy.set(raw.subarray(rowOff, rowOff + dstRowBytes), y * dstRowBytes);
			}
		} else {
			copy.set(raw);
		}
		if (type === GL_FLOAT) {
			return { internalformat: glInternal, format: glFormat, type: glType, data: new Float32Array(copy.buffer) };
		}
		if (
			type === GL_UNSIGNED_SHORT ||
			type === GL_UNSIGNED_SHORT_5_6_5 ||
			type === GL_UNSIGNED_SHORT_4_4_4_4 ||
			type === GL_UNSIGNED_SHORT_5_5_5_1
		) {
			return { internalformat: glInternal, format: glFormat, type: glType, data: new Uint16Array(copy.buffer) };
		}

		return { internalformat: glInternal, format: glFormat, type: glType, data: copy };
	}

	private prepareClientSideAttribs(mem: GuestMemory, maxVertexIndex: number): boolean {
		const gl = this.gl;
		if (!gl) return false;
		let touchedArrayBuf = false;
		const vertCount = Math.max(1, maxVertexIndex + 1);
		const canSubData = typeof gl.bufferSubData === 'function';

		for (const [index, attr] of this.attribs) {
			if (!attr.enabled || attr.bufferId !== 0 || attr.pointer === 0) continue;
			const elemSize = glTypeByteSize(attr.type);
			const elemStride = attr.stride > 0 ? attr.stride : attr.size * elemSize;
			const byteLen = (vertCount - 1) * elemStride + attr.size * elemSize;
			if (byteLen <= 0 || byteLen > 64 * 1024 * 1024) continue;

			let vbo = this.scratchVbos.get(index);
			let cap = this.scratchVboCapacities.get(index) ?? 0;
			if (!vbo) {
				vbo = gl.createBuffer()!;
				this.scratchVbos.set(index, vbo);
				cap = 0;
			}
			this.bindArrayBufferRaw(vbo);
			const bytes = mem.readBytes(attr.pointer, byteLen);
			if (canSubData && byteLen <= cap) {
				gl.bufferSubData(GL_ARRAY_BUFFER, 0, bytes);
			} else {
				const allocSize = Math.max(byteLen, cap > 0 ? cap * 2 : 0);
				if (allocSize > byteLen) {
					gl.bufferData(GL_ARRAY_BUFFER, allocSize, gl.STREAM_DRAW);
					if (canSubData) {
						gl.bufferSubData(GL_ARRAY_BUFFER, 0, bytes);
					} else {
						gl.bufferData(GL_ARRAY_BUFFER, bytes, gl.STREAM_DRAW);
					}
					this.scratchVboCapacities.set(index, allocSize);
				} else {
					gl.bufferData(GL_ARRAY_BUFFER, bytes, gl.STREAM_DRAW);
					this.scratchVboCapacities.set(index, byteLen);
				}
			}
			gl.vertexAttribPointer(index, attr.size, attr.type, attr.normalized, attr.stride, 0);
			this.glAttribPointerState.delete(index);
			touchedArrayBuf = true;
		}
		return touchedArrayBuf;
	}

	private restoreArrayBuffer(): void {
		this.bindArrayBufferRaw(this.buffers.get(this.boundArrayBufferId) ?? null);
	}

	private getSampledUnitsForCurrentProgram(): Set<number> {
		const units = new Set<number>();
		const gl = this.gl;
		if (!gl || this.currentProgramId === 0) return units;
		const prog = this.programs.get(this.currentProgramId);
		if (!prog) return units;
		let locs = this.programSamplerLocs.get(this.currentProgramId);
		if (!locs) {
			locs = [];
			const umap = this.programUniforms.get(this.currentProgramId);
			if (
				typeof gl.getProgramParameter === 'function' &&
				typeof gl.getActiveUniform === 'function' &&
				typeof gl.getUniformLocation === 'function'
			) {
				const count = Number(gl.getProgramParameter(prog, GL_ACTIVE_UNIFORMS)) | 0;
				for (let i = 0; i < count; i++) {
					const info = gl.getActiveUniform(prog, i);
					if (!info || info.type !== GL_SAMPLER_2D) continue;
					if (info.size > 1) {
						const baseName = info.name.replace(/\[0\]$/, '');
						for (let j = 0; j < info.size; j++) {
							const name = `${baseName}[${j}]`;
							const loc = gl.getUniformLocation(prog, name);
							if (loc !== null) locs.push({ locId: umap?.byName.get(name) ?? null, loc });
						}
					} else {
						const loc = gl.getUniformLocation(prog, info.name);
						if (loc !== null) locs.push({ locId: umap?.byName.get(info.name) ?? null, loc });
					}
				}
			}
			this.programSamplerLocs.set(this.currentProgramId, locs);
		}
		if (locs.length === 0) return units;
		const u1i = this.programUniform1i.get(this.currentProgramId);
		const uvals = this.programUniformValues.get(this.currentProgramId);
		for (const entry of locs) {
			// Read cached sampler unit first to avoid synchronous gl.getUniform() GPU stalls.
			if (entry.locId !== null) {
				const cached1i = u1i?.get(entry.locId);
				if (cached1i !== undefined) {
					units.add(cached1i | 0);
					continue;
				}
				const cachedVal = uvals?.get(entry.locId);
				if (cachedVal && (cachedVal.kind === '1i' || cachedVal.kind === '1iv')) {
					for (let i = 0; i < cachedVal.values.length; i++) units.add(cachedVal.values[i] | 0);
					continue;
				}
			}
			if (typeof gl.getUniform === 'function') {
				const val = gl.getUniform(prog, entry.loc);
				if (typeof val === 'number') {
					units.add(val | 0);
					if (entry.locId !== null && u1i) u1i.set(entry.locId, val | 0);
				} else if (val instanceof Int32Array || val instanceof Uint32Array || Array.isArray(val)) {
					for (let i = 0; i < val.length; i++) units.add(Number(val[i]) | 0);
				}
			} else {
				// Per GLSL ES spec, unset sampler uniforms default to texture unit 0.
				units.add(0);
			}
		}
		return units;
	}

	private normalizeCopyTexFormat(internalformat: number): number {
		if (internalformat === GL_RGB || internalformat === 0x8051 /* GL_RGB8 */) return GL_RGB;
		if (
			internalformat === GL_ALPHA ||
			internalformat === GL_LUMINANCE ||
			internalformat === GL_LUMINANCE_ALPHA
		) {
			return internalformat;
		}
		return GL_RGBA;
	}

	private deleteFeedbackScratchForFb(fbId: number): void {
		const gl = this.gl;
		for (const [key, entry] of this.feedbackScratchTexByKey) {
			if (entry.fbId === fbId) {
				if (gl) gl.deleteTexture(entry.tex);
				this.feedbackScratchTexByKey.delete(key);
			}
		}
	}

	private deleteFeedbackScratchForTex(texId: number): void {
		const gl = this.gl;
		for (const [key, entry] of this.feedbackScratchTexByKey) {
			if (entry.texId === texId) {
				if (gl) gl.deleteTexture(entry.tex);
				this.feedbackScratchTexByKey.delete(key);
			}
		}
	}

	// WebGL2 raises GL_INVALID_OPERATION (0x502) when a draw samples a texture
	// that is simultaneously attached to the currently bound framebuffer.
	// If the active shader does NOT sample the conflicting unit, unbind to null.
	// If it DOES sample the conflicting unit (e.g., QtGraphicalEffects DropShadow /
	// OpacityMask / ShaderEffect), copy the bound FBO color attachment into a lazy
	// per-(fbId, texId) scratch ping-pong WebGLTexture so nested layers never
	// clobber each other, bind it for the draw, and restore afterward.
	private unbindFeedbackTextures(): Array<{ unit: number; texId: number }> | null {
		const gl = this.gl;
		if (!gl || this.boundFramebufferId === 0) return null;
		const fbMap = this.fbAttachments.get(this.boundFramebufferId);
		if (!fbMap || fbMap.size === 0) return null;
		let sampledUnits: Set<number> | null = null;
		let saved: Array<{ unit: number; texId: number }> | null = null;
		let copiedKeysThisDraw: Set<string> | null = null;
		for (const [unit, texId] of this.boundTexture2DByUnit) {
			if (texId === 0) continue;
			let attached = false;
			for (const attTexId of fbMap.values()) {
				if (attTexId === texId) {
					attached = true;
					break;
				}
			}
			if (!attached) continue;
			if (sampledUnits === null) {
				sampledUnits = this.getSampledUnitsForCurrentProgram();
			}
			const sampled = sampledUnits.has(unit);
			const meta = this.texMeta.get(texId);
			const w = meta && meta.width > 0 ? meta.width : this.width;
			const h = meta && meta.height > 0 ? meta.height : this.height;
			if (this._loggedFeedbackCount < 16) {
				this._loggedFeedbackCount++;
				const isNodeRuntime = Boolean(
					(globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node,
				);
				if (
					isNodeRuntime ||
					Boolean((globalThis as { __VIBE_TRACE_GL__?: boolean }).__VIBE_TRACE_GL__)
				) {
					console.warn(
						`[webgl2-egl-feedback] fb=${this.boundFramebufferId} texId=${texId} unit=${unit} prog=${this.currentProgramId} sampled=${sampled} w=${w} h=${h}`,
					);
				}
			}
			if (!saved) saved = [];
			saved.push({ unit, texId });
			if (sampled && typeof gl.createTexture === 'function' && typeof gl.copyTexImage2D === 'function') {
				const key = `${this.boundFramebufferId}:${texId}`;
				let entry = this.feedbackScratchTexByKey.get(key) ?? null;
				const created = entry === null;
				if (created) {
					const tex = gl.createTexture();
					if (tex) {
						entry = {
							tex,
							fbId: this.boundFramebufferId,
							texId,
							width: 0,
							height: 0,
							format: 0,
						};
						this.feedbackScratchTexByKey.set(key, entry);
					}
				}
				if (entry) {
					this.bindTexture2DRaw(unit, entry.tex);
					if (created && typeof gl.texParameteri === 'function') {
						gl.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
						gl.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
						gl.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
						gl.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
					}
					if (!copiedKeysThisDraw?.has(key)) {
						const fmt = this.normalizeCopyTexFormat(meta?.internalformat ?? GL_RGBA);
						const needReadFbSwap = this.boundReadFramebufferId !== this.boundFramebufferId;
						if (needReadFbSwap && typeof gl.bindFramebuffer === 'function') {
							gl.bindFramebuffer(GL_READ_FRAMEBUFFER, this.framebuffers.get(this.boundFramebufferId) ?? null);
							this.glBoundReadFramebufferId = this.boundFramebufferId;
						}
						if (
							!created &&
							w === entry.width &&
							h === entry.height &&
							fmt === entry.format &&
							typeof gl.copyTexSubImage2D === 'function'
						) {
							gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
						} else {
							gl.copyTexImage2D(gl.TEXTURE_2D, 0, fmt, 0, 0, w, h, 0);
							entry.width = w;
							entry.height = h;
							entry.format = fmt;
						}
						if (needReadFbSwap && typeof gl.bindFramebuffer === 'function') {
							gl.bindFramebuffer(GL_READ_FRAMEBUFFER, this.framebuffers.get(this.boundReadFramebufferId) ?? null);
							this.glBoundReadFramebufferId = this.boundReadFramebufferId;
						}
						if (!copiedKeysThisDraw) copiedKeysThisDraw = new Set<string>();
						copiedKeysThisDraw.add(key);
					}
					continue;
				}
			}
			this.bindTexture2DRaw(unit, null);
		}
		if (saved) this.activeTextureRaw(this.activeTextureUnit);
		return saved;
	}

	private restoreFeedbackTextures(saved: Array<{ unit: number; texId: number }> | null): void {
		const gl = this.gl;
		if (!gl || !saved || saved.length === 0) return;
		for (const { unit, texId } of saved) {
			this.bindTexture2DRaw(unit, this.textures.get(texId) ?? null);
		}
		this.activeTextureRaw(this.activeTextureUnit);
	}

	// WebGL2 forbids binding the same WebGLBuffer to both GL_ARRAY_BUFFER and
	// GL_ELEMENT_ARRAY_BUFFER (raising GL_INVALID_OPERATION 0x502), whereas OpenGL ES 2/3
	// and Qt5 QSGBatchRenderer routinely pack vertices and indices into one shared buffer.
	// Maintain a lazy GL_ELEMENT_ARRAY_BUFFER mirror synced via bufferShadows.
	private resolveWebGlBuffer(target: number, id: number): WebGLBuffer | null {
		const gl = this.gl;
		if (!gl || id === 0) return null;
		if (target === GL_ELEMENT_ARRAY_BUFFER) {
			let eb = this.elementBuffers.get(id);
			if (!eb && this.buffers.has(id)) {
				const created = gl.createBuffer();
				if (created) {
					eb = created;
					this.elementBuffers.set(id, eb);
					const shadow = this.bufferShadows.get(id);
					if (shadow) {
						this.bindElementArrayBufferRaw(eb);
						gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, shadow.data, shadow.usage);
					}
				}
			}
			return eb ?? null;
		}
		return this.buffers.get(id) ?? null;
	}

	private syncDualBufferData(target: number, data: Uint8Array | null, size: number, usage: number): void {
		const gl = this.gl;
		if (!gl) return;
		const id = target === GL_ELEMENT_ARRAY_BUFFER ? this.boundElementArrayBufferId : this.boundArrayBufferId;
		if (id === 0) return;
		const existing = this.bufferShadows.get(id);
		let shadowBytes: Uint8Array;
		if (existing && existing.data.byteLength === size) {
			shadowBytes = existing.data;
			if (data) shadowBytes.set(data);
			else shadowBytes.fill(0);
			existing.usage = usage;
		} else {
			shadowBytes = data ? new Uint8Array(data) : new Uint8Array(size);
			this.bufferShadows.set(id, { data: shadowBytes, usage });
		}
		if (target === GL_ARRAY_BUFFER) {
			const eb = this.elementBuffers.get(id);
			if (eb) {
				const prevEb = this.resolveWebGlBuffer(GL_ELEMENT_ARRAY_BUFFER, this.boundElementArrayBufferId);
				this.bindElementArrayBufferRaw(eb);
				gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, shadowBytes, usage);
				this.bindElementArrayBufferRaw(prevEb);
			}
		} else if (target === GL_ELEMENT_ARRAY_BUFFER) {
			const ab = this.buffers.get(id);
			if (ab) {
				const prevAb = this.buffers.get(this.boundArrayBufferId) ?? null;
				this.bindArrayBufferRaw(ab);
				gl.bufferData(GL_ARRAY_BUFFER, shadowBytes, usage);
				this.bindArrayBufferRaw(prevAb);
			}
		}
	}

	private syncDualBufferSubData(target: number, offset: number, bytes: Uint8Array): void {
		const gl = this.gl;
		if (!gl) return;
		const id = target === GL_ELEMENT_ARRAY_BUFFER ? this.boundElementArrayBufferId : this.boundArrayBufferId;
		if (id === 0) return;
		const shadow = this.bufferShadows.get(id);
		if (shadow && offset + bytes.length <= shadow.data.length) {
			shadow.data.set(bytes, offset);
		}
		if (target === GL_ARRAY_BUFFER) {
			const eb = this.elementBuffers.get(id);
			if (eb) {
				const prevEb = this.resolveWebGlBuffer(GL_ELEMENT_ARRAY_BUFFER, this.boundElementArrayBufferId);
				this.bindElementArrayBufferRaw(eb);
				gl.bufferSubData(GL_ELEMENT_ARRAY_BUFFER, offset, bytes);
				this.bindElementArrayBufferRaw(prevEb);
			}
		} else if (target === GL_ELEMENT_ARRAY_BUFFER) {
			const ab = this.buffers.get(id);
			if (ab) {
				const prevAb = this.buffers.get(this.boundArrayBufferId) ?? null;
				this.bindArrayBufferRaw(ab);
				gl.bufferSubData(GL_ARRAY_BUFFER, offset, bytes);
				this.bindArrayBufferRaw(prevAb);
			}
		}
	}

	swapBuffers(width: number, height: number): { width: number; height: number; rgba: Uint8Array } | null {
		const gl = this.gl;
		if (!gl) return null;
		const reqW = Math.max(1, Math.trunc(width));
		const reqH = Math.max(1, Math.trunc(height));
		// Read from the existing canvas size BEFORE resizing: mutating canvas.width/height
		// clears the WebGL2 default framebuffer to (0,0,0,0) and wipes the just-drawn frame.
		const readW = Math.min(reqW, this.width);
		const readH = Math.min(reqH, this.height);
		const byteLen = readW * readH * 4;
		if (!this.readbackRaw || this.readbackRaw.byteLength !== byteLen) {
			this.readbackRaw = new Uint8Array(byteLen);
			this.readbackFlipped = new Uint8Array(byteLen);
			this.readbackRawU32 = new Uint32Array(this.readbackRaw.buffer);
			this.readbackFlippedU32 = new Uint32Array(this.readbackFlipped.buffer);
		}
		const prevReadFb = this.boundReadFramebufferId || this.boundFramebufferId;
		if (prevReadFb !== 0) {
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
			this.glBoundReadFramebufferId = 0;
		}
		if (this.packAlignment !== 4) {
			gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
		}
		gl.readPixels(0, 0, readW, readH, gl.RGBA, gl.UNSIGNED_BYTE, this.readbackRaw);
		if (this.packAlignment !== 4) {
			gl.pixelStorei(gl.PACK_ALIGNMENT, this.packAlignment);
		}
		if (prevReadFb !== 0) {
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffers.get(prevReadFb) ?? null);
			this.glBoundReadFramebufferId = prevReadFb;
		}

		// Flip Y from OpenGL bottom-left origin to Win32/DOM top-left origin using Uint32 copies.
		const src32 = this.readbackRawU32!;
		const dst32 = this.readbackFlippedU32!;
		for (let y = 0; y < readH; y++) {
			let s = (readH - 1 - y) * readW;
			let d = y * readW;
			const end = d + readW;
			while (d < end) {
				dst32[d++] = src32[s++];
			}
		}
		if (reqW !== this.width || reqH !== this.height) {
			this.resize(reqW, reqH);
		}
		this._swapBuffersCount++;
		return { width: readW, height: readH, rgba: this.readbackFlipped! };
	}

	dispatch(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const gl = this.gl;
		if (!gl) return false;
		if (fn !== 'glGetError') {
			this._lastGlFn = fn;
			if (this._recentGlCalls.length >= 8) this._recentGlCalls.shift();
			this._recentGlCalls.push(fn);
		}
		return this.dispatchInner(fn, cpu, mem, readArg, returnStdcall);
	}

	private dispatchInner(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const gl = this.gl;
		if (!gl) return false;
		switch (fn) {
			case 'glGetString': {
				const name = readArg(cpu, 0) >>> 0;
				let text = '';
				if (name === GL_VENDOR) text = String(gl.getParameter(gl.VENDOR) || 'vibeOS WebGL2');
				else if (name === GL_RENDERER) text = String(gl.getParameter(gl.RENDERER) || 'WebGL2');
				else if (name === GL_VERSION) text = 'OpenGL ES 2.0 (vibeOS WebGL2)';
				else if (name === GL_SHADING_LANGUAGE_VERSION) text = 'OpenGL ES GLSL ES 1.00';
				else if (name === GL_EXTENSIONS) {
					text =
						'GL_EXT_texture_format_BGRA8888 GL_OES_packed_depth_stencil GL_OES_element_index_uint GL_OES_rgb8_rgba8 GL_OES_standard_derivatives GL_EXT_blend_minmax GL_OES_texture_npot GL_EXT_unpack_subimage';
				}
				returnStdcall(cpu, this.getStaticStringA(mem, text), 1);
				return true;
			}
			case 'glGetStringi': {
				const idx = readArg(cpu, 1) >>> 0;
				const exts = [
					'GL_EXT_texture_format_BGRA8888',
					'GL_OES_packed_depth_stencil',
					'GL_OES_element_index_uint',
					'GL_OES_rgb8_rgba8',
					'GL_OES_standard_derivatives',
					'GL_EXT_blend_minmax',
					'GL_OES_texture_npot',
				];
				returnStdcall(cpu, this.getStaticStringA(mem, exts[idx] ?? ''), 2);
				return true;
			}
			case 'glGetError': {
				const err = gl.getError() >>> 0;
				if (err !== 0) {
					this._lastGlError = err;
					if (this._loggedGlErrCount < 5) {
						this._loggedGlErrCount++;
						console.warn(
							`[webgl2-egl] glGetError() -> 0x${err.toString(16)} (${err}) after ${this._lastGlFn} recent=[${this._recentGlCalls.join(',')}]`,
						);
					}
				}
				returnStdcall(cpu, err, 0);
				return true;
			}
			case 'glGetIntegerv': {
				const pname = readArg(cpu, 0) >>> 0;
				const pData = readArg(cpu, 1) >>> 0;
				if (pData !== 0) {
					if (pname === 0x821d /* GL_NUM_EXTENSIONS */) {
						mem.writeU32(pData, 7);
					} else if (pname === 0x821b /* GL_MAJOR_VERSION */) {
						mem.writeU32(pData, 2);
					} else if (pname === 0x821c /* GL_MINOR_VERSION */) {
						mem.writeU32(pData, 0);
					} else if (pname === 0x8ca6 /* GL_FRAMEBUFFER_BINDING */) {
						mem.writeU32(pData, this.boundFramebufferId >>> 0);
					} else if (pname === 0x8caa /* GL_READ_FRAMEBUFFER_BINDING */) {
						mem.writeU32(pData, this.boundReadFramebufferId >>> 0);
					} else if (pname === 0x8ca7 /* GL_RENDERBUFFER_BINDING */) {
						mem.writeU32(pData, this.boundRenderbufferId >>> 0);
					} else if (pname === 0x8894 /* GL_ARRAY_BUFFER_BINDING */) {
						mem.writeU32(pData, this.boundArrayBufferId >>> 0);
					} else if (pname === 0x8895 /* GL_ELEMENT_ARRAY_BUFFER_BINDING */) {
						mem.writeU32(pData, this.boundElementArrayBufferId >>> 0);
					} else if (pname === 0x8b8d /* GL_CURRENT_PROGRAM */) {
						mem.writeU32(pData, this.currentProgramId >>> 0);
					} else if (pname === 0x85b5 /* GL_VERTEX_ARRAY_BINDING */) {
						mem.writeU32(pData, this.boundVaoId >>> 0);
					} else if (pname === 0x8069 /* GL_TEXTURE_BINDING_2D */) {
						mem.writeU32(pData, (this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0) >>> 0);
					} else if (pname === 0x84e0 /* GL_ACTIVE_TEXTURE */) {
						mem.writeU32(pData, (GL_TEXTURE0 + this.activeTextureUnit) >>> 0);
					} else if (pname === 0x8b4c /* GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS */) {
						mem.writeU32(pData, Number(gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) ?? 16) >>> 0);
					} else if (pname === 0x0ba2 /* GL_VIEWPORT */ && this.viewportState) {
						for (let i = 0; i < 4; i++) mem.writeU32(pData + i * 4, this.viewportState[i] | 0);
					} else if (pname === 0x0c10 /* GL_SCISSOR_BOX */ && this.scissorState) {
						for (let i = 0; i < 4; i++) mem.writeU32(pData + i * 4, this.scissorState[i] | 0);
					} else if (pname === 0x0cf5 /* GL_UNPACK_ALIGNMENT */) {
						mem.writeU32(pData, this.unpackAlignment | 0);
					} else if (pname === 0x0d05 /* GL_PACK_ALIGNMENT */) {
						mem.writeU32(pData, this.packAlignment | 0);
					} else {
						const val = gl.getParameter(pname);
						if (val instanceof Int32Array || val instanceof Uint32Array || Array.isArray(val)) {
							for (let i = 0; i < val.length; i++) mem.writeU32(pData + i * 4, Number(val[i]) | 0);
						} else if (typeof val === 'number') {
							mem.writeU32(pData, val | 0);
						} else if (typeof val === 'boolean') {
							mem.writeU32(pData, val ? 1 : 0);
						} else {
							mem.writeU32(pData, 0);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetFloatv': {
				const pname = readArg(cpu, 0) >>> 0;
				const pData = readArg(cpu, 1) >>> 0;
				if (pData !== 0) {
					if (pname === 0x0c22 /* GL_COLOR_CLEAR_VALUE */ && this.clearColorState) {
						for (let i = 0; i < 4; i++) mem.writeU32(pData + i * 4, f32ToBits(this.clearColorState[i]));
					} else {
						const val = gl.getParameter(pname);
						if (val instanceof Float32Array || Array.isArray(val)) {
							for (let i = 0; i < val.length; i++) mem.writeU32(pData + i * 4, f32ToBits(Number(val[i])));
						} else if (typeof val === 'number') {
							mem.writeU32(pData, f32ToBits(val));
						} else {
							mem.writeU32(pData, 0);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetBooleanv': {
				const pname = readArg(cpu, 0) >>> 0;
				const pData = readArg(cpu, 1) >>> 0;
				if (pData !== 0) {
					const val = gl.getParameter(pname);
					if (Array.isArray(val)) {
						for (let i = 0; i < val.length; i++) mem.writeU8(pData + i, val[i] ? 1 : 0);
					} else {
						mem.writeU8(pData, val ? 1 : 0);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetShaderPrecisionFormat': {
				const shadertype = readArg(cpu, 0) >>> 0;
				const precisiontype = readArg(cpu, 1) >>> 0;
				const rangePtr = readArg(cpu, 2) >>> 0;
				const precPtr = readArg(cpu, 3) >>> 0;
				const fmt = gl.getShaderPrecisionFormat(shadertype, precisiontype);
				if (rangePtr !== 0) {
					mem.writeU32(rangePtr, fmt ? fmt.rangeMin : 127);
					mem.writeU32(rangePtr + 4, fmt ? fmt.rangeMax : 127);
				}
				if (precPtr !== 0) {
					mem.writeU32(precPtr, fmt ? fmt.precision : 23);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glViewport': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const w = readArg(cpu, 2) | 0;
				const h = readArg(cpu, 3) | 0;
				if (this.boundFramebufferId === 0 && x === 0 && y === 0 && w > 0 && h > 0 && (w !== this.width || h !== this.height)) {
					this.resize(w, h);
				}
				const vp = this.viewportState;
				if (!vp || vp[0] !== x || vp[1] !== y || vp[2] !== w || vp[3] !== h) {
					this.viewportState = [x, y, w, h];
					gl.viewport(x, y, w, h);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glScissor': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const w = readArg(cpu, 2) | 0;
				const h = readArg(cpu, 3) | 0;
				const sc = this.scissorState;
				if (!sc || sc[0] !== x || sc[1] !== y || sc[2] !== w || sc[3] !== h) {
					this.scissorState = [x, y, w, h];
					gl.scissor(x, y, w, h);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearColor': {
				const r = bitsToF32(readArg(cpu, 0));
				const g = bitsToF32(readArg(cpu, 1));
				const b = bitsToF32(readArg(cpu, 2));
				const a = bitsToF32(readArg(cpu, 3));
				const cc = this.clearColorState;
				if (!cc || cc[0] !== r || cc[1] !== g || cc[2] !== b || cc[3] !== a) {
					this.clearColorState = [r, g, b, a];
					gl.clearColor(r, g, b, a);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearDepthf': {
				gl.clearDepth(bitsToF32(readArg(cpu, 0)));
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glClearStencil': {
				gl.clearStencil(readArg(cpu, 0) | 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glClear': {
				gl.clear(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glEnable': {
				const cap = readArg(cpu, 0) >>> 0;
				this.enabledCaps.add(cap);
				if (this.glKnownCapState.get(cap) !== true) {
					this.glKnownCapState.set(cap, true);
					gl.enable(cap);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisable': {
				const cap = readArg(cpu, 0) >>> 0;
				this.enabledCaps.delete(cap);
				if (this.glKnownCapState.get(cap) !== false) {
					this.glKnownCapState.set(cap, false);
					gl.disable(cap);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsEnabled': {
				const cap = readArg(cpu, 0) >>> 0;
				const cached = this.glKnownCapState.get(cap);
				returnStdcall(cpu, (cached !== undefined ? cached : gl.isEnabled(cap)) ? 1 : 0, 1);
				return true;
			}
			case 'glBlendFunc': {
				const s = readArg(cpu, 0) >>> 0;
				const d = readArg(cpu, 1) >>> 0;
				const bf = this.blendFuncState;
				if (!bf || bf[0] !== s || bf[1] !== d || bf[2] !== s || bf[3] !== d) {
					this.blendFuncState = [s, d, s, d];
					gl.blendFunc(s, d);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendFuncSeparate': {
				const sr = readArg(cpu, 0) >>> 0;
				const dr = readArg(cpu, 1) >>> 0;
				const sa = readArg(cpu, 2) >>> 0;
				const da = readArg(cpu, 3) >>> 0;
				const bf = this.blendFuncState;
				if (!bf || bf[0] !== sr || bf[1] !== dr || bf[2] !== sa || bf[3] !== da) {
					this.blendFuncState = [sr, dr, sa, da];
					gl.blendFuncSeparate(sr, dr, sa, da);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBlendEquation': {
				const m = readArg(cpu, 0) >>> 0;
				const be = this.blendEquationState;
				if (!be || be[0] !== m || be[1] !== m) {
					this.blendEquationState = [m, m];
					gl.blendEquation(m);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBlendEquationSeparate': {
				const mr = readArg(cpu, 0) >>> 0;
				const ma = readArg(cpu, 1) >>> 0;
				const be = this.blendEquationState;
				if (!be || be[0] !== mr || be[1] !== ma) {
					this.blendEquationState = [mr, ma];
					gl.blendEquationSeparate(mr, ma);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendColor': {
				const r = bitsToF32(readArg(cpu, 0));
				const g = bitsToF32(readArg(cpu, 1));
				const b = bitsToF32(readArg(cpu, 2));
				const a = bitsToF32(readArg(cpu, 3));
				const bc = this.blendColorState;
				if (!bc || bc[0] !== r || bc[1] !== g || bc[2] !== b || bc[3] !== a) {
					this.blendColorState = [r, g, b, a];
					gl.blendColor(r, g, b, a);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glColorMask': {
				const r = (readArg(cpu, 0) & 0xff) !== 0;
				const g = (readArg(cpu, 1) & 0xff) !== 0;
				const b = (readArg(cpu, 2) & 0xff) !== 0;
				const a = (readArg(cpu, 3) & 0xff) !== 0;
				const cm = this.colorMaskState;
				if (!cm || cm[0] !== r || cm[1] !== g || cm[2] !== b || cm[3] !== a) {
					this.colorMaskState = [r, g, b, a];
					gl.colorMask(r, g, b, a);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDepthFunc': {
				const fnMode = readArg(cpu, 0) >>> 0;
				if (this.depthFuncState !== fnMode) {
					this.depthFuncState = fnMode;
					gl.depthFunc(fnMode);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthMask': {
				const flag = (readArg(cpu, 0) & 0xff) !== 0;
				if (this.depthMaskState !== flag) {
					this.depthMaskState = flag;
					gl.depthMask(flag);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthRangef': {
				gl.depthRange(bitsToF32(readArg(cpu, 0)), bitsToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glStencilFunc': {
				gl.stencilFunc(readArg(cpu, 0) >>> 0, readArg(cpu, 1) | 0, readArg(cpu, 2) >>> 0);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glStencilFuncSeparate': {
				gl.stencilFuncSeparate(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) >>> 0,
					readArg(cpu, 2) | 0,
					readArg(cpu, 3) >>> 0,
				);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glStencilOp': {
				gl.stencilOp(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0, readArg(cpu, 2) >>> 0);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glStencilOpSeparate': {
				gl.stencilOpSeparate(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) >>> 0,
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) >>> 0,
				);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glStencilMask': {
				gl.stencilMask(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glStencilMaskSeparate': {
				gl.stencilMaskSeparate(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCullFace': {
				const mode = readArg(cpu, 0) >>> 0;
				if (this.cullFaceState !== mode) {
					this.cullFaceState = mode;
					gl.cullFace(mode);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFrontFace': {
				const mode = readArg(cpu, 0) >>> 0;
				if (this.frontFaceState !== mode) {
					this.frontFaceState = mode;
					gl.frontFace(mode);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glLineWidth': {
				gl.lineWidth(bitsToF32(readArg(cpu, 0)));
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glPolygonOffset': {
				gl.polygonOffset(bitsToF32(readArg(cpu, 0)), bitsToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glHint': {
				gl.hint(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glSampleCoverage': {
				gl.sampleCoverage(bitsToF32(readArg(cpu, 0)), (readArg(cpu, 1) & 0xff) !== 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glPixelStorei': {
				const pname = readArg(cpu, 0) >>> 0;
				const param = readArg(cpu, 1) | 0;
				// Handle unpack stride/skip in JS inside normalizeTexUpload so WebGL2
				// always receives tightly packed rows without GL_INVALID_OPERATION (0x502).
				if (pname === GL_UNPACK_ROW_LENGTH) {
					this.unpackRowLength = Math.max(0, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (pname === GL_UNPACK_SKIP_ROWS) {
					this.unpackSkipRows = Math.max(0, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (pname === GL_UNPACK_SKIP_PIXELS) {
					this.unpackSkipPixels = Math.max(0, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (pname === GL_UNPACK_ALIGNMENT) {
					if (!isValidPixelAlignment(param) || this.unpackAlignment === param) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					this.unpackAlignment = param;
					gl.pixelStorei(GL_UNPACK_ALIGNMENT, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (pname === GL_PACK_ALIGNMENT) {
					if (!isValidPixelAlignment(param) || this.packAlignment === param) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					this.packAlignment = param;
					gl.pixelStorei(GL_PACK_ALIGNMENT, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (
					pname === GL_PACK_ROW_LENGTH ||
					pname === GL_PACK_SKIP_ROWS ||
					pname === GL_PACK_SKIP_PIXELS ||
					pname === GL_UNPACK_IMAGE_HEIGHT ||
					pname === GL_UNPACK_SKIP_IMAGES
				) {
					if (param >= 0) {
						gl.pixelStorei(pname, param);
					}
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (
					pname === GL_UNPACK_FLIP_Y_WEBGL ||
					pname === GL_UNPACK_PREMULTIPLY_ALPHA_WEBGL ||
					pname === GL_UNPACK_COLORSPACE_CONVERSION_WEBGL
				) {
					gl.pixelStorei(pname, param);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				// Ignore unsupported desktop-GL pixelStorei pnames so WebGL2 never
				// records GL_INVALID_ENUM / GL_INVALID_OPERATION.
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glFlush': {
				if (typeof gl.flush === 'function') gl.flush();
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glFinish': {
				// Avoid synchronous CPU-GPU pipeline stalls from gl.finish() in WebGL2.
				// Flushing submits pending commands without blocking the JS thread;
				// readback paths (glReadPixels / swapBuffers) synchronize implicitly.
				if (typeof gl.flush === 'function') gl.flush();
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glCreateShader': {
				const type = readArg(cpu, 0) >>> 0;
				const shader = gl.createShader(type);
				if (!shader) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const id = this.nextId++;
				this.shaders.set(id, shader);
				this.shaderTypes.set(id, type);
				returnStdcall(cpu, id, 1);
				return true;
			}
			case 'glShaderSource': {
				const shaderId = readArg(cpu, 0) >>> 0;
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const pStrings = readArg(cpu, 2) >>> 0;
				const pLengths = readArg(cpu, 3) >>> 0;
				const shader = this.shaders.get(shaderId);
				if (shader && pStrings !== 0 && count > 0) {
					let src = '';
					for (let i = 0; i < count; i++) {
						const strPtr = mem.readU32(pStrings + i * 4) >>> 0;
						if (strPtr === 0) continue;
						const len = pLengths !== 0 ? mem.readU32(pLengths + i * 4) | 0 : -1;
						if (len >= 0) {
							src += sharedTextDecoder.decode(mem.readBytes(strPtr, len));
						} else {
							src += mem.readCString(strPtr, 262144);
						}
					}
					this.shaderSources.set(shaderId, src);
					gl.shaderSource(shader, src);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCompileShader': {
				const shaderId = readArg(cpu, 0) >>> 0;
				const shader = this.shaders.get(shaderId);
				if (shader) {
					this.shaderCompiled.add(shaderId);
					this._shaderCompileCount++;
					gl.compileShader(shader);
					if (typeof gl.getShaderParameter === 'function') {
						const compiled = gl.getShaderParameter(shader, GL_COMPILE_STATUS);
						if (!compiled && this._shaderCompileErrors.length < 32) {
							const info = typeof gl.getShaderInfoLog === 'function' ? (gl.getShaderInfoLog(shader) ?? '') : '';
							const msg = info.trim() || 'shader compilation failed';
							this._shaderCompileErrors.push(msg);
							console.warn(`[webgl2-egl] shader compilation failed: ${msg}`);
						}
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDeleteShader': {
				const id = readArg(cpu, 0) >>> 0;
				const shader = this.shaders.get(id);
				if (shader) {
					gl.deleteShader(shader);
					this.shaders.delete(id);
					let stillAttached = false;
					for (const sids of this.programAttachedShaders.values()) {
						if (sids.includes(id)) {
							stillAttached = true;
							break;
						}
					}
					if (!stillAttached) {
						this.shaderSources.delete(id);
						this.shaderTypes.delete(id);
						this.shaderCompiled.delete(id);
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGetShaderiv': {
				const id = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const params = readArg(cpu, 2) >>> 0;
				const shader = this.shaders.get(id);
				if (params !== 0) {
					if (!shader) {
						mem.writeU32(params, 0);
					} else if (pname === GL_INFO_LOG_LENGTH) {
						const log = gl.getShaderInfoLog(shader) ?? '';
						mem.writeU32(params, log.length > 0 ? log.length + 1 : 0);
					} else if (pname === GL_SHADER_SOURCE_LENGTH) {
						const src = this.shaderSources.get(id) ?? '';
						mem.writeU32(params, src.length > 0 ? src.length + 1 : 0);
					} else if (pname === GL_COMPILE_STATUS || pname === GL_DELETE_STATUS || pname === GL_SHADER_TYPE) {
						const v = gl.getShaderParameter(shader, pname);
						mem.writeU32(params, typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) >>> 0);
					} else {
						mem.writeU32(params, 0);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetShaderInfoLog': {
				const id = readArg(cpu, 0) >>> 0;
				const maxLen = Math.max(0, readArg(cpu, 1) | 0);
				const lengthPtr = readArg(cpu, 2) >>> 0;
				const infoLogPtr = readArg(cpu, 3) >>> 0;
				const shader = this.shaders.get(id);
				const log = shader ? (gl.getShaderInfoLog(shader) ?? '') : '';
				const encoded = sharedTextEncoder.encode(log);
				const copyLen = Math.min(encoded.length, Math.max(0, maxLen - 1));
				if (lengthPtr !== 0) mem.writeU32(lengthPtr, copyLen);
				if (infoLogPtr !== 0 && maxLen > 0) {
					if (copyLen > 0) mem.writeBytes(infoLogPtr, encoded.subarray(0, copyLen));
					mem.writeU8(infoLogPtr + copyLen, 0);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCreateProgram': {
				const prog = gl.createProgram();
				if (!prog) {
					returnStdcall(cpu, 0, 0);
					return true;
				}
				const id = this.nextId++;
				this.programs.set(id, prog);
				this.programUniforms.set(id, { byId: new Map(), byName: new Map(), nextLoc: 1 });
				returnStdcall(cpu, id, 0);
				return true;
			}
			case 'glAttachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.programs.get(progId);
				const shader = this.shaders.get(shaderId);
				if (prog && shader) {
					gl.attachShader(prog, shader);
					let list = this.programAttachedShaders.get(progId);
					if (!list) {
						list = [];
						this.programAttachedShaders.set(progId, list);
					}
					if (!list.includes(shaderId)) list.push(shaderId);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDetachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.programs.get(progId);
				const shader = this.shaders.get(shaderId);
				if (prog && shader) {
					gl.detachShader(prog, shader);
					const list = this.programAttachedShaders.get(progId);
					if (list) {
						const idx = list.indexOf(shaderId);
						if (idx >= 0) list.splice(idx, 1);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glLinkProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				const prog = this.programs.get(progId);
				if (prog) {
					gl.linkProgram(prog);
					this.programLinked.add(progId);
					this.programUniforms.set(progId, { byId: new Map(), byName: new Map(), nextLoc: 1 });
					this.programSamplerLocs.delete(progId);
					this.programUniform1i.delete(progId);
					this.programUniformValues.delete(progId);
					const linked = gl.getProgramParameter(prog, GL_LINK_STATUS);
					if (!linked) {
						const info = (gl.getProgramInfoLog(prog) ?? '').trim();
						console.warn(`[webgl2-egl] glLinkProgram failed prog=${progId}: ${info}`);
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glValidateProgram': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				if (prog) gl.validateProgram(prog);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDeleteProgram': {
				const id = readArg(cpu, 0) >>> 0;
				const prog = this.programs.get(id);
				if (prog) {
					gl.deleteProgram(prog);
					this.programs.delete(id);
					this.programUniforms.delete(id);
					this.programSamplerLocs.delete(id);
					this.programAttachedShaders.delete(id);
					this.programAttribBindings.delete(id);
					this.programLinked.delete(id);
					this.programUniform1i.delete(id);
					this.programUniformValues.delete(id);
					if (this.glBoundProgramId === id) this.glBoundProgramId = null;
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glUseProgram': {
				const id = readArg(cpu, 0) >>> 0;
				this.currentProgramId = id;
				if (this.glBoundProgramId !== id) {
					this.glBoundProgramId = id;
					gl.useProgram(this.programs.get(id) ?? null);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGetProgramiv': {
				const id = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const params = readArg(cpu, 2) >>> 0;
				const prog = this.programs.get(id);
				if (params !== 0) {
					if (!prog) {
						mem.writeU32(params, 0);
					} else if (pname === GL_INFO_LOG_LENGTH) {
						const log = gl.getProgramInfoLog(prog) ?? '';
						mem.writeU32(params, log.length > 0 ? log.length + 1 : 0);
					} else if (
						pname === GL_LINK_STATUS ||
						pname === GL_VALIDATE_STATUS ||
						pname === GL_DELETE_STATUS ||
						pname === GL_ATTACHED_SHADERS ||
						pname === GL_ACTIVE_UNIFORMS ||
						pname === GL_ACTIVE_ATTRIBUTES
					) {
						const v = gl.getProgramParameter(prog, pname);
						mem.writeU32(params, typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) >>> 0);
					} else if (pname === GL_ACTIVE_UNIFORM_MAX_LENGTH || pname === GL_ACTIVE_ATTRIBUTE_MAX_LENGTH) {
						mem.writeU32(params, 128);
					} else {
						mem.writeU32(params, 0);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetProgramInfoLog': {
				const id = readArg(cpu, 0) >>> 0;
				const maxLen = Math.max(0, readArg(cpu, 1) | 0);
				const lengthPtr = readArg(cpu, 2) >>> 0;
				const infoLogPtr = readArg(cpu, 3) >>> 0;
				const prog = this.programs.get(id);
				const log = prog ? (gl.getProgramInfoLog(prog) ?? '') : '';
				const encoded = sharedTextEncoder.encode(log);
				const copyLen = Math.min(encoded.length, Math.max(0, maxLen - 1));
				if (lengthPtr !== 0) mem.writeU32(lengthPtr, copyLen);
				if (infoLogPtr !== 0 && maxLen > 0) {
					if (copyLen > 0) mem.writeBytes(infoLogPtr, encoded.subarray(0, copyLen));
					mem.writeU8(infoLogPtr + copyLen, 0);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBindAttribLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const prog = this.programs.get(progId);
				const index = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				if (prog && pName !== 0) {
					const name = mem.readCString(pName, 256);
					gl.bindAttribLocation(prog, index, name);
					let bindings = this.programAttribBindings.get(progId);
					if (!bindings) {
						bindings = [];
						this.programAttribBindings.set(progId, bindings);
					}
					bindings.push([index, name]);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetAttribLocation': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const pName = readArg(cpu, 1) >>> 0;
				const loc = prog && pName !== 0 ? gl.getAttribLocation(prog, mem.readCString(pName, 256)) : -1;
				returnStdcall(cpu, loc >>> 0, 2);
				return true;
			}
			case 'glGetUniformLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const pName = readArg(cpu, 1) >>> 0;
				const prog = this.programs.get(progId);
				if (!prog || pName === 0) {
					returnStdcall(cpu, 0xffffffff, 2);
					return true;
				}
				const name = mem.readCString(pName, 256);
				const umap = this.programUniforms.get(progId)!;
				const existing = umap.byName.get(name);
				if (existing !== undefined) {
					returnStdcall(cpu, existing >>> 0, 2);
					return true;
				}
				const loc = gl.getUniformLocation(prog, name);
				if (loc === null) {
					returnStdcall(cpu, 0xffffffff, 2);
					return true;
				}
				const id = umap.nextLoc++;
				umap.byId.set(id, loc);
				umap.byName.set(name, id);
				returnStdcall(cpu, id >>> 0, 2);
				return true;
			}
			case 'glUniform1i': {
				const locId = readArg(cpu, 0) | 0;
				const val = readArg(cpu, 1) | 0;
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (cached && cached.kind === '1i' && cached.values[0] === val) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					gl.uniform1i(loc, val);
					let u1i = this.programUniform1i.get(this.currentProgramId);
					if (!u1i) {
						u1i = new Map<number, number>();
						this.programUniform1i.set(this.currentProgramId, u1i);
					}
					u1i.set(locId, val);
					if (cached && cached.kind === '1i') cached.values[0] = val;
					else this.recordUniformValue(locId, { kind: '1i', values: [val] });
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUniform2i': {
				const locId = readArg(cpu, 0) | 0;
				const x = readArg(cpu, 1) | 0;
				const y = readArg(cpu, 2) | 0;
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (cached && cached.kind === '2i' && cached.values[0] === x && cached.values[1] === y) {
						returnStdcall(cpu, 0, 3);
						return true;
					}
					gl.uniform2i(loc, x, y);
					if (cached && cached.kind === '2i') {
						cached.values[0] = x;
						cached.values[1] = y;
					} else {
						this.recordUniformValue(locId, { kind: '2i', values: [x, y] });
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform3i': {
				const locId = readArg(cpu, 0) | 0;
				const x = readArg(cpu, 1) | 0;
				const y = readArg(cpu, 2) | 0;
				const z = readArg(cpu, 3) | 0;
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (
						cached &&
						cached.kind === '3i' &&
						cached.values[0] === x &&
						cached.values[1] === y &&
						cached.values[2] === z
					) {
						returnStdcall(cpu, 0, 4);
						return true;
					}
					gl.uniform3i(loc, x, y, z);
					if (cached && cached.kind === '3i') {
						cached.values[0] = x;
						cached.values[1] = y;
						cached.values[2] = z;
					} else {
						this.recordUniformValue(locId, { kind: '3i', values: [x, y, z] });
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glUniform4i': {
				const locId = readArg(cpu, 0) | 0;
				const x = readArg(cpu, 1) | 0;
				const y = readArg(cpu, 2) | 0;
				const z = readArg(cpu, 3) | 0;
				const w = readArg(cpu, 4) | 0;
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (
						cached &&
						cached.kind === '4i' &&
						cached.values[0] === x &&
						cached.values[1] === y &&
						cached.values[2] === z &&
						cached.values[3] === w
					) {
						returnStdcall(cpu, 0, 5);
						return true;
					}
					gl.uniform4i(loc, x, y, z, w);
					if (cached && cached.kind === '4i') {
						cached.values[0] = x;
						cached.values[1] = y;
						cached.values[2] = z;
						cached.values[3] = w;
					} else {
						this.recordUniformValue(locId, { kind: '4i', values: [x, y, z, w] });
					}
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glUniform1f': {
				const locId = readArg(cpu, 0) | 0;
				const x = bitsToF32(readArg(cpu, 1));
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (cached && cached.kind === '1f' && cached.values[0] === x) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					gl.uniform1f(loc, x);
					if (cached && cached.kind === '1f') cached.values[0] = x;
					else this.recordUniformValue(locId, { kind: '1f', values: [x] });
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUniform2f': {
				const locId = readArg(cpu, 0) | 0;
				const x = bitsToF32(readArg(cpu, 1));
				const y = bitsToF32(readArg(cpu, 2));
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (cached && cached.kind === '2f' && cached.values[0] === x && cached.values[1] === y) {
						returnStdcall(cpu, 0, 3);
						return true;
					}
					gl.uniform2f(loc, x, y);
					if (cached && cached.kind === '2f') {
						cached.values[0] = x;
						cached.values[1] = y;
					} else {
						this.recordUniformValue(locId, { kind: '2f', values: [x, y] });
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform3f': {
				const locId = readArg(cpu, 0) | 0;
				const x = bitsToF32(readArg(cpu, 1));
				const y = bitsToF32(readArg(cpu, 2));
				const z = bitsToF32(readArg(cpu, 3));
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (
						cached &&
						cached.kind === '3f' &&
						cached.values[0] === x &&
						cached.values[1] === y &&
						cached.values[2] === z
					) {
						returnStdcall(cpu, 0, 4);
						return true;
					}
					gl.uniform3f(loc, x, y, z);
					if (cached && cached.kind === '3f') {
						cached.values[0] = x;
						cached.values[1] = y;
						cached.values[2] = z;
					} else {
						this.recordUniformValue(locId, { kind: '3f', values: [x, y, z] });
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glUniform4f': {
				const locId = readArg(cpu, 0) | 0;
				const x = bitsToF32(readArg(cpu, 1));
				const y = bitsToF32(readArg(cpu, 2));
				const z = bitsToF32(readArg(cpu, 3));
				const w = bitsToF32(readArg(cpu, 4));
				const loc = this.getUniformLocationObj(locId);
				if (loc) {
					const cached = this.getCachedUniformValue(locId);
					if (
						cached &&
						cached.kind === '4f' &&
						cached.values[0] === x &&
						cached.values[1] === y &&
						cached.values[2] === z &&
						cached.values[3] === w
					) {
						returnStdcall(cpu, 0, 5);
						return true;
					}
					gl.uniform4f(loc, x, y, z, w);
					if (cached && cached.kind === '4f') {
						cached.values[0] = x;
						cached.values[1] = y;
						cached.values[2] = z;
						cached.values[3] = w;
					} else {
						this.recordUniformValue(locId, { kind: '4f', values: [x, y, z, w] });
					}
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glUniform1iv':
			case 'glUniform2iv':
			case 'glUniform3iv':
			case 'glUniform4iv': {
				const locId = readArg(cpu, 0) | 0;
				const loc = this.getUniformLocationObj(locId);
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const pVal = readArg(cpu, 2) >>> 0;
				const comps = Number(fn[9]);
				if (loc && pVal !== 0 && count > 0) {
					const len = count * comps;
					const kind = (`${comps}iv`) as '1iv' | '2iv' | '3iv' | '4iv';
					const arr = this.getScratchI32(len);
					const cached = this.getCachedUniformValue(locId);
					const canCompare = cached !== undefined && cached.kind === kind && cached.values.length === len;
					let changed = !canCompare;
					for (let i = 0; i < len; i++) {
						const v = mem.readU32(pVal + i * 4) | 0;
						arr[i] = v;
						if (canCompare && cached.values[i] !== v) changed = true;
					}
					if (!changed) {
						returnStdcall(cpu, 0, 3);
						return true;
					}
					if (canCompare) {
						for (let i = 0; i < len; i++) cached.values[i] = arr[i];
					} else {
						const vals = new Array<number>(len);
						for (let i = 0; i < len; i++) vals[i] = arr[i];
						this.recordUniformValue(locId, { kind, values: vals });
					}
					if (comps === 1) {
						gl.uniform1iv(loc, arr);
						if (count === 1) {
							let u1i = this.programUniform1i.get(this.currentProgramId);
							if (!u1i) {
								u1i = new Map<number, number>();
								this.programUniform1i.set(this.currentProgramId, u1i);
							}
							u1i.set(locId, arr[0]);
						}
					} else if (comps === 2) gl.uniform2iv(loc, arr);
					else if (comps === 3) gl.uniform3iv(loc, arr);
					else gl.uniform4iv(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform1fv':
			case 'glUniform2fv':
			case 'glUniform3fv':
			case 'glUniform4fv': {
				const locId = readArg(cpu, 0) | 0;
				const loc = this.getUniformLocationObj(locId);
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const pVal = readArg(cpu, 2) >>> 0;
				const comps = Number(fn[9]);
				if (loc && pVal !== 0 && count > 0) {
					const len = count * comps;
					const kind = (`${comps}fv`) as '1fv' | '2fv' | '3fv' | '4fv';
					const arr = this.getScratchF32(len);
					const cached = this.getCachedUniformValue(locId);
					const canCompare = cached !== undefined && cached.kind === kind && cached.values.length === len;
					let changed = !canCompare;
					for (let i = 0; i < len; i++) {
						const v = mem.readF32(pVal + i * 4);
						arr[i] = v;
						if (canCompare && cached.values[i] !== v) changed = true;
					}
					if (!changed) {
						returnStdcall(cpu, 0, 3);
						return true;
					}
					if (canCompare) {
						for (let i = 0; i < len; i++) cached.values[i] = arr[i];
					} else {
						const vals = new Array<number>(len);
						for (let i = 0; i < len; i++) vals[i] = arr[i];
						this.recordUniformValue(locId, { kind, values: vals });
					}
					if (comps === 1) gl.uniform1fv(loc, arr);
					else if (comps === 2) gl.uniform2fv(loc, arr);
					else if (comps === 3) gl.uniform3fv(loc, arr);
					else gl.uniform4fv(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniformMatrix2fv':
			case 'glUniformMatrix3fv':
			case 'glUniformMatrix4fv': {
				const locId = readArg(cpu, 0) | 0;
				const loc = this.getUniformLocationObj(locId);
				const count = Math.max(0, readArg(cpu, 1) | 0);
				const transpose = (readArg(cpu, 2) & 0xff) !== 0;
				const pVal = readArg(cpu, 3) >>> 0;
				const dim = Number(fn[15]);
				if (loc && pVal !== 0 && count > 0) {
					const len = count * dim * dim;
					const kind = (`m${dim}`) as 'm2' | 'm3' | 'm4';
					const arr = this.getScratchF32(len);
					const cached = this.getCachedUniformValue(locId);
					const canCompare =
						cached !== undefined &&
						cached.kind === kind &&
						Boolean(cached.transpose) === transpose &&
						cached.values.length === len;
					let changed = !canCompare;
					for (let i = 0; i < len; i++) {
						const v = mem.readF32(pVal + i * 4);
						arr[i] = v;
						if (canCompare && cached.values[i] !== v) changed = true;
					}
					if (!changed) {
						returnStdcall(cpu, 0, 4);
						return true;
					}
					if (canCompare) {
						for (let i = 0; i < len; i++) cached.values[i] = arr[i];
					} else {
						const vals = new Array<number>(len);
						for (let i = 0; i < len; i++) vals[i] = arr[i];
						this.recordUniformValue(locId, { kind, values: vals, transpose });
					}
					if (dim === 2) gl.uniformMatrix2fv(loc, transpose, arr);
					else if (dim === 3) gl.uniformMatrix3fv(loc, transpose, arr);
					else gl.uniformMatrix4fv(loc, transpose, arr);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGenBuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const buf = gl.createBuffer();
						const id = buf ? this.nextId++ : 0;
						if (buf) this.buffers.set(id, buf);
						mem.writeU32(ids + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteBuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(ids + i * 4) >>> 0;
						const buf = this.buffers.get(id);
						if (buf) {
							if (this.glBoundArrayBuffer === buf) this.glBoundArrayBuffer = undefined;
							gl.deleteBuffer(buf);
							this.buffers.delete(id);
						}
						const eb = this.elementBuffers.get(id);
						if (eb) {
							if (this.glBoundElementArrayBuffer === eb) this.glBoundElementArrayBuffer = undefined;
							gl.deleteBuffer(eb);
							this.elementBuffers.delete(id);
						}
						this.bufferShadows.delete(id);
						if (this.boundArrayBufferId === id) this.boundArrayBufferId = 0;
						if (this.boundElementArrayBufferId === id) this.boundElementArrayBufferId = 0;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindBuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				if (target === GL_ARRAY_BUFFER) {
					this.boundArrayBufferId = id;
					this.bindArrayBufferRaw(this.resolveWebGlBuffer(target, id));
				} else if (target === GL_ELEMENT_ARRAY_BUFFER) {
					this.boundElementArrayBufferId = id;
					this.bindElementArrayBufferRaw(this.resolveWebGlBuffer(target, id));
				} else {
					gl.bindBuffer(target, this.resolveWebGlBuffer(target, id));
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBufferData': {
				const target = readArg(cpu, 0) >>> 0;
				const size = Math.max(0, readArg(cpu, 1) | 0);
				const pData = readArg(cpu, 2) >>> 0;
				const usage = readArg(cpu, 3) >>> 0;
				if (pData !== 0 && size > 0) {
					const bytes = mem.readBytes(pData, size);
					gl.bufferData(target, bytes, usage);
					this.syncDualBufferData(target, bytes, size, usage);
				} else {
					gl.bufferData(target, size, usage);
					this.syncDualBufferData(target, null, size, usage);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBufferSubData': {
				const target = readArg(cpu, 0) >>> 0;
				const offset = Math.max(0, readArg(cpu, 1) | 0);
				const size = Math.max(0, readArg(cpu, 2) | 0);
				const pData = readArg(cpu, 3) >>> 0;
				if (pData !== 0 && size > 0) {
					const bytes = mem.readBytes(pData, size);
					gl.bufferSubData(target, offset, bytes);
					this.syncDualBufferSubData(target, offset, bytes);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGenTextures': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const tex = gl.createTexture();
						const id = tex ? this.nextId++ : 0;
						if (tex) this.textures.set(id, tex);
						mem.writeU32(ids + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteTextures': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(ids + i * 4) >>> 0;
						const tex = this.textures.get(id);
						if (tex) {
							for (const [unit, boundTex] of this.glBoundTexture2DByUnit) {
								if (boundTex === tex) this.glBoundTexture2DByUnit.delete(unit);
							}
							gl.deleteTexture(tex);
							this.textures.delete(id);
							this.texMeta.delete(id);
							this.texPixels.delete(id);
							this.texParams.delete(id);
						}
						this.deleteFeedbackScratchForTex(id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glActiveTexture': {
				const unit = readArg(cpu, 0) >>> 0;
				const unitIdx = unit >= GL_TEXTURE0 ? unit - GL_TEXTURE0 : 0;
				this.activeTextureUnit = unitIdx;
				if (this.glActiveTextureUnit !== unitIdx) {
					this.glActiveTextureUnit = unitIdx;
					gl.activeTexture(unit);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBindTexture': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				const tex = this.textures.get(id) ?? null;
				if (target === 0x0de1 /* GL_TEXTURE_2D */) {
					this.boundTexture2DByUnit.set(this.activeTextureUnit, id);
					if (
						this.glBoundTexture2DByUnit.has(this.activeTextureUnit) &&
						this.glBoundTexture2DByUnit.get(this.activeTextureUnit) === tex
					) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					this.glBoundTexture2DByUnit.set(this.activeTextureUnit, tex);
				}
				gl.bindTexture(target, tex);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glTexParameteri': {
				const target = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const param = readArg(cpu, 2) | 0;
				if (target === GL_TEXTURE_2D) {
					const texId = this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0;
					if (texId !== 0) {
						let pmap = this.texParams.get(texId);
						if (pmap && pmap.get(pname) === param) {
							returnStdcall(cpu, 0, 3);
							return true;
						}
						if (!pmap) {
							pmap = new Map<number, number>();
							this.texParams.set(texId, pmap);
						}
						pmap.set(pname, param);
					}
				}
				gl.texParameteri(target, pname, param);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glTexParameterf': {
				gl.texParameterf(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0, bitsToF32(readArg(cpu, 2)));
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGenerateMipmap': {
				gl.generateMipmap(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glTexImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const internalformat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const border = readArg(cpu, 5) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const type = readArg(cpu, 7) >>> 0;
				const pPixels = readArg(cpu, 8) >>> 0;
				const norm = this.normalizeTexUpload(mem, internalformat, width, height, format, type, pPixels);
				const texId = target === GL_TEXTURE_2D && level === 0 ? (this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0) : 0;
				const prevPx = texId !== 0 ? this.texPixels.get(texId) : undefined;
				const canReuseStorage =
					border === 0 &&
					texId !== 0 &&
					norm.data !== null &&
					prevPx !== undefined &&
					prevPx.width === width &&
					prevPx.height === height &&
					prevPx.internalformat === norm.internalformat &&
					prevPx.format === norm.format &&
					prevPx.type === norm.type &&
					typeof gl.texSubImage2D === 'function';
				const restoreAlign = norm.data !== null && this.unpackAlignment !== 1;
				if (restoreAlign) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
				if (canReuseStorage) {
					gl.texSubImage2D(target, level, 0, 0, width, height, norm.format, norm.type, norm.data);
				} else {
					gl.texImage2D(target, level, norm.internalformat, width, height, border, norm.format, norm.type, norm.data);
				}
				if (restoreAlign) {
					gl.pixelStorei(gl.UNPACK_ALIGNMENT, this.unpackAlignment);
				}
				if (target === GL_TEXTURE_2D && level === 0 && texId !== 0) {
					this.texMeta.set(texId, { width, height, internalformat: norm.internalformat });
					const pxCopy = norm.data
						? norm.data instanceof Uint8Array && norm.data.byteOffset === 0 && norm.data.byteLength === norm.data.buffer.byteLength
							? norm.data
							: new Uint8Array(norm.data.buffer, norm.data.byteOffset, norm.data.byteLength).slice()
						: null;
					this.texPixels.set(texId, {
						internalformat: norm.internalformat,
						format: norm.format,
						type: norm.type,
						width,
						height,
						pixels: pxCopy,
					});
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexSubImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const xoffset = readArg(cpu, 2) | 0;
				const yoffset = readArg(cpu, 3) | 0;
				const width = readArg(cpu, 4) | 0;
				const height = readArg(cpu, 5) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const type = readArg(cpu, 7) >>> 0;
				const pPixels = readArg(cpu, 8) >>> 0;
				const boundTexId = target === GL_TEXTURE_2D ? (this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0) : 0;
				if (target === GL_TEXTURE_2D && level === 0 && boundTexId !== 0 && !this.texMeta.has(boundTexId)) {
					// Avoid GL_INVALID_OPERATION (0x502) when a guest uploads into a bound
					// but unallocated 2D texture handle (for example right after EGL_CONTEXT_LOST).
					returnStdcall(cpu, 0, 9);
					return true;
				}
				const norm = this.normalizeTexUpload(mem, format, width, height, format, type, pPixels);
				if (norm.data) {
					const restoreAlign = this.unpackAlignment !== 1;
					if (restoreAlign) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
					gl.texSubImage2D(target, level, xoffset, yoffset, width, height, norm.format, norm.type, norm.data);
					if (restoreAlign) {
						gl.pixelStorei(gl.UNPACK_ALIGNMENT, this.unpackAlignment);
					}
					if (target === GL_TEXTURE_2D && level === 0) {
						const texId = this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0;
						const entry = texId !== 0 ? this.texPixels.get(texId) : undefined;
						if (
							entry &&
							entry.format === norm.format &&
							entry.type === norm.type &&
							entry.width > 0 &&
							entry.height > 0 &&
							xoffset >= 0 &&
							yoffset >= 0 &&
							xoffset + width <= entry.width &&
							yoffset + height <= entry.height
						) {
							const bpp = glPixelByteSize(norm.format, norm.type);
							// Lazily allocate the shadow buffer on first glTexSubImage2D so atlas/glyph
							// textures created with glTexImage2D(..., NULL) are preserved across snapshots
							// without bloating unuploaded FBO render-target textures.
							if (!entry.pixels) {
								entry.pixels = new Uint8Array(entry.width * entry.height * bpp);
							}
							const src = new Uint8Array(norm.data.buffer, norm.data.byteOffset, norm.data.byteLength);
							const rowBytes = width * bpp;
							const dstStride = entry.width * bpp;
							for (let row = 0; row < height; row++) {
								const sOff = row * rowBytes;
								const dOff = (yoffset + row) * dstStride + xoffset * bpp;
								if (sOff + rowBytes <= src.byteLength && dOff + rowBytes <= entry.pixels.byteLength) {
									entry.pixels.set(src.subarray(sOff, sOff + rowBytes), dOff);
								}
							}
						}
					}
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glCopyTexImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const internalformat = readArg(cpu, 2) >>> 0;
				const x = readArg(cpu, 3) | 0;
				const y = readArg(cpu, 4) | 0;
				const width = readArg(cpu, 5) | 0;
				const height = readArg(cpu, 6) | 0;
				const border = readArg(cpu, 7) | 0;
				gl.copyTexImage2D(target, level, internalformat, x, y, width, height, border);
				if (target === GL_TEXTURE_2D && level === 0) {
					const texId = this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0;
					if (texId !== 0) {
						this.texMeta.set(texId, { width, height, internalformat });
					}
				}
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'glCopyTexSubImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const xoffset = readArg(cpu, 2) | 0;
				const yoffset = readArg(cpu, 3) | 0;
				const x = readArg(cpu, 4) | 0;
				const y = readArg(cpu, 5) | 0;
				const width = readArg(cpu, 6) | 0;
				const height = readArg(cpu, 7) | 0;
				gl.copyTexSubImage2D(target, level, xoffset, yoffset, x, y, width, height);
				if (target === GL_TEXTURE_2D && level === 0 && width > 0 && height > 0) {
					try {
						const dstTexId = this.boundTexture2DByUnit.get(this.activeTextureUnit) ?? 0;
						const dst = dstTexId !== 0 ? this.texPixels.get(dstTexId) : undefined;
						if (dst && dst.width > 0 && dst.height > 0 && (dst.format === GL_RGBA || dst.format === GL_ALPHA)) {
							const bpp = glPixelByteSize(dst.format, dst.type);
							if (dst.type === GL_UNSIGNED_BYTE && bpp > 0) {
								const copyW = Math.min(width, dst.width - Math.max(0, xoffset));
								const copyH = Math.min(height, dst.height - Math.max(0, yoffset));
								if (copyW > 0 && copyH > 0 && xoffset >= 0 && yoffset >= 0) {
									if (!dst.pixels) {
										dst.pixels = new Uint8Array(dst.width * dst.height * bpp);
									}
									const readFbId = this.boundReadFramebufferId || this.boundFramebufferId;
									const srcTexId = readFbId !== 0 ? this.fbAttachments.get(readFbId)?.get(0x8ce0 /* GL_COLOR_ATTACHMENT0 */) : undefined;
									const src = srcTexId ? this.texPixels.get(srcTexId) : undefined;
									if (src && src.pixels && src.format === dst.format && src.type === dst.type && x >= 0 && y >= 0 && x + copyW <= src.width && y + copyH <= src.height) {
										const rowBytes = copyW * bpp;
										const srcStride = src.width * bpp;
										const dstStride = dst.width * bpp;
										for (let row = 0; row < copyH; row++) {
											const sOff = (y + row) * srcStride + x * bpp;
											const dOff = (yoffset + row) * dstStride + xoffset * bpp;
											if (sOff + rowBytes <= src.pixels.byteLength && dOff + rowBytes <= dst.pixels.byteLength) {
												dst.pixels.set(src.pixels.subarray(sOff, sOff + rowBytes), dOff);
											}
										}
									} else if (typeof gl.readPixels === 'function' && x >= 0 && y >= 0) {
										const tmp = new Uint8Array(copyW * copyH * 4);
										const restoreAlign = this.packAlignment !== 1;
										if (restoreAlign) gl.pixelStorei(GL_PACK_ALIGNMENT, 1);
										gl.readPixels(x, y, copyW, copyH, GL_RGBA, GL_UNSIGNED_BYTE, tmp);
										if (restoreAlign) gl.pixelStorei(GL_PACK_ALIGNMENT, this.packAlignment);
										if (dst.format === GL_RGBA) {
											const rowBytes = copyW * 4;
											const dstStride = dst.width * 4;
											for (let row = 0; row < copyH; row++) {
												const sOff = row * rowBytes;
												const dOff = (yoffset + row) * dstStride + xoffset * 4;
												if (dOff + rowBytes <= dst.pixels.byteLength) {
													dst.pixels.set(tmp.subarray(sOff, sOff + rowBytes), dOff);
												}
											}
										} else if (dst.format === GL_ALPHA) {
											for (let row = 0; row < copyH; row++) {
												const dRow = (yoffset + row) * dst.width + xoffset;
												const sRow = row * copyW * 4;
												for (let col = 0; col < copyW; col++) {
													if (dRow + col < dst.pixels.byteLength) {
														dst.pixels[dRow + col] = tmp[sRow + col * 4 + 3];
													}
												}
											}
										}
									}
								}
							}
						}
					} catch {
						// Keep GPU state authoritative if shadow sync fails for an unusual FBO format.
					}
				}
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'glGenFramebuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const fb = gl.createFramebuffer();
						const id = fb ? this.nextId++ : 0;
						if (fb) this.framebuffers.set(id, fb);
						mem.writeU32(ids + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteFramebuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(ids + i * 4) >>> 0;
						const fb = this.framebuffers.get(id);
						if (fb) {
							gl.deleteFramebuffer(fb);
							this.framebuffers.delete(id);
						}
						this.fbAttachments.delete(id);
						this.fbRenderbufferAttachments.delete(id);
						this.deleteFeedbackScratchForFb(id);
						if (this.boundFramebufferId === id) this.boundFramebufferId = 0;
						if (this.boundReadFramebufferId === id) this.boundReadFramebufferId = 0;
						if (this.glBoundDrawFramebufferId === id) this.glBoundDrawFramebufferId = null;
						if (this.glBoundReadFramebufferId === id) this.glBoundReadFramebufferId = null;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindFramebuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				let redundant = false;
				if (target === GL_FRAMEBUFFER) {
					redundant = this.glBoundDrawFramebufferId === id && this.glBoundReadFramebufferId === id;
					this.boundFramebufferId = id;
					this.boundReadFramebufferId = id;
					this.glBoundDrawFramebufferId = id;
					this.glBoundReadFramebufferId = id;
				} else if (target === GL_DRAW_FRAMEBUFFER) {
					redundant = this.glBoundDrawFramebufferId === id;
					this.boundFramebufferId = id;
					this.glBoundDrawFramebufferId = id;
				} else if (target === GL_READ_FRAMEBUFFER) {
					redundant = this.glBoundReadFramebufferId === id;
					this.boundReadFramebufferId = id;
					this.glBoundReadFramebufferId = id;
				}
				if (!redundant) {
					gl.bindFramebuffer(target, this.framebuffers.get(id) ?? null);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glFramebufferTexture2D': {
				const target = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				const textarget = readArg(cpu, 2) >>> 0;
				const texId = readArg(cpu, 3) >>> 0;
				const level = readArg(cpu, 4) | 0;
				const fbId = target === GL_READ_FRAMEBUFFER ? this.boundReadFramebufferId : this.boundFramebufferId;
				if (fbId !== 0) {
					let map = this.fbAttachments.get(fbId);
					if (!map) {
						map = new Map<number, number>();
						this.fbAttachments.set(fbId, map);
					}
					if (texId === 0) map.delete(attachment);
					else map.set(attachment, texId);
				}
				gl.framebufferTexture2D(target, attachment, textarget, this.textures.get(texId) ?? null, level);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glFramebufferRenderbuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				const rbTarget = readArg(cpu, 2) >>> 0;
				const rbId = readArg(cpu, 3) >>> 0;
				const fbId = target === GL_READ_FRAMEBUFFER ? this.boundReadFramebufferId : this.boundFramebufferId;
				if (fbId !== 0) {
					let map = this.fbRenderbufferAttachments.get(fbId);
					if (!map) {
						map = new Map<number, number>();
						this.fbRenderbufferAttachments.set(fbId, map);
					}
					if (rbId === 0) map.delete(attachment);
					else map.set(attachment, rbId);
				}
				gl.framebufferRenderbuffer(target, attachment, rbTarget, this.renderbuffers.get(rbId) ?? null);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCheckFramebufferStatus': {
				const target = readArg(cpu, 0) >>> 0;
				const status = gl.checkFramebufferStatus(target) >>> 0;
				if (status !== 0x8cd5 /* GL_FRAMEBUFFER_COMPLETE */) {
					console.warn(
						`[webgl2-egl] glCheckFramebufferStatus(0x${target.toString(16)}) -> 0x${status.toString(16)} fb=${this.boundFramebufferId}`,
					);
				}
				returnStdcall(cpu, status, 1);
				return true;
			}
			case 'glBlitFramebuffer': {
				gl.blitFramebuffer(
					readArg(cpu, 0) | 0,
					readArg(cpu, 1) | 0,
					readArg(cpu, 2) | 0,
					readArg(cpu, 3) | 0,
					readArg(cpu, 4) | 0,
					readArg(cpu, 5) | 0,
					readArg(cpu, 6) | 0,
					readArg(cpu, 7) | 0,
					readArg(cpu, 8) >>> 0,
					readArg(cpu, 9) >>> 0,
				);
				returnStdcall(cpu, 0, 10);
				return true;
			}
			case 'glGenRenderbuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const rb = gl.createRenderbuffer();
						const id = rb ? this.nextId++ : 0;
						if (rb) this.renderbuffers.set(id, rb);
						mem.writeU32(ids + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteRenderbuffers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(ids + i * 4) >>> 0;
						const rb = this.renderbuffers.get(id);
						if (rb) {
							gl.deleteRenderbuffer(rb);
							this.renderbuffers.delete(id);
							this.renderbufferMeta.delete(id);
						}
						if (this.boundRenderbufferId === id) this.boundRenderbufferId = 0;
						if (this.glBoundRenderbufferId === id) this.glBoundRenderbufferId = null;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindRenderbuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				if (target === GL_RENDERBUFFER) {
					this.boundRenderbufferId = id;
					if (this.glBoundRenderbufferId === id) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					this.glBoundRenderbufferId = id;
				}
				gl.bindRenderbuffer(target, this.renderbuffers.get(id) ?? null);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glRenderbufferStorage': {
				const target = readArg(cpu, 0) >>> 0;
				let internalformat = readArg(cpu, 1) >>> 0;
				const width = readArg(cpu, 2) | 0;
				const height = readArg(cpu, 3) | 0;
				if (internalformat === 0x1908 /* GL_RGBA */) internalformat = gl.RGBA8;
				else if (internalformat === 0x1907 /* GL_RGB */) internalformat = gl.RGB8;
				if (this.boundRenderbufferId !== 0) {
					this.renderbufferMeta.set(this.boundRenderbufferId, { internalformat, width, height });
				}
				gl.renderbufferStorage(target, internalformat, width, height);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glRenderbufferStorageMultisample': {
				const target = readArg(cpu, 0) >>> 0;
				const samples = readArg(cpu, 1) | 0;
				let internalformat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				if (internalformat === 0x1908 /* GL_RGBA */) internalformat = gl.RGBA8;
				else if (internalformat === 0x1907 /* GL_RGB */) internalformat = gl.RGB8;
				gl.renderbufferStorageMultisample(target, samples, internalformat, width, height);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glDrawBuffer': {
				const mode = readArg(cpu, 0) >>> 0;
				if (this.boundFramebufferId !== 0 && typeof gl.drawBuffers === 'function') {
					gl.drawBuffers([mode]);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDrawBuffers': {
				const n = Math.min(16, Math.max(0, readArg(cpu, 0) | 0));
				const pBufs = readArg(cpu, 1) >>> 0;
				if (n > 0 && pBufs !== 0 && typeof gl.drawBuffers === 'function') {
					const bufs: number[] = [];
					for (let i = 0; i < n; i++) bufs.push(mem.readU32(pBufs + i * 4) >>> 0);
					gl.drawBuffers(bufs);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glReadBuffer': {
				const mode = readArg(cpu, 0) >>> 0;
				if (typeof gl.readBuffer === 'function') gl.readBuffer(mode);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glPointSize': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glCompressedTexImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const internalformat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const border = readArg(cpu, 5) | 0;
				const imageSize = Math.max(0, readArg(cpu, 6) | 0);
				const pData = readArg(cpu, 7) >>> 0;
				if (pData !== 0 && imageSize > 0) {
					gl.compressedTexImage2D(target, level, internalformat, width, height, border, mem.readBytes(pData, imageSize));
				}
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'glCompressedTexSubImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const xoffset = readArg(cpu, 2) | 0;
				const yoffset = readArg(cpu, 3) | 0;
				const width = readArg(cpu, 4) | 0;
				const height = readArg(cpu, 5) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const imageSize = Math.max(0, readArg(cpu, 7) | 0);
				const pData = readArg(cpu, 8) >>> 0;
				if (pData !== 0 && imageSize > 0) {
					gl.compressedTexSubImage2D(target, level, xoffset, yoffset, width, height, format, mem.readBytes(pData, imageSize));
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glGetVertexAttribiv': {
				const index = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					const attr = this.attribs.get(index);
					let val = 0;
					if (pname === 0x8622 /* GL_VERTEX_ATTRIB_ARRAY_ENABLED */) val = attr?.enabled ? 1 : 0;
					else if (pname === 0x8623 /* GL_VERTEX_ATTRIB_ARRAY_SIZE */) val = attr?.size ?? 4;
					else if (pname === 0x8624 /* GL_VERTEX_ATTRIB_ARRAY_STRIDE */) val = attr?.stride ?? 0;
					else if (pname === 0x8625 /* GL_VERTEX_ATTRIB_ARRAY_TYPE */) val = attr?.type ?? GL_FLOAT;
					else if (pname === 0x886a /* GL_VERTEX_ATTRIB_ARRAY_NORMALIZED */) val = attr?.normalized ? 1 : 0;
					else if (pname === 0x889f /* GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING */) val = attr?.bufferId ?? 0;
					mem.writeU32(pParams, val >>> 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetActiveUniform':
			case 'glGetActiveAttrib': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const index = readArg(cpu, 1) >>> 0;
				const bufSize = Math.max(0, readArg(cpu, 2) | 0);
				const pLength = readArg(cpu, 3) >>> 0;
				const pSize = readArg(cpu, 4) >>> 0;
				const pType = readArg(cpu, 5) >>> 0;
				const pName = readArg(cpu, 6) >>> 0;
				const info = prog
					? fn === 'glGetActiveUniform'
						? gl.getActiveUniform(prog, index)
						: gl.getActiveAttrib(prog, index)
					: null;
				if (info) {
					if (pSize !== 0) mem.writeU32(pSize, info.size >>> 0);
					if (pType !== 0) mem.writeU32(pType, info.type >>> 0);
					const encoded = sharedTextEncoder.encode(info.name);
					const copyLen = Math.min(encoded.length, Math.max(0, bufSize - 1));
					if (pLength !== 0) mem.writeU32(pLength, copyLen);
					if (pName !== 0 && bufSize > 0) {
						if (copyLen > 0) mem.writeBytes(pName, encoded.subarray(0, copyLen));
						mem.writeU8(pName + copyLen, 0);
					}
				} else {
					if (pLength !== 0) mem.writeU32(pLength, 0);
					if (pSize !== 0) mem.writeU32(pSize, 0);
					if (pType !== 0) mem.writeU32(pType, 0);
					if (pName !== 0 && bufSize > 0) mem.writeU8(pName, 0);
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'glGetFramebufferAttachmentParameteriv': {
				const target = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				const pname = readArg(cpu, 2) >>> 0;
				const pParams = readArg(cpu, 3) >>> 0;
				if (pParams !== 0) {
					const val = gl.getFramebufferAttachmentParameter(target, attachment, pname);
					mem.writeU32(pParams, typeof val === 'number' ? val | 0 : 0);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetRenderbufferParameteriv': {
				const target = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					const val = gl.getRenderbufferParameter(target, pname);
					mem.writeU32(pParams, typeof val === 'number' ? val | 0 : 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetTexParameteriv': {
				const target = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					const val = gl.getTexParameter(target, pname);
					mem.writeU32(pParams, typeof val === 'number' ? val | 0 : 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetBufferParameteriv': {
				const target = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					const val = gl.getBufferParameter(target, pname);
					mem.writeU32(pParams, typeof val === 'number' ? val | 0 : 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glVertexAttrib1f':
				gl.vertexAttrib1f(readArg(cpu, 0) >>> 0, bitsToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			case 'glVertexAttrib2f':
				gl.vertexAttrib2f(readArg(cpu, 0) >>> 0, bitsToF32(readArg(cpu, 1)), bitsToF32(readArg(cpu, 2)));
				returnStdcall(cpu, 0, 3);
				return true;
			case 'glVertexAttrib3f':
				gl.vertexAttrib3f(readArg(cpu, 0) >>> 0, bitsToF32(readArg(cpu, 1)), bitsToF32(readArg(cpu, 2)), bitsToF32(readArg(cpu, 3)));
				returnStdcall(cpu, 0, 4);
				return true;
			case 'glVertexAttrib4f':
				gl.vertexAttrib4f(readArg(cpu, 0) >>> 0, bitsToF32(readArg(cpu, 1)), bitsToF32(readArg(cpu, 2)), bitsToF32(readArg(cpu, 3)), bitsToF32(readArg(cpu, 4)));
				returnStdcall(cpu, 0, 5);
				return true;
			case 'glVertexAttrib4fv': {
				const idx = readArg(cpu, 0) >>> 0;
				const pV = readArg(cpu, 1) >>> 0;
				if (pV !== 0) {
					gl.vertexAttrib4f(idx, mem.readF32(pV), mem.readF32(pV + 4), mem.readF32(pV + 8), mem.readF32(pV + 12));
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGenVertexArrays': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const vao = gl.createVertexArray();
						const id = vao ? this.nextId++ : 0;
						if (vao) this.vaos.set(id, vao);
						mem.writeU32(ids + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteVertexArrays': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(ids + i * 4) >>> 0;
						const vao = this.vaos.get(id);
						if (vao) {
							gl.deleteVertexArray(vao);
							this.vaos.delete(id);
						}
						if (this.boundVaoId === id) this.boundVaoId = 0;
						if (this.glBoundVaoId === id) {
							this.glBoundVaoId = null;
							this.glBoundElementArrayBuffer = undefined;
							this.glAttribPointerState.clear();
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindVertexArray': {
				const id = readArg(cpu, 0) >>> 0;
				this.boundVaoId = id;
				if (this.glBoundVaoId !== id) {
					this.glBoundVaoId = id;
					// ELEMENT_ARRAY_BUFFER binding and attrib pointers belong to VAO state.
					this.glBoundElementArrayBuffer = undefined;
					this.glAttribPointerState.clear();
					gl.bindVertexArray(this.vaos.get(id) ?? null);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glEnableVertexAttribArray':
			case 'glDisableVertexAttribArray': {
				const index = readArg(cpu, 0) >>> 0;
				const enabled = fn === 'glEnableVertexAttribArray';
				const prev = this.attribs.get(index);
				if (prev) {
					if (prev.enabled === enabled) {
						returnStdcall(cpu, 0, 1);
						return true;
					}
					prev.enabled = enabled;
				} else {
					this.attribs.set(index, {
						enabled,
						size: 4,
						type: GL_FLOAT,
						normalized: false,
						stride: 0,
						pointer: 0,
						bufferId: 0,
						divisor: 0,
					});
				}
				if (enabled) gl.enableVertexAttribArray(index);
				else gl.disableVertexAttribArray(index);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glVertexAttribPointer': {
				const index = readArg(cpu, 0) >>> 0;
				const size = readArg(cpu, 1) | 0;
				const type = readArg(cpu, 2) >>> 0;
				const normalized = (readArg(cpu, 3) & 0xff) !== 0;
				const stride = readArg(cpu, 4) | 0;
				const pointer = readArg(cpu, 5) >>> 0;
				const prev = this.attribs.get(index);
				const bufId = this.boundArrayBufferId;
				this.attribs.set(index, {
					enabled: prev?.enabled ?? false,
					size,
					type,
					normalized,
					stride,
					pointer,
					bufferId: bufId,
					divisor: prev?.divisor ?? 0,
				});
				if (bufId !== 0) {
					const ptrCache = this.glAttribPointerState.get(index);
					if (
						!ptrCache ||
						ptrCache.size !== size ||
						ptrCache.type !== type ||
						ptrCache.normalized !== normalized ||
						ptrCache.stride !== stride ||
						ptrCache.pointer !== pointer ||
						ptrCache.bufferId !== bufId
					) {
						this.glAttribPointerState.set(index, {
							size,
							type,
							normalized,
							stride,
							pointer,
							bufferId: bufId,
						});
						gl.vertexAttribPointer(index, size, type, normalized, stride, pointer);
					}
				}
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'glVertexAttribDivisor': {
				const index = readArg(cpu, 0) >>> 0;
				const divisor = readArg(cpu, 1) >>> 0;
				const prev = this.attribs.get(index);
				if (prev) {
					if (prev.divisor === divisor) {
						returnStdcall(cpu, 0, 2);
						return true;
					}
					prev.divisor = divisor;
				}
				gl.vertexAttribDivisor(index, divisor);
				returnStdcall(cpu, 0, 2);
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
					const touched = this.prepareClientSideAttribs(mem, first + count - 1);
					const unboundFeedback = this.unbindFeedbackTextures();
					if (isInstanced) gl.drawArraysInstanced(mode, first, count, primCount);
					else gl.drawArrays(mode, first, count);
					if (unboundFeedback) this.restoreFeedbackTextures(unboundFeedback);
					if (touched) this.restoreArrayBuffer();
					this.drawCount++;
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
					let maxIdx = 0;
					let usedScratchIbo = false;
					let drawOffset = indicesPtr;
					if (this.boundElementArrayBufferId === 0 && indicesPtr !== 0) {
						const elemSize = indexType === GL_UNSIGNED_BYTE ? 1 : indexType === GL_UNSIGNED_SHORT ? 2 : 4;
						const rawIdx = mem.readBytes(indicesPtr, count * elemSize);
						for (let i = 0; i < count; i++) {
							const idx =
								elemSize === 1
									? rawIdx[i]
									: elemSize === 2
										? rawIdx[i * 2] | (rawIdx[i * 2 + 1] << 8)
										: (rawIdx[i * 4] |
												(rawIdx[i * 4 + 1] << 8) |
												(rawIdx[i * 4 + 2] << 16) |
												(rawIdx[i * 4 + 3] << 24)) >>>
											0;
							if (idx > maxIdx) maxIdx = idx;
						}
						if (!this.scratchIbo) {
							this.scratchIbo = gl.createBuffer()!;
							this.scratchIboCapacity = 0;
						}
						this.bindElementArrayBufferRaw(this.scratchIbo);
						const idxBytes = rawIdx.byteLength;
						const canSubData = typeof gl.bufferSubData === 'function';
						if (canSubData && idxBytes <= this.scratchIboCapacity) {
							gl.bufferSubData(GL_ELEMENT_ARRAY_BUFFER, 0, rawIdx);
						} else {
							const allocSize = Math.max(idxBytes, this.scratchIboCapacity > 0 ? this.scratchIboCapacity * 2 : 0);
							if (allocSize > idxBytes) {
								gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, allocSize, gl.STREAM_DRAW);
								if (canSubData) {
									gl.bufferSubData(GL_ELEMENT_ARRAY_BUFFER, 0, rawIdx);
								} else {
									gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, rawIdx, gl.STREAM_DRAW);
								}
								this.scratchIboCapacity = allocSize;
							} else {
								gl.bufferData(GL_ELEMENT_ARRAY_BUFFER, rawIdx, gl.STREAM_DRAW);
								this.scratchIboCapacity = idxBytes;
							}
						}
						usedScratchIbo = true;
						drawOffset = 0;
					} else {
						maxIdx = count - 1;
					}
					const touched = this.prepareClientSideAttribs(mem, maxIdx);
					const unboundFeedback = this.unbindFeedbackTextures();
					if (isInstanced) gl.drawElementsInstanced(mode, count, indexType, drawOffset, primCount);
					else gl.drawElements(mode, count, indexType, drawOffset);
					if (unboundFeedback) this.restoreFeedbackTextures(unboundFeedback);
					if (touched) this.restoreArrayBuffer();
					if (usedScratchIbo) {
						this.bindElementArrayBufferRaw(this.resolveWebGlBuffer(GL_ELEMENT_ARRAY_BUFFER, this.boundElementArrayBufferId));
					}
					this.drawCount++;
				}
				returnStdcall(cpu, 0, isInstanced ? 5 : 4);
				return true;
			}
			case 'glReadPixels': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = Math.max(0, readArg(cpu, 2) | 0);
				const height = Math.max(0, readArg(cpu, 3) | 0);
				const format = readArg(cpu, 4) >>> 0;
				const type = readArg(cpu, 5) >>> 0;
				const pPixels = readArg(cpu, 6) >>> 0;
				if (pPixels !== 0 && width > 0 && height > 0) {
					const out = new Uint8Array(width * height * 4);
					gl.readPixels(x, y, width, height, GL_RGBA, GL_UNSIGNED_BYTE, out);
					if (format === GL_BGRA_EXT && type === GL_UNSIGNED_BYTE) {
						for (let i = 0; i < out.length; i += 4) {
							const r = out[i];
							out[i] = out[i + 2];
							out[i + 2] = r;
						}
					}
					mem.writeBytes(pPixels, out);
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'glIsBuffer':
				returnStdcall(cpu, this.buffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsFramebuffer':
				returnStdcall(cpu, this.framebuffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsProgram':
				returnStdcall(cpu, this.programs.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsRenderbuffer':
				returnStdcall(cpu, this.renderbuffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsShader':
				returnStdcall(cpu, this.shaders.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsTexture':
				returnStdcall(cpu, this.textures.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			case 'glIsVertexArray':
				returnStdcall(cpu, this.vaos.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			default:
				return false;
		}
	}
}
