// Tests for xfdesktop-file-icon-manager.ts against the 37729c47 C control flow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GObject } from '../../../../vgtk/object.ts';
import { GtkAccelGroup, GtkAccelMap } from '../../common/gtk-accel.ts';
import { XfdesktopIconPositionConfigs, PositionLevel } from '../../icon-positions.ts';
import {
	XfdesktopFileIconManager, gtkDragDestFindTarget, linearPos, gFileGetParent, gFileGetBasename, gFileGetChild,
	XFDESKTOP_ICON_DRAG_TARGET, XFDESKTOP_ICON_DRAG_INFO, fetchXdsProperty,
} from '../../xfdesktop-file-icon-manager.ts';
import { gtkLabelStripMnemonic } from '../../xfdesktop-file-icon-manager-menu.ts';
import { FileDragAction, selectDragAction, selectFileDropAction, iconIsWritableDirectory } from '../../file-icons/drop-action.ts';

const { Copy, Move, Link, Ask, Private } = FileDragAction;

class FakeChannel extends GObject {
	constructor(values = {}) { super(); this.values = new Map(Object.entries(values)); this.writes = []; }
	getCached(path, fallback) { return this.values.has(path) ? this.values.get(path) : fallback; }
	async setProperty(path, value) { this.values.set(path, value); this.writes.push([path, value]); this.emit('property-changed::' + path, path, value); }
}

class FakeDesktop extends GObject {
	constructor(monitor) { super(); this.monitor = monitor; this.id = monitor.id; this.active = true; this.focus = true; this.cycled = 0; }
	getMonitor() { return this.monitor; }
	isActive() { return this.active; }
	hasToplevelFocus() { return this.focus; }
	cycleBackdrop() { this.cycled++; }
	refresh() {} arrangeIcons() {} destroy() {} setIsActive() {} monitorChanged() {}
}

class FakeIconView extends GObject {
	constructor(monitorId) {
		super();
		this.monitorId = monitorId;
		this.model = null;
		this.selected = [];
		this.calls = [];
		this.slots = new Map();
		this.items = new Map();
		this.destTargets = [{ target: XFDESKTOP_ICON_DRAG_TARGET, flags: 1, info: XFDESKTOP_ICON_DRAG_INFO }];
	}
	setModel(model) { this.model = model; this.calls.push(['setModel', model ? 'filter' : null]); }
	getModel() { return this.model; }
	setPixbufColumn() {} setIconOpacityColumn() {} setTextColumn() {} setSearchColumn() {} setSortPriorityColumn() {}
	setTooltipIconColumn() {} setTooltipTextColumn() {} setRowColumn() {} setColColumn() {}
	setSelectionMode(mode) { this.calls.push(['setSelectionMode', mode]); }
	enableDragSource(mask, targets, actions) { this.calls.push(['enableDragSource', mask, targets.map(t => t.target), actions]); }
	enableDragDest(targets, actions) {
		this.destTargets = [{ target: XFDESKTOP_ICON_DRAG_TARGET, flags: 1, info: XFDESKTOP_ICON_DRAG_INFO }, ...targets];
		this.calls.push(['enableDragDest', targets.map(t => t.target), actions]);
	}
	gtkDragDestUnset() { this.destTargets = []; this.calls.push(['gtkDragDestUnset']); }
	getDragDestTargets() { return this.destTargets; }
	drawHighlight(row, col) { this.calls.push(['drawHighlight', row, col]); }
	unsetHighlight() { this.calls.push(['unsetHighlight']); }
	widgetCoordsToItem(x, y) { return this.items.get(x + ',' + y) ?? null; }
	widgetCoordsToSlotCoords(x, y) { return this.slots.get(x + ',' + y) ?? (x >= 0 && y >= 0 ? { row: Math.floor(y / 10), col: Math.floor(x / 10) } : null); }
	getSelectedItems() { return [...this.selected]; }
	toggleCursor() { this.calls.push(['toggleCursor']); }
	selectAll() { this.calls.push(['selectAll']); }
	unselectAll() { this.calls.push(['unselectAll']); }
	setItemSensitive(key, sensitive) { this.calls.push(['setItemSensitive', key, sensitive]); }
	sortIcons(type) { this.calls.push(['sortIcons', type]); }
	destroy() { this.calls.push(['destroy']); }
}

let nextIcon = 0;
function fakeIcon(file, info, extra = {}) {
	return {
		kind: 'regular', key: 'k' + nextIcon++, file, info, monitor: null, position: null, activated: 0,
		canDelete: true, canRename: true, custom: null,
		peekFile() { return this.file; },
		peekFileInfo() { return this.info; },
		canRenameFile() { return this.canRename; },
		canDeleteFile() { return this.canDelete; },
		peekIdentifier() { return this.file; },
		setMonitor(monitor) { const changed = this.monitor !== monitor; this.monitor = monitor; return changed; },
		setPosition(row, col) {
			const changed = this.position?.row !== row || this.position?.col !== col;
			this.position = row < 0 || col < 0 ? null : { row, col };
			return changed;
		},
		getPosition() { return this.position; },
		activate() { this.activated++; return true; },
		populateContextMenu(menu) { return this.custom ? this.custom(menu) : false; },
		...extra,
	};
}

class FakeModel extends GObject {
	constructor() { super(); this.icons = []; this.changed = []; this.reloads = 0; }
	keys() { return this.icons.map(icon => icon.key); }
	getIcon(key) { return this.icons.find(icon => icon.key === key) ?? null; }
	getIconForFile(file) { return this.icons.find(icon => icon.file === file) ?? null; }
	getIconIter(icon) { return this.icons.includes(icon) ? icon.key : null; }
	rowChanged(key) { this.changed.push(key); }
	reload() { this.reloads++; }
	dispose() {}
}

class FakeFilter extends GObject {
	constructor(model, monitor) { super(); this.model = model; this.monitor = monitor; }
	keys() { return this.model.icons.filter(icon => !icon.monitor || icon.monitor === this.monitor).map(icon => icon.key); }
	row(key) { return this.getIcon(key) ? { key } : null; }
	getIcon(key) { return this.model.getIcon(key); }
	dispose() {}
}

class FakeClipboard extends GObject {
	constructor() { super(); this.canPaste = false; this.cut = new Set(); this.calls = []; }
	getCanPaste() { return this.canPaste; }
	hasCuttedFile(icon) { return this.cut.has(icon); }
	copyFiles(icons) { this.calls.push(['copy', icons.map(i => i.file)]); }
	cutFiles(icons) { this.calls.push(['cut', icons.map(i => i.file)]); }
	pasteFiles(target) { this.calls.push(['paste', target]); }
}

const sharedClipboard = new FakeClipboard();

const dirInfo = (extra = {}) => ({ size: 0, mtime: null, directory: true, kind: 'directory', readonly: false, ...extra });
const fileInfo = (mimeType, extra = {}) => ({ size: 1, mtime: null, directory: false, kind: 'regular', mimeType, ...extra });

async function setup(options = {}) {
	GtkAccelMap.reset();
	const monitor = { id: 'viewport', x: 0, y: 0, width: 800, height: 600, workarea: { x: 0, y: 0, width: 800, height: 600 }, scale: 1, primary: true };
	const desktop = new FakeDesktop(monitor);
	const channel = new FakeChannel(options.settings ?? {});
	const model = new FakeModel();
	// The clipboard manager is a process singleton, shared by every manager
	// that is still alive; reset it per test instead.
	const clipboard = sharedClipboard;
	clipboard.canPaste = false;
	clipboard.cut.clear();
	clipboard.calls.length = 0;
	const views = [];
	const calls = [];
	const dialogs = [];
	const positions = new XfdesktopIconPositionConfigs(() => {});
	const apps = options.apps ?? {};
	const desktopIcon = fakeIcon('/home/u/Desktop', dirInfo());
	const fileUtils = {
		dbusInit: () => true, dbusCleanup: () => calls.push(['dbusCleanup']),
		fileIsExecutable: info => !!info && ((info.executable && /x-shellscript|x-executable/.test(info.mimeType ?? '')) || info.mimeType === 'application/x-desktop'),
		nextNewFileName: async file => file,
		appInfoLaunch: async (app, dir, files) => { calls.push(['appInfoLaunch', app.id, dir, files]); },
		openFolders: async files => { calls.push(['openFolders', files]); },
		renameFile: async file => { calls.push(['renameFile', file]); },
		bulkRename: async (dir, files) => { calls.push(['bulkRename', dir, files]); },
		trashFiles: async files => { calls.push(['trashFiles', files]); },
		emptyTrash: async () => { calls.push(['emptyTrash']); },
		unlinkFiles: async files => { calls.push(['unlinkFiles', files]); },
		promptForTemplateFileName: async (folder, template) => folder + '/' + (template ? template.slice(template.lastIndexOf('/') + 1) : 'New Empty File'),
		promptForNewFolderName: async folder => folder + '/New Folder',
		createFileFromTemplate: async (template, dest) => { calls.push(['createFileFromTemplate', template, dest]); },
		createFolder: async folder => { calls.push(['createFolder', folder]); },
		showPropertiesDialog: async files => { calls.push(['showPropertiesDialog', files]); },
		execute: async (dir, file, files) => { calls.push(['execute', dir, file, files]); return true; },
		displayAppChooserDialog: async (file, open, preselect) => { calls.push(['displayAppChooserDialog', file, open, preselect]); },
		transferFiles: async (action, src, dst) => { calls.push(['transferFiles', action, src, dst]); },
		createDesktopFile: (folder, type, name, url, signal, callback) => { calls.push(['createDesktopFile', folder, type, name, url, !!callback]); options.onCreateDesktopFile?.(callback); },
	};
	const manager = new XfdesktopFileIconManager({
		screen: { display: { monitors: () => [monitor], subscribe: () => () => {}, activeMonitor: () => 'viewport' }, workspaceGroups: options.groups },
		desktops: [desktop], channel, backdropManager: { canCycleBackdrop: () => options.canCycle ?? false },
		accelGroup: new GtkAccelGroup(),
		dialogs: {
			confirmArrangeIcons: async () => ({ accepted: true, doNotAskAgain: false }),
			messageDialog: async (parent, dialog) => { dialogs.push(dialog); return -3; },
			showMonitorChooser: () => ({ destroy() {} }),
			popupMenu: (menu) => options.onPopup?.(menu),
		},
		folder: '/home/u/Desktop', desktopIcon,
		positionStore: { configs: positions, load: async () => {}, dispose: async () => {} },
		createIconView: d => { const view = new FakeIconView(d.id); views.push(view); return view; },
		newModel: () => model,
		newModelFilter: (_channel, _positions, xfwMonitor) => new FakeFilter(model, xfwMonitor),
		tryMigrate: async () => null,
		describeMonitor: info => ({ id: 'Broadway-0', displayName: 'Broadway-0' }),
		fileUtils,
		clipboardManagerGetForDisplay: () => clipboard,
		appInfos: {
			getAllForType: type => [...(apps[type]?.all ?? [])],
			getDefaultForType: type => apps[type]?.default ?? null,
			equal: (a, b) => a.id === b.id,
			contentTypeEquals: (a, b) => a === b,
		},
		templates: { enumerateChildren: dir => options.templates?.[dir] ?? null },
		gio: options.gio ?? {
			queryInfo: async () => null, create: async () => ({ writeAll: async () => {}, close: async () => {} }),
			delete: async () => {}, findProgramInPath: async () => null, spawnAsync: async () => {}, spawnCommandLine: async () => {},
		},
		homeDir: '/home/u',
		templatesDir: options.templatesDir ?? '/home/u/Templates',
		reportError: error => { throw error; },
	});
	// No saved layout: the view waits for the legacy migration attempt.
	await manager.settled();
	return { manager, desktop, channel, model, clipboard, views, calls, dialogs, positions, desktopIcon, monitor, view: views[0] };
}

function flatten(items) {
	return items.map(item => {
		if (item.kind === 'separator') return '---';
		const text = (item.mnemonic ?? item.label) + (item.sensitive === false ? ' (insensitive)' : '');
		return item.kind === 'submenu' ? [text, flatten(item.children)] : text;
	});
}

function select(env, ...icons) {
	for (const icon of icons) if (!env.model.icons.includes(icon)) env.model.icons.push(icon);
	env.view.selected = icons.map(icon => icon.key);
}

function ready(env) {
	env.model.emit('ready');
}

test('the icon view is set up in finish_create_icon_view order and gets its model on ready', async () => {
	const env = await setup();
	assert.deepEqual(env.view.calls.slice(0, 3), [
		['setSelectionMode', 'multiple'],
		['enableDragSource', 1 | 4 | 256, ['text/uri-list'], Link | Copy | Move],
		['gtkDragDestUnset'],
	]);
	assert.equal(env.view.model, null);
	ready(env);
	assert.equal(env.view.model?.constructor.name, 'FakeFilter');
	assert.deepEqual(env.view.calls.at(-1), ['enableDragDest', ['text/uri-list', 'XdndDirectSave0', 'application/octet-stream', '_NETSCAPE_URL'], Link | Copy | Move]);
	assert.equal(env.model.reloads, 1);
});

test('the desktop root menu matches the C item order, mnemonics and sensitivity', async () => {
	const env = await setup({
		canCycle: true,
		groups: { listGroups: () => [{ id: 'g', workspaceIds: [0], activeWorkspace: 0, canCreate: false, removableWorkspaceIds: [] }], createWorkspace: async () => {}, removeWorkspace: async () => {}, subscribe: () => () => {} },
		templates: {
			'/home/u/Templates': [
				{ name: 'b.txt', displayName: 'b.txt', isHidden: false, isBackup: false, directory: false, icon: 'text-plain' },
				{ name: '.hidden', displayName: '.hidden', isHidden: true, isBackup: false, directory: false, icon: null },
				{ name: 'Office', displayName: 'Office', isHidden: false, isBackup: false, directory: true, icon: 'folder' },
				{ name: 'Empty', displayName: 'Empty', isHidden: false, isBackup: false, directory: true, icon: 'folder' },
				{ name: 'a.sh', displayName: 'a.sh', isHidden: false, isBackup: false, directory: false, icon: null },
			],
			'/home/u/Templates/Office': [{ name: 'memo.odt', displayName: 'memo.odt', isHidden: false, isBackup: false, directory: false, icon: null }],
			'/home/u/Templates/Empty': [],
		},
	});
	ready(env);
	const menu = env.manager.getContextMenu(env.desktop, 25, 35);
	assert.deepEqual(flatten(menu.items), [
		'Create _Launcher...', 'Create _URL Link...', 'Create _Folder...',
		['Create _Document', [['Office', ['memo']], 'a', 'b', '---', '_Empty File']],
		'---', '_Paste (insensitive)', '---',
		'_Open in New Window', 'Arrange Desktop _Icons', '_Next Background', '---', 'Desktop _Settings...',
	]);
	assert.equal(menu.menuParent, null);
	assert.equal(menu.items[0].label, 'Create Launcher...');
	assert.equal(menu.items[0].iconName, 'application-x-executable');
	assert.equal(menu.items[3].children[0].markup, true);
	// Create Launcher carries the popup slot (row 3, col 2).
	menu.activate(menu.items[0].action);
	assert.deepEqual(env.calls.at(-1), ['createDesktopFile', '/home/u/Desktop', 'Application', null, null, true]);
});

test('no templates and a paste-capable clipboard', async () => {
	const env = await setup({ templatesDir: '/home/u' });
	env.clipboard.canPaste = true;
	ready(env);
	const menu = env.manager.getContextMenu(env.desktop, 0, 0);
	assert.deepEqual(flatten(menu.items).slice(3, 6), [['Create _Document', ['No templates installed (insensitive)', '---', '_Empty File']], '---', '_Paste']);
	assert.equal(flatten(menu.items).includes('_Next Background'), false);
});

const text = fakeIcon('/home/u/Desktop/a.txt', fileInfo('text/plain'));
const apps = {
	'text/plain': { all: [{ id: 'gedit', name: 'Gedit', icon: 'gedit' }, { id: 'mousepad', name: 'Mousepad', icon: 'mousepad' }], default: { id: 'mousepad', name: 'Mousepad', icon: 'mousepad' } },
	'image/png': { all: ['a', 'b', 'c', 'd'].map(id => ({ id, name: id.toUpperCase(), icon: null })), default: null },
};
const iconTail = ['Cu_t', '_Copy', '---', 'Mo_ve to Trash', '_Delete', '---', '_Rename...', '---', '_Properties...'];

test('one regular file: default application first, inline Open With items', async () => {
	const env = await setup({ apps });
	ready(env);
	select(env, text);
	const menu = env.manager.getContextMenu(env.desktop, 0, 0);
	assert.deepEqual(flatten(menu.items), [
		'_Open With "Mousepad"', '---', 'Open With "Gedit"',
		'Ope_n With Other Application...', '---', 'Set Defa_ult Application...', '---',
		...iconTail,
	]);
	assert.equal(menu.items[0].label, 'Open With "Mousepad"');
	assert.equal(menu.items[2].markup, true);
	assert.equal(menu.items[2].pixelSize, 16);
	menu.activate(menu.items[2].action);
	assert.deepEqual(env.calls.at(-1), ['appInfoLaunch', 'gedit', '/home/u/Desktop', ['/home/u/Desktop/a.txt']]);
});

test('three or more other applications go to an Open With submenu', async () => {
	const env = await setup({ apps });
	ready(env);
	select(env, fakeIcon('/home/u/Desktop/p.png', fileInfo('image/png')));
	const items = flatten(env.manager.getContextMenu(env.desktop, 0, 0).items);
	assert.deepEqual(items.slice(0, 4), [
		'_Open With "A"', '---',
		['Ope_n With', ['Open With "B"', 'Open With "C"', 'Open With "D"', '---', 'Ope_n With Other Application...', '---', 'Set Defa_ult Application...']],
		'---',
	]);
});

test('one folder, writable, with show-delete off', async () => {
	const env = await setup({ settings: { '/desktop-menu/show-delete': false } });
	env.clipboard.canPaste = true;
	ready(env);
	select(env, fakeIcon('/home/u/Desktop/dir', dirInfo()));
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), [
		'_Open', '---', 'Cu_t', '_Copy', 'Paste Into Folder', '---', 'Mo_ve to Trash', '---', '_Rename...', '---', '_Properties...',
	]);
	env.channel.setProperty('/desktop-menu/show-delete', true);
	assert.ok(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items).includes('_Delete'));
});

test('executable script and desktop file', async () => {
	const env = await setup();
	ready(env);
	select(env, fakeIcon('/home/u/Desktop/run.sh', fileInfo('application/x-shellscript', { executable: true })));
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), [
		'_Execute', '---', 'Ope_n With Other Application...', '---', ...iconTail,
	]);
	const launcher = fakeIcon('/home/u/Desktop/app.desktop', fileInfo('application/x-desktop'));
	select(env, launcher);
	const menu = env.manager.getContextMenu(env.desktop, 0, 0);
	assert.deepEqual(flatten(menu.items), [
		'_Execute', '---', 'Edit _Launcher', '---', 'Ope_n With Other Application...', '---', ...iconTail,
	]);
	assert.equal(menu.items[2].iconName, 'gtk-edit');
});

test('special icons: a custom menu replaces the generic one; Home gets the folder menu', async () => {
	const env = await setup();
	ready(env);
	const trash = fakeIcon('trash:///', dirInfo(), { kind: 'special' });
	trash.custom = menu => { menu.append({ kind: 'item', label: 'Empty Trash', sensitive: true }, () => {}); return true; };
	select(env, trash);
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), ['Empty Trash']);
	const home = fakeIcon('/home/u', dirInfo(), { kind: 'special', canDelete: false, canRename: false });
	select(env, home);
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), [
		'_Open', '---', 'Cu_t (insensitive)', '_Copy', 'Paste Into Folder (insensitive)', '---',
		'Mo_ve to Trash (insensitive)', '_Delete (insensitive)', '---', '_Rename... (insensitive)', '---', '_Properties...',
	]);
});

test('multiple selections: shared applications, and special icons in the mix', async () => {
	const env = await setup({ apps });
	ready(env);
	const other = fakeIcon('/home/u/Desktop/b.txt', fileInfo('text/plain'));
	other.canDelete = false;
	select(env, text, other);
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), [
		'_Open With "Mousepad"', '---', 'Open With "Gedit"', '---', ...iconTail,
	]);
	const home = fakeIcon('/home/u', dirInfo(), { kind: 'special' });
	select(env, text, home);
	assert.deepEqual(flatten(env.manager.getContextMenu(env.desktop, 0, 0).items), ['_Open all', '---', '_Properties...']);
});

test('menu callbacks dispatch to the file utilities and clipboard', async () => {
	const env = await setup();
	ready(env);
	const dir = fakeIcon('/home/u/Desktop/dir', dirInfo());
	select(env, dir);
	const menu = env.manager.getContextMenu(env.desktop, 0, 0);
	const byLabel = label => menu.items.find(item => item.mnemonic === label);
	menu.activate(byLabel('Cu_t').action);
	menu.activate(byLabel('Mo_ve to Trash').action);
	menu.activate(byLabel('_Delete').action);
	menu.activate(byLabel('_Rename...').action);
	menu.activate(byLabel('_Properties...').action);
	menu.activate(byLabel('_Open').action);
	await env.manager.settled();
	assert.deepEqual(env.clipboard.calls, [['cut', ['/home/u/Desktop/dir']]]);
	assert.deepEqual(env.calls, [
		['trashFiles', ['/home/u/Desktop/dir']], ['unlinkFiles', ['/home/u/Desktop/dir']],
		['renameFile', '/home/u/Desktop/dir'], ['showPropertiesDialog', ['/home/u/Desktop/dir']],
		['openFolders', ['/home/u/Desktop/dir']],
	]);
	dir.canRename = false;
	env.manager.getContextMenu(env.desktop, 0, 0);
	env.manager.actionRename();
	assert.equal(env.dialogs.at(-1).primary, 'The files could not be renamed');
	assert.equal(env.dialogs.at(-1).secondary, 'None of the icons selected support being renamed.');
});

test('creating a folder from the root menu records the popup slot', async () => {
	const env = await setup();
	ready(env);
	const menu = env.manager.getContextMenu(env.desktop, 25, 35);
	menu.activate(menu.items[2].action);
	await env.manager.settled();
	assert.deepEqual(env.calls.at(-1), ['createFolder', '/home/u/Desktop/New Folder']);
	assert.deepEqual(env.positions.lookup('/home/u/Desktop/New Folder'), { monitor: env.manager.xfwMonitor(env.monitor), row: 3, col: 2 });
});

test('keyboard actions run on the focused desktop only', async () => {
	const env = await setup();
	ready(env);
	select(env, text);
	env.manager.actionCopy();
	env.desktop.focus = false;
	env.manager.actionCut();
	env.manager.toggleCursorIcon();
	assert.deepEqual(env.clipboard.calls, [['copy', ['/home/u/Desktop/a.txt']]]);
	env.manager.actionToggleShowHidden();
	assert.deepEqual(env.channel.writes.at(-1), ['/desktop-icons/show-hidden-files', true]);
	env.manager.actionOpenTrash();
	await env.manager.settled();
	assert.deepEqual(env.calls.at(-1), ['openFolders', ['trash:///']]);
});

test('icon moves and grid resizes update the position configs', async () => {
	const env = await setup();
	ready(env);
	const a = fakeIcon('/home/u/Desktop/a', fileInfo('text/plain'));
	const b = fakeIcon('/home/u/Desktop/b', fileInfo('text/plain'));
	const c = fakeIcon('/home/u/Desktop/c', fileInfo('text/plain'));
	env.model.icons.push(a, b, c);
	env.view.emit('icon-moved', env.view, a.key, 1, 2);
	env.view.emit('icon-moved', env.view, b.key, 9, 9);
	assert.deepEqual(a.position, { row: 1, col: 2 });
	assert.ok(env.model.changed.includes(a.key));
	c.position = { row: 0, col: 0 };
	env.view.emit('start-grid-resize', 4, 4);
	assert.equal(env.view.model, null);
	// a keeps its cached slot; b's cached slot is off the grid; c has no
	// cached position and, with a primary monitor, is cleared too.
	assert.deepEqual(a.position, { row: 1, col: 2 });
	assert.equal(b.position, null);
	assert.equal(c.position, null);
	assert.equal(env.positions.lookup(b.file), null);
	env.view.emit('end-grid-resize');
	assert.equal(env.view.model?.constructor.name, 'FakeFilter');
	assert.equal(linearPos(1, 4, 2, 4), 9);
	assert.equal(linearPos(4, 4, 0, 4), -1);
});

test('sort and reload go to the views', async () => {
	const env = await setup();
	ready(env);
	await env.manager.sortIcons('descending', 0);
	assert.deepEqual(env.view.calls.at(-1), ['sortIcons', 'descending']);
	env.desktop.active = false;
	env.view.calls.length = 0;
	await env.manager.sortIcons('ascending', 0);
	assert.deepEqual(env.view.calls, []);
	await env.manager.sortIcons('ascending', 1);
	assert.deepEqual(env.view.calls, [['sortIcons', 'ascending']]);
	env.manager.reload();
	assert.equal(env.view.model, null);
	assert.equal(env.model.reloads, 2);
});

test('a frozen manager defers the model until thaw', async () => {
	const env = await setup();
	env.manager.freeze();
	ready(env);
	assert.equal(env.view.model, null);
	env.manager.thaw();
	assert.equal(env.view.model?.constructor.name, 'FakeFilter');
});

test('clipboard changes set cut icons insensitive', async () => {
	const env = await setup();
	ready(env);
	env.model.icons.push(text);
	env.clipboard.cut.add(text);
	env.clipboard.emit('changed');
	assert.deepEqual(env.view.calls.at(-1), ['setItemSensitive', text.key, false]);
});

test('icon-removed forgets positions of non-volume icons', async () => {
	const env = await setup();
	ready(env);
	env.view.emit('icon-moved', env.view, (env.model.icons.push(text), text.key), 2, 2);
	assert.ok(env.positions.lookup(text.file));
	env.model.emit('icon-removed', text);
	assert.equal(env.positions.lookup(text.file), null);
});

test('model errors show the C dialog text', async () => {
	const env = await setup();
	env.model.emit('error', { domain: 'xfdesktop-file-icon-model-error-quark', code: 2, message: 'boom' });
	env.model.emit('error', { domain: 'g-io-error-quark', code: 1, message: 'x' });
	assert.deepEqual(env.dialogs.map(d => [d.title, d.iconName, d.primary, d.secondary]), [
		['Desktop Folder Error', 'dialog-warning', 'Failed to load the desktop folder', 'boom'],
		['Desktop Folder Error', 'dialog-error', 'A desktop file icon error occurred', 'x'],
	]);
});

function fakeContext(extra = {}) {
	const ctx = {
		actions: Copy | Move | Link, suggestedAction: Copy, targets: ['text/uri-list'], sourceWidget: null,
		log: [], property: null,
		status(action, time) { this.log.push(['status', action]); },
		getData(target) { this.log.push(['getData', target]); },
		finish(success) { this.log.push(['finish', success]); },
		getSourceProperty() { return this.property; },
		changeSourceProperty(name, type, value) { this.log.push(['changeSourceProperty', type, value]); },
		...extra,
	};
	return ctx;
}

test('drag motion asks for data first, then answers with the selected action', async () => {
	const gio = {
		queryInfo: async (file, attrs) => attrs === 'access::can-write' ? { size: 0, mtime: null, directory: true, readonly: false } : { size: 0, mtime: null, directory: false, filesystemId: 'fs1' },
		create: async () => ({}), delete: async () => {}, findProgramInPath: async () => null, spawnAsync: async () => {}, spawnCommandLine: async () => {},
	};
	const env = await setup({ gio });
	env.desktopIcon.info = dirInfo({ filesystemId: 'fs1' });
	ready(env);
	const ctx = fakeContext();
	assert.equal(env.view.emit('drag-motion', ctx, 5, 5, 1), true);
	assert.deepEqual(ctx.log, [['getData', 'text/uri-list'], ['status', 0]]);
	const bytes = new TextEncoder().encode('file:///tmp/x.txt\r\n');
	env.view.emit('drag-data-received', ctx, 5, 5, { target: 'text/uri-list', type: 'text/uri-list', length: bytes.length, data: bytes }, 1000, 1);
	await env.manager.settled();
	ctx.log.length = 0;
	env.view.emit('drag-motion', ctx, 5, 5, 2);
	await env.manager.settled();
	assert.deepEqual(ctx.log, [['status', Move]]);
	assert.deepEqual(env.view.calls.at(-1), ['drawHighlight', 0, 0]);
	// A drop on the desktop transfers into the folder and records the slot.
	assert.equal(env.view.emit('drag-drop', ctx, 5, 5, 3), true);
	ctx.log.length = 0;
	env.view.emit('drag-data-received', ctx, 5, 5, { target: 'text/uri-list', type: 'text/uri-list', length: bytes.length, data: bytes }, 1000, 3);
	await env.manager.settled();
	assert.deepEqual(env.calls.at(-1), ['transferFiles', Move, ['/tmp/x.txt'], ['/home/u/Desktop']]);
	assert.deepEqual(ctx.log, [['finish', true]]);
	assert.equal(env.positions.lookup('/home/u/Desktop/x.txt').row, 0);
});

test('external URI drop uses the final data after a protected empty motion preview', async () => {
	const env = await setup();
	ready(env);
	const ctx = fakeContext({ actions: Copy, suggestedAction: Copy });
	env.view.emit('drag-motion', ctx, 5, 5, 1);
	env.view.emit('drag-data-received', ctx, 5, 5, { target: 'text/uri-list', type: 'text/uri-list', length: -1, data: null }, 1000, 1);
	await env.manager.settled();
	env.view.emit('drag-drop', ctx, 5, 5, 2);
	const bytes = new TextEncoder().encode('file:///tmp/a%20b.txt\r\n');
	env.view.emit('drag-data-received', ctx, 5, 5, { target: 'text/uri-list', type: 'text/uri-list', length: bytes.length, data: bytes }, 1000, 2);
	await env.manager.settled();
	assert.deepEqual(env.calls.at(-1), ['transferFiles', Copy, ['/tmp/a b.txt'], ['/home/u/Desktop/a b.txt']]);
	assert.deepEqual(ctx.log.at(-1), ['finish', true]);
});

test('drag motion outside the grid and internal moves to empty slots are left to the view', async () => {
	const env = await setup();
	ready(env);
	assert.equal(env.view.emit('drag-motion', fakeContext(), -5, -5, 1), false);
	const internal = fakeContext({ targets: [XFDESKTOP_ICON_DRAG_TARGET], sourceWidget: 'viewport' });
	assert.equal(env.view.emit('drag-motion', internal, 5, 5, 1), false);
	const url = fakeContext({ targets: ['_NETSCAPE_URL'] });
	assert.equal(env.view.emit('drag-motion', url, 5, 5, 1), true);
	assert.deepEqual(url.log, [['status', Link]]);
});

test('ask drops pop the Copy/Move/Link menu and use the chosen action', async () => {
	let popup;
	const gio = {
		queryInfo: async () => null, create: async () => ({}), delete: async () => {},
		findProgramInPath: async () => null, spawnAsync: async () => {}, spawnCommandLine: async () => {},
	};
	const env = await setup({ gio, onPopup: menu => { popup = menu; } });
	ready(env);
	const dir = fakeIcon('/home/u/Desktop/dir', dirInfo());
	env.model.icons.push(dir);
	env.view.items.set('5,5', dir.key);
	const ctx = fakeContext({ actions: Copy | Move | Ask, suggestedAction: Ask });
	const bytes = new TextEncoder().encode('file:///tmp/y\n');
	env.view.emit('drag-motion', ctx, 5, 5, 1);
	env.view.emit('drag-drop', ctx, 5, 5, 1);
	env.view.emit('drag-data-received', ctx, 5, 5, { target: 'text/uri-list', type: 'text/uri-list', length: bytes.length, data: bytes }, 1000, 1);
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(flatten(popup.items), ['Copy _Here', '_Move Here', '---', '_Cancel']);
	assert.equal(popup.menuParent, 'viewport');
	popup.deactivate();
	popup.activate(popup.items[0].action);
	await env.manager.settled();
	assert.deepEqual(env.calls.at(-1), ['transferFiles', Copy, ['/tmp/y'], ['/home/u/Desktop/dir/y']]);
});

test('drag-data-get sets the selected icons as URIs', async () => {
	const env = await setup();
	ready(env);
	select(env, text);
	let uris;
	env.view.emit('drag-data-get', fakeContext(), { setUris: value => { uris = value; return true; } }, 1000, 1);
	assert.deepEqual(uris, ['file:///home/u/Desktop/a.txt']);
});

test('XDS drops name the file through the source property', async () => {
	const env = await setup();
	ready(env);
	const ctx = fakeContext({ targets: ['XdndDirectSave0', 'application/octet-stream'] });
	ctx.property = { type: 'text/plain', data: new TextEncoder().encode('saved.bin') };
	assert.deepEqual(fetchXdsProperty(ctx), { value: 'saved.bin', actualType: 'text/plain' });
	assert.equal(env.view.emit('drag-drop', ctx, 15, 25, 1), true);
	await env.manager.settled();
	assert.deepEqual(ctx.log, [['changeSourceProperty', 'text/plain', 'file:///home/u/Desktop/saved.bin'], ['getData', 'XdndDirectSave0']]);
	assert.deepEqual(env.positions.lookup('/home/u/Desktop/saved.bin').row, 2);
	ctx.log.length = 0;
	env.view.emit('drag-data-received', ctx, 15, 25, { target: 'XdndDirectSave0', type: 'XdndDirectSave0', length: 1, data: new Uint8Array([70]) }, 1001, 2);
	await env.manager.settled();
	assert.deepEqual(ctx.log, [['getData', 'application/octet-stream']]);
});

test('gtk_drag_dest_find_target honours list order and SAME_APP', async () => {
	const targets = [{ target: XFDESKTOP_ICON_DRAG_TARGET, flags: 1, info: 9999 }, { target: 'text/uri-list', flags: 0, info: 1000 }];
	assert.equal(gtkDragDestFindTarget('v', fakeContext({ targets: ['text/uri-list', XFDESKTOP_ICON_DRAG_TARGET] }), targets), 'text/uri-list');
	assert.equal(gtkDragDestFindTarget('v', fakeContext({ targets: ['text/uri-list', XFDESKTOP_ICON_DRAG_TARGET], sourceWidget: 'v' }), targets), XFDESKTOP_ICON_DRAG_TARGET);
	assert.equal(gtkDragDestFindTarget('v', fakeContext({ targets: ['x'] }), targets), null);
});

test('select_drag_action agrees with the prefetched compatibility API', async () => {
	const cases = [
		{ dest: dirInfo({ filesystemId: 'a' }), uri: 'file:///d', parentWritable: true, fs: 'a', actions: Copy | Move | Link, suggested: Copy },
		{ dest: dirInfo({ filesystemId: 'a' }), uri: 'file:///d', parentWritable: true, fs: 'b', actions: Copy | Move | Link, suggested: Move },
		{ dest: dirInfo({ filesystemId: 'a' }), uri: 'file:///d', parentWritable: false, fs: 'a', actions: Copy | Move, suggested: Move },
		{ dest: dirInfo(), uri: 'trash:///', parentWritable: true, fs: undefined, actions: Copy | Move, suggested: Copy },
		{ dest: dirInfo(), uri: 'trash:///', parentWritable: false, fs: undefined, actions: Copy | Move, suggested: Move },
		{ dest: dirInfo(), uri: 'file:///d', parentWritable: true, fs: undefined, actions: Copy | Move | Ask, suggested: Move },
		{ dest: dirInfo({ readonly: true }), uri: 'file:///d', parentWritable: true, fs: undefined, actions: Copy, suggested: Copy },
		{ dest: fileInfo('application/x-desktop'), uri: 'file:///d.desktop', parentWritable: true, fs: undefined, actions: Copy | Private, suggested: Move },
	];
	for (const item of cases) {
		const queries = {
			getParent: gFileGetParent,
			queryCanWrite: async () => ({ size: 0, mtime: null, directory: true, readonly: !item.parentWritable }),
			queryFilesystem: async () => ({ size: 0, mtime: null, directory: false, filesystemId: item.fs }),
			fileEqual: (a, b) => a === b, getUri: file => file,
			fileIsExecutable: info => info.mimeType === 'application/x-desktop',
		};
		const result = await selectDragAction(item.uri, item.dest, ['file:///s/x'], item.actions, item.suggested, queries);
		const compat = selectFileDropAction({
			uri: item.uri, directory: item.dest.directory, canWrite: item.dest.readonly === undefined ? undefined : !item.dest.readonly,
			filesystemId: item.dest.filesystemId, executable: queries.fileIsExecutable(item.dest),
		}, [{ uri: 'file:///s/x', parentWritable: item.parentWritable, info: { filesystemId: item.fs } }], item.actions, item.suggested);
		assert.deepEqual([result.selected, result.actions], [compat.selected, compat.allowed], JSON.stringify(item));
	}
	assert.deepEqual(await selectDragAction(null, null, [], Copy, Copy, {}), { selected: 0, actions: 0 });
	assert.equal(iconIsWritableDirectory(dirInfo({ readonly: undefined })), true);
	assert.equal(iconIsWritableDirectory(fileInfo('text/plain')), false);
});

test('GFile and mnemonic helpers', async () => {
	assert.equal(gFileGetParent('/home/u/a'), '/home/u');
	assert.equal(gFileGetParent('/a'), '/');
	assert.equal(gFileGetParent('/'), null);
	assert.equal(gFileGetParent('trash:///'), null);
	assert.equal(gFileGetBasename('file:///tmp/a%20b'), 'a b');
	assert.equal(gFileGetChild('/home/u', 'x y'), '/home/u/x y');
	assert.equal(gtkLabelStripMnemonic('Mo_ve to Trash'), 'Move to Trash');
	assert.equal(gtkLabelStripMnemonic('a__b'), 'a_b');
});

test('dispose releases the clipboard, views and D-Bus reference', async () => {
	const env = await setup();
	ready(env);
	const handlers = env.clipboard.connections.size;
	await env.manager.disposeAsync();
	assert.deepEqual(env.view.calls.at(-1), ['destroy']);
	assert.deepEqual(env.calls.at(-1), ['dbusCleanup']);
	assert.equal(env.clipboard.connections.size, handlers - 1);
	void PositionLevel;
});
