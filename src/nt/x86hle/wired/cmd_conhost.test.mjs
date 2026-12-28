import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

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

test('win11 cmd.wasm, conhost.wasm, and powershell.wasm expose exact 64-bit vibe-exe2c ABI', () => {
	for (const relPath of ['win11/cmd.wasm', 'win11/conhost.wasm', 'win11/powershell.wasm']) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

		assert.deepEqual(imps, EXPECTED_PE64_IMPORTS, `${relPath} imports`);
		assert.deepEqual(exps, EXPECTED_PE64_EXPORTS, `${relPath} exports`);
	}
});

test('win11/cmd.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/cmd.wasm'));
	const info = await runtime.loadModule('win11/cmd.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x14001f8f0n);
	assert.equal(info.entryVaHex, '0x000000014001F8F0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/cmd.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x14001FB8C (func[191]) runs cleanly and invokes two vibe_hle_call64 thunks.
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/cmd.wasm', { entryVa: 0x14001fb8cn });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 2);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 104, callerVaHex: '0x000000014001FB9D' },
			{ thunkId: 105, callerVaHex: '0x000000014001FBB7' },
		]
	);

	// 3. Real lifted function 0x14000FD70 (func[113]) returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/cmd.wasm', { entryVa: 0x14000fd70n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 4. Real entry function via vibe_exec64 (0x14001F8F0) traps in wasm-function[189]:0x80e3c
	// on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/cmd.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[189\]:0x80e3c/);
			return true;
		}
	);
});

test('win11/conhost.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/conhost.wasm'));
	const info = await runtime.loadModule('win11/conhost.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x14001b970n);
	assert.equal(info.entryVaHex, '0x000000014001B970');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/conhost.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x140003B6C invokes vibe_hle_call64(thunkId=203).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/conhost.wasm', { entryVa: 0x140003b6cn });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 203, callerVaHex: '0x0000000140003B83' }]
	);

	// 3. Real lifted function 0x140004F20 invokes vibe_hle_call64(thunkId=267).
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/conhost.wasm', { entryVa: 0x140004f20n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 267, callerVaHex: '0x0000000140004F5E' }]
	);

	// 4. Real lifted function 0x1400045F4 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/conhost.wasm', { entryVa: 0x1400045f4n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x00000001400045FE', halted: 3 }]
	);

	// 5. Real lifted function 0x140002BD0 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/conhost.wasm', { entryVa: 0x140002bd0n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 6. Real entry function via vibe_exec64 (0x14001B970) traps in fn64_000000014001C39C
	// (wasm-function[178]:0x2d471) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/conhost.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[178\]:0x2d471/);
			return true;
		}
	);
});

test('win11/powershell.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/powershell.wasm'));
	const info = await runtime.loadModule('win11/powershell.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x140004950n);
	assert.equal(info.entryVaHex, '0x0000000140004950');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/powershell.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x1400010F0 invokes vibe_hle_call64(thunkId=111).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/powershell.wasm', { entryVa: 0x1400010f0n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 111, callerVaHex: '0x00000001400018D7' }]
	);

	// 3. Real lifted function 0x140004300 invokes vibe_hle_call64(thunkId=43).
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/powershell.wasm', { entryVa: 0x140004300n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 43, callerVaHex: '0x000000014000434B' }]
	);

	// 4. Real lifted function 0x140004400 invokes vibe_hle_call64(thunkId=35).
	runtime.clearLogs();
	const hleRes3 = runtime.execModule('win11/powershell.wasm', { entryVa: 0x140004400n });
	assert.equal(hleRes3.halted, 0);
	assert.equal(hleRes3.fallbacksDuringCall, 0);
	assert.equal(hleRes3.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 35, callerVaHex: '0x000000014000442E' }]
	);

	// 5. Real lifted function 0x140005A00 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/powershell.wasm', { entryVa: 0x140005a00n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000140005A13', halted: 3 }]
	);

	// 6. Real lifted function 0x140002050 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/powershell.wasm', { entryVa: 0x140002050n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 7. Real entry function via vibe_exec64 (0x140004950) traps in fn64_0000000140005134
	// (wasm-function[33]:0x182f8) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/powershell.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[33\]:0x182f8/);
			return true;
		}
	);
});

test('win10/win81/win7/vista cmd.wasm and conhost.wasm ABIs match expected signatures', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const expected = [
		['win10/cmd.wasm', 'pe32', 0x00416fb0n],
		['win10/conhost.wasm', 'pe32', 0x004243a0n],
		['win81/cmd.wasm', 'pe64', 0x140006e20n],
		['win81/conhost.wasm', 'pe64', 0x140009040n],
		['win7/cmd.wasm', 'pe32', 0x4ad060dcn],
		['win7/conhost.wasm', 'pe32', 0x01007b27n],
		['vista/cmd.wasm', 'pe32', 0x4ad09797n],
	];

	for (const [relPath, expectedAbi, expectedEntry] of expected) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();
		assert.deepEqual(
			imps,
			expectedAbi === 'pe64' ? EXPECTED_PE64_IMPORTS : EXPECTED_PE32_IMPORTS,
			`${relPath} imports`
		);
		assert.deepEqual(
			exps,
			expectedAbi === 'pe64' ? EXPECTED_PE64_EXPORTS : EXPECTED_PE32_EXPORTS,
			`${relPath} exports`
		);

		const info = await runtime.loadModule(relPath, bytes);
		assert.equal(info.abi, expectedAbi, `${relPath} ABI`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entry VA`);
		assert.equal(info.usesSharedMemory, true, `${relPath} shared memory`);
		assert.equal(info.hasDispatch, true, `${relPath} dispatch`);
		assert.equal(info.hasExec, true, `${relPath} exec`);
	}
});
