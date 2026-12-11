// Hardware-accelerated LWJGL 2 -> WebGL2 + WebAudio OpenAL bridge for vibeDOS Java 8 / Minecraft 1.12.2.

export interface LwjglNativeTarget {
	registerNative(
		className: string,
		methodName: string,
		descriptor: string | '*',
		fn: (args: unknown[]) => unknown
	): void;
	createString(value: string): unknown;
	extractString(obj: unknown): string;
	createObject(className: string, nativeData?: unknown): unknown;
	createObjectArray?(elementClassName: string, length: number): unknown;
	extractByteBuffer(obj: unknown): Uint8Array | null;
	extractFloatBuffer(obj: unknown): Float32Array | null;
	extractIntBuffer(obj: unknown): Int32Array | null;
}

export interface KeyEventRecord {
	key: number;
	state: boolean;
	char: number;
	nanos: bigint;
}

export interface MouseEventRecord {
	button: number;
	state: boolean;
	x: number;
	y: number;
	dx: number;
	dy: number;
	dwheel: number;
	nanos: bigint;
}

// OpenGL constants used by LWJGL 2 / Minecraft 1.12.2
export const GL_POINTS = 0x0000;
export const GL_LINES = 0x0001;
export const GL_LINE_STRIP = 0x0003;
export const GL_TRIANGLES = 0x0004;
export const GL_TRIANGLE_STRIP = 0x0005;
export const GL_TRIANGLE_FAN = 0x0006;
export const GL_QUADS = 0x0007;
export const GL_MODELVIEW = 0x1700;
export const GL_PROJECTION = 0x1701;
export const GL_TEXTURE = 0x1702;
export const GL_MODELVIEW_MATRIX = 0x0ba6;
export const GL_PROJECTION_MATRIX = 0x0ba7;
export const GL_TEXTURE_2D = 0x0de1;
export const GL_DEPTH_TEST = 0x0b71;
export const GL_ALPHA_TEST = 0x0bc0;
export const GL_BLEND = 0x0be2;
export const GL_CULL_FACE = 0x0b44;
export const GL_SCISSOR_TEST = 0x0c11;
export const GL_FOG = 0x0b60;
export const GL_COLOR_BUFFER_BIT = 0x4000;
export const GL_DEPTH_BUFFER_BIT = 0x0100;
export const GL_VENDOR = 0x1f00;
export const GL_RENDERER = 0x1f01;
export const GL_VERSION = 0x1f02;
export const GL_EXTENSIONS = 0x1f03;
export const GL_MAX_TEXTURE_SIZE = 0x0d33;
export const GL_FRAMEBUFFER_COMPLETE = 0x8cd5;

// DOM KeyboardEvent.code -> LWJGL 2 Keyboard.KEY_* mapping
export const DOM_CODE_TO_LWJGL_KEY: Record<string, number> = {
	Escape: 1,
	Digit1: 2,
	Digit2: 3,
	Digit3: 4,
	Digit4: 5,
	Digit5: 6,
	Digit6: 7,
	Digit7: 8,
	Digit8: 9,
	Digit9: 10,
	Digit0: 11,
	Minus: 12,
	Equal: 13,
	Backspace: 14,
	Tab: 15,
	KeyQ: 16,
	KeyW: 17,
	KeyE: 18,
	KeyR: 19,
	KeyT: 20,
	KeyY: 21,
	KeyU: 22,
	KeyI: 23,
	KeyO: 24,
	KeyP: 25,
	BracketLeft: 26,
	BracketRight: 27,
	Enter: 28,
	ControlLeft: 29,
	KeyA: 30,
	KeyS: 31,
	KeyD: 32,
	KeyF: 33,
	KeyG: 34,
	KeyH: 35,
	KeyJ: 36,
	KeyK: 37,
	KeyL: 38,
	Semicolon: 39,
	Quote: 40,
	Backquote: 41,
	ShiftLeft: 42,
	Backslash: 43,
	KeyZ: 44,
	KeyX: 45,
	KeyC: 46,
	KeyV: 47,
	KeyB: 48,
	KeyN: 49,
	KeyM: 50,
	Comma: 51,
	Period: 52,
	Slash: 53,
	ShiftRight: 54,
	AltLeft: 56,
	Space: 57,
	CapsLock: 58,
	F1: 59,
	F2: 60,
	F3: 61,
	F4: 62,
	F5: 63,
	F6: 64,
	F7: 65,
	F8: 66,
	F9: 67,
	F10: 68,
	F11: 87,
	F12: 88,
	ArrowUp: 200,
	ArrowLeft: 203,
	ArrowRight: 205,
	ArrowDown: 208,
	Delete: 211,
};

const LWJGL_KEY_NAMES: Record<number, string> = {
	0: 'NONE', 1: 'ESCAPE',
	2: '1', 3: '2', 4: '3', 5: '4', 6: '5', 7: '6', 8: '7', 9: '8', 10: '9', 11: '0',
	12: 'MINUS', 13: 'EQUALS', 14: 'BACK', 15: 'TAB',
	16: 'Q', 17: 'W', 18: 'E', 19: 'R', 20: 'T', 21: 'Y', 22: 'U', 23: 'I', 24: 'O', 25: 'P',
	26: 'LBRACKET', 27: 'RBRACKET', 28: 'RETURN', 29: 'LCONTROL',
	30: 'A', 31: 'S', 32: 'D', 33: 'F', 34: 'G', 35: 'H', 36: 'J', 37: 'K', 38: 'L',
	39: 'SEMICOLON', 40: 'APOSTROPHE', 41: 'GRAVE', 42: 'LSHIFT', 43: 'BACKSLASH',
	44: 'Z', 45: 'X', 46: 'C', 47: 'V', 48: 'B', 49: 'N', 50: 'M',
	51: 'COMMA', 52: 'PERIOD', 53: 'SLASH', 54: 'RSHIFT', 56: 'LMENU', 57: 'SPACE', 58: 'CAPITAL',
	59: 'F1', 60: 'F2', 61: 'F3', 62: 'F4', 63: 'F5', 64: 'F6', 65: 'F7', 66: 'F8', 67: 'F9', 68: 'F10',
	87: 'F11', 88: 'F12', 157: 'RCONTROL', 184: 'RMENU',
	200: 'UP', 203: 'LEFT', 205: 'RIGHT', 208: 'DOWN', 211: 'DELETE',
};
const LWJGL_NAME_TO_KEY: Record<string, number> = {};
for (const [k, v] of Object.entries(LWJGL_KEY_NAMES)) {
	LWJGL_NAME_TO_KEY[v] = Number(k);
}

const MAT4_TMP = new Float32Array(16);
const MAT4_WORK = new Float32Array(16);
const QUAD_TRI_OFFSETS = [0, 1, 2, 0, 2, 3];

function mat4Identity(): Float32Array {
	const m = new Float32Array(16);
	m[0] = 1;
	m[5] = 1;
	m[10] = 1;
	m[15] = 1;
	return m;
}

function mat4SetIdentity(m: Float32Array): void {
	m.fill(0);
	m[0] = 1;
	m[5] = 1;
	m[10] = 1;
	m[15] = 1;
}

function mat4Multiply(a: Float32Array, b: Float32Array, out: Float32Array): Float32Array {
	const r = MAT4_TMP;
	for (let c = 0; c < 4; c++) {
		const c4 = c * 4;
		const b0 = b[c4];
		const b1 = b[c4 + 1];
		const b2 = b[c4 + 2];
		const b3 = b[c4 + 3];
		r[c4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
		r[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
		r[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
		r[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
	}
	out.set(r);
	return out;
}

const FIXED_FUNC_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec2 aUv1;
uniform mat4 uMvp;
uniform mat4 uTexMat0;
uniform mat4 uTexMat1;
out vec2 vUv;
out vec2 vUv1;
out vec4 vColor;
out float vDepth;
void main() {
	vec4 pos = uMvp * vec4(aPos, 1.0);
	gl_Position = pos;
	vUv = (uTexMat0 * vec4(aUv, 0.0, 1.0)).xy;
	vUv1 = (uTexMat1 * vec4(aUv1, 0.0, 1.0)).xy;
	vColor = aColor;
	vDepth = abs(pos.w);
}`;

const FIXED_FUNC_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in vec2 vUv1;
in vec4 vColor;
in float vDepth;
uniform sampler2D uTex;
uniform int uUseTex;
uniform sampler2D uTex1;
uniform int uUseTex1;
uniform int uAlphaTest;
uniform float uAlphaRef;
uniform int uFogEnabled;
uniform vec4 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;
out vec4 fragColor;
void main() {
	vec4 col = vColor;
	if (uUseTex != 0) {
		col *= texture(uTex, vUv);
	}
	if (uUseTex1 != 0) {
		col.rgb *= texture(uTex1, clamp(vUv1, 0.0, 1.0)).rgb;
	}
	if (uAlphaTest != 0 && col.a <= uAlphaRef) {
		discard;
	}
	if (uFogEnabled != 0) {
		float f = clamp((uFogEnd - vDepth) / max(0.0001, uFogEnd - uFogStart), 0.0, 1.0);
		col.rgb = mix(uFogColor.rgb, col.rgb, f);
	}
	fragColor = col;
}`;

export interface GlTextureLevelSnapshot {
	level: number;
	width: number;
	height: number;
	rgba: Uint8Array | null;
}

export interface GlTextureSnapshot {
	id: number;
	params: Array<[number, number]>;
	levels: GlTextureLevelSnapshot[];
}

export interface GlRenderbufferSnapshot {
	id: number;
	internalFormat: number;
	width: number;
	height: number;
}

export interface GlFramebufferSnapshot {
	id: number;
	texAttachments: Array<[number, number, number]>; // [attachment, texId, level]
	rbAttachments: Array<[number, number]>; // [attachment, rbId]
}

export interface LwjglSnapshot {
	nextId: number;
	width: number;
	height: number;
	title: string;
	caps: Array<[number, boolean]>;
	tex2DEnabled: [boolean, boolean];
	boundTextures: [number, number];
	activeTextureUnit: number;
	blendState: [number, number, number, number];
	depthFunc: number;
	depthMask: boolean;
	cullFace: number;
	alphaFunc: number;
	alphaRef: number;
	clearColor: [number, number, number, number];
	colorMask: [boolean, boolean, boolean, boolean];
	curColor: [number, number, number, number];
	matrixMode: number;
	projectionTop: Float32Array;
	modelviewTop: Float32Array;
	textures: GlTextureSnapshot[];
	renderbuffers: GlRenderbufferSnapshot[];
	framebuffers: GlFramebufferSnapshot[];
	buffers: Array<[number, Uint8Array]>;
	displayLists: Array<[number, Array<{ mode: number; data: Float32Array }>]>;
}

export class LwjglBridge {
	canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
	gl: WebGL2RenderingContext | null = null;
	audioCtx: AudioContext | null = null;

	// Display state
	created = false;
	closeRequested = false;
	active = true;
	width = 854;
	height = 480;
	resized = false;
	title = 'Minecraft 1.12.2';
	vsync = true;
	resizable = true;
	fullscreen = false;
	frameCount = 0;
	drawCalls = 0;
	verticesSubmitted = 0;

	// OpenGL matrix stacks
	matrixMode = GL_MODELVIEW;
	readonly modelviewStack: Float32Array[] = [mat4Identity()];
	readonly projectionStack: Float32Array[] = [mat4Identity()];
	readonly textureStack: Float32Array[] = [mat4Identity()];
	readonly textureStack1: Float32Array[] = [mat4Identity()];

	// Fixed-function state
	readonly caps = new Map<number, boolean>();
	alphaFunc = 0x0204; // GL_GREATER
	alphaRef = 0.1;
	fogStart = 0;
	fogEnd = 128;
	readonly fogColor = new Float32Array([0.7, 0.8, 1.0, 1.0]);
	clearColor = [0, 0, 0, 1];
	private colorMaskState: [boolean, boolean, boolean, boolean] = [true, true, true, true];
	private blendState: [number, number, number, number] = [1, 0, 1, 0]; // GL_ONE, GL_ZERO
	private depthFuncState = 0x0201; // GL_LESS
	private depthMaskState = true;
	private cullFaceState = 0x0405; // GL_BACK
	boundTexture = 0;
	private readonly boundTextures = [0, 0];
	private proxyTexWidth = 0;
	private proxyTexHeight = 0;
	private unpackRowLength = 0;
	private unpackSkipPixels = 0;
	private unpackSkipRows = 0;
	activeTextureUnit = 0x84c0; // GL_TEXTURE0
	private clientActiveTexture = 0x84c0; // GL_TEXTURE0
	private readonly tex2DEnabled = [false, false];
	boundBuffer = 0;
	boundFramebuffer = 0;
	boundProgram = 0;

	// Client-side vertex array pointers (for Minecraft BufferBuilder / VBO glDrawArrays)
	private readonly clientStates = new Set<number>();
	private clientTex1Enabled = false;
	private vertexPtr: { size: number; type: number; stride: number; data: Uint8Array } | null = null;
	private texCoordPtr: { size: number; type: number; stride: number; data: Uint8Array } | null = null;
	private texCoordPtr1: { size: number; type: number; stride: number; data: Uint8Array } | null = null;
	private colorPtr: { size: number; type: number; stride: number; data: Uint8Array } | null = null;

	// Immediate-mode vertex buffer (11 floats per vertex: x, y, z, u, v, r, g, b, a, u1, v1)
	private immMode = -1;
	private immFloats: number[] = [];
	private curU = 0;
	private curV = 0;
	private curU1 = 240;
	private curV1 = 240;
	private curR = 1;
	private curG = 1;
	private curB = 1;
	private curA = 1;

	// Display lists (recorded fixed-function vertex batches for sky, stars, and non-VBO chunks)
	private recordingListId = 0;
	private recordingListExec = false;
	private readonly displayLists = new Map<number, Array<{ mode: number; data: Float32Array }>>();

	// WebGL2 resource handle maps (integer OpenGL handles -> WebGL2 objects)
	private nextId = 1;
	private readonly textures = new Map<number, WebGLTexture | null>();
	private readonly buffers = new Map<number, WebGLBuffer | null>();
	private readonly bufferBytes = new Map<number, Uint8Array>();
	private readonly shaders = new Map<number, WebGLShader | null>();
	private readonly programs = new Map<number, WebGLProgram | null>();
	private readonly framebuffers = new Map<number, WebGLFramebuffer | null>();
	private readonly renderbuffers = new Map<number, WebGLRenderbuffer | null>();
	private readonly uniforms = new Map<number, WebGLUniformLocation | null>();

	// Built-in fixed-function WebGL2 shader pipeline
	private ffProgram: WebGLProgram | null = null;
	private ffVao: WebGLVertexArrayObject | null = null;
	private ffVbo: WebGLBuffer | null = null;
	private ffVboByteCapacity = 0;
	private ffScratch = new Float32Array(4096 * 11);
	private readonly mvpScratch = new Float32Array(16);
	private ffMvpLoc: WebGLUniformLocation | null = null;
	private ffTexMat0Loc: WebGLUniformLocation | null = null;
	private ffTexMat1Loc: WebGLUniformLocation | null = null;
	private ffTexLoc: WebGLUniformLocation | null = null;
	private ffUseTexLoc: WebGLUniformLocation | null = null;
	private ffTex1Loc: WebGLUniformLocation | null = null;
	private ffUseTex1Loc: WebGLUniformLocation | null = null;
	private ffAlphaTestLoc: WebGLUniformLocation | null = null;
	private ffAlphaRefLoc: WebGLUniformLocation | null = null;
	private ffFogEnabledLoc: WebGLUniformLocation | null = null;
	private ffFogColorLoc: WebGLUniformLocation | null = null;
	private ffFogStartLoc: WebGLUniformLocation | null = null;
	private ffFogEndLoc: WebGLUniformLocation | null = null;

	// Cached fixed-function uniform state to avoid redundant WebGL2 driver calls
	private lastUsedProgram: WebGLProgram | null = null;
	private lastUseTex = -1;
	private lastUseTex1 = -1;
	private lastAlphaTest = -1;
	private lastAlphaRef = Number.NaN;
	private lastFogEnabled = -1;
	private lastFogStart = Number.NaN;
	private lastFogEnd = Number.NaN;
	private readonly lastFogColor = new Float32Array([Number.NaN, Number.NaN, Number.NaN, Number.NaN]);

	// Input state
	readonly keysDown = new Uint8Array(256);
	readonly keyEvents: KeyEventRecord[] = [];
	currentKeyEvent: KeyEventRecord | null = null;

	readonly mouseButtonsDown = new Uint8Array(8);
	readonly mouseEvents: MouseEventRecord[] = [];
	currentMouseEvent: MouseEventRecord | null = null;
	mouseX = 0;
	mouseY = 0;
	mouseDX = 0;
	mouseDY = 0;
	mouseDWheel = 0;
	mouseGrabbed = false;

	// OpenAL state
	alCreated = false;
	private nextAlId = 1;
	private readonly alBuffers = new Map<number, { format: number; data: Uint8Array; freq: number }>();
	private readonly alSources = new Map<number, { buffer: number; gain: number; pitch: number; playing: boolean }>();

	// Optional shadow state recording for JVM + WebGL2 snapshot export (disabled during normal play)
	recordSnapshots = false;
	private readonly shadowTextures = new Map<
		number,
		{ params: Map<number, number>; levels: Map<number, { width: number; height: number; rgba: Uint8Array | null }> }
	>();
	private readonly shadowRenderbuffers = new Map<number, { internalFormat: number; width: number; height: number }>();
	private readonly shadowFramebuffers = new Map<
		number,
		{ texAttachments: Map<number, [number, number]>; rbAttachments: Map<number, number> }
	>();
	private boundRenderbuffer = 0;

	// Optional callbacks for UI and VM scheduler
	onTitleChange?: (title: string) => void;
	onFrame?: () => void;
	onTick?: () => void;
	onGrabChange?: (grabbed: boolean) => void;

	attachCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): void {
		this.canvas = canvas;
		this.width = canvas.width || 854;
		this.height = canvas.height || 480;
		const gl = canvas.getContext('webgl2', {
			alpha: true,
			premultipliedAlpha: false,
			antialias: false,
			depth: true,
			preserveDrawingBuffer: true,
			powerPreference: 'high-performance',
		}) as WebGL2RenderingContext | null;
		if (gl) {
			this.gl = gl;
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
			this.initFixedFunctionPipeline(gl);
		}
	}

	private initFixedFunctionPipeline(gl: WebGL2RenderingContext): void {
		const vs = gl.createShader(gl.VERTEX_SHADER);
		const fs = gl.createShader(gl.FRAGMENT_SHADER);
		if (!vs || !fs) return;
		gl.shaderSource(vs, FIXED_FUNC_VERT);
		gl.compileShader(vs);
		gl.shaderSource(fs, FIXED_FUNC_FRAG);
		gl.compileShader(fs);
		const prog = gl.createProgram();
		if (!prog) return;
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.linkProgram(prog);
		this.ffProgram = prog;
		this.ffMvpLoc = gl.getUniformLocation(prog, 'uMvp');
		this.ffTexMat0Loc = gl.getUniformLocation(prog, 'uTexMat0');
		this.ffTexMat1Loc = gl.getUniformLocation(prog, 'uTexMat1');
		this.ffTexLoc = gl.getUniformLocation(prog, 'uTex');
		this.ffUseTexLoc = gl.getUniformLocation(prog, 'uUseTex');
		this.ffTex1Loc = gl.getUniformLocation(prog, 'uTex1');
		this.ffUseTex1Loc = gl.getUniformLocation(prog, 'uUseTex1');
		this.ffAlphaTestLoc = gl.getUniformLocation(prog, 'uAlphaTest');
		this.ffAlphaRefLoc = gl.getUniformLocation(prog, 'uAlphaRef');
		this.ffFogEnabledLoc = gl.getUniformLocation(prog, 'uFogEnabled');
		this.ffFogColorLoc = gl.getUniformLocation(prog, 'uFogColor');
		this.ffFogStartLoc = gl.getUniformLocation(prog, 'uFogStart');
		this.ffFogEndLoc = gl.getUniformLocation(prog, 'uFogEnd');

		this.ffVao = gl.createVertexArray();
		this.ffVbo = gl.createBuffer();
		this.ffVboByteCapacity = 0;
		gl.useProgram(prog);
		gl.uniform1i(this.ffTexLoc, 0);
		gl.uniform1i(this.ffTex1Loc, 1);
		this.lastUsedProgram = prog;
		gl.bindVertexArray(this.ffVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.ffVbo);
		const stride = 11 * 4;
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 3 * 4);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 5 * 4);
		gl.enableVertexAttribArray(3);
		gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 9 * 4);
		gl.bindVertexArray(null);
	}

	private ensureScratchFloats(neededFloats: number): Float32Array {
		if (neededFloats <= this.ffScratch.length) return this.ffScratch;
		let next = this.ffScratch.length;
		while (next < neededFloats) next *= 2;
		this.ffScratch = new Float32Array(next);
		return this.ffScratch;
	}

	private submitFixedFunctionVerts(drawMode: number, data: Float32Array, floatCount: number): void {
		if (this.recordingListId !== 0) {
			const list = this.displayLists.get(this.recordingListId);
			if (list && floatCount > 0) {
				list.push({ mode: drawMode, data: data.subarray(0, floatCount).slice() });
			}
			if (!this.recordingListExec) return;
		}
		const vertCount = (floatCount / 11) | 0;
		this.drawCalls++;
		this.verticesSubmitted += vertCount;

		const gl = this.gl;
		if (!gl || !this.ffProgram || !this.ffVao || !this.ffVbo || vertCount <= 0) return;

		const prog = this.boundProgram > 0 ? (this.programs.get(this.boundProgram) ?? this.ffProgram) : this.ffProgram;
		const progChanged = prog !== this.lastUsedProgram;
		if (progChanged) {
			gl.useProgram(prog);
			this.lastUsedProgram = prog;
		}

		const mvp = this.getMvpMatrix();
		gl.uniformMatrix4fv(this.ffMvpLoc, false, mvp);

		if (prog === this.ffProgram) {
			const useTex = this.tex2DEnabled[0] && this.boundTextures[0] > 0 ? 1 : 0;
			if (progChanged || useTex !== this.lastUseTex) {
				gl.uniform1i(this.ffUseTexLoc, useTex);
				this.lastUseTex = useTex;
			}
			if (useTex !== 0) {
				gl.uniformMatrix4fv(this.ffTexMat0Loc, false, this.textureStack[this.textureStack.length - 1]);
			}
			const useTex1 = this.tex2DEnabled[1] && this.boundTextures[1] > 0 ? 1 : 0;
			if (progChanged || useTex1 !== this.lastUseTex1) {
				gl.uniform1i(this.ffUseTex1Loc, useTex1);
				this.lastUseTex1 = useTex1;
			}
			if (useTex1 !== 0) {
				gl.uniformMatrix4fv(this.ffTexMat1Loc, false, this.textureStack1[this.textureStack1.length - 1]);
			}
			const alphaTest = this.caps.get(GL_ALPHA_TEST) ? 1 : 0;
			if (progChanged || alphaTest !== this.lastAlphaTest) {
				gl.uniform1i(this.ffAlphaTestLoc, alphaTest);
				this.lastAlphaTest = alphaTest;
			}
			if (progChanged || this.alphaRef !== this.lastAlphaRef) {
				gl.uniform1f(this.ffAlphaRefLoc, this.alphaRef);
				this.lastAlphaRef = this.alphaRef;
			}
			const fogEnabled = this.caps.get(GL_FOG) ? 1 : 0;
			if (progChanged || fogEnabled !== this.lastFogEnabled) {
				gl.uniform1i(this.ffFogEnabledLoc, fogEnabled);
				this.lastFogEnabled = fogEnabled;
			}
			if (
				progChanged ||
				this.fogColor[0] !== this.lastFogColor[0] ||
				this.fogColor[1] !== this.lastFogColor[1] ||
				this.fogColor[2] !== this.lastFogColor[2] ||
				this.fogColor[3] !== this.lastFogColor[3]
			) {
				gl.uniform4fv(this.ffFogColorLoc, this.fogColor);
				this.lastFogColor.set(this.fogColor);
			}
			if (progChanged || this.fogStart !== this.lastFogStart) {
				gl.uniform1f(this.ffFogStartLoc, this.fogStart);
				this.lastFogStart = this.fogStart;
			}
			if (progChanged || this.fogEnd !== this.lastFogEnd) {
				gl.uniform1f(this.ffFogEndLoc, this.fogEnd);
				this.lastFogEnd = this.fogEnd;
			}
		}

		const view = data.subarray(0, floatCount);
		gl.bindVertexArray(this.ffVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.ffVbo);
		if (view.byteLength > this.ffVboByteCapacity) {
			const allocBytes = Math.max(view.byteLength, this.ffVboByteCapacity * 2, 65536);
			gl.bufferData(gl.ARRAY_BUFFER, allocBytes, gl.DYNAMIC_DRAW);
			this.ffVboByteCapacity = allocBytes;
		}
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, view);
		gl.drawArrays(drawMode, 0, vertCount);
		gl.bindVertexArray(null);
	}

	// Matrix stack helpers
	currentMatrixStack(): Float32Array[] {
		if (this.matrixMode === GL_PROJECTION) return this.projectionStack;
		if (this.matrixMode === GL_TEXTURE) {
			return this.activeTextureUnit === 0x84c1 ? this.textureStack1 : this.textureStack;
		}
		return this.modelviewStack;
	}

	currentMatrix(): Float32Array {
		const stack = this.currentMatrixStack();
		return stack[stack.length - 1];
	}

	glMatrixMode(mode: number): void {
		this.matrixMode = mode;
	}

	glLoadIdentity(): void {
		mat4SetIdentity(this.currentMatrix());
	}

	glPushMatrix(): void {
		const stack = this.currentMatrixStack();
		stack.push(new Float32Array(stack[stack.length - 1]));
	}

	glPopMatrix(): void {
		const stack = this.currentMatrixStack();
		if (stack.length > 1) stack.pop();
	}

	glTranslatef(x: number, y: number, z: number): void {
		const m = this.currentMatrix();
		m[12] += m[0] * x + m[4] * y + m[8] * z;
		m[13] += m[1] * x + m[5] * y + m[9] * z;
		m[14] += m[2] * x + m[6] * y + m[10] * z;
		m[15] += m[3] * x + m[7] * y + m[11] * z;
	}

	glScalef(x: number, y: number, z: number): void {
		const m = this.currentMatrix();
		m[0] *= x; m[1] *= x; m[2] *= x; m[3] *= x;
		m[4] *= y; m[5] *= y; m[6] *= y; m[7] *= y;
		m[8] *= z; m[9] *= z; m[10] *= z; m[11] *= z;
	}

	glRotatef(angleDeg: number, x: number, y: number, z: number): void {
		const len = Math.hypot(x, y, z);
		if (len === 0) return;
		const nx = x / len;
		const ny = y / len;
		const nz = z / len;
		const rad = (angleDeg * Math.PI) / 180;
		const c = Math.cos(rad);
		const s = Math.sin(rad);
		const t = 1 - c;
		const r = MAT4_WORK;
		mat4SetIdentity(r);
		r[0] = nx * nx * t + c;
		r[1] = ny * nx * t + nz * s;
		r[2] = nz * nx * t - ny * s;
		r[4] = nx * ny * t - nz * s;
		r[5] = ny * ny * t + c;
		r[6] = nz * ny * t + nx * s;
		r[8] = nx * nz * t + ny * s;
		r[9] = ny * nz * t - nx * s;
		r[10] = nz * nz * t + c;
		mat4Multiply(this.currentMatrix(), r, this.currentMatrix());
	}

	glOrtho(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): void {
		const m = MAT4_WORK;
		mat4SetIdentity(m);
		const rl = right - left || 1;
		const tb = top - bottom || 1;
		const fn = zFar - zNear || 1;
		m[0] = 2 / rl;
		m[5] = 2 / tb;
		m[10] = -2 / fn;
		m[12] = -(right + left) / rl;
		m[13] = -(top + bottom) / tb;
		m[14] = -(zFar + zNear) / fn;
		mat4Multiply(this.currentMatrix(), m, this.currentMatrix());
	}

	glFrustum(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): void {
		const m = MAT4_WORK;
		m.fill(0);
		const rl = right - left || 1;
		const tb = top - bottom || 1;
		const fn = zFar - zNear || 1;
		m[0] = (2 * zNear) / rl;
		m[5] = (2 * zNear) / tb;
		m[8] = (right + left) / rl;
		m[9] = (top + bottom) / tb;
		m[10] = -(zFar + zNear) / fn;
		m[11] = -1;
		m[14] = (-2 * zFar * zNear) / fn;
		mat4Multiply(this.currentMatrix(), m, this.currentMatrix());
	}

	getMvpMatrix(): Float32Array {
		return mat4Multiply(
			this.projectionStack[this.projectionStack.length - 1],
			this.modelviewStack[this.modelviewStack.length - 1],
			this.mvpScratch
		);
	}

	// Immediate-mode vertex submission
	glBegin(mode: number): void {
		this.immMode = mode;
		this.immFloats.length = 0;
	}

	glTexCoord2f(u: number, v: number): void {
		this.curU = u;
		this.curV = v;
	}

	glColor4f(r: number, g: number, b: number, a: number): void {
		this.curR = r;
		this.curG = g;
		this.curB = b;
		this.curA = a;
	}

	glVertex3f(x: number, y: number, z: number): void {
		this.immFloats.push(x, y, z, this.curU, this.curV, this.curR, this.curG, this.curB, this.curA, this.curU1, this.curV1);
	}

	glEnd(): void {
		if (this.immMode < 0 || this.immFloats.length === 0) {
			this.immMode = -1;
			return;
		}
		const stride = 11;
		let drawMode = this.immMode;
		const rawVerts = (this.immFloats.length / stride) | 0;
		let outFloats = 0;
		let data: Float32Array;

		if (this.immMode === GL_QUADS) {
			// Triangulate quads: (0,1,2) and (0,2,3) directly into reusable scratch buffer
			const quadCount = (rawVerts / 4) | 0;
			outFloats = quadCount * 6 * stride;
			data = this.ensureScratchFloats(outFloats);
			let dst = 0;
			for (let q = 0; q < quadCount; q++) {
				const base = q * 4 * stride;
				for (let oi = 0; oi < 6; oi++) {
					const src = base + QUAD_TRI_OFFSETS[oi] * stride;
					for (let k = 0; k < stride; k++) {
						data[dst++] = this.immFloats[src + k];
					}
				}
			}
			drawMode = GL_TRIANGLES;
		} else {
			outFloats = this.immFloats.length;
			data = this.ensureScratchFloats(outFloats);
			for (let i = 0; i < outFloats; i++) data[i] = this.immFloats[i];
		}

		this.submitFixedFunctionVerts(drawMode, data, outFloats);

		this.immMode = -1;
		this.immFloats.length = 0;
	}

	glEnable(cap: number): void {
		this.caps.set(cap, true);
		if (cap === GL_TEXTURE_2D) {
			this.tex2DEnabled[this.activeTextureUnit === 0x84c1 ? 1 : 0] = true;
		}
		const gl = this.gl;
		if (!gl) return;
		if (cap === GL_DEPTH_TEST || cap === GL_BLEND || cap === GL_CULL_FACE || cap === GL_SCISSOR_TEST) {
			gl.enable(cap);
		}
	}

	glDisable(cap: number): void {
		this.caps.set(cap, false);
		if (cap === GL_TEXTURE_2D) {
			this.tex2DEnabled[this.activeTextureUnit === 0x84c1 ? 1 : 0] = false;
		}
		const gl = this.gl;
		if (!gl) return;
		if (cap === GL_DEPTH_TEST || cap === GL_BLEND || cap === GL_CULL_FACE || cap === GL_SCISSOR_TEST) {
			gl.disable(cap);
		}
	}

	glClearColor(r: number, g: number, b: number, a: number): void {
		this.clearColor = [r, g, b, a];
		this.gl?.clearColor(r, g, b, a);
	}

	glClear(mask: number): void {
		const validMask = mask & (0x4000 | 0x0100 | 0x0400);
		if (validMask !== 0) this.gl?.clear(validMask);
	}

	glViewport(x: number, y: number, w: number, h: number): void {
		this.gl?.viewport(x, y, w, h);
	}

	exportGlSnapshot(): LwjglSnapshot {
		const textures: GlTextureSnapshot[] = [];
		for (const [id, rec] of this.shadowTextures) {
			const levels: GlTextureLevelSnapshot[] = [];
			for (const [level, lv] of rec.levels) {
				levels.push({ level, width: lv.width, height: lv.height, rgba: lv.rgba });
			}
			levels.sort((a, b) => a.level - b.level);
			textures.push({ id, params: Array.from(rec.params.entries()), levels });
		}
		const renderbuffers: GlRenderbufferSnapshot[] = [];
		for (const [id, rb] of this.shadowRenderbuffers) {
			renderbuffers.push({ id, ...rb });
		}
		const framebuffers: GlFramebufferSnapshot[] = [];
		for (const [id, fb] of this.shadowFramebuffers) {
			const texAttachments: Array<[number, number, number]> = [];
			for (const [att, [texId, lv]] of fb.texAttachments) texAttachments.push([att, texId, lv]);
			const rbAttachments: Array<[number, number]> = Array.from(fb.rbAttachments.entries());
			framebuffers.push({ id, texAttachments, rbAttachments });
		}
		const buffers: Array<[number, Uint8Array]> = Array.from(this.bufferBytes.entries());
		const displayLists: Array<[number, Array<{ mode: number; data: Float32Array }>]> = Array.from(
			this.displayLists.entries()
		);
		return {
			nextId: this.nextId,
			width: this.width,
			height: this.height,
			title: this.title,
			caps: Array.from(this.caps.entries()),
			tex2DEnabled: [this.tex2DEnabled[0], this.tex2DEnabled[1]],
			boundTextures: [this.boundTextures[0], this.boundTextures[1]],
			activeTextureUnit: this.activeTextureUnit,
			blendState: [...this.blendState] as [number, number, number, number],
			depthFunc: this.depthFuncState,
			depthMask: this.depthMaskState,
			cullFace: this.cullFaceState,
			alphaFunc: this.alphaFunc,
			alphaRef: this.alphaRef,
			clearColor: [this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]],
			colorMask: [...this.colorMaskState] as [boolean, boolean, boolean, boolean],
			curColor: [this.curR, this.curG, this.curB, this.curA],
			matrixMode: this.matrixMode,
			projectionTop: new Float32Array(this.projectionStack[this.projectionStack.length - 1]),
			modelviewTop: new Float32Array(this.modelviewStack[this.modelviewStack.length - 1]),
			textures,
			renderbuffers,
			framebuffers,
			buffers,
			displayLists,
		};
	}

	importGlSnapshot(snap: LwjglSnapshot): void {
		const gl = this.gl;
		this.nextId = Math.max(this.nextId, snap.nextId);
		this.title = snap.title;
		this.created = true;
		this.active = true;
		this.closeRequested = false;
		this.onTitleChange?.(this.title);

		if (gl) {
			gl.activeTexture(gl.TEXTURE0);
			for (const t of snap.textures) {
				const tex = gl.createTexture();
				this.textures.set(t.id, tex);
				if (!tex) continue;
				gl.bindTexture(gl.TEXTURE_2D, tex);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
				for (const lv of t.levels) {
					gl.texImage2D(gl.TEXTURE_2D, lv.level, gl.RGBA, lv.width, lv.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, lv.rgba);
				}
				for (const [pname, val] of t.params) {
					gl.texParameteri(gl.TEXTURE_2D, pname, val);
				}
			}
			gl.bindTexture(gl.TEXTURE_2D, null);

			for (const rb of snap.renderbuffers) {
				const rbo = gl.createRenderbuffer();
				this.renderbuffers.set(rb.id, rbo);
				if (!rbo) continue;
				gl.bindRenderbuffer(gl.RENDERBUFFER, rbo);
				gl.renderbufferStorage(gl.RENDERBUFFER, rb.internalFormat, rb.width, rb.height);
			}
			gl.bindRenderbuffer(gl.RENDERBUFFER, null);

			for (const fb of snap.framebuffers) {
				const fbo = gl.createFramebuffer();
				this.framebuffers.set(fb.id, fbo);
				if (!fbo) continue;
				gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
				for (const [att, texId, lv] of fb.texAttachments) {
					gl.framebufferTexture2D(gl.FRAMEBUFFER, att, gl.TEXTURE_2D, this.textures.get(texId) ?? null, lv);
				}
				for (const [att, rbId] of fb.rbAttachments) {
					gl.framebufferRenderbuffer(gl.FRAMEBUFFER, att, gl.RENDERBUFFER, this.renderbuffers.get(rbId) ?? null);
				}
			}
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);

			for (const [id, bytes] of snap.buffers) {
				const buf = gl.createBuffer();
				this.buffers.set(id, buf);
				this.bufferBytes.set(id, bytes);
				if (buf) {
					gl.bindBuffer(gl.ARRAY_BUFFER, buf);
					gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
				}
			}
			gl.bindBuffer(gl.ARRAY_BUFFER, null);
		} else {
			for (const t of snap.textures) this.textures.set(t.id, null);
			for (const rb of snap.renderbuffers) this.renderbuffers.set(rb.id, null);
			for (const fb of snap.framebuffers) this.framebuffers.set(fb.id, null);
			for (const [id, bytes] of snap.buffers) {
				this.buffers.set(id, null);
				this.bufferBytes.set(id, bytes);
			}
		}

		this.displayLists.clear();
		for (const [id, chunks] of snap.displayLists) {
			this.displayLists.set(id, chunks);
		}

		// Restore fixed-function & WebGL2 state machine so GlStateManager's cached state matches the GPU
		this.caps.clear();
		for (const [cap, enabled] of snap.caps) {
			this.caps.set(cap, enabled);
			if (gl && (cap === GL_DEPTH_TEST || cap === GL_BLEND || cap === GL_CULL_FACE || cap === GL_SCISSOR_TEST)) {
				if (enabled) gl.enable(cap);
				else gl.disable(cap);
			}
		}
		this.tex2DEnabled[0] = snap.tex2DEnabled[0];
		this.tex2DEnabled[1] = snap.tex2DEnabled[1];
		this.boundTextures[0] = snap.boundTextures[0];
		this.boundTextures[1] = snap.boundTextures[1];
		this.boundTexture = snap.boundTextures[0];
		this.activeTextureUnit = snap.activeTextureUnit;
		this.blendState = [...snap.blendState] as [number, number, number, number];
		this.depthFuncState = snap.depthFunc;
		this.depthMaskState = snap.depthMask;
		this.cullFaceState = snap.cullFace;
		this.alphaFunc = snap.alphaFunc;
		this.alphaRef = snap.alphaRef;
		this.clearColor = [...snap.clearColor];
		this.colorMaskState = [...snap.colorMask] as [boolean, boolean, boolean, boolean];
		this.curR = snap.curColor[0];
		this.curG = snap.curColor[1];
		this.curB = snap.curColor[2];
		this.curA = snap.curColor[3];
		this.matrixMode = snap.matrixMode;
		this.projectionStack[this.projectionStack.length - 1].set(snap.projectionTop);
		this.modelviewStack[this.modelviewStack.length - 1].set(snap.modelviewTop);
		this.boundFramebuffer = 0;
		this.boundBuffer = 0;

		if (gl) {
			gl.blendFuncSeparate(snap.blendState[0], snap.blendState[1], snap.blendState[2], snap.blendState[3]);
			gl.depthFunc(snap.depthFunc);
			gl.depthMask(snap.depthMask);
			gl.cullFace(snap.cullFace);
			gl.clearColor(snap.clearColor[0], snap.clearColor[1], snap.clearColor[2], snap.clearColor[3]);
			gl.colorMask(snap.colorMask[0], snap.colorMask[1], snap.colorMask[2], snap.colorMask[3]);
			gl.activeTexture(gl.TEXTURE1);
			gl.bindTexture(gl.TEXTURE_2D, snap.boundTextures[1] > 0 ? (this.textures.get(snap.boundTextures[1]) ?? null) : null);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, snap.boundTextures[0] > 0 ? (this.textures.get(snap.boundTextures[0]) ?? null) : null);
			gl.activeTexture(snap.activeTextureUnit);
			gl.viewport(0, 0, this.width, this.height);
		}
	}

	private forceOpaqueBackbufferAlpha(): void {
		const gl = this.gl;
		if (!gl) return;
		const prevFbo = this.boundFramebuffer;
		const scissorWasOn = Boolean(this.caps.get(GL_SCISSOR_TEST));
		if (prevFbo !== 0) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (scissorWasOn) gl.disable(gl.SCISSOR_TEST);
		gl.colorMask(false, false, false, true);
		gl.clearColor(0, 0, 0, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.colorMask(this.colorMaskState[0], this.colorMaskState[1], this.colorMaskState[2], this.colorMaskState[3]);
		gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]);
		if (scissorWasOn) gl.enable(gl.SCISSOR_TEST);
		if (prevFbo !== 0) gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffers.get(prevFbo) ?? null);
	}

	// Input ingestion from DOM
	pushKeyEvent(code: string, state: boolean, keyChar = ''): void {
		const lwjglKey = DOM_CODE_TO_LWJGL_KEY[code] ?? 0;
		if (lwjglKey > 0 && lwjglKey < 256) {
			this.keysDown[lwjglKey] = state ? 1 : 0;
		}
		this.keyEvents.push({
			key: lwjglKey,
			state,
			char: keyChar.length === 1 ? keyChar.charCodeAt(0) : 0,
			nanos: BigInt(Math.floor(performance.now() * 1e6)),
		});
	}

	pushMouseMove(x: number, y: number, dx: number, dy: number): void {
		this.mouseX = x;
		this.mouseY = this.height - y;
		this.mouseDX += dx;
		this.mouseDY -= dy;
		this.mouseEvents.push({
			button: -1,
			state: false,
			x: this.mouseX,
			y: this.mouseY,
			dx,
			dy: -dy,
			dwheel: 0,
			nanos: BigInt(Math.floor(performance.now() * 1e6)),
		});
	}

	pushMouseButton(button: number, state: boolean): void {
		if (button >= 0 && button < 8) {
			this.mouseButtonsDown[button] = state ? 1 : 0;
		}
		this.mouseEvents.push({
			button,
			state,
			x: this.mouseX,
			y: this.mouseY,
			dx: 0,
			dy: 0,
			dwheel: 0,
			nanos: BigInt(Math.floor(performance.now() * 1e6)),
		});
	}

	pushMouseWheel(delta: number): void {
		this.mouseDWheel += delta;
		this.mouseEvents.push({
			button: -1,
			state: false,
			x: this.mouseX,
			y: this.mouseY,
			dx: 0,
			dy: 0,
			dwheel: delta,
			nanos: BigInt(Math.floor(performance.now() * 1e6)),
		});
	}

	resize(width: number, height: number): void {
		if (width <= 0 || height <= 0) return;
		this.width = width;
		this.height = height;
		this.resized = true;
		if (this.canvas) {
			this.canvas.width = width;
			this.canvas.height = height;
		}
		this.gl?.viewport(0, 0, width, height);
	}

	registerNatives(vm: LwjglNativeTarget): void {
		const reg = (cls: string, name: string, fn: (args: unknown[]) => unknown) => {
			vm.registerNative(cls, name, '*', fn);
		};

		// org.lwjgl.opengl.Display
		const disp = 'org/lwjgl/opengl/Display';
		reg(disp, 'create', () => {
			this.created = true;
			return undefined;
		});
		reg(disp, 'destroy', () => {
			this.created = false;
			return undefined;
		});
		reg(disp, 'update', () => {
			this.forceOpaqueBackbufferAlpha();
			this.frameCount++;
			this.onTick?.();
			this.onFrame?.();
			return undefined;
		});
		reg(disp, 'sync', () => undefined);
		reg(disp, 'isCreated', () => (this.created ? 1 : 0));
		reg(disp, 'isCloseRequested', () => (this.closeRequested ? 1 : 0));
		reg(disp, 'isActive', () => (this.active ? 1 : 0));
		reg(disp, 'getWidth', () => this.width);
		reg(disp, 'getHeight', () => this.height);
		reg(disp, 'wasResized', () => {
			const r = this.resized ? 1 : 0;
			this.resized = false;
			return r;
		});
		reg(disp, 'setTitle', (args) => {
			this.title = vm.extractString(args[0]);
			this.onTitleChange?.(this.title);
			return undefined;
		});
		reg(disp, 'setDisplayMode', (args) => {
			const dm = args[0] as { nativeData?: { width: number; height: number } } | null;
			if (dm?.nativeData) this.resize(dm.nativeData.width, dm.nativeData.height);
			return undefined;
		});
		const makeCurrentDisplayMode = () =>
			vm.createObject('org/lwjgl/opengl/DisplayMode', { width: this.width, height: this.height, bpp: 32, freq: 60 });
		reg(disp, 'getDesktopDisplayMode', () => makeCurrentDisplayMode());
		reg(disp, 'getDisplayMode', () => makeCurrentDisplayMode());
		reg(disp, 'getAvailableDisplayModes', () => {
			if (vm.createObjectArray) {
				const arr = vm.createObjectArray('org/lwjgl/opengl/DisplayMode', 1) as { array?: unknown[] };
				if (arr?.array) arr.array[0] = makeCurrentDisplayMode();
				return arr;
			}
			return null;
		});
		reg(disp, 'setIcon', () => 1);
		reg(disp, 'setVSyncEnabled', (args) => {
			this.vsync = Boolean(args[0]);
			return undefined;
		});
		reg(disp, 'setResizable', (args) => {
			this.resizable = Boolean(args[0]);
			return undefined;
		});
		reg(disp, 'setFullscreen', (args) => {
			this.fullscreen = Boolean(args[0]);
			return undefined;
		});
		reg(disp, 'processMessages', () => undefined);

		// org.lwjgl.opengl.DisplayMode
		const dmCls = 'org/lwjgl/opengl/DisplayMode';
		reg(dmCls, '<init>', (args) => {
			const self = args[0] as { nativeData?: unknown };
			self.nativeData = {
				width: Number(args[1] ?? 854),
				height: Number(args[2] ?? 480),
				bpp: Number(args[3] ?? 32),
				freq: Number(args[4] ?? 60),
			};
			return undefined;
		});
		reg(dmCls, 'getWidth', (args) => ((args[0] as { nativeData?: { width: number } })?.nativeData?.width ?? this.width));
		reg(dmCls, 'getHeight', (args) => ((args[0] as { nativeData?: { height: number } })?.nativeData?.height ?? this.height));
		reg(dmCls, 'getBitsPerPixel', () => 32);
		reg(dmCls, 'getFrequency', () => 60);

		// org.lwjgl.opengl.GLContext & ContextCapabilities
		let cachedCaps: unknown = null;
		reg('org/lwjgl/opengl/GLContext', 'getCapabilities', () => {
			if (!cachedCaps) {
				const caps = vm.createObject('org/lwjgl/opengl/ContextCapabilities') as { fields?: Map<string, unknown> };
				if (caps?.fields) {
					for (const flag of [
						'OpenGL11',
						'OpenGL12',
						'OpenGL13',
						'OpenGL14',
						'OpenGL15',
						'OpenGL20',
						'OpenGL21',
						'OpenGL30',
						'GL_ARB_multitexture',
						'GL_ARB_vertex_buffer_object',
						'GL_ARB_framebuffer_object',
						'GL_EXT_framebuffer_object',
						'GL_ARB_shader_objects',
						'GL_ARB_vertex_shader',
						'GL_ARB_fragment_shader',
						'GL_EXT_blend_func_separate',
						'GL_ARB_texture_non_power_of_two',
					]) {
						caps.fields.set(`${flag}:Z`, 1);
					}
				}
				cachedCaps = caps;
			}
			return cachedCaps;
		});

		// org.lwjgl.BufferChecks safety net
		reg('org/lwjgl/BufferChecks', 'checkFunctionAddress', () => undefined);

		// org.lwjgl.opengl.GL11
		const gl11 = 'org/lwjgl/opengl/GL11';
		reg(gl11, 'glMatrixMode', (a) => {
			this.glMatrixMode(Number(a[0]));
		});
		reg(gl11, 'glLoadIdentity', () => {
			this.glLoadIdentity();
		});
		reg(gl11, 'glPushMatrix', () => {
			this.glPushMatrix();
		});
		reg(gl11, 'glPopMatrix', () => {
			this.glPopMatrix();
		});
		reg(gl11, 'glTranslatef', (a) => {
			this.glTranslatef(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glTranslated', (a) => {
			this.glTranslatef(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glRotatef', (a) => {
			this.glRotatef(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glRotated', (a) => {
			this.glRotatef(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glScalef', (a) => {
			this.glScalef(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glScaled', (a) => {
			this.glScalef(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glOrtho', (a) => {
			this.glOrtho(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]), Number(a[4]), Number(a[5]));
		});
		reg(gl11, 'glFrustum', (a) => {
			this.glFrustum(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]), Number(a[4]), Number(a[5]));
		});
		reg(gl11, 'glLoadMatrix', (a) => {
			const fb = vm.extractFloatBuffer(a[0]);
			if (fb && fb.length >= 16) this.currentMatrix().set(fb.subarray(0, 16));
		});
		reg(gl11, 'glMultMatrix', (a) => {
			const fb = vm.extractFloatBuffer(a[0]);
			if (fb && fb.length >= 16) mat4Multiply(this.currentMatrix(), fb.subarray(0, 16), this.currentMatrix());
		});
		reg(gl11, 'glGetFloat', (a) => {
			const pname = Number(a[0]);
			const fb = vm.extractFloatBuffer(a[1]);
			if (!fb) return;
			if (pname === GL_MODELVIEW_MATRIX) {
				fb.set(this.modelviewStack[this.modelviewStack.length - 1]);
			} else if (pname === GL_PROJECTION_MATRIX) {
				fb.set(this.projectionStack[this.projectionStack.length - 1]);
			}
		});
		reg(gl11, 'glBegin', (a) => {
			this.glBegin(Number(a[0]));
		});
		reg(gl11, 'glEnd', () => {
			this.glEnd();
		});
		reg(gl11, 'glVertex2f', (a) => {
			this.glVertex3f(Number(a[0]), Number(a[1]), 0);
		});
		reg(gl11, 'glVertex3f', (a) => {
			this.glVertex3f(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glVertex2d', (a) => {
			this.glVertex3f(Number(a[0]), Number(a[1]), 0);
		});
		reg(gl11, 'glVertex3d', (a) => {
			this.glVertex3f(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glTexCoord2f', (a) => {
			this.glTexCoord2f(Number(a[0]), Number(a[1]));
		});
		reg(gl11, 'glTexCoord2d', (a) => {
			this.glTexCoord2f(Number(a[0]), Number(a[1]));
		});
		reg(gl11, 'glColor3f', (a) => {
			this.glColor4f(Number(a[0]), Number(a[1]), Number(a[2]), 1);
		});
		reg(gl11, 'glColor4f', (a) => {
			this.glColor4f(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glColor4ub', (a) => {
			this.glColor4f((Number(a[0]) & 0xff) / 255, (Number(a[1]) & 0xff) / 255, (Number(a[2]) & 0xff) / 255, (Number(a[3]) & 0xff) / 255);
		});
		reg(gl11, 'glNormal3f', () => undefined);
		reg(gl11, 'glEnable', (a) => {
			this.glEnable(Number(a[0]));
		});
		reg(gl11, 'glDisable', (a) => {
			this.glDisable(Number(a[0]));
		});
		reg(gl11, 'glClearColor', (a) => {
			this.glClearColor(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glClearDepth', (a) => {
			this.gl?.clearDepth(Number(a[0]));
		});
		reg(gl11, 'glClear', (a) => {
			this.glClear(Number(a[0]));
		});
		reg(gl11, 'glViewport', (a) => {
			this.glViewport(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glScissor', (a) => {
			this.gl?.scissor(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
		});
		reg(gl11, 'glBlendFunc', (a) => {
			const s = Number(a[0]);
			const d = Number(a[1]);
			this.blendState = [s, d, s, d];
			this.gl?.blendFunc(s, d);
		});
		reg(gl11, 'glDepthFunc', (a) => {
			this.depthFuncState = Number(a[0]);
			this.gl?.depthFunc(this.depthFuncState);
		});
		reg(gl11, 'glDepthMask', (a) => {
			this.depthMaskState = Boolean(a[0]);
			this.gl?.depthMask(this.depthMaskState);
		});
		reg(gl11, 'glColorMask', (a) => {
			const r = Boolean(a[0]);
			const g = Boolean(a[1]);
			const b = Boolean(a[2]);
			const al = Boolean(a[3]);
			this.colorMaskState = [r, g, b, al];
			this.gl?.colorMask(r, g, b, al);
		});
		reg(gl11, 'glCullFace', (a) => {
			this.cullFaceState = Number(a[0]);
			this.gl?.cullFace(this.cullFaceState);
		});
		reg(gl11, 'glAlphaFunc', (a) => {
			this.alphaFunc = Number(a[0]);
			this.alphaRef = Number(a[1]);
		});
		reg(gl11, 'glFogf', (a) => {
			const pname = Number(a[0]);
			if (pname === 0x0b63) this.fogStart = Number(a[1]);
			else if (pname === 0x0b64) this.fogEnd = Number(a[1]);
		});
		reg(gl11, 'glFog', (a) => {
			const fb = vm.extractFloatBuffer(a[1]);
			if (fb && fb.length >= 4) this.fogColor.set(fb.subarray(0, 4));
		});
		reg(gl11, 'glFogi', () => undefined);
		reg(gl11, 'glShadeModel', () => undefined);
		reg(gl11, 'glHint', () => undefined);
		reg(gl11, 'glPolygonOffset', (a) => {
			this.gl?.polygonOffset(Number(a[0]), Number(a[1]));
		});
		reg(gl11, 'glLineWidth', (a) => {
			this.gl?.lineWidth(Number(a[0]));
		});
		reg(gl11, 'glGetError', () => (this.gl ? this.gl.getError() : 0));
		reg(gl11, 'glGetInteger', (a) => {
			const pname = Number(a[0]);
			let val = 0;
			if (pname === GL_MAX_TEXTURE_SIZE) {
				val = this.gl ? Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || 4096 : 4096;
			}
			if (a.length >= 2) {
				const ib = vm.extractIntBuffer(a[1]);
				if (ib && ib.length > 0) {
					if (pname === 0x0ba2 && ib.length >= 4) {
						// GL_VIEWPORT
						ib[0] = 0;
						ib[1] = 0;
						ib[2] = this.width;
						ib[3] = this.height;
					} else {
						ib[0] = val;
					}
				}
				return undefined;
			}
			return val;
		});
		reg(gl11, 'glGetString', (a) => {
			const name = Number(a[0]);
			if (name === GL_VENDOR) return vm.createString('vibeDOS WebGL2');
			if (name === GL_RENDERER) return vm.createString('vibeDOS LWJGL2 -> WebGL2 Pipeline');
			if (name === GL_VERSION) return vm.createString('2.1 vibeDOS WebGL2');
			if (name === GL_EXTENSIONS) return vm.createString('GL_ARB_vertex_buffer_object GL_EXT_framebuffer_object');
			return vm.createString('');
		});
		const createConfiguredTexture = (): WebGLTexture | null => {
			const gl = this.gl;
			if (!gl) return null;
			const tex = gl.createTexture();
			if (tex) {
				const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
				const prev = this.boundTextures[unit];
				gl.bindTexture(gl.TEXTURE_2D, tex);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
				gl.bindTexture(gl.TEXTURE_2D, prev === 0 ? null : (this.textures.get(prev) ?? null));
			}
			return tex;
		};
		reg(gl11, 'glGenTextures', (a) => {
			if (a.length === 0) {
				const id = this.nextId++;
				this.textures.set(id, createConfiguredTexture());
				return id;
			}
			const ib = vm.extractIntBuffer(a[0]);
			if (ib) {
				for (let i = 0; i < ib.length; i++) {
					const id = this.nextId++;
					this.textures.set(id, createConfiguredTexture());
					ib[i] = id;
				}
			}
			return undefined;
		});
		reg(gl11, 'glBindTexture', (a) => {
			const target = Number(a[0]);
			const id = Number(a[1]);
			const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
			this.boundTextures[unit] = id;
			if (unit === 0) this.boundTexture = id;
			let tex: WebGLTexture | null = null;
			if (id > 0) {
				tex = this.textures.get(id) ?? null;
				if (!tex && this.gl) {
					// Desktop OpenGL compatibility: glBindTexture on a deleted or unused positive ID
					// recreates a texture object with that ID (Minecraft TextureUtil.allocateTextureImpl
					// calls glDeleteTextures(id) right before glBindTexture(GL_TEXTURE_2D, id)).
					tex = createConfiguredTexture();
					this.textures.set(id, tex);
				}
			}
			this.gl?.bindTexture(target, tex);
		});
		reg(gl11, 'glDeleteTextures', (a) => {
			const ib = vm.extractIntBuffer(a[0]);
			if (ib) {
				for (let i = 0; i < ib.length; i++) {
					const id = ib[i];
					const tex = this.textures.get(id);
					if (tex) this.gl?.deleteTexture(tex);
					this.textures.delete(id);
					if (this.recordSnapshots) this.shadowTextures.delete(id);
				}
				return;
			}
			const id = Number(a[0]);
			const tex = this.textures.get(id);
			if (tex) this.gl?.deleteTexture(tex);
			this.textures.delete(id);
			if (this.recordSnapshots) this.shadowTextures.delete(id);
		});
		const WEBGL2_TEX_PNAMES = new Set([0x2800, 0x2801, 0x2802, 0x2803, 0x813a, 0x813b, 0x813c, 0x813d, 0x884c, 0x884d]);
		const mapTexParam = (pname: number, param: number): number => {
			// Desktop GL_CLAMP (0x2900) is invalid in WebGL2; map to GL_CLAMP_TO_EDGE (0x812F)
			if ((pname === 0x2802 || pname === 0x2803) && param === 0x2900) return 0x812f;
			return param;
		};
		const ensureShadowTex = (id: number) => {
			let rec = this.shadowTextures.get(id);
			if (!rec) {
				rec = { params: new Map(), levels: new Map() };
				this.shadowTextures.set(id, rec);
			}
			return rec;
		};
		reg(gl11, 'glTexParameteri', (a) => {
			const pname = Number(a[1]);
			if (!WEBGL2_TEX_PNAMES.has(pname)) return;
			const mapped = mapTexParam(pname, Number(a[2]));
			this.gl?.texParameteri(Number(a[0]), pname, mapped);
			if (this.recordSnapshots) {
				const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
				const id = this.boundTextures[unit];
				if (id > 0) ensureShadowTex(id).params.set(pname, mapped);
			}
		});
		reg(gl11, 'glTexParameterf', (a) => {
			const pname = Number(a[1]);
			if (!WEBGL2_TEX_PNAMES.has(pname)) return;
			const mapped = mapTexParam(pname, Number(a[2]));
			this.gl?.texParameterf(Number(a[0]), pname, mapped);
			if (this.recordSnapshots) {
				const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
				const id = this.boundTextures[unit];
				if (id > 0) ensureShadowTex(id).params.set(pname, mapped);
			}
		});
		const extractRgbaPixels = (bufObj: unknown, srcFormat: number, w: number, h: number): Uint8Array | null => {
			let raw = vm.extractByteBuffer(bufObj);
			if (!raw) {
				const ib = vm.extractIntBuffer(bufObj);
				if (ib) raw = new Uint8Array(ib.buffer, ib.byteOffset, ib.byteLength);
			}
			if (!raw) return null;
			const expected = Math.max(0, w * h * 4);
			if (expected === 0) return new Uint8Array(0);
			const out = new Uint8Array(expected);
			const rowPixels = this.unpackRowLength > 0 ? this.unpackRowLength : w;
			const skipPx = Math.max(0, this.unpackSkipPixels);
			const skipRows = Math.max(0, this.unpackSkipRows);
			const srcBpp = srcFormat === 0x1907 ? 3 : 4;
			if (skipPx === 0 && skipRows === 0 && rowPixels === w && srcBpp === 4) {
				const n = Math.min(raw.length, expected);
				if (srcFormat === 0x80e1) {
					// GL_BGRA -> GL_RGBA (Minecraft TextureUtil uploads 0xAARRGGBB IntBuffers as BGRA)
					for (let i = 0; i + 3 < n; i += 4) {
						out[i] = raw[i + 2];
						out[i + 1] = raw[i + 1];
						out[i + 2] = raw[i];
						out[i + 3] = raw[i + 3];
					}
				} else {
					out.set(raw.subarray(0, n), 0);
				}
				return out;
			}
			for (let row = 0; row < h; row++) {
				const srcRowStart = ((skipRows + row) * rowPixels + skipPx) * srcBpp;
				const dstRowStart = row * w * 4;
				for (let col = 0; col < w; col++) {
					const si = srcRowStart + col * srcBpp;
					const di = dstRowStart + col * 4;
					if (si + srcBpp > raw.length) break;
					if (srcFormat === 0x80e1) {
						out[di] = raw[si + 2];
						out[di + 1] = raw[si + 1];
						out[di + 2] = raw[si];
						out[di + 3] = raw[si + 3];
					} else if (srcBpp === 3) {
						out[di] = raw[si];
						out[di + 1] = raw[si + 1];
						out[di + 2] = raw[si + 2];
						out[di + 3] = 255;
					} else {
						out[di] = raw[si];
						out[di + 1] = raw[si + 1];
						out[di + 2] = raw[si + 2];
						out[di + 3] = raw[si + 3];
					}
				}
			}
			return out;
		};
		reg(gl11, 'glTexImage2D', (a) => {
			const target = Number(a[0]);
			const level = Number(a[1]);
			const w = Number(a[3]);
			const h = Number(a[4]);
			const border = Number(a[5]);
			const srcFormat = Number(a[6]);
			if (target === 0x8064) {
				// GL_PROXY_TEXTURE_2D probe (used by Minecraft.getGLMaximumTextureSize)
				const maxSize = this.gl ? Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || 4096 : 4096;
				if (w > 0 && h > 0 && w <= maxSize && h <= maxSize) {
					this.proxyTexWidth = w;
					this.proxyTexHeight = h;
				} else {
					this.proxyTexWidth = 0;
					this.proxyTexHeight = 0;
				}
				return;
			}
			const pixels = a[8] ? extractRgbaPixels(a[8], srcFormat, w, h) : null;
			if (this.recordSnapshots && target === GL_TEXTURE_2D && w > 0 && h > 0) {
				const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
				const id = this.boundTextures[unit];
				if (id > 0) {
					ensureShadowTex(id).levels.set(level, { width: w, height: h, rgba: pixels ? pixels.slice() : null });
				}
			}
			const gl = this.gl;
			if (!gl || w <= 0 || h <= 0) return;
			gl.texImage2D(target, level, gl.RGBA, w, h, border, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		});
		reg(gl11, 'glTexSubImage2D', (a) => {
			const target = Number(a[0]);
			const level = Number(a[1]);
			const x = Number(a[2]);
			const y = Number(a[3]);
			const w = Number(a[4]);
			const h = Number(a[5]);
			const srcFormat = Number(a[6]);
			if (w <= 0 || h <= 0) return;
			const pixels = extractRgbaPixels(a[8], srcFormat, w, h);
			if (pixels && this.recordSnapshots && target === GL_TEXTURE_2D) {
				const unit = this.activeTextureUnit === 0x84c1 ? 1 : 0;
				const id = this.boundTextures[unit];
				if (id > 0) {
					const rec = ensureShadowTex(id);
					let lv = rec.levels.get(level);
					if (!lv) {
						lv = { width: x + w, height: y + h, rgba: new Uint8Array((x + w) * (y + h) * 4) };
						rec.levels.set(level, lv);
					} else if (!lv.rgba) {
						lv.rgba = new Uint8Array(lv.width * lv.height * 4);
					}
					const dstRgba = lv.rgba;
					if (dstRgba) {
						for (let row = 0; row < h; row++) {
							const dstRow = y + row;
							if (dstRow < 0 || dstRow >= lv.height) continue;
							const copyCols = Math.min(w, lv.width - x);
							if (copyCols <= 0) continue;
							const srcOff = row * w * 4;
							const dstOff = (dstRow * lv.width + x) * 4;
							dstRgba.set(pixels.subarray(srcOff, srcOff + copyCols * 4), dstOff);
						}
					}
				}
			}
			const gl = this.gl;
			if (gl && pixels) {
				gl.texSubImage2D(target, level, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
			}
		});
		reg(gl11, 'glPixelStorei', (a) => {
			const pname = Number(a[0]);
			const param = Number(a[1]) | 0;
			if (pname === 0x0cf2) this.unpackRowLength = Math.max(0, param);
			else if (pname === 0x0cf3) this.unpackSkipRows = Math.max(0, param);
			else if (pname === 0x0cf4) this.unpackSkipPixels = Math.max(0, param);
		});
		reg(gl11, 'glTexEnvi', () => undefined);
		reg(gl11, 'glTexEnvf', () => undefined);
		reg(gl11, 'glTexEnv', () => undefined);
		reg(gl11, 'glTexGeni', () => undefined);
		reg(gl11, 'glTexGen', () => undefined);
		reg(gl11, 'glLight', () => undefined);
		reg(gl11, 'glLightModel', () => undefined);
		reg(gl11, 'glLightModelf', () => undefined);
		reg(gl11, 'glColorMaterial', () => undefined);
		reg(gl11, 'glPolygonMode', () => undefined);
		reg(gl11, 'glLogicOp', () => undefined);
		reg(gl11, 'glGenLists', (a) => {
			const base = this.nextId;
			this.nextId += Math.max(1, Number(a[0]) | 0);
			return base;
		});
		reg(gl11, 'glNewList', (a) => {
			const id = Number(a[0]) | 0;
			const mode = Number(a[1]) | 0;
			this.recordingListId = id;
			this.recordingListExec = mode === 0x1301; // GL_COMPILE_AND_EXECUTE
			this.displayLists.set(id, []);
		});
		reg(gl11, 'glEndList', () => {
			this.recordingListId = 0;
			this.recordingListExec = false;
		});
		reg(gl11, 'glCallList', (a) => {
			const list = this.displayLists.get(Number(a[0]) | 0);
			if (!list || list.length === 0) return;
			for (let i = 0; i < list.length; i++) {
				const chunk = list[i];
				this.submitFixedFunctionVerts(chunk.mode, chunk.data, chunk.data.length);
			}
		});
		reg(gl11, 'glDeleteLists', (a) => {
			const base = Number(a[0]) | 0;
			const range = Math.max(1, Number(a[1]) | 0);
			for (let i = 0; i < range; i++) this.displayLists.delete(base + i);
		});
		reg(gl11, 'glPushAttrib', () => undefined);
		reg(gl11, 'glPopAttrib', () => undefined);
		reg(gl11, 'glFlush', () => {
			this.gl?.flush();
		});
		reg(gl11, 'glFinish', () => {
			this.gl?.finish();
		});
		reg(gl11, 'glReadPixels', () => undefined);
		reg(gl11, 'glCopyTexSubImage2D', (a) => {
			this.gl?.copyTexSubImage2D(
				Number(a[0]),
				Number(a[1]),
				Number(a[2]),
				Number(a[3]),
				Number(a[4]),
				Number(a[5]),
				Number(a[6]),
				Number(a[7])
			);
		});
		reg(gl11, 'glGetTexLevelParameteri', (a) => {
			const pname = Number(a[2]);
			if (pname === 0x1000) return this.proxyTexWidth; // GL_TEXTURE_WIDTH
			if (pname === 0x1001) return this.proxyTexHeight; // GL_TEXTURE_HEIGHT
			return 0;
		});
		reg(gl11, 'glGetTexImage', () => undefined);
		reg(gl11, 'glIsEnabled', (a) => (this.caps.get(Number(a[0])) ? 1 : 0));
		reg(gl11, 'glStencilFunc', (a) => {
			this.gl?.stencilFunc(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glStencilOp', (a) => {
			this.gl?.stencilOp(Number(a[0]), Number(a[1]), Number(a[2]));
		});
		reg(gl11, 'glStencilMask', (a) => {
			this.gl?.stencilMask(Number(a[0]));
		});
		reg(gl11, 'glClearStencil', (a) => {
			this.gl?.clearStencil(Number(a[0]));
		});
		const readPtrComp = (dv: DataView, byteOff: number, type: number, normalized: boolean): number => {
			if (byteOff < 0 || byteOff + 1 > dv.byteLength) return 0;
			switch (type) {
				case 0x1406: // GL_FLOAT
					return byteOff + 4 <= dv.byteLength ? dv.getFloat32(byteOff, true) : 0;
				case 0x1401: // GL_UNSIGNED_BYTE
					return normalized ? dv.getUint8(byteOff) / 255 : dv.getUint8(byteOff);
				case 0x1400: // GL_BYTE
					return normalized ? Math.max(-1, dv.getInt8(byteOff) / 127) : dv.getInt8(byteOff);
				case 0x1402: // GL_SHORT
					return byteOff + 2 <= dv.byteLength ? dv.getInt16(byteOff, true) : 0;
				case 0x1403: // GL_UNSIGNED_SHORT
					return byteOff + 2 <= dv.byteLength ? dv.getUint16(byteOff, true) : 0;
				case 0x1404: // GL_INT
					return byteOff + 4 <= dv.byteLength ? dv.getInt32(byteOff, true) : 0;
				case 0x1405: // GL_UNSIGNED_INT
					return byteOff + 4 <= dv.byteLength ? dv.getUint32(byteOff, true) : 0;
				default:
					return byteOff + 4 <= dv.byteLength ? dv.getFloat32(byteOff, true) : 0;
			}
		};
		const glTypeSize = (type: number): number => {
			if (type === 0x1400 || type === 0x1401) return 1;
			if (type === 0x1402 || type === 0x1403) return 2;
			return 4;
		};
		reg(gl11, 'glDrawArrays', (a) => {
			const mode = Number(a[0]);
			const first = Number(a[1]);
			const count = Number(a[2]);
			if (count <= 0) return;
			if (this.clientStates.has(0x8074) && this.vertexPtr) {
				const vp = this.vertexPtr;
				const vDv = new DataView(vp.data.buffer, vp.data.byteOffset, vp.data.byteLength);
				const vCompBytes = glTypeSize(vp.type);
				const vStride = vp.stride > 0 ? vp.stride : vp.size * vCompBytes;
				const tp = this.clientStates.has(0x8078) ? this.texCoordPtr : null;
				const tDv = tp ? new DataView(tp.data.buffer, tp.data.byteOffset, tp.data.byteLength) : null;
				const tCompBytes = tp ? glTypeSize(tp.type) : 4;
				const tStride = tp ? (tp.stride > 0 ? tp.stride : tp.size * tCompBytes) : 0;
				const tp1 = this.clientTex1Enabled ? this.texCoordPtr1 : null;
				const t1Dv = tp1 ? new DataView(tp1.data.buffer, tp1.data.byteOffset, tp1.data.byteLength) : null;
				const t1CompBytes = tp1 ? glTypeSize(tp1.type) : 2;
				const t1Stride = tp1 ? (tp1.stride > 0 ? tp1.stride : tp1.size * t1CompBytes) : 0;
				const cp = this.clientStates.has(0x8076) ? this.colorPtr : null;
				const cDv = cp ? new DataView(cp.data.buffer, cp.data.byteOffset, cp.data.byteLength) : null;
				const cCompBytes = cp ? glTypeSize(cp.type) : 1;
				const cStride = cp ? (cp.stride > 0 ? cp.stride : cp.size * cCompBytes) : 0;
				const cNorm = cp ? cp.type !== 0x1406 : false;

				const defU = this.curU;
				const defV = this.curV;
				const defU1 = this.curU1;
				const defV1 = this.curV1;
				const defR = this.curR;
				const defG = this.curG;
				const defB = this.curB;
				const defA = this.curA;

				const isQuads = mode === GL_QUADS;
				const drawMode = isQuads ? GL_TRIANGLES : mode;
				const outVerts = isQuads ? ((count / 4) | 0) * 6 : count;
				if (outVerts <= 0) return;
				const outFloats = outVerts * 11;
				const dstBuf = this.ensureScratchFloats(outFloats);
				let dst = 0;

				const writeVertex = (i: number) => {
					const vo = i * vStride;
					dstBuf[dst++] = readPtrComp(vDv, vo, vp.type, false);
					dstBuf[dst++] = vp.size > 1 ? readPtrComp(vDv, vo + vCompBytes, vp.type, false) : 0;
					dstBuf[dst++] = vp.size > 2 ? readPtrComp(vDv, vo + vCompBytes * 2, vp.type, false) : 0;
					if (tp && tDv) {
						const to = i * tStride;
						dstBuf[dst++] = readPtrComp(tDv, to, tp.type, false);
						dstBuf[dst++] = tp.size > 1 ? readPtrComp(tDv, to + tCompBytes, tp.type, false) : 0;
					} else {
						dstBuf[dst++] = defU;
						dstBuf[dst++] = defV;
					}
					if (cp && cDv) {
						const co = i * cStride;
						dstBuf[dst++] = readPtrComp(cDv, co, cp.type, cNorm);
						dstBuf[dst++] = cp.size > 1 ? readPtrComp(cDv, co + cCompBytes, cp.type, cNorm) : 1;
						dstBuf[dst++] = cp.size > 2 ? readPtrComp(cDv, co + cCompBytes * 2, cp.type, cNorm) : 1;
						dstBuf[dst++] = cp.size > 3 ? readPtrComp(cDv, co + cCompBytes * 3, cp.type, cNorm) : 1;
					} else {
						dstBuf[dst++] = defR;
						dstBuf[dst++] = defG;
						dstBuf[dst++] = defB;
						dstBuf[dst++] = defA;
					}
					if (tp1 && t1Dv) {
						const t1o = i * t1Stride;
						dstBuf[dst++] = readPtrComp(t1Dv, t1o, tp1.type, false);
						dstBuf[dst++] = tp1.size > 1 ? readPtrComp(t1Dv, t1o + t1CompBytes, tp1.type, false) : 0;
					} else {
						dstBuf[dst++] = defU1;
						dstBuf[dst++] = defV1;
					}
				};

				if (isQuads) {
					const quads = (count / 4) | 0;
					for (let q = 0; q < quads; q++) {
						const base = first + q * 4;
						writeVertex(base);
						writeVertex(base + 1);
						writeVertex(base + 2);
						writeVertex(base);
						writeVertex(base + 2);
						writeVertex(base + 3);
					}
				} else {
					const end = first + count;
					for (let i = first; i < end; i++) {
						writeVertex(i);
					}
				}

				this.submitFixedFunctionVerts(drawMode, dstBuf, outFloats);
				return;
			}
			this.drawCalls++;
			this.verticesSubmitted += count;
			this.gl?.drawArrays(mode, first, count);
		});
		const resolveClientPtrData = (arg: unknown): Uint8Array | null => {
			if (this.boundBuffer !== 0 && (typeof arg === 'number' || typeof arg === 'bigint')) {
				const vbo = this.bufferBytes.get(this.boundBuffer);
				if (!vbo) return null;
				const off = Number(arg);
				return off > 0 ? vbo.subarray(Math.min(off, vbo.length)) : vbo;
			}
			return vm.extractByteBuffer(arg);
		};
		reg(gl11, 'glEnableClientState', (a) => {
			const cap = Number(a[0]);
			if (cap === 0x8078 && this.clientActiveTexture === 0x84c1) {
				this.clientTex1Enabled = true;
				return;
			}
			this.clientStates.add(cap);
		});
		reg(gl11, 'glDisableClientState', (a) => {
			const cap = Number(a[0]);
			if (cap === 0x8078 && this.clientActiveTexture === 0x84c1) {
				this.clientTex1Enabled = false;
				return;
			}
			this.clientStates.delete(cap);
		});
		reg(gl11, 'glVertexPointer', (a) => {
			const data = resolveClientPtrData(a.length >= 4 ? a[3] : a[2]);
			if (!data) return;
			const size = Number(a[0]);
			const type = a.length >= 4 ? Number(a[1]) : 0x1406;
			const stride = a.length >= 4 ? Number(a[2]) : Number(a[1]);
			this.vertexPtr = { size, type, stride, data };
		});
		reg(gl11, 'glTexCoordPointer', (a) => {
			const data = resolveClientPtrData(a.length >= 4 ? a[3] : a[2]);
			if (!data) return;
			const size = Number(a[0]);
			const type = a.length >= 4 ? Number(a[1]) : 0x1406;
			const stride = a.length >= 4 ? Number(a[2]) : Number(a[1]);
			if (this.clientActiveTexture === 0x84c1) {
				this.texCoordPtr1 = { size, type, stride, data };
			} else {
				this.texCoordPtr = { size, type, stride, data };
			}
		});
		reg(gl11, 'glColorPointer', (a) => {
			const data = resolveClientPtrData(a.length >= 4 ? a[3] : a[2]);
			if (!data) return;
			const size = Number(a[0]);
			const type = a.length >= 4 ? Number(a[1]) : 0x1401;
			const stride = a.length >= 4 ? Number(a[2]) : Number(a[1]);
			this.colorPtr = { size, type, stride, data };
		});
		reg(gl11, 'glNormalPointer', () => undefined);

		// GL13 / GL14 / GL15 / ARBVertexBufferObject
		reg('org/lwjgl/opengl/GL13', 'glActiveTexture', (a) => {
			this.activeTextureUnit = Number(a[0]);
			this.gl?.activeTexture(this.activeTextureUnit);
		});
		reg('org/lwjgl/opengl/GL13', 'glClientActiveTexture', (a) => {
			this.clientActiveTexture = Number(a[0]);
		});
		reg('org/lwjgl/opengl/GL13', 'glMultiTexCoord2f', (a) => {
			if (Number(a[0]) === 0x84c1) {
				this.curU1 = Number(a[1]);
				this.curV1 = Number(a[2]);
			} else {
				this.curU = Number(a[1]);
				this.curV = Number(a[2]);
			}
		});
		reg('org/lwjgl/opengl/ARBMultitexture', 'glActiveTextureARB', (a) => {
			this.activeTextureUnit = Number(a[0]);
			this.gl?.activeTexture(this.activeTextureUnit);
		});
		reg('org/lwjgl/opengl/ARBMultitexture', 'glClientActiveTextureARB', (a) => {
			this.clientActiveTexture = Number(a[0]);
		});
		reg('org/lwjgl/opengl/ARBMultitexture', 'glMultiTexCoord2fARB', (a) => {
			if (Number(a[0]) === 0x84c1) {
				this.curU1 = Number(a[1]);
				this.curV1 = Number(a[2]);
			} else {
				this.curU = Number(a[1]);
				this.curV = Number(a[2]);
			}
		});
		reg('org/lwjgl/opengl/GL14', 'glBlendFuncSeparate', (a) => {
			const s0 = Number(a[0]), d0 = Number(a[1]), s1 = Number(a[2]), d1 = Number(a[3]);
			this.blendState = [s0, d0, s1, d1];
			this.gl?.blendFuncSeparate(s0, d0, s1, d1);
		});
		reg('org/lwjgl/opengl/EXTBlendFuncSeparate', 'glBlendFuncSeparateEXT', (a) => {
			const s0 = Number(a[0]), d0 = Number(a[1]), s1 = Number(a[2]), d1 = Number(a[3]);
			this.blendState = [s0, d0, s1, d1];
			this.gl?.blendFuncSeparate(s0, d0, s1, d1);
		});

		const bindVboClass = (cls: string, suffix: string) => {
			reg(cls, `glGenBuffers${suffix}`, () => {
				const id = this.nextId++;
				this.buffers.set(id, this.gl ? this.gl.createBuffer() : null);
				return id;
			});
			reg(cls, `glBindBuffer${suffix}`, (a) => {
				this.boundBuffer = Number(a[1]);
				this.gl?.bindBuffer(Number(a[0]), this.boundBuffer === 0 ? null : (this.buffers.get(this.boundBuffer) ?? null));
			});
			reg(cls, `glBufferData${suffix}`, (a) => {
				const data = vm.extractByteBuffer(a[1]);
				if (data) {
					if (this.boundBuffer !== 0) {
						this.bufferBytes.set(this.boundBuffer, data.slice());
					}
					this.gl?.bufferData(Number(a[0]), data, Number(a[2]));
				}
			});
			reg(cls, `glDeleteBuffers${suffix}`, (a) => {
				const id = Number(a[0]);
				const buf = this.buffers.get(id);
				if (buf) this.gl?.deleteBuffer(buf);
				this.buffers.delete(id);
				this.bufferBytes.delete(id);
			});
		};
		bindVboClass('org/lwjgl/opengl/GL15', '');
		bindVboClass('org/lwjgl/opengl/ARBVertexBufferObject', 'ARB');

		// GL20 shaders
		const gl20 = 'org/lwjgl/opengl/GL20';
		reg(gl20, 'glCreateShader', (a) => {
			const id = this.nextId++;
			this.shaders.set(id, this.gl ? this.gl.createShader(Number(a[0])) : null);
			return id;
		});
		reg(gl20, 'glShaderSource', (a) => {
			const sh = this.shaders.get(Number(a[0]));
			if (sh) this.gl?.shaderSource(sh, vm.extractString(a[1]));
		});
		reg(gl20, 'glCompileShader', (a) => {
			const sh = this.shaders.get(Number(a[0]));
			if (sh) this.gl?.compileShader(sh);
		});
		reg(gl20, 'glCreateProgram', () => {
			const id = this.nextId++;
			this.programs.set(id, this.gl ? this.gl.createProgram() : null);
			return id;
		});
		reg(gl20, 'glAttachShader', (a) => {
			const p = this.programs.get(Number(a[0]));
			const s = this.shaders.get(Number(a[1]));
			if (p && s) this.gl?.attachShader(p, s);
		});
		reg(gl20, 'glLinkProgram', (a) => {
			const p = this.programs.get(Number(a[0]));
			if (p) this.gl?.linkProgram(p);
		});
		reg(gl20, 'glUseProgram', (a) => {
			this.boundProgram = Number(a[0]);
			const p = this.boundProgram === 0 ? null : (this.programs.get(this.boundProgram) ?? null);
			this.lastUsedProgram = p;
			this.gl?.useProgram(p);
		});
		reg(gl20, 'glGetUniformLocation', (a) => {
			const p = this.programs.get(Number(a[0]));
			if (!p || !this.gl) return -1;
			const loc = this.gl.getUniformLocation(p, vm.extractString(a[1]));
			if (!loc) return -1;
			const id = this.nextId++;
			this.uniforms.set(id, loc);
			return id;
		});
		reg(gl20, 'glUniform1i', (a) => {
			const loc = this.uniforms.get(Number(a[0]));
			if (loc) this.gl?.uniform1i(loc, Number(a[1]));
		});
		reg(gl20, 'glUniform1f', (a) => {
			const loc = this.uniforms.get(Number(a[0]));
			if (loc) this.gl?.uniform1f(loc, Number(a[1]));
		});

		// GL30 / EXTFramebufferObject
		const bindFboClass = (cls: string, suffix: string) => {
			reg(cls, `glGenFramebuffers${suffix}`, () => {
				const id = this.nextId++;
				this.framebuffers.set(id, this.gl ? this.gl.createFramebuffer() : null);
				return id;
			});
			reg(cls, `glBindFramebuffer${suffix}`, (a) => {
				this.boundFramebuffer = Number(a[1]);
				this.gl?.bindFramebuffer(
					Number(a[0]),
					this.boundFramebuffer === 0 ? null : (this.framebuffers.get(this.boundFramebuffer) ?? null)
				);
			});
			reg(cls, `glFramebufferTexture2D${suffix}`, (a) => {
				const att = Number(a[1]);
				const texId = Number(a[3]);
				const lv = Number(a[4]);
				if (this.recordSnapshots && this.boundFramebuffer > 0) {
					let rec = this.shadowFramebuffers.get(this.boundFramebuffer);
					if (!rec) {
						rec = { texAttachments: new Map(), rbAttachments: new Map() };
						this.shadowFramebuffers.set(this.boundFramebuffer, rec);
					}
					rec.texAttachments.set(att, [texId, lv]);
				}
				const tex = this.textures.get(texId) ?? null;
				this.gl?.framebufferTexture2D(Number(a[0]), att, Number(a[2]), tex, lv);
			});
			reg(cls, `glCheckFramebufferStatus${suffix}`, (a) =>
				this.gl ? this.gl.checkFramebufferStatus(Number(a[0])) : GL_FRAMEBUFFER_COMPLETE
			);
			reg(cls, `glGenRenderbuffers${suffix}`, () => {
				const id = this.nextId++;
				this.renderbuffers.set(id, this.gl ? this.gl.createRenderbuffer() : null);
				return id;
			});
			reg(cls, `glBindRenderbuffer${suffix}`, (a) => {
				const id = Number(a[1]);
				this.boundRenderbuffer = id;
				this.gl?.bindRenderbuffer(Number(a[0]), id === 0 ? null : (this.renderbuffers.get(id) ?? null));
			});
			reg(cls, `glRenderbufferStorage${suffix}`, (a) => {
				let internalFmt = Number(a[1]);
				if (internalFmt === 0x1902) internalFmt = 0x81a6; // GL_DEPTH_COMPONENT -> GL_DEPTH_COMPONENT24
				else if (internalFmt === 0x84f9) internalFmt = 0x88f0; // GL_DEPTH_STENCIL -> GL_DEPTH24_STENCIL8
				const w = Number(a[2]);
				const h = Number(a[3]);
				if (this.recordSnapshots && this.boundRenderbuffer > 0) {
					this.shadowRenderbuffers.set(this.boundRenderbuffer, { internalFormat: internalFmt, width: w, height: h });
				}
				this.gl?.renderbufferStorage(Number(a[0]), internalFmt, w, h);
			});
			reg(cls, `glFramebufferRenderbuffer${suffix}`, (a) => {
				const att = Number(a[1]);
				const rbId = Number(a[3]);
				if (this.recordSnapshots && this.boundFramebuffer > 0) {
					let rec = this.shadowFramebuffers.get(this.boundFramebuffer);
					if (!rec) {
						rec = { texAttachments: new Map(), rbAttachments: new Map() };
						this.shadowFramebuffers.set(this.boundFramebuffer, rec);
					}
					rec.rbAttachments.set(att, rbId);
				}
				const rb = this.renderbuffers.get(rbId) ?? null;
				this.gl?.framebufferRenderbuffer(Number(a[0]), att, Number(a[2]), rb);
			});
			reg(cls, `glDeleteFramebuffers${suffix}`, (a) => {
				const id = Number(a[0]);
				const fb = this.framebuffers.get(id);
				if (fb) this.gl?.deleteFramebuffer(fb);
				this.framebuffers.delete(id);
				if (this.recordSnapshots) this.shadowFramebuffers.delete(id);
			});
			reg(cls, `glDeleteRenderbuffers${suffix}`, (a) => {
				const id = Number(a[0]);
				const rb = this.renderbuffers.get(id);
				if (rb) this.gl?.deleteRenderbuffer(rb);
				this.renderbuffers.delete(id);
				if (this.recordSnapshots) this.shadowRenderbuffers.delete(id);
			});
			reg(cls, `glGenerateMipmap${suffix}`, (a) => {
				this.gl?.generateMipmap(Number(a[0]));
			});
		};
		bindFboClass('org/lwjgl/opengl/GL30', '');
		bindFboClass('org/lwjgl/opengl/EXTFramebufferObject', 'EXT');
		bindFboClass('org/lwjgl/opengl/ARBFramebufferObject', '');

		// org.lwjgl.input.Keyboard
		const kb = 'org/lwjgl/input/Keyboard';
		reg(kb, 'create', () => undefined);
		reg(kb, 'destroy', () => undefined);
		reg(kb, 'isCreated', () => 1);
		reg(kb, 'enableRepeatEvents', () => undefined);
		reg(kb, 'next', () => {
			this.currentKeyEvent = this.keyEvents.shift() ?? null;
			return this.currentKeyEvent ? 1 : 0;
		});
		reg(kb, 'getEventKey', () => this.currentKeyEvent?.key ?? 0);
		reg(kb, 'getEventKeyState', () => (this.currentKeyEvent?.state ? 1 : 0));
		reg(kb, 'getEventCharacter', () => this.currentKeyEvent?.char ?? 0);
		reg(kb, 'getEventNanoseconds', () => this.currentKeyEvent?.nanos ?? 0n);
		reg(kb, 'isRepeatEvent', () => 0);
		reg(kb, 'isKeyDown', (a) => this.keysDown[Number(a[0]) & 0xff] ?? 0);
		reg(kb, 'getKeyName', (a) => {
			const code = Number(a[0]) | 0;
			return vm.createString(LWJGL_KEY_NAMES[code] ?? `KEY_${code}`);
		});
		reg(kb, 'getKeyIndex', (a) => {
			const name = vm.extractString(a[0]).toUpperCase();
			return LWJGL_NAME_TO_KEY[name] ?? 0;
		});
		reg(kb, 'getKeyCount', () => 256);

		// org.lwjgl.input.Mouse
		const mouse = 'org/lwjgl/input/Mouse';
		reg(mouse, 'create', () => undefined);
		reg(mouse, 'destroy', () => undefined);
		reg(mouse, 'isCreated', () => 1);
		reg(mouse, 'next', () => {
			this.currentMouseEvent = this.mouseEvents.shift() ?? null;
			return this.currentMouseEvent ? 1 : 0;
		});
		reg(mouse, 'getEventButton', () => this.currentMouseEvent?.button ?? -1);
		reg(mouse, 'getEventButtonState', () => (this.currentMouseEvent?.state ? 1 : 0));
		reg(mouse, 'getEventX', () => this.currentMouseEvent?.x ?? this.mouseX);
		reg(mouse, 'getEventY', () => this.currentMouseEvent?.y ?? this.mouseY);
		reg(mouse, 'getEventDX', () => this.currentMouseEvent?.dx ?? 0);
		reg(mouse, 'getEventDY', () => this.currentMouseEvent?.dy ?? 0);
		reg(mouse, 'getEventDWheel', () => this.currentMouseEvent?.dwheel ?? 0);
		reg(mouse, 'getEventNanoseconds', () => this.currentMouseEvent?.nanos ?? 0n);
		reg(mouse, 'getButtonName', (a) => vm.createString(`BUTTON${Number(a[0]) | 0}`));
		reg(mouse, 'getButtonCount', () => 3);
		reg(mouse, 'getX', () => this.mouseX);
		reg(mouse, 'getY', () => this.mouseY);
		reg(mouse, 'getDX', () => {
			const v = this.mouseDX;
			this.mouseDX = 0;
			return v;
		});
		reg(mouse, 'getDY', () => {
			const v = this.mouseDY;
			this.mouseDY = 0;
			return v;
		});
		reg(mouse, 'getDWheel', () => {
			const v = this.mouseDWheel;
			this.mouseDWheel = 0;
			return v;
		});
		reg(mouse, 'isButtonDown', (a) => this.mouseButtonsDown[Number(a[0]) & 7] ?? 0);
		reg(mouse, 'setGrabbed', (a) => {
			this.mouseGrabbed = Boolean(a[0]);
			this.onGrabChange?.(this.mouseGrabbed);
		});
		reg(mouse, 'isGrabbed', () => (this.mouseGrabbed ? 1 : 0));
		reg(mouse, 'setCursorPosition', (a) => {
			this.mouseX = Number(a[0]);
			this.mouseY = Number(a[1]);
		});

		// org.lwjgl.Sys & SysImplementation
		const sys = 'org/lwjgl/Sys';
		reg(sys, 'getTimerResolution', () => 1000n);
		reg(sys, 'getTime', () => BigInt(Math.floor(performance.now())));
		reg(sys, 'getVersion', () => vm.createString('2.9.4-vibeDOS'));
		reg(sys, 'getClipboard', () => vm.createString(''));
		reg(sys, 'openURL', () => 1);
		for (const sysImpl of ['org/lwjgl/DefaultSysImplementation', 'org/lwjgl/WindowsSysImplementation', 'org/lwjgl/LinuxSysImplementation']) {
			reg(sysImpl, 'getJNIVersion', () => 24);
			reg(sysImpl, 'getPointerSize', () => 8);
			reg(sysImpl, 'getTimerResolution', () => 1000n);
			reg(sysImpl, 'getTime', () => BigInt(Math.floor(performance.now())));
			reg(sysImpl, 'setDebug', () => undefined);
		}

		// org.lwjgl.openal.AL / AL10 / AL11 / ALC10
		reg('org/lwjgl/openal/AL', 'create', () => {
			this.alCreated = true;
			if (typeof AudioContext !== 'undefined' && !this.audioCtx) {
				try {
					this.audioCtx = new AudioContext();
				} catch {
					// headless or autoplay-blocked environment
				}
			}
		});
		reg('org/lwjgl/openal/AL', 'destroy', () => {
			this.alCreated = false;
			void this.audioCtx?.close();
			this.audioCtx = null;
		});
		reg('org/lwjgl/openal/AL', 'isCreated', () => (this.alCreated ? 1 : 0));

		const al10 = 'org/lwjgl/openal/AL10';
		reg(al10, 'alGenBuffers', () => {
			const id = this.nextAlId++;
			this.alBuffers.set(id, { format: 0, data: new Uint8Array(0), freq: 44100 });
			return id;
		});
		reg(al10, 'alBufferData', (a) => {
			const id = Number(a[0]);
			const data = vm.extractByteBuffer(a[2]) ?? new Uint8Array(0);
			this.alBuffers.set(id, { format: Number(a[1]), data: new Uint8Array(data), freq: Number(a[3]) });
		});
		reg(al10, 'alGenSources', () => {
			const id = this.nextAlId++;
			this.alSources.set(id, { buffer: 0, gain: 1, pitch: 1, playing: false });
			return id;
		});
		reg(al10, 'alSourcei', (a) => {
			const src = this.alSources.get(Number(a[0]));
			if (src && Number(a[1]) === 0x1009) src.buffer = Number(a[2]);
		});
		reg(al10, 'alSourcef', (a) => {
			const src = this.alSources.get(Number(a[0]));
			if (!src) return;
			if (Number(a[1]) === 0x100a) src.gain = Number(a[2]);
			if (Number(a[1]) === 0x1003) src.pitch = Number(a[2]);
		});
		reg(al10, 'alSource3f', () => undefined);
		reg(al10, 'alSourcePlay', (a) => {
			const src = this.alSources.get(Number(a[0]));
			if (src) src.playing = true;
		});
		reg(al10, 'alSourceStop', (a) => {
			const src = this.alSources.get(Number(a[0]));
			if (src) src.playing = false;
		});
		reg(al10, 'alDeleteSources', (a) => {
			this.alSources.delete(Number(a[0]));
		});
		reg(al10, 'alDeleteBuffers', (a) => {
			this.alBuffers.delete(Number(a[0]));
		});
		reg(al10, 'alGetError', () => 0);
		reg('org/lwjgl/openal/AL11', 'alSpeedOfSound', () => undefined);
		reg('org/lwjgl/openal/ALC10', 'alcGetError', () => 0);
	}
}
