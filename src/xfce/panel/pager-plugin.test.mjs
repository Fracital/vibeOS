import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PagerPlugin, pagerRowsSync } from './plugins/pager/pager.ts';
import { activeButtons, blockButtonPress, rebuildIdle } from './plugins/pager/pager-buttons.ts';

const wm = (workspaces, active = workspaces[0].id) => ({ listWorkspaces: () => workspaces, getWorkspace: () => active, activateWorkspace: async () => {} });

test('pager construct binds the five properties; miniature-view defaults on', () => {
	const pager = new PagerPlugin(wm([{ id: 0, name: 'A' }]), { 'miniature-view': false, rows: 3, numbering: true, 'workspace-scrolling': false, 'wrap-workspaces': true });
	assert.deepEqual(['workspace-scrolling', 'wrap-workspaces', 'miniature-view', 'rows', 'numbering'].map(key => pager.getProperty(key)), [false, true, false, 3, true]);
	const defaults = new PagerPlugin(wm([{ id: 0, name: 'A' }]), { rows: 0 });
	assert.deepEqual([defaults.scrolling, defaults.wrapWorkspaces, defaults.miniatureView, defaults.rows, defaults.numbering], [true, false, true, 1, false]);
});

test('pager rows wider than the workspace count keep rows (CLAMP (1, rows, n))', () => {
	const state = { workspaces: [{ id: 0, name: 'A' }, { id: 1, name: 'B' }], active: 1, rows: 5, numbering: false };
	assert.deepEqual(rebuildIdle(state, false).map(b => [b.left, b.top]), [[0, 0], [0, 1]]);
	assert.deepEqual(rebuildIdle(state, true).map(b => [b.left, b.top]), [[0, 0], [1, 0]]);
	assert.deepEqual(activeButtons(state), [false, true]);
	assert.deepEqual(rebuildIdle({ ...state, workspaces: [] }, false), []);
});

test('pager button press blocks only a plain primary click on the active button', () => {
	assert.equal(blockButtonPress(1, false, true), true);
	assert.equal(blockButtonPress(1, true, true), false);
	assert.equal(blockButtonPress(1, false, false), false);
	assert.equal(blockButtonPress(2, false, true), false);
});

test('pager rows follow the master plugin across every pager', () => {
	const order = [3, 7, 9];
	// the master changes: every other pager follows
	assert.deepEqual(pagerRowsSync(order, new Map([[3, 1], [7, 1], [9, 1]]), new Map([[3, 2], [7, 1], [9, 1]])), [{ id: 7, rows: 2 }, { id: 9, rows: 2 }]);
	// a non-master change is forwarded to the master and from it to the rest
	assert.deepEqual(pagerRowsSync(order, new Map([[3, 1], [7, 1], [9, 1]]), new Map([[3, 1], [7, 4], [9, 1]])), [{ id: 3, rows: 4 }, { id: 9, rows: 4 }]);
	// a non-master set to the master's rows only relayouts
	assert.deepEqual(pagerRowsSync(order, new Map([[3, 2], [7, 1], [9, 2]]), new Map([[3, 2], [7, 2], [9, 2]])), []);
	// a newly added pager is not a change
	assert.deepEqual(pagerRowsSync(order, new Map([[3, 2]]), new Map([[3, 2], [7, 1], [9, 1]])), []);
});

test('pager scroll: one workspace does nothing, no-wrap stops at the ends', async () => {
	const calls = [];
	const one = { ...wm([{ id: 0, name: '' }]), activateWorkspace: async id => calls.push(id) };
	await new PagerPlugin(one, {}).scrollEvent(0, 1);
	const three = { ...wm([{ id: 0, name: '' }, { id: 1, name: '' }, { id: 2, name: '' }], 2), activateWorkspace: async id => calls.push(id) };
	await new PagerPlugin(three, {}).scrollEvent(0, 1);
	await new PagerPlugin(three, { 'wrap-workspaces': true }).scrollEvent(1, 0);
	await new PagerPlugin(three, {}).scrollEvent(-1, 0);
	assert.deepEqual(calls, [0, 1]);
});

test('pager dialog rows upper bound is the workspace count', () => {
	const pager = new PagerPlugin(wm([{ id: 0, name: '' }]), { rows: 4 });
	assert.deepEqual(pager.configureRows(), { upper: 1, value: 1 });
});
