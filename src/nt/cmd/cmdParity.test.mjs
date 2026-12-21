// Parity & benchmark suite for public/vibedos-wasm/vibe-cmd.wasm
// Run: node --experimental-transform-types --test src/nt/cmd/cmdParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-cmd.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, builtin table, tokenizer, prompt, and %VAR% expansion', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.cmd_version(), 1);
	const writeIn = (s) => {
		const b = encoder.encode(s);
		new Uint8Array(exp.memory.buffer, exp.cmd_in_ptr(), b.length).set(b);
		return b.length;
	};
	assert.equal(exp.cmd_lookup_builtin(writeIn('DIR')), 1);
	assert.equal(exp.cmd_lookup_builtin(writeIn('mkdir')), 11);
	assert.equal(exp.cmd_lookup_builtin(writeIn('notepad')), 0);
	assert.equal(exp.cmd_count_tokens(writeIn('echo "hello world" >> out.txt && dir /w')), 7);
	assert.equal(exp.cmd_count_tokens(writeIn('type a.txt | sort > b.txt')), 6);

	const tpl = writeIn('$P$G');
	const cwd = encoder.encode('C:\\WINDOWS');
	new Uint8Array(exp.memory.buffer, exp.cmd_meta_ptr(), cwd.length).set(cwd);
	const pn = exp.cmd_expand_prompt(tpl, cwd.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.cmd_out_ptr(), pn)), 'C:\\WINDOWS>');

	const line = writeIn('echo %USER% %% %OTHER%');
	const k = encoder.encode('user');
	const v = encoder.encode('Admin');
	new Uint8Array(exp.memory.buffer, exp.cmd_meta_ptr(), k.length).set(k);
	new Uint8Array(exp.memory.buffer, exp.cmd_meta_ptr() + k.length, v.length).set(v);
	const vn = exp.cmd_expand_var(line, k.length, v.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.cmd_out_ptr(), vn)), 'echo Admin % %OTHER%');
});

test('microbenchmark: cmd count_tokens WASM vs JS regex split', async () => {
	const { exp } = await loadWasm();
	const sample = 'echo "hello world" >> out.txt && dir /s /b | sort > list.txt';
	const b = encoder.encode(sample);
	new Uint8Array(exp.memory.buffer, exp.cmd_in_ptr(), b.length).set(b);
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.cmd_count_tokens(b.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	const re = /"[^"]*"|>>|&&|\|\||[<>|&]|[^\s<>|&"]+/g;
	for (let i = 0; i < ITERS; i++) accJ += (sample.match(re) || []).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench cmd] ${ITERS} tokenizes: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
