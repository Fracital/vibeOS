import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const file = new URL('./xfce-proof.wasm', import.meta.url);
const {instance} = await WebAssembly.instantiate(await readFile(file));
const {memory, malloc, free, xfce_panel_pack: pack, xfce_session_transition: transition, xfce_proof_api_version: version} = instance.exports;

assert.equal(version(), 1);
const count = 4;
const stride = 6;
const ptr = malloc(count * stride * 4);
assert.notEqual(ptr, 0);
try {
	const input = new Int32Array(memory.buffer, ptr, count * stride);
	input.set([
		20, 1, 0, 0, 0, 0,
		30, 1, 0, 0, 0, 0,
		50, 0, 0, 0, 0, 0,
		40, 1, 0, 0, 0, 0,
	]);
	assert.equal(pack(ptr, count, 24, 2, 1), 120);
	assert.deepEqual(Array.from(input.slice(2, 6)), [0, 0, 20, 24]);
	assert.deepEqual(Array.from(input.slice(stride + 2, stride + 6)), [0, 24, 30, 24]);
	assert.deepEqual(Array.from(input.slice(2 * stride + 2, 2 * stride + 6)), [30, 0, 50, 48]);
	assert.deepEqual(Array.from(input.slice(3 * stride + 2, 3 * stride + 6)), [80, 0, 40, 24]);
	assert.equal(pack(ptr, count, 24, 2, 0), 120);
	assert.deepEqual(Array.from(input.slice(2, 6)), [0, 0, 24, 20]);
	assert.deepEqual(Array.from(input.slice(stride + 2, stride + 6)), [24, 0, 24, 30]);
	assert.deepEqual(Array.from(input.slice(2 * stride + 2, 2 * stride + 6)), [0, 30, 48, 50]);
	assert.deepEqual(Array.from(input.slice(3 * stride + 2, 3 * stride + 6)), [0, 80, 24, 40]);
	assert.equal(pack(0, count, 24, 2, 1), -1);
}finally{
	free(ptr);
}

assert.equal(transition(0, 1), 1);
assert.equal(transition(1, 2), 2);
assert.equal(transition(2, 1), 1);
assert.equal(transition(1, 3), 3);
assert.equal(transition(3, 4), 4);
assert.equal(transition(3, 2), 2);
assert.equal(transition(4, 1), -1);
assert.equal(transition(9, 1), -1);
console.log('PASS native C WebAssembly panel layout and session state proof:', fileURLToPath(file));
