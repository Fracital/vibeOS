// Real browser WebGL2-backed OpenGL 3.2 Core bridge for Win32 opengl32.dll HLE.
//
// Forwards guest OpenGL 3.2 Core calls (such as Roblox Studio's DeviceGL backend)
// directly to a real host WebGL2RenderingContext (native GPU or browser ANGLE/SwiftShader),
// translating desktop GLSL 150 (#version 150) to GLSL ES 300 (#version 300 es) and
// presenting rendered frames back to the Win32 window compositor on SwapBuffers(hdc).

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

type ReadArgFn = (cpu: X86Cpu, index: number) => number;
type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);

function u32ToF32(v: number): number {
	u32View[0] = v >>> 0;
	return f32View[0];
}

function f32ToU32(v: number): number {
	f32View[0] = v;
	return u32View[0] >>> 0;
}

function readF64FromArgs(readArg: ReadArgFn, cpu: X86Cpu, loIndex: number): number {
	const buf = new ArrayBuffer(8);
	const dv = new DataView(buf);
	dv.setUint32(0, readArg(cpu, loIndex) >>> 0, true);
	dv.setUint32(4, readArg(cpu, loIndex + 1) >>> 0, true);
	return dv.getFloat64(0, true);
}

// Desktop GL constants that differ or need adaptation in WebGL2
const GL_NO_ERROR = 0;
const GL_VENDOR = 0x1f00;
const GL_RENDERER = 0x1f01;
const GL_VERSION = 0x1f02;
const GL_EXTENSIONS = 0x1f03;
const GL_SHADING_LANGUAGE_VERSION = 0x8b8c;
const GL_MAJOR_VERSION = 0x821b;
const GL_MINOR_VERSION = 0x821c;
const GL_NUM_EXTENSIONS = 0x821d;
const GL_MAX_SAMPLES = 0x8d57;
const GL_BGRA = 0x80e1;
const GL_BGR = 0x80e0;
const GL_RGBA = 0x1908;
const GL_RGB = 0x1907;
const GL_RED = 0x1903;
const GL_RG = 0x8227;
const GL_DEPTH_COMPONENT = 0x1902;
const GL_DEPTH_STENCIL = 0x84f9;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_UNSIGNED_SHORT = 0x1403;
const GL_UNSIGNED_INT = 0x1405;
const GL_FLOAT = 0x1406;
const GL_HALF_FLOAT = 0x140b;
const GL_UNSIGNED_INT_24_8 = 0x84fa;
const GL_FRAGMENT_SHADER = 0x8b30;
const GL_VERTEX_SHADER = 0x8b31;
const GL_SHADER_SOURCE_LENGTH = 0x8b88;
const GL_INFO_LOG_LENGTH = 0x8b84;
const GL_ALREADY_SIGNALED = 0x911a;
const GL_SIGNALED = 0x9119;
const GL_SYNC_STATUS = 0x9114;
const GL_QUERY_RESULT = 0x8866;
const GL_QUERY_RESULT_AVAILABLE = 0x8867;
const GL_TEXTURE_2D_MULTISAMPLE = 0x9100;
const GL_TEXTURE_2D = 0x0de1;
const GL_TEXTURE0 = 0x84c0;
const GL_FRAMEBUFFER_SRGB = 0x8db9;
const GL_MULTISAMPLE = 0x809d;
const GL_TEXTURE_CUBE_MAP_SEAMLESS = 0x884f;
const GL_PROGRAM_POINT_SIZE = 0x8642;
const GL_DEPTH_CLAMP = 0x864f;
const GL_DEBUG_OUTPUT = 0x92e0;
const GL_DEBUG_OUTPUT_SYNCHRONOUS = 0x8242;

// Desktop-only GL capabilities that WebGL2 does not accept in gl.enable()/gl.disable()
const WEBGL2_IGNORED_CAPS = new Set<number>([
	GL_FRAMEBUFFER_SRGB,
	GL_MULTISAMPLE,
	GL_TEXTURE_CUBE_MAP_SEAMLESS,
	GL_PROGRAM_POINT_SIZE,
	GL_DEPTH_CLAMP,
	GL_DEBUG_OUTPUT,
	GL_DEBUG_OUTPUT_SYNCHRONOUS,
	0x0b10, // GL_POINT_SMOOTH
	0x0b20, // GL_LINE_SMOOTH
	0x0b41, // GL_POLYGON_SMOOTH
	0x0de0, // GL_TEXTURE_1D
	0x0de1, // GL_TEXTURE_2D (not a cap in core/ES3)
	0x806f, // GL_TEXTURE_3D
	0x8513, // GL_TEXTURE_CUBE_MAP
]);

const REPORTED_EXTENSIONS = [
	'GL_ARB_framebuffer_object',
	'GL_ARB_vertex_buffer_object',
	'GL_ARB_vertex_array_object',
	'GL_ARB_shader_objects',
	'GL_ARB_vertex_shader',
	'GL_ARB_fragment_shader',
	'GL_ARB_texture_non_power_of_two',
	'GL_ARB_texture_float',
	'GL_ARB_half_float_pixel',
	'GL_ARB_half_float_vertex',
	'GL_ARB_instanced_arrays',
	'GL_ARB_draw_buffers',
	'GL_ARB_uniform_buffer_object',
	'GL_ARB_sync',
	'GL_ARB_map_buffer_range',
	'GL_ARB_sampler_objects',
	'GL_EXT_texture_compression_s3tc',
	'GL_EXT_texture_sRGB',
	'GL_EXT_texture_filter_anisotropic',
	'GL_EXT_bgra',
];

export const ROBLOX_STUDIO_GRAPHICS_VAS = {
	FFLAG_DEBUG_GRAPHICS_PREFER_D3D11: 0x0584b9f8,
	FFLAG_DEBUG_GRAPHICS_PREFER_OPENGL: 0x0584ba00,
	FFLAG_DEBUG_GRAPHICS_DISABLE_D3D11: 0x0584f4dc,
	FFLAG_DEBUG_GRAPHICS_DISABLE_OPENGL: 0x0584f550,
	FFLAG_GRAPHICS_GL_DISABLE_ON_WINDOWS: 0x0584f560,
	CACHED_GRAPHICS_MODE: 0x05cb8b04,
} as const;

/**
 * Enables Roblox Studio 0.578's native OpenGL 3.2 Core backend (DeviceGL at 0x0122acd0)
 * in a resumed HLE1 snapshot whose baked GlobalSettings_13.xml had GraphicsMode=9 (NoGraphics)
 * and ClientAppSettings.json had FFlagDebugGraphicsDisableOpenGL=True.
 */
export function enableStudioOpenGLViewportFlags(mem: GuestMemory): void {
	mem.writeU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_PREFER_D3D11, 0);
	mem.writeU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_PREFER_OPENGL, 1);
	mem.writeU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_DISABLE_D3D11, 1);
	mem.writeU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_DEBUG_GRAPHICS_DISABLE_OPENGL, 0);
	mem.writeU8(ROBLOX_STUDIO_GRAPHICS_VAS.FFLAG_GRAPHICS_GL_DISABLE_ON_WINDOWS, 0);
	mem.writeU32(ROBLOX_STUDIO_GRAPHICS_VAS.CACHED_GRAPHICS_MODE, 4); // CRenderSettings::GraphicsMode::OpenGL
}

export const ROBLOX_STUDIO_QML_ENV_VAS = {
	FFLAG_STUDIO_USE_FSTRING_FOR_QML_ENV_VARIABLE: 0x05849b7c,
	FFLAG_STUDIO_IGNORE_QSG_RENDER_LOOP: 0x05830154,
} as const;

/**
 * Prevents Roblox Studio 0.578 (0x007914c0, called from 0x0078d52c) from overwriting
 * QSG_RENDER_LOOP with "basic" via qputenv at 0x00791898 (and QT_ANGLE_PLATFORM with
 * "d3d9" at 0x00791934) after menu-snapshot restore. Setting both flags takes the
 * 0x0079164d -> 0x007916f6 and 0x00791873 -> 0x007918ad branches so Qt5Quick sees the
 * host-supplied QSG_RENDER_LOOP value when QSGRenderLoop::instance() runs.
 */
export function enableStudioRespectHostQsgRenderLoopFlags(mem: GuestMemory): void {
	if (mem.isMapped(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_USE_FSTRING_FOR_QML_ENV_VARIABLE, 1)) {
		mem.writeU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_USE_FSTRING_FOR_QML_ENV_VARIABLE, 1);
	}
	if (mem.isMapped(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_IGNORE_QSG_RENDER_LOOP, 1)) {
		mem.writeU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_IGNORE_QSG_RENDER_LOOP, 1);
	}
}

export type WebGL2ContextFactory = (
	width: number,
	height: number,
) => { gl: WebGL2RenderingContext; canvas: HTMLCanvasElement | OffscreenCanvas } | null;

let customWebGL2Factory: WebGL2ContextFactory | null = null;

export function setWebGL2ContextFactory(factory: WebGL2ContextFactory | null): void {
	customWebGL2Factory = factory;
}

export function isHostWebGL2Available(): boolean {
	if (customWebGL2Factory) return true;
	if (typeof document !== 'undefined' && typeof document.createElement === 'function') return true;
	if (typeof OffscreenCanvas !== 'undefined') return true;
	return false;
}

function createHostWebGL2(
	width: number,
	height: number,
): { gl: WebGL2RenderingContext; canvas: HTMLCanvasElement | OffscreenCanvas } | null {
	if (customWebGL2Factory) {
		return customWebGL2Factory(width, height);
	}
	const attrs: WebGLContextAttributes = {
		alpha: true,
		depth: true,
		stencil: true,
		antialias: false,
		preserveDrawingBuffer: true,
		premultipliedAlpha: false,
	};
	let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
	let gl: WebGL2RenderingContext | null = null;
	if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
		const el = document.createElement('canvas');
		el.width = Math.max(1, width);
		el.height = Math.max(1, height);
		gl = el.getContext('webgl2', attrs);
		canvas = el;
	} else if (typeof OffscreenCanvas !== 'undefined') {
		const el = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
		gl = el.getContext('webgl2', attrs) as WebGL2RenderingContext | null;
		canvas = el;
	}
	if (!gl || !canvas) return null;
	// Enable common extensions used by Roblox Studio's DeviceGL
	gl.getExtension('EXT_color_buffer_float');
	gl.getExtension('EXT_color_buffer_half_float');
	gl.getExtension('OES_texture_float_linear');
	gl.getExtension('OES_texture_half_float_linear');
	gl.getExtension('WEBGL_compressed_texture_s3tc');
	gl.getExtension('WEBGL_compressed_texture_s3tc_srgb');
	gl.getExtension('EXT_texture_filter_anisotropic');
	return { gl, canvas };
}

/**
 * Translates desktop OpenGL GLSL (#version 150 / 130 / 140 / 330 or #version 110 / 120)
 * into valid WebGL2 GLSL ES 3.00 (#version 300 es).
 */
function rewriteTexelFetchSampleArg(src: string): string {
	const needle = 'texelFetch';
	let out = '';
	let i = 0;
	while (i < src.length) {
		const idx = src.indexOf(needle, i);
		if (idx === -1) {
			out += src.slice(i);
			break;
		}
		const prev = idx > 0 ? src[idx - 1] : '';
		if (/[A-Za-z0-9_]/.test(prev)) {
			out += src.slice(i, idx + needle.length);
			i = idx + needle.length;
			continue;
		}
		let p = idx + needle.length;
		while (p < src.length && /\s/.test(src[p])) p++;
		if (src[p] !== '(') {
			out += src.slice(i, p);
			i = p;
			continue;
		}
		let depth = 1;
		let j = p + 1;
		const commas: number[] = [];
		while (j < src.length && depth > 0) {
			const ch = src[j];
			if (ch === '(') depth++;
			else if (ch === ')') depth--;
			else if (ch === ',' && depth === 1) commas.push(j);
			j++;
		}
		if (depth === 0 && commas.length === 2) {
			out += src.slice(i, commas[1] + 1) + ' 0)';
			i = j;
		} else {
			out += src.slice(i, j);
			i = j;
		}
	}
	return out;
}

export function translateGlslToWebGL2(
	source: string,
	isFragment: boolean,
	fragDataLocations?: ReadonlyMap<string, number>,
): string {
	let src = source.replace(/\r\n/g, '\n');

	// Strip existing #version directive and detect legacy GLSL 110/120
	let versionNum = 150;
	src = src.replace(/^\s*#version\s+(\d+)[^\n]*\n?/, (_m, v) => {
		versionNum = Number.parseInt(v, 10) || 150;
		return '';
	});

	// Already ES 300
	if (source.includes('#version 300 es')) {
		return source;
	}

	// Legacy GLSL 110/120 translation
	if (versionNum < 130) {
		if (isFragment) {
			src = src.replace(/\bvarying\b/g, 'in');
			src = src.replace(/\btexture2D\s*\(/g, 'texture(');
			src = src.replace(/\btextureCube\s*\(/g, 'texture(');
			src = src.replace(/\btexture3D\s*\(/g, 'texture(');
			if (src.includes('gl_FragData[0]') || src.includes('gl_FragColor')) {
				src = 'layout(location = 0) out vec4 _vibe_fragOut0;\n' + src;
				src = src.replace(/\bgl_FragData\s*\[\s*0\s*\]/g, '_vibe_fragOut0');
				src = src.replace(/\bgl_FragColor\b/g, '_vibe_fragOut0');
			}
		} else {
			src = src.replace(/\battribute\b/g, 'in');
			src = src.replace(/\bvarying\b/g, 'out');
		}
	}

	// Replace desktop sampler2DMS with sampler2D (WebGL2 has no multisample textures)
	if (src.includes('sampler2DMS')) {
		src = src.replace(/\bsampler2DMS\b/g, 'sampler2D');
		// texelFetch(tex, coord, sampleIdx) -> texelFetch(tex, coord, 0) using
		// balanced parenthesis matching so nested calls like ivec2(a, b) stay intact.
		src = rewriteTexelFetchSampleArg(src);
	}

	// Strip desktop-only layout(binding = N) qualifiers (invalid in GLSL ES 3.00).
	if (src.includes('layout')) {
		src = src.replace(/layout\s*\(([^)]*)\)/g, (_full, inner: string) => {
			if (!/\bbinding\s*=/.test(inner)) return _full;
			const parts = inner
				.split(',')
				.map((p) => p.trim())
				.filter((p) => p.length > 0 && !/^binding\s*=/.test(p));
			return parts.length > 0 ? `layout(${parts.join(', ')})` : '';
		});
	}

	// In WebGL2 ES 3.00 fragment shaders, multiple output variables require explicit
	// layout(location = N) qualifiers. Apply glBindFragDataLocation bindings if provided,
	// or auto-assign sequential locations when multiple fragment outputs are declared.
	if (isFragment) {
		const outMatches: Array<{ full: string; type: string; name: string }> = [];
		const outRe = /^(\s*)(?:layout\s*\([^)]*\)\s*)?out\s+((?:highp|mediump|lowp)?\s*(?:vec[234]|ivec[234]|uvec[234]|float|int|uint))\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gm;
		let m: RegExpExecArray | null;
		while ((m = outRe.exec(src)) !== null) {
			if (!m[0].includes('layout')) {
				outMatches.push({ full: m[0], type: m[2].trim(), name: m[3] });
			}
		}
		if (outMatches.length > 0 && (outMatches.length > 1 || (fragDataLocations && fragDataLocations.size > 0))) {
			let nextLoc = 0;
			const usedLocs = new Set<number>();
			if (fragDataLocations) {
				for (const loc of fragDataLocations.values()) usedLocs.add(loc);
			}
			for (const om of outMatches) {
				let loc = fragDataLocations?.get(om.name);
				if (loc === undefined) {
					while (usedLocs.has(nextLoc)) nextLoc++;
					loc = nextLoc++;
					usedLocs.add(loc);
				}
				src = src.replace(om.full, `layout(location = ${loc}) out ${om.type} ${om.name};`);
			}
		}
	}

	const header = [
		'#version 300 es',
		'precision highp float;',
		'precision highp int;',
		'precision highp sampler2D;',
		'precision highp samplerCube;',
		'precision highp sampler3D;',
		'precision highp sampler2DArray;',
		'precision highp isampler3D;',
		'precision highp sampler2DShadow;',
	].join('\n');

	return `${header}\n${src}`;
}

function mapInternalFormat(internalFormat: number, format: number, type: number): number {
	switch (internalFormat) {
		case 0x1908: // GL_RGBA
			return type === GL_HALF_FLOAT ? 0x881a : type === GL_FLOAT ? 0x8814 : 0x8058; // RGBA8
		case 0x1907: // GL_RGB
			return type === GL_HALF_FLOAT ? 0x881b : type === GL_FLOAT ? 0x8815 : 0x8051; // RGB8
		case 0x1903: // GL_RED
			return 0x8229; // R8
		case 0x8227: // GL_RG
			return 0x822b; // RG8
		case 0x1902: // GL_DEPTH_COMPONENT
			return 0x81a6; // DEPTH_COMPONENT24
		case 0x84f9: // GL_DEPTH_STENCIL
			return 0x88f0; // DEPTH24_STENCIL8
		case 0x80e1: // GL_BGRA
			return 0x8058; // RGBA8
		case 0x8059: // GL_RGB10_A2
			return 0x8059;
		case 0x8c3a: // GL_R11F_G11F_B10F
			return 0x8c3a;
		case 0x8c3d: // GL_RGB9_E5
			return 0x8c3d;
		case 0x8c43: // GL_SRGB8_ALPHA8
			return 0x8c43;
		case 0x8c41: // GL_SRGB8
			return 0x8c41;
		case 0x8c40: // GL_SRGB
			return 0x8c41;
		case 0x8c42: // GL_SRGB_ALPHA
			return 0x8c43;
		case 4:
			return 0x8058; // legacy 4 -> RGBA8
		case 3:
			return 0x8051; // legacy 3 -> RGB8
		default:
			if (format === GL_DEPTH_COMPONENT && internalFormat === 0x81a5) return 0x81a5; // DEPTH_COMPONENT16
			return internalFormat;
	}
}

function inferFormatAndType(internalFormat: number): { format: number; type: number } {
	switch (internalFormat) {
		case 0x8229: return { format: GL_RED, type: GL_UNSIGNED_BYTE }; // R8
		case 0x822d: return { format: GL_RED, type: GL_HALF_FLOAT }; // R16F
		case 0x822e: return { format: GL_RED, type: GL_FLOAT }; // R32F
		case 0x822b: return { format: GL_RG, type: GL_UNSIGNED_BYTE }; // RG8
		case 0x822f: return { format: GL_RG, type: GL_HALF_FLOAT }; // RG16F
		case 0x8230: return { format: GL_RG, type: GL_FLOAT }; // RG32F
		case 0x8051: case 0x8c41: return { format: GL_RGB, type: GL_UNSIGNED_BYTE }; // RGB8 / SRGB8
		case 0x881b: return { format: GL_RGB, type: GL_HALF_FLOAT }; // RGB16F
		case 0x8815: return { format: GL_RGB, type: GL_FLOAT }; // RGB32F
		case 0x8c3a: return { format: GL_RGB, type: 0x8c3b }; // R11F_G11F_B10F
		case 0x8c3d: return { format: GL_RGB, type: 0x8c3e }; // RGB9_E5
		case 0x8059: return { format: GL_RGBA, type: 0x8368 }; // RGB10_A2
		case 0x881a: return { format: GL_RGBA, type: GL_HALF_FLOAT }; // RGBA16F
		case 0x8814: return { format: GL_RGBA, type: GL_FLOAT }; // RGBA32F
		case 0x81a5: return { format: GL_DEPTH_COMPONENT, type: GL_UNSIGNED_SHORT }; // DEPTH_COMPONENT16
		case 0x81a6: return { format: GL_DEPTH_COMPONENT, type: GL_UNSIGNED_INT }; // DEPTH_COMPONENT24
		case 0x8cac: return { format: GL_DEPTH_COMPONENT, type: GL_FLOAT }; // DEPTH_COMPONENT32F
		case 0x88f0: return { format: GL_DEPTH_STENCIL, type: GL_UNSIGNED_INT_24_8 }; // DEPTH24_STENCIL8
		case 0x8cad: return { format: GL_DEPTH_STENCIL, type: 0x8dad }; // DEPTH32F_STENCIL8
		default: return { format: GL_RGBA, type: GL_UNSIGNED_BYTE };
	}
}

function bytesPerPixel(format: number, type: number): number {
	if (type === GL_UNSIGNED_INT_24_8) return 4;
	if (type === 0x8363 /* UNSIGNED_SHORT_5_6_5 */ || type === 0x8033 /* UNSIGNED_SHORT_4_4_4_4 */ || type === 0x8034 /* UNSIGNED_SHORT_5_5_5_1 */) return 2;
	if (type === 0x8368 /* UNSIGNED_INT_2_10_10_10_REV */ || type === 0x8c3b /* UNSIGNED_INT_10F_11F_11F_REV */) return 4;
	const comps =
		format === GL_RGBA || format === GL_BGRA || format === 0x8d99 /* RGBA_INTEGER */
			? 4
			: format === GL_RGB || format === GL_BGR || format === 0x8d98 /* RGB_INTEGER */
				? 3
				: format === GL_RG || format === 0x8228 /* RG_INTEGER */
					? 2
					: 1;
	const compBytes =
		type === GL_FLOAT || type === GL_UNSIGNED_INT || type === 0x1404 /* INT */
			? 4
			: type === GL_HALF_FLOAT || type === GL_UNSIGNED_SHORT || type === 0x1402 /* SHORT */
				? 2
				: 1;
	return comps * compBytes;
}

function convertTexturePixels(
	mem: GuestMemory,
	ptr: number,
	width: number,
	height: number,
	depth: number,
	format: number,
	type: number,
): { format: number; data: ArrayBufferView | null } {
	let outFormat = format;
	let swizzleBgra = false;
	if (format === GL_BGRA) {
		outFormat = GL_RGBA;
		swizzleBgra = true;
	} else if (format === GL_BGR) {
		outFormat = GL_RGB;
		swizzleBgra = true;
	}
	if (ptr === 0) return { format: outFormat, data: null };
	const bpp = bytesPerPixel(outFormat, type);
	const byteLen = Math.max(0, width * height * depth * bpp);
	if (byteLen === 0) return { format: outFormat, data: null };
	const raw = new Uint8Array(mem.readBytes(ptr, byteLen));
	if (swizzleBgra && type === GL_UNSIGNED_BYTE) {
		const step = outFormat === GL_RGBA ? 4 : 3;
		for (let i = 0; i + 2 < raw.length; i += step) {
			const tmp = raw[i];
			raw[i] = raw[i + 2];
			raw[i + 2] = tmp;
		}
	}
	if (type === GL_FLOAT) {
		return { format: outFormat, data: new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2) };
	}
	if (type === GL_UNSIGNED_INT || type === GL_UNSIGNED_INT_24_8 || type === 0x8368 || type === 0x8c3b) {
		return { format: outFormat, data: new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2) };
	}
	if (type === GL_UNSIGNED_SHORT || type === GL_HALF_FLOAT || type === 0x8363 || type === 0x8033 || type === 0x8034) {
		return { format: outFormat, data: new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1) };
	}
	if (type === 0x1404 /* GL_INT */) {
		return { format: outFormat, data: new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2) };
	}
	if (type === 0x1402 /* GL_SHORT */) {
		return { format: outFormat, data: new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1) };
	}
	if (type === 0x1400 /* GL_BYTE */) {
		return { format: outFormat, data: new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
	}
	return { format: outFormat, data: raw };
}

export interface WglShaderSnapshot {
	id: number;
	type: number;
	source: string;
	compiled: boolean;
}

export interface WglProgramSnapshot {
	id: number;
	attachedShaders: number[];
	attribLocations: Array<[string, number]>;
	fragDataLocations: Array<[string, number]>;
	linked: boolean;
}

export interface WglContextSnapshot {
	handle: number;
	hdc: number;
	width: number;
	height: number;
	nextGlObjectId: number;
	sharedGroupId: number;
}

export interface WglFramebufferAttachmentSnapshot {
	attachment: number;
	kind: 'texture2d' | 'textureLayer' | 'renderbuffer';
	target: number;
	objectId: number;
	level?: number;
	layer?: number;
}

export interface WglFramebufferSnapshot {
	id: number;
	attachments: WglFramebufferAttachmentSnapshot[];
	drawBuffers?: number[];
}

export interface WglRenderbufferSnapshot {
	id: number;
	target: number;
	internalFormat: number;
	width: number;
	height: number;
	samples: number;
}

export interface WglTextureParamSnapshot {
	pname: number;
	value: number;
	isFloat?: boolean;
}

export interface WglTextureSnapshot {
	id: number;
	target: number;
	internalFormat: number;
	width: number;
	height: number;
	depth?: number;
	levels: number;
	storage?: 'immutable2d' | 'immutable3d' | 'mutable2d';
	params: WglTextureParamSnapshot[];
}

export interface WglBufferSnapshot {
	id: number;
	target: number;
	size: number;
	shadow?: number[] | Uint8Array;
}

export interface WglSamplerParamSnapshot {
	pname: number;
	value: number;
	isFloat?: boolean;
}

export interface WglSamplerSnapshot {
	id: number;
	params: WglSamplerParamSnapshot[];
}

export interface WglBridgeStateSnapshot {
	nextId: number;
	shaders: WglShaderSnapshot[];
	programs: WglProgramSnapshot[];
	vaos: number[];
	boundVao: number;
	framebuffers?: WglFramebufferSnapshot[];
	renderbuffers?: WglRenderbufferSnapshot[];
	textures?: WglTextureSnapshot[];
	buffers?: WglBufferSnapshot[];
	samplers?: WglSamplerSnapshot[];
}

export interface WglStateSnapshot {
	nextGlHandle: number;
	currentGlHandle: number;
	currentGlDc: number;
	contexts: WglContextSnapshot[];
	shaders: WglShaderSnapshot[];
	programs: WglProgramSnapshot[];
	vaos: number[];
	boundVao: number;
	nextGlObjectId: number;
	bridgeState?: WglBridgeStateSnapshot;
}

interface ShaderRecord {
	glShader: WebGLShader;
	type: number;
	originalSource: string;
	translatedSource: string;
	compiled: boolean;
}

interface ProgramRecord {
	glProgram: WebGLProgram;
	attachedShaders: number[];
	attribLocations: Map<string, number>;
	fragDataLocations: Map<string, number>;
	uniformLocations: Map<number, WebGLUniformLocation>;
	nextUniformId: number;
	linked: boolean;
}

interface MappedBufferRecord {
	target: number;
	bufferId: number;
	guestPtr: number;
	offset: number;
	length: number;
	access: number;
}

export class WebGL2OpenGLBridge {
	readonly gl: WebGL2RenderingContext;
	readonly canvas: HTMLCanvasElement | OffscreenCanvas;
	width: number;
	height: number;

	private nextId = 1;
	private readonly buffers = new Map<number, WebGLBuffer>();
	private readonly bufferSizes = new Map<number, number>();
	private readonly bufferShadow = new Map<number, Uint8Array>();
	private readonly bufferTargets = new Map<number, number>();
	private readonly boundBuffers = new Map<number, number>();
	private readonly mappedBuffers = new Map<number, MappedBufferRecord>();

	private readonly textures = new Map<number, WebGLTexture>();
	private readonly allocatedTextures = new Set<number>();
	private readonly boundTextures = new Map<string, number>();
	private readonly textureMeta = new Map<number, {
		target: number;
		internalFormat: number;
		width: number;
		height: number;
		depth?: number;
		levels: number;
		storage?: 'immutable2d' | 'immutable3d' | 'mutable2d';
		params: Map<number, { value: number; isFloat?: boolean }>;
	}>();
	private activeTextureUnit = 0;
	private readonly framebuffers = new Map<number, WebGLFramebuffer>();
	private readonly framebufferMeta = new Map<number, {
		attachments: Map<number, WglFramebufferAttachmentSnapshot>;
		drawBuffers?: number[];
	}>();
	private readonly renderbuffers = new Map<number, WebGLRenderbuffer>();
	private readonly renderbufferMeta = new Map<number, {
		target: number;
		internalFormat: number;
		width: number;
		height: number;
		samples: number;
	}>();
	private boundRenderbuffer = 0;
	private readonly shaders = new Map<number, ShaderRecord>();
	private readonly programs = new Map<number, ProgramRecord>();
	private readonly vaos = new Map<number, WebGLVertexArrayObject>();
	private readonly queries = new Map<number, WebGLQuery>();
	private readonly syncs = new Map<number, WebGLSync | true>();
	private readonly samplers = new Map<number, WebGLSampler>();
	private readonly samplerMeta = new Map<number, Map<number, { value: number; isFloat?: boolean }>>();

	private activeProgramId = 0;
	private boundVao = 0;
	private boundDrawFbo = 0;
	private boundReadFbo = 0;
	private readonly loggedDrawFboPx = new Set<number>();
	private lastGlFn = '';
	private loggedP551 = false;
	private readonly stringCache = new Map<number, number>();
	private readbackBuf: Uint8Array;
	private presentBuf: Uint8Array;
	public drawCallCount = 0;
	public swapCount = 0;
	public shaderCompileCount = 0;
	public shaderCompileErrors: string[] = [];
	public programLinkErrors: string[] = [];
	public glErrors: string[] = [];
	public frameDebug: string[] = [];
	private disposed = false;

	private constructor(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement | OffscreenCanvas, width: number, height: number) {
		this.gl = gl;
		this.canvas = canvas;
		this.width = Math.max(1, width);
		this.height = Math.max(1, height);
		this.readbackBuf = new Uint8Array(this.width * this.height * 4);
		this.presentBuf = new Uint8Array(this.width * this.height * 4);
	}

	static tryCreate(width: number, height: number): WebGL2OpenGLBridge | null {
		const created = createHostWebGL2(width, height);
		if (!created) return null;
		return new WebGL2OpenGLBridge(created.gl, created.canvas, width, height);
	}

	getStats(): {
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
	} {
		return {
			active: !this.disposed,
			width: this.width,
			height: this.height,
			drawCallCount: this.drawCallCount,
			swapCount: this.swapCount,
			shaderCompileCount: this.shaderCompileCount,
			shaderCompileErrors: [...this.shaderCompileErrors],
			programLinkErrors: [...this.programLinkErrors],
			glErrors: [...this.glErrors],
			frameDebug: [...this.frameDebug],
		};
	}

	private computeMaxObjectId(): number {
		let maxId = Math.max(0, this.nextId - 1);
		const track = (id: number) => {
			const v = id >>> 0;
			if (v > maxId) maxId = v;
		};
		for (const id of this.shaders.keys()) track(id);
		for (const id of this.programs.keys()) track(id);
		for (const id of this.vaos.keys()) track(id);
		for (const id of this.buffers.keys()) track(id);
		for (const id of this.textures.keys()) track(id);
		for (const id of this.framebuffers.keys()) track(id);
		for (const id of this.renderbuffers.keys()) track(id);
		for (const id of this.queries.keys()) track(id);
		for (const id of this.syncs.keys()) track(id);
		for (const id of this.samplers.keys()) track(id);
		return maxId;
	}

	exportWglState(): WglBridgeStateSnapshot {
		const shaders: WglShaderSnapshot[] = [];
		for (const [id, rec] of this.shaders.entries()) {
			shaders.push({
				id: id >>> 0,
				type: rec.type >>> 0,
				source: rec.originalSource,
				compiled: rec.compiled,
			});
		}
		const programs: WglProgramSnapshot[] = [];
		for (const [id, rec] of this.programs.entries()) {
			programs.push({
				id: id >>> 0,
				attachedShaders: rec.attachedShaders.map((s) => s >>> 0),
				attribLocations: Array.from(rec.attribLocations.entries()).map(([k, v]) => [k, v >>> 0] as [string, number]),
				fragDataLocations: Array.from(rec.fragDataLocations.entries()).map(([k, v]) => [k, v >>> 0] as [string, number]),
				linked: rec.linked,
			});
		}
		const vaos = Array.from(this.vaos.keys()).map((id) => id >>> 0);
		const framebuffers: WglFramebufferSnapshot[] = [];
		for (const id of this.framebuffers.keys()) {
			const meta = this.framebufferMeta.get(id);
			const fbSnap: WglFramebufferSnapshot = {
				id: id >>> 0,
				attachments: meta
					? Array.from(meta.attachments.values()).map((a) => ({ ...a }))
					: [],
			};
			if (meta?.drawBuffers) fbSnap.drawBuffers = [...meta.drawBuffers];
			framebuffers.push(fbSnap);
		}
		const renderbuffers: WglRenderbufferSnapshot[] = [];
		for (const id of this.renderbuffers.keys()) {
			const meta = this.renderbufferMeta.get(id);
			renderbuffers.push({
				id: id >>> 0,
				target: (meta?.target ?? 0) >>> 0,
				internalFormat: (meta?.internalFormat ?? 0) >>> 0,
				width: meta?.width ?? 0,
				height: meta?.height ?? 0,
				samples: meta?.samples ?? 0,
			});
		}
		const textures: WglTextureSnapshot[] = [];
		for (const id of this.textures.keys()) {
			const meta = this.textureMeta.get(id);
			const texSnap: WglTextureSnapshot = {
				id: id >>> 0,
				target: (meta?.target ?? 0) >>> 0,
				internalFormat: (meta?.internalFormat ?? 0) >>> 0,
				width: meta?.width ?? 0,
				height: meta?.height ?? 0,
				levels: meta?.levels ?? 0,
				params: meta
					? Array.from(meta.params.entries()).map(([pname, p]) => ({
						pname: pname >>> 0,
						value: p.value,
						...(p.isFloat ? { isFloat: true } : {}),
					}))
					: [],
			};
			if (meta?.depth !== undefined) texSnap.depth = meta.depth;
			if (meta?.storage !== undefined) texSnap.storage = meta.storage;
			textures.push(texSnap);
		}
		const buffers: WglBufferSnapshot[] = [];
		for (const id of this.buffers.keys()) {
			const shadow = this.bufferShadow.get(id);
			const bufSnap: WglBufferSnapshot = {
				id: id >>> 0,
				target: (this.bufferTargets.get(id) ?? 0) >>> 0,
				size: this.bufferSizes.get(id) ?? 0,
			};
			if (shadow) bufSnap.shadow = Array.from(shadow);
			buffers.push(bufSnap);
		}
		const samplers: WglSamplerSnapshot[] = [];
		for (const id of this.samplers.keys()) {
			const pmap = this.samplerMeta.get(id);
			samplers.push({
				id: id >>> 0,
				params: pmap
					? Array.from(pmap.entries()).map(([pname, p]) => ({
						pname: pname >>> 0,
						value: p.value,
						...(p.isFloat ? { isFloat: true } : {}),
					}))
					: [],
			});
		}
		return {
			nextId: this.computeMaxObjectId() + 1,
			shaders,
			programs,
			vaos,
			boundVao: this.boundVao >>> 0,
			framebuffers,
			renderbuffers,
			textures,
			buffers,
			samplers,
		};
	}

	importWglState(state: WglBridgeStateSnapshot | null | undefined): void {
		if (!state || this.disposed) return;
		const gl = this.gl;

		for (const prog of this.programs.values()) {
			gl.deleteProgram?.(prog.glProgram);
		}
		this.programs.clear();
		for (const sh of this.shaders.values()) {
			gl.deleteShader?.(sh.glShader);
		}
		this.shaders.clear();
		for (const vao of this.vaos.values()) {
			gl.deleteVertexArray?.(vao);
		}
		this.vaos.clear();
		this.activeProgramId = 0;
		this.boundVao = 0;

		let maxId = Math.max(this.computeMaxObjectId(), Math.max(0, (state.nextId >>> 0) - 1));
		const trackId = (id: number) => {
			const v = id >>> 0;
			if (v > maxId) maxId = v;
		};

		for (const s of state.shaders ?? []) {
			const id = s.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			const type = s.type >>> 0;
			const glShader = gl.createShader?.(type);
			if (!glShader) continue;
			const originalSource = typeof s.source === 'string' ? s.source : '';
			let translatedSource = '';
			if (originalSource.length > 0) {
				translatedSource = translateGlslToWebGL2(originalSource, type === GL_FRAGMENT_SHADER);
				gl.shaderSource?.(glShader, translatedSource);
			}
			let compiled = false;
			if (s.compiled && originalSource.length > 0) {
				gl.compileShader?.(glShader);
				this.shaderCompileCount++;
				compiled = typeof gl.getShaderParameter === 'function'
					? Boolean(gl.getShaderParameter(glShader, gl.COMPILE_STATUS))
					: true;
				if (!compiled) {
					const log = gl.getShaderInfoLog?.(glShader) || 'unknown compile error';
					if (this.shaderCompileErrors.length < 32) {
						this.shaderCompileErrors.push(`shader ${id} (type=0x${type.toString(16)}): ${log}`);
					}
				}
			}
			this.shaders.set(id, { glShader, type, originalSource, translatedSource, compiled });
		}

		for (const p of state.programs ?? []) {
			const id = p.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			const glProgram = gl.createProgram?.();
			if (!glProgram) continue;
			const fragDataLocations = new Map<string, number>();
			for (const [name, loc] of p.fragDataLocations ?? []) {
				fragDataLocations.set(name, loc >>> 0);
			}
			const attribLocations = new Map<string, number>();
			for (const [name, loc] of p.attribLocations ?? []) {
				attribLocations.set(name, loc >>> 0);
			}
			const attachedShaders: number[] = [];
			for (const rawSid of p.attachedShaders ?? []) {
				const sid = rawSid >>> 0;
				trackId(sid);
				const sh = this.shaders.get(sid);
				if (sh) {
					gl.attachShader?.(glProgram, sh.glShader);
					if (!attachedShaders.includes(sid)) attachedShaders.push(sid);
				}
			}
			for (const [name, loc] of attribLocations.entries()) {
				gl.bindAttribLocation?.(glProgram, loc, name);
			}
			let linked = false;
			if (p.linked) {
				if (fragDataLocations.size > 0) {
					for (const sid of attachedShaders) {
						const sh = this.shaders.get(sid);
						if (sh && sh.type === GL_FRAGMENT_SHADER && sh.originalSource) {
							const updated = translateGlslToWebGL2(sh.originalSource, true, fragDataLocations);
							if (updated !== sh.translatedSource) {
								sh.translatedSource = updated;
								gl.shaderSource?.(sh.glShader, updated);
								gl.compileShader?.(sh.glShader);
							}
						}
					}
				}
				gl.linkProgram?.(glProgram);
				linked = typeof gl.getProgramParameter === 'function'
					? Boolean(gl.getProgramParameter(glProgram, gl.LINK_STATUS))
					: true;
				if (!linked && this.programLinkErrors.length < 16) {
					const log = gl.getProgramInfoLog?.(glProgram) || 'unknown link error';
					const attachedInfo = attachedShaders
						.map((sid) => {
							const sh = this.shaders.get(sid);
							return sh ? `${sid}(type=0x${sh.type.toString(16)},srcLen=${sh.originalSource.length})` : `${sid}(missing)`;
						})
						.join(',');
					this.programLinkErrors.push(`program ${id} [attached=${attachedInfo}]: ${log}`);
				}
			}
			this.programs.set(id, {
				glProgram,
				attachedShaders,
				fragDataLocations,
				attribLocations,
				uniformLocations: new Map(),
				nextUniformId: 1,
				linked,
			});
		}

		for (const rawVaoId of state.vaos ?? []) {
			const id = rawVaoId >>> 0;
			if (id === 0) continue;
			trackId(id);
			const vao = gl.createVertexArray?.();
			if (vao) this.vaos.set(id, vao);
		}
		if (state.buffers !== undefined) {
			for (const buf of this.buffers.values()) gl.deleteBuffer?.(buf);
			this.buffers.clear();
			this.bufferSizes.clear();
			this.bufferShadow.clear();
			this.bufferTargets.clear();
			this.boundBuffers.clear();
			for (const b of state.buffers) {
				const id = b.id >>> 0;
				if (id === 0) continue;
				trackId(id);
				const buf = gl.createBuffer?.();
				if (!buf) continue;
				this.buffers.set(id, buf);
				const target = (b.target ?? 0) >>> 0;
				const size = Math.max(0, b.size | 0);
				if (target !== 0) this.bufferTargets.set(id, target);
				this.bufferSizes.set(id, size);
				let shadowBytes: Uint8Array | undefined;
				if (b.shadow instanceof Uint8Array) {
					shadowBytes = new Uint8Array(b.shadow);
				} else if (Array.isArray(b.shadow)) {
					shadowBytes = new Uint8Array(b.shadow);
				}
				if (shadowBytes) this.bufferShadow.set(id, shadowBytes);
				if (target !== 0 && (shadowBytes?.byteLength || size > 0)) {
					gl.bindBuffer?.(target, buf);
					if (shadowBytes && shadowBytes.byteLength > 0) {
						gl.bufferData?.(target, shadowBytes, 0x88e8 /* GL_DYNAMIC_DRAW */);
					} else {
						gl.bufferData?.(target, size, 0x88e8 /* GL_DYNAMIC_DRAW */);
					}
				}
			}
		}
		if (state.textures !== undefined) {
			for (const tex of this.textures.values()) gl.deleteTexture?.(tex);
			this.textures.clear();
			this.allocatedTextures.clear();
			this.boundTextures.clear();
			this.textureMeta.clear();
			for (const t of state.textures) {
				const id = t.id >>> 0;
				if (id === 0) continue;
				trackId(id);
				const tex = gl.createTexture?.();
				if (!tex) continue;
				this.textures.set(id, tex);
				const target = (t.target ?? 0) >>> 0;
				const internalFormat = (t.internalFormat ?? 0) >>> 0;
				const width = Math.max(0, t.width | 0);
				const height = Math.max(0, t.height | 0);
				const depth = t.depth !== undefined ? Math.max(0, t.depth | 0) : undefined;
				const levels = Math.max(0, t.levels | 0);
				const params = new Map<number, { value: number; isFloat?: boolean }>();
				for (const p of t.params ?? []) {
					params.set(p.pname >>> 0, { value: p.value, ...(p.isFloat ? { isFloat: true } : {}) });
				}
				this.textureMeta.set(id, {
					target,
					internalFormat,
					width,
					height,
					...(depth !== undefined ? { depth } : {}),
					levels,
					...(t.storage !== undefined ? { storage: t.storage } : {}),
					params,
				});
				if (target !== 0) {
					gl.bindTexture?.(target, tex);
					if (width > 0 && height > 0) {
						if (t.storage === 'immutable3d' && depth && depth > 0 && typeof gl.texStorage3D === 'function') {
							gl.texStorage3D(target, Math.max(1, levels), internalFormat, width, height, depth);
							this.allocatedTextures.add(id);
						} else if (t.storage === 'immutable2d' && typeof gl.texStorage2D === 'function') {
							gl.texStorage2D(target, Math.max(1, levels), internalFormat, width, height);
							this.allocatedTextures.add(id);
						} else if (typeof gl.texImage2D === 'function') {
							const { format, type } = inferFormatAndType(internalFormat);
							if (target === 0x8513 /* GL_TEXTURE_CUBE_MAP */) {
								for (let face = 0x8515; face <= 0x851a; face++) {
									gl.texImage2D(face, 0, internalFormat, width, height, 0, format, type, null);
								}
							} else {
								gl.texImage2D(target, 0, internalFormat, width, height, 0, format, type, null);
							}
							this.allocatedTextures.add(id);
						}
					}
					for (const [pname, p] of params.entries()) {
						if (p.isFloat) gl.texParameterf?.(target, pname, p.value);
						else gl.texParameteri?.(target, pname, p.value | 0);
					}
				}
			}
		}
		if (state.renderbuffers !== undefined) {
			for (const rb of this.renderbuffers.values()) gl.deleteRenderbuffer?.(rb);
			this.renderbuffers.clear();
			this.renderbufferMeta.clear();
			this.boundRenderbuffer = 0;
			for (const r of state.renderbuffers) {
				const id = r.id >>> 0;
				if (id === 0) continue;
				trackId(id);
				const rb = gl.createRenderbuffer?.();
				if (!rb) continue;
				this.renderbuffers.set(id, rb);
				const target = (r.target ?? 0x8d41) >>> 0;
				const internalFormat = (r.internalFormat ?? 0) >>> 0;
				const width = Math.max(0, r.width | 0);
				const height = Math.max(0, r.height | 0);
				const samples = Math.max(0, r.samples | 0);
				this.renderbufferMeta.set(id, { target, internalFormat, width, height, samples });
				if (width > 0 && height > 0 && internalFormat !== 0) {
					gl.bindRenderbuffer?.(target, rb);
					if (samples > 1 && typeof gl.renderbufferStorageMultisample === 'function') {
						gl.renderbufferStorageMultisample(target, samples, internalFormat, width, height);
					} else {
						gl.renderbufferStorage?.(target, internalFormat, width, height);
					}
				}
			}
		}
		if (state.samplers !== undefined) {
			for (const s of this.samplers.values()) gl.deleteSampler?.(s);
			this.samplers.clear();
			this.samplerMeta.clear();
			for (const sp of state.samplers) {
				const id = sp.id >>> 0;
				if (id === 0) continue;
				trackId(id);
				const s = gl.createSampler?.();
				if (!s) continue;
				this.samplers.set(id, s);
				const pmap = new Map<number, { value: number; isFloat?: boolean }>();
				for (const p of sp.params ?? []) {
					pmap.set(p.pname >>> 0, { value: p.value, ...(p.isFloat ? { isFloat: true } : {}) });
					if (p.isFloat) gl.samplerParameterf?.(s, p.pname >>> 0, p.value);
					else gl.samplerParameteri?.(s, p.pname >>> 0, p.value | 0);
				}
				this.samplerMeta.set(id, pmap);
			}
		}
		if (state.framebuffers !== undefined) {
			for (const fb of this.framebuffers.values()) gl.deleteFramebuffer?.(fb);
			this.framebuffers.clear();
			this.framebufferMeta.clear();
			for (const f of state.framebuffers) {
				const id = f.id >>> 0;
				if (id === 0) continue;
				trackId(id);
				const fb = gl.createFramebuffer?.();
				if (!fb) continue;
				this.framebuffers.set(id, fb);
				const attachments = new Map<number, WglFramebufferAttachmentSnapshot>();
				const meta: { attachments: Map<number, WglFramebufferAttachmentSnapshot>; drawBuffers?: number[] } = {
					attachments,
				};
				if (f.drawBuffers) meta.drawBuffers = [...f.drawBuffers];
				this.framebufferMeta.set(id, meta);
				gl.bindFramebuffer?.(0x8d40 /* GL_FRAMEBUFFER */, fb);
				for (const att of f.attachments ?? []) {
					const attEnum = att.attachment >>> 0;
					const copy: WglFramebufferAttachmentSnapshot = {
						attachment: attEnum,
						kind: att.kind,
						target: att.target >>> 0,
						objectId: att.objectId >>> 0,
						...(att.level !== undefined ? { level: att.level | 0 } : {}),
						...(att.layer !== undefined ? { layer: att.layer | 0 } : {}),
					};
					attachments.set(attEnum, copy);
					if (copy.kind === 'texture2d') {
						gl.framebufferTexture2D?.(
							0x8d40,
							attEnum,
							copy.target,
							this.ensureTexture(copy.objectId),
							copy.level ?? 0,
						);
					} else if (copy.kind === 'textureLayer') {
						gl.framebufferTextureLayer?.(
							0x8d40,
							attEnum,
							this.ensureTexture(copy.objectId),
							copy.level ?? 0,
							copy.layer ?? 0,
						);
					} else if (copy.kind === 'renderbuffer') {
						gl.framebufferRenderbuffer?.(
							0x8d40,
							attEnum,
							copy.target || 0x8d41,
							this.ensureRenderbuffer(copy.objectId),
						);
					}
				}
				if (meta.drawBuffers && meta.drawBuffers.length > 0) {
					gl.drawBuffers?.(meta.drawBuffers);
				}
			}
			gl.bindFramebuffer?.(0x8d40 /* GL_FRAMEBUFFER */, null);
		}
		this.boundVao = state.boundVao >>> 0;
		if (this.boundVao !== 0 && this.vaos.has(this.boundVao)) {
			gl.bindVertexArray?.(this.vaos.get(this.boundVao) ?? null);
		}
		this.nextId = maxId + 1;
	}

	/**
	 * Non-destructively merges resources from another bridge snapshot into this live bridge.
	 * Existing shaders, programs, VAOs, buffers, textures, renderbuffers, samplers, and
	 * framebuffers (along with their live GPU handles and contents) are preserved untouched.
	 * Only entries whose IDs are not already present in this bridge are created and imported.
	 */
	mergeWglState(state: WglBridgeStateSnapshot | null | undefined): {
		nextId: number;
		importedCount: number;
		collidedShaders: number[];
		collidedPrograms: number[];
		collidedVaos: number[];
	} {
		const collidedShaders: number[] = [];
		const collidedPrograms: number[] = [];
		const collidedVaos: number[] = [];
		if (!state || this.disposed) {
			return {
				nextId: this.nextId,
				importedCount: 0,
				collidedShaders,
				collidedPrograms,
				collidedVaos,
			};
		}
		const gl = this.gl;
		let importedCount = 0;
		let maxId = Math.max(this.computeMaxObjectId(), Math.max(0, (state.nextId >>> 0) - 1));
		const trackId = (id: number) => {
			const v = id >>> 0;
			if (v > maxId) maxId = v;
		};

		const importedShaderIds = new Set<number>();
		for (const s of state.shaders ?? []) {
			const id = s.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.shaders.has(id)) {
				collidedShaders.push(id);
				continue;
			}
			const type = s.type >>> 0;
			const glShader = gl.createShader?.(type);
			if (!glShader) continue;
			const originalSource = typeof s.source === 'string' ? s.source : '';
			let translatedSource = '';
			if (originalSource.length > 0) {
				translatedSource = translateGlslToWebGL2(originalSource, type === GL_FRAGMENT_SHADER);
				gl.shaderSource?.(glShader, translatedSource);
			}
			let compiled = false;
			if (s.compiled && originalSource.length > 0) {
				gl.compileShader?.(glShader);
				this.shaderCompileCount++;
				compiled = typeof gl.getShaderParameter === 'function'
					? Boolean(gl.getShaderParameter(glShader, gl.COMPILE_STATUS))
					: true;
				if (!compiled) {
					const log = gl.getShaderInfoLog?.(glShader) || 'unknown compile error';
					if (this.shaderCompileErrors.length < 32) {
						this.shaderCompileErrors.push(`shader ${id} (type=0x${type.toString(16)}): ${log}`);
					}
				}
			}
			this.shaders.set(id, { glShader, type, originalSource, translatedSource, compiled });
			importedShaderIds.add(id);
			importedCount++;
		}

		const linkedImportedShaderIds = new Set<number>();
		for (const p of state.programs ?? []) {
			const id = p.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.programs.has(id)) {
				collidedPrograms.push(id);
				continue;
			}
			const glProgram = gl.createProgram?.();
			if (!glProgram) continue;
			const fragDataLocations = new Map<string, number>();
			for (const [name, loc] of p.fragDataLocations ?? []) {
				fragDataLocations.set(name, loc >>> 0);
			}
			const attribLocations = new Map<string, number>();
			for (const [name, loc] of p.attribLocations ?? []) {
				attribLocations.set(name, loc >>> 0);
			}
			const attachedShaders: number[] = [];
			for (const rawSid of p.attachedShaders ?? []) {
				const sid = rawSid >>> 0;
				trackId(sid);
				if (this.shaders.has(sid) && !attachedShaders.includes(sid)) {
					attachedShaders.push(sid);
				}
			}
			const tempShaders: WebGLShader[] = [];
			let linked = false;
			let variantFailed = false;
			try {
				for (const sid of attachedShaders) {
					const sh = this.shaders.get(sid);
					if (!sh) continue;
					let attachHandle: WebGLShader | null = sh.glShader;
					if (
						p.linked &&
						fragDataLocations.size > 0 &&
						sh.type === GL_FRAGMENT_SHADER &&
						sh.originalSource
					) {
						const updated = translateGlslToWebGL2(sh.originalSource, true, fragDataLocations);
						if (updated !== sh.translatedSource) {
							const isOwnedByImport = importedShaderIds.has(sid) && !linkedImportedShaderIds.has(sid);
							if (isOwnedByImport) {
								sh.translatedSource = updated;
								gl.shaderSource?.(sh.glShader, updated);
								gl.compileShader?.(sh.glShader);
								this.shaderCompileCount++;
								sh.compiled = typeof gl.getShaderParameter === 'function'
									? Boolean(gl.getShaderParameter(sh.glShader, gl.COMPILE_STATUS))
									: true;
								if (!sh.compiled) {
									const log = gl.getShaderInfoLog?.(sh.glShader) || 'unknown compile error';
									if (this.shaderCompileErrors.length < 32) {
										this.shaderCompileErrors.push(`shader ${sid} (type=0x${sh.type.toString(16)}): ${log}`);
									}
								}
							} else {
								// Never mutate/recompile primary-owned or already-linked shaders.
								// Compile a separately owned variant for linking this imported program.
								const tempShader = gl.createShader?.(sh.type);
								if (!tempShader) {
									attachHandle = null;
									variantFailed = true;
								} else {
									gl.shaderSource?.(tempShader, updated);
									gl.compileShader?.(tempShader);
									this.shaderCompileCount++;
									const tempCompiled = typeof gl.getShaderParameter === 'function'
										? Boolean(gl.getShaderParameter(tempShader, gl.COMPILE_STATUS))
										: true;
									if (!tempCompiled) {
										const log = gl.getShaderInfoLog?.(tempShader) || 'unknown compile error';
										if (this.shaderCompileErrors.length < 32) {
											this.shaderCompileErrors.push(`shader ${sid} (variant for program ${id}, type=0x${sh.type.toString(16)}): ${log}`);
										}
										variantFailed = true;
									}
									attachHandle = tempShader;
									tempShaders.push(tempShader);
								}
							}
						}
					}
					if (attachHandle) {
						gl.attachShader?.(glProgram, attachHandle);
					}
				}
				for (const [name, loc] of attribLocations.entries()) {
					gl.bindAttribLocation?.(glProgram, loc, name);
				}
				if (p.linked && !variantFailed) {
					gl.linkProgram?.(glProgram);
					linked = typeof gl.getProgramParameter === 'function'
						? Boolean(gl.getProgramParameter(glProgram, gl.LINK_STATUS))
						: true;
					if (linked) {
						for (const sid of attachedShaders) {
							if (importedShaderIds.has(sid)) linkedImportedShaderIds.add(sid);
						}
					}
					if (!linked && this.programLinkErrors.length < 16) {
						const log = gl.getProgramInfoLog?.(glProgram) || 'unknown link error';
						const attachedInfo = attachedShaders
							.map((sid) => {
								const sh = this.shaders.get(sid);
								return sh ? `${sid}(type=0x${sh.type.toString(16)},srcLen=${sh.originalSource.length})` : `${sid}(missing)`;
							})
							.join(',');
						this.programLinkErrors.push(`program ${id} [attached=${attachedInfo}]: ${log}`);
					}
				}
			} finally {
				for (const tempShader of tempShaders) {
					gl.detachShader?.(glProgram, tempShader);
					gl.deleteShader?.(tempShader);
				}
			}
			this.programs.set(id, {
				glProgram,
				attachedShaders,
				fragDataLocations,
				attribLocations,
				uniformLocations: new Map(),
				nextUniformId: 1,
				linked,
			});
			importedCount++;
		}

		for (const rawVaoId of state.vaos ?? []) {
			const id = rawVaoId >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.vaos.has(id)) {
				collidedVaos.push(id);
				continue;
			}
			const vao = gl.createVertexArray?.();
			if (vao) {
				this.vaos.set(id, vao);
				importedCount++;
			}
		}

		const touchedBufferTargets = new Set<number>();
		for (const b of state.buffers ?? []) {
			const id = b.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.buffers.has(id)) continue;
			const buf = gl.createBuffer?.();
			if (!buf) continue;
			this.buffers.set(id, buf);
			const target = (b.target ?? 0) >>> 0;
			const size = Math.max(0, b.size | 0);
			if (target !== 0) this.bufferTargets.set(id, target);
			this.bufferSizes.set(id, size);
			let shadowBytes: Uint8Array | undefined;
			if (b.shadow instanceof Uint8Array) {
				shadowBytes = new Uint8Array(b.shadow);
			} else if (Array.isArray(b.shadow)) {
				shadowBytes = new Uint8Array(b.shadow);
			}
			if (shadowBytes) this.bufferShadow.set(id, shadowBytes);
			if (target !== 0 && (shadowBytes?.byteLength || size > 0)) {
				touchedBufferTargets.add(target);
				gl.bindBuffer?.(target, buf);
				if (shadowBytes && shadowBytes.byteLength > 0) {
					gl.bufferData?.(target, shadowBytes, 0x88e8 /* GL_DYNAMIC_DRAW */);
				} else {
					gl.bufferData?.(target, size, 0x88e8 /* GL_DYNAMIC_DRAW */);
				}
			}
			importedCount++;
		}
		for (const target of touchedBufferTargets) {
			const prevId = this.boundBuffers.get(target) ?? 0;
			gl.bindBuffer?.(target, prevId !== 0 ? (this.buffers.get(prevId) ?? null) : null);
		}

		const touchedTextureTargets = new Set<number>();
		for (const t of state.textures ?? []) {
			const id = t.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.textures.has(id)) continue;
			const tex = gl.createTexture?.();
			if (!tex) continue;
			this.textures.set(id, tex);
			const target = (t.target ?? 0) >>> 0;
			const internalFormat = (t.internalFormat ?? 0) >>> 0;
			const width = Math.max(0, t.width | 0);
			const height = Math.max(0, t.height | 0);
			const depth = t.depth !== undefined ? Math.max(0, t.depth | 0) : undefined;
			const levels = Math.max(0, t.levels | 0);
			const params = new Map<number, { value: number; isFloat?: boolean }>();
			for (const p of t.params ?? []) {
				params.set(p.pname >>> 0, { value: p.value, ...(p.isFloat ? { isFloat: true } : {}) });
			}
			this.textureMeta.set(id, {
				target,
				internalFormat,
				width,
				height,
				...(depth !== undefined ? { depth } : {}),
				levels,
				...(t.storage !== undefined ? { storage: t.storage } : {}),
				params,
			});
			if (target !== 0) {
				touchedTextureTargets.add(target);
				gl.bindTexture?.(target, tex);
				if (width > 0 && height > 0) {
					if (t.storage === 'immutable3d' && depth && depth > 0 && typeof gl.texStorage3D === 'function') {
						gl.texStorage3D(target, Math.max(1, levels), internalFormat, width, height, depth);
						this.allocatedTextures.add(id);
					} else if (t.storage === 'immutable2d' && typeof gl.texStorage2D === 'function') {
						gl.texStorage2D(target, Math.max(1, levels), internalFormat, width, height);
						this.allocatedTextures.add(id);
					} else if (typeof gl.texImage2D === 'function') {
						const { format, type } = inferFormatAndType(internalFormat);
						if (target === 0x8513 /* GL_TEXTURE_CUBE_MAP */) {
							for (let face = 0x8515; face <= 0x851a; face++) {
								gl.texImage2D(face, 0, internalFormat, width, height, 0, format, type, null);
							}
						} else {
							gl.texImage2D(target, 0, internalFormat, width, height, 0, format, type, null);
						}
						this.allocatedTextures.add(id);
					}
				}
				for (const [pname, p] of params.entries()) {
					if (p.isFloat) gl.texParameterf?.(target, pname, p.value);
					else gl.texParameteri?.(target, pname, p.value | 0);
				}
			}
			importedCount++;
		}
		for (const target of touchedTextureTargets) {
			const prevId = this.boundTextures.get(this.boundTextureKey(target)) ?? 0;
			gl.bindTexture?.(target, prevId !== 0 ? (this.textures.get(prevId) ?? null) : null);
		}

		let touchedRenderbuffer = false;
		for (const r of state.renderbuffers ?? []) {
			const id = r.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.renderbuffers.has(id)) continue;
			const rb = gl.createRenderbuffer?.();
			if (!rb) continue;
			this.renderbuffers.set(id, rb);
			const target = (r.target ?? 0x8d41) >>> 0;
			const internalFormat = (r.internalFormat ?? 0) >>> 0;
			const width = Math.max(0, r.width | 0);
			const height = Math.max(0, r.height | 0);
			const samples = Math.max(0, r.samples | 0);
			this.renderbufferMeta.set(id, { target, internalFormat, width, height, samples });
			if (width > 0 && height > 0 && internalFormat !== 0) {
				touchedRenderbuffer = true;
				gl.bindRenderbuffer?.(target, rb);
				if (samples > 1 && typeof gl.renderbufferStorageMultisample === 'function') {
					gl.renderbufferStorageMultisample(target, samples, internalFormat, width, height);
				} else {
					gl.renderbufferStorage?.(target, internalFormat, width, height);
				}
			}
			importedCount++;
		}
		if (touchedRenderbuffer) {
			gl.bindRenderbuffer?.(
				0x8d41 /* GL_RENDERBUFFER */,
				this.boundRenderbuffer !== 0 ? (this.renderbuffers.get(this.boundRenderbuffer) ?? null) : null,
			);
		}

		for (const sp of state.samplers ?? []) {
			const id = sp.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.samplers.has(id)) continue;
			const s = gl.createSampler?.();
			if (!s) continue;
			this.samplers.set(id, s);
			const pmap = new Map<number, { value: number; isFloat?: boolean }>();
			for (const p of sp.params ?? []) {
				pmap.set(p.pname >>> 0, { value: p.value, ...(p.isFloat ? { isFloat: true } : {}) });
				if (p.isFloat) gl.samplerParameterf?.(s, p.pname >>> 0, p.value);
				else gl.samplerParameteri?.(s, p.pname >>> 0, p.value | 0);
			}
			this.samplerMeta.set(id, pmap);
			importedCount++;
		}

		let touchedFramebuffer = false;
		for (const f of state.framebuffers ?? []) {
			const id = f.id >>> 0;
			if (id === 0) continue;
			trackId(id);
			if (this.framebuffers.has(id)) continue;
			const fb = gl.createFramebuffer?.();
			if (!fb) continue;
			this.framebuffers.set(id, fb);
			const attachments = new Map<number, WglFramebufferAttachmentSnapshot>();
			const meta: { attachments: Map<number, WglFramebufferAttachmentSnapshot>; drawBuffers?: number[] } = {
				attachments,
			};
			if (f.drawBuffers) meta.drawBuffers = [...f.drawBuffers];
			this.framebufferMeta.set(id, meta);
			touchedFramebuffer = true;
			gl.bindFramebuffer?.(0x8d40 /* GL_FRAMEBUFFER */, fb);
			for (const att of f.attachments ?? []) {
				const attEnum = att.attachment >>> 0;
				const copy: WglFramebufferAttachmentSnapshot = {
					attachment: attEnum,
					kind: att.kind,
					target: att.target >>> 0,
					objectId: att.objectId >>> 0,
					...(att.level !== undefined ? { level: att.level | 0 } : {}),
					...(att.layer !== undefined ? { layer: att.layer | 0 } : {}),
				};
				attachments.set(attEnum, copy);
				if (copy.kind === 'texture2d') {
					gl.framebufferTexture2D?.(
						0x8d40,
						attEnum,
						copy.target,
						this.ensureTexture(copy.objectId),
						copy.level ?? 0,
					);
				} else if (copy.kind === 'textureLayer') {
					gl.framebufferTextureLayer?.(
						0x8d40,
						attEnum,
						this.ensureTexture(copy.objectId),
						copy.level ?? 0,
						copy.layer ?? 0,
					);
				} else if (copy.kind === 'renderbuffer') {
					gl.framebufferRenderbuffer?.(
						0x8d40,
						attEnum,
						copy.target || 0x8d41,
						this.ensureRenderbuffer(copy.objectId),
					);
				}
			}
			if (meta.drawBuffers && meta.drawBuffers.length > 0) {
				gl.drawBuffers?.(meta.drawBuffers);
			}
			importedCount++;
		}
		if (touchedFramebuffer) {
			if (this.boundDrawFbo === this.boundReadFbo) {
				gl.bindFramebuffer?.(
					0x8d40 /* GL_FRAMEBUFFER */,
					this.boundDrawFbo !== 0 ? (this.framebuffers.get(this.boundDrawFbo) ?? null) : null,
				);
			} else {
				gl.bindFramebuffer?.(
					0x8ca9 /* GL_DRAW_FRAMEBUFFER */,
					this.boundDrawFbo !== 0 ? (this.framebuffers.get(this.boundDrawFbo) ?? null) : null,
				);
				gl.bindFramebuffer?.(
					0x8ca8 /* GL_READ_FRAMEBUFFER */,
					this.boundReadFbo !== 0 ? (this.framebuffers.get(this.boundReadFbo) ?? null) : null,
				);
			}
		}

		this.nextId = Math.max(this.nextId, maxId + 1);
		return {
			nextId: this.nextId,
			importedCount,
			collidedShaders,
			collidedPrograms,
			collidedVaos,
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		const gl = this.gl;
		for (const prog of this.programs.values()) {
			gl.deleteProgram?.(prog.glProgram);
		}
		this.programs.clear();
		for (const sh of this.shaders.values()) {
			gl.deleteShader?.(sh.glShader);
		}
		this.shaders.clear();
		for (const tex of this.textures.values()) {
			gl.deleteTexture?.(tex);
		}
		this.textures.clear();
		this.allocatedTextures.clear();
		this.boundTextures.clear();
		this.textureMeta.clear();
		this.activeTextureUnit = 0;
		for (const buf of this.buffers.values()) {
			gl.deleteBuffer?.(buf);
		}
		this.buffers.clear();
		this.bufferSizes.clear();
		this.bufferShadow.clear();
		this.bufferTargets.clear();
		this.boundBuffers.clear();
		for (const fb of this.framebuffers.values()) {
			gl.deleteFramebuffer?.(fb);
		}
		this.framebuffers.clear();
		this.framebufferMeta.clear();
		for (const rb of this.renderbuffers.values()) {
			gl.deleteRenderbuffer?.(rb);
		}
		this.renderbuffers.clear();
		this.renderbufferMeta.clear();
		this.boundRenderbuffer = 0;
		for (const vao of this.vaos.values()) {
			gl.deleteVertexArray?.(vao);
		}
		this.vaos.clear();
		for (const q of this.queries.values()) {
			gl.deleteQuery?.(q);
		}
		this.queries.clear();
		for (const s of this.samplers.values()) {
			gl.deleteSampler?.(s);
		}
		this.samplers.clear();
		this.samplerMeta.clear();
		this.syncs.clear();
		this.loggedDrawFboPx.clear();
	}

	resize(width: number, height: number): void {
		const w = Math.max(1, Math.trunc(width));
		const h = Math.max(1, Math.trunc(height));
		if (w === this.width && h === this.height) return;
		this.width = w;
		this.height = h;
		this.canvas.width = w;
		this.canvas.height = h;
		this.readbackBuf = new Uint8Array(w * h * 4);
		this.presentBuf = new Uint8Array(w * h * 4);
	}

	/**
	 * Reads the current WebGL2 default framebuffer into a top-down RGBA Uint8Array.
	 */
	presentToRgba(): { rgba: Uint8Array; width: number; height: number } {
		const gl = this.gl;
		const w = this.width;
		const h = this.height;
		if (this.readbackBuf.length !== w * h * 4) {
			this.readbackBuf = new Uint8Array(w * h * 4);
			this.presentBuf = new Uint8Array(w * h * 4);
		}
		// Temporarily bind default framebuffer for readback if an offscreen FBO is currently bound
		const prevReadFbo = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
		const hasPixelStore = typeof gl.pixelStorei === 'function';
		const prevPackAlign = hasPixelStore ? (gl.getParameter(gl.PACK_ALIGNMENT) as number) : 1;
		const prevPackRowLen = hasPixelStore ? (gl.getParameter(gl.PACK_ROW_LENGTH) as number) : 0;
		const prevPackSkipRows = hasPixelStore ? (gl.getParameter(gl.PACK_SKIP_ROWS) as number) : 0;
		const prevPackSkipPixels = hasPixelStore ? (gl.getParameter(gl.PACK_SKIP_PIXELS) as number) : 0;
		if (prevReadFbo) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
		if (hasPixelStore) {
			if (prevPackAlign !== 1) gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
			if (prevPackRowLen !== 0) gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
			if (prevPackSkipRows !== 0) gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
			if (prevPackSkipPixels !== 0) gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0);
		}
		gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.readbackBuf);
		if (hasPixelStore) {
			if (prevPackAlign !== 1) gl.pixelStorei(gl.PACK_ALIGNMENT, prevPackAlign);
			if (prevPackRowLen !== 0) gl.pixelStorei(gl.PACK_ROW_LENGTH, prevPackRowLen);
			if (prevPackSkipRows !== 0) gl.pixelStorei(gl.PACK_SKIP_ROWS, prevPackSkipRows);
			if (prevPackSkipPixels !== 0) gl.pixelStorei(gl.PACK_SKIP_PIXELS, prevPackSkipPixels);
		}
		if (prevReadFbo) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevReadFbo);

		// Flip Y (OpenGL bottom-left origin -> Win32/HTML top-left origin)
		// and force alpha=255 for opaque Win32 SwapBuffers presentation.
		let nonZeroRgb = 0;
		let maxR = 0;
		let maxG = 0;
		let maxB = 0;
		const rowBytes = w * 4;
		for (let y = 0; y < h; y++) {
			const srcOff = (h - 1 - y) * rowBytes;
			const dstOff = y * rowBytes;
			this.presentBuf.set(this.readbackBuf.subarray(srcOff, srcOff + rowBytes), dstOff);
			for (let x = 0; x < rowBytes; x += 4) {
				const r = this.presentBuf[dstOff + x];
				const g = this.presentBuf[dstOff + x + 1];
				const b = this.presentBuf[dstOff + x + 2];
				if (r | g | b) nonZeroRgb++;
				if (r > maxR) maxR = r;
				if (g > maxG) maxG = g;
				if (b > maxB) maxB = b;
				this.presentBuf[dstOff + x + 3] = 255;
			}
		}
		this.logFrameDebug(`present(${w}x${h}) nonZeroRgb=${nonZeroRgb} maxRGB=[${maxR},${maxG},${maxB}] errCheck=${typeof gl.getError === 'function' ? gl.getError() : -1}`);
		this.swapCount++;
		return { rgba: this.presentBuf, width: w, height: h };
	}

	private dumpProgramSummary(progId: number): string {
		const prog = this.programs.get(progId);
		if (!prog) return `p${progId}=missing`;
		const parts: string[] = [];
		for (const sid of prog.attachedShaders) {
			const sh = this.shaders.get(sid);
			if (!sh) {
				parts.push(`s${sid}=missing`);
			} else {
				const tag = sh.type === GL_FRAGMENT_SHADER ? 'FS' : 'VS';
				const body = sh.translatedSource.replace(/^#version[^\n]*\n(?:precision[^\n]*\n)*/m, '').replace(/\s+/g, ' ').slice(0, 320);
				parts.push(`${tag}${sid}:${body}`);
			}
		}
		return `p${progId}[${parts.join(' | ')}]`;
	}

	private drainGlErrorBefore(fn: string): void {
		if (typeof this.gl.getError !== 'function' || this.glErrors.length >= 96) return;
		const prevFn = this.lastGlFn;
		this.lastGlFn = fn;
		if (!prevFn) return;
		for (let i = 0; i < 4; i++) {
			const err = this.gl.getError();
			if (err === 0) break;
			if (this.glErrors.length < 96) {
				this.glErrors.push(`[from ${prevFn}] err=0x${err.toString(16)}`);
			}
		}
	}

	private logGlError(label: string): void {
		if (typeof this.gl.getError !== 'function') return;
		for (let i = 0; i < 4; i++) {
			const err = this.gl.getError();
			if (err === 0) break;
			if (this.glErrors.length < 96) {
				this.glErrors.push(`${label} -> err=0x${err.toString(16)}`);
			}
		}
	}

	private logFrameDebug(entry: string): void {
		if (this.frameDebug.length >= 96) this.frameDebug.shift();
		this.frameDebug.push(entry);
	}

	private allocId(): number {
		return this.nextId++;
	}

	private trackAllocatedId(id: number): void {
		const v = id >>> 0;
		if (v >= this.nextId) this.nextId = v + 1;
	}

	private boundTextureKey(target: number, unit = this.activeTextureUnit): string {
		return `${unit}:${target >>> 0}`;
	}

	private ensureTexture(id: number): WebGLTexture | null {
		if (id === 0) return null;
		let tex = this.textures.get(id) ?? null;
		if (!tex && typeof this.gl.createTexture === 'function') {
			const created = this.gl.createTexture();
			if (created) {
				this.textures.set(id, created);
				this.trackAllocatedId(id);
				tex = created;
			}
		}
		return tex;
	}

	private ensureFramebuffer(id: number): WebGLFramebuffer | null {
		if (id === 0) return null;
		let fbo = this.framebuffers.get(id) ?? null;
		if (!fbo && typeof this.gl.createFramebuffer === 'function') {
			const created = this.gl.createFramebuffer();
			if (created) {
				this.framebuffers.set(id, created);
				this.trackAllocatedId(id);
				fbo = created;
			}
		}
		return fbo;
	}

	private ensureRenderbuffer(id: number): WebGLRenderbuffer | null {
		if (id === 0) return null;
		let rb = this.renderbuffers.get(id) ?? null;
		if (!rb && typeof this.gl.createRenderbuffer === 'function') {
			const created = this.gl.createRenderbuffer();
			if (created) {
				this.renderbuffers.set(id, created);
				this.trackAllocatedId(id);
				rb = created;
			}
		}
		return rb;
	}

	private ensureBuffer(id: number): WebGLBuffer | null {
		if (id === 0) return null;
		let buf = this.buffers.get(id) ?? null;
		if (!buf && typeof this.gl.createBuffer === 'function') {
			const created = this.gl.createBuffer();
			if (created) {
				this.buffers.set(id, created);
				this.trackAllocatedId(id);
				buf = created;
			}
		}
		return buf;
	}

	private ensureVao(id: number): WebGLVertexArrayObject | null {
		if (id === 0) return null;
		let vao = this.vaos.get(id) ?? null;
		if (!vao && typeof this.gl.createVertexArray === 'function') {
			const created = this.gl.createVertexArray();
			if (created) {
				this.vaos.set(id, created);
				this.trackAllocatedId(id);
				vao = created;
			}
		}
		return vao;
	}

	private ensureSampler(id: number): WebGLSampler | null {
		if (id === 0) return null;
		let s = this.samplers.get(id) ?? null;
		if (!s && typeof this.gl.createSampler === 'function') {
			const created = this.gl.createSampler();
			if (created) {
				this.samplers.set(id, created);
				this.trackAllocatedId(id);
				s = created;
			}
		}
		return s;
	}

	private getUniformLocationObj(locId: number): WebGLUniformLocation | null {
		if (locId < 0) return null;
		const prog = this.programs.get(this.activeProgramId);
		if (!prog) return null;
		return prog.uniformLocations.get(locId) ?? null;
	}

	private getCachedString(mem: GuestMemory, key: number, text: string): number {
		let addr = this.stringCache.get(key);
		if (addr === undefined) {
			addr = mem.allocStaticStringA(text);
			this.stringCache.set(key, addr);
		}
		return addr;
	}

	dispatch(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const gl = this.gl;
		this.drainGlErrorBefore(fn);
		switch (fn) {
			// --- Strings & Queries ---
			case 'glGetString': {
				const name = readArg(cpu, 0) >>> 0;
				let text = '';
				if (name === GL_VENDOR) text = String(gl.getParameter(gl.VENDOR) || 'vibeOS WebGL2');
				else if (name === GL_RENDERER) text = String(gl.getParameter(gl.RENDERER) || 'vibeOS WebGL2 OpenGL 3.3');
				else if (name === GL_VERSION) text = '3.3.0 vibeOS-WebGL2';
				else if (name === GL_SHADING_LANGUAGE_VERSION) text = '1.50 vibeOS-WebGL2';
				else if (name === GL_EXTENSIONS) text = REPORTED_EXTENSIONS.join(' ');
				const addr = this.getCachedString(mem, name, text);
				returnStdcall(cpu, addr, 1);
				return true;
			}
			case 'glGetStringi': {
				const idx = readArg(cpu, 1) >>> 0;
				const text = REPORTED_EXTENSIONS[idx] ?? '';
				const addr = this.getCachedString(mem, 0x90000 + idx, text);
				returnStdcall(cpu, addr, 2);
				return true;
			}
			case 'glGetIntegerv': {
				const pname = readArg(cpu, 0) >>> 0;
				const params = readArg(cpu, 1) >>> 0;
				if (params !== 0) {
					if (pname === GL_MAJOR_VERSION) {
						mem.writeU32(params, 3);
					} else if (pname === GL_MINOR_VERSION) {
						mem.writeU32(params, 3);
					} else if (pname === GL_NUM_EXTENSIONS) {
						mem.writeU32(params, REPORTED_EXTENSIONS.length);
					} else if (pname === GL_MAX_SAMPLES) {
						// Report 0/1 samples so Studio avoids desktop sampler2DMS resolve paths
						mem.writeU32(params, 1);
					} else {
						const val = gl.getParameter(pname);
						if (typeof val === 'number') {
							mem.writeU32(params, val | 0);
						} else if (typeof val === 'boolean') {
							mem.writeU32(params, val ? 1 : 0);
						} else if (val && typeof (val as ArrayLike<number>).length === 'number') {
							const arr = val as ArrayLike<number>;
							for (let i = 0; i < arr.length; i++) {
								mem.writeU32(params + i * 4, Number(arr[i]) | 0);
							}
						} else {
							mem.writeU32(params, 0);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetFloatv': {
				const pname = readArg(cpu, 0) >>> 0;
				const params = readArg(cpu, 1) >>> 0;
				if (params !== 0) {
					const val = gl.getParameter(pname);
					if (typeof val === 'number') {
						mem.writeF32(params, val);
					} else if (val && typeof (val as ArrayLike<number>).length === 'number') {
						const arr = val as ArrayLike<number>;
						for (let i = 0; i < arr.length; i++) {
							mem.writeF32(params + i * 4, Number(arr[i]));
						}
					} else {
						mem.writeF32(params, 0);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetBooleanv': {
				const pname = readArg(cpu, 0) >>> 0;
				const params = readArg(cpu, 1) >>> 0;
				if (params !== 0) {
					const val = gl.getParameter(pname);
					if (val && typeof (val as ArrayLike<boolean>).length === 'number') {
						const arr = val as ArrayLike<boolean>;
						for (let i = 0; i < arr.length; i++) {
							mem.writeU8(params + i, arr[i] ? 1 : 0);
						}
					} else {
						mem.writeU8(params, val ? 1 : 0);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetError': {
				returnStdcall(cpu, gl.getError() >>> 0, 0);
				return true;
			}

			// --- Viewport, Scissor, Clear, State ---
			case 'glViewport': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const w = readArg(cpu, 2) | 0;
				const h = readArg(cpu, 3) | 0;
				gl.viewport(x, y, w, h);
				this.logFrameDebug(`viewport(${x},${y},${w},${h})`);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glScissor': {
				gl.scissor(readArg(cpu, 0) | 0, readArg(cpu, 1) | 0, readArg(cpu, 2) | 0, readArg(cpu, 3) | 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearColor': {
				gl.clearColor(
					u32ToF32(readArg(cpu, 0)),
					u32ToF32(readArg(cpu, 1)),
					u32ToF32(readArg(cpu, 2)),
					u32ToF32(readArg(cpu, 3)),
				);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearDepth': {
				gl.clearDepth(readF64FromArgs(readArg, cpu, 0));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glClearDepthf': {
				gl.clearDepth(u32ToF32(readArg(cpu, 0)));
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
			case 'glClearBufferfv': {
				const buffer = readArg(cpu, 0) >>> 0;
				const drawbuffer = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (pVal !== 0) {
					const vals = new Float32Array([
						mem.readF32(pVal),
						mem.readF32(pVal + 4),
						mem.readF32(pVal + 8),
						mem.readF32(pVal + 12),
					]);
					gl.clearBufferfv(buffer, drawbuffer, vals);
					this.logFrameDebug(`clearBufFv(0x${buffer.toString(16)},${drawbuffer},[${vals[0].toFixed(2)},${vals[1].toFixed(2)},${vals[2].toFixed(2)},${vals[3].toFixed(2)}])`);
					this.logGlError(`clearBufFv(0x${buffer.toString(16)})`);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glClearBufferiv': {
				const buffer = readArg(cpu, 0) >>> 0;
				const drawbuffer = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (pVal !== 0) {
					const vals = new Int32Array([
						mem.readI32(pVal),
						mem.readI32(pVal + 4),
						mem.readI32(pVal + 8),
						mem.readI32(pVal + 12),
					]);
					gl.clearBufferiv(buffer, drawbuffer, vals);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glClearBufferuiv': {
				const buffer = readArg(cpu, 0) >>> 0;
				const drawbuffer = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (pVal !== 0) {
					const vals = new Uint32Array([
						mem.readU32(pVal),
						mem.readU32(pVal + 4),
						mem.readU32(pVal + 8),
						mem.readU32(pVal + 12),
					]);
					gl.clearBufferuiv(buffer, drawbuffer, vals);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glClearBufferfi': {
				gl.clearBufferfi(readArg(cpu, 0) >>> 0, readArg(cpu, 1) | 0, u32ToF32(readArg(cpu, 2)), readArg(cpu, 3) | 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glEnable': {
				const cap = readArg(cpu, 0) >>> 0;
				if (!WEBGL2_IGNORED_CAPS.has(cap)) gl.enable(cap);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisable': {
				const cap = readArg(cpu, 0) >>> 0;
				if (!WEBGL2_IGNORED_CAPS.has(cap)) gl.disable(cap);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsEnabled': {
				const cap = readArg(cpu, 0) >>> 0;
				const res = WEBGL2_IGNORED_CAPS.has(cap) ? 0 : gl.isEnabled(cap) ? 1 : 0;
				returnStdcall(cpu, res, 1);
				return true;
			}
			case 'glDepthFunc': {
				gl.depthFunc(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthMask': {
				gl.depthMask((readArg(cpu, 0) & 0xff) !== 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDepthRange': {
				gl.depthRange(readF64FromArgs(readArg, cpu, 0), readF64FromArgs(readArg, cpu, 2));
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDepthRangef': {
				gl.depthRange(u32ToF32(readArg(cpu, 0)), u32ToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCullFace': {
				gl.cullFace(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFrontFace': {
				gl.frontFace(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glPolygonOffset': {
				gl.polygonOffset(u32ToF32(readArg(cpu, 0)), u32ToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glPolygonMode': {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendFunc': {
				gl.blendFunc(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendFuncSeparate': {
				gl.blendFuncSeparate(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) >>> 0,
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) >>> 0,
				);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBlendEquation': {
				gl.blendEquation(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glBlendEquationSeparate': {
				gl.blendEquationSeparate(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBlendColor': {
				gl.blendColor(
					u32ToF32(readArg(cpu, 0)),
					u32ToF32(readArg(cpu, 1)),
					u32ToF32(readArg(cpu, 2)),
					u32ToF32(readArg(cpu, 3)),
				);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glColorMask': {
				const r = (readArg(cpu, 0) & 0xff) !== 0;
				const g = (readArg(cpu, 1) & 0xff) !== 0;
				const b = (readArg(cpu, 2) & 0xff) !== 0;
				const a = (readArg(cpu, 3) & 0xff) !== 0;
				gl.colorMask(r, g, b, a);
				this.logFrameDebug(`colorMask(${+r},${+g},${+b},${+a})`);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glColorMaski': {
				const bufIdx = readArg(cpu, 0) >>> 0;
				if (bufIdx === 0) {
					gl.colorMask(
						(readArg(cpu, 1) & 0xff) !== 0,
						(readArg(cpu, 2) & 0xff) !== 0,
						(readArg(cpu, 3) & 0xff) !== 0,
						(readArg(cpu, 4) & 0xff) !== 0,
					);
				}
				returnStdcall(cpu, 0, 5);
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
			case 'glLineWidth': {
				gl.lineWidth(u32ToF32(readArg(cpu, 0)));
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glSampleCoverage': {
				gl.sampleCoverage(u32ToF32(readArg(cpu, 0)), (readArg(cpu, 1) & 0xff) !== 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glPixelStorei': {
				const pname = readArg(cpu, 0) >>> 0;
				const param = readArg(cpu, 1) | 0;
				if (
					pname === gl.PACK_ALIGNMENT ||
					pname === gl.UNPACK_ALIGNMENT ||
					pname === gl.PACK_ROW_LENGTH ||
					pname === gl.UNPACK_ROW_LENGTH ||
					pname === gl.UNPACK_IMAGE_HEIGHT ||
					pname === gl.UNPACK_SKIP_PIXELS ||
					pname === gl.UNPACK_SKIP_ROWS ||
					pname === gl.UNPACK_SKIP_IMAGES
				) {
					gl.pixelStorei(pname, param);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glFlush': {
				gl.flush();
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glFinish': {
				gl.finish();
				returnStdcall(cpu, 0, 0);
				return true;
			}

			// --- Shaders & Programs ---
			case 'glCreateShader': {
				const type = readArg(cpu, 0) >>> 0;
				const glShader = gl.createShader(type);
				if (!glShader) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const id = this.allocId();
				this.shaders.set(id, { glShader, type, originalSource: '', translatedSource: '', compiled: false });
				returnStdcall(cpu, id, 1);
				return true;
			}
			case 'glDeleteShader': {
				const id = readArg(cpu, 0) >>> 0;
				const rec = this.shaders.get(id);
				if (rec) {
					gl.deleteShader(rec.glShader);
					this.shaders.delete(id);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsShader': {
				returnStdcall(cpu, this.shaders.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glShaderSource': {
				const id = readArg(cpu, 0) >>> 0;
				const count = readArg(cpu, 1) | 0;
				const ppStrings = readArg(cpu, 2) >>> 0;
				const pLengths = readArg(cpu, 3) >>> 0;
				const rec = this.shaders.get(id);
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
					rec.originalSource = combined;
					rec.translatedSource = translateGlslToWebGL2(combined, rec.type === GL_FRAGMENT_SHADER);
					gl.shaderSource(rec.glShader, rec.translatedSource);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCompileShader': {
				const id = readArg(cpu, 0) >>> 0;
				const rec = this.shaders.get(id);
				if (rec) {
					gl.compileShader(rec.glShader);
					this.shaderCompileCount++;
					const ok = Boolean(gl.getShaderParameter(rec.glShader, gl.COMPILE_STATUS));
					rec.compiled = ok;
					if (!ok) {
						const log = gl.getShaderInfoLog(rec.glShader) || 'unknown compile error';
						if (this.shaderCompileErrors.length < 32) {
							this.shaderCompileErrors.push(`shader ${id} (type=0x${rec.type.toString(16)}): ${log}`);
						}
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGetShaderiv': {
				const id = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				const rec = this.shaders.get(id);
				if (rec && pParams !== 0) {
					if (pname === GL_INFO_LOG_LENGTH) {
						const log = gl.getShaderInfoLog(rec.glShader) || '';
						mem.writeU32(pParams, log.length > 0 ? log.length + 1 : 0);
					} else if (pname === GL_SHADER_SOURCE_LENGTH) {
						mem.writeU32(pParams, rec.originalSource.length + 1);
					} else {
						const v = gl.getShaderParameter(rec.glShader, pname);
						mem.writeU32(pParams, typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) | 0);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetShaderInfoLog': {
				const id = readArg(cpu, 0) >>> 0;
				const maxLen = readArg(cpu, 1) | 0;
				const pLen = readArg(cpu, 2) >>> 0;
				const pLog = readArg(cpu, 3) >>> 0;
				const rec = this.shaders.get(id);
				const log = rec ? gl.getShaderInfoLog(rec.glShader) || '' : '';
				const written = maxLen > 0 ? Math.min(log.length, maxLen - 1) : 0;
				if (pLog !== 0 && maxLen > 0) mem.writeCString(pLog, log.slice(0, written), maxLen);
				if (pLen !== 0) mem.writeU32(pLen, written);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glCreateProgram': {
				const glProgram = gl.createProgram();
				if (!glProgram) {
					returnStdcall(cpu, 0, 0);
					return true;
				}
				const id = this.allocId();
				this.programs.set(id, {
					glProgram,
					attachedShaders: [],
					attribLocations: new Map(),
					fragDataLocations: new Map(),
					uniformLocations: new Map(),
					nextUniformId: 1,
					linked: false,
				});
				returnStdcall(cpu, id, 0);
				return true;
			}
			case 'glDeleteProgram': {
				const id = readArg(cpu, 0) >>> 0;
				const rec = this.programs.get(id);
				if (rec) {
					gl.deleteProgram(rec.glProgram);
					this.programs.delete(id);
					if (this.activeProgramId === id) this.activeProgramId = 0;
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsProgram': {
				returnStdcall(cpu, this.programs.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glAttachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.programs.get(progId);
				const sh = this.shaders.get(shaderId);
				if (prog && sh) {
					gl.attachShader(prog.glProgram, sh.glShader);
					if (!prog.attachedShaders.includes(shaderId)) prog.attachedShaders.push(shaderId);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDetachShader': {
				const progId = readArg(cpu, 0) >>> 0;
				const shaderId = readArg(cpu, 1) >>> 0;
				const prog = this.programs.get(progId);
				const sh = this.shaders.get(shaderId);
				if (prog && sh) {
					gl.detachShader(prog.glProgram, sh.glShader);
					prog.attachedShaders = prog.attachedShaders.filter((s) => s !== shaderId);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindAttribLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const index = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				const prog = this.programs.get(progId);
				if (prog && pName !== 0) {
					const name = mem.readCString(pName, 256);
					prog.attribLocations.set(name, index);
					gl.bindAttribLocation(prog.glProgram, index, name);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glBindFragDataLocation': {
				const progId = readArg(cpu, 0) >>> 0;
				const colorNumber = readArg(cpu, 1) >>> 0;
				const pName = readArg(cpu, 2) >>> 0;
				const prog = this.programs.get(progId);
				if (prog && pName !== 0) {
					prog.fragDataLocations.set(mem.readCString(pName, 256), colorNumber);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glLinkProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				const prog = this.programs.get(progId);
				if (prog) {
					// Re-translate any attached fragment shader if glBindFragDataLocation was called
					if (prog.fragDataLocations.size > 0) {
						for (const sid of prog.attachedShaders) {
							const sh = this.shaders.get(sid);
							if (sh && sh.type === GL_FRAGMENT_SHADER && sh.originalSource) {
								const updated = translateGlslToWebGL2(sh.originalSource, true, prog.fragDataLocations);
								if (updated !== sh.translatedSource) {
									sh.translatedSource = updated;
									gl.shaderSource(sh.glShader, updated);
									gl.compileShader(sh.glShader);
								}
							}
						}
					}
					gl.linkProgram(prog.glProgram);
					prog.uniformLocations.clear();
					prog.nextUniformId = 1;
					const linked = Boolean(gl.getProgramParameter(prog.glProgram, gl.LINK_STATUS));
					prog.linked = linked;
					if (!linked && this.programLinkErrors.length < 16) {
						const log = gl.getProgramInfoLog(prog.glProgram) || 'unknown link error';
						const attachedInfo = prog.attachedShaders
							.map((sid) => {
								const sh = this.shaders.get(sid);
								return sh ? `${sid}(type=0x${sh.type.toString(16)},srcLen=${sh.originalSource.length})` : `${sid}(missing)`;
							})
							.join(',');
						this.programLinkErrors.push(`program ${progId} [attached=${attachedInfo}]: ${log}`);
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glUseProgram': {
				const progId = readArg(cpu, 0) >>> 0;
				this.activeProgramId = progId;
				const prog = progId !== 0 ? this.programs.get(progId) : undefined;
				if (progId !== 0 && !prog) {
					const esp = cpu.regs[4] >>> 0;
					const retEip = mem.isMapped(esp, 4) ? mem.readU32(esp) >>> 0 : 0;
					const keys = Array.from(this.programs.keys()).slice(-12);
					const inWhat =
						(this.shaders.has(progId) ? 'shader ' : '') +
						(this.buffers.has(progId) ? 'buf ' : '') +
						(this.textures.has(progId) ? 'tex ' : '') +
						(this.framebuffers.has(progId) ? 'fbo ' : '') +
						(this.vaos.has(progId) ? 'vao ' : '') +
						(this.samplers.has(progId) ? 'samp ' : '') +
						(this.renderbuffers.has(progId) ? 'rb ' : '') +
						(this.queries.has(progId) ? 'query ' : '') +
						(this.syncs.has(progId) ? 'sync ' : '');
					this.logFrameDebug(`useProgMISSING(${progId},ret=0x${retEip.toString(16)},in=[${inWhat.trim()}],nextId=${this.nextId},tail=[${keys}])`);
				}
				gl.useProgram(prog ? prog.glProgram : null);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glValidateProgram': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				if (prog) gl.validateProgram(prog.glProgram);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGetProgramiv': {
				const progId = readArg(cpu, 0) >>> 0;
				const prog = this.programs.get(progId);
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (prog && pParams !== 0) {
					if (pname === GL_INFO_LOG_LENGTH) {
						const log = gl.getProgramInfoLog(prog.glProgram) || '';
						mem.writeU32(pParams, log.length > 0 ? log.length + 1 : 0);
					} else if (pname === 0x8741 /* GL_PROGRAM_BINARY_LENGTH */ || pname === 0x8257 /* GL_PROGRAM_BINARY_RETRIEVABLE_HINT */) {
						mem.writeU32(pParams, 0);
					} else if (pname === 0x8b87 /* GL_ACTIVE_UNIFORM_MAX_LENGTH */ || pname === 0x8b8a /* GL_ACTIVE_ATTRIBUTE_MAX_LENGTH */) {
						mem.writeU32(pParams, 64);
					} else {
						const v = gl.getProgramParameter(prog.glProgram, pname);
						mem.writeU32(pParams, typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) | 0);
						this.logGlError(`getProgIv(p=${progId},pname=0x${pname.toString(16)})`);
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetProgramInfoLog': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const maxLen = readArg(cpu, 1) | 0;
				const pLen = readArg(cpu, 2) >>> 0;
				const pLog = readArg(cpu, 3) >>> 0;
				const log = prog ? gl.getProgramInfoLog(prog.glProgram) || '' : '';
				const written = maxLen > 0 ? Math.min(log.length, maxLen - 1) : 0;
				if (pLog !== 0 && maxLen > 0) mem.writeCString(pLog, log.slice(0, written), maxLen);
				if (pLen !== 0) mem.writeU32(pLen, written);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetAttribLocation': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const pName = readArg(cpu, 1) >>> 0;
				const loc = prog && pName !== 0 ? gl.getAttribLocation(prog.glProgram, mem.readCString(pName, 256)) : -1;
				returnStdcall(cpu, loc >>> 0, 2);
				return true;
			}
			case 'glGetFragDataLocation': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const pName = readArg(cpu, 1) >>> 0;
				const loc = prog && pName !== 0 ? gl.getFragDataLocation(prog.glProgram, mem.readCString(pName, 256)) : -1;
				returnStdcall(cpu, loc >>> 0, 2);
				return true;
			}
			case 'glGetUniformLocation': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const pName = readArg(cpu, 1) >>> 0;
				if (!prog || pName === 0) {
					returnStdcall(cpu, 0xffff_ffff, 2);
					return true;
				}
				const name = mem.readCString(pName, 256);
				const loc = gl.getUniformLocation(prog.glProgram, name);
				if (!loc) {
					returnStdcall(cpu, 0xffff_ffff, 2);
					return true;
				}
				const id = prog.nextUniformId++;
				prog.uniformLocations.set(id, loc);
				returnStdcall(cpu, id, 2);
				return true;
			}
			case 'glGetUniformBlockIndex': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const pName = readArg(cpu, 1) >>> 0;
				const idx = prog && pName !== 0 ? gl.getUniformBlockIndex(prog.glProgram, mem.readCString(pName, 256)) : 0xffff_ffff;
				returnStdcall(cpu, idx >>> 0, 2);
				return true;
			}
			case 'glUniformBlockBinding': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				if (prog) gl.uniformBlockBinding(prog.glProgram, readArg(cpu, 1) >>> 0, readArg(cpu, 2) >>> 0);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetActiveAttrib': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const idx = readArg(cpu, 1) >>> 0;
				const bufSize = readArg(cpu, 2) | 0;
				const pLen = readArg(cpu, 3) >>> 0;
				const pSize = readArg(cpu, 4) >>> 0;
				const pType = readArg(cpu, 5) >>> 0;
				const pName = readArg(cpu, 6) >>> 0;
				const info = prog ? gl.getActiveAttrib(prog.glProgram, idx) : null;
				if (info) {
					if (pSize !== 0) mem.writeU32(pSize, info.size);
					if (pType !== 0) mem.writeU32(pType, info.type);
					const written = bufSize > 0 ? Math.min(info.name.length, bufSize - 1) : 0;
					if (pName !== 0 && bufSize > 0) mem.writeCString(pName, info.name.slice(0, written), bufSize);
					if (pLen !== 0) mem.writeU32(pLen, written);
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}
			case 'glGetActiveUniform': {
				const prog = this.programs.get(readArg(cpu, 0) >>> 0);
				const idx = readArg(cpu, 1) >>> 0;
				const bufSize = readArg(cpu, 2) | 0;
				const pLen = readArg(cpu, 3) >>> 0;
				const pSize = readArg(cpu, 4) >>> 0;
				const pType = readArg(cpu, 5) >>> 0;
				const pName = readArg(cpu, 6) >>> 0;
				const info = prog ? gl.getActiveUniform(prog.glProgram, idx) : null;
				if (info) {
					if (pSize !== 0) mem.writeU32(pSize, info.size);
					if (pType !== 0) mem.writeU32(pType, info.type);
					const written = bufSize > 0 ? Math.min(info.name.length, bufSize - 1) : 0;
					if (pName !== 0 && bufSize > 0) mem.writeCString(pName, info.name.slice(0, written), bufSize);
					if (pLen !== 0) mem.writeU32(pLen, written);
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}

			// --- Uniforms ---
			case 'glUniform1i': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform1i(loc, readArg(cpu, 1) | 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUniform2i': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform2i(loc, readArg(cpu, 1) | 0, readArg(cpu, 2) | 0);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform3i': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform3i(loc, readArg(cpu, 1) | 0, readArg(cpu, 2) | 0, readArg(cpu, 3) | 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glUniform4i': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform4i(loc, readArg(cpu, 1) | 0, readArg(cpu, 2) | 0, readArg(cpu, 3) | 0, readArg(cpu, 4) | 0);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glUniform1f': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform1f(loc, u32ToF32(readArg(cpu, 1)));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glUniform2f': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform2f(loc, u32ToF32(readArg(cpu, 1)), u32ToF32(readArg(cpu, 2)));
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform3f': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) gl.uniform3f(loc, u32ToF32(readArg(cpu, 1)), u32ToF32(readArg(cpu, 2)), u32ToF32(readArg(cpu, 3)));
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glUniform4f': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				if (loc) {
					gl.uniform4f(
						loc,
						u32ToF32(readArg(cpu, 1)),
						u32ToF32(readArg(cpu, 2)),
						u32ToF32(readArg(cpu, 3)),
						u32ToF32(readArg(cpu, 4)),
					);
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glUniform1fv':
			case 'glUniform2fv':
			case 'glUniform3fv':
			case 'glUniform4fv': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				const count = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (loc && count > 0 && pVal !== 0) {
					const comps = fn === 'glUniform4fv' ? 4 : fn === 'glUniform3fv' ? 3 : fn === 'glUniform2fv' ? 2 : 1;
					const bytes = new Uint8Array(mem.readBytes(pVal, count * comps * 4));
					const arr = new Float32Array(bytes.buffer, bytes.byteOffset, count * comps);
					if (comps === 4) gl.uniform4fv(loc, arr);
					else if (comps === 3) gl.uniform3fv(loc, arr);
					else if (comps === 2) gl.uniform2fv(loc, arr);
					else gl.uniform1fv(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform1iv':
			case 'glUniform2iv':
			case 'glUniform3iv':
			case 'glUniform4iv': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				const count = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (loc && count > 0 && pVal !== 0) {
					const comps = fn === 'glUniform4iv' ? 4 : fn === 'glUniform3iv' ? 3 : fn === 'glUniform2iv' ? 2 : 1;
					const bytes = new Uint8Array(mem.readBytes(pVal, count * comps * 4));
					const arr = new Int32Array(bytes.buffer, bytes.byteOffset, count * comps);
					if (comps === 4) gl.uniform4iv(loc, arr);
					else if (comps === 3) gl.uniform3iv(loc, arr);
					else if (comps === 2) gl.uniform2iv(loc, arr);
					else gl.uniform1iv(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniform1uiv':
			case 'glUniform2uiv':
			case 'glUniform3uiv':
			case 'glUniform4uiv': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				const count = readArg(cpu, 1) | 0;
				const pVal = readArg(cpu, 2) >>> 0;
				if (loc && count > 0 && pVal !== 0) {
					const comps = fn === 'glUniform4uiv' ? 4 : fn === 'glUniform3uiv' ? 3 : fn === 'glUniform2uiv' ? 2 : 1;
					const bytes = new Uint8Array(mem.readBytes(pVal, count * comps * 4));
					const arr = new Uint32Array(bytes.buffer, bytes.byteOffset, count * comps);
					if (comps === 4) gl.uniform4uiv(loc, arr);
					else if (comps === 3) gl.uniform3uiv(loc, arr);
					else if (comps === 2) gl.uniform2uiv(loc, arr);
					else gl.uniform1uiv(loc, arr);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUniformMatrix2fv':
			case 'glUniformMatrix3fv':
			case 'glUniformMatrix4fv': {
				const loc = this.getUniformLocationObj(readArg(cpu, 0) | 0);
				const count = readArg(cpu, 1) | 0;
				const transpose = (readArg(cpu, 2) & 0xff) !== 0;
				const pVal = readArg(cpu, 3) >>> 0;
				if (loc && count > 0 && pVal !== 0) {
					const dim = fn === 'glUniformMatrix4fv' ? 16 : fn === 'glUniformMatrix3fv' ? 9 : 4;
					const bytes = new Uint8Array(mem.readBytes(pVal, count * dim * 4));
					const arr = new Float32Array(bytes.buffer, bytes.byteOffset, count * dim);
					if (dim === 16) gl.uniformMatrix4fv(loc, transpose, arr);
					else if (dim === 9) gl.uniformMatrix3fv(loc, transpose, arr);
					else gl.uniformMatrix2fv(loc, transpose, arr);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}

			// --- Buffers & VAOs ---
			case 'glGenBuffers': {
				const n = readArg(cpu, 0) | 0;
				const pBufs = readArg(cpu, 1) >>> 0;
				if (pBufs !== 0) {
					for (let i = 0; i < n; i++) {
						const buf = gl.createBuffer();
						const id = buf ? this.allocId() : 0;
						if (buf) this.buffers.set(id, buf);
						mem.writeU32(pBufs + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteBuffers': {
				const n = readArg(cpu, 0) | 0;
				const pBufs = readArg(cpu, 1) >>> 0;
				if (pBufs !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pBufs + i * 4) >>> 0;
						const buf = this.buffers.get(id);
						if (buf) {
							gl.deleteBuffer(buf);
							this.buffers.delete(id);
							this.bufferSizes.delete(id);
							this.bufferShadow.delete(id);
							this.bufferTargets.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glIsBuffer': {
				returnStdcall(cpu, this.buffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glBindBuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				this.boundBuffers.set(target, id);
				if (id === 0) {
					gl.bindBuffer(target, null);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const prevTarget = this.bufferTargets.get(id) ?? 0;
				const isIdxTarget = target === 0x8893 /* GL_ELEMENT_ARRAY_BUFFER */;
				const wasIdxTarget = prevTarget === 0x8893 /* GL_ELEMENT_ARRAY_BUFFER */;
				// In WebGL2, a buffer bound to GL_ELEMENT_ARRAY_BUFFER cannot be bound to
				// GL_ARRAY_BUFFER / GL_UNIFORM_BUFFER (or vice versa) without GL_INVALID_OPERATION.
				// Re-create the backing WebGLBuffer from shadow bytes on target transition.
				if (prevTarget !== 0 && isIdxTarget !== wasIdxTarget) {
					const oldBuf = this.buffers.get(id);
					if (oldBuf) gl.deleteBuffer?.(oldBuf);
					const newBuf = gl.createBuffer?.();
					if (newBuf) {
						this.buffers.set(id, newBuf);
						this.bufferTargets.set(id, target);
						gl.bindBuffer(target, newBuf);
						const shadow = this.bufferShadow.get(id);
						if (shadow && shadow.byteLength > 0) {
							gl.bufferData(target, shadow, 0x88e8 /* GL_DYNAMIC_DRAW */);
						} else {
							const sz = this.bufferSizes.get(id) ?? 0;
							if (sz > 0) gl.bufferData(target, sz, 0x88e8 /* GL_DYNAMIC_DRAW */);
						}
						returnStdcall(cpu, 0, 2);
						return true;
					}
				}
				if (prevTarget === 0) this.bufferTargets.set(id, target);
				gl.bindBuffer(target, this.ensureBuffer(id));
				this.logGlError(`bindBuf(t=0x${target.toString(16)},id=${id},prevT=0x${prevTarget.toString(16)})`);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindBufferBase': {
				const target = readArg(cpu, 0) >>> 0;
				const index = readArg(cpu, 1) >>> 0;
				const id = readArg(cpu, 2) >>> 0;
				this.boundBuffers.set(target, id);
				gl.bindBufferBase(target, index, this.ensureBuffer(id));
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glBindBufferRange': {
				const target = readArg(cpu, 0) >>> 0;
				const index = readArg(cpu, 1) >>> 0;
				const id = readArg(cpu, 2) >>> 0;
				const offset = readArg(cpu, 3) | 0;
				const size = readArg(cpu, 4) | 0;
				this.boundBuffers.set(target, id);
				const bufSize = this.bufferSizes.get(id) ?? -1;
				gl.bindBufferRange(target, index, this.ensureBuffer(id), offset, size);
				this.logGlError(`bindBufRange(t=0x${target.toString(16)},idx=${index},id=${id},bufSz=${bufSize},off=${offset},sz=${size})`);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glBufferData': {
				const target = readArg(cpu, 0) >>> 0;
				const size = readArg(cpu, 1) | 0;
				const pData = readArg(cpu, 2) >>> 0;
				const usage = readArg(cpu, 3) >>> 0;
				const bufId = this.boundBuffers.get(target) ?? 0;
				if (bufId !== 0) this.bufferSizes.set(bufId, Math.max(0, size));
				if (pData !== 0 && size > 0) {
					const bytes = new Uint8Array(mem.readBytes(pData, size));
					gl.bufferData(target, bytes, usage);
					if (bufId !== 0) this.bufferShadow.set(bufId, bytes);
				} else {
					gl.bufferData(target, Math.max(0, size), usage);
					if (bufId !== 0) this.bufferShadow.delete(bufId);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glBufferSubData': {
				const target = readArg(cpu, 0) >>> 0;
				const offset = readArg(cpu, 1) | 0;
				const size = readArg(cpu, 2) | 0;
				const pData = readArg(cpu, 3) >>> 0;
				if (pData !== 0 && size > 0) {
					const bytes = new Uint8Array(mem.readBytes(pData, size));
					gl.bufferSubData(target, offset, bytes);
					const bufId = this.boundBuffers.get(target) ?? 0;
					const shadow = this.bufferShadow.get(bufId);
					if (shadow && offset >= 0 && offset + size <= shadow.length) {
						shadow.set(bytes, offset);
					}
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glMapBuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const access = readArg(cpu, 1) >>> 0;
				const bufId = this.boundBuffers.get(target) ?? 0;
				const size = this.bufferSizes.get(bufId) ?? 0;
				if (bufId === 0 || size <= 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const guestPtr = mem.heapAlloc(size, true);
				const shadow = this.bufferShadow.get(bufId);
				if (shadow && (access === 0x88b8 /* READ_ONLY */ || access === 0x88ba /* READ_WRITE */)) {
					mem.writeBytes(guestPtr, shadow.subarray(0, Math.min(size, shadow.length)));
				}
				this.mappedBuffers.set(target, { target, bufferId: bufId, guestPtr, offset: 0, length: size, access });
				returnStdcall(cpu, guestPtr, 2);
				return true;
			}
			case 'glMapBufferRange': {
				const target = readArg(cpu, 0) >>> 0;
				const offset = readArg(cpu, 1) | 0;
				const length = readArg(cpu, 2) | 0;
				const access = readArg(cpu, 3) >>> 0;
				const bufId = this.boundBuffers.get(target) ?? 0;
				if (bufId === 0 || length <= 0) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const guestPtr = mem.heapAlloc(length, true);
				const shadow = this.bufferShadow.get(bufId);
				if (shadow && (access & 0x0001 /* GL_MAP_READ_BIT */) !== 0 && offset >= 0 && offset + length <= shadow.length) {
					mem.writeBytes(guestPtr, shadow.subarray(offset, offset + length));
				}
				this.mappedBuffers.set(target, { target, bufferId: bufId, guestPtr, offset, length, access });
				returnStdcall(cpu, guestPtr, 4);
				return true;
			}
			case 'glFlushMappedBufferRange': {
				const target = readArg(cpu, 0) >>> 0;
				const offset = readArg(cpu, 1) | 0;
				const length = readArg(cpu, 2) | 0;
				const rec = this.mappedBuffers.get(target);
				if (rec && length > 0) {
					const bytes = new Uint8Array(mem.readBytes(rec.guestPtr + offset, length));
					gl.bufferSubData(target, rec.offset + offset, bytes);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glUnmapBuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const rec = this.mappedBuffers.get(target);
				if (rec) {
					this.mappedBuffers.delete(target);
					// Upload unless GL_MAP_FLUSH_EXPLICIT_BIT (0x0010) was set without implicit flush
					if ((rec.access & 0x0010) === 0 && rec.length > 0) {
						const bytes = new Uint8Array(mem.readBytes(rec.guestPtr, rec.length));
						gl.bufferSubData(target, rec.offset, bytes);
						this.logGlError(`unmapSubData(t=0x${target.toString(16)},id=${rec.bufferId},off=${rec.offset},len=${rec.length})`);
						const shadow = this.bufferShadow.get(rec.bufferId);
						if (shadow && rec.offset >= 0 && rec.offset + rec.length <= shadow.length) {
							shadow.set(bytes, rec.offset);
						}
					}
					mem.heapFree(rec.guestPtr);
				}
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'glGenVertexArrays': {
				const n = readArg(cpu, 0) | 0;
				const pArr = readArg(cpu, 1) >>> 0;
				if (pArr !== 0) {
					for (let i = 0; i < n; i++) {
						const vao = gl.createVertexArray();
						const id = vao ? this.allocId() : 0;
						if (vao) this.vaos.set(id, vao);
						mem.writeU32(pArr + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteVertexArrays': {
				const n = readArg(cpu, 0) | 0;
				const pArr = readArg(cpu, 1) >>> 0;
				if (pArr !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pArr + i * 4) >>> 0;
						const vao = this.vaos.get(id);
						if (vao) {
							gl.deleteVertexArray(vao);
							this.vaos.delete(id);
							if (this.boundVao === id) this.boundVao = 0;
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindVertexArray': {
				const id = readArg(cpu, 0) >>> 0;
				this.boundVao = id;
				gl.bindVertexArray(this.ensureVao(id));
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glIsVertexArray': {
				returnStdcall(cpu, this.vaos.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glEnableVertexAttribArray': {
				gl.enableVertexAttribArray(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glDisableVertexAttribArray': {
				gl.disableVertexAttribArray(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glVertexAttribPointer': {
				gl.vertexAttribPointer(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) | 0,
					readArg(cpu, 2) >>> 0,
					(readArg(cpu, 3) & 0xff) !== 0,
					readArg(cpu, 4) | 0,
					readArg(cpu, 5) >>> 0,
				);
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'glVertexAttribIPointer': {
				gl.vertexAttribIPointer(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) | 0,
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) | 0,
					readArg(cpu, 4) >>> 0,
				);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glVertexAttribDivisor': {
				gl.vertexAttribDivisor(readArg(cpu, 0) >>> 0, readArg(cpu, 1) >>> 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glVertexAttrib4f': {
				gl.vertexAttrib4f(
					readArg(cpu, 0) >>> 0,
					u32ToF32(readArg(cpu, 1)),
					u32ToF32(readArg(cpu, 2)),
					u32ToF32(readArg(cpu, 3)),
					u32ToF32(readArg(cpu, 4)),
				);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glVertexAttrib4fv': {
				const idx = readArg(cpu, 0) >>> 0;
				const pVal = readArg(cpu, 1) >>> 0;
				if (pVal !== 0) {
					gl.vertexAttrib4f(
						idx,
						mem.readF32(pVal),
						mem.readF32(pVal + 4),
						mem.readF32(pVal + 8),
						mem.readF32(pVal + 12),
					);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			// --- Textures & Samplers ---
			case 'glActiveTexture': {
				const texEnum = readArg(cpu, 0) >>> 0;
				if (texEnum >= GL_TEXTURE0 && texEnum < GL_TEXTURE0 + 128) {
					this.activeTextureUnit = texEnum - GL_TEXTURE0;
				}
				gl.activeTexture(texEnum);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGenTextures': {
				const n = readArg(cpu, 0) | 0;
				const pTex = readArg(cpu, 1) >>> 0;
				if (pTex !== 0) {
					for (let i = 0; i < n; i++) {
						const tex = gl.createTexture();
						const id = tex ? this.allocId() : 0;
						if (tex) this.textures.set(id, tex);
						mem.writeU32(pTex + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteTextures': {
				const n = readArg(cpu, 0) | 0;
				const pTex = readArg(cpu, 1) >>> 0;
				if (pTex !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pTex + i * 4) >>> 0;
						const tex = this.textures.get(id);
						if (tex) {
							gl.deleteTexture(tex);
							this.textures.delete(id);
							this.allocatedTextures.delete(id);
							this.textureMeta.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glIsTexture': {
				returnStdcall(cpu, this.textures.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glBindTexture': {
				let target = readArg(cpu, 0) >>> 0;
				if (target === GL_TEXTURE_2D_MULTISAMPLE) target = GL_TEXTURE_2D;
				const id = readArg(cpu, 1) >>> 0;
				this.boundTextures.set(this.boundTextureKey(target), id);
				gl.bindTexture(target, this.ensureTexture(id));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glTexImage2D': {
				let target = readArg(cpu, 0) >>> 0;
				if (target === GL_TEXTURE_2D_MULTISAMPLE) target = GL_TEXTURE_2D;
				const level = readArg(cpu, 1) | 0;
				const rawInternal = readArg(cpu, 2) | 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const border = readArg(cpu, 5) | 0;
				const rawFormat = readArg(cpu, 6) >>> 0;
				let type = readArg(cpu, 7) >>> 0;
				const pixels = readArg(cpu, 8) >>> 0;
				let internalFormat = mapInternalFormat(rawInternal, rawFormat, type);
				const conv = convertTexturePixels(mem, pixels, width, height, 1, rawFormat, type);
				let format = conv.format;
				// Enforce strict WebGL2 (internalFormat, format, type) triples for render targets
				if (internalFormat === 0x8059 /* GL_RGB10_A2 */ && (format !== GL_RGBA || type !== 0x8368 /* UNSIGNED_INT_2_10_10_10_REV */)) {
					internalFormat = 0x8058; // GL_RGBA8 fallback
					format = GL_RGBA;
					type = GL_UNSIGNED_BYTE;
				} else if (internalFormat === 0x822b /* GL_RG8 */ && (format !== GL_RG || type !== GL_UNSIGNED_BYTE)) {
					format = GL_RG;
					type = GL_UNSIGNED_BYTE;
				} else if (internalFormat === 0x8229 /* GL_R8 */ && (format !== GL_RED || type !== GL_UNSIGNED_BYTE)) {
					format = GL_RED;
					type = GL_UNSIGNED_BYTE;
				}
				gl.texImage2D(target, level, internalFormat, width, height, border, format, type, conv.data);
				const bindTarget = target >= 0x8515 && target <= 0x851a ? 0x8513 : target;
				const texId = this.boundTextures.get(this.boundTextureKey(bindTarget)) ?? 0;
				if (texId !== 0) {
					this.allocatedTextures.add(texId);
					const prev = this.textureMeta.get(texId);
					const params = prev?.params ?? new Map();
					this.textureMeta.set(texId, {
						target: bindTarget,
						internalFormat,
						width,
						height,
						levels: Math.max(prev?.levels ?? 0, level + 1),
						storage: 'mutable2d',
						params,
					});
				}
				this.logGlError(`texImage2D(t=0x${target.toString(16)},lv=${level},ifmt=0x${internalFormat.toString(16)},${width}x${height},fmt=0x${format.toString(16)},ty=0x${type.toString(16)})`);
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexSubImage2D': {
				let target = readArg(cpu, 0) >>> 0;
				if (target === GL_TEXTURE_2D_MULTISAMPLE) target = GL_TEXTURE_2D;
				const level = readArg(cpu, 1) | 0;
				const xoffset = readArg(cpu, 2) | 0;
				const yoffset = readArg(cpu, 3) | 0;
				const width = readArg(cpu, 4) | 0;
				const height = readArg(cpu, 5) | 0;
				const rawFormat = readArg(cpu, 6) >>> 0;
				const type = readArg(cpu, 7) >>> 0;
				const pixels = readArg(cpu, 8) >>> 0;
				const conv = convertTexturePixels(mem, pixels, width, height, 1, rawFormat, type);
				if (conv.data) {
					const bindTarget = target >= 0x8515 && target <= 0x851a ? 0x8513 : target;
					const texId = this.boundTextures.get(this.boundTextureKey(bindTarget)) ?? 0;
					const hasPs = typeof gl.pixelStorei === 'function';
					const prevAlign = hasPs ? (gl.getParameter(gl.UNPACK_ALIGNMENT) as number) : 1;
					const prevRowLen = hasPs ? (gl.getParameter(gl.UNPACK_ROW_LENGTH) as number) : 0;
					const prevSkipPixels = hasPs ? (gl.getParameter(gl.UNPACK_SKIP_PIXELS) as number) : 0;
					const prevSkipRows = hasPs ? (gl.getParameter(gl.UNPACK_SKIP_ROWS) as number) : 0;
					if (hasPs) {
						if (prevAlign !== 1) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
						if (prevRowLen) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
						if (prevSkipPixels) gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
						if (prevSkipRows) gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
					}
					if (texId !== 0 && !this.allocatedTextures.has(texId) && xoffset >= 0 && yoffset >= 0 && width > 0 && height > 0) {
						const initInternal = mapInternalFormat(conv.format, conv.format, type);
						gl.texImage2D(target, level, initInternal, xoffset + width, yoffset + height, 0, conv.format, type, null);
						this.allocatedTextures.add(texId);
					}
					gl.texSubImage2D(target, level, xoffset, yoffset, width, height, conv.format, type, conv.data);
					if (hasPs) {
						if (prevAlign !== 1) gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
						if (prevRowLen) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, prevRowLen);
						if (prevSkipPixels) gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, prevSkipPixels);
						if (prevSkipRows) gl.pixelStorei(gl.UNPACK_SKIP_ROWS, prevSkipRows);
					}
					this.logGlError(`texSub2D(t=0x${target.toString(16)},lv=${level},${width}x${height},fmt=0x${conv.format.toString(16)},ty=0x${type.toString(16)})`);
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexImage3D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const rawInternal = readArg(cpu, 2) | 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const depth = readArg(cpu, 5) | 0;
				const border = readArg(cpu, 6) | 0;
				const rawFormat = readArg(cpu, 7) >>> 0;
				const type = readArg(cpu, 8) >>> 0;
				const pixels = readArg(cpu, 9) >>> 0;
				const internalFormat = mapInternalFormat(rawInternal, rawFormat, type);
				const conv = convertTexturePixels(mem, pixels, width, height, depth, rawFormat, type);
				gl.texImage3D(target, level, internalFormat, width, height, depth, border, conv.format, type, conv.data);
				this.logGlError(`texImg3D(t=0x${target.toString(16)},lv=${level},ifmt=0x${internalFormat.toString(16)},${width}x${height}x${depth},fmt=0x${conv.format.toString(16)},ty=0x${type.toString(16)})`);
				returnStdcall(cpu, 0, 10);
				return true;
			}
			case 'glTexSubImage3D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const xoff = readArg(cpu, 2) | 0;
				const yoff = readArg(cpu, 3) | 0;
				const zoff = readArg(cpu, 4) | 0;
				const width = readArg(cpu, 5) | 0;
				const height = readArg(cpu, 6) | 0;
				const depth = readArg(cpu, 7) | 0;
				const rawFormat = readArg(cpu, 8) >>> 0;
				const type = readArg(cpu, 9) >>> 0;
				const pixels = readArg(cpu, 10) >>> 0;
				const conv = convertTexturePixels(mem, pixels, width, height, depth, rawFormat, type);
				if (conv.data) {
					gl.texSubImage3D(target, level, xoff, yoff, zoff, width, height, depth, conv.format, type, conv.data);
					if (typeof gl.getError === 'function') gl.getError();
				}
				returnStdcall(cpu, 0, 11);
				return true;
			}
			case 'glCompressedTexImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const internalFormat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const border = readArg(cpu, 5) | 0;
				const imageSize = readArg(cpu, 6) | 0;
				const pData = readArg(cpu, 7) >>> 0;
				const data = pData !== 0 && imageSize > 0 ? new Uint8Array(mem.readBytes(pData, imageSize)) : new Uint8Array(Math.max(0, imageSize));
				gl.compressedTexImage2D(target, level, internalFormat, width, height, border, data);
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'glCompressedTexSubImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const level = readArg(cpu, 1) | 0;
				const xoff = readArg(cpu, 2) | 0;
				const yoff = readArg(cpu, 3) | 0;
				const width = readArg(cpu, 4) | 0;
				const height = readArg(cpu, 5) | 0;
				const format = readArg(cpu, 6) >>> 0;
				const imageSize = readArg(cpu, 7) | 0;
				const pData = readArg(cpu, 8) >>> 0;
				if (pData !== 0 && imageSize > 0) {
					gl.compressedTexSubImage2D(target, level, xoff, yoff, width, height, format, new Uint8Array(mem.readBytes(pData, imageSize)));
				}
				returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'glTexStorage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const levels = readArg(cpu, 1) | 0;
				const internalFormat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				gl.texStorage2D(target, levels, internalFormat, width, height);
				const bindTarget = target >= 0x8515 && target <= 0x851a ? 0x8513 : target;
				const texId = this.boundTextures.get(this.boundTextureKey(bindTarget)) ?? 0;
				if (texId !== 0) {
					this.allocatedTextures.add(texId);
					const prev = this.textureMeta.get(texId);
					this.textureMeta.set(texId, {
						target: bindTarget,
						internalFormat,
						width,
						height,
						levels,
						storage: 'immutable2d',
						params: prev?.params ?? new Map(),
					});
				}
				this.logGlError(`texStorage2D(t=0x${target.toString(16)},lv=${levels},fmt=0x${internalFormat.toString(16)},${width}x${height})`);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glTexStorage3D': {
				const target = readArg(cpu, 0) >>> 0;
				const levels = readArg(cpu, 1) | 0;
				const internalFormat = readArg(cpu, 2) >>> 0;
				const width = readArg(cpu, 3) | 0;
				const height = readArg(cpu, 4) | 0;
				const depth = readArg(cpu, 5) | 0;
				gl.texStorage3D(target, levels, internalFormat, width, height, depth);
				const texId = this.boundTextures.get(this.boundTextureKey(target)) ?? 0;
				if (texId !== 0) {
					this.allocatedTextures.add(texId);
					const prev = this.textureMeta.get(texId);
					this.textureMeta.set(texId, {
						target,
						internalFormat,
						width,
						height,
						depth,
						levels,
						storage: 'immutable3d',
						params: prev?.params ?? new Map(),
					});
				}
				this.logGlError(`texStorage3D(t=0x${target.toString(16)},lv=${levels},fmt=0x${internalFormat.toString(16)},${width}x${height}x${depth})`);
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'glCopyTexSubImage2D': {
				const target = readArg(cpu, 0) >>> 0;
				const lv = readArg(cpu, 1) | 0;
				const xoff = readArg(cpu, 2) | 0;
				const yoff = readArg(cpu, 3) | 0;
				const x = readArg(cpu, 4) | 0;
				const y = readArg(cpu, 5) | 0;
				const w = readArg(cpu, 6) | 0;
				const h = readArg(cpu, 7) | 0;
				gl.copyTexSubImage2D(target, lv, xoff, yoff, x, y, w, h);
				this.logGlError(`copyTexSub2D(t=0x${target.toString(16)},lv=${lv},${w}x${h},fbo=${this.boundReadFbo})`);
				returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'glTexParameteri': {
				let target = readArg(cpu, 0) >>> 0;
				if (target === GL_TEXTURE_2D_MULTISAMPLE) target = GL_TEXTURE_2D;
				const pname = readArg(cpu, 1) >>> 0;
				let param = readArg(cpu, 2) | 0;
				// Ignore desktop-only GL_TEXTURE_LOD_BIAS (0x8501), GL_TEXTURE_BORDER_COLOR (0x1004), GL_GENERATE_MIPMAP (0x8191)
				if (pname !== 0x8501 && pname !== 0x1004 && pname !== 0x8191) {
					// Map legacy/desktop wrap modes GL_CLAMP (0x2900) and GL_CLAMP_TO_BORDER (0x812d) -> GL_CLAMP_TO_EDGE (0x812f)
					if ((pname === 0x2802 || pname === 0x2803 || pname === 0x8072) && (param === 0x2900 || param === 0x812d)) {
						param = 0x812f;
					}
					gl.texParameteri(target, pname, param);
					const texId = this.boundTextures.get(this.boundTextureKey(target)) ?? 0;
					if (texId !== 0) {
						let meta = this.textureMeta.get(texId);
						if (!meta) {
							meta = { target, internalFormat: 0, width: 0, height: 0, levels: 0, params: new Map() };
							this.textureMeta.set(texId, meta);
						}
						meta.params.set(pname, { value: param });
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glTexParameterf': {
				let target = readArg(cpu, 0) >>> 0;
				if (target === GL_TEXTURE_2D_MULTISAMPLE) target = GL_TEXTURE_2D;
				const pname = readArg(cpu, 1) >>> 0;
				const param = u32ToF32(readArg(cpu, 2));
				if (pname !== 0x8501 && pname !== 0x1004) {
					gl.texParameterf(target, pname, param);
					const texId = this.boundTextures.get(this.boundTextureKey(target)) ?? 0;
					if (texId !== 0) {
						let meta = this.textureMeta.get(texId);
						if (!meta) {
							meta = { target, internalFormat: 0, width: 0, height: 0, levels: 0, params: new Map() };
							this.textureMeta.set(texId, meta);
						}
						meta.params.set(pname, { value: param, isFloat: true });
					}
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glTexParameterfv': {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGenerateMipmap': {
				const target = readArg(cpu, 0) >>> 0;
				gl.generateMipmap(target);
				this.logGlError(`genMipmap(t=0x${target.toString(16)})`);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glGenSamplers': {
				const n = readArg(cpu, 0) | 0;
				const pOut = readArg(cpu, 1) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < n; i++) {
						const s = gl.createSampler();
						const id = s ? this.allocId() : 0;
						if (s) this.samplers.set(id, s);
						mem.writeU32(pOut + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteSamplers': {
				const n = readArg(cpu, 0) | 0;
				const pIn = readArg(cpu, 1) >>> 0;
				if (pIn !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pIn + i * 4) >>> 0;
						const s = this.samplers.get(id);
						if (s) {
							gl.deleteSampler(s);
							this.samplers.delete(id);
							this.samplerMeta.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindSampler': {
				const unit = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				gl.bindSampler(unit, this.ensureSampler(id));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glSamplerParameteri': {
				const id = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const param = readArg(cpu, 2) | 0;
				const s = this.samplers.get(id);
				if (s) {
					gl.samplerParameteri(s, pname, param);
					let pmap = this.samplerMeta.get(id);
					if (!pmap) {
						pmap = new Map();
						this.samplerMeta.set(id, pmap);
					}
					pmap.set(pname, { value: param });
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glSamplerParameterf': {
				const id = readArg(cpu, 0) >>> 0;
				const pname = readArg(cpu, 1) >>> 0;
				const param = u32ToF32(readArg(cpu, 2));
				const s = this.samplers.get(id);
				if (s) {
					gl.samplerParameterf(s, pname, param);
					let pmap = this.samplerMeta.get(id);
					if (!pmap) {
						pmap = new Map();
						this.samplerMeta.set(id, pmap);
					}
					pmap.set(pname, { value: param, isFloat: true });
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}

			// --- Framebuffers & Renderbuffers ---
			case 'glGenFramebuffers': {
				const n = readArg(cpu, 0) | 0;
				const pOut = readArg(cpu, 1) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < n; i++) {
						const fb = gl.createFramebuffer();
						const id = fb ? this.allocId() : 0;
						if (fb) this.framebuffers.set(id, fb);
						mem.writeU32(pOut + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteFramebuffers': {
				const n = readArg(cpu, 0) | 0;
				const pIn = readArg(cpu, 1) >>> 0;
				if (pIn !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pIn + i * 4) >>> 0;
						const fb = this.framebuffers.get(id);
						if (fb) {
							gl.deleteFramebuffer(fb);
							this.framebuffers.delete(id);
							this.framebufferMeta.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindFramebuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				if (target === 0x8d40 /* FRAMEBUFFER */ || target === 0x8ca9 /* DRAW_FRAMEBUFFER */) {
					this.boundDrawFbo = id;
				}
				if (target === 0x8d40 /* FRAMEBUFFER */ || target === 0x8ca8 /* READ_FRAMEBUFFER */) {
					this.boundReadFbo = id;
				}
				const hasFbo = id === 0 || this.framebuffers.has(id);
				const fbo = this.ensureFramebuffer(id);
				gl.bindFramebuffer(target, fbo);
				const retTag = !hasFbo && fbo
					? (() => {
						const esp = cpu.regs[4] >>> 0;
						const retEip = mem.isMapped(esp, 4) ? mem.readU32(esp) >>> 0 : 0;
						return `,created=1,ret=0x${retEip.toString(16)}`;
					})()
					: '';
				this.logFrameDebug(`bindFbo(0x${target.toString(16)},${id},known=${+hasFbo}${retTag})`);
				this.logGlError(`bindFbo(0x${target.toString(16)},${id},known=${+hasFbo})`);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCheckFramebufferStatus': {
				const st = gl.checkFramebufferStatus(readArg(cpu, 0) >>> 0) >>> 0;
				if (st !== 0x8cd5) {
					this.logFrameDebug(`checkFboStatus -> 0x${st.toString(16)}`);
				}
				returnStdcall(cpu, st, 1);
				return true;
			}
			case 'glIsFramebuffer': {
				returnStdcall(cpu, this.framebuffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glFramebufferTexture2D': {
				const fbTarget = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				let texTarget = readArg(cpu, 2) >>> 0;
				if (texTarget === GL_TEXTURE_2D_MULTISAMPLE) texTarget = GL_TEXTURE_2D;
				const texId = readArg(cpu, 3) >>> 0;
				const level = readArg(cpu, 4) | 0;
				gl.framebufferTexture2D(
					fbTarget,
					attachment,
					texTarget,
					this.ensureTexture(texId),
					level,
				);
				const fboId = fbTarget === 0x8ca8 /* READ_FRAMEBUFFER */ ? this.boundReadFbo : this.boundDrawFbo;
				if (fboId !== 0) {
					let meta = this.framebufferMeta.get(fboId);
					if (!meta) {
						meta = { attachments: new Map() };
						this.framebufferMeta.set(fboId, meta);
					}
					if (texId === 0) meta.attachments.delete(attachment);
					else meta.attachments.set(attachment, { attachment, kind: 'texture2d', target: texTarget, objectId: texId, level });
				}
				this.logGlError(`fbTex2D(att=0x${attachment.toString(16)},t=0x${texTarget.toString(16)},tex=${texId},lvl=${level})`);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glFramebufferTextureLayer': {
				const fbTarget = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				const texId = readArg(cpu, 2) >>> 0;
				const level = readArg(cpu, 3) | 0;
				const layer = readArg(cpu, 4) | 0;
				gl.framebufferTextureLayer(
					fbTarget,
					attachment,
					this.ensureTexture(texId),
					level,
					layer,
				);
				const fboId = fbTarget === 0x8ca8 /* READ_FRAMEBUFFER */ ? this.boundReadFbo : this.boundDrawFbo;
				if (fboId !== 0) {
					let meta = this.framebufferMeta.get(fboId);
					if (!meta) {
						meta = { attachments: new Map() };
						this.framebufferMeta.set(fboId, meta);
					}
					if (texId === 0) meta.attachments.delete(attachment);
					else meta.attachments.set(attachment, { attachment, kind: 'textureLayer', target: 0, objectId: texId, level, layer });
				}
				this.logGlError(`fbTexLayer(att=0x${attachment.toString(16)},tex=${texId},lvl=${level},layer=${layer})`);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glFramebufferRenderbuffer': {
				const fbTarget = readArg(cpu, 0) >>> 0;
				const attachment = readArg(cpu, 1) >>> 0;
				const rbTarget = readArg(cpu, 2) >>> 0;
				const rbId = readArg(cpu, 3) >>> 0;
				gl.framebufferRenderbuffer(
					fbTarget,
					attachment,
					rbTarget,
					this.ensureRenderbuffer(rbId),
				);
				const fboId = fbTarget === 0x8ca8 /* READ_FRAMEBUFFER */ ? this.boundReadFbo : this.boundDrawFbo;
				if (fboId !== 0) {
					let meta = this.framebufferMeta.get(fboId);
					if (!meta) {
						meta = { attachments: new Map() };
						this.framebufferMeta.set(fboId, meta);
					}
					if (rbId === 0) meta.attachments.delete(attachment);
					else meta.attachments.set(attachment, { attachment, kind: 'renderbuffer', target: rbTarget, objectId: rbId });
				}
				this.logGlError(`fbRb(att=0x${attachment.toString(16)},rb=${rbId})`);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDrawBuffers': {
				const n = readArg(cpu, 0) | 0;
				const pBufs = readArg(cpu, 1) >>> 0;
				if (pBufs !== 0 && n > 0) {
					const isDefaultFb = this.boundDrawFbo === 0;
					const bufs: number[] = [];
					for (let i = 0; i < n; i++) {
						const raw = mem.readU32(pBufs + i * 4) >>> 0;
						// Desktop GL uses GL_BACK_LEFT (0x0402) / GL_FRONT_LEFT (0x0400) for default FB;
						// WebGL2 only accepts GL_BACK (0x0405) or GL_NONE (0) on default FB.
						bufs.push(raw === 0x0402 || raw === 0x0400 || (isDefaultFb && raw === 0x8ce0) ? 0x0405 : raw);
					}
					gl.drawBuffers(bufs);
					if (!isDefaultFb) {
						let meta = this.framebufferMeta.get(this.boundDrawFbo);
						if (!meta) {
							meta = { attachments: new Map() };
							this.framebufferMeta.set(this.boundDrawFbo, meta);
						}
						meta.drawBuffers = [...bufs];
					}
					this.logFrameDebug(`drawBuffers(fbo=${this.boundDrawFbo},[${bufs.map((b) => '0x' + b.toString(16)).join(',')}])`);
					this.logGlError(`drawBuffers(fbo=${this.boundDrawFbo},[${bufs.map((b) => '0x' + b.toString(16)).join(',')}])`);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glReadBuffer': {
				const raw = readArg(cpu, 0) >>> 0;
				const isDefaultFb = !gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
				const mapped =
					raw === 0x0402 || raw === 0x0400 || (isDefaultFb && raw === 0x8ce0)
						? 0x0405
						: raw;
				gl.readBuffer(mapped);
				this.logGlError(`readBuffer(0x${raw.toString(16)}->0x${mapped.toString(16)})`);
				returnStdcall(cpu, 0, 1);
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
			case 'glInvalidateFramebuffer': {
				// Pure tile-GPU discard hint; desktop attachment enums cause GL_INVALID_ENUM
				// on ANGLE/SwiftShader WebGL2. Safe no-op preserving stdcall stack.
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGenRenderbuffers': {
				const n = readArg(cpu, 0) | 0;
				const pOut = readArg(cpu, 1) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < n; i++) {
						const rb = gl.createRenderbuffer();
						const id = rb ? this.allocId() : 0;
						if (rb) this.renderbuffers.set(id, rb);
						mem.writeU32(pOut + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteRenderbuffers': {
				const n = readArg(cpu, 0) | 0;
				const pIn = readArg(cpu, 1) >>> 0;
				if (pIn !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pIn + i * 4) >>> 0;
						const rb = this.renderbuffers.get(id);
						if (rb) {
							gl.deleteRenderbuffer(rb);
							this.renderbuffers.delete(id);
							this.renderbufferMeta.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBindRenderbuffer': {
				const target = readArg(cpu, 0) >>> 0;
				const id = readArg(cpu, 1) >>> 0;
				this.boundRenderbuffer = id;
				gl.bindRenderbuffer(target, this.ensureRenderbuffer(id));
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glIsRenderbuffer': {
				returnStdcall(cpu, this.renderbuffers.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glRenderbufferStorage': {
				const target = readArg(cpu, 0) >>> 0;
				const internalFormat = mapInternalFormat(readArg(cpu, 1) >>> 0, 0, 0);
				const w = readArg(cpu, 2) | 0;
				const h = readArg(cpu, 3) | 0;
				gl.renderbufferStorage(target, internalFormat, w, h);
				if (this.boundRenderbuffer !== 0) {
					this.renderbufferMeta.set(this.boundRenderbuffer, { target, internalFormat, width: w, height: h, samples: 0 });
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glRenderbufferStorageMultisample': {
				const target = readArg(cpu, 0) >>> 0;
				const samples = Math.min(readArg(cpu, 1) | 0, Number(gl.getParameter(gl.MAX_SAMPLES) || 1));
				const internalFormat = mapInternalFormat(readArg(cpu, 2) >>> 0, 0, 0);
				const w = readArg(cpu, 3) | 0;
				const h = readArg(cpu, 4) | 0;
				if (samples > 1) gl.renderbufferStorageMultisample(target, samples, internalFormat, w, h);
				else gl.renderbufferStorage(target, internalFormat, w, h);
				if (this.boundRenderbuffer !== 0) {
					this.renderbufferMeta.set(this.boundRenderbuffer, { target, internalFormat, width: w, height: h, samples });
				}
				returnStdcall(cpu, 0, 5);
				return true;
			}

			// --- Draw calls ---
			case 'glDrawArrays': {
				const mode = readArg(cpu, 0) >>> 0;
				const first = readArg(cpu, 1) | 0;
				const count = readArg(cpu, 2) | 0;
				const uboId = this.boundBuffers.get(0x8a11) ?? 0;
				const uboSz = uboId ? (this.bufferSizes.get(uboId) ?? -1) : 0;
				gl.drawArrays(mode, first, count);
				this.drawCallCount++;
				if (this.boundDrawFbo === 0 && typeof gl.readPixels === 'function' && typeof gl.isEnabled === 'function') {
					const px = new Uint8Array(4);
					gl.readPixels(Math.floor(this.width / 2), Math.floor(this.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
					const sc = gl.isEnabled(gl.SCISSOR_TEST) ? Array.from(gl.getParameter(gl.SCISSOR_BOX) || []) : 'off';
					this.logFrameDebug(`drawArrays0(m=0x${mode.toString(16)},f=${first},c=${count},p=${this.activeProgramId},sc=${sc},dt=${+gl.isEnabled(gl.DEPTH_TEST)},bl=${+gl.isEnabled(gl.BLEND)},cf=${+gl.isEnabled(gl.CULL_FACE)},st=${+gl.isEnabled(gl.STENCIL_TEST)},px=[${px}])`);
					this.logFrameDebug(this.dumpProgramSummary(this.activeProgramId));
				} else {
					const st =
						typeof gl.checkFramebufferStatus === 'function'
							? gl.checkFramebufferStatus(0x8d40)
							: 0x8cd5;
					const stTag = st === 0x8cd5 ? '' : `,fboSt=0x${st.toString(16)}`;
					let pxTag = '';
					if (typeof gl.readPixels === 'function' && !this.loggedDrawFboPx.has(this.boundDrawFbo)) {
						this.loggedDrawFboPx.add(this.boundDrawFbo);
						const px = new Uint8Array(4);
						gl.readPixels(Math.floor(this.width / 2), Math.floor(this.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
						pxTag = `,px=[${px}]`;
					}
					this.logFrameDebug(`drawArrays(m=0x${mode.toString(16)},f=${first},c=${count},p=${this.activeProgramId},fbo=${this.boundDrawFbo}${stTag},ubo=${uboId}:${uboSz}${pxTag})`);
					if (this.activeProgramId === 551 && count === 28 && !this.loggedP551) {
						this.loggedP551 = true;
						this.logFrameDebug(this.dumpProgramSummary(551));
					}
				}
				this.logGlError(`drawArrays(p=${this.activeProgramId},fbo=${this.boundDrawFbo})`);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glDrawArraysInstanced': {
				gl.drawArraysInstanced(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) | 0,
					readArg(cpu, 2) | 0,
					readArg(cpu, 3) | 0,
				);
				this.drawCallCount++;
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDrawElements': {
				const mode = readArg(cpu, 0) >>> 0;
				const count = readArg(cpu, 1) | 0;
				const type = readArg(cpu, 2) >>> 0;
				const off = readArg(cpu, 3) >>> 0;
				const uboId = this.boundBuffers.get(0x8a11) ?? 0;
				const uboSz = uboId ? (this.bufferSizes.get(uboId) ?? -1) : 0;
				gl.drawElements(mode, count, type, off);
				this.drawCallCount++;
				if (this.boundDrawFbo === 0 && typeof gl.readPixels === 'function' && typeof gl.isEnabled === 'function') {
					const px = new Uint8Array(4);
					gl.readPixels(Math.floor(this.width / 2), Math.floor(this.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
					const sc = gl.isEnabled(gl.SCISSOR_TEST) ? Array.from(gl.getParameter(gl.SCISSOR_BOX) || []) : 'off';
					this.logFrameDebug(`drawElements0(m=0x${mode.toString(16)},c=${count},t=0x${type.toString(16)},o=${off},p=${this.activeProgramId},sc=${sc},dt=${+gl.isEnabled(gl.DEPTH_TEST)},bl=${+gl.isEnabled(gl.BLEND)},cf=${+gl.isEnabled(gl.CULL_FACE)},st=${+gl.isEnabled(gl.STENCIL_TEST)},px=[${px}])`);
					if (count === 780) this.logFrameDebug(this.dumpProgramSummary(this.activeProgramId));
				} else {
					this.logFrameDebug(`drawElements(m=0x${mode.toString(16)},c=${count},t=0x${type.toString(16)},o=${off},p=${this.activeProgramId},fbo=${this.boundDrawFbo},ubo=${uboId}:${uboSz})`);
				}
				this.logGlError(`drawElements(p=${this.activeProgramId},fbo=${this.boundDrawFbo})`);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glDrawElementsInstanced': {
				gl.drawElementsInstanced(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) | 0,
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) >>> 0,
					readArg(cpu, 4) | 0,
				);
				this.drawCallCount++;
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glDrawRangeElements': {
				gl.drawRangeElements(
					readArg(cpu, 0) >>> 0,
					readArg(cpu, 1) >>> 0,
					readArg(cpu, 2) >>> 0,
					readArg(cpu, 3) | 0,
					readArg(cpu, 4) >>> 0,
					readArg(cpu, 5) >>> 0,
				);
				this.drawCallCount++;
				returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'glReadPixels': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = readArg(cpu, 2) | 0;
				const height = readArg(cpu, 3) | 0;
				const format = readArg(cpu, 4) >>> 0;
				const type = readArg(cpu, 5) >>> 0;
				const pPixels = readArg(cpu, 6) >>> 0;
				if (pPixels !== 0 && width > 0 && height > 0) {
					const outFormat = format === GL_BGRA ? GL_RGBA : format;
					const bpp = bytesPerPixel(outFormat, type);
					const buf = new Uint8Array(width * height * bpp);
					gl.readPixels(x, y, width, height, outFormat, type, buf);
					if (format === GL_BGRA && type === GL_UNSIGNED_BYTE) {
						for (let i = 0; i + 2 < buf.length; i += 4) {
							const tmp = buf[i];
							buf[i] = buf[i + 2];
							buf[i + 2] = tmp;
						}
					}
					mem.writeBytes(pPixels, buf);
				}
				returnStdcall(cpu, 0, 7);
				return true;
			}

			// --- Queries & Syncs (used by DeviceGL::beginFrame / endFrame) ---
			case 'glGenQueries': {
				const n = readArg(cpu, 0) | 0;
				const pOut = readArg(cpu, 1) >>> 0;
				if (pOut !== 0) {
					for (let i = 0; i < n; i++) {
						const q = gl.createQuery();
						const id = this.allocId();
						if (q) this.queries.set(id, q);
						mem.writeU32(pOut + i * 4, id);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glDeleteQueries': {
				const n = readArg(cpu, 0) | 0;
				const pIn = readArg(cpu, 1) >>> 0;
				if (pIn !== 0) {
					for (let i = 0; i < n; i++) {
						const id = mem.readU32(pIn + i * 4) >>> 0;
						const q = this.queries.get(id);
						if (q) {
							gl.deleteQuery(q);
							this.queries.delete(id);
						}
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glBeginQuery': {
				// WebGL2 does not support GL_TIME_ELAPSED (0x88BF) without EXT_disjoint_timer_query_webgl2
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glEndQuery': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glQueryCounter': {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetQueryObjectiv':
			case 'glGetQueryObjectuiv': {
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					mem.writeU32(pParams, pname === GL_QUERY_RESULT_AVAILABLE ? 1 : 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetQueryObjecti64v':
			case 'glGetQueryObjectui64v': {
				const pname = readArg(cpu, 1) >>> 0;
				const pParams = readArg(cpu, 2) >>> 0;
				if (pParams !== 0) {
					mem.writeU32(pParams, pname === GL_QUERY_RESULT_AVAILABLE ? 1 : 0);
					mem.writeU32(pParams + 4, 0);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glFenceSync': {
				const id = this.allocId();
				this.syncs.set(id, true);
				returnStdcall(cpu, id, 2);
				return true;
			}
			case 'glDeleteSync': {
				this.syncs.delete(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glClientWaitSync': {
				// (GLsync sync, GLbitfield flags, GLuint64 timeout) -> 4 stack dwords on x86-32
				returnStdcall(cpu, GL_ALREADY_SIGNALED, 4);
				return true;
			}
			case 'glWaitSync': {
				// (GLsync sync, GLbitfield flags, GLuint64 timeout) -> 4 stack dwords on x86-32
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetSynciv': {
				const pname = readArg(cpu, 1) >>> 0;
				const pLen = readArg(cpu, 3) >>> 0;
				const pVal = readArg(cpu, 4) >>> 0;
				if (pLen !== 0) mem.writeU32(pLen, 1);
				if (pVal !== 0) mem.writeU32(pVal, pname === GL_SYNC_STATUS ? GL_SIGNALED : 0);
				returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'glIsSync': {
				returnStdcall(cpu, this.syncs.has(readArg(cpu, 0) >>> 0) ? 1 : 0, 1);
				return true;
			}
			case 'glDebugMessageCallback':
			case 'glDebugMessageCallbackARB':
			case 'glDebugMessageControl':
			case 'glDebugMessageControlARB':
			case 'glPushDebugGroup':
			case 'glPopDebugGroup':
			case 'glObjectLabel': {
				const arity: Record<string, number> = {
					glDebugMessageCallback: 2,
					glDebugMessageCallbackARB: 2,
					glDebugMessageControl: 6,
					glDebugMessageControlARB: 6,
					glPushDebugGroup: 4,
					glPopDebugGroup: 0,
					glObjectLabel: 4,
				};
				returnStdcall(cpu, 0, arity[fn] ?? 0);
				return true;
			}

			default:
				return false;
		}
	}
}
