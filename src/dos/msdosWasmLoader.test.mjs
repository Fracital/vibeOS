import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	MSDOS_WASM_MODULES,
	getMsdosWasmExports,
	initMsdosWasmFromBytes,
	loadMsdosUtilityWasmFromBytes,
	msdosFpOff,
	msdosFpSeg,
	msdosGetVersion,
	msdosInp,
	msdosMkFp,
	msdosMulDiv16,
	msdosOutp,
	msdosRol8,
	msdosRor8,
	resetMsdosWasmForTest,
} from './wasmMsdosLoader.ts';

const wasmDir = new URL('../../public/vibedos-wasm/', import.meta.url);

function loadBytes(modPath) {
	const name = modPath.split('/').pop();
	return readFileSync(fileURLToPath(new URL(name, wasmDir)));
}

function writeCStr(mem, addr, str) {
	const bytes = new Uint8Array(mem.buffer);
	for (let i = 0; i < str.length; i++) bytes[addr + i] = str.charCodeAt(i);
	bytes[addr + str.length] = 0;
	return addr;
}

test('wasmMsdosLoader initializes zero-import msdos-wasm-asm.wasm and executes fast-path helpers', async () => {
	resetMsdosWasmForTest();
	const ex = await initMsdosWasmFromBytes(loadBytes(MSDOS_WASM_MODULES.wasmAsm));
	assert.ok(ex);
	assert.equal(getMsdosWasmExports(), ex);

	assert.equal(msdosMkFp(0x1000, 0x0025), 0x10025);
	assert.equal(msdosFpSeg(0x10025), 0x1002);
	assert.equal(msdosFpOff(0x10025), 0x05);
	assert.equal(msdosMulDiv16(100, 50, 25), 200);
	assert.equal(msdosMulDiv16(100, 50, 0), 0);
	assert.equal(msdosRor8(0x81, 1), 0xc0);
	assert.equal(msdosRol8(0x81, 1), 0x03);
	assert.equal(msdosOutp(0x61, 0xab), 0xab);
	assert.equal(msdosInp(0x61), 0xab);
	assert.equal(msdosGetVersion(), 0x0004);
});

test('wasmMsdosLoader lazily loads real MS-DOS v4.0 fc and incLib utilities', async () => {
	const fc = await loadMsdosUtilityWasmFromBytes('fc', loadBytes(MSDOS_WASM_MODULES.fc));
	assert.ok(fc);
	const ntoi = fc.exports.ntoi;
	const strcmpi = fc.exports.strcmpi;
	writeCStr(fc.memory, 1024, '255');
	writeCStr(fc.memory, 1040, 'ff');
	writeCStr(fc.memory, 1056, 'MSDOS');
	writeCStr(fc.memory, 1072, 'msdos');
	assert.equal(ntoi(1024, 10), 255);
	assert.equal(ntoi(1040, 16), 255);
	assert.equal(strcmpi(1056, 1072), 0);

	const inc = await loadMsdosUtilityWasmFromBytes('incLib', loadBytes(MSDOS_WASM_MODULES.incLib));
	assert.ok(inc);
	assert.equal(typeof inc.exports.fGetCDS, 'function');
	assert.equal(inc.exports.fGetCDS(99, 2048), 0);
});

test('paired rotated benchmark: msdos-wasm-asm.wasm vs JS fallback', async () => {
	const ex = getMsdosWasmExports() ?? (await initMsdosWasmFromBytes(loadBytes(MSDOS_WASM_MODULES.wasmAsm)));
	assert.ok(ex);
	const N = 500_000;
	const rounds = 3;
	const wasmTimes = [];
	const jsTimes = [];
	let sink = 0;

	const runWasm = () => {
		const t0 = performance.now();
		let acc = 0;
		for (let i = 1; i <= N; i++) {
			acc ^= ex.__msdos_muldiv16(i, 7, 3);
		}
		sink ^= acc;
		return performance.now() - t0;
	};
	const runJs = () => {
		const t0 = performance.now();
		let acc = 0;
		for (let i = 1; i <= N; i++) {
			acc ^= Math.trunc(((i | 0) * 7) / 3) | 0;
		}
		sink ^= acc;
		return performance.now() - t0;
	};

	for (let r = 0; r < rounds; r++) {
		if (r % 2 === 0) {
			wasmTimes.push(runWasm());
			jsTimes.push(runJs());
		} else {
			jsTimes.push(runJs());
			wasmTimes.push(runWasm());
		}
	}
	const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
	const wasmMs = med(wasmTimes);
	const jsMs = med(jsTimes);
	assert.ok(wasmMs >= 0 && jsMs >= 0 && Number.isFinite(sink));
	console.log(
		`msdos-wasm-asm __msdos_muldiv16 (${N} ops, ${rounds} rotated rounds): wasm=${wasmMs.toFixed(2)}ms (${((wasmMs * 1e6) / N).toFixed(1)} ns/op), js=${jsMs.toFixed(2)}ms (${((jsMs * 1e6) / N).toFixed(1)} ns/op)`
	);
});
