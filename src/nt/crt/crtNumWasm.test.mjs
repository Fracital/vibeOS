import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
registerHooks({
	resolve(spec, ctx, next) {
		if (spec.startsWith('.') && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
		return next(spec, ctx);
	},
});
const { parseIntCoreTs, parseFloatCoreTs } = await import('./crtString.ts');
const { installCrtNumWasm, createCrtNumWasm, crtNumWasmEnabled } = await import('./crtNumWasm.ts');
const wasmUrl = new URL('../../../public/vibedos-wasm/vibe-crt-num.wasm', import.meta.url);
const gc = (s) => (i) => (i < s.length ? s.charCodeAt(i) : 0);
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

test('flag on by default with explicit opt-out', () => {
	assert.equal(crtNumWasmEnabled(), true);
	globalThis.VIBE_CRT_NUM_WASM = false;
	assert.equal(crtNumWasmEnabled(), false);
	assert.equal(installCrtNumWasm(new Uint8Array(0)), false);
	delete globalThis.VIBE_CRT_NUM_WASM;
	const prev = process.env.VIBE_CRT_NUM_WASM;
	process.env.VIBE_CRT_NUM_WASM = '0';
	try {
		assert.equal(crtNumWasmEnabled(), false);
		assert.equal(installCrtNumWasm(new Uint8Array(0)), false);
	} finally {
		if (prev === undefined) delete process.env.VIBE_CRT_NUM_WASM;
		else process.env.VIBE_CRT_NUM_WASM = prev;
	}
	assert.equal(crtNumWasmEnabled(), true);
});

test('wasm matches TypeScript; reports size, load and exec ms', { skip: !existsSync(wasmUrl) }, () => {
	const bytes = readFileSync(wasmUrl);
	let t0 = performance.now();
	const impl = createCrtNumWasm(bytes);
	console.log(`size ${bytes.length} B, compile+instantiate ${(performance.now() - t0).toFixed(2)} ms`);
	const ints = ['0', '42', '  -17', '0x1F', '010', '2147483648', '-9223372036854775809', '18446744073709551616', 'zz', '0xg'];
	for (const s of ints) for (const base of [0, 10, 16]) {
		const r = impl.parseInt(bytesOf(s), base, true, 64);
		const e = parseIntCoreTs(gc(s), base, true, -(2n ** 63n), 2n ** 63n - 1n);
		assert.equal(r.value, e.value, s);
		assert.equal(r.endIndex, e.endIndex, s);
		assert.equal(r.overflow, e.overflow, s);
	}
	for (const s of ['1.5', '-2e3x', 'inf', '1e999', '.5', 'abc']) {
		const r = impl.parseFloat(bytesOf(s));
		const e = parseFloatCoreTs(gc(s));
		assert.ok(Object.is(r.value, e.value), s);
		assert.equal(r.endIndex, e.endIndex);
	}
	const N = 200000;
	const inputs = Array.from({ length: 1000 }, (_, i) => `  ${i * 7919 - 500000}.${i}e${i % 5}`);
	const arr = inputs.map(bytesOf);
	for (const [name, f] of [
		['ts strtod', () => inputs.forEach((s) => parseFloatCoreTs(gc(s)))],
		['wasm strtod', () => arr.forEach((b) => impl.parseFloat(b))],
		['ts strtol', () => inputs.forEach((s) => parseIntCoreTs(gc(s), 10, true, -(2n ** 31n), 2n ** 31n - 1n))],
		['wasm strtol', () => arr.forEach((b) => impl.parseInt(b, 10, true, 32))],
	]) {
		f();
		t0 = performance.now();
		for (let k = 0; k < N / 1000; k++) f();
		console.log(`${name}: ${(((performance.now() - t0) * 1e6) / N).toFixed(0)} ns/call`);
	}
});
