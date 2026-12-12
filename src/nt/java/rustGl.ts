// WebGL2 side of the Rust JVM's LWJGL bridge (rust/crates/vibe-jvm/src/gl_web.rs). The bridge
// keeps every piece of fixed-function state in Rust and calls these methods with integer
// handles; this class maps them to WebGL objects on the worker's OffscreenCanvas and draws the
// fixed-function batches with the same shaders as src/nt/java/lwjglBridge.ts.

const FF_VERT = `#version 300 es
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

const FF_FRAG = `#version 300 es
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

interface FfLocs {
	mvp: WebGLUniformLocation | null;
	tex0: WebGLUniformLocation | null;
	tex1: WebGLUniformLocation | null;
	useTex: WebGLUniformLocation | null;
	useTex1: WebGLUniformLocation | null;
	alphaTest: WebGLUniformLocation | null;
	alphaRef: WebGLUniformLocation | null;
	fog: WebGLUniformLocation | null;
	fogColor: WebGLUniformLocation | null;
	fogStart: WebGLUniformLocation | null;
	fogEnd: WebGLUniformLocation | null;
}

export class RustGl {
	readonly gl: WebGL2RenderingContext;
	private nextId = 1;
	private readonly objs = new Map<number, WebGLTexture | WebGLBuffer | WebGLShader | WebGLProgram | WebGLFramebuffer | WebGLRenderbuffer>();
	private readonly uniforms = new Map<number, WebGLUniformLocation>();
	private readonly ffProgram: WebGLProgram;
	private readonly ffVao: WebGLVertexArrayObject;
	private readonly ffVbo: WebGLBuffer;
	private ffCap = 0;
	private readonly locs: FfLocs;
	private lastProgram: WebGLProgram | null = null;
	private boundFbo: WebGLFramebuffer | null = null;
	private scissorOn = false;
	private colorMaskState: [boolean, boolean, boolean, boolean] = [true, true, true, true];
	private clearColorState: [number, number, number, number] = [0, 0, 0, 1];

	constructor(readonly canvas: OffscreenCanvas) {
		const gl = canvas.getContext('webgl2', {
			alpha: true,
			premultipliedAlpha: false,
			antialias: false,
			depth: true,
			stencil: true,
			preserveDrawingBuffer: true,
			powerPreference: 'high-performance',
		});
		if (!gl) throw new Error('WebGL2 is unavailable');
		this.gl = gl;
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		const vs = gl.createShader(gl.VERTEX_SHADER)!;
		gl.shaderSource(vs, FF_VERT);
		gl.compileShader(vs);
		const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
		gl.shaderSource(fs, FF_FRAG);
		gl.compileShader(fs);
		const p = gl.createProgram()!;
		gl.attachShader(p, vs);
		gl.attachShader(p, fs);
		gl.linkProgram(p);
		this.ffProgram = p;
		const u = (n: string) => gl.getUniformLocation(p, n);
		this.locs = {
			mvp: u('uMvp'),
			tex0: u('uTexMat0'),
			tex1: u('uTexMat1'),
			useTex: u('uUseTex'),
			useTex1: u('uUseTex1'),
			alphaTest: u('uAlphaTest'),
			alphaRef: u('uAlphaRef'),
			fog: u('uFogEnabled'),
			fogColor: u('uFogColor'),
			fogStart: u('uFogStart'),
			fogEnd: u('uFogEnd'),
		};
		gl.useProgram(p);
		gl.uniform1i(u('uTex'), 0);
		gl.uniform1i(u('uTex1'), 1);
		this.lastProgram = p;
		this.ffVao = gl.createVertexArray()!;
		this.ffVbo = gl.createBuffer()!;
		gl.bindVertexArray(this.ffVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.ffVbo);
		const stride = 44;
		const attrs: Array<[number, number]> = [
			[3, 0],
			[2, 12],
			[4, 20],
			[2, 36],
		];
		attrs.forEach(([n, off], i) => {
			gl.enableVertexAttribArray(i);
			gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, off);
		});
		gl.bindVertexArray(null);
	}

	private add(o: WebGLTexture | WebGLBuffer | WebGLShader | WebGLProgram | WebGLFramebuffer | WebGLRenderbuffer | null): number {
		if (!o) return 0;
		const id = this.nextId++;
		this.objs.set(id, o);
		return id;
	}

	private get<T>(id: number): T | null {
		return id === 0 ? null : ((this.objs.get(id) as T | undefined) ?? null);
	}

	createTexture(): number {
		return this.add(this.gl.createTexture());
	}
	deleteTexture(t: number): void {
		const o = this.get<WebGLTexture>(t);
		if (o) this.gl.deleteTexture(o);
		this.objs.delete(t);
	}
	activeTexture(unit: number): void {
		this.gl.activeTexture(unit);
	}
	bindTexture(target: number, t: number): void {
		this.gl.bindTexture(target, this.get<WebGLTexture>(t));
	}
	texParameteri(target: number, pname: number, v: number): void {
		this.gl.texParameteri(target, pname, v);
	}
	texParameterf(target: number, pname: number, v: number): void {
		this.gl.texParameterf(target, pname, v);
	}
	texImage2D(target: number, level: number, w: number, h: number, border: number, rgba: Uint8Array | undefined): void {
		const gl = this.gl;
		gl.texImage2D(target, level, gl.RGBA, w, h, border, gl.RGBA, gl.UNSIGNED_BYTE, rgba ?? null);
	}
	texImage2DView(target: number, level: number, w: number, h: number, border: number, rgba: Uint8Array): void {
		const gl = this.gl;
		gl.texImage2D(target, level, gl.RGBA, w, h, border, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
	}
	texSubImage2D(target: number, level: number, x: number, y: number, w: number, h: number, rgba: Uint8Array): void {
		const gl = this.gl;
		gl.texSubImage2D(target, level, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
	}
	copyTexSubImage2D(a: Int32Array): void {
		this.gl.copyTexSubImage2D(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
	}
	generateMipmap(target: number): void {
		this.gl.generateMipmap(target);
	}
	enable(cap: number): void {
		if (cap === this.gl.SCISSOR_TEST) this.scissorOn = true;
		this.gl.enable(cap);
	}
	disable(cap: number): void {
		if (cap === this.gl.SCISSOR_TEST) this.scissorOn = false;
		this.gl.disable(cap);
	}
	clearColor(r: number, g: number, b: number, a: number): void {
		this.clearColorState = [r, g, b, a];
		this.gl.clearColor(r, g, b, a);
	}
	clearDepth(d: number): void {
		this.gl.clearDepth(d);
	}
	clear(mask: number): void {
		this.gl.clear(mask);
	}
	viewport(x: number, y: number, w: number, h: number): void {
		this.gl.viewport(x, y, w, h);
	}
	scissor(x: number, y: number, w: number, h: number): void {
		this.gl.scissor(x, y, w, h);
	}
	blendFuncSeparate(s0: number, d0: number, s1: number, d1: number): void {
		this.gl.blendFuncSeparate(s0, d0, s1, d1);
	}
	depthFunc(f: number): void {
		this.gl.depthFunc(f);
	}
	depthMask(m: boolean): void {
		this.gl.depthMask(m);
	}
	colorMask(r: boolean, g: boolean, b: boolean, a: boolean): void {
		this.colorMaskState = [r, g, b, a];
		this.gl.colorMask(r, g, b, a);
	}
	cullFace(f: number): void {
		this.gl.cullFace(f);
	}
	polygonOffset(f: number, u: number): void {
		this.gl.polygonOffset(f, u);
	}
	lineWidth(w: number): void {
		this.gl.lineWidth(w);
	}
	stencilFunc(f: number, r: number, m: number): void {
		this.gl.stencilFunc(f, r, m);
	}
	stencilOp(a: number, b: number, c: number): void {
		this.gl.stencilOp(a, b, c);
	}
	stencilMask(m: number): void {
		this.gl.stencilMask(m);
	}
	clearStencil(s: number): void {
		this.gl.clearStencil(s);
	}
	getError(): number {
		return this.gl.getError();
	}
	maxTextureSize(): number {
		return Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || 4096;
	}
	flush(): void {
		this.gl.flush();
	}
	finish(): void {
		this.gl.finish();
	}

	// one fixed-function batch: 11 floats per vertex; mats holds mvp, texture 0 and texture 1
	drawFf(mode: number, verts: Float32Array, mats: Float32Array, flags: number, params: Float32Array, program: number): void {
		const gl = this.gl;
		const prog = program > 0 ? (this.get<WebGLProgram>(program) ?? this.ffProgram) : this.ffProgram;
		if (prog !== this.lastProgram) {
			gl.useProgram(prog);
			this.lastProgram = prog;
		}
		const l = this.locs;
		gl.uniformMatrix4fv(l.mvp, false, mats, 0, 16);
		if (prog === this.ffProgram) {
			gl.uniform1i(l.useTex, flags & 1);
			if (flags & 1) gl.uniformMatrix4fv(l.tex0, false, mats, 16, 16);
			gl.uniform1i(l.useTex1, (flags >> 1) & 1);
			if (flags & 2) gl.uniformMatrix4fv(l.tex1, false, mats, 32, 16);
			gl.uniform1i(l.alphaTest, (flags >> 2) & 1);
			gl.uniform1f(l.alphaRef, params[0]);
			gl.uniform1i(l.fog, (flags >> 3) & 1);
			gl.uniform4f(l.fogColor, params[1], params[2], params[3], params[4]);
			gl.uniform1f(l.fogStart, params[5]);
			gl.uniform1f(l.fogEnd, params[6]);
		}
		gl.bindVertexArray(this.ffVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.ffVbo);
		if (verts.byteLength > this.ffCap) {
			this.ffCap = Math.max(verts.byteLength, this.ffCap * 2, 65536);
			gl.bufferData(gl.ARRAY_BUFFER, this.ffCap, gl.DYNAMIC_DRAW);
		}
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts);
		gl.drawArrays(mode, 0, (verts.length / 11) | 0);
		gl.bindVertexArray(null);
	}
	drawArrays(mode: number, first: number, count: number): void {
		this.gl.drawArrays(mode, first, count);
	}
	createBuffer(): number {
		return this.add(this.gl.createBuffer());
	}
	deleteBuffer(b: number): void {
		const o = this.get<WebGLBuffer>(b);
		if (o) this.gl.deleteBuffer(o);
		this.objs.delete(b);
	}
	bindBuffer(target: number, b: number): void {
		this.gl.bindBuffer(target, this.get<WebGLBuffer>(b));
	}
	bufferData(target: number, data: Uint8Array, usage: number): void {
		this.gl.bufferData(target, data, usage);
	}
	createShader(kind: number): number {
		return this.add(this.gl.createShader(kind));
	}
	shaderSource(s: number, src: string): void {
		const o = this.get<WebGLShader>(s);
		if (o) this.gl.shaderSource(o, src);
	}
	compileShader(s: number): void {
		const o = this.get<WebGLShader>(s);
		if (o) this.gl.compileShader(o);
	}
	createProgram(): number {
		return this.add(this.gl.createProgram());
	}
	attachShader(p: number, s: number): void {
		const po = this.get<WebGLProgram>(p);
		const so = this.get<WebGLShader>(s);
		if (po && so) this.gl.attachShader(po, so);
	}
	linkProgram(p: number): void {
		const o = this.get<WebGLProgram>(p);
		if (o) this.gl.linkProgram(o);
	}
	useProgram(p: number): void {
		const o = this.get<WebGLProgram>(p);
		this.lastProgram = o;
		this.gl.useProgram(o);
	}
	uniformLocation(p: number, name: string): number {
		const o = this.get<WebGLProgram>(p);
		const loc = o ? this.gl.getUniformLocation(o, name) : null;
		if (!loc) return 0;
		const id = this.nextId++;
		this.uniforms.set(id, loc);
		return id;
	}
	uniform1i(loc: number, v: number): void {
		const l = this.uniforms.get(loc);
		if (l) this.gl.uniform1i(l, v);
	}
	uniform1f(loc: number, v: number): void {
		const l = this.uniforms.get(loc);
		if (l) this.gl.uniform1f(l, v);
	}
	createFramebuffer(): number {
		return this.add(this.gl.createFramebuffer());
	}
	deleteFramebuffer(f: number): void {
		const o = this.get<WebGLFramebuffer>(f);
		if (o) this.gl.deleteFramebuffer(o);
		this.objs.delete(f);
	}
	bindFramebuffer(target: number, f: number): void {
		const o = this.get<WebGLFramebuffer>(f);
		this.boundFbo = o;
		this.gl.bindFramebuffer(target, o);
	}
	framebufferTexture2D(target: number, att: number, textarget: number, t: number, level: number): void {
		this.gl.framebufferTexture2D(target, att, textarget, this.get<WebGLTexture>(t), level);
	}
	checkFramebufferStatus(target: number): number {
		return this.gl.checkFramebufferStatus(target);
	}
	createRenderbuffer(): number {
		return this.add(this.gl.createRenderbuffer());
	}
	deleteRenderbuffer(r: number): void {
		const o = this.get<WebGLRenderbuffer>(r);
		if (o) this.gl.deleteRenderbuffer(o);
		this.objs.delete(r);
	}
	bindRenderbuffer(target: number, r: number): void {
		this.gl.bindRenderbuffer(target, this.get<WebGLRenderbuffer>(r));
	}
	renderbufferStorage(target: number, fmt: number, w: number, h: number): void {
		this.gl.renderbufferStorage(target, fmt, w, h);
	}
	framebufferRenderbuffer(target: number, att: number, rbtarget: number, r: number): void {
		this.gl.framebufferRenderbuffer(target, att, rbtarget, this.get<WebGLRenderbuffer>(r));
	}

	// Display.update: alpha 1 everywhere so the page compositor shows no holes
	present(): void {
		const gl = this.gl;
		if (this.boundFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (this.scissorOn) gl.disable(gl.SCISSOR_TEST);
		gl.colorMask(false, false, false, true);
		gl.clearColor(0, 0, 0, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.colorMask(...this.colorMaskState);
		gl.clearColor(...this.clearColorState);
		if (this.scissorOn) gl.enable(gl.SCISSOR_TEST);
		if (this.boundFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
	}
	resize(w: number, h: number): void {
		this.canvas.width = w;
		this.canvas.height = h;
	}
}
