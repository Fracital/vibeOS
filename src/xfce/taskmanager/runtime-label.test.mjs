import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskManagerLinux, readProcessRuntime } from './task-manager-linux.ts';
import { XtmTaskManager } from './task-manager.ts';
import { displayCommand, visibleFunc, sortRows } from './process-tree-view.ts';
import { defaults } from './settings.ts';

test('runtime status field is exact; absent or unknown metadata is not guessed', () => {
	assert.equal(readProcessRuntime('Uid:\t1000\t1000\nVibeosRuntime:\tjs\n'), 'js');
	assert.equal(readProcessRuntime('VibeosRuntime:\twasm\nUid:\t1000\t1000\n'), 'wasm');
	assert.equal(readProcessRuntime('Name:\twasm\n'), null);
	assert.equal(readProcessRuntime('VibeosRuntime:\tjavascript\n'), null);
	assert.equal(readProcessRuntime('VibeosRuntimeExtra:\tjs\n'), null);
});
test('real proc reader and row model preserve plain names and update runtime on exec', async () => {
	const encoder = new TextEncoder();
	const processRows = [
		{ pid: 4, name: 'xfce4-panel', cmd: '/usr/bin/xfce4-panel', runtime: 'wasm' },
		{ pid: 5, name: 'dsh', cmd: 'dsh', runtime: 'js' },
		{ pid: 6, name: 'html-app', cmd: 'html-app', runtime: 'js' },
		{ pid: 7, name: 'xfce4-taskmanager', cmd: 'xfce4-taskmanager', runtime: 'js' },
		{ pid: 8, name: 'unknown', cmd: 'unknown', runtime: null },
	];
	const backend = new TaskManagerLinux({
		async readDir() { return processRows.map(p => String(p.pid)); },
		async readFile(path) {
			const m = /^\/proc\/(\d+)\/(stat|status|cmdline)$/.exec(path);
			const p = m && processRows.find(p => p.pid === Number(m[1]));
			if (!p) throw Error('ENOENT');
			const text = m[2] === 'stat' ? `${p.pid} (${p.name}) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 65536 1 0\n`
				: m[2] === 'status' ? 'Uid:\t1000\t1000\t1000\t1000\n' + (p.runtime ? 'VibeosRuntime:\t' + p.runtime + '\n' : '')
				: p.cmd + '\0';
			return encoder.encode(text);
		},
	});
	const manager = new XtmTaskManager(backend, () => 'user');
	await manager.updateModel(100);
	let rows = manager.getRows();
	assert.deepEqual(rows.map(displayCommand), ['xfce4-panel (WASM)', 'dsh (JS)', 'html-app (JS)', 'xfce4-taskmanager (JS)', 'unknown']);
	assert.equal(rows[0].name, 'xfce4-panel');
	assert.equal(rows[0].cmdline, '/usr/bin/xfce4-panel');
	assert.equal(rows[0].command, 'xfce4-panel');
	assert.equal(visibleFunc(rows[0], 'wasm', false, 1000), false);
	assert.equal(visibleFunc(rows[0], 'xfce4-panel', false, 1000), true);
	assert.deepEqual(sortRows(rows, { ...defaults, 'sort-column-id': 0, 'sort-type': 0 }).map(r => r.command), ['dsh', 'html-app', 'unknown', 'xfce4-panel', 'xfce4-taskmanager']);
	const id = rows[3].id;
	processRows[3].runtime = 'wasm';
	await manager.updateModel(101);
	rows = manager.getRows();
	assert.equal(rows[3].id, id);
	assert.equal(displayCommand(rows[3]), 'xfce4-taskmanager (WASM)');
	assert.equal(rows[3].command, 'xfce4-taskmanager');
	manager.settingChanged(false, true);
	await manager.updateModel(102);
	assert.equal(displayCommand(manager.getRows()[0]), '/usr/bin/xfce4-panel (WASM)');
});
