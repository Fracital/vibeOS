import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GObject } from '../../vgtk/object.ts';
import {
	PanelPreferencesDialog, XfceItemListView, panelPreferencesDialogShow, panelPreferencesDialogVisible,
	panelPreferencesDialogSingleton, rint, readLauncherData, findProgramInPath, panelHelpUri, GBinding,
	G_BINDING_SYNC_CREATE, G_BINDING_BIDIRECTIONAL, RESPONSE_HELP, RESPONSE_CLOSE,
} from './panel-preferences-dialog.ts';
import { validatePanelProperty } from './panel-preferences-properties.ts';

// gtkadjustment.c: value is clamped to [lower, upper - page-size]
class GtkAdjustment extends GObject {
	setProperty(name, value) {
		if (name === 'value') value = Math.max(this.getProperty('lower'), Math.min(Number(value), this.getProperty('upper')));
		super.setProperty(name, value);
		if (name === 'upper') this.setValue(this.getValue());
	}
	getValue() { return this.getProperty('value'); }
	setValue(v) { this.setProperty('value', v); }
}
class Widget extends GObject {
	constructor(props = {}) { super({ visible: true, sensitive: true, ...props }); }
	setSensitive(v) { this.setProperty('sensitive', v); }
	setVisible(v) { this.setProperty('visible', v); }
	present() { this.presented = (this.presented ?? 0) + 1; }
	destroy() { this.destroyed = true; }
}
class Combo extends Widget {
	constructor() { super({ active: -1 }); }
	propertyChanged(name) { if (name === 'active') this.emit('changed'); }
	getActive() { return this.getProperty('active'); }
	setActive(i) { this.setProperty('active', i); }
}
class Store extends GObject {
	constructor(combo) { super(); this.rows = []; this.combo = combo; }
	clear() { this.rows = []; this.combo?.setActive(-1); }
	insertWithValues(pos, values) { this.rows.splice(pos, 0, values); return pos; }
	get(i, c) { return this.rows[i]?.[c]; }
	getNRows() { return this.rows.length; }
}
class Spin extends Widget {
	constructor(value = 0) { super({ value }); }
	propertyChanged(name) { if (name === 'value') this.emit('value-changed'); }
	getValue() { return this.getProperty('value'); }
	getValueAsInt() { return Math.floor(this.getValue() + 0.5); }
	setValue(v) { this.setProperty('value', v); }
}
// GtkSwitch: active emits state-set, a handler returning TRUE keeps state
class Switch extends Widget {
	constructor() { super({ active: false, state: false }); }
	propertyChanged(name, value) { if (name === 'active' && this.emit('state-set', value) !== true) this.setProperty('state', value); }
	getState() { return this.getProperty('state'); }
	setState(s) { if (this.getState() === s) return; this.setProperty('state', s); this.setProperty('active', s); }
}
class Revealer extends Widget { setRevealChild(v) { this.setProperty('reveal-child', v); } }
class Color extends Widget { setUseAlpha(v) { this.setProperty('use-alpha', v); } }
class Chooser extends Widget {
	getUri() { return this.getProperty('uri') || null; }
	setUri(uri) { this.setProperty('uri', uri); }
	choose(uri) { this.setUri(uri); this.emit('file-set'); }
}

class Selection {
	constructor() { this.rows = []; }
	getSelectedRows() { return [...this.rows]; }
	selectIndex(i) { if (!this.rows.includes(i)) this.rows.push(i); this.view?.selectionChanged(); }
	unselectAll() { this.rows = []; this.view?.selectionChanged(); }
	setCursor(i) { this.rows = [i]; this.view?.selectionChanged(); }
	scrollToCell() {}
}

function builder() {
	const objects = new Map();
	const add = (id, object) => { objects.set(id, object); return object; };
	add('dialog', new Widget());
	for (const id of ['panel-add', 'panel-remove', 'panel-profiles', 'panel-switch', 'keep-below', 'span-monitors', 'position-locked',
		'enable-struts', 'length-adjust', 'composited', 'composited-info', 'xfwm4-settings', 'background-rgba-label', 'background-image-label',
		'output-label', 'notebook', 'dark-mode']) add(id, new Widget({ active: false }));
	for (const id of ['mode', 'autohide-behavior', 'background-style']) add(id, new Combo());
	const panelCombo = add('panel-combobox', new Combo());
	add('panel-store', new Store(panelCombo));
	const output = add('output-name', new Combo());
	add('output-store', new Store(output));
	for (const id of ['size', 'nrows', 'border-width', 'enter-opacity', 'leave-opacity', 'icon-size-spinbutton']) add(id, new Spin());
	add('length', new GtkAdjustment({ lower: 1, upper: 1, value: 1, 'step-increment': 1, 'page-increment': 100 }));
	add('icon-size', objects.get('icon-size-spinbutton'));
	add('icon-size-switch', new Switch());
	add('icon-size-revealer', new Revealer());
	add('background-rgba', new Color({ rgba: { red: 0, green: 0, blue: 0, alpha: 1 } }));
	add('background-image', new Chooser({ uri: '' }));
	const selection = new Selection();
	const itemView = new XfceItemListView(selection);
	selection.view = itemView;
	return { getObject: id => objects.get(id), itemView, objects, selection };
}

class Window extends GObject {
	constructor(id, props = {}, items = []) {
		super({ mode: 0, 'span-monitors': false, 'position-locked': false, 'autohide-behavior': 0, 'enable-struts': true, 'keep-below': false,
			size: 48, nrows: 1, length: 10, 'length-adjust': true, 'enter-opacity': 100, 'leave-opacity': 100, composited: true,
			'background-style': 0, 'background-rgba': null, 'background-image': null, 'icon-size': 0, 'dark-mode': false, 'border-width': 0,
			'output-name': null, 'length-max': 1000, ...props });
		this.id = id; this.items = items; this.writes = [];
	}
	setProperty(name, value) { const before = this.getProperty(name); super.setProperty(name, value); if (!Object.is(before, value)) this.writes.push([name, value]); }
	getLocked() { return false; }
	getItems() { return this.items; }
}

function application(windows, extra = {}) {
	const calls = [];
	const app = {
		calls, confirms: [],
		getWindows: () => windows, getWindow: id => windows.find(w => w.id === id), getLocked: () => false,
		windowSelect: w => calls.push(['select', w?.id ?? null]), windowsBlocked: b => calls.push(['blocked', b]), takeDialog: () => calls.push(['take']),
		newWindow: () => calls.push(['new']), removeWindow: w => calls.push(['remove-window', w.id]),
		reorderChild: (w, id, dest) => calls.push(['reorder', w.id, id, dest]), providerRemove: (w, id) => calls.push(['provider-remove', w.id, id]),
		showConfigure: id => calls.push(['configure', id]), showAbout: id => calls.push(['about', id]), itemDialogShow: w => calls.push(['items', w?.id]),
		itemDialogVisible: () => false, kioskWarning: () => false, nMonitors: () => 1, monitors: () => [{ connector: 'DP-1' }],
		confirm: (stock, label, secondary, primary, done) => app.confirms.push({ stock, label, secondary, primary, done }),
		showHelp: page => calls.push(['help', page]), findProgramInPath: () => false, spawnCommandLineAsync: c => calls.push(['spawn', c]),
		launchCommandLine: c => calls.push(['launch', c]), forceAllExternal: () => false, ...extra,
	};
	return app;
}

const item = (uniqueId, name, extra = {}) => ({ uniqueId, name, moduleDisplayName: name.toUpperCase(), moduleIconName: 'org.xfce.panel.' + name,
	external: false, pid: 0, showConfigure: true, showAbout: false, ...extra });

function open(windows, extra) {
	const b = builder();
	const app = application(windows, extra);
	const dialog = new PanelPreferencesDialog(b, app);
	dialog.panelComboboxRebuild(windows[0].id);
	return { b, app, dialog, o: id => b.objects.get(id) };
}

test('bindings copy the panel properties into the controls and write back only user changes', () => {
	const w = new Window(1, { mode: 2, size: 32, 'autohide-behavior': 1, 'dark-mode': true });
	const { o } = open([w]);
	assert.equal(o('mode').getActive(), 2);
	assert.equal(o('size').getValue(), 32);
	assert.equal(o('dark-mode').getProperty('active'), true);
	assert.deepEqual(w.writes, []);
	// autohide_changed: struts and keep-below only when autohide is Never
	assert.equal(o('enable-struts').getProperty('sensitive'), false);
	assert.equal(o('keep-below').getProperty('sensitive'), false);
	o('autohide-behavior').setActive(0);
	assert.deepEqual(w.writes, [['autohide-behavior', 0]]);
	assert.equal(o('enable-struts').getProperty('sensitive'), true);
	// keep-below is hidden: gtk_layer_is_supported is FALSE on Broadway
	assert.equal(o('keep-below').getProperty('visible'), false);
	w.setProperty('nrows', 3);
	assert.equal(o('nrows').getValue(), 3);
});

test('a GBinding does not write back the value it is transferring', () => {
	const a = new GObject({ v: 1 }), b = new GObject({ v: 0 });
	let echoes = 0;
	a.connect('notify::v', () => echoes++);
	new GBinding(a, 'v', b, 'v', G_BINDING_SYNC_CREATE | G_BINDING_BIDIRECTIONAL);
	assert.equal(b.getProperty('v'), 1);
	assert.equal(echoes, 0);
	b.setProperty('v', 5);
	assert.equal(a.getProperty('v'), 5);
});

test('output selector follows bindings_update for one monitor and multiple monitors', () => {
	const { o } = open([new Window(1)]);
	assert.deepEqual(o('output-store').rows, [['Automatic', 'Automatic'], ['Primary', 'Primary'], ['DP-1', 'DP-1']]);
	assert.equal(o('output-name').getActive(), 0);
	assert.equal(o('output-name').getProperty('visible'), true);
	assert.equal(o('output-label').getProperty('visible'), true);
	// span-monitors is visible but insensitive on a single monitor
	assert.equal(o('span-monitors').getProperty('visible'), true);
	assert.equal(o('span-monitors').getProperty('sensitive'), false);

	const w = new Window(1, { 'output-name': 'HDMI-9' });
	const second = open([w], { nMonitors: () => 2, monitors: () => [{ connector: 'DP-1' }, { connector: 'HDMI-1' }] });
	assert.deepEqual(second.o('output-store').rows, [['Automatic', 'Automatic'], ['Primary', 'Primary'], ['DP-1', 'DP-1'], ['HDMI-1', 'HDMI-1'], ['HDMI-9', 'HDMI-9']]);
	assert.equal(second.o('output-name').getActive(), 4);
	assert.equal(second.o('output-name').getProperty('visible'), true);
	assert.equal(second.o('span-monitors').getProperty('sensitive'), false);
	assert.deepEqual(w.writes, []);
	second.o('output-name').setActive(0);
	assert.deepEqual(w.writes, [['output-name', 'Automatic']]);
	assert.equal(second.o('span-monitors').getProperty('sensitive'), true);
});

test('length is shown in pixels of length-max and stored as a percentage, with rint ties to even', () => {
	const w = new Window(1, { length: 25, 'length-max': 1000 });
	const { o } = open([w]);
	assert.equal(o('length').getProperty('upper'), 1000);
	assert.equal(o('length').getValue(), 250);
	o('length').setValue(500);
	assert.deepEqual(w.writes, [['length', 50]]);
	w.setProperty('length-max', 101);
	assert.equal(o('length').getProperty('upper'), 101);
	assert.equal(rint(50.5), 50);
	assert.equal(rint(51.5), 52);
	assert.equal(rint(2.4), 2);
});

test('icon size switch sets 0 for automatic and starts a fixed size at 16', () => {
	const w = new Window(1, { 'icon-size': 0 });
	const { o } = open([w]);
	assert.equal(o('icon-size-switch').getState(), true);
	assert.equal(o('icon-size-revealer').getProperty('reveal-child'), false);
	o('icon-size-switch').setProperty('active', false);
	assert.equal(o('icon-size-switch').getState(), false);
	assert.equal(o('icon-size-spinbutton').getValue(), 16);
	assert.equal(o('icon-size-revealer').getProperty('reveal-child'), true);
	assert.deepEqual(w.writes, [['icon-size', 16]]);
	const fixed = open([new Window(1, { 'icon-size': 24 })]);
	assert.equal(fixed.o('icon-size-switch').getState(), false);
	assert.equal(fixed.o('icon-size-revealer').getProperty('reveal-child'), true);
});

test('background style shows the color or image row and the image uses URIs', () => {
	const w = new Window(1, { 'background-style': 2, 'background-image': 'file:///usr/share/a.png' });
	const { o } = open([w]);
	assert.equal(o('background-image').getProperty('visible'), true);
	assert.equal(o('background-rgba').getProperty('visible'), false);
	assert.equal(o('background-rgba').getProperty('use-alpha'), true);
	assert.equal(o('background-image').getUri(), 'file:///usr/share/a.png');
	o('background-image').choose('file:///usr/share/b.png');
	assert.deepEqual(w.writes, [['background-image', 'file:///usr/share/b.png']]);
	o('background-style').setActive(1);
	assert.equal(o('background-rgba').getProperty('visible'), true);
	assert.equal(o('background-image-label').getProperty('visible'), false);
	// composited-info is the inverted "sensitive" of the opacity grid
	assert.equal(o('composited').getProperty('sensitive'), true);
	assert.equal(o('composited-info').getProperty('visible'), false);
});

test('panel selector, add and remove follow panel_combobox_rebuild and panel_remove', () => {
	const w1 = new Window(1), w2 = new Window(2), w3 = new Window(3);
	const windows = [w1, w2, w3];
	const { o, app, dialog } = open(windows);
	assert.deepEqual(o('panel-store').rows, [[1, 'Panel 1'], [2, 'Panel 2'], [3, 'Panel 3']]);
	assert.equal(dialog.active, w1);
	assert.equal(o('panel-remove').getProperty('sensitive'), true);
	assert.equal(o('notebook').getProperty('sensitive'), true);
	o('panel-combobox').setActive(1);
	assert.equal(dialog.active, w2);
	assert.deepEqual(app.calls.filter(c => c[0] === 'select').map(c => c[1]), [1, 2]);
	o('panel-remove').emit('clicked');
	assert.equal(app.confirms.length, 1);
	assert.equal(app.confirms[0].primary, 'Are you sure you want to remove panel 2?');
	assert.equal(app.confirms[0].secondary, 'The panel and plugin configurations will be permanently removed');
	app.confirms[0].done(true);
	assert.ok(app.calls.some(c => c[0] === 'remove-window' && c[1] === 2));
	// the next panel in the list is selected
	assert.equal(dialog.active, w3);
	o('panel-add').emit('clicked');
	assert.ok(app.calls.some(c => c[0] === 'new'));
	windows.push(new Window(4));
	dialog.panelAddFinished(4);
	assert.equal(dialog.active.id, 4);
	const single = open([new Window(1)]);
	assert.equal(single.o('panel-remove').getProperty('sensitive'), false);
});

test('item list rebuild, move, edit and remove follow the item callbacks', () => {
	const w = new Window(1, {}, [
		item(4, 'clock'),
		item(7, 'launcher', { launcher: { displayName: 'Terminal', icon: { themed: 'utilities-terminal' } } }),
		item(9, 'whiskermenu', { external: true, pid: 77 }),
	]);
	const { b, app, dialog } = open([w]);
	const store = dialog.store;
	assert.equal(store.getNItems(), 3);
	assert.equal(store.getItemValue(0, 3), 'CLOCK');
	assert.equal(store.getItemValue(0, 4), 'Internal name: clock-4');
	assert.equal(store.getItemValue(1, 3), 'Terminal');
	assert.deepEqual(store.getItemValue(1, 2), { themed: 'utilities-terminal' });
	assert.equal(store.getItemValue(2, 3), 'WHISKERMENU <span color="grey" size="small">(external)</span>');
	assert.equal(store.getItemValue(2, 4), 'Internal name: whiskermenu-9\nPID: 77');
	assert.deepEqual(b.itemView.menu.map(a => a.name), ['xfce-item-list-view.move-item-up', 'xfce-item-list-view.move-item-down',
		'xfce-item-list-view.add-item', 'xfce-item-list-view.remove-item', 'xfce-item-list-view.edit-item', 'xfce-item-list-view.about']);

	b.selection.selectIndex(0);
	assert.equal(b.itemView.upAction.enabled, false);
	assert.equal(b.itemView.downAction.enabled, true);
	assert.equal(dialog.about.enabled, false);
	b.itemView.downAction.activate();
	assert.deepEqual(app.calls.at(-1), ['reorder', 1, 4, 1]);
	assert.deepEqual(b.selection.getSelectedRows(), [1]);

	// rebuild keeps the selection by provider
	w.items = [item(7, 'launcher'), item(4, 'clock'), item(9, 'whiskermenu')];
	w.emit('items-changed');
	assert.deepEqual(b.selection.getSelectedRows(), [1]);

	b.itemView.rowActivate();
	assert.deepEqual(app.calls.at(-1), ['configure', 4]);
	b.itemView.addAction.activate();
	assert.deepEqual(app.calls.at(-1), ['items', 1]);

	b.selection.selectIndex(2);
	b.itemView.keyReleased('Delete');
	assert.equal(app.confirms.at(-1).primary, 'Are you sure that you want to remove these 2 items?');
	assert.equal(app.confirms.at(-1).secondary, 'If you remove them from the panel, they are permanently lost.');
	app.confirms.at(-1).done(true);
	assert.deepEqual(app.calls.filter(c => c[0] === 'provider-remove'), [['provider-remove', 1, 9], ['provider-remove', 1, 4]]);
	assert.equal(store.getNItems(), 1);
	assert.deepEqual(b.selection.getSelectedRows(), []);
});

test('single item removal names the module and a cancelled question keeps it', () => {
	const w = new Window(1, {}, [item(4, 'clock')]);
	const { b, app, dialog } = open([w]);
	b.selection.selectIndex(0);
	b.itemView.removeAction.activate();
	assert.equal(app.confirms[0].primary, 'Are you sure that you want to remove "CLOCK"?');
	assert.equal(app.confirms[0].label, 'Remove');
	app.confirms[0].done(false);
	assert.equal(dialog.store.getNItems(), 1);
	assert.equal(app.calls.some(c => c[0] === 'provider-remove'), false);
});

test('show_internal keeps one dialog, selects the first panel and finalize releases it', () => {
	const windows = [new Window(5), new Window(6)];
	const app = application(windows);
	let created = 0;
	const factory = () => { created++; return builder(); };
	const dialog = panelPreferencesDialogShow(null, app, factory);
	assert.equal(dialog.active.id, 5);
	assert.equal(panelPreferencesDialogVisible(), true);
	assert.equal(panelPreferencesDialogShow(windows[1], app, factory), dialog);
	assert.equal(created, 1);
	assert.equal(dialog.active.id, 6);
	const window = dialog.builder.getObject('dialog');
	window.emit('response', RESPONSE_HELP);
	assert.deepEqual(app.calls.at(-1), ['help', 'preferences']);
	window.emit('response', RESPONSE_CLOSE);
	assert.equal(window.destroyed, true);
	assert.equal(panelPreferencesDialogSingleton(), null);
	assert.deepEqual(app.calls.filter(c => c[0] === 'blocked').map(c => c[1]), [true, false]);
	assert.deepEqual(app.calls.at(-1), ['select', null]);
	assert.equal(panelPreferencesDialogShow(null, application(windows, { kioskWarning: () => true }), factory), null);
});

test('profiles and compositing buttons depend on the programs in PATH', () => {
	const programs = new Set(['xfce4-panel-profiles']);
	const { o, app } = open([new Window(1)], { findProgramInPath: p => programs.has(p) });
	assert.equal(o('panel-profiles').getProperty('visible'), true);
	assert.equal(o('xfwm4-settings').getProperty('visible'), false);
	o('panel-switch').emit('clicked');
	assert.deepEqual(app.calls.at(-1), ['spawn', 'xfce4-panel-profiles']);
	const none = open([new Window(1)]);
	assert.equal(none.o('panel-profiles').getProperty('visible'), false);
});

test('worker helpers: launcher data, program lookup and help URI', async () => {
	const files = { '/home/u/.config/xfce4/panel/launcher-7/17.desktop': '[Desktop Entry]\nName=Web\\sBrowser\nIcon=/opt/web.png\n' };
	const services = {
		configHome: '/home/u/.config', hasProperty: async p => p === '/plugins/plugin-7/items', getProperty: async () => ['17.desktop'],
		readFile: async p => { if (!(p in files)) throw Error('ENOENT'); return new TextEncoder().encode(files[p]); },
	};
	assert.deepEqual(await readLauncherData(services, 7, 'launcher', 'org.xfce.panel.launcher'), { displayName: 'Web Browser', icon: { file: '/opt/web.png' } });
	assert.equal(await readLauncherData(services, 8, 'launcher', null), undefined);
	const executables = new Set(['/usr/bin/xfwm4-tweaks-settings']);
	assert.equal(await findProgramInPath('xfwm4-tweaks-settings', '/usr/local/bin:/usr/bin', async f => executables.has(f)), true);
	assert.equal(await findProgramInPath('xfwm4-tweaks-settings', undefined, async f => executables.has(f)), true);
	assert.equal(await findProgramInPath('xfpanel-switch', '/usr/bin', async f => executables.has(f)), false);
	assert.equal(panelHelpUri('preferences', '4.21', 'C'), 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-panel&page=preferences');
});

test('panel property validation covers the dialog bindings', () => {
	assert.equal(validatePanelProperty('background-rgba', [1, 0.5, 0, 1]).type, 'av');
	assert.equal(validatePanelProperty('background-rgba', [1, 2, 0, 1]), undefined);
	assert.equal(validatePanelProperty('icon-size', 256).type, 'u');
	assert.equal(validatePanelProperty('icon-size', 257), undefined);
	assert.equal(validatePanelProperty('keep-below', true).type, 'b');
	assert.equal(validatePanelProperty('position', 'p=0'), undefined);
});
