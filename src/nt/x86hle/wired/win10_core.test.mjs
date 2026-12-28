import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

const EXPECTED_PE32_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback:function',
	'env.vibe_hle_call:function',
];

const EXPECTED_PE32_NTDLL_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback:function',
];

const EXPECTED_PE32_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch:function',
	'vibe_exec:function',
	'vibe_get_entry_va:function',
];

test('win10 core WASM modules expose exact 32-bit vibe-exe2c ABI', () => {
	const specs = [
		['win10/ntdll.wasm', EXPECTED_PE32_NTDLL_IMPORTS],
		['win10/kernel32.wasm', EXPECTED_PE32_IMPORTS],
		['win10/gdi32.wasm', EXPECTED_PE32_IMPORTS],
		['win10/explorer.wasm', EXPECTED_PE32_IMPORTS],
		['win10/notepad.wasm', EXPECTED_PE32_IMPORTS],
		['win10/calc.wasm', EXPECTED_PE32_IMPORTS],
	];

	for (const [relPath, expectedImports] of specs) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

		assert.deepEqual(imps, expectedImports, `${relPath} imports`);
		assert.deepEqual(exps, EXPECTED_PE32_EXPORTS, `${relPath} exports`);
	}
});

test('win10/ntdll.wasm runs through DecompiledWasmRuntime with real dispatch, fallback, and entry diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/ntdll.wasm'));
	const info = await runtime.loadModule('win10/ntdll.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x6a200000n);
	assert.equal(info.entryVaHex, '0x6A200000');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, false);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/ntdll.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x00010000', halted: 2 }]
	);

	// 2. Real lifted function 0x6A208948 returns cleanly with halted=0.
	runtime.clearLogs();
	const clean = runtime.execModule('win10/ntdll.wasm', { entryVa: 0x6a208948 });
	assert.equal(clean.halted, 0);
	assert.equal(clean.fallbacksDuringCall, 0);
	assert.equal(clean.hleCallsDuringCall, 0);

	// 3. Real lifted function 0x6A225232 hits a real vibe_fallback site (halted=3).
	runtime.clearLogs();
	const fb = runtime.execModule('win10/ntdll.wasm', { entryVa: 0x6a225232 });
	assert.equal(fb.halted, 3);
	assert.equal(fb.fallbacksDuringCall, 1);
	assert.equal(fb.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x6A2A7C3C', halted: 3 }]
	);

	// 4. Entry VA 0x6A200000 is the PE image base and is not in the dispatch table (halted=2).
	runtime.clearLogs();
	const entry = runtime.execModule('win10/ntdll.wasm');
	assert.equal(entry.halted, 2);
	assert.equal(entry.cpu32.eip, 0x6a200000);
	assert.equal(entry.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x6A200000', halted: 2 }]
	);
});

test('win10/kernel32.wasm runs through DecompiledWasmRuntime with real dispatch, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/kernel32.wasm'));
	const info = await runtime.loadModule('win10/kernel32.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x6891e5a0n);
	assert.equal(info.entryVaHex, '0x6891E5A0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/kernel32.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);

	// 2. Real lifted function 0x68910460 returns cleanly with halted=0 (eax=0x80070057).
	runtime.clearLogs();
	const clean = runtime.execModule('win10/kernel32.wasm', { entryVa: 0x68910460 });
	assert.equal(clean.halted, 0);
	assert.equal(clean.cpu32.eax, 0x80070057);
	assert.equal(clean.fallbacksDuringCall, 0);
	assert.equal(clean.hleCallsDuringCall, 0);

	// 3. Real lifted function 0x68910440 runs cleanly and invokes vibe_hle_call(1215).
	runtime.clearLogs();
	const hle = runtime.execModule('win10/kernel32.wasm', { entryVa: 0x68910440 });
	assert.equal(hle.halted, 0);
	assert.equal(hle.fallbacksDuringCall, 0);
	assert.equal(hle.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 1215, callerVaHex: '0x6891044C' }]
	);

	// 4. Real lifted function 0x68912592 hits a real vibe_fallback site (halted=3).
	runtime.clearLogs();
	const fb = runtime.execModule('win10/kernel32.wasm', { entryVa: 0x68912592 });
	assert.equal(fb.halted, 3);
	assert.equal(fb.fallbacksDuringCall, 1);
	assert.equal(fb.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x68912598', halted: 3 }]
	);

	// 5. Real entry function via vibe_exec (0x6891E5A0) runs with -DVIBE_CHECKED_MEM and
	// exits cleanly with zero WebAssembly.RuntimeError OOB traps (halted=4, checked-mem fallbacks logged).
	runtime.clearLogs();
	const entry = runtime.execModule('win10/kernel32.wasm');
	assert.equal(entry.halted, 4);
	assert.equal(entry.hleCallsDuringCall, 6);
	assert.equal(entry.fallbacksDuringCall, 76);
	assert.ok(runtime.getFallbackLog().some((f) => f.halted === 4));
});

test('win10/gdi32.wasm runs through DecompiledWasmRuntime with real dispatch, HLE, fallback, and clean entry return', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/gdi32.wasm'));
	const info = await runtime.loadModule('win10/gdi32.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x4d505bc0n);
	assert.equal(info.entryVaHex, '0x4D505BC0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/gdi32.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);

	// 2. Real lifted function 0x4D506A10 returns cleanly with halted=0.
	runtime.clearLogs();
	const clean = runtime.execModule('win10/gdi32.wasm', { entryVa: 0x4d506a10 });
	assert.equal(clean.halted, 0);
	assert.equal(clean.fallbacksDuringCall, 0);
	assert.equal(clean.hleCallsDuringCall, 0);

	// 3. Real lifted function 0x4D5065DC runs cleanly and invokes vibe_hle_call(335).
	runtime.clearLogs();
	const hle = runtime.execModule('win10/gdi32.wasm', { entryVa: 0x4d5065dc });
	assert.equal(hle.halted, 0);
	assert.equal(hle.fallbacksDuringCall, 0);
	assert.equal(hle.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 335, callerVaHex: '0x4D5065E8' }]
	);

	// 4. Real lifted function 0x4D502C40 hits a real vibe_fallback site (halted=3).
	runtime.clearLogs();
	const fb = runtime.execModule('win10/gdi32.wasm', { entryVa: 0x4d502c40 });
	assert.equal(fb.halted, 3);
	assert.equal(fb.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x4D502C40', halted: 3 }]
	);

	// 5. Real entry function via vibe_exec (0x4D505BC0) returns cleanly with eax=1, halted=0.
	runtime.clearLogs();
	const entry = runtime.execModule('win10/gdi32.wasm');
	assert.equal(entry.halted, 0);
	assert.equal(entry.cpu32.eax, 1);
	assert.equal(entry.fallbacksDuringCall, 0);
	assert.equal(entry.hleCallsDuringCall, 0);
});

test('win10/explorer.wasm runs through DecompiledWasmRuntime with real dispatch, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/explorer.wasm'));
	const info = await runtime.loadModule('win10/explorer.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x004ce500n);
	assert.equal(info.entryVaHex, '0x004CE500');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/explorer.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);

	// 2. Real lifted function 0x00457CDA returns cleanly with halted=0.
	runtime.clearLogs();
	const clean = runtime.execModule('win10/explorer.wasm', { entryVa: 0x00457cda });
	assert.equal(clean.halted, 0);
	assert.equal(clean.fallbacksDuringCall, 0);
	assert.equal(clean.hleCallsDuringCall, 0);

	// 3. Real lifted function 0x0045F6FF runs cleanly and invokes vibe_hle_call(80).
	runtime.clearLogs();
	const hle = runtime.execModule('win10/explorer.wasm', { entryVa: 0x0045f6ff });
	assert.equal(hle.halted, 0);
	assert.equal(hle.fallbacksDuringCall, 0);
	assert.equal(hle.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 80, callerVaHex: '0x00516C4B' }]
	);

	// 4. Real lifted function 0x00453E11 hits a real vibe_fallback site (halted=3).
	runtime.clearLogs();
	const fb = runtime.execModule('win10/explorer.wasm', { entryVa: 0x00453e11 });
	assert.equal(fb.halted, 3);
	assert.equal(fb.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x00453E14', halted: 3 }]
	);

	// 5. Real entry function via vibe_exec (0x004CE500) runs with -DVIBE_CHECKED_MEM and
	// triggers checked-mem fallbacks (halted=4) with zero WebAssembly.RuntimeError OOB traps.
	// Use a bounded onFallback sentinel because the caller loop scans 0x00FFE000+ when vibe_r32 returns 0.
	const checkedFallbacks = [];
	const entryRuntime = new DecompiledWasmRuntime({
		initialMemoryPages: 256,
		onFallback(entry) {
			checkedFallbacks.push(entry);
			if (checkedFallbacks.length >= 4) {
				const stop = new Error('CHECKED_MEM_TRAP_LIMIT');
				stop.name = 'CheckedMemTrapLimit';
				throw stop;
			}
		},
	});
	await entryRuntime.loadModule('win10/explorer.wasm', bytes);
	assert.throws(
		() => entryRuntime.execModule('win10/explorer.wasm'),
		(err) => {
			assert.equal(err instanceof WebAssembly.RuntimeError, false);
			assert.equal(err.name, 'CheckedMemTrapLimit');
			return true;
		}
	);
	assert.equal(checkedFallbacks.length, 4);
	assert.ok(checkedFallbacks.every((f) => f.halted === 4));
	assert.equal(checkedFallbacks[0].vaHex, '0xFFFFFFFC');
	assert.equal(checkedFallbacks[1].vaHex, '0x00FFE000');
});

test('win10/notepad.wasm runs through DecompiledWasmRuntime with real dispatch, HLE, fallback, and entry diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/notepad.wasm'));
	const info = await runtime.loadModule('win10/notepad.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x0041bf90n);
	assert.equal(info.entryVaHex, '0x0041BF90');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/notepad.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);

	// 2. Real lifted function 0x00404F80 returns cleanly with eax=2, halted=0.
	runtime.clearLogs();
	const clean = runtime.execModule('win10/notepad.wasm', { entryVa: 0x00404f80 });
	assert.equal(clean.halted, 0);
	assert.equal(clean.cpu32.eax, 2);
	assert.equal(clean.fallbacksDuringCall, 0);
	assert.equal(clean.hleCallsDuringCall, 0);

	// 3. Real lifted function 0x00404FBE runs cleanly and invokes vibe_hle_call(12).
	runtime.clearLogs();
	const hle = runtime.execModule('win10/notepad.wasm', { entryVa: 0x00404fbe });
	assert.equal(hle.halted, 0);
	assert.equal(hle.fallbacksDuringCall, 0);
	assert.equal(hle.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 12, callerVaHex: '0x0040503E' }]
	);

	// 4. Real entry function via vibe_exec (0x0041BF90) invokes HLE thunk 28 and hits 3 fallbacks.
	runtime.clearLogs();
	const entry = runtime.execModule('win10/notepad.wasm');
	assert.equal(entry.halted, 3);
	assert.equal(entry.cpu32.eip, 0x0041bfcc);
	assert.equal(entry.hleCallsDuringCall, 1);
	assert.equal(entry.fallbacksDuringCall, 3);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 28, callerVaHex: '0x0041BFB5' }]
	);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[
			{ vaHex: '0x0041FBB5', halted: 2 },
			{ vaHex: '0x0041FC79', halted: 2 },
			{ vaHex: '0x0041BFCC', halted: 3 },
		]
	);
});

test('win10/calc.wasm runs through DecompiledWasmRuntime with real dispatch, HLE, fallback, and entry diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win10/calc.wasm'));
	const info = await runtime.loadModule('win10/calc.wasm', bytes);

	assert.equal(info.abi, 'pe32');
	assert.equal(info.entryVa, 0x00401b30n);
	assert.equal(info.entryVaHex, '0x00401B30');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch -> halted=2.
	runtime.clearLogs();
	const unmapped = runtime.execModule('win10/calc.wasm', { entryVa: 0x00010000 });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu32.eip, 0x00010000);
	assert.equal(unmapped.fallbacksDuringCall, 1);

	// 2. Real entry function via vibe_exec (0x00401B30) invokes HLE thunk 30 and hits 3 fallbacks.
	runtime.clearLogs();
	const entry = runtime.execModule('win10/calc.wasm');
	assert.equal(entry.halted, 3);
	assert.equal(entry.cpu32.eip, 0x004018f5);
	assert.equal(entry.hleCallsDuringCall, 1);
	assert.equal(entry.fallbacksDuringCall, 3);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 30, callerVaHex: '0x004018DE' }]
	);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[
			{ vaHex: '0x004026C9', halted: 2 },
			{ vaHex: '0x00402A8A', halted: 2 },
			{ vaHex: '0x004018F5', halted: 3 },
		]
	);
});
