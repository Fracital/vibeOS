import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	PanelWindow, SnapPosition, StrutsEdge, PanelBorders, Strut, controlMask, shiftMask, offscreen,
	applyBoundProperties, migrateOldProperties, panelWindowOldProperties, panelWindowNewProperties, propertyFromXfconf,
} from './panel-window.ts';
import { XfceScreenPosition } from './vgtk-panel/libxfce4panel-enums.ts';

// a PanelWindowHost with manual timers, one 1000x700 monitor and a 200x24 itembar
export function fakeHost(options = {}) {
	let now = 0, counter = 0;
	const pending = new Map();
	const log = { notify: [], struts: [], menus: [], actions: [], moves: [], classes: new Set(), css: [], shown: 0, hidden: 0 };
	const monitors = options.monitors ?? [{ connector: 'Broadway-0', x: 0, y: 0, width: 1000, height: 700, primary: true }];
	const child = options.child ?? { width: { minimum: 100, natural: 200 }, height: { minimum: 24, natural: 24 } };
	const base = (name) => ({
		setOpacity(o) { this.opacity = o; }, getOpacity() { return this.opacity ?? 1; }, opacity: 1,
		setStyleClass(c, on) { const set = this.classes; if (on) set.add(c); else set.delete(c); }, hasStyleClass(c) { return this.classes.has(c); },
		classes: new Set(), setBackgroundCss(css) { log.css.push([name, css]); }, themeBackgroundColor: () => ({ red: 0.5, green: 0.5, blue: 0.5, alpha: 1 }),
		queueResize() { host.resizeQueued = true; }, queueDraw() {}, hasRgbaVisual: () => true, screenIsComposited: () => true,
		scaleFactor: () => options.scale ?? 1, realTime: () => now * 1000,
		schedule(fn, delay) { const id = ++counter; pending.set(id, { fn, time: now + delay }); return id; },
		cancel(id) { pending.delete(id); }, externalPlugins: () => [],
	});
	const host = {
		...base('panel'), resizeQueued: false, position: { x: 0, y: 0 }, size: { width: 0, height: 0 }, visible: false, pointerOutside: true,
		active: null, providerList: [], hiddenWindow: null,
		monitors: () => monitors, monitorAtPoint: (x, y) => monitors.find(m => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ?? monitors[0],
		screenWidth: () => Math.max(...monitors.map(m => m.x + m.width)), screenHeight: () => Math.max(...monitors.map(m => m.y + m.height)),
		activeWindow() { return this.active; },
		childPreferredWidth: () => child.width, childPreferredHeight: () => child.height, allocateChild(rect) { this.child = rect; },
		setAllocation(width, height) { this.size = { width, height }; }, move(x, y) { this.position = { x, y }; log.moves.push([x, y]); },
		getPosition() { return { ...this.position }; }, getSize() { return { ...this.size }; },
		show() { this.visible = true; log.shown++; }, hide() { this.visible = false; log.hidden++; }, isVisible() { return this.visible; }, isDrawable() { return this.visible; },
		grabPointer: () => options.grab ?? true, ungrabPointer() { this.ungrabbed = true; },
		createAutohideWindow(styleClass) {
			const w = { ...base('hidden'), styleClass, visible: false, position: null, size: null, destroyed: false,
				show() { this.visible = true; }, hide() { this.visible = false; }, isVisible() { return this.visible; },
				resize(width, height) { this.size = { width, height }; }, move(x, y) { this.position = { x, y }; }, destroy() { this.destroyed = true; } };
			host.hiddenWindow = w; return w;
		},
		setStruts(s) { log.struts.push([...s]); }, providers() { return this.providerList; },
		propertyNotify(property, value, origin) { log.notify.push([property, value, origin]); },
		popupMenu(entries, event, activate, deactivate) { log.menus.push({ entries, activate, deactivate }); },
		menuAction(action) { log.actions.push(action); }, pointerIsOutside() { return this.pointerOutside; },
		styleProperty: () => undefined, setPreferDarkTheme(d) { this.dark = d; }, afterDraw(cb) { this.afterDrawCb = cb; },
		idle(cb) { this.idleCb = cb; }, present() { this.presented = true; },
	};
	const advance = (ms) => {
		const end = now + ms;
		for (;;) {
			const next = [...pending].sort((a, b) => a[1].time - b[1].time)[0];
			if (!next || next[1].time > end) break;
			pending.delete(next[0]); now = next[1].time; next[1].fn();
			flush();
		}
		now = end;
	};
	let window;
	const flush = () => { if (host.resizeQueued && window) { host.resizeQueued = false; window.layout(); } };
	const create = (id = 1, block = 0) => { window = new PanelWindow(host, id, block); return window; };
	return { host, log, advance, flush, create, pending };
}

test('position property parses like sscanf and clamps the snap position', () => {
	const { create } = fakeHost();
	const window = create();
	assert.equal(window.hasPosition(), false);
	assert.equal(window.setProperty('position', 'p=99;x=-5;y=12'), true);
	assert.equal(window.snapPosition, SnapPosition.S);
	assert.equal(window.getProperty('position'), 'p=12;x=0;y=12');
	window.setProperty('position', 'garbage');
	assert.equal(window.getProperty('position'), 'p=12;x=0;y=12');
	assert.equal(window.getId(), 1);
});

test('param specs reject out of range values like g_object_set', () => {
	const { create } = fakeHost();
	const window = create();
	assert.equal(window.setProperty('size', 129), false);
	assert.equal(window.setProperty('size', 15), false);
	assert.equal(window.size, 48);
	assert.equal(window.setProperty('nrows', 7), false);
	assert.equal(window.setProperty('autohide-behavior', 3), false);
	assert.equal(window.setProperty('length', 0), false);
	assert.equal(window.setProperty('length', 100), true);
	assert.equal(window.getProperty('length'), 100);
	// span-monitors is set only on X11
	window.setProperty('span-monitors', true);
	assert.equal(window.spanMonitors, false);
});

test('layout shows the window on its first layout and snaps it to the bottom center', () => {
	const { host, log, create, flush } = fakeHost();
	const window = create();
	applyBoundProperties(window, { position: 'p=10;x=500;y=690', length: 50, 'position-locked': true }, undefined, false, undefined);
	flush();
	assert.equal(log.shown, 1);
	assert.deepEqual(window.area, { x: 0, y: 0, width: 1000, height: 700 });
	// length 50% of 1000 with top, left and right borders
	assert.deepEqual(host.size, { width: 500, height: 25 });
	assert.deepEqual(host.position, { x: 250, y: 675 });
	assert.equal(window.borders, PanelBorders.Top | PanelBorders.Left | PanelBorders.Right);
	assert.deepEqual(host.child, { x: 1, y: 1, width: 498, height: 24 });
	assert.equal(window.lengthMax, 1000);
	assert.ok(log.notify.some(([p, v]) => p === 'length-max' && v === 1000));
});

test('unlocked panels reserve two handles and draw the 2x2 then 1x1 dots', () => {
	const { host, create, flush } = fakeHost();
	const window = create();
	window.setProperty('length', 100);
	window.setProperty('position', 'p=11;x=0;y=0');
	flush();
	// N with 100% length: only the bottom border
	assert.deepEqual(host.size, { width: 1000, height: 25 });
	assert.deepEqual(host.child, { x: 13, y: 0, width: 974, height: 24 });
	const passes = window.draw();
	assert.equal(passes[0].size, 2);
	assert.equal(passes[0].alpha, 0.5);
	assert.equal(passes[1].alpha, 0.15);
	// handle_h = 12, ys = 6: two columns, four rows, at both ends
	assert.equal(passes[0].rects.length, 2 * 2 * 4);
	assert.deepEqual(passes[0].rects[0], { x: 5, y: 6, width: 2, height: 2 });
	assert.deepEqual(passes[0].rects[1], { x: 990, y: 6, width: 2, height: 2 });
	window.setProperty('position-locked', true);
	assert.deepEqual(window.draw(), []);
});

test('struts follow the snapped edge and are cleared with autohide', () => {
	const { log, create, flush } = fakeHost();
	const window = create();
	window.setProperty('position', 'p=12;x=500;y=690');
	flush();
	assert.equal(window.strutsEdge, StrutsEdge.Bottom);
	const struts = log.struts.at(-1);
	assert.equal(struts[Strut.Bottom], 25);
	assert.equal(struts[Strut.BottomStartX], window.alloc.x);
	assert.equal(struts[Strut.BottomEndX], window.alloc.x + window.alloc.width - 1);
	window.setProperty('enable-struts', false);
	assert.equal(window.strutsEdge, StrutsEdge.None);
	assert.ok(log.struts.at(-1).every(v => v === 0));
});

test('drag moves the base point, snaps and stores the position on release', () => {
	const { host, log, create, flush } = fakeHost();
	const window = create();
	window.setProperty('position', 'p=0;x=500;y=300');
	flush();
	const press = { button: 1, press: true, onWindow: true, state: 0, time: 5, x: 3, y: 3, xRoot: 0, yRoot: 0 };
	assert.equal(window.buttonPressEvent({ ...press, onWindow: false }), false);
	assert.equal(window.buttonPressEvent(press), true);
	assert.equal(window.autohideBlock, 1);
	window.motionNotifyEvent({ x: 4, y: 4, xRoot: 3, yRoot: 698 });
	assert.equal(window.snapPosition, SnapPosition.SW);
	assert.equal(window.buttonReleaseEvent(), true);
	assert.equal(host.ungrabbed, true);
	assert.equal(window.autohideBlock, 0);
	assert.deepEqual(log.notify.at(-1), ['position', window.getPositionProperty(), 'user']);
	assert.equal(window.buttonReleaseEvent(), false);
	window.setProperty('position-locked', true);
	assert.equal(window.buttonPressEvent(press), false);
});

test('a failed grab does not start a drag', () => {
	const { create } = fakeHost({ grab: false });
	const window = create();
	assert.equal(window.buttonPressEvent({ button: 1, press: true, onWindow: true, state: 0, time: 1, x: 0, y: 0, xRoot: 0, yRoot: 0 }), false);
	assert.equal(window.grabTime, 0);
	assert.equal(window.autohideBlock, 0);
});

test('panel menu items depend on the lock, shift adds tic tac toe', () => {
	const { log, create } = fakeHost();
	const window = create();
	// panel_window_init starts locked until the xfconf lock state is known
	assert.equal(window.getLocked(), true);
	window.setLocked(false);
	const event = { button: 3, press: true, onWindow: true, state: 0, time: 1, x: 0, y: 0, xRoot: 0, yRoot: 0 };
	window.buttonPressEvent(event);
	const menu = log.menus.at(-1);
	assert.deepEqual(menu.entries.map(e => e.kind === 'separator' ? '-' : e.label), [
		'Panel', '-', 'Add _New Items...', 'Panel Pr_eferences...', '-', '_Lock Panel', '-', 'Log _Out', '-', '_Help', '_About']);
	assert.equal(window.autohideBlock, 1);
	menu.activate('lock', true);
	assert.equal(window.positionLocked, true);
	menu.activate('help');
	menu.activate('about');
	assert.deepEqual(log.actions, ['help', 'about']);
	menu.deactivate();
	assert.equal(window.autohideBlock, 0);
	window.setLocked(true);
	window.buttonPressEvent({ ...event, button: 1, state: controlMask | 0 });
	assert.deepEqual(log.menus.at(-1).entries.map(e => e.kind === 'separator' ? '-' : e.label), ['Panel', '-', 'Log _Out', '-', '_Help', '_About']);
	window.buttonPressEvent({ ...event, state: shiftMask });
	assert.equal(log.menus.at(-1).entries.at(-1).label, 'Tic Tac Toe');
});

test('screen position and provider info follow the snap position and mode', () => {
	const { host, create } = fakeHost();
	const window = create();
	const calls = [];
	host.providerList = [{
		setLocked: v => calls.push(['locked', v]), setMode: v => calls.push(['mode', v]), setScreenPosition: v => calls.push(['position', v]),
		setSize: v => calls.push(['size', v]), setIconSize: v => calls.push(['icon', v]), setDarkMode: v => calls.push(['dark', v]),
		setNrows: v => calls.push(['rows', v]), emitHiddenEvent: v => calls.push(['hidden', v]),
	}];
	window.setProperty('position', 'p=12;x=0;y=0');
	assert.deepEqual(calls.at(-1), ['position', XfceScreenPosition.S]);
	window.setProperty('mode', 1);
	assert.deepEqual(calls.slice(-2), [['mode', 1], ['position', XfceScreenPosition.FloatingV]]);
	assert.ok(host.classes.has('vertical'));
	calls.length = 0;
	window.setProviderInfo(host.providerList[0], false);
	assert.deepEqual(calls.map(c => c[0]), ['locked', 'mode', 'position', 'size', 'icon', 'dark', 'rows']);
	window.setProperty('dark-mode', true);
	assert.equal(host.dark, true);
});

test('output-name picks the monitor or hides the window', () => {
	const monitors = [
		{ connector: 'A', x: 0, y: 0, width: 800, height: 600, primary: false },
		{ connector: 'B', x: 800, y: 0, width: 1024, height: 768, primary: true },
	];
	const { host, create } = fakeHost({ monitors });
	const window = create();
	window.setProperty('position', 'p=0;x=100;y=100');
	assert.deepEqual(window.area, { x: 0, y: 0, width: 800, height: 600 });
	window.setProperty('output-name', 'Primary');
	assert.deepEqual(window.area, { x: 800, y: 0, width: 1024, height: 768 });
	// a stored monitor number matches only a monitor without connector or with the same one
	window.setProperty('output-name', 'monitor-0-A');
	assert.deepEqual(window.area, { x: 0, y: 0, width: 800, height: 600 });
	window.setProperty('output-name', 'monitor-0');
	assert.equal(host.visible, false);
	window.setProperty('output-name', 'monitor-1-A');
	assert.equal(host.visible, false);
	window.setProperty('output-name', 'B');
	assert.equal(host.visible, true);
	assert.deepEqual(window.area, { x: 800, y: 0, width: 1024, height: 768 });
});

test('bindings apply only changed values and never echo them back', () => {
	const { log, create } = fakeHost();
	const window = create();
	applyBoundProperties(window, { size: 30, 'background-rgba': [1, 0, 0, 0.5] }, undefined, false, undefined);
	assert.equal(window.size, 30);
	assert.deepEqual(window.backgroundRgba, { red: 1, green: 0, blue: 0, alpha: 0.5 });
	assert.ok(log.notify.filter(([p]) => p === 'size').every(([, , origin]) => origin === 'binding'));
	window.size = 40;
	applyBoundProperties(window, { size: 30 }, { size: 30 }, false, false);
	assert.equal(window.size, 40);
	assert.equal(propertyFromXfconf('background-rgba', [1, 2]), undefined);
});

test('scale factor changes bump the size by one until the next draw', () => {
	const { host, create } = fakeHost();
	const window = create();
	window.scaleChanged();
	assert.equal(window.size, 49);
	host.afterDrawCb();
	assert.equal(window.size, 48);
});

test('old autohide and disable-struts properties migrate once', async () => {
	const store = new Map([['/panels/panel-1/autohide', true], ['/panels/panel-1/disable-struts', true], ['/panels/panel-2/disable-struts', false], ['/panels/panel-2/enable-struts', false]]);
	const channel = {
		hasProperty: async p => store.has(p), getProperty: async p => store.get(p),
		setProperty: async (p, v) => { store.set(p, v); }, resetProperty: async p => { store.delete(p); },
	};
	await migrateOldProperties(channel, '/panels/panel-1', panelWindowOldProperties, panelWindowNewProperties);
	assert.equal(store.get('/panels/panel-1/autohide-behavior'), 2);
	assert.equal(store.get('/panels/panel-1/enable-struts'), false);
	assert.equal(store.has('/panels/panel-1/autohide'), false);
	await migrateOldProperties(channel, '/panels/panel-2', panelWindowOldProperties, panelWindowNewProperties);
	assert.equal(store.has('/panels/panel-2/disable-struts'), false);
	assert.equal(store.get('/panels/panel-2/enable-struts'), false);
});

test('panel geometry uses snap positions, integer centering and monitor offsets', () => {
	const { create } = fakeHost({ monitors: [{ connector: 'M', x: 100, y: 50, width: 1001, height: 701, primary: true }] });
	const window = create();
	window.setProperty('position', 'p=6;x=-30;y=40');
	assert.equal(window.baseX, 0);
	assert.deepEqual(window.area, { x: 100, y: 50, width: 1001, height: 701 });
	assert.deepEqual(window.sizeAllocateSetXy(200, 26), { x: 100, y: 50 });
	window.setProperty('position', 'p=10;x=0;y=0');
	assert.deepEqual(window.sizeAllocateSetXy(200, 48), { x: 500, y: 703 });
});

test('struts and borders for top, bottom, vertical and autohidden panels', () => {
	const { create } = fakeHost();
	const window = create();
	window.snapPosition = SnapPosition.N;
	window.length = 1;
	assert.equal(window.screenStrutsEdge(), StrutsEdge.Top);
	assert.equal(window.computeBorders(), PanelBorders.Bottom);
	window.snapPosition = SnapPosition.SC;
	assert.equal(window.screenStrutsEdge(), StrutsEdge.Bottom);
	window.autohideBehavior = 1;
	assert.equal(window.screenStrutsEdge(), StrutsEdge.None);
	window.autohideBehavior = 0;
	window.mode = 1;
	window.snapPosition = SnapPosition.WC;
	assert.equal(window.screenStrutsEdge(), StrutsEdge.Left);
	assert.equal(window.computeBorders(), PanelBorders.Right);
	window.strutsEnabled = false;
	assert.equal(window.screenStrutsEdge(), StrutsEdge.None);
});

test('snap gravity respects offset and border compensation', () => {
	const { create } = fakeHost({ monitors: [{ connector: 'M', x: 100, y: 50, width: 1000, height: 700, primary: true }] });
	const window = create();
	window.area = { x: 100, y: 50, width: 1000, height: 700 };
	window.setBorders(window.computeBorders());
	window.alloc = { x: 500, y: 52, width: 200, height: 26 };
	assert.equal(window.snapPositionCompute(), SnapPosition.NC);
	window.alloc = { x: 100, y: 50, width: 200, height: 26 };
	assert.equal(window.snapPositionCompute(), SnapPosition.NW);
	window.alloc = { x: 350, y: 350, width: 200, height: 26 };
	assert.equal(window.snapPositionCompute(), SnapPosition.None);
});

test('unlocked panel drag clamps, snaps and persists on release', () => {
	const { create, flush } = fakeHost({ child: { width: { minimum: 172, natural: 172 }, height: { minimum: 25, natural: 25 } } });
	const window = create();
	window.setProperty('position', 'p=9;x=500;y=13');
	flush();
	assert.deepEqual(window.alloc, { x: 400, y: 0, width: 200, height: 26 });
	assert.equal(window.buttonPressEvent({ button: 1, press: true, onWindow: true, state: 0, time: 100, x: 5, y: 12, xRoot: 405, yRoot: 12 }), true);
	assert.equal(window.motionNotifyEvent({ x: 5, y: 12, xRoot: 405, yRoot: 685 }), true);
	assert.equal(window.alloc.y, 673);
	assert.equal(window.snapPosition, SnapPosition.SC);
	assert.equal(window.buttonReleaseEvent(), true);
	assert.equal(window.getPositionProperty(), 'p=10;x=500;y=686');
	assert.equal(window.motionNotifyEvent({ x: 1, y: 1, xRoot: 20, yRoot: 20 }), false);
});

test('panel size request and child allocation include handles and borders', () => {
	const { host, create } = fakeHost({ child: { width: { minimum: 40, natural: 100 }, height: { minimum: 26, natural: 26 } } });
	const window = create();
	window.setProperty('length', 100);
	window.setProperty('position', 'p=11;x=0;y=0');
	assert.deepEqual(window.getPreferredWidth(), { minimum: 1000, natural: 1000 });
	assert.deepEqual(window.getPreferredHeight(), { minimum: 27, natural: 27 });
	window.layout();
	assert.deepEqual(host.child, { x: 13, y: 0, width: 974, height: 26 });
	window.setProperty('position-locked', true);
	window.layout();
	assert.deepEqual(host.child, { x: 0, y: 0, width: 1000, height: 26 });
});

test('delete-event is refused and focus presents the window', () => {
	const { host, create } = fakeHost();
	const window = create();
	assert.equal(window.deleteEvent(), true);
	window.focus();
	assert.equal(host.presented, true);
	window.dispose();
	assert.ok(offscreen < 0);
});
