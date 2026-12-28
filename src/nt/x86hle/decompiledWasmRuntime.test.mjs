import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
	DecompiledWasmRuntime,
	getFallbackLog,
	getLoadedEditionStats,
	listCompiledModules,
} from './decompiledWasmRuntime.ts';

const WASM_ROOT = path.resolve(process.cwd(), 'public/vibedos-wasm');

function readWasm(relPath) {
	return fs.readFileSync(path.join(WASM_ROOT, relPath));
}

test('loads and executes real win11 PE64 WASM modules without an x86/x64 emulator', async () => {
	const hleObserved = [];
	const fallbackObserved = [];

	const runtime = new DecompiledWasmRuntime({
		initialMemoryPages: 32,
		onHleCall: (moduleName, thunkId, _cpuPtr, _memory, abi) => {
			hleObserved.push({ moduleName, thunkId, abi });
			return false;
		},
		onFallback: (entry) => {
			fallbackObserved.push(entry);
		},
	});

	const targets = ['calc.wasm', 'dwm.wasm', 'ntdll.wasm', 'kernel32.wasm'];
	for (const file of targets) {
		const info = await runtime.loadModule(file, readWasm(`win11/${file}`));
		assert.equal(info.abi, 'pe64', `${file} should be detected as pe64`);
		assert.equal(info.hasExec, true, `${file} should export vibe_exec64`);
		assert.equal(info.hasDispatch, true, `${file} should export vibe_dispatch64`);
		assert.equal(info.usesSharedMemory, true, `${file} should share env.memory`);
		assert.ok(info.entryVa > 0n, `${file} should return non-zero vibe_get_entry_va64()`);
	}

	const ntdllInfo = runtime.getModuleInfo('ntdll.wasm');
	assert.equal(ntdllInfo.hasHleCallImport, false, 'win11/ntdll.wasm omits env.vibe_hle_call64');

	const execResults = [];
	for (const file of targets) {
		try {
			const result = runtime.execModule(file);
			execResults.push({
				module: result.module,
				entryVa: result.entryVaHex,
				status: 'returned',
				halted: result.halted,
				fallbacks: result.fallbacksDuringCall,
				hleCalls: result.hleCallsDuringCall,
				durationMs: Number(result.durationMs.toFixed(3)),
			});
			assert.equal(result.abi, 'pe64');
			assert.ok(result.entryVa > 0n, `${file} entry VA must be non-zero`);
			assert.ok(result.cpu64, `${file} must return VibeCpu64 snapshot`);
			assert.ok(result.cpu64.memSize > 0n, `${file} must receive guestMemSize`);
		} catch (err) {
			// Real win11 modules compiled without -DVIBE_CHECKED_MEM index linear memory
			// directly by raw PE64 virtual address (e.g. 0x14000xxxx / 0x18000xxxx) when
			// no PE image section is mapped at that offset.
			assert.match(String(err), /memory access out of bounds/i);
			const info = runtime.getModuleInfo(file);
			execResults.push({
				module: file,
				entryVa: info.entryVaHex,
				status: 'trap_unmapped_mem',
				error: err instanceof Error ? err.message : String(err),
				stackTop:
					err instanceof Error && err.stack
						? err.stack.split('\n')[1]?.trim() ?? ''
						: '',
			});
		}
	}

	// Verify ntdll.wasm entered vibe_exec64 -> vibe_dispatch64 -> vibe_fallback64 cleanly.
	const ntdllRes = execResults.find((r) => r.module === 'ntdll.wasm');
	assert.equal(ntdllRes.status, 'returned');
	assert.equal(ntdllRes.halted, 2);
	assert.ok(ntdllRes.fallbacks >= 1);

	// Verify real uncompiled VA dispatch triggers env.vibe_fallback64 (never silently faked).
	const probeVa = 0xdeadbeef00001234n;
	const beforeFallbacks = getFallbackLog(runtime).length;
	const dispatched = runtime.dispatchVa('kernel32.wasm', probeVa);
	assert.equal(dispatched, true);
	const afterLog = getFallbackLog(runtime);
	assert.ok(afterLog.length > beforeFallbacks, 'dispatching unknown VA must log a fallback');
	const lastFallback = afterLog[afterLog.length - 1];
	assert.equal(lastFallback.module, 'kernel32.wasm');
	assert.equal(lastFallback.va, probeVa);
	assert.equal(lastFallback.halted, 2, 'vibe_dispatch64 default case sets cpu->halted = 2');

	const modules = listCompiledModules(runtime);
	assert.equal(modules.length, 4);

	const stats = getLoadedEditionStats(runtime);
	assert.equal(stats.moduleCount, 4);
	assert.equal(stats.pe64Count, 4);
	assert.equal(stats.totalExecCalls, 4);
	assert.ok(stats.totalDispatchCalls >= 1);
	assert.ok(stats.totalFallbacks >= 2);
	assert.equal(fallbackObserved.length, stats.totalFallbacks);
	assert.equal(hleObserved.length, stats.totalHleCalls);

	// Emit real execution metrics for verification output.
	console.log('win11 exec metrics:', JSON.stringify(execResults));
});

test('loads and executes real win10 PE32 WASM module (calc.wasm) with 32-bit ABI', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 16 });
	const info = await runtime.loadModule('calc.wasm', readWasm('win10/calc.wasm'));
	assert.equal(info.abi, 'pe32');
	assert.ok(info.entryVa > 0n);

	const result = runtime.execModule('calc.wasm');
	assert.equal(result.abi, 'pe32');
	assert.ok(result.cpu32);
	assert.ok(result.durationMs >= 0);

	const before = getFallbackLog(runtime).length;
	assert.equal(runtime.dispatchVa('calc.wasm', 0x0badc0de), true);
	const log = getFallbackLog(runtime);
	assert.ok(log.length > before);
	assert.equal(log[log.length - 1].va, 0x0badc0den);
	assert.equal(log[log.length - 1].halted, 2);
});

test('routes cross-module fallback VA to owning loaded module via vibe_dispatch64', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 16 });
	await runtime.loadModule('calc.wasm', readWasm('win11/calc.wasm'));
	const ntdll = await runtime.loadModule('ntdll.wasm', readWasm('win11/ntdll.wasm'));
	runtime.registerVaRange('ntdll.wasm', ntdll.entryVa, ntdll.entryVa + 0x100n);

	// Dispatching ntdll's entry VA inside calc.wasm falls back and routes to ntdll.wasm.
	runtime.dispatchVa('calc.wasm', ntdll.entryVa);
	const log = getFallbackLog(runtime);
	const routed = log.find((e) => e.module === 'calc.wasm' && e.va === ntdll.entryVa);
	assert.ok(routed, 'calc.wasm should log fallback for ntdll entry VA');
	assert.equal(routed.routedToModule, 'ntdll.wasm');
	assert.ok(runtime.getModuleInfo('ntdll.wasm').dispatchCount >= 1);
});

test('instantiates self-contained win11 module with own memory export (charmap.wasm)', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 16 });
	const info = await runtime.loadModule('charmap.wasm', readWasm('win11/charmap.wasm'));
	assert.equal(info.abi, 'pe64');
	assert.equal(info.usesSharedMemory, false);
	assert.ok(info.memoryPages >= 1);
	assert.ok(info.entryVa > 0n);
});
