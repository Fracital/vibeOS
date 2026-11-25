import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XtmSettings, defaults } from './settings.ts';
import { columnClicked, readColumnsPositions, saveColumnsPositions, visibleFunc, sortRows } from './process-tree-view.ts';

test('settings bind to upstream paths and reset to defaults on property removal', async () => {
	let handler;
	let disconnected;
	const writes = [];
	const channel = {
		async prefetch() {},
		async getProperty(path) { return path === '/interface/refresh-rate' ? 1000 : undefined; },
		async setProperty(...args) { writes.push(args); },
		async resetProperty(...args) { writes.push(args); },
		connect(_signal, callback) { handler = callback; return 8; },
		disconnect(id) { disconnected = id; },
	};
	const changed = [];
	const settings = new XtmSettings(channel, key => changed.push(key));
	await settings.bindXfconf();
	assert.equal(settings.getProperty('refresh-rate'), 1000);
	await settings.setProperty('sort-column-id', 9);
	assert.deepEqual(writes[0], ['/columns/sort-id', 9, 'u']);
	handler(channel, '/columns/sort-id', undefined);
	assert.equal(settings.getProperty('sort-column-id'), 0);
	handler(channel, '/interface/show-all-processes', true);
	assert.equal(settings.getProperty('show-all-processes'), true);
	await settings.setProperty('window-width', 640);
	assert.deepEqual(writes[1], ['/window-width', 640, 'i']);
	settings.dispose();
	assert.equal(disconnected, 8);
	assert.ok(changed.includes('sort-column-id'));
});

test('process view filters ASCII names and UIDs, sorts by numeric column and preserves column order', () => {
	const rows = [
		{ uid: 1000, command: 'ZSH', cpu: 2 },
		{ uid: 1001, command: 'zsh', cpu: 20 },
	];
	assert.equal(visibleFunc(rows[0], 'zsh', false, 1000), true);
	assert.equal(visibleFunc(rows[1], 'zsh', false, 1000), false);
	assert.equal(visibleFunc(rows[1], 'zsh', true, 1000), true);
	assert.deepEqual(columnClicked(9, defaults), { columnId: 9, sortType: 1 });
	const settings = { ...defaults, 'sort-column-id': 9, 'sort-type': 1 };
	assert.deepEqual(sortRows(rows, settings), [rows[1], rows[0]]);
	assert.deepEqual(columnClicked(9, settings), { columnId: 9, sortType: 0 });
	const positions = readColumnsPositions(null).reverse();
	assert.deepEqual(readColumnsPositions(saveColumnsPositions(positions)), positions);
	assert.equal(readColumnsPositions('0;'), null);
});
