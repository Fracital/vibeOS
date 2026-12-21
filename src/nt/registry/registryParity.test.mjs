// Parity and benchmark suite comparing public/vibedos-wasm/vibe-registry.wasm
// against the reference TypeScript implementation in src/nt/registry.ts.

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
	NtRegistry,
	formatRegValue: tsFormatRegValue,
	normalizeRegistryPath: tsNormalizeRegistryPath,
} = await import('../registry.ts');
const { RegValueType } = await import('../types.ts');
const {
	REGISTRY_WASM_FLAG,
	RegistryWasmCodec,
	isRegistryWasmEnabled,
	loadRegistryWasmFromBytes,
} = await import('./wasmRegistryLoader.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const wasmPath = resolve(repoRoot, 'public/vibedos-wasm/vibe-registry.wasm');

async function loadWasm() {
	assert.ok(existsSync(wasmPath), `Missing built module: ${wasmPath}`);
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const inst = await WebAssembly.instantiate(mod, {});
	return { x: inst.exports, bytes };
}

test('vibe-registry.wasm has zero imports, valid version, and default-OFF flag', async () => {
	assert.equal(REGISTRY_WASM_FLAG, 'vibebox.registryWasm');
	assert.equal(isRegistryWasmEnabled(), false);

	const { x, bytes } = await loadWasm();
	const mod = await WebAssembly.compile(bytes);
	assert.deepEqual(WebAssembly.Module.imports(mod), []);
	assert.equal(x.reg_get_version(), 1);
	const br = brotliCompressSync(bytes);
	console.log(`size: raw=${bytes.byteLength} bytes, brotli=${br.byteLength} bytes`);
});

test('normalizeRegistryPath matches src/nt/registry.ts for aliases, NT paths, and edge cases', async () => {
	const { bytes } = await loadWasm();
	const codec = new RegistryWasmCodec(await loadRegistryWasmFromBytes(bytes));

	const paths = [
		'',
		'   ',
		'\\\\\\',
		'HKLM',
		'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion',
		'HKEY_LOCAL_MACHINE/System/CurrentControlSet\\Control',
		'  \\Registry\\Machine\\Software\\LiberNT\\Unkernel\\  ',
		'\\registry\\user/Environment',
		'HKEY_CURRENT_USER\\Software\\Wine',
		'HKCR\\.txt',
		'HKEY_CLASSES_ROOT\\txtfile\\shell\\open\\command',
		'HKU\\.DEFAULT',
		'HKEY_USERS\\S-1-5-18',
		'UNKNOWN\\Foo\\Bar',
		'\\Registry\\Machine',
		'\\Registry\\User\\',
		'HKLM\\\\Double\\\\Slash',
	];

	for (const p of paths) {
		assert.deepEqual(codec.normalizeRegistryPath(p), tsNormalizeRegistryPath(p), `mismatch for: ${JSON.stringify(p)}`);
	}
});

test('formatRegValue and parseRegValueLiteral roundtrip all 7 RegValueTypes identically to TS', async () => {
	const { bytes } = await loadWasm();
	const codec = new RegistryWasmCodec(await loadRegistryWasmFromBytes(bytes));

	const values = [
		{ type: RegValueType.REG_SZ, data: '' },
		{ type: RegValueType.REG_SZ, data: 'C:\\Windows\\"quoted"\r\nline2' },
		{ type: RegValueType.REG_EXPAND_SZ, data: '%USERPROFILE%\\AppData\\Local\\Temp' },
		{ type: RegValueType.REG_EXPAND_SZ, data: '' },
		{ type: RegValueType.REG_DWORD, data: 0 },
		{ type: RegValueType.REG_DWORD, data: 0xdeadbeef },
		{ type: RegValueType.REG_QWORD, data: 0n },
		{ type: RegValueType.REG_QWORD, data: 0x0123456789abcdefn },
		{ type: RegValueType.REG_BINARY, data: new Uint8Array([]) },
		{ type: RegValueType.REG_BINARY, data: new Uint8Array([0x00, 0x0f, 0xa0, 0xff]) },
		{ type: RegValueType.REG_MULTI_SZ, data: [] },
		{ type: RegValueType.REG_MULTI_SZ, data: ['alpha', 'beta\\gamma', 'delta'] },
		{ type: RegValueType.REG_NONE, data: new Uint8Array([1, 2, 3]) },
	];

	for (const v of values) {
		const tsLit = tsFormatRegValue(v);
		const wasmLit = codec.formatRegValue(v);
		assert.equal(wasmLit, tsLit, `formatRegValue mismatch for type ${v.type}`);

		// Roundtrip via parseRegValueLiteral and compare with NtRegistry.importRegText
		const parsed = codec.parseRegValueLiteral(wasmLit);
		const reg = new NtRegistry();
		const count = reg.importRegText(`Windows Registry Editor Version 5.00\n\n[HKCU\\Test]\n"V"=${tsLit}\n`);
		assert.equal(count, 1);
		const tsParsed = reg.queryValue('HKCU\\Test', 'V');
		assert.deepEqual(parsed, tsParsed, `parseRegValueLiteral mismatch for ${wasmLit}`);
	}

	// Edge cases: invalid literal & malformed dword
	assert.equal(codec.parseRegValueLiteral('bogus:1234'), null);
	assert.deepEqual(codec.parseRegValueLiteral('dword:xyz'), { type: RegValueType.REG_DWORD, data: 0 });
	assert.deepEqual(codec.parseRegValueLiteral('dword:0x1a'), { type: RegValueType.REG_DWORD, data: 0x1a });
	assert.deepEqual(codec.hexCsvToBytes(' de, ad, , 0xbe, zz, ff '), new Uint8Array([0xde, 0xad, 0xbe, 0x00, 0xff]));
});

test('benchmark: TS normalizeRegistryPath & formatRegValue vs WASM batches', async () => {
	const { x } = await loadWasm();
	const samplePath = '\\Registry\\Machine\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon';
	const ptr = x.reg_in_u16_ptr() >>> 0;
	const u16 = new Uint16Array(x.memory.buffer, ptr, samplePath.length);
	for (let i = 0; i < samplePath.length; i++) u16[i] = samplePath.charCodeAt(i);

	const iters = 50000;
	for (let i = 0; i < 1000; i++) tsNormalizeRegistryPath(samplePath);
	x.reg_bench_normalize_batch(samplePath.length, 1000);

	const t0 = performance.now();
	for (let i = 0; i < iters; i++) tsNormalizeRegistryPath(samplePath);
	const tsNormNs = ((performance.now() - t0) * 1e6) / iters;

	const t1 = performance.now();
	const ok = x.reg_bench_normalize_batch(samplePath.length, iters);
	const wasmNormNs = ((performance.now() - t1) * 1e6) / iters;
	assert.equal(ok, iters);

	console.log(
		`bench normalizeRegistryPath (${iters}x): ts=${tsNormNs.toFixed(1)} ns/call, wasm=${wasmNormNs.toFixed(1)} ns/call, speedup=${(tsNormNs / wasmNormNs).toFixed(2)}x`,
	);

	const sampleVal = { type: RegValueType.REG_DWORD, data: 0x1234abcd };
	for (let i = 0; i < 1000; i++) tsFormatRegValue(sampleVal);
	x.reg_bench_format_batch(RegValueType.REG_DWORD, 0, sampleVal.data, 1000);

	const t2 = performance.now();
	for (let i = 0; i < iters; i++) tsFormatRegValue(sampleVal);
	const tsFmtNs = ((performance.now() - t2) * 1e6) / iters;

	const t3 = performance.now();
	const totalLen = x.reg_bench_format_batch(RegValueType.REG_DWORD, 0, sampleVal.data, iters);
	const wasmFmtNs = ((performance.now() - t3) * 1e6) / iters;
	assert.equal(totalLen, iters * 'dword:1234abcd'.length);

	console.log(
		`bench formatRegValue DWORD (${iters}x): ts=${tsFmtNs.toFixed(1)} ns/call, wasm=${wasmFmtNs.toFixed(1)} ns/call, speedup=${(tsFmtNs / wasmFmtNs).toFixed(2)}x`,
	);
});
