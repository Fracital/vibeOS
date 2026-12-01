import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { XfcePanelPlugin, panelPluginIconSize } from './vgtk-panel/xfce-panel-plugin.ts';
import { GtkArrowType, XfcePanelPluginMode, XfceScreenPosition, xfceScreenPositionIsFloating } from './vgtk-panel/libxfce4panel-enums.ts';
import {
	XfcePanelPluginProviderSignal as Sig, PROVIDER_SIGNAL, dispatchProviderSignal, xfcePanelPluginProviderRemoteEvent,
	xfcePanelPluginProviderEmitSignal,
} from './vgtk-panel/provider.ts';
import { PanelPluginMetrics, PanelPluginMode } from './vgtk-panel/panel-plugin.ts';
import { XfceResourceType, xfceResourceDirs, xfceResourceLookup, xfceResourceSaveLocation } from './vgtk-panel/xfce-resource.ts';
import { ArrowButtonBlink, arrowButtonArrow, arrowButtonChildAllocation, arrowButtonPreferredWidth, arrowButtonPreferredHeight, MAX_BLINKING_COUNT } from './vgtk-panel/xfce-arrow-button.ts';
import { XfcePanelImage, xfcePanelImageScalePixbuf } from './vgtk-panel/xfce-panel-image.ts';
import { xfcePanelGetChannelName, xfcePanelPixbufScaledSize, xfcePanelPixbufFromSourceAtSizeAndScale } from './vgtk-panel/xfce-panel-convenience.ts';
import { libxfce4panelCheckVersion, libxfce4panelCheckVersionMacro } from './vgtk-panel/libxfce4panel-config.ts';

function plugin(props = {}) {
	const p = new XfcePanelPlugin({ name: 'clock', 'unique-id': 7, 'display-name': 'Clock', ...props });
	p.inToplevel = true;
	const signals = [];
	p.connect(PROVIDER_SIGNAL, (_p, s) => signals.push(s));
	return { p, signals };
}

class FakeMenu {
	constructor() { this.handlers = new Map(); this.next = 1; this.popups = []; this.visible = false; this.items = {}; }
	connect(name, cb) { const id = this.next++; this.handlers.set(id, { name, cb }); return id; }
	disconnect(id) { this.handlers.delete(id); }
	emit(name) { for (const h of [...this.handlers.values()]) if (h.name === name) h.cb(this); }
	popupAtPointer(event) { this.popups.push(['pointer', event]); this.visible = true; }
	popupAtWidget(widget, a, b) { this.popups.push(['widget', widget, a, b]); this.visible = true; }
	setItemVisible(id, v) { this.items[id] = { ...this.items[id], visible: v }; }
	setItemSensitive(id, s) { this.items[id] = { ...this.items[id], sensitive: s }; }
	isVisible() { return this.visible; }
	detach() { this.detached = true; }
}

test('construct properties set theming classes, widget name and read-only getters', () => {
	const { p } = plugin({ arguments: ['a.desktop'] });
	assert.deepEqual([...p.styleClasses], ['panel-plugin', 'clock']);
	assert.equal(p.widgetName, 'clock-7');
	assert.equal(p.getDisplayName(), 'Clock');
	assert.equal(new XfcePanelPlugin({ name: 'pager', 'unique-id': 2 }).getDisplayName(), 'pager');
	assert.equal(p.getPropertyBase(), '/plugins/plugin-7');
	assert.deepEqual(p.getArguments(), ['a.desktop']);
	assert.equal(p.getLocked(), true);
	assert.equal(p.getSize(), 16);
	p.setProperty('name', 'other');
	p.setProperty('size', 99);
	assert.equal(p.getName(), 'clock');
	assert.equal(p.getProperty('size'), 0);
});

test('set_size emits size-changed with the true-handled accumulator and falls back to a square request', () => {
	const { p } = plugin();
	const seen = [];
	p.connect('size-changed', (_p, size) => { seen.push(['a', size]); return false; });
	p.setSize(30);
	assert.deepEqual(seen, [['a', 30]]);
	assert.equal(p.getProperty('width-request'), 30);
	assert.equal(p.getProperty('height-request'), 30);
	p.connect('size-changed', (_p, size) => { seen.push(['b', size]); return true; });
	p.connect('size-changed', () => { seen.push(['c']); return false; });
	p.setNrows(2);
	// nrows forces a size emission with the multiplied size; c never runs
	assert.deepEqual(seen.slice(1), [['a', 60], ['b', 60]]);
	assert.equal(p.getProperty('width-request'), 30);
	assert.equal(p.getProperty('size'), 60);
	assert.equal(p.getNrows(), 2);
	p.setIconSize(20);
	assert.equal(p.getIconSize(), 20);
	// set_icon_size forces a size emission too (size -1)
	assert.deepEqual(seen.slice(3), [['a', 60], ['b', 60]]);
});

test('icon size steps match xfce_panel_plugin_get_icon_size', () => {
	assert.deepEqual([16, 20, 24, 28, 32, 36, 41, 42, 48].map(s => panelPluginIconSize(s, 1, 0)), [12, 16, 16, 24, 24, 32, 32, 38, 44]);
	assert.equal(panelPluginIconSize(26, 2, 0), 16);
	assert.equal(new PanelPluginMetrics(48, 1, 0, PanelPluginMode.Horizontal).getIconSize(), 44);
	assert.equal(PanelPluginMode.Deskbar, XfcePanelPluginMode.Deskbar);
});

test('set_mode emits mode-changed and orientation-changed only when the orientation flips', () => {
	const { p } = plugin();
	const events = [];
	for (const s of ['mode-changed', 'orientation-changed', 'notify::mode', 'notify::orientation']) p.connect(s, (_p, v) => events.push([s, v]));
	p.setMode(XfcePanelPluginMode.Vertical);
	p.setMode(XfcePanelPluginMode.Deskbar);
	p.setMode(XfcePanelPluginMode.Deskbar);
	assert.deepEqual(events, [
		['mode-changed', 1], ['notify::mode', 'mode'], ['orientation-changed', 'vertical'], ['notify::orientation', 'orientation'],
		['mode-changed', 2], ['notify::mode', 'mode'],
	]);
});

test('screen position re-emits for floating positions and hidden-event only on change', () => {
	const { p } = plugin();
	const events = [];
	p.connect('screen-position-changed', (_p, v) => events.push(v));
	p.connect('hidden-event', (_p, v) => events.push('hidden:' + v));
	p.setScreenPosition(XfceScreenPosition.S);
	p.setScreenPosition(XfceScreenPosition.S);
	p.setScreenPosition(XfceScreenPosition.FloatingH);
	p.setScreenPosition(XfceScreenPosition.FloatingH);
	p.hiddenEvent(true); p.hiddenEvent(true); p.hiddenEvent(false);
	assert.deepEqual(events, [11, 13, 13, 'hidden:true', 'hidden:false']);
	assert.equal(xfceScreenPositionIsFloating(XfceScreenPosition.None), true);
});

test('provider signals need a toplevel; expand, small and shrink and the autohide counter', () => {
	const { p, signals } = plugin();
	p.inToplevel = false;
	p.setExpand(true);
	assert.deepEqual(signals, []);
	p.inToplevel = true;
	p.setExpand(false); p.setSmall(true); p.setSmall(true); p.setShrink(true);
	p.blockAutohide(true); p.blockAutohide(true); p.blockAutohide(false); p.blockAutohide(false); p.blockAutohide(false);
	assert.deepEqual(signals, [Sig.CollapsePlugin, Sig.SmallPlugin, Sig.ShrinkPlugin, Sig.LockPanel, Sig.UnlockPanel]);
	p.setProperty('expand', true);
	assert.equal(p.getExpand(), true);
});

test('locked plugin menu has only the title, custom items and the Panel submenu', () => {
	const { p } = plugin();
	const custom = new (class extends Object { connect() { return 0; } })();
	p.menuInsertItem(custom);
	const menu = p.menuGet();
	assert.deepEqual(menu.entries.map(e => e.kind === 'item' ? e.label : e.kind), ['Clock', 'custom', 'separator', 'Pane_l']);
	assert.deepEqual(menu.entries[3].submenu.map(e => e.kind === 'item' ? e.label : e.kind), ['Log _Out', 'separator', '_Help', 'About']);
	assert.equal(menu.entries[0].sensitive, false);
});

test('unlocked menu order, show-configure flag and block_menu sensitivity', () => {
	const { p, signals } = plugin();
	const widgets = [];
	p.menuFactory = () => { const m = new FakeMenu(); widgets.push(m); return m; };
	p.setLocked(false);
	p.menuShowConfigure();
	const menu = p.menuGet();
	assert.deepEqual(menu.entries.map(e => e.kind === 'item' ? e.label + (e.visible ? '' : '(hidden)') : e.kind),
		['Clock', 'separator', '_Properties', '_About(hidden)', '_Move', 'separator', '_Remove', 'separator', 'Pane_l']);
	assert.deepEqual(menu.entries.at(-1).submenu.map(e => e.kind === 'item' ? e.label : e.kind),
		['Add _New Items...', 'Panel Pr_eferences...', 'separator', 'Log _Out', 'separator', '_Help', 'About']);
	assert.equal(menu.entries[4].icon, 'go-next');
	// menu_get registered the menu: the panel is locked until it goes down
	assert.deepEqual(signals, [Sig.ShowConfigure, Sig.LockPanel]);
	widgets[0].emit('deactivate');
	widgets[0].emit('hide');
	assert.deepEqual(signals.slice(2), [Sig.UnlockPanel]);

	p.blockMenu();
	assert.equal(p.buttonPressEvent({ button: 3, ctrlKey: false, shiftKey: true, altKey: false, metaKey: false, clientX: 5, clientY: 6 }), true);
	assert.equal(widgets.length, 1);
	assert.deepEqual(widgets[0].items.properties, { sensitive: false });
	assert.equal(widgets[0].popups[0][0], 'pointer');
	widgets[0].emit('deactivate');
	p.unblockMenu();
	assert.equal(p.buttonPressEvent({ button: 1, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }), true);
	assert.deepEqual(widgets[0].items.properties, { sensitive: true });
	assert.equal(p.buttonPressEvent({ button: 1, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }), false);
	assert.equal(p.buttonPressEvent({ button: 2, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }), false);

	// show_about with an existing menu shows the item
	p.menuShowAbout();
	assert.deepEqual(widgets[0].items.about, { visible: true });
	// locking destroys a menu that is not popped up
	widgets[0].visible = false;
	p.setLocked(true);
	assert.equal(widgets[0].detached, true);
	assert.equal(p.menu, null);
});

test('menu items emit the panel provider signals and Properties emits configure-plugin', async () => {
	const { p, signals } = plugin();
	p.setLocked(false);
	p.menuShowConfigure();
	let configured = 0;
	p.connect('configure-plugin', () => configured++);
	const menu = p.menuGet();
	const byLabel = label => [...menu.entries, ...menu.entries.at(-1).submenu].find(e => e.label === label);
	byLabel('_Properties').activate();
	byLabel('Add _New Items...').activate();
	byLabel('Panel Pr_eferences...').activate();
	byLabel('Log _Out').activate();
	byLabel('_Help').activate();
	byLabel('About').activate();
	byLabel('_Move').activate();
	await new Promise(resolve => setTimeout(resolve, 5));
	assert.equal(configured, 1);
	assert.deepEqual(signals.slice(1), [Sig.AddNewItems, Sig.PanelPreferences, Sig.PanelLogout, Sig.PanelHelp, Sig.PanelAbout, Sig.MovePlugin]);
	// block_menu keeps Properties from opening
	p.blockMenu();
	p.showConfigure();
	assert.equal(configured, 1);
});

test('Remove asks with the libxfce4panel text and keeps the autohide lock balanced', async () => {
	const { p, signals } = plugin();
	const requests = [];
	let answer = false;
	p.dialogConfirm = async request => { requests.push(request); return answer; };
	await p.menuRemove();
	answer = true;
	p.askRemove();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(requests[0], {
		stockId: 'list-remove', confirmLabel: 'Remove',
		secondaryText: 'Removing the item from the panel also means its configuration will be lost.',
		primaryText: 'Are you sure that you want to remove "Clock"?',
	});
	assert.deepEqual(signals, [Sig.LockPanel, Sig.UnlockPanel, Sig.LockPanel, Sig.UnlockPanel, Sig.RemovePlugin]);
});

test('save and removed are suppressed while locked', () => {
	const { p } = plugin();
	const events = [];
	p.connect('save', () => events.push('save'));
	p.connect('removed', () => events.push('removed'));
	p.save(); p.removed();
	p.setLocked(false);
	p.save(); p.removed();
	p.blockMenu(); p.save();
	assert.deepEqual(events, ['save', 'removed']);
});

test('remote events: placeholder value becomes NULL and the last handler result is returned', () => {
	const { p } = plugin();
	const seen = [];
	assert.equal(xfcePanelPluginProviderRemoteEvent(p, 'popup', { signature: 'y', value: 0 }), false);
	p.connect('remote-event', (_p, name, value) => { seen.push([name, value]); return true; });
	assert.equal(xfcePanelPluginProviderRemoteEvent(p, 'popup', { signature: 'y', value: 0 }), true);
	assert.equal(xfcePanelPluginProviderRemoteEvent(p, 'show', { signature: 'b', value: true }), true);
	assert.deepEqual(seen, [['popup', null], ['show', { signature: 'b', value: true }]]);
});

test('object plugins run construct once on realize and only then take provider calls', () => {
	class Constructed extends XfcePanelPlugin {
		constructor() { super({ name: 'x', 'unique-id': 3 }); this.constructs = 0; }
		construct() { this.constructs++; }
		onSave() { this.saved = true; }
	}
	const p = new Constructed();
	p.setLocked(false);
	p.setSize(20);
	p.save();
	assert.equal(p.getProperty('size'), 0);
	assert.equal(p.saved, undefined);
	p.realize(); p.realize();
	assert.equal(p.constructs, 1);
	p.setSize(20); p.save();
	assert.equal(p.getProperty('size'), 20);
	assert.equal(p.saved, true);
	let freed = 0;
	p.connect('free-data', () => freed++);
	let closed = 0;
	p.takeWindow({ destroy: () => closed++ });
	p.destroy();
	assert.equal(closed, 1);
	assert.equal(freed, 1);
});

test('arrow type, popup anchors and position_widget clamping', () => {
	const { p } = plugin();
	const cases = [[XfceScreenPosition.N, GtkArrowType.Down], [XfceScreenPosition.SwH, GtkArrowType.Up], [XfceScreenPosition.W, GtkArrowType.Right], [XfceScreenPosition.SeV, GtkArrowType.Left]];
	for (const [position, arrow] of cases) { p.setScreenPosition(position); assert.equal(p.arrowType(), arrow); }
	p.setScreenPosition(XfceScreenPosition.FloatingH);
	assert.equal(p.arrowType(), GtkArrowType.None);
	const monitor = { x: 0, y: 0, width: 1000, height: 800 };
	p.windowGeometry = () => ({ x: 10, y: 500, monitor });
	assert.equal(p.arrowType(), GtkArrowType.Up);
	p.setScreenPosition(XfceScreenPosition.FloatingV);
	assert.equal(p.arrowType(), GtkArrowType.Right);

	p.setScreenPosition(XfceScreenPosition.S);
	const request = { requisition: { width: 200, height: 300 }, toplevel: { x: 900, y: 770 }, allocation: { x: 20, y: 2, width: 30, height: 26 }, monitor };
	assert.deepEqual(p.positionWidget(request), { x: 800, y: 472 });
	p.setScreenPosition(XfceScreenPosition.N);
	assert.deepEqual(p.positionWidget({ ...request, toplevel: { x: -50, y: 0 } }), { x: 0, y: 28 });

	const menu = new FakeMenu();
	p.popupMenu(menu, 'button', undefined);
	p.setScreenPosition(XfceScreenPosition.E);
	p.popupMenu(menu, 'button', undefined);
	p.popupMenu(menu, null, undefined);
	assert.deepEqual(menu.popups, [['widget', 'button', 'south-west', 'north-west'], ['widget', 'button', 'north-west', 'north-east'], ['pointer', undefined]]);
});

// a GtkWindow as xfce_panel_plugin_popup_window uses it
class FakeWindow {
	constructor() { this.handlers = new Map(); this.next = 1; this.props = { visible: false }; this.moves = []; }
	connect(name, cb) { const id = this.next++; this.handlers.set(id, { name, cb }); return id; }
	disconnect(id) { this.handlers.delete(id); }
	emit(name, ...args) { let r; for (const h of [...this.handlers.values()]) if (h.name === name) r = h.cb(this, ...args); return r; }
	getProperty(name) { return this.props[name]; }
	setProperty(name, value) { this.props[name] = value; }
	show() { if (!this.props.visible) { this.props.visible = true; this.emit('show'); } }
	hide() { if (this.props.visible) { this.props.visible = false; this.emit('hide'); } }
	move(x, y) { this.moves.push([x, y]); }
}

test('popup_window: hints, position at the plugin, grab, Escape and outside press hide it, autohide blocked while shown', async () => {
	const { p, signals } = plugin();
	p.setScreenPosition(XfceScreenPosition.S);
	const monitor = { x: 0, y: 0, width: 1000, height: 800 };
	const calls = [];
	let grabs = 0;
	p.popupHost = {
		realize: window => calls.push(['realize', window]),
		measure: (_window, widget) => (calls.push(['measure', widget]), { requisition: { width: 220, height: 180 }, toplevel: { x: 0, y: 774 }, allocation: { x: 900, y: 0, width: 80, height: 26 }, monitor }),
		// the first two tries fail, as an X11 grab can right after mapping
		seatGrab: () => ++grabs < 3 ? null : () => calls.push(['ungrab']),
		windowAtPosition: event => event.over,
	};
	const window = new FakeWindow();
	p.popupWindow(window, null);
	assert.deepEqual(['type-hint', 'decorated', 'resizable', 'skip-taskbar-hint', 'skip-pager-hint', 'keep-above', 'sticky'].map(k => window.props[k]),
		['utility', false, false, true, true, true, true]);
	assert.equal(window.props.visible, true);
	assert.equal(grabs, 3);
	assert.deepEqual(window.moves, [[780, 594]]);
	assert.deepEqual(signals, [Sig.LockPanel]);
	// the idle reposition runs once more
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(window.moves, [[780, 594], [780, 594]]);
	// a second popup of a shown window is ignored
	p.popupWindow(window, null);
	assert.equal(calls.filter(c => c[0] === 'realize').length, 1);

	assert.equal(window.emit('key-press-event', { key: 'a' }), false);
	assert.equal(window.emit('button-press-event', { over: window }), false);
	assert.equal(window.props.visible, true);
	assert.equal(window.emit('button-press-event', { over: null }), true);
	assert.equal(window.props.visible, false);
	assert.deepEqual(signals, [Sig.LockPanel, Sig.UnlockPanel]);
	assert.deepEqual(calls.at(-1), ['ungrab']);
	// hide disconnected the handlers
	assert.equal(window.handlers.size, 0);

	p.popupWindow(window, 'attach');
	assert.deepEqual(calls.filter(c => c[0] === 'measure').at(-1), ['measure', 'attach']);
	assert.equal(window.emit('key-press-event', { key: 'Escape' }), true);
	assert.equal(window.props.visible, false);
	// a press on another toplevel of the process hides it too
	p.popupWindow(window, null);
	assert.equal(window.emit('button-press-event', { over: {} }), true);
	assert.equal(window.props.visible, false);
	// free-data with the window up releases the lock before the plugin goes
	p.popupWindow(window, null);
	p.hidePopupWindows();
	assert.equal(window.props.visible, false);
	assert.deepEqual(signals.slice(-2), [Sig.LockPanel, Sig.UnlockPanel]);
	assert.equal(signals.filter(s => s === Sig.LockPanel).length, signals.filter(s => s === Sig.UnlockPanel).length);
});

test('dispatchProviderSignal maps the panel-application cases onto callbacks', () => {
	const { p } = plugin();
	const calls = [];
	const callbacks = {
		setExpand: (_p, v) => calls.push(['expand', v]), setSmall: (_p, v) => calls.push(['small', v]),
		lockPanel: () => calls.push('lock'), removePlugin: () => calls.push('remove'),
		unhandled: (_p, s) => calls.push(['unhandled', s]),
	};
	p.connect(PROVIDER_SIGNAL, (_p, s) => dispatchProviderSignal(p, s, callbacks));
	p.setExpand(true); p.setSmall(true); p.blockAutohide(true); p.remove();
	xfcePanelPluginProviderEmitSignal(p, Sig.ShowConfigure);
	p.menuPanelLogout();
	assert.deepEqual(calls, [['expand', true], ['small', true], 'lock', 'remove', ['unhandled', Sig.PanelLogout]]);
});

test('rc file lookup follows the XDG config directories and save_location creates the parent', async () => {
	const files = new Set(['/etc/xdg/xfce4/panel/clock-7.rc']);
	const made = [];
	const services = {
		env: { HOME: '/home/u', XDG_CONFIG_DIRS: '/etc/xdg/:relative' },
		fs: {
			stat: async path => { if (files.has(path)) return { directory: false }; throw Error('ENOENT'); },
			mkdir: async (path, recursive) => { made.push([path, recursive]); },
		},
	};
	assert.deepEqual(xfceResourceDirs(services, XfceResourceType.Config), ['/home/u/.config', '/etc/xdg']);
	assert.deepEqual(xfceResourceDirs({ env: {} }, XfceResourceType.Data), ['//.local/share', '/usr/share', '/usr/local/share']);
	const { p } = plugin();
	assert.equal(await p.lookupRcFile(services), '/etc/xdg/xfce4/panel/clock-7.rc');
	files.add('/home/u/.config/xfce4/panel/clock-7.rc');
	assert.equal(await p.lookupRcFile(services), '/home/u/.config/xfce4/panel/clock-7.rc');
	assert.equal(await p.saveLocation(services, true), '/home/u/.config/xfce4/panel/clock-7.rc');
	assert.deepEqual(made, [['/home/u/.config/xfce4/panel', true]]);
	assert.equal(await xfceResourceLookup(services, XfceResourceType.Config, 'missing.rc'), null);
	assert.equal(await xfceResourceSaveLocation(services, XfceResourceType.Config, '', false), '/home/u/.config');
});

test('arrow button geometry follows draw, preferred size and size_allocate', () => {
	const zero = { top: 0, right: 0, bottom: 0, left: 0 };
	const pad = { top: 2, right: 3, bottom: 2, left: 3 };
	assert.deepEqual(arrowButtonArrow(GtkArrowType.Up, { width: 20, height: 26 }, pad, zero, false), { x: 6, y: 9, width: 8, angle: 0 });
	assert.deepEqual(arrowButtonArrow(GtkArrowType.Down, { width: 40, height: 26 }, pad, { ...zero, left: 1 }, true), { x: 4, y: 9, width: 8, angle: Math.PI });
	assert.deepEqual(arrowButtonArrow(GtkArrowType.Right, { width: 40, height: 26 }, pad, zero, true), { x: 16, y: 2, width: 8, angle: Math.PI / 2 });
	assert.equal(arrowButtonArrow(GtkArrowType.Left, { width: 5, height: 5 }, pad, zero, false), undefined);
	assert.equal(arrowButtonArrow(GtkArrowType.None, { width: 50, height: 50 }, pad, zero, false), undefined);
	assert.deepEqual(arrowButtonPreferredWidth(GtkArrowType.Up, { minimum: 10, natural: 20 }, pad, zero), { minimum: 10, natural: 28 });
	assert.deepEqual(arrowButtonPreferredWidth(GtkArrowType.Left, { minimum: 10, natural: 20 }, pad, zero), { minimum: 10, natural: 20 });
	assert.deepEqual(arrowButtonPreferredHeight(GtkArrowType.Left, undefined, pad, { ...zero, top: 1, bottom: 1 }), { minimum: 14, natural: 14 });
	assert.deepEqual(arrowButtonPreferredHeight(GtkArrowType.None, undefined, pad, zero), { minimum: 0, natural: 0 });
	assert.deepEqual(arrowButtonChildAllocation(GtkArrowType.Down, { x: 2, y: 2, width: 30, height: 20 }), { x: 10, y: 2, width: 22, height: 20 });
	assert.deepEqual(arrowButtonChildAllocation(GtkArrowType.Right, { x: 2, y: 2, width: 30, height: 20 }), { x: 2, y: 10, width: 30, height: 12 });
});

test('arrow button blinking toggles suggested-action every 500 ms and releases the panel lock', () => {
	mock.timers.enable({ apis: ['setInterval'] });
	try {
		const classes = new Set();
		const locks = [];
		let relief = 'none';
		const blink = new ArrowButtonBlink({
			hasClass: n => classes.has(n), addClass: n => classes.add(n), removeClass: n => classes.delete(n),
			getRelief: () => relief, setRelief: r => { relief = r; },
			plugin: { blockAutohide: b => locks.push(b) },
		});
		blink.setBlinking(true);
		assert.equal(classes.has('suggested-action'), true);
		assert.equal(relief, 'normal');
		blink.setBlinking(true);
		mock.timers.tick(500);
		assert.equal(classes.has('suggested-action'), false);
		mock.timers.tick(500 * MAX_BLINKING_COUNT);
		// the timeout ran out: lock released, the class stays as last toggled
		assert.deepEqual(locks, [true, false]);
		assert.equal(blink.getBlinking(), classes.has('suggested-action'));
		blink.setBlinking(false);
		assert.equal(classes.size, 0);
		assert.equal(relief, 'none');
		blink.setBlinking(true);
		blink.dispose();
		assert.deepEqual(locks, [true, false, true, false]);
	} finally {
		mock.timers.reset();
	}
});

test('panel image scales pixbufs, rounds forced icon sizes and centers the cache', async () => {
	assert.deepEqual(xfcePanelImageScalePixbuf({ width: 300, height: 150 }, 128, 128), { width: 128, height: 64 });
	assert.equal(xfcePanelImageScalePixbuf({ width: 3, height: 3 }, 0, 4), null);
	const image = new XfcePanelImage({ pixbuf: { width: 256, height: 256, url: 'u' } });
	assert.deepEqual(image.getPreferredWidth(), { minimum: 0, natural: 128 });
	image.parentWidget = { isButton: true, canFocus: false };
	assert.deepEqual(image.getPreferredHeight(), { minimum: 0, natural: 124 });
	image.sizeAllocate({ x: 0, y: 0, width: 40, height: 30 });
	assert.deepEqual(image.draw(), { x: 5, y: 0, pixbuf: { width: 30, height: 30, url: 'u' }, insensitive: false });

	const requests = [];
	const icon = new XfcePanelImage({ source: 'firefox', size: 20 });
	icon.sourceLoader = (source, w, h) => { requests.push([source, w, h]); return { width: w, height: h }; };
	icon.styleUpdated(true);
	icon.sizeAllocate({ x: 0, y: 0, width: 20, height: 20 });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(requests, [['firefox', 16, 16]]);
	assert.deepEqual(icon.getPreferredWidth(), { minimum: 20, natural: 20 });
	icon.setFromSource(null);
	assert.equal(icon.draw(), null);
});

test('convenience channel name and pixbuf lookup with fallbacks', async () => {
	assert.equal(xfcePanelGetChannelName({}), 'xfce4-panel');
	assert.equal(xfcePanelGetChannelName({ XFCE_PANEL_CHANNEL_NAME: 'test' }), 'test');
	assert.deepEqual(xfcePanelPixbufScaledSize(64, 32, 24, 24, 2), { width: 48, height: 24 });
	assert.deepEqual(xfcePanelPixbufScaledSize(16, 16, 24, 24, 1), { width: 16, height: 16 });

	const png = new Uint8Array(24);
	png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	new DataView(png.buffer).setUint32(16, 100);
	new DataView(png.buffer).setUint32(20, 50);
	const lookups = [];
	const services = {
		env: {},
		icons: { lookup: async (name, size, scale) => { lookups.push([name, size, scale]); return name === 'image-missing' ? { path: '/m.png', url: 'blob:m', size, scale } : undefined; } },
		fs: {
			readFile: async path => { if (path === '/p.png') return png; throw Error('ENOENT'); },
			openUrl: async path => ({ url: 'blob:' + path, releaseId: 'r' }),
			stat: async () => { throw Error('ENOENT'); }, mkdir: async () => {},
		},
	};
	assert.deepEqual(await xfcePanelPixbufFromSourceAtSizeAndScale(services, '/p.png', 32, 32, 1), { url: 'blob:/p.png', path: '/p.png', releaseId: 'r', width: 32, height: 16 });
	assert.deepEqual(await xfcePanelPixbufFromSourceAtSizeAndScale(services, 'nothing', 24, 16, 2), { url: 'blob:m', path: '/m.png', width: 32, height: 32 });
	assert.deepEqual(lookups, [['nothing', 16, 2], ['image-missing', 16, 2]]);
});

test('libxfce4panel version checks', () => {
	assert.equal(libxfce4panelCheckVersion(4, 21, 3), null);
	assert.equal(libxfce4panelCheckVersion(4, 21, 4), 'Xfce Panel version too old (micro mismatch)');
	assert.equal(libxfce4panelCheckVersion(4, 22, 0), 'Xfce Panel version too old (minor mismatch)');
	assert.equal(libxfce4panelCheckVersion(3, 0, 0), 'Xfce Panel version too new (major mismatch)');
	assert.equal(libxfce4panelCheckVersion(4, 8, 9), null);
	assert.equal(libxfce4panelCheckVersionMacro(4, 20, 0), true);
	assert.equal(libxfce4panelCheckVersionMacro(4, 21, 4), false);
});
