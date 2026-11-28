import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PanelWindow, AutohideBehavior, AutohideState, offscreen } from './panel-window.ts';
import { cubicEaseOut } from './panel-autohide.ts';

// a PanelWindowHost with manual timers on one 1000x700 monitor; the itembar
// asks for 200x24, so a locked bottom panel is 200x25 at y 675
function setup(behavior, { speed = 25, block = 0, position = 'p=10;x=500;y=690' } = {}) {
	let now = 0, counter = 0;
	const pending = new Map();
	const log = { hidden: [], opacity: [] };
	const base = () => ({
		opacity: 1, setOpacity(o) { this.opacity = o; log.opacity.push(o); }, getOpacity() { return this.opacity; },
		classes: new Set(), setStyleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); }, hasStyleClass(c) { return this.classes.has(c); },
		setBackgroundCss() {}, themeBackgroundColor: () => ({ red: 0, green: 0, blue: 0, alpha: 1 }),
		queueResize() { host.resizeQueued = true; }, queueDraw() {}, hasRgbaVisual: () => true, screenIsComposited: () => true,
		scaleFactor: () => 1, realTime: () => now * 1000,
		schedule(fn, delay) { const id = ++counter; pending.set(id, { fn, time: now + delay }); return id; },
		cancel(id) { pending.delete(id); }, externalPlugins: () => [],
	});
	const monitor = { connector: 'Broadway-0', x: 0, y: 0, width: 1000, height: 700, primary: true };
	const host = {
		...base(), resizeQueued: false, position: { x: 0, y: 0 }, size: { width: 0, height: 0 }, visible: false, outside: true, active: null, hidden: null,
		monitors: () => [monitor], monitorAtPoint: () => monitor, screenWidth: () => 1000, screenHeight: () => 700,
		activeWindow() { return this.active; },
		childPreferredWidth: () => ({ minimum: 200, natural: 200 }), childPreferredHeight: () => ({ minimum: 24, natural: 24 }), allocateChild() {},
		setAllocation(width, height) { this.size = { width, height }; }, move(x, y) { this.position = { x, y }; },
		getPosition() { return { ...this.position }; }, getSize() { return { ...this.size }; },
		show() { this.visible = true; }, hide() { this.visible = false; }, isVisible() { return this.visible; }, isDrawable() { return this.visible; },
		grabPointer: () => true, ungrabPointer() {},
		createAutohideWindow(styleClass) {
			host.hidden = { ...base(), styleClass, visible: false, position: null, size: null, destroyed: false,
				show() { this.visible = true; }, hide() { this.visible = false; }, isVisible() { return this.visible; },
				resize(width, height) { this.size = { width, height }; }, move(x, y) { this.position = { x, y }; }, destroy() { this.destroyed = true; } };
			return host.hidden;
		},
		setStruts() {},
		providers: () => [{ setLocked() {}, setMode() {}, setScreenPosition() {}, setSize() {}, setIconSize() {}, setDarkMode() {}, setNrows() {}, emitHiddenEvent: h => log.hidden.push(h) }],
		propertyNotify() {}, popupMenu() {}, menuAction() {}, pointerIsOutside() { return this.outside; },
		styleProperty: () => undefined, setPreferDarkTheme() {}, afterDraw() {}, idle() {}, present() {},
	};
	const window = new PanelWindow(host, 1, block);
	const flush = () => { if (host.resizeQueued) { host.resizeQueued = false; window.layout(); } };
	const advance = ms => {
		const end = now + ms;
		for (;;) {
			flush();
			const next = [...pending].sort((a, b) => a[1].time - b[1].time)[0];
			if (!next || next[1].time > end) break;
			pending.delete(next[0]); now = next[1].time; next[1].fn();
		}
		flush();
		now = end;
	};
	window.setProperty('position-locked', true);
	window.setProperty('popdown-speed', speed);
	window.setProperty('position', position);
	flush();
	window.setProperty('autohide-behavior', behavior);
	flush();
	return { window, host, advance, flush, log };
}

test('cubic ease-out uses guint arithmetic', () => {
	assert.equal(cubicEaseOut(0), 0);
	assert.equal(cubicEaseOut(1), 1);
	assert.equal(cubicEaseOut(6), 126);
});

test('always autohide hides after four popdown delays and slides out', () => {
	const { window, host, advance, log } = setup(AutohideBehavior.Always);
	assert.equal(host.hidden.styleClass, 'panel-1-hidden');
	assert.equal(window.autohideState, AutohideState.PopdownSlow);
	advance(1399);
	assert.equal(window.autohideState, AutohideState.PopdownSlow);
	advance(1);
	assert.equal(window.autohideState, AutohideState.Hidden);
	assert.deepEqual(log.hidden.at(-1), true);
	// the hidden window is the 3 pixel strip at the bottom edge, as wide as
	// the panel with its left and right borders
	assert.equal(host.hidden.visible, true);
	assert.deepEqual(host.hidden.size, { width: 202, height: 3 });
	assert.deepEqual(host.hidden.position, { x: 399, y: 697 });
	assert.equal(window.floating, false);
	// the ease-out moves the panel down until it is below the screen
	advance(25 * 200);
	assert.ok(host.position.y > 700 + 25);
});

test('popup on the hidden window waits for the popup delay and can be cancelled', () => {
	const { window, advance } = setup(AutohideBehavior.Always);
	advance(1400 + 25 * 200);
	window.autohideEvent(true);
	advance(224);
	window.autohideEvent(false);
	advance(1);
	assert.equal(window.autohideState, AutohideState.Hidden);
	window.autohideEvent(true);
	advance(225);
	assert.equal(window.autohideState, AutohideState.Visible);
	window.enterNotifyEvent();
	window.leaveNotifyEvent();
	advance(1400);
	assert.equal(window.autohideState, AutohideState.Hidden);
});

test('a floating panel with a popdown speed keeps its place, with speed 0 it jumps offscreen', () => {
	// panel_window_autohide_timeout starts the ease-out when popdown_speed > 0
	// and size_allocate then skips the offscreen move; the ease-out moves only
	// edge panels and never ends for SNAP_POSITION_NONE (panel-window.c:3471, 3766)
	const floating = setup(AutohideBehavior.Always, { position: 'p=0;x=500;y=300' });
	floating.advance(1400 + 25 * 40);
	assert.equal(floating.window.autohideState, AutohideState.Hidden);
	assert.equal(floating.window.floating, true);
	assert.deepEqual(floating.host.position, { x: 399, y: 287 });
	const still = setup(AutohideBehavior.Always, { position: 'p=0;x=500;y=300', speed: 0 });
	still.advance(1400);
	assert.deepEqual(still.host.position, { x: offscreen, y: offscreen });
});

test('freeze and thaw nest, intelligent autohide follows the active window', () => {
	const { window, host, advance } = setup(AutohideBehavior.Intelligently);
	assert.equal(window.autohideState, AutohideState.Visible);
	host.active = { id: 'w', geometry: { x: 0, y: 0, width: 1000, height: 700 }, desktop: false, state: 0, monitors: [] };
	window.activeWindowChanged();
	assert.equal(window.autohideState, AutohideState.Popdown);
	window.freezeAutohide(); window.freezeAutohide();
	advance(1000);
	assert.equal(window.autohideState, AutohideState.Visible);
	window.thawAutohide();
	advance(1000);
	assert.equal(window.autohideState, AutohideState.Visible);
	window.thawAutohide();
	advance(350);
	assert.equal(window.autohideState, AutohideState.Hidden);
	const previous = { geometry: host.active.geometry, state: 0 };
	host.active.geometry = { x: 0, y: 0, width: 1000, height: 600 };
	window.xfwWindowChanged(host.active, previous);
	assert.equal(window.autohideState, AutohideState.Visible);
	// a desktop window always shows the panel
	host.active = { id: 'd', geometry: { x: 0, y: 0, width: 1000, height: 700 }, desktop: true, state: 0, monitors: [] };
	window.activeWindowChanged();
	assert.equal(window.autohideState, AutohideState.Visible);
});

test('the pointer inside the panel keeps intelligent autohide visible', () => {
	const { window, host } = setup(AutohideBehavior.Intelligently);
	host.outside = false;
	host.active = { id: 'w', geometry: { x: 0, y: 0, width: 1000, height: 700 }, desktop: false, state: 0, monitors: [] };
	window.activeWindowChanged();
	assert.equal(window.autohideState, AutohideState.Visible);
});

test('a blocked always panel starts visible and never removes the hidden window binding', () => {
	const { window, host } = setup(AutohideBehavior.Always, { block: 1 });
	assert.equal(window.autohideState, AutohideState.Visible);
	window.setProperty('leave-opacity', 40);
	assert.equal(host.hidden.opacity, 0.4);
	window.setProperty('autohide-behavior', AutohideBehavior.Never);
	assert.equal(host.hidden.destroyed, true);
	assert.equal(window.autohideWindow, null);
});

test('leave opacity is applied after the popdown delay', () => {
	const { window, host, advance } = setup(AutohideBehavior.Never);
	window.setProperty('enter-opacity', 90);
	window.setProperty('leave-opacity', 50);
	assert.equal(host.opacity, 0.5);
	window.enterNotifyEvent();
	assert.equal(host.opacity, 0.9);
	window.leaveNotifyEvent();
	advance(349);
	assert.equal(host.opacity, 0.9);
	advance(1);
	assert.equal(host.opacity, 0.5);
});
