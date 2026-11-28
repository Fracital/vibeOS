import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ShowDesktopPlugin, DRAG_ACTIVATE_TIMEOUT, HOVER_ACTIVATE_TIMEOUT } from './plugins/showdesktop/showdesktop.ts';

function wm() {
	const state = { showing: false, calls: [] };
	return Object.assign(state, {
		getShowingDesktop: () => state.showing,
		showDesktop: async (value) => { state.showing = value; state.calls.push(value); },
	});
}

test('show desktop remote event: a boolean sets the WM state, anything else clicks', async () => {
	const windows = wm();
	let changes = 0;
	const plugin = new ShowDesktopPlugin(windows, () => changes++);
	assert.equal(await plugin.remoteEvent('show', true), true);
	assert.deepEqual(windows.calls, [true]);
	// the button follows only through the WM notify
	assert.equal(plugin.active, false);
	plugin.showDesktopChanged();
	assert.equal(plugin.active, true);
	assert.equal(await plugin.remoteEvent('show', 0), true);
	assert.deepEqual(windows.calls, [true, false]);
	assert.equal(plugin.active, false);
	assert.equal(await plugin.remoteEvent('hide', true), false);
	assert.ok(changes >= 2);
	plugin.dispose();
});

test('show desktop construct binds both booleans, show-tooltip drops the tooltip', () => {
	const plugin = new ShowDesktopPlugin(wm(), () => {});
	assert.equal(plugin.updateTooltip(), 'Minimize all open windows and show the desktop');
	plugin.construct({ 'show-on-hover': true, 'show-tooltip': false });
	assert.deepEqual([plugin.getProperty('show-on-hover'), plugin.getProperty('show-tooltip')], [true, false]);
	assert.equal(plugin.updateTooltip(), undefined);
	plugin.construct({ 'show-tooltip': 'yes' });
	assert.equal(plugin.showTooltip, false);
	plugin.dispose();
});

test('show desktop hover shows the desktop after 500 ms and leave restores it', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const windows = wm();
		const plugin = new ShowDesktopPlugin(windows, () => {});
		plugin.enter();
		assert.deepEqual(windows.calls, []);
		plugin.showOnHover = true;
		plugin.enter();
		mock.timers.tick(HOVER_ACTIVATE_TIMEOUT);
		await Promise.resolve();
		assert.deepEqual(windows.calls, [true]);
		assert.equal(plugin.shownOnHover, true);
		// the notify of a hover show leaves the button off
		plugin.showDesktopChanged();
		assert.equal(plugin.active, false);
		await plugin.leave();
		assert.deepEqual(windows.calls, [true, false]);
		assert.equal(plugin.shownOnHover, false);
		plugin.dispose();
	} finally { mock.timers.reset(); }
});

test('show desktop drag motion toggles every 500 ms until drag leave', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const windows = wm();
		const plugin = new ShowDesktopPlugin(windows, () => {});
		plugin.dragMotion();
		plugin.dragMotion();
		mock.timers.tick(DRAG_ACTIVATE_TIMEOUT);
		await Promise.resolve();
		assert.deepEqual(windows.calls, [true]);
		plugin.dragMotion();
		plugin.dragLeave();
		mock.timers.tick(DRAG_ACTIVATE_TIMEOUT);
		await Promise.resolve();
		assert.deepEqual(windows.calls, [true]);
		plugin.dispose();
	} finally { mock.timers.reset(); }
});
