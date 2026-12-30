import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

const ALLOWED_NE_IMPORTS = new Set([
	'env.vibe_host_call:function',
	'env.vibe_host_fallback:function',
	'env.vibe_host_in:function',
	'env.vibe_host_int:function',
	'env.vibe_host_out:function',
]);

const REQUIRED_NE_EXPORTS = [
	'memory:memory',
	'vibe_ne_align:function',
	'vibe_ne_auto_ds:function',
	'vibe_ne_code_segment_count:function',
	'vibe_ne_entry_va:function',
	'vibe_ne_exe_flags:function',
	'vibe_ne_exec:function',
	'vibe_ne_fallback_insn_count:function',
	'vibe_ne_flags:function',
	'vibe_ne_ida_func_count:function',
	'vibe_ne_image_len:function',
	'vibe_ne_image_ptr:function',
	'vibe_ne_import_thunk_count:function',
	'vibe_ne_initial_cs:function',
	'vibe_ne_initial_ip:function',
	'vibe_ne_initial_sp:function',
	'vibe_ne_initial_ss:function',
	'vibe_ne_insn_count:function',
	'vibe_ne_lifted_func_count:function',
	'vibe_ne_lifted_insn_count:function',
	'vibe_ne_offset:function',
	'vibe_ne_seg_table_ptr:function',
	'vibe_ne_segment_count:function',
];

function readHeapBase(bytes) {
	const mod = new WebAssembly.Module(bytes);
	const env = {};
	for (const imp of WebAssembly.Module.imports(mod)) {
		if (imp.module === 'env' && imp.kind === 'function') {
			env[imp.name] = () => 0;
		}
	}
	const inst = new WebAssembly.Instance(mod, { env });
	const heapBase = inst.exports.__heap_base?.value;
	return typeof heapBase === 'number' ? heapBase : 0x10000;
}

function prepareNeArena(runtime, relPath, bytes) {
	const mem = runtime.getModuleMemory(relPath);
	assert.ok(mem, `${relPath} must expose exported memory`);
	const heapBase = readHeapBase(bytes);
	const needBytes = heapBase + 0x1000 + 0x10000;
	if (mem.buffer.byteLength < needBytes) {
		const growPages = Math.ceil((needBytes - mem.buffer.byteLength) / 65536);
		mem.grow(growPages);
	}
	const cpuPtr = (heapBase + 0xf) & ~0xf;
	const memPtr = cpuPtr + 0x100;
	new Uint8Array(mem.buffer, cpuPtr, 256).fill(0);
	return { cpuPtr, memPtr, heapBase };
}

test('all 74 win101, win203, and win30 NE wasm modules expose exact Win16 NE ABI', () => {
	const counts = { win101: 0, win203: 0, win30: 0 };
	let execCount = 0;
	let fonNoExecCount = 0;
	for (const edition of ['win101', 'win203', 'win30']) {
		const dir = path.join(wasmRoot, edition);
		const files = fs.readdirSync(dir).filter((f) => f.endsWith('.wasm')).sort();
		counts[edition] = files.length;
		for (const file of files) {
			const relPath = `${edition}/${file}`;
			const bytes = fs.readFileSync(path.join(dir, file));
			const mod = new WebAssembly.Module(bytes);
			const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`);
			const exps = new Set(WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`));

			for (const imp of imps) {
				assert.ok(ALLOWED_NE_IMPORTS.has(imp), `${relPath} unexpected import: ${imp}`);
			}
			const isFon = file.endsWith('.fon.wasm');
			for (const exp of REQUIRED_NE_EXPORTS) {
				if (isFon && exp === 'vibe_ne_exec:function') {
					assert.ok(!exps.has(exp), `${relPath} resource-only font should not export ${exp}`);
					fonNoExecCount += 1;
					continue;
				}
				assert.ok(exps.has(exp), `${relPath} missing export: ${exp}`);
			}
			if (!isFon) execCount += 1;
		}
	}
	assert.equal(counts.win101, 27);
	assert.equal(counts.win203, 22);
	assert.equal(counts.win30, 25);
	assert.equal(execCount, 57);
	assert.equal(fonNoExecCount, 17);
});

test('win101 representative NE modules load and run real entry VAs through DecompiledWasmRuntime', async () => {
	const cases = [
		{ rel: 'win101/calc.exe.wasm', entryVa: 0x0000225cn, ret: 0, hle: 0, fb: 0 },
		{ rel: 'win101/notepad.exe.wasm', entryVa: 0x00000afcn, ret: 0, hle: 0, fb: 0 },
		{ rel: 'win101/clock.exe.wasm', entryVa: 0x00000ddcn, ret: 1, hle: 2, fb: 0 },
		{ rel: 'win101/win100.bin.wasm', entryVa: 0x000064e5n, ret: 0, hle: 0, fb: 0 },
		{ rel: 'win101/winoldap.mod.wasm', entryVa: 0x00003e6cn, ret: 1, hle: 2, fb: 0 },
	];

	const runtime = new DecompiledWasmRuntime();
	for (const tc of cases) {
		const bytes = fs.readFileSync(path.join(wasmRoot, tc.rel));
		const info = await runtime.loadModule(tc.rel, bytes);
		assert.equal(info.abi, 'ne16', `${tc.rel} ABI`);
		assert.equal(info.entryVa, tc.entryVa, `${tc.rel} entry VA`);
		assert.equal(info.usesSharedMemory, false, `${tc.rel} uses module-owned memory`);
		assert.equal(info.hasExec, true, `${tc.rel} hasExec`);
		assert.equal(info.hasDispatch, false, `${tc.rel} hasDispatch`);

		const { cpuPtr, memPtr } = prepareNeArena(runtime, tc.rel, bytes);
		runtime.clearLogs();
		// Real Win16 NE signature is vibe_ne_exec(cpuPtr, memPtr, entryVa) -> i32.
		const res = runtime.execModule(tc.rel, { neArgs: [cpuPtr, memPtr, Number(info.entryVa)] });
		assert.equal(res.abi, 'ne16');
		assert.equal(res.entryVa, tc.entryVa);
		assert.equal(res.neReturnCode, tc.ret, `${tc.rel} return code`);
		assert.equal(res.hleCallsDuringCall, tc.hle, `${tc.rel} HRT call count`);
		assert.equal(res.fallbacksDuringCall, tc.fb, `${tc.rel} fallback count`);
		if (tc.hle > 0) {
			const hleLog = runtime.getHleCallLog();
			assert.equal(hleLog.length, tc.hle, `${tc.rel} HRT log length`);
			assert.equal(hleLog[0].thunkId, 0xffff0000, `${tc.rel} vibe_host_call (seg << 16) | off`);
			assert.equal(hleLog[0].cpuPtr, cpuPtr, `${tc.rel} vibe_host_call cpuPtr`);
			assert.equal(hleLog[1].thunkId, 0x10021, `${tc.rel} vibe_host_int 0x21`);
			assert.equal(hleLog[1].cpuPtr, cpuPtr, `${tc.rel} vibe_host_int cpuPtr`);
		}
	}
	assert.equal(runtime.getLoadedEditionStats().ne16Count, cases.length);
});

test('win203 representative NE modules load and dispatch through DecompiledWasmRuntime', async () => {
	const cases = [
		{ rel: 'win203/calc.exe.wasm', entryVa: 0x00002214n },
		{ rel: 'win203/notepad.exe.wasm', entryVa: 0x00000a34n },
		{ rel: 'win203/clock.exe.wasm', entryVa: 0x00000eb4n },
		{ rel: 'win203/reversi.exe.wasm', entryVa: 0x00002154n },
		{ rel: 'win203/win200.bin.wasm', entryVa: 0x00007e3an },
	];

	const runtime = new DecompiledWasmRuntime();
	for (const tc of cases) {
		const bytes = fs.readFileSync(path.join(wasmRoot, tc.rel));
		const info = await runtime.loadModule(tc.rel, bytes);
		assert.equal(info.abi, 'ne16', `${tc.rel} ABI`);
		assert.equal(info.entryVa, tc.entryVa, `${tc.rel} entry VA`);
		assert.equal(info.usesSharedMemory, false, `${tc.rel} uses module-owned memory`);
		assert.equal(info.hasExec, true, `${tc.rel} hasExec`);
		assert.equal(info.hasHleCallImport, true, `${tc.rel} hasHleCallImport`);
		assert.equal(info.hasFallbackImport, true, `${tc.rel} hasFallbackImport`);

		// Unmapped target VA proves vibe_ne_exec dispatch path returns 0 without trapping.
		// Calling the real startup entry VA without Win16 kernel HRT enters lifted loops.
		const { cpuPtr, memPtr } = prepareNeArena(runtime, tc.rel, bytes);
		runtime.clearLogs();
		const res = runtime.execModule(tc.rel, { neArgs: [cpuPtr, memPtr, 0x7fffffff] });
		assert.equal(res.neReturnCode, 0, `${tc.rel} unmapped VA return`);
		assert.equal(res.hleCallsDuringCall, 0, `${tc.rel} unmapped VA HRT count`);
		assert.equal(res.fallbacksDuringCall, 0, `${tc.rel} unmapped VA fallback count`);
	}
	assert.equal(runtime.getLoadedEditionStats().ne16Count, cases.length);
});

test('win30 kernel, user, gdi, progman, calc, notepad, sol, and winver load and probe through DecompiledWasmRuntime', async () => {
	const directEntryCases = [
		{ rel: 'win30/kernel.exe.wasm', entryVa: 0x000091a8n, ret: 0, hle: 0, fb: 0 },
		{ rel: 'win30/user.exe.wasm', entryVa: 0x00009fb7n, ret: 1, hle: 0, fb: 0 },
		{ rel: 'win30/gdi.exe.wasm', entryVa: 0x00005349n, ret: 1, hle: 0, fb: 0 },
	];

	const runtime = new DecompiledWasmRuntime();
	for (const tc of directEntryCases) {
		const bytes = fs.readFileSync(path.join(wasmRoot, tc.rel));
		const info = await runtime.loadModule(tc.rel, bytes);
		assert.equal(info.abi, 'ne16', `${tc.rel} ABI`);
		assert.equal(info.entryVa, tc.entryVa, `${tc.rel} entry VA`);
		assert.equal(info.usesSharedMemory, false, `${tc.rel} uses module-owned memory`);
		assert.equal(info.hasExec, true, `${tc.rel} hasExec`);

		const { cpuPtr, memPtr } = prepareNeArena(runtime, tc.rel, bytes);
		runtime.clearLogs();
		const res = runtime.execModule(tc.rel, { neArgs: [cpuPtr, memPtr, Number(info.entryVa)] });
		assert.equal(res.neReturnCode, tc.ret, `${tc.rel} return code`);
		assert.equal(res.hleCallsDuringCall, tc.hle, `${tc.rel} HRT call count`);
		assert.equal(res.fallbacksDuringCall, tc.fb, `${tc.rel} fallback count`);
	}

	// These Win30 app modules enter real lifted startup loops when Win16 kernel HRT is unhandled.
	const unmappedCases = [
		{ rel: 'win30/progman.exe.wasm', entryVa: 0x00000274n },
		{ rel: 'win30/calc.exe.wasm', entryVa: 0x00004474n },
		{ rel: 'win30/notepad.exe.wasm', entryVa: 0x000019d4n },
		{ rel: 'win30/sol.exe.wasm', entryVa: 0x000055f4n },
		{ rel: 'win30/winver.exe.wasm', entryVa: 0x00000194n },
	];
	for (const tc of unmappedCases) {
		const bytes = fs.readFileSync(path.join(wasmRoot, tc.rel));
		const info = await runtime.loadModule(tc.rel, bytes);
		assert.equal(info.abi, 'ne16', `${tc.rel} ABI`);
		assert.equal(info.entryVa, tc.entryVa, `${tc.rel} entry VA`);
		assert.equal(info.hasExec, true, `${tc.rel} hasExec`);

		const { cpuPtr, memPtr } = prepareNeArena(runtime, tc.rel, bytes);
		runtime.clearLogs();
		const res = runtime.execModule(tc.rel, { neArgs: [cpuPtr, memPtr, 0x7fffffff] });
		assert.equal(res.neReturnCode, 0, `${tc.rel} unmapped VA return`);
		assert.equal(res.hleCallsDuringCall, 0, `${tc.rel} unmapped VA HRT count`);
		assert.equal(res.fallbacksDuringCall, 0, `${tc.rel} unmapped VA fallback count`);
	}
	assert.equal(runtime.getLoadedEditionStats().ne16Count, directEntryCases.length + unmappedCases.length);
});
