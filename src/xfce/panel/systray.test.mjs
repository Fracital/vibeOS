import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SnConfig, SnItemType, snConfigNew} from './plugins/systray/sn-config.ts';
import {SnBoxChildren, snBoxMeasureAndAllocate} from './plugins/systray/sn-box.ts';
import {gDesktopAppInfoSearch, snDialogUpdateNames} from './plugins/systray/sn-dialog.ts';
import {snSignalConnectWeak, SnObject, snContainerHasChildren, HAVE_DBUSMENU, WINDOWING_IS_X11} from './plugins/systray/sn-util.ts';

test('the wasm build values: no dbusmenu, no X11', () => {
	assert.equal(HAVE_DBUSMENU, false);
	assert.equal(WINDOWING_IS_X11, false);
});

test('sn_config defaults, property signals and dimensions', () => {
	const config = new SnConfig();
	assert.deepEqual(['icon-size', 'single-row', 'square-icons', 'symbolic-icons', 'menu-is-primary', 'hide-new-items'].map(n => config.getProperty(n)),
		[22, false, false, false, false, false]);
	const events = [];
	for (const signal of ['configuration-changed', 'icons-changed', 'items-list-changed', 'legacy-items-list-changed', 'notify'])
		config.connect(signal, name => events.push(signal === 'notify' ? 'notify:' + name : signal));
	config.setProperty('icon-size', 65);
	assert.deepEqual(events, []);
	config.setProperty('icon-size', 0);
	assert.deepEqual(events, ['icons-changed', 'configuration-changed', 'notify:icon-size']);
	events.length = 0;
	config.setProperty('hide-new-items', true);
	assert.deepEqual(events, ['items-list-changed', 'legacy-items-list-changed', 'notify:hide-new-items']);
	assert.equal(config.getIconSizeIsAutomatic(), true);
	config.setSize(48, 2, 16);
	assert.equal(config.getIconSize(), 16);
	config.setProperty('square-icons', true);
	assert.deepEqual(config.getDimensions(), {iconSize: 16, nrows: 2, rowSize: 24, padding: 0});
	config.setProperty('square-icons', false);
	config.setProperty('icon-size', 23);
	// hx = min(23 + 2, 48), nrows = 48 / 25, odd icon sizes lose a pixel
	assert.deepEqual(config.getDimensions(), {iconSize: 22, nrows: 1, rowSize: 48, padding: 13});
});

test('sn_config known items: prepend, hide new, swap and clear', () => {
	const config = snConfigNew({'known-items': ['b', 'a'], 'hidden-items': ['a'], 'hide-new-items': true});
	const notes = [];
	config.connect('notify', name => notes.push(name));
	assert.equal(config.addKnownItem(SnItemType.Default, 'a'), true);
	assert.equal(config.addKnownItem(SnItemType.Default, 'b'), false);
	assert.deepEqual(notes, []);
	assert.equal(config.addKnownItem(SnItemType.Default, 'c'), true);
	assert.deepEqual(notes, ['hidden-items', 'known-items']);
	assert.deepEqual(config.getKnownItems(SnItemType.Default), ['c', 'b', 'a']);
	assert.equal(config.isHidden(SnItemType.Default, 'c'), true);
	config.swapKnownItems(SnItemType.Default, 'b', 'a');
	assert.deepEqual(config.getKnownItems(SnItemType.Default), ['c', 'a', 'b']);
	// not adjacent: no change
	config.swapKnownItems(SnItemType.Default, 'c', 'b');
	assert.deepEqual(config.getKnownItems(SnItemType.Default), ['c', 'a', 'b']);
	config.connect('collect-known-items', set => set.add('a'));
	assert.equal(config.itemsClear(), true);
	assert.deepEqual(config.getKnownItems(SnItemType.Default), ['a']);
	assert.deepEqual(config.getProperty('hidden-items'), ['a']);
	assert.equal(config.itemsClear(), false);
	config.addKnownItem(SnItemType.Legacy, 'xembed');
	assert.equal(config.legacyItemsClear(), true);
	assert.deepEqual(config.getKnownItems(SnItemType.Legacy), []);
	// an absent xfconf property means the default
	config.bindProperties({});
	assert.deepEqual(config.getKnownItems(SnItemType.Default), []);
	assert.equal(config.getProperty('hide-new-items'), false);
});

test('sn_box measure and allocate follows known items, hidden items and square icons', () => {
	const config = snConfigNew({'known-items': ['b', 'a', 'w'], 'hidden-items': ['a'], 'square-icons': true});
	config.setSize(48, 2, 16);
	config.setOrientation('horizontal', 'horizontal');
	const children = new SnBoxChildren();
	const child = (name, width, height) => ({getName: () => name, width, height});
	const a = child('a', 22, 22), b = child('b', 22, 22), w = child('w', 40, 20), ghost = child('unknown', 22, 22);
	for (const c of [a, b, w, ghost]) children.add(c);
	const req = c => ({width: c.width, height: c.height});
	let layout = snBoxMeasureAndAllocate(config, children, false, req, true, 0, 0, true);
	assert.deepEqual([layout.length, layout.hidden, layout.visible], [24, 1, 2]);
	assert.deepEqual([...layout.shown].map(c => c.getName()), ['b', 'w']);
	assert.deepEqual(layout.allocations.get(w), {x: 0, y: 24, width: 24, height: 24});
	layout = snBoxMeasureAndAllocate(config, children, true, req, true, 0, 0, true);
	assert.deepEqual([layout.length, layout.visible], [48, 3]);
	assert.deepEqual(layout.allocations.get(a), {x: 0, y: 24, width: 24, height: 24});
	// a vertical panel puts a wide child on its own row
	config.setProperty('square-icons', false);
	config.setOrientation('vertical', 'vertical');
	layout = snBoxMeasureAndAllocate(config, children, false, req, true, 0, 0, false);
	// hx = min (icon-size 22, 48), two rows of 24: b takes row 0, then w
	// starts a new column and spans both rows
	assert.deepEqual(layout.allocations.get(b), {x: 0, y: 0, width: 24, height: 22});
	assert.deepEqual(layout.allocations.get(w), {x: 0, y: 22, width: 40, height: 22});
	assert.equal(layout.length, 44);
	// same name children: the newest is first
	const twin = child('b', 22, 22);
	children.add(twin);
	assert.deepEqual(children.lookup('b'), [twin, b]);
	assert.equal(children.remove(twin), true);
	assert.equal(children.remove(twin), false);
});

test('sn_dialog rows use the desktop entry name and icon, then a search match', async () => {
	const apps = [
		{id: 'org.gnome.Nautilus.desktop', name: 'Files', exec: 'nautilus --new-window', icon: '/usr/share/icons/files.png', categories: [], keywords: ['folder']},
		{id: 'blueman-manager.desktop', name: 'Bluetooth Manager', exec: 'blueman-manager', icon: 'blueman', categories: [], keywords: []},
		{id: 'hidden.desktop', name: 'Hidden', icon: 'x', categories: [], keywords: [], hidden: true},
	];
	assert.deepEqual(gDesktopAppInfoSearch(apps, 'nautilus'), [['org.gnome.Nautilus.desktop']]);
	assert.deepEqual(gDesktopAppInfoSearch(apps, 'blue'), [['blueman-manager.desktop']]);
	const config = snConfigNew({'known-items': ['blueman', 'nautilus', 'hidden', 'nothing'], 'hidden-items': ['nothing']});
	const lookups = [];
	const icons = {lookup: async (name, size, scale, options) => { lookups.push([name, size, options.gicon]); return {url: 'u:' + name}; }};
	const rows = await snDialogUpdateNames(config, SnItemType.Default, apps, icons, 1);
	assert.deepEqual(rows.map(r => [r.tip, r.title, r.icon, r.hidden]), [
		['blueman', 'Bluetooth Manager', 'u:blueman', false],
		['nautilus', 'Files', 'u:/usr/share/icons/files.png', false],
		['hidden', 'hidden', 'u:hidden', false],
		['nothing', 'nothing', 'u:nothing', true],
	]);
	assert.deepEqual(lookups[1], ['/usr/share/icons/files.png', 16, false]);
});

test('sn_util weak connections drop with either object', () => {
	const instance = new SnObject(), data = new SnObject();
	let calls = 0;
	snSignalConnectWeak(instance, 'ping', () => calls++, data);
	instance.emit('ping');
	data.unref();
	instance.emit('ping');
	assert.equal(calls, 1);
	assert.equal(snContainerHasChildren({children: [1]}), true);
	assert.equal(snContainerHasChildren(null), false);
});
