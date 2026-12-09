import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PanelDialogAutohideLocks, panelUtilsBuilderConnectAutohide } from './panel-utils.view.ts';
import { XfcePanelPluginProviderSignal as Sig } from './vgtk-panel/provider.ts';
import {
	XfwDirection, workspaceItemLabel, xfwBroadwayWindow, xfwDummyWorkspaces, xfwWindowActionMenuActivate, xfwWindowActionMenuData,
	xfwWindowActionMenuIcons, xfwWindowActionMenuMoveSubmenu, xfwWindowActionMenuUpdate, xfwWindowActionParse,
} from './xfw/xfw-window-action-menu.ts';
import { XfwWindowCapabilities as Caps, XfwWindowState as State } from './plugins/tasklist/tasklist-xfw.ts';

// a dialog as GObject: show, hide and destroy signals and the visible property
class FakeDialog {
	constructor(visible) { this.handlers = []; this.visible = visible; }
	connect(name, cb) { this.handlers.push({ name, cb }); return this.handlers.length; }
	emit(name) { for (const h of this.handlers) if (h.name === name) h.cb(this); }
	getProperty(name) { return name === 'visible' ? this.visible : undefined; }
}

test('panel_utils_builder_new blocks autohide while a plugin dialog is shown, per plugin across re-renders', () => {
	const sent = [];
	const locks = new PanelDialogAutohideLocks((id, signal) => sent.push([id, signal]));
	const shown = new FakeDialog(true);
	panelUtilsBuilderConnectAutohide(locks.plugin(5), shown);
	assert.deepEqual(sent, [[5, Sig.LockPanel]]);
	shown.emit('show');
	assert.equal(sent.length, 1);
	// a second dialog of the same plugin shares the counter
	const other = new FakeDialog(false);
	panelUtilsBuilderConnectAutohide(locks.plugin(5), other);
	other.emit('show');
	assert.equal(sent.length, 1);
	shown.emit('hide');
	assert.equal(sent.length, 1);
	// destroy of a shown dialog counts as its hide, once
	other.emit('destroy');
	other.emit('hide');
	assert.deepEqual(sent, [[5, Sig.LockPanel], [5, Sig.UnlockPanel]]);
	// an unbalanced unblock is ignored, as panel_return_if_fail does
	locks.plugin(5).blockAutohide(false);
	assert.equal(sent.length, 2);
	locks.plugin(7).blockAutohide(true);
	assert.deepEqual(sent.at(-1), [7, Sig.LockPanel]);
});

const info = (extra = {}) => ({ id: 'w', title: 'w', workspace: 1, minimized: false, maximized: false, active: false, urgent: false, skipTaskbar: false, sticky: false, x: 0, y: 0, width: 1, height: 1, ...extra });
function windows() {
	const calls = [];
	const op = name => async (...args) => { calls.push([name, ...args]); };
	return { calls, minimize: op('minimize'), unminimize: op('unminimize'), maximize: op('maximize'), unmaximize: op('unmaximize'), fullscreen: op('fullscreen'), unfullscreen: op('unfullscreen'), moveToWorkspace: op('move'), close: op('close'), listWorkspaces: () => [{ id: 0, name: '' }, { id: 1, name: 'Mail 2' }] };
}

test('XfwWindowActionMenu update_menu_items and update_move_submenu follow state and capabilities', () => {
	const wm = windows();
	const maximized = xfwBroadwayWindow(wm, info({ maximized: true, sticky: true }));
	assert.equal(maximized.getCapabilities(), Caps.CanMinimize | Caps.CanUnmaximize | Caps.CanFullscreen);
	const data = xfwWindowActionMenuData(maximized, xfwDummyWorkspaces(wm));
	assert.deepEqual(data, { state: State.Maximized | State.Pinned, capabilities: maximized.getCapabilities(), workspace: null, workspaces: wm.listWorkspaces(), neighbors: [false, false, false, false] });
	const items = xfwWindowActionMenuUpdate(data);
	assert.deepEqual([items.min, items.max, items.fullscreen, items.pinned, items.moveWorkspace], [{ label: 'Mi_nimize', sensitive: true }, { label: 'Unma_ximize', sensitive: true }, { label: '_Fullscreen', sensitive: true }, true, null]);

	// a window manager that can do everything: the direction items need a neighbor and a workspace
	const all = { state: State.Above, capabilities: 0x7fff, workspace: 1, workspaces: wm.listWorkspaces(), neighbors: [false, false, true, false] };
	const full = xfwWindowActionMenuUpdate(all);
	assert.deepEqual([full.above, full.moveLeft, full.moveRight, full.move.sensitive, full.pin.sensitive], [{ active: true, sensitive: true }, true, false, true, true]);
	assert.deepEqual(xfwWindowActionMenuMoveSubmenu(all), [{ label: 'Workspace _1', sensitive: true, workspace: 0 }, { label: 'Mail _2', sensitive: false, workspace: 1 }]);
	assert.equal(xfwWindowActionMenuUpdate({ ...all, workspace: null }).moveLeft, false);
	assert.equal(workspaceItemLabel('x_y', 2), 'x__y (_3)');
	assert.equal(workspaceItemLabel(null, 11), 'Workspace 12');
});

test('XfwWindowActionMenu handlers act through the Broadway request entry points', async () => {
	const wm = windows();
	const window = xfwBroadwayWindow(wm, info());
	const manager = { listWorkspaces: () => wm.listWorkspaces(), getNeighbor: (ws, d) => d === XfwDirection.Left ? ws - 1 : null };
	for (const action of ['minimize', 'maximize', 'fullscreen', 'move', 'resize', 'above', 'pin', 'close']) xfwWindowActionMenuActivate(window, manager, { action });
	// Broadway never advertises CAN_CHANGE_WORKSPACE, and pinning is unsupported
	xfwWindowActionMenuActivate(window, manager, { action: 'workspace', direction: XfwDirection.Left });
	xfwWindowActionMenuActivate(window, manager, { action: 'workspace', direction: XfwDirection.Up });
	xfwWindowActionMenuActivate(window, manager, { action: 'workspace', workspace: 1 });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(wm.calls, [['minimize', 'w'], ['maximize', 'w'], ['fullscreen', 'w'], ['close', 'w']]);

	// with a capable window the move unpins first, then moves to the neighbor
	const calls = [];
	const capable = {
		getState: () => State.Pinned, getCapabilities: () => 0x7fff, getWorkspace: () => 3,
		setMinimized: () => {}, setMaximized: () => {}, setFullscreen: () => {}, startMove: () => calls.push('start-move'), startResize: () => {},
		setAbove: above => calls.push(['above', above]), setPinned: pinned => calls.push(['pinned', pinned]),
		moveToWorkspace: ws => calls.push(['move', ws]), close: () => {},
	};
	xfwWindowActionMenuActivate(capable, manager, { action: 'workspace', direction: XfwDirection.Left });
	xfwWindowActionMenuActivate(capable, manager, { action: 'pin' });
	xfwWindowActionMenuActivate(capable, manager, { action: 'above' });
	xfwWindowActionMenuActivate(capable, manager, { action: 'move' });
	assert.deepEqual(calls, [['pinned', false], ['move', 2], ['pinned', false], ['above', true], 'start-move']);

	assert.deepEqual(xfwWindowActionParse({ action: 'workspace', direction: 9 }), null);
	assert.deepEqual(xfwWindowActionParse({ action: 'workspace', workspace: 2 }), { action: 'workspace', workspace: 2 });
	assert.deepEqual(xfwWindowActionParse('close'), null);
	assert.deepEqual(xfwWindowActionParse({ action: 'shade' }), null);
	const icons = await xfwWindowActionMenuIcons(async name => name === 'window-minimize' || name === 'window-close-symbolic' ? name + '.png' : undefined);
	assert.deepEqual(icons, { minimize: 'window-minimize.png', maximize: '', close: 'window-close-symbolic.png' });
});
