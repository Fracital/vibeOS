// Parity and benchmark suite comparing public/vibedos-wasm/vibe-pngenc.wasm
// against the reference TypeScript implementation in src/nt/x86hle/win32Hle.ts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	PNGENC_WASM_FLAG,
	isPngencWasmEnabled,
	initPngencWasmFromBytes,
	resetPngencWasmForTest,
	wasmBytesToBase64,
	wasmRgbaSliceToPngDataUrl,
} = await import('./pngencWasm.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const wasmPath = resolve(repoRoot, 'public/vibedos-wasm/vibe-pngenc.wasm');
const win32HlePath = resolve(repoRoot, 'src/nt/x86hle/win32Hle.ts');

function loadTsReference() {
	const src = readFileSync(win32HlePath, 'utf8');
	const start = src.indexOf('function bytesToBase64(');
	const end = src.indexOf('const RT_MENU = 4;');
	assert.ok(start > 0 && end > start, 'Could not locate PNG/base64 subset in win32Hle.ts');
	let snippet = src.slice(start, end);
	// Neutralize the WASM fast-path guards so the reference always executes TS.
	snippet = snippet
		.replace(/const wasmResult = wasmBytesToBase64\(bytes\);\s*if \(wasmResult !== undefined\) return wasmResult;/g, '')
		.replace(/const wasmResult = wasmRgbaSliceToPngDataUrl\([\s\S]*?\);\s*if \(wasmResult !== undefined\) return wasmResult;/g, '');
	const stripped = tsStripTypes(snippet);
	const fn = new Function(`${stripped}\nreturn { bytesToBase64, pngCrc32, pngAdler32, makePngChunk, rgbaSliceToPngDataUrl };`);
	return fn();
}

function tsStripTypes(code) {
	return code
		.replace(/\(bytes: Uint8Array\): string/g, '(bytes)')
		.replace(/\(buf: Uint8Array, start: number, len: number\): number/g, '(buf, start, len)')
		.replace(/\(buf: Uint8Array\): number/g, '(buf)')
		.replace(/\(type: string, data: Uint8Array\): Uint8Array/g, '(type, data)')
		.replace(/: Uint8ClampedArray/g, '')
		.replace(/: number \| null/g, '')
		.replace(/: boolean/g, '')
		.replace(/: number/g, '')
		.replace(/\): string \{/g, ') {');
}

function withMockLocalStorage(initial, fn) {
	const prev = globalThis.localStorage;
	const store = new Map(Object.entries(initial));
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	try {
		return fn();
	} finally {
		if (prev === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = prev;
	}
}

function makePatternRgba(w, h) {
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			out[i] = (x * 17 + y * 31) & 0xff;
			out[i + 1] = (x * 29 + y * 13) & 0xff;
			out[i + 2] = (x * 7 + y * 43) & 0xff;
			out[i + 3] = (x + y) % 5 === 0 ? 128 : 255;
		}
	}
	if (w * h >= 4) {
		// Embed exact 0xc0c0c0 and magenta mask pixels
		out[0] = 0xc0; out[1] = 0xc0; out[2] = 0xc0; out[3] = 0xff;
		out[4] = 0xff; out[5] = 0x00; out[6] = 0xff; out[7] = 0xff;
	}
	return out;
}

test('vibe-pngenc.wasm has zero host imports and reports size/brotli', async () => {
	assert.ok(existsSync(wasmPath), `Missing ${wasmPath}`);
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `Expected 0 host imports, got ${JSON.stringify(imports)}`);
	const br = brotliCompressSync(bytes);
	console.log(`[pngenc] raw=${bytes.byteLength}B brotli=${br.byteLength}B imports=${imports.length}`);
	assert.ok(bytes.byteLength > 0);
});

test('feature flag defaults ON and respects localStorage opt-out', async () => {
	resetPngencWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initPngencWasmFromBytes(bytes);

	withMockLocalStorage({}, () => {
		assert.equal(isPngencWasmEnabled(), true);
		assert.equal(wasmBytesToBase64(new Uint8Array([0x66, 0x6f, 0x6f])), 'Zm9v');
	});

	withMockLocalStorage({ [PNGENC_WASM_FLAG]: '0' }, () => {
		assert.equal(isPngencWasmEnabled(), false);
		assert.equal(wasmBytesToBase64(new Uint8Array([1, 2, 3])), undefined);
		assert.equal(wasmRgbaSliceToPngDataUrl(new Uint8ClampedArray(16), 2, 2, 0, 0, 2, 2, null, false, 0), undefined);
	});
});

test('byte-for-byte parity: crc32, adler32, bytesToBase64', async () => {
	resetPngencWasmForTest();
	const bytes = readFileSync(wasmPath);
	const ex = await initPngencWasmFromBytes(bytes);
	const ref = loadTsReference();

	const samples = [
		new Uint8Array([]),
		new Uint8Array([0]),
		new Uint8Array([0xff]),
		new Uint8Array([0x66]),
		new Uint8Array([0x66, 0x6f]),
		new Uint8Array([0x66, 0x6f, 0x6f]),
		new Uint8Array([0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72]),
		new Uint8Array(Array.from({ length: 1024 }, (_, i) => (i * 73 + 19) & 0xff)),
		new Uint8Array(Array.from({ length: 70000 }, (_, i) => (i * 37 + 5) & 0xff)),
	];

	withMockLocalStorage({ [PNGENC_WASM_FLAG]: '1' }, () => {
		for (const s of samples) {
			const ptr = ex.pngenc_rgba_buf_ptr() >>> 0;
			new Uint8Array(ex.memory.buffer, ptr, s.byteLength).set(s);
			assert.equal(ex.pngenc_crc32(0, s.byteLength) >>> 0, ref.pngCrc32(s, 0, s.byteLength) >>> 0);
			assert.equal(ex.pngenc_adler32(0, s.byteLength) >>> 0, ref.pngAdler32(s) >>> 0);
			assert.equal(wasmBytesToBase64(s), ref.bytesToBase64(s));
		}
	});
});

test('byte-for-byte parity: rgbaSliceToPngDataUrl across sizes, slices, masks, and multi-block zlib', async () => {
	resetPngencWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initPngencWasmFromBytes(bytes);
	const ref = loadTsReference();

	const cases = [
		{ name: '1x1', w: 1, h: 1, sx: 0, sy: 0, sw: 1, sh: 1, mask: null, btn: false, bf: 0x00c0c0c0 },
		{ name: '2x2-mask', w: 2, h: 2, sx: 0, sy: 0, sw: 2, sh: 2, mask: 0x00ff00ff, btn: false, bf: 0x00123456 },
		{ name: '2x2-btnface', w: 2, h: 2, sx: 0, sy: 0, sw: 2, sh: 2, mask: null, btn: true, bf: 0x00c0c0c0 },
		{ name: '16x16-subslice', w: 32, h: 16, sx: 8, sy: 4, sw: 12, sh: 10, mask: 0x00ff00ff, btn: true, bf: 0x00d4d0c8 },
		{ name: 'clamped-right-bottom', w: 16, h: 16, sx: 12, sy: 12, sw: 16, sh: 16, mask: null, btn: false, bf: 0 },
		// 140x140 = 78,540 raw bytes -> triggers multi-block zlib (65535-byte stored blocks)
		{ name: '140x140-multiblock', w: 140, h: 140, sx: 0, sy: 0, sw: 140, sh: 140, mask: 0x00ff00ff, btn: true, bf: 0x00d4d0c8 },
	];

	withMockLocalStorage({ [PNGENC_WASM_FLAG]: '1' }, () => {
		for (const c of cases) {
			const rgba = makePatternRgba(c.w, c.h);
			const want = ref.rgbaSliceToPngDataUrl(rgba, c.w, c.h, c.sx, c.sy, c.sw, c.sh, c.mask, c.btn, c.bf);
			const got = wasmRgbaSliceToPngDataUrl(rgba, c.w, c.h, c.sx, c.sy, c.sw, c.sh, c.mask, c.btn, c.bf);
			assert.equal(got, want, `PNG mismatch for case ${c.name}`);
		}
		// Oversized buffer gracefully returns undefined (fallback to TS)
		const huge = new Uint8ClampedArray(260 * 1024);
		assert.equal(wasmRgbaSliceToPngDataUrl(huge, 256, 260, 0, 0, 16, 16, null, false, 0), undefined);
		assert.equal(wasmBytesToBase64(new Uint8Array(260 * 1024)), undefined);
	});
});

test('benchmark: TS vs WASM ns/call for 16x16 toolbar icon PNG encoding', async () => {
	resetPngencWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initPngencWasmFromBytes(bytes);
	const ref = loadTsReference();
	const rgba = makePatternRgba(16, 16);
	const iters = 5000;

	await new Promise((r) => setTimeout(r, 0));

	let lenSum = 0;
	const t0 = performance.now();
	for (let i = 0; i < iters; i++) {
		lenSum += ref.rgbaSliceToPngDataUrl(rgba, 16, 16, 0, 0, 16, 16, 0x00ff00ff, true, 0x00c0c0c0).length;
	}
	const tsNs = ((performance.now() - t0) * 1e6) / iters;

	const wasmNs = withMockLocalStorage({ [PNGENC_WASM_FLAG]: '1' }, () => {
		const t1 = performance.now();
		for (let i = 0; i < iters; i++) {
			lenSum += wasmRgbaSliceToPngDataUrl(rgba, 16, 16, 0, 0, 16, 16, 0x00ff00ff, true, 0x00c0c0c0).length;
		}
		return ((performance.now() - t1) * 1e6) / iters;
	});

	console.log(
		`[pngenc bench] 16x16 PNG dataURL: TS=${tsNs.toFixed(0)}ns WASM=${wasmNs.toFixed(0)}ns speedup=${(tsNs / wasmNs).toFixed(2)}x | lenSum=${lenSum}`,
	);
	assert.ok(wasmNs > 0);
});
