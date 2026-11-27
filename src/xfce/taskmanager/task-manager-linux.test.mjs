import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskManagerLinux } from './task-manager-linux.ts';

const encoder = new TextEncoder();
const stat = (pid, name, parent, ticks, rss) =>
	`${pid} (${name}) S ${parent} 1 1 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 2 0 1 268435456 ${rss} 0\n`;

test('Linux backend reads kernel /proc accounting and computes deltas', async () => {
	const files = new Map([
		['/proc/meminfo', 'MemTotal: 1024 kB\nMemFree: 128 kB\nCached: 64 kB\nBuffers: 32 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n'],
		['/proc/stat', 'cpu  100 0 0 900\ncpu0 50 0 0 450\ncpu1 50 0 0 450\nbtime 0\n'],
		['/proc/9/stat', stat(9, 'a (b) c', 1, 20, 4)],
		['/proc/9/status', 'Uid:\t1000\t1001\t1000\t1000\nState:\tT (stopped)\n'],
		['/proc/9/cmdline', '/usr/bin/a\0hello world\0'],
		['/proc/2/stat', stat(2, 'kernel', 0, 0, 0)],
		['/proc/2/status', 'Uid:\t0\t0\t0\t0\n'],
		['/proc/2/cmdline', ''],
	]);
	const backend = new TaskManagerLinux({
		async readFile(path) {
			if (!files.has(path)) throw Error('ENOENT');
			return encoder.encode(files.get(path));
		},
		async readDir() { return ['9', 'self', '2', '123']; },
	});
	assert.equal((await backend.getMemoryUsage()).memoryAvailable, 224 * 1024);
	assert.deepEqual(await backend.getCpuUsage(), { cpuCount: 2, cpuUser: 10, cpuSystem: 0 });
	const initial = await backend.getTaskList();
	assert.deepEqual(initial.map(t => t.pid), [2, 9]);
	assert.equal(initial[0].cmdline, '[kernel]');
	assert.equal(initial[1].name, 'a (b) c');
	assert.equal(initial[1].uid, 1001);
	assert.equal(initial[1].rss, 262144);
	assert.equal(initial[1].vsz, 268435456);
	assert.equal(initial[1].cmdline, '/usr/bin/a hello world');
	assert.equal(initial[1].cpuUser, 2);
	assert.equal(await backend.pidIsSleeping(9), true);
	files.set('/proc/stat', 'cpu  150 0 0 1050\ncpu0 75 0 0 525\ncpu1 75 0 0 525\n');
	files.set('/proc/9/stat', stat(9, 'a (b) c', 1, 40, 4));
	assert.equal((await backend.getCpuUsage()).cpuUser, 25);
	assert.equal((await backend.getTaskList())[1].cpuUser, 10);
});
