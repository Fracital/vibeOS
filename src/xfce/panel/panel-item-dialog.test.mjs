import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	PanelItemDialog, DesktopItemDialogFactory, panelItemDialogShow, panelItemDialogVisible, panelItemDialogTextRenderer,
	panelModuleFromDesktopFile, readPanelItemModules, moduleDataDirs, loadPanelDialogData, GTK_RESPONSE_OK, GTK_RESPONSE_CLOSE, GTK_RESPONSE_HELP,
} from './panel-item-dialog.ts';

const module = (name, displayName, comment = null, uniqueMode = 'false') => ({ name, displayName, comment, iconName: 'org.xfce.panel.' + name, uniqueMode });

function widgets(dialog) {
	const w = {
		text: '', selected: undefined, addSensitive: undefined, presented: 0, destroyed: false, icon: undefined,
		setAddSensitive: s => { w.addSensitive = s; }, getSearchText: () => w.text, refilter: () => {},
		getSelectedRow: () => w.selected, present: () => { w.presented++; }, destroy: () => { w.destroyed = true; },
		setDragIcon: name => { w.icon = name; }, hasIcon: name => name !== 'org.xfce.panel.pager',
		select: name => { w.selected = dialog.store.find(row => row.module?.name === name); dialog.selectionChanged(); },
	};
	return w;
}

function application() {
	const calls = [];
	return {
		calls, takeDialog: () => calls.push(['take']), windowsBlocked: b => calls.push(['blocked', b]), windowSelect: w => calls.push(['select', w?.id ?? null]),
		addNewItem: (w, name) => calls.push(['add', w?.id ?? null, name]), showHelp: page => calls.push(['help', page]), kioskWarning: () => false,
		preferencesDialogVisible: () => false, providerAskRemove: id => calls.push(['ask-remove', id]),
	};
}

const modules = [
	module('clock', 'Clock', 'What time is it?'), module('systray', 'Status Tray Plugin', 'Provides status notifier items'),
	module('separator', 'Separator'), module('actions', 'Action Buttons', 'Log out, lock or other system actions'),
	module('launcher', 'Launcher', 'Program launcher with optional menu'), module('pager', 'Workspace Switcher'),
];

test('populate_store puts the launcher and separator first, then a separator row, then names in order', () => {
	const factory = new DesktopItemDialogFactory();
	factory.setModules(modules);
	const app = application();
	let w;
	const dialog = panelItemDialogShow({ id: 3 }, app, factory, d => (w = widgets(d)));
	assert.deepEqual(dialog.store.map(row => row.module?.name ?? '-'), ['launcher', 'separator', '-', 'actions', 'clock', 'systray', 'pager']);
	assert.equal(dialog.store[0].tooltip, 'Internal name: launcher');
	assert.equal(dialog.active.id, 3);
	assert.deepEqual(app.calls.slice(0, 3), [['take'], ['blocked', true], ['select', 3]]);
	assert.equal(w.presented, 1);
	assert.equal(w.addSensitive, false);
	assert.equal(panelItemDialogTextRenderer(dialog.store[4]), '<b>Clock</b>\nWhat time is it?');
	assert.equal(panelItemDialogTextRenderer(dialog.store[1]), '<b>Separator</b>\n');
	assert.equal(panelItemDialogTextRenderer(dialog.store[2]), null);

	// search: name, display name and comment, casefolded; the separator row hides
	w.text = 'STATUS';
	assert.deepEqual(dialog.visibleRows().map(row => row.module.name), ['systray']);
	w.text = 'lock';
	assert.deepEqual(dialog.visibleRows().map(row => row.module.name), ['actions', 'clock']);
	w.text = 'pager';
	assert.deepEqual(dialog.visibleRows().map(row => row.module.name), ['pager']);
	w.text = '';
	assert.equal(dialog.visibleRows().length, 7);

	w.select('clock');
	assert.equal(w.addSensitive, true);
	dialog.rowActivated();
	assert.deepEqual(app.calls.at(-1), ['add', 3, 'clock']);
	dialog.response(GTK_RESPONSE_HELP);
	assert.deepEqual(app.calls.at(-1), ['help', 'add-new-items']);

	dialog.dragBegin();
	assert.equal(w.icon, 'org.xfce.panel.clock');
	assert.equal(dialog.dragDataGet(), 'clock');
	w.select('pager');
	dialog.dragBegin();
	assert.equal(w.icon, null);
	assert.equal(dialog.dragDataReceived(12), true);
	assert.deepEqual(app.calls.at(-1), ['ask-remove', 12]);

	assert.equal(panelItemDialogShow(null, app, factory, () => assert.fail('a second dialog')), dialog);
	dialog.response(GTK_RESPONSE_CLOSE);
	assert.equal(w.destroyed, true);
	assert.equal(panelItemDialogVisible(), false);
	assert.deepEqual(app.calls.slice(-2), [['select', null], ['blocked', false]]);
});

test('a unique module in use is not usable and unique-changed updates its row', () => {
	const factory = new DesktopItemDialogFactory();
	factory.setModules([module('launcher', 'Launcher'), module('solo', 'Solo', null, 'true'), module('clock', 'Clock')]);
	const app = application();
	let w;
	const dialog = panelItemDialogShow(null, app, factory, d => (w = widgets(d)));
	const solo = () => dialog.store.find(row => row.module?.name === 'solo');
	assert.equal(solo().sensitive, true);
	w.select('solo');
	assert.equal(w.addSensitive, true);
	factory.setUseCounts(new Map([['solo', 1], ['clock', 3]]));
	assert.equal(solo().sensitive, false);
	assert.equal(w.addSensitive, false);
	dialog.response(GTK_RESPONSE_OK);
	// panel_item_dialog_response adds even an unusable module; the application refuses it
	assert.deepEqual(app.calls.at(-1), ['add', null, 'solo']);
	dialog.dragBegin();
	assert.equal(w.icon, 'window-close-symbolic');
	dialog.response(GTK_RESPONSE_CLOSE);
});

test('desktop files load like panel_module_new_from_desktop_file on Broadway', () => {
	const found = name => ['systray', 'clock', 'launcher'].includes(name);
	const systray = '[Xfce Panel]\nType=X-XFCE-PanelPlugin\nName=Status Tray Plugin\nComment=Provides status notifier items\nIcon=org.xfce.panel.systray\nX-XFCE-Module=systray\nX-XFCE-Unique=SCREEN\nX-XFCE-API=2.0\n';
	assert.deepEqual(panelModuleFromDesktopFile(systray, 'systray', found), {
		name: 'systray', displayName: 'Status Tray Plugin', comment: 'Provides status notifier items', iconName: 'org.xfce.panel.systray', uniqueMode: 'false',
	});
	assert.equal(panelModuleFromDesktopFile(systray.replace('SCREEN', 'TRUE'), 'systray', found).uniqueMode, 'true');
	assert.equal(panelModuleFromDesktopFile(systray.replace('X-XFCE-API=2.0\n', ''), 'systray', found), null);
	assert.equal(panelModuleFromDesktopFile(systray.replace('Module=systray', 'Module=whiskermenu'), 'whiskermenu', found), null);
	assert.equal(panelModuleFromDesktopFile('[Desktop Entry]\nName=x\n', 'x', found), null);
	assert.equal(panelModuleFromDesktopFile('[Xfce Panel]\nX-XFCE-Module=clock\nX-XFCE-API=2.0\n', 'clock', found).displayName, 'clock');
	assert.deepEqual(moduleDataDirs({ HOME: '/home/u', XDG_DATA_DIRS: '/usr/share:/usr/share/' }), ['/home/u/.local/share/xfce4/panel/plugins', '/usr/share/xfce4/panel/plugins']);
});

test('modules from an earlier data dir win and dialog data collects launchers, icons and programs', async () => {
	const files = {
		'/home/u/.local/share/xfce4/panel/plugins/clock.desktop': '[Xfce Panel]\nName=My Clock\nX-XFCE-Module=clock\nX-XFCE-API=2.0\n',
		'/usr/share/xfce4/panel/plugins/clock.desktop': '[Xfce Panel]\nName=Clock\nX-XFCE-Module=clock\nX-XFCE-API=2.0\n',
		'/usr/share/xfce4/panel/plugins/launcher.desktop': '[Xfce Panel]\nName=Launcher\nIcon=org.xfce.panel.launcher\nX-XFCE-Module=launcher\nX-XFCE-API=2.0\n',
		'/home/u/.config/xfce4/panel/launcher-5/1.desktop': '[Desktop Entry]\nName=Files\nIcon=system-file-manager\n',
	};
	const dirs = { '/home/u/.local/share/xfce4/panel/plugins': ['clock.desktop'], '/usr/share/xfce4/panel/plugins': ['clock.desktop', 'launcher.desktop', 'README'] };
	const services = {
		env: { HOME: '/home/u', XDG_DATA_DIRS: '/usr/share', PATH: '/usr/bin' },
		readDir: async p => { if (!(p in dirs)) throw Error('ENOENT'); return dirs[p]; },
		readFile: async p => { if (!(p in files)) throw Error('ENOENT'); return new TextEncoder().encode(files[p]); },
		stat: async p => { if (p !== '/usr/bin/xfce4-panel-profiles') throw Error('ENOENT'); return { directory: false, executable: true }; },
		lookupIcon: async (name, size) => 'icon://' + name + '/' + size,
		getProperty: async p => p === '/plugins/plugin-5/items' ? ['1.desktop'] : undefined,
		hasProperty: async p => p === '/plugins/plugin-5/items',
	};
	const found = name => ['clock', 'launcher'].includes(name);
	const read = await readPanelItemModules(services, found);
	assert.deepEqual(read.map(m => [m.name, m.displayName]), [['clock', 'My Clock'], ['launcher', 'Launcher']]);
	const data = await loadPanelDialogData(services, [{ id: 5, name: 'launcher' }, { id: 6, name: 'clock' }], found);
	assert.deepEqual(data.launchers, { 5: { displayName: 'Files', icon: { themed: 'system-file-manager' } } });
	assert.deepEqual(data.iconUrls['system-file-manager'], { 24: 'icon://system-file-manager/24', 32: 'icon://system-file-manager/32' });
	assert.deepEqual(data.programs, { 'xfpanel-switch': false, 'xfce4-panel-profiles': true, 'xfwm4-tweaks-settings': false });
	assert.equal(data.forceAllExternal, false);
});

test('PanelItemDialog without a launcher module has no separator row', () => {
	const factory = new DesktopItemDialogFactory();
	factory.setModules([module('clock', 'Clock'), module('separator', 'Separator')]);
	const dialog = new PanelItemDialog(application(), factory);
	dialog.attach(widgets(dialog));
	dialog.populateStore();
	assert.deepEqual(dialog.store.map(row => row.module?.name ?? '-'), ['separator', 'clock']);
	dialog.finalize();
});
