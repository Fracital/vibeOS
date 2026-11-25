import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XtmTaskManager, legendColorStarting, legendColorChanging, legendColorTerminating, prettyCmdline } from './task-manager.ts';

const task = (pid, ppid, state = 'S') => ({
	pid, ppid, state, uid: 1000, name: 'test', cmdline: '/usr/bin/test arg',
	cpuUser: 2, cpuSystem: 1, vsz: 1024, rss: 512, prio: 0,
	groupCpuUser: 0, groupCpuSystem: 0, groupVsz: 0, groupRss: 0,
});

test('upstream model aggregates descendants and tracks starting, changed and terminated rows', async () => {
	let tasks = [task(1, 0), task(2, 1)];
	const manager = new XtmTaskManager({ async getTaskList() { return tasks.map(t => ({ ...t })); } }, () => 'user');
	await manager.updateModel(100);
	const initial = manager.getRows();
	assert.equal(initial[0].groupCpu, 6);
	assert.equal(initial[0].groupRss, 1024);
	assert.equal(initial[0].command, 'test arg');
	assert.equal(initial[0].background, null);
	tasks = [task(1, 0, 'R'), task(2, 1), task(3, 2)];
	await manager.updateModel(101);
	const updated = manager.getRows();
	assert.equal(updated[0].id, initial[0].id);
	assert.equal(updated[0].groupCpu, 9);
	assert.equal(updated[0].background, legendColorChanging);
	assert.equal(updated[2].background, legendColorStarting);
	manager.settingChanged(true, true);
	await manager.updateModel(102);
	assert.equal(manager.getRows()[0].cpuStr, '3.00%');
	assert.equal(manager.getRows()[0].command, '/usr/bin/test arg');
	tasks = [task(1, 0, 'R'), task(3, 1)];
	await manager.updateModel(103);
	assert.equal(manager.getRows().find(r => r.pid === 2).background, legendColorTerminating);
	assert.equal(manager.getRows().find(r => r.pid === 2).cpuStr, '-');
	await manager.updateModel(108);
	assert.deepEqual(manager.getRows().map(r => r.pid), [1, 3]);
	assert.equal(manager.getRows()[1].background, null);
});

test('command formatting retains raw path only when requested', () => {
	assert.equal(prettyCmdline('  /usr/bin/test arg  ', 'test', false), 'test arg');
	assert.equal(prettyCmdline('  /usr/bin/test arg  ', 'test', true), '/usr/bin/test arg');
});
