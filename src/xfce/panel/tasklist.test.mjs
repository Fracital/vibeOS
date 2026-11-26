import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tasklistHandleLength, tasklistHandleRects } from './plugins/tasklist/tasklist-handle.js';
import { TasklistWidget } from './plugins/tasklist/tasklist-widget.js';

const windowInfo = (id, extra = {}) => ({
	id, title: id, appId: id, workspace: 0, minimized: false,
	maximized: false, active: false, urgent: false, skipTaskbar: false,
	sticky: false, x: 0, y: 0, width: 100, height: 100, ...extra,
});

test('tasklist visibility, grouping, workspace and timestamp ordering', () => {
	const windows = [
		windowInfo('one', { appId: 'editor' }),
		windowInfo('two', { appId: 'editor', active: true }),
		windowInfo('three', { workspace: 2 }),
		windowInfo('four', { workspace: 2, urgent: true }),
		windowInfo('hidden', { skipTaskbar: true }),
	];
	const model = new TasklistWidget({ list: () => windows, getWorkspace: () => 0 }, {
		grouping: 1, 'include-all-workspaces': false,
	});
	assert.deepEqual(model.snapshot().map(b => [b.id, b.windows.length]), [['app:editor', 2], ['window:four', 1]]);
	windows.splice(0, 1);
	assert.equal(model.snapshot()[0].id, 'window:two');
});

test('tasklist activation and middle-click call the window manager', async () => {
	const calls = [];
	const windows = [
		windowInfo('active', { active: true }),
		windowInfo('other', { workspace: 2 }),
		windowInfo('min', { minimized: true, workspace: 2 }),
	];
	const wm = { list: () => windows, getWorkspace: () => 0 };
	for (const name of ['activateWorkspace', 'activate', 'minimize', 'close'])
		wm[name] = async id => calls.push([name, id]);
	const model = new TasklistWidget(wm, { 'middle-click': 1 });
	await model.buttonActivate('active');
	await model.buttonActivate('other');
	await model.buttonActivate('min');
	await model.buttonMiddleClick('active');
	assert.deepEqual(calls, [['minimize','active'], ['activateWorkspace',2], ['activate','other'], ['activate','min'], ['close','active']]);
});

test('tasklist handle reserves eight logical pixels and draws the three upstream no-AA strokes', () => {
	assert.equal(tasklistHandleLength(true), 8);
	assert.equal(tasklistHandleLength(false), 0);
	assert.deepEqual(tasklistHandleRects(8, 26, true, 1), [8,12,16].map(y=>({x:2,y,width:4,height:1})));
	assert.deepEqual(tasklistHandleRects(8, 26, true, 2), [17,25,33].map(y=>({x:4,y,width:8,height:2})));
	assert.deepEqual(tasklistHandleRects(26, 8, false, 1), [8,12,16].map(x=>({x,y:2,width:1,height:4})));
	assert.deepEqual(tasklistHandleRects(26, 8, false, 2), [17,25,33].map(x=>({x,y:4,width:2,height:8})));
});
