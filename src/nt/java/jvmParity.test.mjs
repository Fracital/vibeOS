// Parity & benchmark suite for public/vibedos-wasm/vibe-jvm.wasm
// Run: node --experimental-transform-types --test src/nt/java/jvmParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initJvmWasmFromBytes, resetJvmWasmForTest } from './wasmJvmLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-jvm.wasm');

test('zero imports, 0xCAFEBABE .class parser, opcode len, and int micro-VM', async () => {
	resetJvmWasmForTest();
	const exp = await initJvmWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.jvm_version(), 1);

	const hdr = new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34, 0x00, 0x10]);
	new Uint8Array(exp.memory.buffer, exp.jvm_in_ptr(), hdr.length).set(hdr);
	assert.equal(exp.jvm_parse_class_header(hdr.length), 1);
	const dv = new DataView(exp.memory.buffer, exp.jvm_hdr_ptr(), 12);
	assert.equal(dv.getUint16(6, true), 52);
	assert.equal(dv.getUint16(8, true), 16);

	assert.equal(exp.jvm_opcode_len(0x10), 2); // bipush
	assert.equal(exp.jvm_opcode_len(0xb6), 3); // invokevirtual
	assert.equal(exp.jvm_opcode_len(0x60), 1); // iadd

	// (10 + 5) * 3 - 2 = 43
	const code = new Uint8Array([0x10, 10, 0x08, 0x60, 0x06, 0x68, 0x05, 0x64, 0xac]);
	new Uint8Array(exp.memory.buffer, exp.jvm_in_ptr(), code.length).set(code);
	assert.equal(exp.jvm_exec_int(code.length), 43);
});

test('microbenchmark: jvm exec_int bytecode WASM vs JS', async () => {
	const exp = await initJvmWasmFromBytes(readFileSync(wasmPath));
	const code = new Uint8Array([0x10, 10, 0x08, 0x60, 0x06, 0x68, 0x05, 0x64, 0xac]);
	new Uint8Array(exp.memory.buffer, exp.jvm_in_ptr(), code.length).set(code);
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.jvm_exec_int(code.length);
	const wasmMs = performance.now() - t0;

	const stack = new Int32Array(64);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		let sp = 0, pc = 0;
		while (pc < code.length) {
			const op = code[pc++];
			if (op >= 2 && op <= 8) stack[sp++] = op - 3;
			else if (op === 0x10) stack[sp++] = (code[pc++] << 24) >> 24;
			else if (op === 0x60) { sp--; stack[sp - 1] = (stack[sp - 1] + stack[sp]) | 0; }
			else if (op === 0x64) { sp--; stack[sp - 1] = (stack[sp - 1] - stack[sp]) | 0; }
			else if (op === 0x68) { sp--; stack[sp - 1] = Math.imul(stack[sp - 1], stack[sp]); }
			else if (op === 0xac) { accJ += stack[sp - 1]; break; }
		}
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench jvm] ${ITERS} exec_int: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
