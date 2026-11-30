import test from 'node:test';
import assert from 'node:assert/strict';
import { XfdesktopIconView, xfceGdkPixbufScaleDown, GDK_BUTTON1_MASK } from '../../xfdesktop-icon-view.ts';
import { XfdesktopIconViewListModel } from '../../icon-view-support.ts';
import { fixedPitchMeasurer } from '../../xfdesktop-cell-renderer-icon-label.ts';
import { buildGridParams } from '../../icon-view.ts';

const SHIFT = 1, CONTROL = 4;

function fakeBackend(overrides = {}) {
	const log = [];
	return {
		log,
		measurer: fixedPitchMeasurer(8, 16),
		getDirection: () => 'ltr',
		getScaleFactor: () => 1,
		styleGet: () => ({}),
		queueDrawArea() {},
		queueDrawRegion() {},
		grabFocus() { log.push('grab-focus'); },
		hasFocus: () => true,
		grabAdd() {},
		grabRemove() {},
		hasGrab: () => false,
		setCursor(cursor) { log.push(['cursor', cursor]); },
		getMenuPopupDelay: () => 225,
		dragCheckThreshold: (sx, sy, x, y) => Math.abs(x - sx) > 8 || Math.abs(y - sy) > 8,
		dragBegin(targets, actions, button) { log.push(['drag-begin', targets.map(t => t.target), actions, button]); },
		dragSourceSet() {},
		dragDestSet() {},
		dragDestUnset() {},
		loadIcon: (url, size, scale) => ({ width: size * scale, height: size * scale }),
		propagateButtonPress(evt) { log.push(['propagate', evt.button]); return true; },
		setToplevelFocus() {},
		setLabelBgCss(css) { log.push(['css', css]); },
		warning(message) { log.push(['warning', message]); },
		...overrides,
	};
}

function row(key, label, extra = {}) {
	return { key, image: 'icon://' + key, imageOpacity: 1, label, row: -1, col: -1, sortPriority: 0, tooltipImage: null, tooltipText: label, sensitive: true, ...extra };
}

function makeView(rows, { width = 1024, height = 740, gravity = 0, backend = fakeBackend(), mode = 'multiple' } = {}) {
	const view = new XfdesktopIconView({ backend, id: 'iv-1', properties: {
		'pixbuf-column': 0, 'icon-opacity-column': 1, 'text-column': 2, 'search-column': 2, 'sort-priority-column': 5,
		'tooltip-icon-column': 6, 'tooltip-text-column': 7, 'row-column': 3, 'col-column': 4, gravity,
	} });
	view.setSelectionMode(mode);
	view.sizeAllocate({ x: 0, y: 0, width, height });
	view.realize();
	const moved = [];
	view.connect('icon-moved', (_v, source, key, r, c) => moved.push([key, r, c]));
	const model = new XfdesktopIconViewListModel(rows);
	view.setModel(model);
	return { view, model, backend, moved };
}

function itemCenter(view, key) {
	const item = view.items.find(candidate => candidate.ref === key);
	const extents = item.iconSlotRegion.getExtents();
	return { x: extents.x + extents.width / 2, y: item.iconSlotRegion.rects[0].y + 10 };
}

const press = (view, at, extra = {}) => view.buttonPress({ type: 'button-press', button: 1, state: 0, time: 0, ...at, ...extra });
const release = (view, at, extra = {}) => view.buttonRelease({ type: 'button-release', button: 1, state: 0, time: 0, ...at, ...extra });

test('size_grid matches _xfdesktop_icon_view_build_grid_params with the default style', () => {
	const { view } = makeView([]);
	const expected = buildGridParams(1024, 740, 48 * 1.9 + 12);
	assert.deepEqual(
		{ nrows: view.nrows, ncols: view.ncols, xspacing: view.xspacing, yspacing: view.yspacing, xmargin: view.xmargin, ymargin: view.ymargin },
		{ nrows: expected.nrows, ncols: expected.ncols, xspacing: expected.xspacing, yspacing: expected.yspacing, xmargin: expected.xmargin, ymargin: expected.ymargin });
	assert.equal(view.gridLayout.length, expected.nrows * expected.ncols);
});

test('populate places unpositioned rows down the first column and honors model positions', () => {
	const { view, moved } = makeView([row('a', 'A'), row('b', 'B', { row: 2, col: 3 }), row('c', 'C')]);
	const pos = Object.fromEntries(view.items.map(item => [item.ref, [item.row, item.col]]));
	assert.deepEqual(pos, { a: [0, 0], b: [2, 3], c: [1, 0] });
	assert.deepEqual(moved, [['a', 0, 0], ['b', 2, 3], ['c', 1, 0]]);
});

test('gravity bottom right horizontal fills from the bottom right corner leftwards', () => {
	const { view } = makeView([row('a', 'A'), row('b', 'B')], { gravity: 7 });
	assert.deepEqual(view.items.map(item => [item.row, item.col]), [[view.nrows - 1, view.ncols - 1], [view.nrows - 1, view.ncols - 2]]);
});

test('item extents follow upstream: fixed label width, clamped unselected height', () => {
	const { view } = makeView([row('a', 'A very long file name that wraps over many lines of text')]);
	const item = view.items[0];
	assert.deepEqual(item.iconExtents, { x: Math.trunc((48 * 1.9 + 12 - 48) / 2), y: 6, width: 48, height: 48 });
	// width property = trunc(TEXT_WIDTH + 2 * label_radius); unselected-height
	// = trunc(TEXT_HEIGHT + 8) = 45, two 16 px lines fit in 45 - 8.
	assert.equal(item.textExtents.width, Math.trunc(48 * 1.9 + 8));
	assert.equal(item.textExtents.y, 6 + 48 + 6);
	assert.equal(item.textExtents.height, 2 * 16 + 8);
	view.selectItem('a');
	assert.ok(item.textExtents.height > 40, 'selected label uses the natural height');
});

test('click selects, ctrl-click on a selected icon unselects on release, shift selects a range', () => {
	const { view } = makeView([row('a', 'A'), row('b', 'B'), row('c', 'C'), row('d', 'D')]);
	let changed = 0;
	view.connect('icon-selection-changed', () => changed++);
	assert.equal(press(view, itemCenter(view, 'a')), true);
	release(view, itemCenter(view, 'a'));
	assert.deepEqual(view.getSelectedItems(), ['a']);
	press(view, itemCenter(view, 'c'), { state: SHIFT });
	release(view, itemCenter(view, 'c'), { state: SHIFT });
	assert.deepEqual(new Set(view.getSelectedItems()), new Set(['a', 'b', 'c']));
	press(view, itemCenter(view, 'b'), { state: CONTROL });
	assert.ok(view.getSelectedItems().includes('b'), 'press keeps a selected icon selected');
	release(view, itemCenter(view, 'b'), { state: CONTROL });
	assert.deepEqual(new Set(view.getSelectedItems()), new Set(['a', 'c']));
	assert.ok(changed >= 4);
});

test('background press clears the selection and returns false for button 3 so the desktop gets it', () => {
	const { view } = makeView([row('a', 'A')]);
	press(view, itemCenter(view, 'a'));
	release(view, itemCenter(view, 'a'));
	assert.equal(press(view, { x: 1000, y: 700 }, { button: 3 }), false);
	assert.deepEqual(view.getSelectedItems(), []);
	assert.equal(view.getCursor(), null);
});

test('rubber band selects icons it crosses and drops them when it shrinks', () => {
	const { view } = makeView([row('a', 'A'), row('b', 'B'), row('c', 'C')]);
	press(view, { x: 2, y: 2 });
	const b = itemCenter(view, 'b');
	view.motionNotify({ x: b.x, y: b.y, state: GDK_BUTTON1_MASK, time: 1 });
	assert.equal(view.definitelyRubberBanding, true);
	assert.deepEqual(new Set(view.getSelectedItems()), new Set(['a', 'b']));
	const a = itemCenter(view, 'a');
	view.motionNotify({ x: a.x, y: a.y, state: GDK_BUTTON1_MASK, time: 2 });
	assert.deepEqual(view.getSelectedItems(), ['a']);
	release(view, a);
	assert.equal(view.definitelyRubberBanding, false);
	assert.equal(view.draw().rubberBand, null);
});

test('dragging a selected icon past the threshold begins a drag with the internal target first', () => {
	const backend = fakeBackend();
	const { view } = makeView([row('a', 'A')], { backend });
	const at = itemCenter(view, 'a');
	press(view, at);
	view.motionNotify({ x: at.x + 4, y: at.y, state: GDK_BUTTON1_MASK, time: 1 });
	assert.equal(view.definitelyDragging, false);
	view.motionNotify({ x: at.x + 20, y: at.y, state: GDK_BUTTON1_MASK, time: 2 });
	assert.equal(view.definitelyDragging, true);
	assert.deepEqual(backend.log.find(entry => entry[0] === 'drag-begin'), ['drag-begin', ['XFDESKTOP_ICON'], 4, 1]);
});

test('arrow keys move the cursor through the move-cursor bindings', () => {
	const { view } = makeView([row('a', 'A'), row('b', 'B'), row('c', 'C', { row: 0, col: 1 })]);
	const key = (keyval, state = 0) => view.keyPress({ keyval, unicode: 0, state, time: 0 });
	assert.equal(key('Down'), true);
	assert.equal(view.getCursor().key, 'a', 'no cursor: down selects the first icon');
	key('Down');
	assert.deepEqual(view.getSelectedItems(), ['b']);
	// Row-major from (1,0): nothing after it, so the last icon in row-major
	// order (b itself) is selected again.
	key('Right');
	assert.deepEqual(view.getSelectedItems(), ['b']);
	key('Up');
	key('Right');
	assert.deepEqual(view.getSelectedItems(), ['c']);
	key('Home', SHIFT);
	assert.equal(view.getCursor().key, 'a');
});

test('typeahead selects the first placed label with the typed prefix and times out', async () => {
	const { view } = makeView([row('a', 'apple'), row('b', 'Banana'), row('c', 'bandit')]);
	const type = ch => view.keyPress({ keyval: ch, unicode: ch.codePointAt(0), state: 0, time: 0 });
	assert.equal(type('b'), true);
	assert.deepEqual(view.getSelectedItems(), ['b']);
	type('a'); type('n'); type('d');
	assert.deepEqual(view.getSelectedItems(), ['c']);
	assert.notEqual(view.keyboardNavigationState, null);
	view.cancelKeyboardNavigation();
	assert.equal(view.keyboardNavigationState, null);
	assert.equal(view.keyPress({ keyval: 'Escape', unicode: 0x1b, state: 0, time: 0 }), false, 'escape is left for the accel group');
});

test('single click activates on release and unselects', () => {
	const { view } = makeView([row('a', 'A')]);
	view.setSingleClick(true);
	let activated = 0;
	view.connect('icon-activated', () => { activated++; assert.deepEqual(view.getSelectedItems(), ['a']); });
	press(view, itemCenter(view, 'a'));
	assert.equal(release(view, itemCenter(view, 'a')), true);
	assert.equal(activated, 1);
	assert.deepEqual(view.getSelectedItems(), []);
});

test('double click activates the clicked icon in double-click mode', () => {
	const { view } = makeView([row('a', 'A')]);
	let activated = 0;
	view.connect('icon-activated', () => activated++);
	view.buttonPress({ type: '2button-press', button: 1, state: 0, time: 0, ...itemCenter(view, 'a') });
	assert.equal(activated, 1);
});

test('sort_icons places priority buckets ascending and labels by collation', () => {
	const { view } = makeView([
		row('f', 'zeta', { sortPriority: 3 }), row('d', 'beta', { sortPriority: 2 }),
		row('h', 'Home', { sortPriority: 0 }), row('e', 'alpha', { sortPriority: 2 }),
	]);
	view.sortIcons('ascending');
	const order = [...view.items].sort((a, b) => a.col - b.col || a.row - b.row).map(item => item.ref);
	assert.deepEqual(order, ['h', 'e', 'd', 'f']);
	view.sortIcons('descending');
	const desc = [...view.items].sort((a, b) => a.col - b.col || a.row - b.row).map(item => item.ref);
	assert.deepEqual(desc, ['h', 'd', 'e', 'f']);
});

test('model row-changed with a new position moves the icon; row-deleted unplaces and unselects', () => {
	const { view, model } = makeView([row('a', 'A'), row('b', 'B')]);
	model.change(0, row('a', 'A', { row: 3, col: 2 }));
	assert.deepEqual([view.items[0].row, view.items[0].col], [3, 2]);
	view.selectItem('b');
	let changed = 0;
	view.connect('icon-selection-changed', () => changed++);
	model.delete(1);
	assert.equal(view.items.length, 1);
	assert.deepEqual(view.getSelectedItems(), []);
	assert.equal(changed, 1);
	model.insert(0, row('n', 'N'));
	assert.equal(view.items[0].ref, 'n');
	assert.deepEqual([view.items[0].row, view.items[0].col], [0, 0]);
});

test('drag-data-received moves icons inside one view by the cursor offset', () => {
	const { view, moved } = makeView([row('a', 'A'), row('b', 'B')]);
	press(view, itemCenter(view, 'a'));
	press(view, itemCenter(view, 'b'), { state: CONTROL });
	const statuses = [];
	const context = {
		data: { dragId: 1, targets: ['XFDESKTOP_ICON'], actions: 4, suggestedAction: 4, selectedAction: 4, sourceIconViewId: 'iv-1' },
		objects: new Map(),
		status: action => statuses.push(['status', action]),
		finish: (success) => statuses.push(['finish', success]),
		getData(widget, target, time) {
			const data = { target, length: 0 };
			view.dragDataGet(context, data, 9999, time);
			widget.dragDataReceived(context, 0, 0, data, 9999, time);
		},
		cancel() {},
		setIconSurface() {},
	};
	const target = view.slotCoordsToWidgetCoords(2, 3);
	moved.length = 0;
	assert.equal(view.dragMotion(context, target.x + 5, target.y + 5, 1), true);
	assert.equal(view.highlightRow, 2);
	assert.equal(view.dragDrop(context, target.x + 5, target.y + 5, 2), true);
	// Cursor b at (1,0) drops on (2,3): offset (+1,+3).
	assert.deepEqual(moved.sort(), [['a', 1, 3], ['b', 2, 3]]);
	assert.deepEqual(statuses, [['status', 4], ['finish', true]]);
});

test('set_selection_mode single keeps only the newest selection; browse warns and falls back', () => {
	const backend = fakeBackend();
	const { view } = makeView([row('a', 'A'), row('b', 'B')], { backend });
	view.selectAll();
	view.setSelectionMode('single');
	assert.equal(view.getSelectedItems().length, 1);
	assert.equal(view.allowRubberBanding, false);
	view.setSelectionMode('browse');
	assert.equal(view.getSelectionMode(), 'browse');
	assert.ok(backend.log.some(entry => entry[0] === 'warning' && /GTK_SELECTION_BROWSE/.test(entry[1])));
});

test('label colors: fg as Pango attributes, bg as the USER CSS provider', () => {
	const backend = fakeBackend();
	const { view } = makeView([], { backend });
	view.setProperty('icon-label-bg-color', [1, 0.5, 0, 0.25]);
	assert.equal(backend.log.filter(entry => entry[0] === 'css').length, 0);
	view.setProperty('icon-label-bg-color-set', true);
	assert.deepEqual(backend.log.at(-1), ['css', 'XfdesktopIconView.view.label {    background-color: rgba(255, 128, 0, 0.25);}']);
	view.setProperty('icon-label-fg-color-set', true);
	assert.deepEqual(view.textRenderer.getAttributes(), { insertHyphens: false, foreground: [65535, 65535, 65535], foregroundAlpha: 65535 });
	view.setProperty('icon-label-fg-color-set', false);
	assert.deepEqual(view.textRenderer.getAttributes(), { insertHyphens: false });
	view.setProperty('icon-size', 4);
	assert.equal(view.getIconSize(), 48, 'out-of-range icon-size is rejected');
});

test('right-click release forwards the original press exactly once and clears the drag timeout', async () => {
	const forwarded = [];
	const backend = fakeBackend({ propagateButtonPress: event => { forwarded.push(event); return true; } });
	const { view } = makeView([row('a', 'A')], { backend });
	const point = itemCenter(view, 'a');
	const event = { type: 'button-press', button: 3, state: CONTROL, time: 42, ...point };
	assert.equal(view.buttonPress(event), true);
	assert.ok(view.dragTimerId);
	release(view, point, { button: 3, state: CONTROL, time: 43 });
	assert.deepEqual(forwarded, [event]);
	assert.equal(view.dragTimerId, 0);
	assert.equal(view.dragTimerEvent, null);
	await new Promise(resolve => setTimeout(resolve, 250));
	assert.equal(forwarded.length, 1);
});

test('tooltip falls back to the tooltip columns and the tooltip-size order', () => {
	const { view } = makeView([row('a', 'A', { tooltipImage: 'thumb://a', tooltipText: 'A file' })]);
	const at = itemCenter(view, 'a');
	view.motionNotify({ x: at.x, y: at.y, state: 0, time: 0 });
	const tip = view.showTooltip(at.x, at.y, false);
	assert.equal(tip.text, 'A file\t');
	assert.equal(tip.iconSize, 64);
	view.xfconfTooltipIconSizeChanged(128);
	assert.equal(view.showTooltip(at.x, at.y, false).iconSize, 128);
});

test('xfce_gdk_pixbuf_scale_down keeps the aspect ratio with rint rounding', () => {
	assert.deepEqual(xfceGdkPixbufScaleDown({ width: 256, height: 128 }, true, 91.2, 48), { width: 91, height: 46 });
	assert.deepEqual(xfceGdkPixbufScaleDown({ width: 40, height: 40 }, true, 91.2, 48), { width: 40, height: 40 });
});

test('grid_geometry_for_metrics finds the monitor slots in the spanning grid', () => {
	const { view } = makeView([]);
	const geometry = view.gridGeometryForMetrics({ x: 0, y: 0, width: 2048, height: 740 }, { x: 1024, y: 0, width: 1024, height: 740 });
	assert.ok(geometry && geometry.firstCol > 0 && geometry.lastRow === view.nrows - 1);
});
