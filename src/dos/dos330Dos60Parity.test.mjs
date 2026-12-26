import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	DOS330_WASM_FLAG,
	dos330Int21,
	dos330Int33,
	dos330ParseCommand,
	dos330SortLines,
	initDos330WasmFromBytes,
	isDos330WasmEnabled,
	resetDos330WasmForTest,
} from './wasmDos330Loader.ts';
import {
	DOS60_WASM_FLAG,
	dos60GetSmartDrvStats,
	dos60Int33,
	dos60Int67,
	dos60MrcfCompress,
	dos60MrcfDecompress,
	dos60WildcardMatch,
	dos60XmsCall,
	initDos60WasmFromBytes,
	isDos60WasmEnabled,
	resetDos60WasmForTest,
} from './wasmDos60Loader.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOS330_WASM = path.join(ROOT, 'public/vibedos-wasm/vibe-dos330.wasm');
const DOS60_WASM = path.join(ROOT, 'public/vibedos-wasm/vibe-dos60.wasm');

test('vibe-dos330.wasm has zero imports and passes parity checks', async () => {
	resetDos330WasmForTest();
	const bytes = fs.readFileSync(DOS330_WASM);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const exp = await initDos330WasmFromBytes(bytes);
	assert.ok(exp);
	assert.equal(exp.dos330_expected_version(), 0x1e03);

	const ver = dos330Int21(0x3000);
	assert.ok(ver);
	assert.equal(ver.ax, 0x1e03);
	assert.equal(ver.cf, false);

	const meta = exp.dos330_format_floppy(1440, 0);
	assert.equal(meta, 33 * 512);
	assert.equal(exp.dos330_sys_transfer(0x80), 1);

	const parsed = dos330ParseCommand('@DIR C:\\ /W /P > out.txt');
	assert.deepEqual(parsed, {
		command: 'DIR',
		argCount: 2,
		switchCount: 2,
		hasPipe: false,
		redirKind: 2,
		noEcho: true,
	});

	assert.equal(dos330SortLines('charlie\nAlpha\nbravo'), 'Alpha\nbravo\ncharlie');

	assert.equal(dos330Int33(0x0000)?.ax, 0xffff);
	exp.dos330_mouse_inject(120, 80, 1);
	const m = dos330Int33(0x0003);
	assert.deepEqual(m, { ax: 3, bx: 1, cx: 120, dx: 80, cf: false });

	// Opt-out flag test
	const prev = globalThis.localStorage;
	try {
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: { getItem: (k) => (k === DOS330_WASM_FLAG ? '0' : null) },
		});
		assert.equal(isDos330WasmEnabled(), false);
	} finally {
		Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
	}
});

test('vibe-dos60.wasm has zero imports and passes parity + MRCF benchmark', async () => {
	resetDos60WasmForTest();
	const bytes = fs.readFileSync(DOS60_WASM);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const exp = await initDos60WasmFromBytes(bytes);
	assert.ok(exp);
	assert.equal(exp.dos60_expected_version(), 0x0006);
	assert.equal(exp.dos60_dblspace_revision(), 6);

	// HIMEM XMS
	assert.equal(dos60XmsCall(0x00)?.ax, 0x0300);
	assert.equal(dos60XmsCall(0x03)?.ax, 1);
	assert.equal(dos60XmsCall(0x07)?.ax, 1);
	const alloc = dos60XmsCall(0x09, 1024);
	assert.equal(alloc?.ax, 1);
	assert.ok((alloc?.dx ?? 0) >= 1);

	// EMM386 LIM 4.0
	assert.equal(dos60Int67(0x4100)?.bx, 0xe000);
	const emsAlloc = dos60Int67(0x4300, 8);
	assert.equal((emsAlloc?.ax ?? 1) >> 8, 0);
	assert.equal((dos60Int67(0x4400, 0, emsAlloc.dx)?.ax ?? 1) >> 8, 0);
	assert.equal((dos60Int67(0x4600)?.ax ?? 0) & 0xff, 0x40);

	// DBLSPACE MRCF round-trip + throughput
	const sample = new TextEncoder().encode(
		'MS-DOS 6.00 DoubleSpace MRCF CVF compression block! '.repeat(24)
	);
	const comp = dos60MrcfCompress(sample);
	assert.ok(comp && comp.length < sample.length);
	const t0 = performance.now();
	for (let i = 0; i < 200; i++) {
		const out = dos60MrcfDecompress(comp);
		assert.ok(out && out.length === sample.length);
	}
	const dt = performance.now() - t0;
	const mbps = ((sample.length * 200) / (1024 * 1024)) / Math.max(dt / 1000, 0.0001);
	assert.ok(mbps > 0, `expected positive throughput, got ${mbps}`);

	// SMARTDRV
	assert.equal(exp.dos60_smartdrv_access(2, 42, 0), 0);
	assert.equal(exp.dos60_smartdrv_access(2, 42, 0), 1);
	assert.equal(exp.dos60_smartdrv_access(2, 42, 1), 1);
	const stats = dos60GetSmartDrvStats();
	assert.deepEqual(stats, {
		signature: 0xbabe,
		version: 0x0401,
		hits: 2,
		misses: 1,
		dirty: 1,
	});
	assert.equal(exp.dos60_smartdrv_commit_all(), 1);

	// DOSSHELL wildcard + INT 33h 8.20
	assert.equal(dos60WildcardMatch('*.COM', 'COMMAND.COM'), true);
	assert.equal(dos60WildcardMatch('*.EXE', 'COMMAND.COM'), false);
	assert.equal(dos60Int33(0x0024)?.bx, 0x0820);

	// Opt-out flag test
	const prev = globalThis.localStorage;
	try {
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: { getItem: (k) => (k === DOS60_WASM_FLAG ? '0' : null) },
		});
		assert.equal(isDos60WasmEnabled(), false);
	} finally {
		Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
	}
});
