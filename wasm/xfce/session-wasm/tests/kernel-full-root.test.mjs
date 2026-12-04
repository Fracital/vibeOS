import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../www/proc-kernel.mjs';

// The session page boots on rootfs-light and hands the kernel fullRoot ():
// a wasm process gets no worker until the full image is in, and then gets
// that image, not the light one it was spawned under.
const light = {buffer: new SharedArrayBuffer(8), index: {files: []}};
const full = {buffer: new SharedArrayBuffer(16), index: {files: [['/usr/share/icons/x', 0o100644, 0, 16]]}};
function fixture() {
	const workers = [];
	let release, fail;
	const loading = new Promise((resolve, reject) => { release = resolve; fail = reject; });
	let pending = loading;
	const kernel = new ProcKernel({
		programs: {test: {}}, log: () => {}, rootfs: light,
		fullRoot: () => pending,
		workerFactory: () => {
			const worker = {posted: [], postMessage(m) { this.posted.push(m); }, terminate() { this.terminated = true; }};
			workers.push(worker);
			return worker;
		},
	});
	const loaded = async () => { kernel.rootfs = full; pending = null; release(); await loading; await null; };
	return {kernel, workers, loaded, fail: async error => { fail(error); await loading.catch(() => {}); await null; }};
}
const spawn = k => k.spawn({program: 'test', path: '/bin/test', argv: ['test'], cwd: '/'});

test('a wasm process starts its worker with the full image once it is in', async () => {
	const {kernel, workers, loaded} = fixture();
	const pid = spawn(kernel);
	assert.ok(pid > 0);
	assert.equal(workers.length, 0);
	assert.equal(kernel.procs.get(pid).exited, false);
	await loaded();
	assert.equal(workers.length, 1);
	assert.equal(workers[0].posted[0].rootfs, full);
	// later processes start at once
	spawn(kernel);
	assert.equal(workers.length, 2);
	assert.equal(workers[1].posted[0].rootfs, full);
});

test('a process killed while the full image loads never gets a worker', async () => {
	const {kernel, workers, loaded} = fixture();
	const pid = spawn(kernel);
	kernel.kill(pid, 9);
	assert.equal(kernel.procs.get(pid)?.exited ?? true, true);
	await loaded();
	assert.equal(workers.length, 0);
});

test('a failed full image load reaps the waiting process with status 127', async () => {
	const {kernel, workers, fail} = fixture();
	const pid = spawn(kernel);
	const exited = kernel.exited(pid);
	await fail(new Error('HTTP 404'));
	await exited;
	assert.equal(workers.length, 0);
	assert.equal(kernel.procs.get(pid)?.exited ?? true, true);
});
