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

test('win11 dwm.wasm, dwmcore.wasm, and dwmapi.wasm expose exact 64-bit vibe-exe2c ABI', () => {
	for (const relPath of ['win11/dwm.wasm', 'win11/dwmcore.wasm', 'win11/dwmapi.wasm']) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

		assert.deepEqual(imps, EXPECTED_PE64_IMPORTS, `${relPath} imports`);
		assert.deepEqual(exps, EXPECTED_PE64_EXPORTS, `${relPath} exports`);
	}
});

test('win11/dwm.wasm runs through DecompiledWasmRuntime with real dispatch64, HRT, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/dwm.wasm'));
	const info = await runtime.loadModule('win11/dwm.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1400055d0n);
	assert.equal(info.entryVaHex, '0x00000001400055D0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/dwm.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x1400027AC runs cleanly and invokes vibe_hle_call64(thunkId=73).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/dwm.wasm', { entryVa: 0x1400027acn });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 73, callerVaHex: '0x00000001400027DD' }]
	);

	// 3. Real lifted function 0x140004148 runs cleanly and invokes vibe_hle_call64(thunkId=49).
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/dwm.wasm', { entryVa: 0x140004148n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 49, callerVaHex: '0x0000000140004160' }]
	);

	// 4. Real lifted function 0x140003790 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/dwm.wasm', { entryVa: 0x140003790n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x000000014000379A', halted: 3 }]
	);

	// 5. Real lifted function 0x140002768 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/dwm.wasm', { entryVa: 0x140002768n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 6. Real entry function via vibe_exec64 (0x1400055D0) traps in func[60] at offset 0x1363a
	// on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/dwm.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[60\]:0x1363a/);
			return true;
		}
	);
});

test('win11/dwmcore.wasm runs through DecompiledWasmRuntime with real dispatch64, HRT, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/dwmcore.wasm'));
	const info = await runtime.loadModule('win11/dwmcore.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1800fe020n);
	assert.equal(info.entryVaHex, '0x00000001800FE020');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/dwmcore.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x18002CFF8 runs cleanly and invokes vibe_hle_call64(thunkId=89, 190).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/dwmcore.wasm', { entryVa: 0x18002cff8n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 2);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 89, callerVaHex: '0x000000018002D042' },
			{ thunkId: 190, callerVaHex: '0x000000018002D06F' },
		]
	);

	// 3. Real lifted function 0x18010FC5C hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/dwmcore.wasm', { entryVa: 0x18010fc5cn });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x000000018010FC6F', halted: 3 }]
	);

	// 4. Real lifted function 0x180026574 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/dwmcore.wasm', { entryVa: 0x180026574n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 5. Real entry function via vibe_exec64 (0x1800FE020) traps in func[89] at offset 0x15203
	// on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/dwmcore.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[89\]:0x15203/);
			return true;
		}
	);
});

test('win11/dwmapi.wasm runs through DecompiledWasmRuntime with real dispatch64, HRT, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/dwmapi.wasm'));
	const info = await runtime.loadModule('win11/dwmapi.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x180002880n);
	assert.equal(info.entryVaHex, '0x0000000180002880');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/dwmapi.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x180001780 runs cleanly and invokes vibe_hle_call64(thunkId=99, 156).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/dwmapi.wasm', { entryVa: 0x180001780n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 2);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 99, callerVaHex: '0x0000000180001799' },
			{ thunkId: 156, callerVaHex: '0x00000001800017B5' },
		]
	);

	// 3. Real lifted function 0x1800043D0 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/dwmapi.wasm', { entryVa: 0x1800043d0n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x00000001800043D9', halted: 3 }]
	);

	// 4. Real lifted function 0x180010C70 invokes HRT calls (128, 99), hits fallback 0x180010A19 (halted=3), then traps OOB.
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/dwmapi.wasm', { entryVa: 0x180010c70n }),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[30\]:0xb4cf/);
			return true;
		}
	);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 128, callerVaHex: '0x0000000180010C9F' },
			{ thunkId: 99, callerVaHex: '0x0000000180010A0B' },
		]
	);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180010A19', halted: 3 }]
	);

	// 5. Real entry function via vibe_exec64 (0x180002880) traps in func[52] at offset 0x15225
	// on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/dwmapi.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[52\]:0x15225/);
			return true;
		}
	);
});

test('win10/win81/win7/vista dwm*.wasm ABIs match expected 64-bit/32-bit signatures', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const expected = [
		['win10/dwm.wasm', 'pe32', 0x00403a90n],
		['win10/dwmcore.wasm', 'pe32', 0x10164f10n],
		['win10/dwmapi.wasm', 'pe32', 0x10005510n],
		['win81/dwm.wasm', 'pe64', 0x140006120n],
		['win81/dwmcore.wasm', 'pe64', 0x180098330n],
		['win81/dwmapi.wasm', 'pe64', 0x180001100n],
		['win7/dwm.wasm', 'pe32', 0x0100542dn],
		['win7/dwmcore.wasm', 'pe32', 0x2d44c2b1n],
		['win7/dwmapi.wasm', 'pe32', 0x40e51d3fn],
		['vista/dwm.wasm', 'pe32', 0x01005455n],
		['vista/dwmapi.wasm', 'pe32', 0x4a3f1cbdn],
	];

	for (const [relPath, expectedAbi, expectedEntry] of expected) {
		const info = await runtime.loadModule(relPath, fs.readFileSync(path.join(wasmRoot, relPath)));
		assert.equal(info.abi, expectedAbi, `${relPath} ABI`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entry VA`);
		assert.equal(info.usesSharedMemory, true, `${relPath} shared memory`);
		assert.equal(info.hasDispatch, true, `${relPath} dispatch`);
		assert.equal(info.hasExec, true, `${relPath} exec`);
	}
});
