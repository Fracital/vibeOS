import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tasklistHandleLength, tasklistHandleRects } from './plugins/tasklist/tasklist-handle.ts';
import { TasklistWidget, ChildType, SortOrder, MAX_BLINKING_COUNT, strcasecmp } from './plugins/tasklist/tasklist-widget.ts';
import { XfwScreen, XfwWindowState, XfwWindowCapabilities, windowCapabilitiesFromState, desktopAppInfoGet } from './plugins/tasklist/tasklist-xfw.ts';
import { preferredLength, sizeLayout, sizeAllocate, OFFSCREEN } from './plugins/tasklist/tasklist-layout.ts';
import { stripMnemonic, proxyMenuItemMarkup } from './plugins/tasklist/tasklist-menu.ts';
import { workspaceItemLabel, xfwWindowActionMenuData, xfwWindowActionMenuMoveSubmenu, xfwWindowActionMenuUpdate } from './xfw/xfw-window-action-menu.ts';

const windowInfo = (id, extra = {}) => ({
	id, title: id, appId: id, workspace: 0, minimized: false,
	maximized: false, active: false, urgent: false, skipTaskbar: false,
	sticky: false, x: 0, y: 0, width: 100, height: 100, ...extra,
});

// a vibeOS WindowList with the calls the tasklist makes recorded
function fakeWm(windows, workspace = 0) {
	const listeners = new Set();
	const calls = [];
	const wm = {
		windows, workspace, calls,
		list: () => wm.windows,
		subscribe: callback => { listeners.add(callback); return () => listeners.delete(callback); },
		getWorkspace: () => wm.workspace,
		listWorkspaces: () => [{ id: 0, name: 'Workspace 1' }, { id: 1, name: 'Workspace 2' }],
		emit: event => { for (const callback of listeners) callback(event); },
		change: (id, extra) => {
			const index = wm.windows.findIndex(w => w.id === id);
			wm.windows[index] = { ...wm.windows[index], ...extra };
			wm.emit({ type: 'changed', window: wm.windows[index] });
		},
	};
	for (const name of ['activate', 'minimize', 'unminimize', 'maximize', 'unmaximize', 'fullscreen', 'unfullscreen', 'close', 'activateWorkspace'])
		wm[name] = async (...args) => { calls.push([name, ...args]); };
	wm.moveToWorkspace = async (...args) => { calls.push(['moveToWorkspace', ...args]); };
	return wm;
}

function fakeTimers() {
	const timers = new Map();
	let next = 0;
	return {
		timers,
		start: (callback) => { timers.set(++next, callback); return next; },
		stop: handle => timers.delete(handle),
		tick: () => { for (const callback of [...timers.values()]) callback(); },
	};
}

function setup(windows, properties = {}, options = {}) {
	const wm = fakeWm(windows, options.workspace ?? 0);
	const screen = new XfwScreen({ windows: wm, desktop: options.desktop ?? (() => undefined), monitors: () => [{ id: 'm', x: 0, y: 0, width: 1000, height: 800, primary: true, scale: 1, workarea: { x: 0, y: 0, width: 1000, height: 800 } }] });
	const timers = fakeTimers();
	const spawned = [];
	const errors = [];
	let now = 0;
	const host = {
		queueResize() {}, iconSize: () => 24, panelMonitor: () => 0, nMonitors: () => 1,
		instancePath: pid => options.paths?.[pid] ?? null,
		spawn: async path => { if (options.spawnFails) throw Error('no exec'); spawned.push(path); },
		showError: (primary, secondary) => errors.push([primary, secondary]),
		timers, idle: callback => callback(), now: () => ++now,
	};
	const tasklist = new TasklistWidget(screen, host);
	tasklist.setProperties(properties);
	tasklist.setSize(48);
	screen.start();
	tasklist.realize();
	return { wm, screen, tasklist, timers, spawned, errors };
}
const keys = tasklist => tasklist.windows.map(child => child.key);
const visibleKeys = tasklist => tasklist.windows.filter(child => child.visible).map(child => child.key);

test('xfw Broadway capabilities follow the window state and signals disconnect by data', () => {
	assert.equal(windowCapabilitiesFromState(0), XfwWindowCapabilities.CanMinimize | XfwWindowCapabilities.CanMaximize | XfwWindowCapabilities.CanFullscreen);
	assert.equal(windowCapabilitiesFromState(XfwWindowState.Minimized), XfwWindowCapabilities.CanUnminimize);
	const entries = [{ id: 'org.xfce.mousepad.desktop', name: 'Mousepad', icon: 'org.xfce.mousepad', exec: 'mousepad %U', categories: [], keywords: [], path: '' }];
	assert.deepEqual(desktopAppInfoGet(entries, 'org.xfce.mousepad'), { name: 'Mousepad', icon: 'org.xfce.mousepad' });
	assert.deepEqual(desktopAppInfoGet(entries, 'mousepad'), { name: 'Mousepad', icon: 'org.xfce.mousepad' });
	assert.equal(desktopAppInfoGet(entries, 'thunar'), undefined);
	const { screen } = setup([windowInfo('a', { appId: 'thunar' })]);
	// xfw_application_broadway_constructed titles the id without a desktop file
	assert.equal(screen.getWindow('a').getApplication().getName(), 'Thunar');
	assert.equal(screen.getWindow('a').handlerCount(screen.getWindow('a').state), 0);
	assert.equal(strcasecmp('abc', 'ABD') < 0, true);
	assert.equal(strcasecmp('Zed', 'zed'), 0);
});

test('non-X11 forces all workspaces, no workspace switching and no wireframes', () => {
	const { tasklist } = setup([], { 'include-all-workspaces': false, 'switch-workspace-on-unminimize': true, 'show-wireframes': true });
	assert.equal(tasklist.getProperty('include-all-workspaces'), true);
	assert.equal(tasklist.getProperty('switch-workspace-on-unminimize'), false);
	assert.equal(tasklist.getProperty('show-wireframes'), false);
	assert.equal(tasklist.getProperty('sort-order'), SortOrder.GroupTimestamp);
	assert.equal(tasklist.getProperty('show-labels'), true);
	assert.equal(tasklist.getProperty('flat-buttons'), false);
	assert.equal(tasklist.getProperty('window-scrolling'), true);
	assert.equal(tasklist.getProperty('include-all-blinking'), true);
});

test('group timestamp order sorts by application name, then insertion, with workspaces first', () => {
	const { tasklist, wm } = setup([
		windowInfo('z1', { appId: 'zed', workspace: 0 }),
		windowInfo('a1', { appId: 'alpha', workspace: 1 }),
		windowInfo('b1', { appId: 'beta', workspace: 0 }),
		windowInfo('z2', { appId: 'zed', workspace: 0 }),
	]);
	assert.deepEqual(keys(tasklist), ['w:b1', 'w:z1', 'w:z2', 'w:a1']);
	// a window added later joins its application's run
	wm.windows.push(windowInfo('b2', { appId: 'beta' }));
	wm.emit({ type: 'added', window: wm.windows.at(-1) });
	assert.deepEqual(keys(tasklist), ['w:b1', 'w:b2', 'w:z1', 'w:z2', 'w:a1']);
	tasklist.setProperty('sort-order', SortOrder.Title);
	assert.deepEqual(keys(tasklist), ['w:b1', 'w:b2', 'w:z1', 'w:z2', 'w:a1']);
	wm.change('z2', { title: 'Aardvark' });
	assert.deepEqual(keys(tasklist), ['w:z2', 'w:b1', 'w:b2', 'w:z1', 'w:a1']);
});

test('grouping makes one group button for an application with two visible windows', () => {
	const { tasklist, wm } = setup([
		windowInfo('one', { appId: 'editor', title: 'One' }),
		windowInfo('two', { appId: 'editor', title: 'Two', active: true }),
		windowInfo('three', { appId: 'term' }),
	], { grouping: true });
	const group = tasklist.getChild('g:editor');
	assert.equal(group.visible, true);
	assert.equal(group.nWindows, 2);
	assert.equal(group.label, 'Editor');
	assert.equal(group.active, true);
	assert.deepEqual(group.windows.map(c => [c.key, c.type]), [['w:one', ChildType.GroupMenu], ['w:two', ChildType.GroupMenu]]);
	// b->type - a->type puts a group behind its GROUP_MENU windows (3 > 1)
	// and in front of a lone CHILD_TYPE_WINDOW (0), as in the C
	assert.deepEqual(keys(tasklist), ['w:one', 'w:two', 'g:editor', 'g:term', 'w:three']);
	assert.deepEqual(visibleKeys(tasklist), ['w:one', 'w:two', 'g:editor', 'w:three']);
	wm.windows.splice(0, 1);
	wm.emit({ type: 'removed', id: 'one' });
	assert.equal(tasklist.getChild('g:editor').visible, false);
	assert.equal(tasklist.getChild('w:two').type, ChildType.Window);
	wm.windows.splice(0, 1);
	wm.emit({ type: 'removed', id: 'two' });
	assert.equal(tasklist.getChild('g:editor'), undefined);
	assert.deepEqual(keys(tasklist), ['g:term', 'w:three']);
	tasklist.setProperty('grouping', false);
	assert.deepEqual(keys(tasklist), ['w:three']);
});

test('activation minimizes the active window and switches to the workspace of another', async () => {
	const { tasklist, wm, screen } = setup([
		windowInfo('active', { active: true }),
		windowInfo('other', { workspace: 1 }),
		windowInfo('min', { minimized: true, workspace: 1 }),
	]);
	await tasklist.buttonActivate(tasklist.getChild('w:active'));
	await tasklist.buttonActivate(tasklist.getChild('w:other'));
	await tasklist.buttonActivate(tasklist.getChild('w:min'));
	await screen.idle();
	// switch-workspace-on-unminimize is FALSE off X11: the minimized window comes to this workspace
	assert.deepEqual(wm.calls, [['minimize', 'active'], ['activateWorkspace', 1], ['activate', 'other'], ['activate', 'min']]);
	tasklist.setProperty('middle-click', 2);
	assert.equal(await tasklist.buttonActivate(tasklist.getChild('w:active')), false);
});

test('middle click closes, minimizes or starts a new instance', async () => {
	const { tasklist, wm, screen, spawned, errors } = setup([windowInfo('a', { pid: 7 })], { 'middle-click': 1 }, { paths: { 7: '/proc/7/exe' } });
	const child = tasklist.getChild('w:a');
	await tasklist.buttonButtonReleaseEvent(child, 2, false);
	tasklist.setProperty('middle-click', 2);
	await tasklist.buttonButtonReleaseEvent(child, 2, false);
	tasklist.setProperty('middle-click', 3);
	await tasklist.buttonButtonReleaseEvent(child, 2, false);
	await screen.idle();
	assert.deepEqual(wm.calls, [['close', 'a'], ['minimize', 'a']]);
	assert.deepEqual(spawned, ['/proc/7/exe']);
	assert.equal(tasklist.snapshot().buttons[0].canLaunch, true);
	const failing = setup([windowInfo('b', { pid: 8 })], { 'middle-click': 3 }, { paths: { 8: '/proc/8/exe' }, spawnFails: true });
	await failing.tasklist.buttonButtonReleaseEvent(failing.tasklist.getChild('w:b'), 2, false);
	assert.deepEqual(failing.errors, [['Unable to start new instance of \'/proc/8/exe\'', 'no exec']]);
	assert.deepEqual(errors, []);
});

test('an urgent window blinks seventeen times, keeps the highlight and blocks autohide meanwhile', () => {
	const { tasklist, wm, timers } = setup([windowInfo('a'), windowInfo('b', { active: true })], { 'flat-buttons': true });
	wm.change('a', { urgent: true });
	const child = tasklist.getChild('w:a');
	assert.equal(child.suggested, true);
	assert.equal(child.relief, 'normal');
	assert.equal(tasklist.autohideBlocks, 1);
	for (let i = 0; i < MAX_BLINKING_COUNT; i++) timers.tick();
	assert.equal(timers.timers.size, 0);
	assert.equal(tasklist.autohideBlocks, 0);
	assert.equal(child.suggested, true);
	assert.equal(tasklist.getBlinking(child), true);
	wm.change('a', { urgent: false });
	assert.equal(child.suggested, false);
	assert.equal(child.relief, 'none');
	// the active window does not start blinking
	wm.change('b', { urgent: true });
	assert.equal(tasklist.getChild('w:b').suggested, false);
});

test('labels decorate or dim minimized windows and only-minimized filters them', () => {
	const { tasklist, wm } = setup([windowInfo('a', { minimized: true }), windowInfo('b')]);
	assert.equal(tasklist.getChild('w:a').labelHidden, true);
	assert.equal(tasklist.getChild('w:a').iconMinimized, true);
	tasklist.setProperty('label-decorations', true);
	assert.equal(tasklist.getChild('w:a').label, '[a]');
	tasklist.setProperty('show-only-minimized', true);
	assert.deepEqual(visibleKeys(tasklist), ['w:a']);
	wm.change('b', { minimized: true });
	assert.deepEqual(visibleKeys(tasklist), ['w:a', 'w:b']);
});

test('skip-taskbar windows are watched and join when the hint goes away', () => {
	const { tasklist, wm } = setup([windowInfo('a', { skipTaskbar: true })]);
	assert.deepEqual(keys(tasklist), []);
	wm.change('a', { skipTaskbar: false });
	assert.deepEqual(keys(tasklist), ['w:a']);
	wm.change('a', { skipTaskbar: true });
	assert.deepEqual(keys(tasklist), []);
});

test('scrolling walks the visible buttons and wraps once when asked', async () => {
	const { tasklist, wm, screen } = setup([windowInfo('a', { appId: 'x' }), windowInfo('b', { appId: 'x', active: true }), windowInfo('c', { appId: 'x' })]);
	tasklist.scrollEvent(4, 0, 1);
	tasklist.scrollEvent(0);
	await screen.idle();
	assert.deepEqual(wm.calls, [['activate', 'c'], ['activate', 'a']]);
	wm.calls.length = 0;
	wm.change('b', { active: false });
	wm.change('c', { active: true });
	tasklist.scrollEvent(1);
	tasklist.setProperty('wrap-windows', true);
	tasklist.scrollEvent(1);
	tasklist.setProperty('window-scrolling', false);
	tasklist.scrollEvent(1);
	await screen.idle();
	assert.deepEqual(wm.calls, [['activate', 'a']]);
});

test('drag and drop reorders only in the drag-and-drop sort order', () => {
	const { tasklist } = setup([windowInfo('a', { appId: 'x' }), windowInfo('b', { appId: 'x' }), windowInfo('c', { appId: 'x' })]);
	tasklist.buttonDragDataReceived(tasklist.getChild('w:a'), 'c', false);
	assert.deepEqual(keys(tasklist), ['w:a', 'w:b', 'w:c']);
	tasklist.setProperty('sort-order', SortOrder.Dnd);
	tasklist.buttonDragDataReceived(tasklist.getChild('w:a'), 'c', false);
	assert.deepEqual(keys(tasklist), ['w:c', 'w:a', 'w:b']);
	tasklist.buttonDragDataReceived(tasklist.getChild('w:a'), 'c', true);
	assert.deepEqual(keys(tasklist), ['w:a', 'w:c', 'w:b']);
	// a drop on the start of the next button is no move
	tasklist.buttonDragDataReceived(tasklist.getChild('w:c'), 'a', false);
	assert.deepEqual(keys(tasklist), ['w:a', 'w:c', 'w:b']);
});

test('group menu actions act on the visible group windows', async () => {
	const { tasklist, wm, screen } = setup([windowInfo('a', { appId: 'x' }), windowInfo('b', { appId: 'x', maximized: true })], { grouping: true });
	const group = tasklist.getChild('g:x');
	tasklist.groupButtonMenuMinimizeAll(group);
	tasklist.groupButtonMenuMaximizeAll(group);
	tasklist.groupButtonMenuCloseAll(group);
	await tasklist.groupButtonButtonReleaseEvent(group, 2);
	await screen.idle();
	assert.deepEqual(wm.calls, [['minimize', 'a'], ['minimize', 'b'], ['maximize', 'a'], ['close', 'a'], ['close', 'b']]);
});

test('window actions use the Broadway capabilities', async () => {
	const { tasklist, wm, screen } = setup([windowInfo('a', { minimized: true })]);
	const child = tasklist.getChild('w:a');
	for (const action of ['minimize', 'maximize', 'move', 'resize', 'above', 'pin', 'close']) tasklist.windowAction(child, { action });
	tasklist.windowAction(child, { action: 'workspace', workspace: 1 });
	tasklist.windowAction(child, { action: 'workspace', direction: 2 });
	await screen.idle();
	// a minimized window cannot maximize; move, resize, layers and workspaces are unsupported
	assert.deepEqual(wm.calls, [['unminimize', 'a'], ['close', 'a']]);
	const items = xfwWindowActionMenuUpdate(xfwWindowActionMenuData(child.window, tasklist.actionMenuWorkspaces()));
	assert.deepEqual(items, {
		min: { label: 'Unmi_nimize', sensitive: true }, max: { label: 'Ma_ximize', sensitive: false },
		fullscreen: { label: '_Fullscreen', sensitive: false },
		move: { sensitive: false }, resize: { sensitive: false }, above: { active: false, sensitive: false },
		pinned: false, pin: { sensitive: false }, unpin: { sensitive: false },
		moveLeft: false, moveRight: false, moveUp: false, moveDown: false, moveWorkspace: null,
	});
	const all = xfwWindowActionMenuMoveSubmenu({ state: 0, capabilities: 0x7fff, workspace: 0, workspaces: wm.listWorkspaces(), neighbors: [false, false, false, false] });
	assert.deepEqual(all.map(i => [i.label, i.sensitive]), [['Workspace _1', false], ['Workspace _2', true]]);
	assert.equal(workspaceItemLabel(null, 0), 'Workspace _1');
	assert.equal(workspaceItemLabel('Mail', 1), 'Mail (_2)');
	assert.equal(workspaceItemLabel('a_b', 11), 'a_b');
	assert.equal(proxyMenuItemMarkup('<x>', XfwWindowState.Active), '<b><i>&lt;x&gt;</i></b>');
	assert.equal(proxyMenuItemMarkup('y', XfwWindowState.Urgent), '<b>y</b>');
});

test('layout requests lengths and sends the least recently focused windows to the overflow menu', () => {
	const p = { size: 26, nrows: 1, mode: 0, showLabels: true, maxButtonSize: 32, minButtonLength: 200, maxButtonLength: 200 };
	const child = (lastFocused, width = 150) => ({ type: ChildType.Window, visible: true, lastFocused, width, height: 24 });
	const children = [child(3), child(1), child(2), { ...child(0), type: ChildType.GroupMenu }];
	assert.deepEqual(preferredLength(p, children), { natural: 600, minimum: 20, nWindows: 3 });
	assert.deepEqual(preferredLength(p, []), { natural: 0, minimum: 0, nWindows: 0 });
	// min button length is MIN (200, 200 / 4) = 50: two fit in 120 px with the arrow
	const layout = sizeLayout(p, 3, children, { width: 120, height: 26 });
	assert.deepEqual([...layout.overflow], [1]);
	assert.equal(layout.arrowPosition, 100);
	const result = sizeAllocate(p, 3, children, { x: 0, y: 0, width: 120, height: 26 });
	assert.deepEqual(result.arrow, { x: 100, y: 0, width: 20, height: 26 });
	assert.deepEqual(result.children.slice(0, 3), [
		{ x: 0, y: 0, width: 50, height: 26 },
		{ x: OFFSCREEN, y: OFFSCREEN, width: 150, height: 24 },
		{ x: 50, y: 0, width: 50, height: 26 },
	]);
	const wide = sizeAllocate(p, 3, children, { x: 8, y: 0, width: 1000, height: 26 });
	assert.equal(wide.arrow.x, OFFSCREEN);
	assert.deepEqual(wide.children.slice(0, 3).map(a => [a.x, a.width]), [[8, 200], [208, 200], [408, 200]]);
	// icon box mode: square buttons, transposed in a vertical panel
	const icons = sizeAllocate({ ...p, showLabels: false, mode: 1, size: 30 }, 2, [child(1), child(2)], { x: 0, y: 0, width: 30, height: 300 });
	assert.deepEqual(icons.children, [{ x: 0, y: 0, width: 30, height: 30 }, { x: 0, y: 30, width: 30, height: 30 }]);
	assert.equal(sizeAllocate({ ...p, size: 0 }, 1, [child(1)], { x: 0, y: 0, width: 10, height: 10 }), null);
});

test('tasklist handle reserves eight logical pixels and draws the three upstream no-AA strokes', () => {
	assert.equal(tasklistHandleLength(true), 8);
	assert.equal(tasklistHandleLength(false), 0);
	assert.deepEqual(tasklistHandleRects(8, 26, true, 1), [8,12,16].map(y=>({x:2,y,width:4,height:1})));
	assert.deepEqual(tasklistHandleRects(8, 26, true, 2), [17,25,33].map(y=>({x:4,y,width:8,height:2})));
	assert.deepEqual(tasklistHandleRects(26, 8, false, 1), [8,12,16].map(x=>({x,y:2,width:1,height:4})));
	assert.deepEqual(tasklistHandleRects(26, 8, false, 2), [17,25,33].map(x=>({x,y:4,width:2,height:8})));
});
