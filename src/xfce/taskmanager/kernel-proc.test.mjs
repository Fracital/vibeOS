import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProcFs } from '../../../wasm/xfce/session-wasm/www/kernel-proc.mjs';
import { TaskManagerLinux } from './task-manager-linux.ts';

test('native reader consumes the actual vibeOS kernel ProcFs output', async () => {
	const encoder = new TextEncoder();
	const cpu = new BigInt64Array(new SharedArrayBuffer(8));
	Atomics.store(cpu, 0, 200000n);
	const proc = {
		pid: 101, ppid: 1, pgid: 101, sid: 101, name: 'xfce4-terminal',
		argv: ['/usr/bin/xfce4-terminal', '--hold'], heapMax: 268435456,
		inbox: { memory: new WebAssembly.Memory({ initial: 4 }) }, cpu,
	};
	const kernel = { procs: new Map([[101, proc]]), nextPid: 102 };
	const procFs = new ProcFs(kernel, {
		bootTime: Date.now() - 1000,
		uname: { sysname: 'vibeOS', nodename: 'vibeos', release: '1', version: '1', machine: 'wasm32' },
		pageProcesses: [{ pid: 1, name: 'desktop' }],
	});
	const backend = new TaskManagerLinux({
		async readDir(path) {
			assert.equal(path, '/proc');
			return ['self', ...[...procFs.processes().keys()].map(String)];
		},
		async readFile(path) {
			if (path === '/proc/stat') return encoder.encode(procFs.statText());
			if (path === '/proc/meminfo') return encoder.encode(procFs.meminfoText());
			const [, pid, entry] = /^\/proc\/(\d+)\/(\w+)$/.exec(path);
			const info = procFs.processes().get(Number(pid));
			if (!info) throw Error('ENOENT');
			return encoder.encode(procFs.pidEntryText(info, entry, 0));
		},
	});
	const cpuUsage = await backend.getCpuUsage();
	assert.ok(cpuUsage.cpuUser > 0);
	const tasks = await backend.getTaskList();
	assert.deepEqual(tasks.map(t => t.pid), [1, 101]);
	assert.equal(tasks[1].rss, proc.inbox.memory.buffer.byteLength);
	assert.equal(tasks[1].vsz, proc.heapMax);
	assert.equal(tasks[1].cmdline, '/usr/bin/xfce4-terminal --hold');
	assert.equal(tasks[1].uid, 1000);
	assert.equal(tasks[1].ppid, 1);
	assert.ok(tasks[1].cpuUser > 0);
});
