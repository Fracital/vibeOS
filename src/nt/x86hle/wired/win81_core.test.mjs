import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

const CPU_PTR = 0x11000;
const MEM_PTR = 0x12000;
const UNMAPPED_VA = 0x140000000n;

const STANDARD_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback64:function',
	'env.vibe_hle_call64:function',
];
const NTDLL_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback64:function',
];
const EXPECTED_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch64:function',
	'vibe_exec64:function',
	'vibe_get_entry_va64:function',
];

const WIN81_CORE_MODULES = [
	{
		rel: 'win81/ntoskrnl.wasm',
		byteLength: 18202914,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x0000000140376010n,
		entryVaHex: '0x0000000140376010',
		entryBehavior: { kind: 'trap', match: /wasm-function\[3044\]:0x4fee6d/ },
		dataPrefixHex: '60000000000000002000000000000000e00000000000000060',
		cleanVa: 0x140023b48n,
		hleProbe: {
			entryVa: 0x14023a564n,
			expected: [{ thunkId: 144, callerVaHex: '0x000000014023A590', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x140002630n,
			expected: [{ vaHex: '0x0000000140002637', halted: 3 }],
		},
	},
	{
		rel: 'win81/ntdll.wasm',
		byteLength: 5069120,
		imports: NTDLL_IMPORTS,
		hasHleCallImport: false,
		entryVa: 0x0000000180000000n,
		entryVaHex: '0x0000000180000000',
		entryBehavior: {
			kind: 'return',
			halted: 2,
			hle: 0,
			fb: 1,
			rip: 0x180000000n,
			fallbacks: [{ vaHex: '0x0000000180000000', halted: 2 }],
		},
		dataPrefixHex: '10f109800100000030f109800100000050f109800100000070f1098001',
		cleanVa: 0x180014a90n,
		hleProbe: null,
		fallbackProbe: {
			entryVa: 0x180009550n,
			expected: [{ vaHex: '0x00000001800094E6', halted: 3 }],
		},
	},
	{
		rel: 'win81/kernelbase.wasm',
		byteLength: 4883996,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x00000001800026e0n,
		entryVaHex: '0x00000001800026E0',
		entryBehavior: { kind: 'trap', match: /wasm-function\[31\]:0xca05/ },
		dataPrefixHex: '07000f0000000000000000000000000000000000000000000d000f',
		cleanVa: 0x180001270n,
		hleProbe: {
			entryVa: 0x180001010n,
			expected: [{ thunkId: 74, callerVaHex: '0x000000018000101C', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x18000f158n,
			expected: [{ vaHex: '0x000000018000F15B', halted: 3 }],
		},
	},
	{
		rel: 'win81/kernel32.wasm',
		byteLength: 2633641,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x0000000180004dd0n,
		entryVaHex: '0x0000000180004DD0',
		entryBehavior: { kind: 'trap', match: /wasm-function\[27\]:0x8099/ },
		dataPrefixHex: '40000000200000008000000000010000004000000080',
		cleanVa: 0x1800010a0n,
		hleProbe: {
			entryVa: 0x180001060n,
			expected: [{ thunkId: 672, callerVaHex: '0x000000018000106F', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x1800084acn,
			expected: [{ vaHex: '0x00000001800084B8', halted: 3 }],
		},
	},
	{
		rel: 'win81/gdi32.wasm',
		byteLength: 3329189,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x00000001800124f0n,
		entryVaHex: '0x00000001800124F0',
		entryBehavior: {
			kind: 'return',
			halted: 0,
			hle: 0,
			fb: 0,
			rip: 0n,
			fallbacks: [],
		},
		dataPrefixHex: '05000000020000000300000009',
		cleanVa: 0x180002ff0n,
		hleProbe: {
			entryVa: 0x180012a90n,
			expected: [{ thunkId: 121, callerVaHex: '0x0000000180012AA7', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x1800021d0n,
			expected: [{ vaHex: '0x00000001800021B8', halted: 3 }],
		},
	},
	{
		rel: 'win81/dwm.wasm',
		byteLength: 175173,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x0000000140006120n,
		entryVaHex: '0x0000000140006120',
		entryBehavior: { kind: 'trap', match: /fn64_0000000140006120/ },
		dataPrefixHex: null,
		cleanVa: 0x140001de8n,
		hleProbe: {
			entryVa: 0x1400023e0n,
			expected: [
				{ thunkId: 64, callerVaHex: '0x000000014000241A', handled: false },
				{ thunkId: 72, callerVaHex: '0x0000000140002429', handled: false },
				{ thunkId: 283, callerVaHex: '0x0000000140002437', handled: false },
			],
		},
		fallbackProbe: {
			entryVa: 0x140003c98n,
			expected: [{ vaHex: '0x0000000140003C9E', halted: 3 }],
		},
	},
	{
		rel: 'win81/explorer.wasm',
		byteLength: 8540397,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x0000000140050cf0n,
		entryVaHex: '0x0000000140050CF0',
		entryBehavior: { kind: 'trap', match: /fn64_0000000140050AF0/ },
		dataPrefixHex: '60f020f020f1',
		cleanVa: 0x140001384n,
		hleProbe: {
			entryVa: 0x140001160n,
			expected: [
				{ thunkId: 348, callerVaHex: '0x0000000140001197', handled: false },
				{ thunkId: 568, callerVaHex: '0x00000001400A21AF', handled: false },
				{ thunkId: 555, callerVaHex: '0x00000001400A21CC', handled: false },
			],
		},
		fallbackProbe: {
			entryVa: 0x1400016d0n,
			expected: [{ vaHex: '0x00000001400016E0', halted: 3 }],
		},
	},
	{
		rel: 'win81/notepad.wasm',
		byteLength: 270702,
		imports: STANDARD_IMPORTS,
		hasHleCallImport: true,
		entryVa: 0x0000000140002bf0n,
		entryVaHex: '0x0000000140002BF0',
		entryBehavior: { kind: 'trap', match: /fn64_00000001400029F0/ },
		dataPrefixHex: null,
		cleanVa: 0x140001500n,
		hleProbe: {
			entryVa: 0x1400031a4n,
			expected: [{ thunkId: 54, callerVaHex: '0x00000001400031D9', handled: false }],
		},
		fallbackProbe: null,
	},
];

test('all 8 win81 core wasm modules expose exact pe64 vibe-exe2c ABI', () => {
	for (const spec of WIN81_CORE_MODULES) {
		const bytes = fs.readFileSync(path.join(wasmRoot, spec.rel));
		assert.equal(bytes.byteLength, spec.byteLength, spec.rel);

		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod)
			.map((i) => `${i.module}.${i.name}:${i.kind}`)
			.sort();
		const exps = WebAssembly.Module.exports(mod)
			.map((e) => `${e.name}:${e.kind}`)
			.sort();

		assert.deepEqual(imps, spec.imports, spec.rel);
		assert.deepEqual(exps, EXPECTED_EXPORTS, spec.rel);
	}
});

test('all 8 win81 core wasm modules execute real entry, unmapped, clean, HLE, and fallback paths in DecompiledWasmRuntime', async () => {
	for (const spec of WIN81_CORE_MODULES) {
		const bytes = fs.readFileSync(path.join(wasmRoot, spec.rel));
		const runtime = new DecompiledWasmRuntime({
			initialMemoryPages: 256,
			defaultCpuPtr: CPU_PTR,
			defaultMemPtr: MEM_PTR,
		});

		const info = await runtime.loadModule(spec.rel, bytes);
		assert.equal(info.abi, 'pe64', spec.rel);
		assert.equal(info.entryVa, spec.entryVa, spec.rel);
		assert.equal(info.entryVaHex, spec.entryVaHex, spec.rel);
		assert.equal(info.usesSharedMemory, true, spec.rel);
		assert.equal(info.memoryPages, 256, spec.rel);
		assert.equal(info.hasDispatch, true, spec.rel);
		assert.equal(info.hasExec, true, spec.rel);
		assert.equal(info.hasHleCallImport, spec.hasHleCallImport, spec.rel);
		assert.equal(info.hasFallbackImport, true, spec.rel);

		if (spec.dataPrefixHex !== null) {
			const dataBytes = Buffer.from(
				new Uint8Array(runtime.sharedMemory.buffer, 0x10000, spec.dataPrefixHex.length / 2)
			).toString('hex');
			assert.equal(dataBytes, spec.dataPrefixHex, `${spec.rel} data@0x10000`);
		}

		// 1. Default entry via vibe_exec64.
		runtime.clearLogs();
		if (spec.entryBehavior.kind === 'trap') {
			let entryErr = null;
			try {
				runtime.execModule(spec.rel);
			} catch (err) {
				entryErr = err;
			}
			assert.ok(entryErr instanceof WebAssembly.RuntimeError, spec.rel);
			assert.match(entryErr.message, /memory access out of bounds/, spec.rel);
			assert.match(entryErr.stack ?? '', spec.entryBehavior.match, spec.rel);
		} else {
			const res = runtime.execModule(spec.rel);
			assert.equal(res.halted, spec.entryBehavior.halted, spec.rel);
			assert.equal(res.hleCallsDuringCall, spec.entryBehavior.hle, spec.rel);
			assert.equal(res.fallbacksDuringCall, spec.entryBehavior.fb, spec.rel);
			assert.equal(res.cpu64?.rip, spec.entryBehavior.rip, spec.rel);
			assert.deepEqual(
				runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
				spec.entryBehavior.fallbacks,
				spec.rel
			);
		}

		// 2. Unmapped VA hits vibe_dispatch64 default arm -> halted=2, vibe_fallback64(0x140000000).
		runtime.clearLogs();
		const unmapped = runtime.execModule(spec.rel, { entryVa: UNMAPPED_VA });
		assert.equal(unmapped.halted, 2, spec.rel);
		assert.equal(unmapped.cpu64?.rip, UNMAPPED_VA, spec.rel);
		assert.equal(runtime.getHleCallLog().length, 0, spec.rel);
		assert.deepEqual(
			runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
			[{ vaHex: '0x0000000140000000', halted: 2 }],
			spec.rel
		);

		// 3. Real clean-returning lifted function exits with halted=0, no HLE, no fallback.
		runtime.clearLogs();
		const clean = runtime.execModule(spec.rel, { entryVa: spec.cleanVa });
		assert.equal(clean.halted, 0, spec.rel);
		assert.equal(clean.hleCallsDuringCall, 0, spec.rel);
		assert.equal(clean.fallbacksDuringCall, 0, spec.rel);

		// 4. Real HLE-calling lifted function records exact thunk IDs and caller VAs.
		if (spec.hleProbe) {
			runtime.clearLogs();
			const hleRes = runtime.execModule(spec.rel, { entryVa: spec.hleProbe.entryVa });
			assert.equal(hleRes.halted, 0, spec.rel);
			assert.equal(hleRes.fallbacksDuringCall, 0, spec.rel);
			assert.deepEqual(
				runtime.getHleCallLog().map((h) => ({
					thunkId: h.thunkId,
					callerVaHex: h.callerVaHex,
					handled: h.handled,
				})),
				spec.hleProbe.expected,
				spec.rel
			);
		}

		// 5. Real unlifted call site invokes vibe_fallback64 with halted=3.
		if (spec.fallbackProbe) {
			runtime.clearLogs();
			const fbRes = runtime.execModule(spec.rel, { entryVa: spec.fallbackProbe.entryVa });
			assert.equal(fbRes.halted, 3, spec.rel);
			assert.deepEqual(
				runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
				spec.fallbackProbe.expected,
				spec.rel
			);
		}
	}
});
