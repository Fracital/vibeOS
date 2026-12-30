import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

const CPU_PTR = 0x10000;
const MEM_PTR = 0x11000;
const INITIAL_PAGES = 256; // 16 MiB
const DEFAULT_RSP = 0x100000n;

function readWasmBytes(relPath) {
	return fs.readFileSync(path.join(wasmRoot, relPath));
}

function getSortedAbi(bytes) {
	const mod = new WebAssembly.Module(bytes);
	return {
		imports: WebAssembly.Module.imports(mod)
			.map((i) => `${i.module}.${i.name}:${i.kind}`)
			.sort(),
		exports: WebAssembly.Module.exports(mod)
			.map((e) => `${e.name}:${e.kind}`)
			.sort(),
	};
}

const EXPECTED_PE64_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback64:function',
	'env.vibe_hle_call64:function',
];
const EXPECTED_PE64_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch64:function',
	'vibe_exec64:function',
	'vibe_get_entry_va64:function',
];
const EXPECTED_PE32_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback:function',
	'env.vibe_hle_call:function',
];
const EXPECTED_PE32_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch:function',
	'vibe_exec:function',
	'vibe_get_entry_va:function',
];

test('win11/gdi32.wasm and win11/gdi32full.wasm expose exact 64-bit vibe-exe2c ABI', () => {
	for (const relPath of ['win11/gdi32.wasm', 'win11/gdi32full.wasm']) {
		const abi = getSortedAbi(readWasmBytes(relPath));
		assert.deepEqual(abi.imports, EXPECTED_PE64_IMPORTS, `${relPath} imports`);
		assert.deepEqual(abi.exports, EXPECTED_PE64_EXPORTS, `${relPath} exports`);
	}
});

test('win11/gdi32.wasm executes real vibe_exec64, vibe_dispatch64, HRT, fallback, and trap paths', async () => {
	const rt = new DecompiledWasmRuntime({ initialMemoryPages: INITIAL_PAGES, maxLogEntries: 2048 });
	const info = await rt.loadModule('win11/gdi32.wasm', readWasmBytes('win11/gdi32.wasm'));

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1800045c0n);
	assert.equal(info.entryVaHex, '0x00000001800045C0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasDispatch, true);

	// 1. Real entry function via vibe_exec64 returns cleanly with rax=1.
	rt.clearLogs();
	const entryRes = rt.execModule('win11/gdi32.wasm', {
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(entryRes.entryVa, 0x1800045c0n);
	assert.equal(entryRes.halted, 0);
	assert.equal(entryRes.cpu64.rax, 1n);
	assert.equal(entryRes.hleCallsDuringCall, 0);
	assert.equal(entryRes.fallbacksDuringCall, 0);

	// 2. Unmapped VA hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	rt.clearLogs();
	const unmappedRes = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180000000n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(unmappedRes.halted, 2);
	assert.equal(unmappedRes.cpu64.rip, 0x180000000n);
	assert.deepEqual(
		rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180000000', halted: 2 }]
	);

	// 3. Real lifted functions invoke vibe_hle_call64 with exact thunk IDs and caller RIPs.
	rt.clearLogs();
	const hleRes1 = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180001580n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes1.halted, 0);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 152, callerVaHex: '0x000000018000166D' }]
	);

	rt.clearLogs();
	const hleRes2 = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180005c80n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes2.halted, 0);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 142, callerVaHex: '0x0000000180005C86' }]
	);

	// 4. Real lifted functions hit vibe_fallback64 sites with halted=3.
	rt.clearLogs();
	const fbRes1 = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180001ae0n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(fbRes1.halted, 3);
	assert.deepEqual(
		rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180001B34', halted: 3 }]
	);

	rt.clearLogs();
	const fbRes2 = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180005360n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(fbRes2.halted, 3);
	assert.deepEqual(
		rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x000000018000536A', halted: 3 }]
	);

	// 5. Real lifted function 0x180001010 calls vibe_hle_call64(18, 118) and returns cleanly
	// with -DVIBE_CHECKED_MEM (halted=4, zero WebAssembly.RuntimeError OOB traps).
	rt.clearLogs();
	const res1010 = rt.execModule('win11/gdi32.wasm', {
		entryVa: 0x180001010n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(res1010.halted, 4);
	assert.ok(rt.getFallbackLog().some((f) => f.halted === 4));
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[
			{ thunkId: 18, callerVaHex: '0x0000000180002E6F' },
			{ thunkId: 118, callerVaHex: '0x000000018000CE21' },
		]
	);
});

test('win11/gdi32full.wasm executes real vibe_dispatch64, HRT, fallback, and records entry trap', async () => {
	const rt = new DecompiledWasmRuntime({ initialMemoryPages: INITIAL_PAGES, maxLogEntries: 2048 });
	const info = await rt.loadModule('win11/gdi32full.wasm', readWasmBytes('win11/gdi32full.wasm'));

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x180021580n);
	assert.equal(info.entryVaHex, '0x0000000180021580');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasDispatch, true);

	// 1. Entry VA 0x180021580 traps on unchecked memory access at wasm-function[369]:0xc5cf7.
	rt.clearLogs();
	assert.throws(
		() =>
			rt.execModule('win11/gdi32full.wasm', {
				cpuPtr: CPU_PTR,
				memPtr: MEM_PTR,
				cpu64: { rsp: DEFAULT_RSP },
			}),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[369\]:0xc5cf7/);
			return true;
		}
	);

	// 2. Unmapped VA hits default arm of vibe_dispatch64 -> halted=2.
	rt.clearLogs();
	const unmappedRes = rt.execModule('win11/gdi32full.wasm', {
		entryVa: 0x180000000n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(unmappedRes.halted, 2);
	assert.deepEqual(
		rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180000000', halted: 2 }]
	);

	// 3. Real clean lifted functions return concrete values with halted=0.
	for (const [va, expectedRax] of [
		[0x18000c0b0n, 0x80070057n],
		[0x180005930n, 1n],
		[0x1800179e0n, 0x301n],
	]) {
		rt.clearLogs();
		const res = rt.execModule('win11/gdi32full.wasm', {
			entryVa: va,
			cpuPtr: CPU_PTR,
			memPtr: MEM_PTR,
			cpu64: { rsp: DEFAULT_RSP },
		});
		assert.equal(res.halted, 0);
		assert.equal(res.cpu64.rax, expectedRax);
		assert.equal(res.hleCallsDuringCall, 0);
		assert.equal(res.fallbacksDuringCall, 0);
	}

	// 4. Real lifted functions invoke vibe_hle_call64.
	rt.clearLogs();
	const hleRes1 = rt.execModule('win11/gdi32full.wasm', {
		entryVa: 0x18000c768n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes1.halted, 0);
	assert.equal(hleRes1.cpu64.rax, 1n);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 276, callerVaHex: '0x000000018000C7E3' }]
	);

	rt.clearLogs();
	const hleRes2 = rt.execModule('win11/gdi32full.wasm', {
		entryVa: 0x18001f090n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes2.halted, 0);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 474, callerVaHex: '0x000000018001F097' }]
	);

	// 5. Real lifted functions hit vibe_fallback64 sites with halted=3.
	for (const [va, expectedFb] of [
		[0x180002838n, '0x0000000180002851'],
		[0x1800079d0n, '0x0000000180007A21'],
		[0x180012ba0n, '0x0000000180012D1D'],
	]) {
		rt.clearLogs();
		const fbRes = rt.execModule('win11/gdi32full.wasm', {
			entryVa: va,
			cpuPtr: CPU_PTR,
			memPtr: MEM_PTR,
			cpu64: { rsp: DEFAULT_RSP },
		});
		assert.equal(fbRes.halted, 3);
		assert.deepEqual(
			rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
			[{ vaHex: expectedFb, halted: 3 }]
		);
	}
});

test('win10/win81/win7/vista gdi32*.wasm ABIs and entry VAs match expected signatures', async () => {
	const cases = [
		['win10/gdi32.wasm', 'pe32', 0x4d505bc0n],
		['win10/gdi32full.wasm', 'pe32', 0x100c0590n],
		['win81/gdi32.wasm', 'pe64', 0x1800124f0n],
		['win7/gdi32.wasm', 'pe32', 0x77b7ec49n],
		['vista/gdi32.wasm', 'pe32', 0x77b78d50n],
	];

	const rt = new DecompiledWasmRuntime({ initialMemoryPages: INITIAL_PAGES });
	for (const [relPath, expectedAbi, expectedEntry] of cases) {
		const bytes = readWasmBytes(relPath);
		const abi = getSortedAbi(bytes);
		assert.deepEqual(
			abi.imports,
			expectedAbi === 'pe64' ? EXPECTED_PE64_IMPORTS : EXPECTED_PE32_IMPORTS,
			`${relPath} imports`
		);
		assert.deepEqual(
			abi.exports,
			expectedAbi === 'pe64' ? EXPECTED_PE64_EXPORTS : EXPECTED_PE32_EXPORTS,
			`${relPath} exports`
		);
		const info = await rt.loadModule(relPath, bytes);
		assert.equal(info.abi, expectedAbi, `${relPath} abi`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entryVa`);
	}
});
