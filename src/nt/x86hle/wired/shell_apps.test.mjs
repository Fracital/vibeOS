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

const EXPECTED_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback64:function',
	'env.vibe_hle_call64:function',
];
const EXPECTED_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch64:function',
	'vibe_exec64:function',
	'vibe_get_entry_va64:function',
];

const SHELL_APP_MODULES = [
	{
		rel: 'win11/ShellExperienceHost.wasm',
		byteLength: 27360,
		entryVa: 0x000000014001fa90n,
		entryVaHex: '0x000000014001FA90',
		entryTrapMatch: /wasm-function\[19\]:0x4c43/,
		cleanVa: 0x14001ffe8n,
		hleProbe: {
			entryVa: 0x14001f020n,
			expected: [{ thunkId: 132, callerVaHex: '0x000000014001F025', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x14001fd6cn,
			expected: [{ vaHex: '0x000000014001FD7F', halted: 3 }],
		},
	},
	{
		rel: 'win11/StartMenuExperienceHost.wasm',
		byteLength: 8192703,
		entryVa: 0x0000000140013e70n,
		entryVaHex: '0x0000000140013E70',
		entryTrapMatch: /wasm-function\[493\]:0xa54a2/,
		cleanVa: 0x1400143a8n,
		hleProbe: {
			entryVa: 0x140013410n,
			expected: [{ thunkId: 120, callerVaHex: '0x0000000140013415', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x14001410cn,
			expected: [{ vaHex: '0x000000014001411F', halted: 3 }],
		},
	},
	{
		rel: 'win11/taskmgr.wasm',
		byteLength: 4240692,
		entryVa: 0x00000001400744a0n,
		entryVaHex: '0x00000001400744A0',
		checkedMem: true,
		expectedHalted: 1,
		cleanVa: 0x140024c7cn,
		hleProbe: {
			entryVa: 0x14000cf28n,
			expected: [{ thunkId: 476, callerVaHex: '0x000000014000CF54', handled: false }],
		},
		fallbackProbe: {
			entryVa: 0x140030a90n,
			expected: [{ vaHex: '0x0000000140030B42', halted: 3 }],
		},
	},
	{
		rel: 'win11/regedit.wasm',
		byteLength: 334351,
		entryVa: 0x0000000140001260n,
		entryVaHex: '0x0000000140001260',
		entryTrapMatch: /wasm-function\[3\]:0x352/,
		cleanVa: 0x140001ad0n,
		hleProbe: {
			entryVa: 0x140012344n,
			expected: [
				{ thunkId: 118, callerVaHex: '0x00000001400123C6', handled: false },
				{ thunkId: 192, callerVaHex: '0x0000000140012428', handled: false },
				{ thunkId: 192, callerVaHex: '0x000000014001243C', handled: false },
			],
		},
		fallbackProbe: {
			entryVa: 0x14000dbdcn,
			expected: [{ vaHex: '0x000000014000DBE1', halted: 3 }],
		},
	},
	{
		rel: 'win11/control.wasm',
		byteLength: 24333,
		entryVa: 0x0000000140001710n,
		entryVaHex: '0x0000000140001710',
		entryTrapMatch: /wasm-function\[18\]:0x2b1f/,
		cleanVa: 0x14000280cn,
		hleProbe: {
			entryVa: 0x140001cf4n,
			expected: [
				{ thunkId: 39, callerVaHex: '0x0000000140001D05', handled: false },
				{ thunkId: 38, callerVaHex: '0x0000000140001D0E', handled: false },
				{ thunkId: 43, callerVaHex: '0x0000000140001D14', handled: false },
				{ thunkId: 42, callerVaHex: '0x0000000140001D28', handled: false },
			],
		},
		fallbackProbe: {
			entryVa: 0x140001010n,
			expected: [{ vaHex: '0x0000000140001060', halted: 3 }],
		},
	},
	{
		rel: 'win11/mspaint.wasm',
		byteLength: 4492054,
		entryVa: 0x00000001400b3bb0n,
		entryVaHex: '0x00000001400B3BB0',
		entryTrapMatch: /wasm-function\[3080\]:0x361afb/,
		cleanVa: 0x140020070n,
		hleProbe: {
			entryVa: 0x1400b4934n,
			expected: [
				{ thunkId: 1087, callerVaHex: '0x00000001400B494B', handled: false },
				{ thunkId: 800, callerVaHex: '0x00000001400B4956', handled: false },
			],
		},
		fallbackProbe: {
			entryVa: 0x1400b44b0n,
			expected: [{ vaHex: '0x00000001400B44C3', halted: 3 }],
		},
	},
	{
		rel: 'win11/wordpad.wasm',
		byteLength: 3895882,
		entryVa: 0x000000014000b550n,
		entryVaHex: '0x000000014000B550',
		entryTrapMatch: /wasm-function\[556\]:0x3f949/,
		cleanVa: 0x14000bce0n,
		hleProbe: {
			entryVa: 0x14000c1d8n,
			expected: [{ thunkId: 305, callerVaHex: '0x000000014000C1DD', handled: false }],
		},
		fallbackProbe: null,
	},
];

test('all 7 win11 shell app wasm modules expose exact pe64 vibe-exe2c ABI', () => {
	for (const spec of SHELL_APP_MODULES) {
		const bytes = fs.readFileSync(path.join(wasmRoot, spec.rel));
		assert.equal(bytes.byteLength, spec.byteLength, spec.rel);

		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod)
			.map((i) => `${i.module}.${i.name}:${i.kind}`)
			.sort();
		const exps = WebAssembly.Module.exports(mod)
			.map((e) => `${e.name}:${e.kind}`)
			.sort();

		assert.deepEqual(imps, EXPECTED_IMPORTS, spec.rel);
		assert.deepEqual(exps, EXPECTED_EXPORTS, spec.rel);
	}
});

test('all 7 win11 shell app wasm modules execute real entry, unmapped, clean, HRT, and fallback paths in DecompiledWasmRuntime', async () => {
	for (const spec of SHELL_APP_MODULES) {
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
		assert.equal(info.hasHleCallImport, true, spec.rel);
		assert.equal(info.hasFallbackImport, true, spec.rel);

		// taskmgr.wasm rebuilt with --split-funcs 64 leaves 0x10000 zeroed.
		if (spec.rel === 'win11/taskmgr.wasm') {
			const data = new Uint8Array(runtime.sharedMemory.buffer, 0x10000, 18);
			assert.equal(Buffer.from(data).toString('hex'), '00'.repeat(18));
		}

		// 1. Default entry via vibe_exec64: rebuilt modules with -DVIBE_CHECKED_MEM exit
		// cleanly with zero WebAssembly.RuntimeError OOB traps; older modules still trap.
		runtime.clearLogs();
		if (spec.checkedMem) {
			const entryRes = runtime.execModule(spec.rel);
			assert.equal(entryRes.halted, spec.expectedHalted, spec.rel);
			assert.ok(runtime.getFallbackLog().some((f) => f.halted === 4), spec.rel);
		} else {
			let entryErr = null;
			try {
				runtime.execModule(spec.rel);
			} catch (err) {
				entryErr = err;
			}
			assert.ok(entryErr instanceof WebAssembly.RuntimeError, spec.rel);
			assert.match(entryErr.message, /memory access out of bounds/, spec.rel);
			assert.match(entryErr.stack ?? '', spec.entryTrapMatch, spec.rel);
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

		// 3. Real clean-returning lifted function exits with halted=0, no HRT, no fallback.
		runtime.clearLogs();
		const clean = runtime.execModule(spec.rel, { entryVa: spec.cleanVa });
		assert.equal(clean.halted, 0, spec.rel);
		assert.equal(clean.hleCallsDuringCall, 0, spec.rel);
		assert.equal(clean.fallbacksDuringCall, 0, spec.rel);

		// 4. Real HRT-calling lifted function records exact thunk IDs and caller VAs.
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
