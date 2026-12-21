import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const wasmPath = new URL('./out/nt51_ratpak.wasm', import.meta.url);
const wasmBytes = fs.readFileSync(wasmPath);

function readCStr(mem, ptr) {
	const view = new Uint8Array(mem.buffer);
	let end = ptr;
	while (view[end] !== 0) end++;
	return new TextDecoder().decode(view.subarray(ptr, end));
}

function writeCStr(ex, str) {
	const enc = new TextEncoder().encode(str + '\0');
	const ptr = ex.ratpak_alloc_buf(enc.length);
	new Uint8Array(ex.memory.buffer, ptr, enc.length).set(enc);
	return ptr;
}

test('real verbatim NT5.1 ratpak.wasm evaluates exact Windows XP arbitrary-precision math', async () => {
	const { instance } = await WebAssembly.instantiate(wasmBytes, {});
	const ex = instance.exports;
	assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(wasmBytes)).length, 0);

	const precision = 32;
	ex.ratpak_init(10, precision);

	const bin = (op, a, b) => {
		const pa = writeCStr(ex, a);
		const pb = writeCStr(ex, b);
		const outPtr = ex.ratpak_eval_binary(op, pa, pb, 10, precision);
		const res = readCStr(ex.memory, outPtr).trim();
		ex.ratpak_free_buf(pa);
		ex.ratpak_free_buf(pb);
		return res;
	};

	const un = (op, a, angle = 0) => {
		const pa = writeCStr(ex, a);
		const outPtr = ex.ratpak_eval_unary(op, pa, angle, 10, precision);
		const res = readCStr(ex.memory, outPtr).trim();
		ex.ratpak_free_buf(pa);
		return res;
	};

	assert.equal(bin(2, '6', '7').replace(/\.$/, ''), '42');
	assert.equal(un(0, '10').replace(/\.$/, ''), '3628800');
	assert.equal(un(1, '30', 0), '0.5'); // sin(30 deg)
	assert.ok(un(7, '0').startsWith('3.141592653589793238462643383279'));
	assert.ok(bin(3, '1', '3').startsWith('0.333333333333333333333333333333'));
	assert.equal(ex.ratpak_get_error(), 0);
});
