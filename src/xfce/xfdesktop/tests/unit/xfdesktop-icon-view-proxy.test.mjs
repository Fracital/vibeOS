import test from 'node:test';
import assert from 'node:assert/strict';
import { GObject } from '../../../../vgtk/object.ts';
import { XfdesktopIconViewProxy } from '../../xfdesktop-icon-view-proxy.ts';
import { XfdesktopIconViewRemote } from '../../icon-view-remote.ts';
import { fixedPitchMeasurer } from '../../xfdesktop-cell-renderer-icon-label.ts';
import { gtkDragDestFindTarget, gtkSelectionDataNew, XFDESKTOP_ICON_NAME } from '../../xfdesktop-icon-view-handle.ts';

class FakeChannel {
	constructor(values = {}) { this.values = { ...values }; this.handlers = new Map(); this.next = 1; this.writes = []; }
	getCached(path, fallback) { return this.values[path] ?? fallback; }
	connect(signal, callback) { const id = this.next++; this.handlers.set(id, { signal, callback }); return id; }
	disconnect(id) { this.handlers.delete(id); }
	async setProperty(path, value) { this.writes.push([path, value]); this.change(path, value); }
	change(path, value) {
		this.values[path] = value;
		for (const { signal, callback } of [...this.handlers.values()]) {
			if (signal === 'property-changed' || signal === 'property-changed::' + path) callback(this, path, value);
		}
	}
}

class FakeModel extends GObject {
	constructor(rows) { super(); this.rows = rows; }
	keys() { return this.rows.map(row => row.key); }
	row(key) { return this.rows.find(row => row.key === key) ?? null; }
	insert(index, row) { this.rows.splice(index, 0, row); this.emit('row-inserted', row.key); }
	remove(key) { this.rows = this.rows.filter(row => row.key !== key); this.emit('row-deleted', key); }
}

function row(key, label, extra = {}) {
	return { key, image: 'icon://' + key, imageOpacity: 1, label, row: -1, col: -1, sortPriority: 0, tooltipImage: null, tooltipText: null, sensitive: true, ...extra };
}

function backend() {
	return {
		measurer: fixedPitchMeasurer(), getDirection: () => 'ltr', getScaleFactor: () => 1, styleGet: () => ({}),
		queueDrawArea() {}, queueDrawRegion() {}, grabFocus() {}, hasFocus: () => true, grabAdd() {}, grabRemove() {},
		hasGrab: () => false, setCursor() {}, getMenuPopupDelay: () => 0, dragCheckThreshold: () => true, dragBegin() {},
		dragSourceSet() {}, dragDestSet() {}, dragDestUnset() {}, loadIcon: (url, size) => ({ width: size, height: size }),
		propagateButtonPress: () => false, setToplevelFocus() {}, setLabelBgCss() {}, warning() {},
	};
}

// Wires a proxy to a remote through synchronous message queues, as the
// shell's postMessage would deliver them (in order).
function connect(channel) {
	let remote;
	const toView = [], toWorker = [];
	const proxy = new XfdesktopIconViewProxy({ monitorId: 'm1', channel, send: message => toView.push(message) });
	const pump = () => {
		while (toView.length || toWorker.length) {
			while (toView.length) {
				const message = toView.shift();
				if (message.kind === 'new') {
					remote = new XfdesktopIconViewRemote({ id: message.id, monitorId: message.monitorId, backend: backend(), send: m => toWorker.push(m) }, message.properties);
					remote.view.sizeAllocate({ x: 0, y: 0, width: 1024, height: 740 });
					remote.view.realize();
					remote.flushState();
				} else remote.receive(message);
			}
			while (toWorker.length) XfdesktopIconViewProxy.receive(toWorker.shift());
		}
	};
	pump();
	return { proxy, get remote() { return remote; }, pump };
}

test('xfconf settings reach the widget through the proxy bindings', () => {
	const channel = new FakeChannel({ '/desktop-icons/icon-size': 64, '/desktop-icons/single-click': true, '/desktop-icons/tooltip-size': 96 });
	const link = connect(channel);
	assert.equal(link.remote.view.getIconSize(), 64);
	assert.equal(link.remote.view.getSingleClick(), true);
	assert.equal(link.remote.view.getTooltipIconSize(), 96);
	channel.change('/desktop-icons/gravity', 2);
	channel.change('/desktop-icons/icon-size', 300);
	link.pump();
	assert.equal(link.remote.view.gravity, 2);
	assert.equal(link.remote.view.getIconSize(), 64, 'out-of-range xfconf value is not applied');
	assert.equal(link.proxy.getIconSize(), 64);
	link.proxy.destroy();
});

test('model rows, placement and icon-moved cross the boundary and getters answer synchronously', () => {
	const link = connect(new FakeChannel());
	const moved = [];
	link.proxy.connect('icon-moved', (_view, source, key, r, c) => moved.push([source === link.proxy, key, r, c]));
	for (const [name, value] of [['pixbuf-column', 0], ['text-column', 2], ['search-column', 2], ['row-column', 3], ['col-column', 4]]) link.proxy.setProperty(name, value);
	link.proxy.setSelectionMode('multiple');
	const model = new FakeModel([row('a', 'A'), row('b', 'B', { row: 1, col: 2 })]);
	link.proxy.setModel(model);
	link.pump();
	assert.deepEqual(moved, [[true, 'a', 0, 0], [true, 'b', 1, 2]]);
	const coords = link.proxy.slotCoordsToWidgetCoords(1, 2);
	assert.deepEqual(link.proxy.widgetCoordsToSlotCoords(coords.x + 1, coords.y + 1), { row: 1, col: 2 });
	assert.equal(link.proxy.widgetCoordsToItem(coords.x + 1, coords.y + 1), 'b');
	assert.deepEqual(link.proxy.getNextFreeGridPosition(-1, -1), { row: 1, col: 0 });
	link.proxy.selectItem('b');
	assert.deepEqual(link.proxy.getSelectedItems(), ['b'], 'optimistic before the view answers');
	link.pump();
	assert.deepEqual(link.remote.view.getSelectedItems(), ['b']);
	model.insert(0, row('c', 'C'));
	link.pump();
	assert.equal(link.remote.view.items[0].ref, 'c');
	model.remove('a');
	link.pump();
	assert.deepEqual(link.remote.view.items.map(item => item.ref), ['c', 'b']);
	link.proxy.selectAll();
	link.pump();
	assert.deepEqual(new Set(link.proxy.getSelectedItems()), new Set(['b', 'c']));
	link.proxy.destroy();
});

test('selection-changed handlers in the worker read the selection the view had', () => {
	const link = connect(new FakeChannel());
	link.proxy.setProperty('text-column', 2);
	link.proxy.setSelectionMode('single');
	link.proxy.setModel(new FakeModel([row('a', 'A'), row('b', 'B')]));
	link.pump();
	const seen = [];
	link.proxy.connect('icon-selection-changed', () => seen.push(link.proxy.getSelectedItems()));
	link.remote.view.selectItem('a');
	link.remote.view.selectItem('b');
	link.pump();
	assert.deepEqual(seen.at(-1), ['b']);
	assert.ok(seen.some(selection => selection.length === 1 && selection[0] === 'a'));
	link.proxy.destroy();
});

test('drag-motion goes to the worker handlers first; the class handler runs when none handled it', async () => {
	const link = connect(new FakeChannel());
	link.proxy.setModel(new FakeModel([row('a', 'A')]));
	link.pump();
	let workerSaw = 0;
	let claim = true;
	link.proxy.connect('drag-motion', (_view, context, x, y, time) => {
		workerSaw++;
		assert.equal(gtkDragDestFindTarget(link.proxy.id, context.data, link.proxy.getDragDestTargets()), XFDESKTOP_ICON_NAME);
		if (claim) context.status(2, time);
		return claim;
	});
	const statuses = [];
	const context = {
		data: { dragId: 1, targets: [XFDESKTOP_ICON_NAME], actions: 4, suggestedAction: 4, selectedAction: 4, sourceIconViewId: link.proxy.id },
		objects: new Map(), status: action => statuses.push(action), finish() {}, getData() {}, cancel() {}, setIconSurface() {},
	};
	const empty = link.proxy.slotCoordsToWidgetCoords(3, 3);
	let result = link.remote.dragMotion(context, empty.x + 2, empty.y + 2, 1);
	link.pump();
	assert.equal(await result, true);
	assert.deepEqual(statuses, [2]);
	assert.equal(link.remote.view.highlightRow, -1, 'class handler did not run');
	claim = false;
	result = link.remote.dragMotion(context, empty.x + 2, empty.y + 2, 2);
	link.pump();
	assert.equal(await result, true);
	assert.deepEqual(statuses, [2, 4]);
	assert.equal(link.remote.view.highlightRow, 3);
	assert.equal(workerSaw, 2);
	link.proxy.destroy();
});

test('async drag handlers forward late status and finish to the original drag context', async () => {
	const link = connect(new FakeChannel());
	link.proxy.setModel(new FakeModel([row('a', 'A')]));
	link.pump();
	let finishMotion, finishDrop;
	link.proxy.connect('drag-motion', (_view, context) => {
		finishMotion = () => context.status(2, 15);
		return true;
	});
	link.proxy.connect('drag-drop', (_view, context) => {
		finishDrop = () => context.finish(true, false, 16);
		return true;
	});
	const log = [];
	const context = {
		data: { dragId: 8, targets: ['text/uri-list'], actions: 2, suggestedAction: 2, selectedAction: 2, sourceIconViewId: null },
		objects: new Map(), status: (...args) => log.push(['status', ...args]), finish: (...args) => log.push(['finish', ...args]), getData() {},
	};
	const motion = link.remote.dragMotion(context, 20, 20, 15);
	link.pump();
	assert.equal(await motion, true);
	assert.deepEqual(log, []);
	finishMotion();
	link.pump();
	assert.deepEqual(log, [['status', 2, 15]]);
	const drop = link.remote.dragDrop(context, 20, 20, 16);
	link.pump();
	assert.equal(await drop, true);
	finishDrop();
	link.pump();
	assert.deepEqual(log, [['status', 2, 15], ['finish', true, false, 16]]);
	finishMotion();
	link.pump();
	assert.equal(log.length, 2, 'finished drag ignores stale callbacks');
	link.proxy.destroy();
});

test('drag-data-get for foreign targets runs the worker handlers and returns the data', async () => {
	const link = connect(new FakeChannel());
	link.proxy.setModel(new FakeModel([row('a', 'A')]));
	link.proxy.enableDragSource(0, [{ target: 'text/uri-list', flags: 0, info: 7 }], 2);
	link.pump();
	link.proxy.connect('drag-data-get', (_view, context, selection, info) => {
		if (info === 7) selection.setUris(['file:///home/u/Desktop/a']);
	});
	const context = { data: { dragId: 2, targets: ['text/uri-list'], actions: 6, suggestedAction: 4, selectedAction: 4, sourceIconViewId: link.proxy.id }, objects: new Map() };
	const reply = link.remote.requestSourceData(context, ['text/uri-list'], 3);
	link.pump();
	assert.deepEqual(await reply, { 'text/uri-list': 'file:///home/u/Desktop/a\r\n' });
	assert.deepEqual(gtkSelectionDataNew('text/uri-list').getUris(), []);
	link.proxy.destroy();
});

test('tooltip query prefers the worker result, falls back to columns, and discards stale replies', async () => {
	const link = connect(new FakeChannel());
	for (const [name,value] of [['pixbuf-column',0],['text-column',2],['tooltip-text-column',7]]) link.proxy.setProperty(name,value);
	link.proxy.setModel(new FakeModel([row('a', 'A', {tooltipText:'A file'}),row('b','B')]));
	link.pump();
	const view = link.remote.view;
	const extents = view.items.find(item => item.ref === 'a').iconSlotRegion.getExtents();
	const pt = {x:extents.x+extents.width/2,y:extents.y+10};
	view.motionNotify({...pt,state:0,time:1});
	assert.equal(view.itemUnderPointer?.ref,'a');
	const id = link.proxy.connect('query-icon-tooltip', (_v,key,x,y,keyboard,tip) => {
		assert.equal(key,'a'); tip.text='Custom';return true;
	});
	let reply=link.remote.queryTooltip(pt.x,pt.y,false);
	link.pump();
	assert.equal((await reply).text,'Custom');
	link.proxy.disconnect(id);
	reply=link.remote.queryTooltip(pt.x,pt.y,false);
	link.pump();
	assert.equal((await reply).text,'A file\t');
	reply=link.remote.queryTooltip(pt.x,pt.y,false);
	view.leaveNotify();
	link.pump();
	assert.equal(await reply,null);
	link.proxy.destroy();
	link.pump();
});
