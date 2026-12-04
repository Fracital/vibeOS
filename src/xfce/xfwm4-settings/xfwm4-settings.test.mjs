// Window Manager dialog model tests. Expected values come from xfwm4 4.20
// settings-dialogs/xfwm4-settings.c, libxfce4ui 4.21.9 xfce-shortcuts-provider.c
// and, for GHashTable order, a host oracle built with cc against GLib 2.84
// (ghash.c is unchanged in the wasm build's GLib 2.86).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {XfwmSettings, gHashTableKeys, gStrHash, gUtf8Collate, buildFilename, themeDirs, xfceRcHasEntry,
	sortSequence, sortChangedPosition} from './xfwm4-settings.ts';

class Channel {
	constructor(properties = {}) { this.properties = {...properties}; }
	handlers = new Map();
	writes = [];
	resets = [];
	next = 1;
	connect(name, callback) { const id = this.next++; this.handlers.set(id, [name, callback]); return id; }
	disconnect(id) { this.handlers.delete(id); }
	async getProperty(path, fallback) { return this.properties[path] ?? fallback; }
	async getProperties(base) { return Object.fromEntries(Object.entries(this.properties).filter(([p]) => p.startsWith(base + '/'))); }
	emit(path, value) {
		for (const [signal, callback] of [...this.handlers.values()]) {
			if (signal === 'property-changed' || signal === 'property-changed::' + path) callback(this, path, value);
		}
	}
	async setProperty(path, value, signature) { this.writes.push([path, value, signature]); this.properties[path] = value; this.emit(path, value); }
	async resetProperty(path, recursive) {
		this.resets.push(path);
		const keys = Object.keys(this.properties).filter(key => key === path || (recursive && key.startsWith(path + '/')));
		if (!keys.length) throw Object.assign(Error('Property does not exist'), {name: 'org.xfce.Xfconf.Error.PropertyNotFound'});
		for (const key of keys) { delete this.properties[key]; this.emit(key, undefined); }
	}
	remove(path) { delete this.properties[path]; this.emit(path, undefined); }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const themeFiles = (tree, unreadable = new Set()) => ({
	readDir: async path => { if (!tree[path]) throw Error('ENOENT'); return Object.keys(tree[path]); },
	stat: async path => {
		for (const [dir, entries] of Object.entries(tree)) {
			for (const [name, rc] of Object.entries(entries)) {
				if (path === dir + '/' + name + '/xfwm4/themerc' && rc !== null) return {directory: rc === 'dir'};
			}
		}
		throw Error('ENOENT');
	},
	readFile: async path => {
		if (unreadable.has(path)) throw Error('EACCES');
		for (const [dir, entries] of Object.entries(tree)) {
			for (const [name, rc] of Object.entries(entries)) {
				if (path === dir + '/' + name + '/xfwm4/themerc') {
					if (rc === 'dir') throw Error('EISDIR');
					return new TextEncoder().encode(rc);
				}
			}
		}
		throw Error('ENOENT');
	},
});
const create = (channel, shortcuts, files = themeFiles({}), env = {HOME: '/home/user'}) => {
	const published = {settings: [], themes: [], rows: []};
	const model = new XfwmSettings(channel, shortcuts, files, env, value => published.settings.push(value),
		value => published.themes.push(value), value => published.rows.push(value));
	return {model, published};
};

// Shipped xfce4-keyboard-shortcuts.xml /xfwm4/default entries, cloned to
// custom, plus the two grave chords of build-xfwm4-settings-wasm.sh:188-191
// and /override, in file order. order is the oracle's g_hash_table_foreach
// visit order as indices into keys.
const shipped = [['<Alt>Insert','add_workspace_key'],['Escape','cancel_key'],['Left','left_key'],['Right','right_key'],['Up','up_key'],
	['Down','down_key'],['<Alt>Tab','cycle_windows_key'],['<Alt><Shift>Tab','cycle_reverse_windows_key'],['<Alt>Delete','del_workspace_key'],
	['<Primary><Alt>Down','down_workspace_key'],['<Primary><Alt>Left','left_workspace_key'],['<Shift><Alt>Page_Down','lower_window_key'],
	['<Alt>F4','close_window_key'],['<Alt>F6','stick_window_key'],['<Alt>F7','move_window_key'],['<Alt>F8','resize_window_key'],
	['<Alt>F9','hide_window_key'],['<Alt>F10','maximize_window_key'],['<Alt>F11','fullscreen_key'],['<Alt>F12','above_key'],
	['<Primary><Shift><Alt>Left','move_window_left_key'],['<Primary><Alt>End','move_window_next_workspace_key'],
	['<Primary><Alt>Home','move_window_prev_workspace_key'],['<Primary><Shift><Alt>Right','move_window_right_key'],
	['<Primary><Shift><Alt>Up','move_window_up_key'],
	...[1,2,3,4,5,6,7,8,9].map(n => ['<Primary><Alt>KP_' + n, 'move_window_workspace_' + n + '_key']),
	['<Alt>space','popup_menu_key'],['<Shift><Alt>Page_Up','raise_window_key'],['<Primary><Alt>Right','right_workspace_key'],
	['<Super>d','show_desktop_key'],['<Primary><Alt>Up','up_workspace_key'],['<Super>Tab','switch_window_key'],
	...[1,2,3,4,5,6,7,8,9,10,11,12].map(n => ['<Primary>F' + n, 'workspace_' + n + '_key']),
	['<Super>KP_Left','tile_left_key'],['<Super>KP_Right','tile_right_key'],['<Super>KP_Down','tile_down_key'],['<Super>KP_Up','tile_up_key'],
	['<Super>KP_Page_Up','tile_up_right_key'],['<Super>KP_Home','tile_up_left_key'],['<Super>KP_End','tile_down_left_key'],
	['<Super>KP_Next','tile_down_right_key'],['<Primary><Alt>grave','cycle_windows_key'],['<Primary><Alt><Shift>grave','cycle_reverse_windows_key']];
const shippedKeys = [...shipped.map(([accel]) => '/xfwm4/custom/' + accel), '/xfwm4/custom/override'];
const shippedOrder = [20, 19, 0, 55, 26, 44, 13, 59, 27, 45, 14, 10, 11, 2, 28, 46, 61, 60, 49, 9, 53, 5, 29, 47, 15, 1, 50, 8, 4, 58,
	52, 16, 48, 30, 51, 54, 23, 31, 7, 22, 32, 21, 33, 34, 35, 57, 37, 40, 36, 41, 17, 3, 56, 42, 6, 62, 24, 12, 18, 25, 43, 39, 38];

test('GHashTable visit order matches the GLib oracle on the shipped shortcuts', () => {
	assert.deepEqual(gHashTableKeys(shippedKeys), shippedOrder.map(i => shippedKeys[i]));
	assert.equal(gStrHash(''), 5381);
	assert.equal(gStrHash('a'), 177670);
	// signed char: a UTF-8 byte above 0x7f is added as a negative value.
	assert.equal(gStrHash('é'), (Math.imul(Math.imul(5381, 33) - 61, 33) - 87) >>> 0);
	assert.deepEqual(gHashTableKeys(['a', 'b', 'c']), ['b', 'a', 'c']);
	assert.deepEqual(gHashTableKeys(['a', 'a']), ['a']);
});

test('the shown accelerator of a feature is the last one in GHashTable order', async () => {
	// Same insertion order as the oracle input: shortcuts, then /override.
	const properties = {'/providers': ['xfwm4']};
	for (const [accel, feature] of shipped) properties['/xfwm4/custom/' + accel] = feature;
	properties['/xfwm4/custom/override'] = true;
	const {model, published} = create(new Channel(), new Channel(properties));
	await model.constructed();
	const rows = published.rows.at(-1);
	// File order would make <Primary><Alt>grave last; the table visits it first.
	assert.equal(rows.find(row => row.feature === 'cycle_windows_key').shortcut, '<Alt>Tab');
	assert.equal(rows.find(row => row.feature === 'cycle_reverse_windows_key').shortcut, '<Alt><Shift>Tab');
	model.dispose();
});

test('g_utf8_collate is NFKC code point order and Default sorts first', () => {
	assert.equal(gUtf8Collate('Arc', 'Arc-Dark'), -1);
	assert.equal(gUtf8Collate('arc', 'Arc'), 1);
	assert.equal(gUtf8Collate('ﬁ', 'fi'), 0);
	assert.equal(gUtf8Collate('Z', 'a'), -1);
	const names = ['light', 'Arc-Lighter', 'Default', 'Arc', 'Dark', 'Arc-Dark', 'Light'];
	const sorted = names.map(name => ({name})).sort(XfwmSettings.themeSortFunc).map(theme => theme.name);
	assert.deepEqual(sorted, ['Default', 'Arc', 'Arc-Dark', 'Arc-Lighter', 'Dark', 'Light', 'light']);
});

test('theme directories follow xfce_resource_dirs then the pushed DATADIR', () => {
	assert.deepEqual(themeDirs({HOME: '/home/user'}), ['/home/user/.themes', '/home/user/.local/share/themes',
		'/usr/share/themes', '/usr/local/share/themes', '/usr/share/themes']);
	assert.deepEqual(themeDirs({HOME: '/home/user', XDG_DATA_HOME: '/data/', XDG_DATA_DIRS: '/opt/share/:relative::/usr/share'}),
		['/home/user/.themes', '/data/themes', '/opt/share/themes', '/usr/share/themes', '/usr/share/themes']);
	assert.equal(buildFilename('/usr/share/', 'themes'), '/usr/share/themes');
	assert.equal(buildFilename('/', 'Arc', 'xfwm4', 'themerc'), '/Arc/xfwm4/themerc');
	assert.equal(buildFilename('', 'themes'), 'themes');
});

test('xfce_rc_has_entry reads only the default group', () => {
	assert.equal(xfceRcHasEntry('# c\n  button_layout = O|C\n', 'button_layout'), true);
	assert.equal(xfceRcHasEntry('title_alignment[de]=left', 'title_alignment'), true);
	assert.equal(xfceRcHasEntry('[Group]\nbutton_layout=O|C', 'button_layout'), false);
	assert.equal(xfceRcHasEntry('button_layout_extra=1', 'button_layout'), false);
});

test('theme load: home first, any themerc path, startup write and sensitivity', async () => {
	const files = themeFiles({
		'/home/user/.themes': {Arc: 'title_alignment=left'},
		'/home/user/.local/share/themes': {Arc: '', Folder: 'dir'},
		'/usr/share/themes': {Default: '', Locked: '', Missing: null},
	}, new Set(['/usr/share/themes/Locked/xfwm4/themerc']));
	const channel = new Channel({'/general/theme': 'Arc'});
	const {model, published} = create(channel, new Channel({'/providers': ['xfwm4'], '/xfwm4/custom/override': true}), files);
	await model.constructed();
	const themes = published.themes.at(-1);
	assert.equal(published.themes.length, 1);
	assert.deepEqual(themes.map(theme => [theme.name, theme.rc]), [
		['Default', '/usr/share/themes/Default/xfwm4/themerc'],
		['Arc', '/home/user/.themes/Arc/xfwm4/themerc'],
		['Folder', '/home/user/.local/share/themes/Folder/xfwm4/themerc'],
		['Locked', '/usr/share/themes/Locked/xfwm4/themerc'],
	]);
	assert.deepEqual(themes.filter(theme => theme.selected).map(theme => [theme.name, theme.buttonLayout, theme.titleAlignment]),
		[['Arc', true, false]]);
	assert.deepEqual(channel.writes, [['/general/theme', 'Arc', 's']]);
	// An unreadable or directory themerc is listed; selecting it greys both boxes.
	await model.set('theme', 'Locked');
	assert.deepEqual(published.themes.at(-1).filter(theme => theme.selected).map(theme => [theme.name, theme.buttonLayout, theme.titleAlignment]),
		[['Locked', false, false]]);
	await model.set('theme', 'Folder');
	assert.deepEqual(published.themes.at(-1).find(theme => theme.selected).buttonLayout, false);
	// External changes are not followed: no new theme publication.
	const count = published.themes.length;
	await channel.setProperty('/general/theme', 'Default', 's');
	assert.equal(published.themes.length, count);
	model.dispose();
});

test('an active theme that is not installed selects nothing and writes nothing', async () => {
	const channel = new Channel({'/general/theme': 'Gone'});
	const {model, published} = create(channel, new Channel({'/providers': ['xfwm4'], '/xfwm4/custom/override': true}),
		themeFiles({'/usr/share/themes': {Default: ''}}));
	await model.constructed();
	assert.deepEqual(published.themes.at(-1).map(theme => theme.selected), [false]);
	assert.deepEqual(channel.writes, []);
	model.dispose();
});

test('unset values show the Glade and GTK defaults, removed scales show the lower bound', async () => {
	const channel = new Channel({'/general/snap_width': 12, '/general/wrap_resistance': 30, '/general/title_alignment': 'left',
		'/general/wrap_windows': true});
	const {model, published} = create(channel, new Channel({'/providers': ['xfwm4'], '/xfwm4/custom/override': true}));
	await model.constructed();
	const first = published.settings.at(-1);
	assert.deepEqual([first.focus_delay, first.raise_delay, first.title_font, first.double_click_action, first.button_layout,
		first.focus_new, first.raise_on_click, first.snap_to_border, first.click_to_focus], [5, 5, 'Sans 12', 'maximize', '|', false, false, false, true]);
	channel.remove('/general/snap_width');
	channel.remove('/general/wrap_resistance');
	channel.remove('/general/title_alignment');
	channel.remove('/general/wrap_windows');
	const last = published.settings.at(-1);
	assert.deepEqual([last.snap_width, last.wrap_resistance, last.title_alignment, last.wrap_windows], [5, 5, 'center', false]);
	// cb_wrap_windows_toggled writes only when the check becomes active.
	assert.deepEqual(channel.writes, []);
	await channel.setProperty('/general/wrap_windows', true, 'b');
	assert.deepEqual(channel.writes, [['/general/wrap_windows', true, 'b'], ['/general/tile_on_move', false, 'b']]);
	// g_value_transform truncates the scale's double toward zero.
	await model.set('snap_width', 37.9);
	assert.deepEqual(channel.writes.at(-1), ['/general/snap_width', 37, 'i']);
	model.dispose();
});

test('reload keeps a stale label; Clear and conflict Use blank it', async () => {
	const shortcuts = new Channel({'/providers': ['xfwm4', 'commands'], '/xfwm4/custom/override': true,
		'/xfwm4/custom/<Alt>F4': 'close_window_key', '/xfwm4/custom/<Alt>F9': 'hide_window_key', '/xfwm4/custom/<Alt>F7': 'move_window_key',
		'/commands/custom/override': true});
	const {model, published} = create(new Channel(), shortcuts);
	await model.constructed();
	const row = feature => published.rows.at(-1).find(item => item.feature === feature);
	assert.deepEqual(row('close_window_key'), {name: 'Close window', feature: 'close_window_key', shortcut: '<Alt>F4', label: '<Alt>F4'});
	// Removal elsewhere: the accelerator column clears, the label stays.
	shortcuts.remove('/xfwm4/custom/<Alt>F4');
	await settle();
	assert.deepEqual([row('close_window_key').shortcut, row('close_window_key').label], ['', '<Alt>F4']);
	// Clear does nothing for a row without an accelerator.
	await model.shortcutClearClicked(['close_window_key', 'hide_window_key']);
	assert.deepEqual([row('close_window_key').label, row('hide_window_key').shortcut, row('hide_window_key').label], ['<Alt>F4', '', '']);
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F9'], undefined);
	// Use on a conflict with another xfwm4 action blanks that row first.
	await model.shortcutRowActivated('maximize_window_key', '<Alt>F7', true);
	await settle();
	assert.deepEqual([row('move_window_key').shortcut, row('move_window_key').label], ['', '']);
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F7'], 'maximize_window_key');
	// Only custom changes reload (xfce_shortcuts_provider_property_changed).
	assert.equal(XfwmSettings.providerPropertyChanged('/xfwm4/custom/override'), false);
	assert.equal(XfwmSettings.providerPropertyChanged('/xfwm4/custom/<Alt>F2/startup-notify'), false);
	assert.equal(XfwmSettings.providerPropertyChanged('/xfwm4/default/<Alt>F2'), false);
	assert.equal(XfwmSettings.providerPropertyChanged('/xfwm4/custom/<Alt>F2'), true);
	model.dispose();
});

test('provider scan clones other providers and ignores the <Control> alias', async () => {
	const shortcuts = new Channel({'/providers': ['commands', 'xfwm4'], '/xfwm4/custom/override': true,
		'/commands/default/<Alt>F2': 'appfinder', '/commands/default/<Control><Alt>t': 'terminal', '/commands/custom/<Alt>F3': 'stale',
		'/xfwm4/custom/<Super>d': 'show_desktop_key'});
	const {model} = create(new Channel(), shortcuts);
	await model.constructed();
	assert.deepEqual(await model.validateShortcut('Return', 'close_window_key'), {provider: '', command: '', refused: true});
	assert.deepEqual(await model.validateShortcut('', 'close_window_key'), {provider: '', command: '', refused: true});
	// Constructing "commands" resets its custom tree and clones the defaults.
	assert.deepEqual(await model.validateShortcut('<Alt>F2', 'close_window_key'), {provider: 'commands', command: 'appfinder'});
	assert.equal(shortcuts.properties['/commands/custom/<Alt>F3'], undefined);
	assert.equal(shortcuts.properties['/commands/custom/override'], true);
	// has_shortcut matches the old spelling, get_shortcut does not: no conflict.
	assert.equal(await model.validateShortcut('<Primary><Alt>t', 'close_window_key'), undefined);
	// The same action needs no dialog.
	assert.equal(await model.validateShortcut('<Super>d', 'show_desktop_key'), undefined);
	// A non-string value has the property but no command.
	shortcuts.properties['/commands/custom/<Alt>F5'] = true;
	assert.equal(await model.validateShortcut('<Alt>F5', 'close_window_key'), undefined);
	model.dispose();
});

test('set_shortcut is skipped while /xfwm4/custom/override is not TRUE', async () => {
	const shortcuts = new Channel({'/providers': ['xfwm4'], '/xfwm4/custom/override': true, '/xfwm4/custom/<Alt>F4': 'close_window_key'});
	const {model} = create(new Channel(), shortcuts);
	await model.constructed();
	// While xfwm4 is listed, validation constructs its provider, which
	// clones the defaults and sets the override again before the write.
	shortcuts.properties['/xfwm4/custom/override'] = false;
	await model.shortcutRowActivated('close_window_key', '<Alt>F5');
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F5'], 'close_window_key');
	// Without it, the old accelerator is still reset but nothing is written.
	shortcuts.properties['/providers'] = ['commands'];
	shortcuts.properties['/commands/custom/override'] = true;
	shortcuts.properties['/xfwm4/custom/override'] = false;
	await settle();
	await model.shortcutRowActivated('close_window_key', '<Alt>F6');
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F5'], undefined);
	assert.equal(shortcuts.properties['/xfwm4/custom/<Alt>F6'], undefined);
	model.dispose();
});

test('reset to defaults clones in GHashTable order and sets override last', async () => {
	const defaults = Object.fromEntries(shipped.slice(0, 20).map(([accel, feature]) => ['/xfwm4/default/' + accel, feature]));
	const shortcuts = new Channel({'/providers': ['xfwm4'], ...defaults});
	const {model} = create(new Channel(), shortcuts);
	await model.constructed();
	const writes = shortcuts.writes.filter(([path]) => path.startsWith('/xfwm4/custom/'));
	assert.deepEqual(writes.map(([path]) => path), [...gHashTableKeys(Object.keys(defaults)).map(path => path.replace('/default/', '/custom/')),
		'/xfwm4/custom/override']);
	model.dispose();
});

test('tree view sorting is stable and sort_changed keeps equal neighbours', () => {
	const rows = [{n: 'b', l: ''}, {n: 'a', l: 'Alt+F4'}, {n: 'c', l: ''}, {n: 'd', l: 'Ctrl+F1'}];
	const label = row => row.l;
	assert.deepEqual(sortSequence(rows, label, 'ascending').map(row => row.n), ['b', 'c', 'a', 'd']);
	assert.deepEqual(sortSequence(sortSequence(rows, label, 'ascending'), label, 'descending').map(row => row.n), ['d', 'a', 'b', 'c']);
	const sorted = sortSequence(rows, label, 'ascending');
	// Cleared label: equal to its left neighbour (""), so it stays.
	sorted[2] = {n: 'a', l: ''};
	assert.equal(sortChangedPosition(sorted, 2, label, 'ascending'), 2);
	// New label moves before the first greater row.
	const moved = [{n: 'b', l: ''}, {n: 'c', l: 'Super+D'}, {n: 'a', l: 'Alt+F4'}, {n: 'd', l: 'Ctrl+F1'}];
	assert.equal(sortChangedPosition(moved, 1, label, 'ascending'), 3);
});

test('startup theme selection does not publish fallback button_layout before binding start', async () => {
	const channel = new Channel({'/general/theme': 'Arc', '/general/button_layout': 'O|SHMC'});
	const {model, published} = create(channel, new Channel({'/providers': ['xfwm4'], '/xfwm4/custom/override': true}),
		themeFiles({'/usr/share/themes': {Default: '', Arc: ''}}));
	await model.constructed();
	assert.equal(published.settings.length, 1);
	assert.equal(published.settings[0].button_layout, 'O|SHMC');
	assert.equal(published.settings[0].theme, 'Arc');
	model.dispose();
});
