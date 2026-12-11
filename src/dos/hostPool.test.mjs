import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { HostPoolCore, HostPool, HOST_POOL_KINDS, JOB_DONE } = await import('./hostPool.ts');

test('jobs a worker spawns stay on its deque; idle workers steal the oldest', () => {
	const core = HostPoolCore.create(2, { jobCap: 64, deqCap: 16, arenaBytes: 1 << 20 });
	const ran = [];
	const handlers = [(input) => {
		ran.push(input[0]);
		return input;
	}];
	const ids = [1, 2, 3].map((n) => core.submit(0, new Uint8Array([n]), true, 0));
	// worker 1 has nothing of its own and the ring is empty, so it steals worker 0's oldest
	assert.equal(core.runOne(1, handlers), true);
	assert.deepEqual(ran, [1]);
	// worker 0 pops its newest first
	assert.equal(core.runOne(0, handlers), true);
	assert.deepEqual(ran, [1, 3]);
	assert.equal(core.runOne(0, handlers), true);
	assert.equal(core.runOne(0, handlers), false);
	for (const id of ids) assert.equal(core.jobState(id), JOB_DONE);
	assert.deepEqual([...core.collect(ids[1], true).output], [2]);
});

test('arena pages are reused after collect and a full arena refuses a job', () => {
	const core = HostPoolCore.create(1, { jobCap: 8, arenaBytes: 4 * 4096 });
	const id = core.submit(0, new Uint8Array(3 * 4096), true);
	assert.ok(id >= 0);
	assert.equal(core.submit(0, new Uint8Array(2 * 4096), true), -1);
	core.runOne(0, [(i) => i.subarray(0, 10)]);
	assert.equal(core.collect(id, true).output.length, 10);
	assert.ok(core.submit(0, new Uint8Array(3 * 4096), true) >= 0);
});

test('real threads decode Brotli in parallel and sleep when idle', async () => {
	const url = new URL('./hostPoolWorker.ts', import.meta.url);
	const pool = new HostPool(HOST_POOL_KINDS, () => {
		const w = new Worker(
			`import { registerHooks } from 'node:module';
			import { parentPort } from 'node:worker_threads';
			registerHooks({ resolve(s, c, n) { if (s.startsWith('.') && !/\\.[a-z]+$/.test(s)) return n(s + '.ts', c); return n(s, c); } });
			const { runHostPoolWorker } = await import(${JSON.stringify(url.href)});
			parentPort.once('message', (init) => runHostPoolWorker(init, (m) => parentPort.postMessage(m)));`,
			{ eval: true, execArgv: ['--experimental-transform-types'] },
		);
		const handle = { onmessage: null, postMessage: (m) => w.postMessage(m), terminate: () => w.terminate() };
		w.on('message', (data) => handle.onmessage?.({ data }));
		return handle;
	}, 4, { arenaBytes: 32 << 20 });
	try {
		const inputs = Array.from({ length: 32 }, (_, i) => new TextEncoder().encode(`block ${i} `.repeat(4000)));
		const outs = await Promise.all(inputs.map((b) => pool.run('brotli-decode', zlib.brotliCompressSync(b))));
		outs.forEach((o, i) => assert.deepEqual(o, inputs[i]));
		assert.deepEqual(await pool.run('echo', new Uint8Array([7, 8])), new Uint8Array([7, 8]));
		const t0 = Date.now();
		while (pool.core.idleWorkers() < 4 && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10));
		assert.equal(pool.core.idleWorkers(), 4);
	} finally {
		pool.terminate();
	}
});
