// Parity and benchmark suite comparing public/vibedos-wasm/vibe-vkmap.wasm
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
	VKMAP_WASM_FLAG,
	isVkmapWasmEnabled,
	initVkmapWasmFromBytes,
	resetVkmapWasmForTest,
	wasmMapVirtualKeyUs,
	wasmTranslateVkToUsChar,
	wasmGetKeyName,
} = await import('./vkmapWasm.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const wasmPath = resolve(repoRoot, 'public/vibedos-wasm/vibe-vkmap.wasm');
const win32HlePath = resolve(repoRoot, 'src/nt/x86hle/win32Hle.ts');

// Extract the unmodified reference TS subset from win32Hle.ts so parity always
// tracks the real file instead of a stale copy.
function loadTsReference() {
	const src = readFileSync(win32HlePath, 'utf8');
	const start = src.indexOf('const US_QWERTY_KEYS:');
	const end = src.indexOf('function bytesToBase64(');
	assert.ok(start > 0 && end > start, 'Could not locate US_QWERTY_KEYS subset in win32Hle.ts');
	let snippet = src.slice(start, end);
	// Neutralize the WASM fast-path lines so we always execute the TS fallback reference.
	snippet = snippet
		.replace(/const wasmResult = wasmMapVirtualKeyUs\([^)]+\);\s*if \(wasmResult !== undefined\) return wasmResult;/g, '')
		.replace(/const wasmResult = wasmTranslateVkToUsChar\([^)]+\);\s*if \(wasmResult !== undefined\) return wasmResult;/g, '');
	const stripped = tsStripTypes(snippet);
	const fn = new Function(`${stripped}\nreturn { US_QWERTY_KEYS, US_KEY_BY_SCAN, US_KEY_BY_VK, US_EXTENDED_SCAN_NAMES, mapVirtualKeyUs, translateVkToUsChar };`);
	return fn();
}

function tsStripTypes(code) {
	return code
		.replace(/: readonly UsKeyEntry\[\]/g, '')
		.replace(/new Map<number, UsKeyEntry>\(\)/g, 'new Map()')
		.replace(/: Readonly<Record<number, string>>/g, '')
		.replace(/\(uCode: number, uMapType: number\): number/g, '(uCode, uMapType)')
		.replace(/\(vk: number, shiftDown: boolean, capsOn: boolean\): string \| null/g, '(vk, shiftDown, capsOn)');
}

function tsGetKeyName(ref, scan, isExt) {
	return (isExt ? ref.US_EXTENDED_SCAN_NAMES[scan] : undefined)
		?? ref.US_KEY_BY_SCAN.get(scan)?.name
		?? '';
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

test('vibe-vkmap.wasm has zero host imports and reports size/brotli', async () => {
	assert.ok(existsSync(wasmPath), `Missing ${wasmPath}`);
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `Expected 0 host imports, got ${JSON.stringify(imports)}`);
	const br = brotliCompressSync(bytes);
	console.log(`[vkmap] raw=${bytes.byteLength}B brotli=${br.byteLength}B imports=${imports.length}`);
	assert.ok(bytes.byteLength > 0);
});

test('feature flag defaults ON and respects localStorage opt-out', async () => {
	resetVkmapWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initVkmapWasmFromBytes(bytes);

	withMockLocalStorage({}, () => {
		assert.equal(isVkmapWasmEnabled(), true);
		assert.equal(wasmMapVirtualKeyUs(0x41, 0), 0x1e);
		assert.equal(wasmTranslateVkToUsChar(0x41, false, false), 'a');
		assert.equal(wasmGetKeyName(0x1e, false), 'A');
	});

	withMockLocalStorage({ [VKMAP_WASM_FLAG]: '0' }, () => {
		assert.equal(isVkmapWasmEnabled(), false);
		assert.equal(wasmMapVirtualKeyUs(0x41, 0), undefined);
		assert.equal(wasmTranslateVkToUsChar(0x41, false, false), undefined);
		assert.equal(wasmGetKeyName(0x1e, false), undefined);
	});
});

test('exhaustive parity: mapVirtualKeyUs across uMapType 0..5 and all 16-bit edge codes', async () => {
	resetVkmapWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initVkmapWasmFromBytes(bytes);
	const ref = loadTsReference();

	withMockLocalStorage({ [VKMAP_WASM_FLAG]: '1' }, () => {
		let checks = 0;
		for (const mapType of [0, 1, 2, 3, 4, 5, 0xffffffff]) {
			for (let code = 0; code <= 0x100; code++) {
				assert.equal(
					wasmMapVirtualKeyUs(code, mapType),
					ref.mapVirtualKeyUs(code, mapType),
					`mismatch mapType=${mapType} code=0x${code.toString(16)}`,
				);
				checks++;
			}
			for (let scan = 0; scan <= 0x80; scan++) {
				const extCode = 0xe000 | scan;
				assert.equal(
					wasmMapVirtualKeyUs(extCode, mapType),
					ref.mapVirtualKeyUs(extCode, mapType),
					`mismatch ext mapType=${mapType} code=0x${extCode.toString(16)}`,
				);
				checks++;
			}
			for (const high of [0x0001_0041, 0xffff_00a3, 0x8000_006f, 0x0001_e01d]) {
				assert.equal(
					wasmMapVirtualKeyUs(high, mapType),
					ref.mapVirtualKeyUs(high, mapType),
					`mismatch high mapType=${mapType} code=0x${high.toString(16)}`,
				);
				checks++;
			}
		}
		console.log(`[vkmap] mapVirtualKeyUs parity checks: ${checks}`);
	});
});

test('exhaustive parity: translateVkToUsChar across vk 0..260 and shift/caps matrix', async () => {
	resetVkmapWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initVkmapWasmFromBytes(bytes);
	const ref = loadTsReference();

	withMockLocalStorage({ [VKMAP_WASM_FLAG]: '1' }, () => {
		let checks = 0;
		for (let vk = 0; vk <= 260; vk++) {
			for (const shift of [false, true]) {
				for (const caps of [false, true]) {
					assert.equal(
						wasmTranslateVkToUsChar(vk, shift, caps),
						ref.translateVkToUsChar(vk, shift, caps),
						`mismatch vk=0x${vk.toString(16)} shift=${shift} caps=${caps}`,
					);
					checks++;
				}
			}
		}
		console.log(`[vkmap] translateVkToUsChar parity checks: ${checks}`);
	});
});

test('exhaustive parity: GetKeyNameText scan 0..255 (normal and extended)', async () => {
	resetVkmapWasmForTest();
	const bytes = readFileSync(wasmPath);
	await initVkmapWasmFromBytes(bytes);
	const ref = loadTsReference();

	withMockLocalStorage({ [VKMAP_WASM_FLAG]: '1' }, () => {
		let checks = 0;
		for (let scan = 0; scan <= 255; scan++) {
			for (const isExt of [false, true]) {
				assert.equal(
					wasmGetKeyName(scan, isExt),
					tsGetKeyName(ref, scan, isExt),
					`mismatch scan=0x${scan.toString(16)} isExt=${isExt}`,
				);
				checks++;
			}
		}
		console.log(`[vkmap] getKeyName parity checks: ${checks}`);
	});
});

test('benchmark: TS vs WASM ns/call for mapVirtualKeyUs and translateVkToUsChar', async () => {
	resetVkmapWasmForTest();
	const bytes = readFileSync(wasmPath);
	const ex = await initVkmapWasmFromBytes(bytes);
	const ref = loadTsReference();
	const iters = 200_000;

	let sink = 0;
	const t0 = performance.now();
	for (let i = 0; i < iters; i++) {
		sink ^= ref.mapVirtualKeyUs(0x41 + (i & 0x1f), i & 3);
	}
	const tsNs = ((performance.now() - t0) * 1e6) / iters;

	const t1 = performance.now();
	for (let i = 0; i < iters; i++) {
		sink ^= ex.vkmap_map_virtual_key_us(0x41 + (i & 0x1f), i & 3);
	}
	const wasmNs = ((performance.now() - t1) * 1e6) / iters;

	const t2 = performance.now();
	for (let i = 0; i < iters; i++) {
		const ch = ref.translateVkToUsChar(0x41 + (i & 0x19), (i & 1) !== 0, (i & 2) !== 0);
		sink ^= ch ? ch.charCodeAt(0) : 0;
	}
	const tsTransNs = ((performance.now() - t2) * 1e6) / iters;

	const t3 = performance.now();
	for (let i = 0; i < iters; i++) {
		const ch = ex.vkmap_translate_vk_to_us_char(0x41 + (i & 0x19), i & 1, (i >> 1) & 1);
		sink ^= ch > 0 ? ch : 0;
	}
	const wasmTransNs = ((performance.now() - t3) * 1e6) / iters;

	console.log(
		`[vkmap bench] mapVirtualKeyUs: TS=${tsNs.toFixed(1)}ns WASM=${wasmNs.toFixed(1)}ns speedup=${(tsNs / wasmNs).toFixed(2)}x | ` +
		`translateVkToUsChar: TS=${tsTransNs.toFixed(1)}ns WASM=${wasmTransNs.toFixed(1)}ns speedup=${(tsTransNs / wasmTransNs).toFixed(2)}x | sink=${sink}`,
	);
	assert.ok(wasmNs > 0);
});
