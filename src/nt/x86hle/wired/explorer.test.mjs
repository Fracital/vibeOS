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

function readUleb(buf, pos) {
	let result = 0;
	let shift = 0;
	let byte = 0;
	do {
		byte = buf[pos.i++];
		result |= (byte & 0x7f) << shift;
		shift += 7;
	} while (byte & 0x80);
	return result >>> 0;
}

function countDefinedFunctions(bytes) {
	let i = 8;
	while (i < bytes.length) {
		const id = bytes[i++];
		const pos = { i };
		const size = readUleb(bytes, pos);
		if (id === 3) {
			const countPos = { i: pos.i };
			return readUleb(bytes, countPos);
		}
		i = pos.i + size;
	}
	return 0;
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

test('win11/explorer.wasm exposes exact 64-bit vibe-exe2c ABI and expected function count', () => {
	const bytes = readWasmBytes('win11/explorer.wasm');
	const abi = getSortedAbi(bytes);
	assert.deepEqual(abi.imports, EXPECTED_PE64_IMPORTS);
	assert.deepEqual(abi.exports, EXPECTED_PE64_EXPORTS);
	assert.equal(countDefinedFunctions(bytes), 13786);
});

test('win11/explorer.wasm executes real vibe_exec64, vibe_dispatch64, HLE, fallback, and trap paths', async () => {
	const rt = new DecompiledWasmRuntime({ initialMemoryPages: INITIAL_PAGES, maxLogEntries: 2048 });
	const info = await rt.loadModule('win11/explorer.wasm', readWasmBytes('win11/explorer.wasm'));

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x140052f00n);
	assert.equal(info.entryVaHex, '0x0000000140052F00');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasDispatch, true);

	// 1. Real entry VA 0x140052F00 via vibe_exec64 calls fn64_00000001400538E8 and traps
	// on unchecked memory access at wasm-function[1681]:0x2011e5.
	rt.clearLogs();
	assert.throws(
		() =>
			rt.execModule('win11/explorer.wasm', {
				cpuPtr: CPU_PTR,
				memPtr: MEM_PTR,
				cpu64: { rsp: DEFAULT_RSP },
			}),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[1681\]:0x2011e5/);
			assert.match(err.stack ?? '', /wasm-function\[1660\]:0x1fc093/);
			return true;
		}
	);
	assert.equal(rt.getHleCallLog().length, 0);
	assert.equal(rt.getFallbackLog().length, 0);

	// 2. Unmapped VA hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	rt.clearLogs();
	const unmappedRes = rt.execModule('win11/explorer.wasm', {
		entryVa: 0x140000000n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(unmappedRes.halted, 2);
	assert.equal(unmappedRes.cpu64.rip, 0x140000000n);
	assert.deepEqual(
		rt.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000140000000', halted: 2 }]
	);

	// 3. Real clean lifted functions return concrete values with halted=0.
	for (const [va, expectedRax] of [
		[0x140020f60n, 0n],
		[0x14002b090n, 0x80070057n],
		[0x140042694n, 0xfffa0n],
		[0x140045488n, 0xfffa0n],
		[0x140047800n, 0n],
	]) {
		rt.clearLogs();
		const res = rt.execModule('win11/explorer.wasm', {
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

	// 4. Real lifted functions invoke vibe_hle_call64 with exact thunk IDs and caller RIPs.
	rt.clearLogs();
	const hleRes1 = rt.execModule('win11/explorer.wasm', {
		entryVa: 0x140005888n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes1.halted, 0);
	assert.equal(hleRes1.cpu64.rax, 0x80070020n);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 484, callerVaHex: '0x000000014004B427' }]
	);

	rt.clearLogs();
	const hleRes2 = rt.execModule('win11/explorer.wasm', {
		entryVa: 0x1400066a4n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.cpu64.rax, 0n);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 485, callerVaHex: '0x00000001400066EA' }]
	);

	rt.clearLogs();
	const hleRes3 = rt.execModule('win11/explorer.wasm', {
		entryVa: 0x14004a908n,
		cpuPtr: CPU_PTR,
		memPtr: MEM_PTR,
		cpu64: { rsp: DEFAULT_RSP },
	});
	assert.equal(hleRes3.halted, 0);
	assert.equal(hleRes3.cpu64.rax, 0x8007ffd8n);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[
			{ thunkId: 278, callerVaHex: '0x000000014004A92D' },
			{ thunkId: 297, callerVaHex: '0x000000014004A93B' },
			{ thunkId: 282, callerVaHex: '0x000000014004A9BE' },
			{ thunkId: 297, callerVaHex: '0x000000014004A9E3' },
			{ thunkId: 226, callerVaHex: '0x000000014004A969' },
		]
	);

	// 5. Real lifted functions hit vibe_fallback64 sites with halted=3.
	for (const [va, expectedFb] of [
		[0x14000ff70n, '0x000000014000FF86'],
		[0x1400219d0n, '0x0000000140021ECE'],
		[0x140021e20n, '0x0000000140021ECE'],
	]) {
		rt.clearLogs();
		const fbRes = rt.execModule('win11/explorer.wasm', {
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

	// 6. Real lifted function 0x14000C13C calls vibe_hle_call64(330) then traps on
	// unchecked memory access at wasm-function[250]:0x5f9f6.
	rt.clearLogs();
	assert.throws(
		() =>
			rt.execModule('win11/explorer.wasm', {
				entryVa: 0x14000c13cn,
				cpuPtr: CPU_PTR,
				memPtr: MEM_PTR,
				cpu64: { rsp: DEFAULT_RSP },
			}),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[250\]:0x5f9f6/);
			return true;
		}
	);
	assert.deepEqual(
		rt.getHleCallLog().map((c) => ({ thunkId: c.thunkId, callerVaHex: c.callerVaHex })),
		[{ thunkId: 330, callerVaHex: '0x000000014000C15E' }]
	);
});

test('win10/win81/win7/vista explorer.wasm ABIs, function counts, and entry VAs match expected signatures', async () => {
	const cases = [
		['win10/explorer.wasm', 'pe32', 0x004ce500n, 4618],
		['win81/explorer.wasm', 'pe64', 0x140050cf0n, 4740],
		['win7/explorer.wasm', 'pe32', 0x0102a8dfn, 3641],
		['vista/explorer.wasm', 'pe32', 0x010271b3n, 3003],
	];

	const rt = new DecompiledWasmRuntime({ initialMemoryPages: INITIAL_PAGES });
	for (const [relPath, expectedAbi, expectedEntry, expectedFuncs] of cases) {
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
		assert.equal(countDefinedFunctions(bytes), expectedFuncs, `${relPath} defined funcs`);
		const info = await rt.loadModule(relPath, bytes);
		assert.equal(info.abi, expectedAbi, `${relPath} abi`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entryVa`);
	}
});
