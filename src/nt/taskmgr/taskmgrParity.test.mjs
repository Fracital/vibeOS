// Parity & benchmark suite for public/vibedos-wasm/vibe-taskmgr.wasm
// Derived from Windows XP taskmgr.exe (.text strings 0x1001e68..0x1001f4c).
// Run: node --experimental-transform-types --test src/nt/taskmgr/taskmgrParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-taskmgr.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports, size: bytes.length };
}

function refFormatMemKb(kb) {
	return `${kb.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} K`;
}

function refFormatTime(secs) {
	const h = Math.floor(secs / 3600);
	const m = Math.floor((secs % 3600) / 60);
	const s = secs % 60;
	return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

test('zero imports and critical process guard', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.taskmgr_version(), 1);
	for (const [name, expect] of [
		['lsass.exe', 1],
		['SERVICES.EXE', 1],
		['smss.exe', 1],
		['winlogon.exe', 1],
		['csrss.exe', 1],
		['notepad.exe', 0],
	]) {
		const b = encoder.encode(name);
		new Uint8Array(exp.memory.buffer, exp.taskmgr_name_ptr(), b.length).set(b);
		assert.equal(exp.taskmgr_is_critical_process(b.length), expect, name);
	}
});

test('CPU percentage, history ring buffer, formatters, and sort', async () => {
	const { exp } = await loadWasm();
	const res = exp.taskmgr_compute_cpu(600, 0, 800, 0, 200, 0);
	assert.equal(res & 0xff, 40);
	assert.equal((res >>> 8) & 0xff, 20);

	exp.taskmgr_history_reset();
	exp.taskmgr_history_push(10, 2, 40);
	exp.taskmgr_history_push(30, 8, 42);
	exp.taskmgr_history_push(50, 12, 44);
	assert.equal(exp.taskmgr_history_get_cpu(0), 50);
	assert.equal(exp.taskmgr_history_get_cpu(2), 10);
	assert.equal(exp.taskmgr_history_avg_cpu(3), 30);

	for (const kb of [0, 512, 1234, 1234567]) {
		const n = exp.taskmgr_format_mem_kb(kb);
		const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.taskmgr_out_ptr(), n));
		assert.equal(got, refFormatMemKb(kb));
	}
	for (const s of [0, 59, 65, 3661, 360000]) {
		const n = exp.taskmgr_format_cpu_time(s, 0);
		const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.taskmgr_out_ptr(), n));
		assert.equal(got, refFormatTime(s));
	}

	const ptr = exp.taskmgr_procs_ptr();
	const u32 = new Uint32Array(exp.memory.buffer, ptr, 3 * 5);
	u32.set([
		100, 5, 4096, 100, 4,
		200, 55, 2048, 80, 2,
		300, 20, 8192, 120, 8,
	]);
	exp.taskmgr_sort_procs(3, 1, 0); // CPU desc
	assert.deepEqual([u32[0], u32[5], u32[10]], [200, 300, 100]);
	exp.taskmgr_sort_procs(3, 2, 1); // mem asc
	assert.deepEqual([u32[0], u32[5], u32[10]], [200, 100, 300]);
});

test('microbenchmark: taskmgr process sort WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const N = 64;
	const ITERS = 10_000;
	const base = Array.from({ length: N }, (_, i) => ({
		pid: i * 4,
		cpu: (i * 37) % 100,
		mem: (i * 997) % 50000,
		handles: (i * 13) % 500,
		threads: 1 + (i % 16),
	}));
	const u32 = new Uint32Array(exp.memory.buffer, exp.taskmgr_procs_ptr(), N * 5);
	const t0 = performance.now();
	let accW = 0;
	for (let it = 0; it < ITERS; it++) {
		for (let i = 0; i < N; i++) {
			u32[i * 5] = base[i].pid;
			u32[i * 5 + 1] = (base[i].cpu + it) % 100;
			u32[i * 5 + 2] = base[i].mem;
			u32[i * 5 + 3] = base[i].handles;
			u32[i * 5 + 4] = base[i].threads;
		}
		exp.taskmgr_sort_procs(N, 1, 0);
		accW += u32[0];
	}
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let it = 0; it < ITERS; it++) {
		const arr = base.map((p) => ({ ...p, cpu: (p.cpu + it) % 100 }));
		arr.sort((a, b) => b.cpu - a.cpu || b.pid - a.pid);
		accJ += arr[0].pid;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench taskmgr] ${ITERS}x${N} sort: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
