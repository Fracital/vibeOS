// accels.scm and the accel map: expected files are the output of real GTK
// 3.24 gtk_accel_map_load/add_entry/change_entry/save on GLib's GHashTable
// (host oracle), with <Primary> spelled as the Broadway keymap names it.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const path = require('node:path');
const fsNode = require('node:fs');
const built = path.resolve(__dirname, '../../../.parity/xfdesktop-settings-tests');
const base = built + '/xfce/xfdesktop-settings/';
const {XfdesktopKeyboardShortcuts, sections} = require(base + 'xfdesktop-keyboard-shortcuts.js');
const editor = require(base + 'xfdesktop-keyboard-shortcuts-settings.js');
const {xfdesktop_keyboard_shortcut_settings_init} = require(base + 'xfdesktop-keyboard-shortcuts-settings.js');
// the canonical GTK 3.24 accelerator and keysym code in vgtk
const {gtkAcceleratorParse: gtk_accelerator_parse, gtkAcceleratorName: gtk_accelerator_name} = require(built + '/vgtk/widgets/gtkAccelerator.js');
const {gdkKeyvalFromName: gdk_keyval_from_name, gdkKeyvalName: gdk_keyval_name, gdkKeyvalToLower: gdk_keyval_to_lower} = require(built + '/vgtk/widgets/gdkKeysyms.js');
const fixture = name => fsNode.readFileSync(path.join(__dirname, 'fixtures', 'accels-' + name + '.scm'), 'latin1');
const HOME_FILE = '/home/user/.config/xfce4/desktop/accels.scm';
const LOADED = '; xfdesktop-settings GtkAccelMap rc-file\n; comment\n(gtk_accel_path "<Actions>/XfceDesktop/reload" "<Primary>F8")\n; (gtk_accel_path "<Actions>/XfceDesktop/reload-1" "F5")\n(gtk_accel_path "<Actions>/Foo/bar" "")\n(gtk_accel_path "<Actions>/Foo/baz" "<Alt>x")\n(gtk_accel_path "<Actions>/XfdesktopIconView/activate" "")\n(gtk_accel_path "<Actions>/Foo/oct\\101" "<Shift><Control>q")\n';
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

// A guest file system with regular files, directories, watches and a log of
// in-place writes (writeFileAtomic is absent: a new inode would throw).
function guest(files = {}) {
	const data = new Map(Object.entries(files).map(([p, t]) => [p, Buffer.from(t, 'latin1')]));
	const dirs = new Set(), watches = new Map(), writes = [], mkdirs = [];
	return {
		data, writes, watches, mkdirs,
		async stat(p) { if (data.has(p)) return {directory: false}; if (dirs.has(p)) return {directory: true}; throw Error('ENOENT'); },
		async readFile(p) { if (!data.has(p)) throw Error('ENOENT'); return new Uint8Array(data.get(p)); },
		async writeFile(p, bytes) { data.set(p, Buffer.from(bytes)); writes.push([p, Buffer.from(bytes).toString('latin1')]); },
		async mkdir(p) { dirs.add(p); mkdirs.push(p); },
		watch(p, cb) { const list = watches.get(p) ?? []; list.push(cb); watches.set(p, list); return () => { const l = watches.get(p) ?? []; l.splice(l.indexOf(cb), 1); if (!l.length) watches.delete(p); }; },
		fire(p) { for (const cb of [...(watches.get(p) ?? [])]) cb(); },
	};
}
// main.c: xfdesktop_keyboard_shortcuts_init, then its own "changed" handler
// that saves at once.
async function settingsProcess(fs, env = {HOME: '/home/user'}) {
	const model = new XfdesktopKeyboardShortcuts(fs, env, 'xfdesktop-settings');
	await model.xfdesktop_keyboard_shortcuts_init();
	model.accel_map.connect_changed(() => void model.xfdesktop_keyboard_shortcuts_save());
	return model;
}

test('gtk_accelerator_parse and gtk_accelerator_name use GTK modifier order and keyval names', () => {
	const canonical = accel => { const {key, mods} = gtk_accelerator_parse(accel); return gtk_accelerator_name(key, mods); };
	assert.equal(canonical('<Shift><Primary>F10'), '<Primary><Shift>F10');
	assert.equal(canonical('<Control><Shift>F10'), '<Primary><Shift>F10');
	assert.equal(canonical('<ctrl>A'), '<Primary>a');
	assert.equal(canonical('<Super><Meta><Hyper><Alt>x'), '<Alt><Meta><Hyper><Super>x');
	assert.equal(canonical('<Mod2><Mod5><Release>z'), '<Release><Mod2><Mod5>z');
	assert.equal(canonical('<Shft><Ctl>Prior'), '<Primary><Shift>Page_Up');
	assert.equal(canonical('XF86AudioPlay'), 'AudioPlay');
	assert.equal(canonical('KP_Enter'), 'KP_Enter');
	assert.equal(canonical('space'), 'space');
	assert.equal(canonical('Cyrillic_YA'), 'Cyrillic_ya');
	// An unknown modifier leaves its '>' as the key name: the parse fails.
	assert.deepEqual(gtk_accelerator_parse('<Foo>a'), {key: 0, mods: 0});
	assert.deepEqual(gtk_accelerator_parse('0x26'), {key: 0, mods: 0});
	assert.equal(gtk_accelerator_name(0, 0), '');
});

test('keyval tables match host GTK gdk_keyval_from_name, gdk_keyval_name and gdk_keyval_to_lower', () => {
	// Lines from the host oracle (keyval-oracle.c over every table name).
	const oracle = [
		'A\t41\tA\t61\ta', 'Prior\tff55\tPage_Up\tff55\tPage_Up', 'VoidSymbol\tffffff\t0xffffff\tffffff\t0xffffff',
		'XF86AudioPlay\t1008ff14\tAudioPlay\t1008ff14\tAudioPlay', 'nosuchkey\tffffff\t0xffffff\tffffff\t0xffffff',
		'Ibreve\t100012c\tU+012C\t100012d\tU+012D', 'SCHWA\t100018f\tU+018F\t1000259\tU+0259', 'Greek_OMEGA\t7d9\tGreek_OMEGA\t7f9\tGreek_omega',
		'Serbian_DJE\t6b1\tSerbian_DJE\t6a1\tSerbian_dje', 'Oslash\td8\tOoblique\tf8\tooblique', 'ENG\t3bd\tENG\t3bf\teng',
	];
	for (const line of oracle) {
		const [name] = line.split('\t');
		const k = gdk_keyval_from_name(name), lower = gdk_keyval_to_lower(k);
		assert.equal([name, k.toString(16), gdk_keyval_name(k), lower.toString(16), gdk_keyval_name(lower)].join('\t'), line);
	}
});

test('a fresh profile: 46 registrations each save, accels.scm is created in GHashTable order, then the 1 s save', async () => {
	const fs = guest();
	const model = await settingsProcess(fs);
	assert.equal(fs.watches.size, 0);
	const editorSections = xfdesktop_keyboard_shortcut_settings_init(model);
	assert.deepEqual(editorSections.map(s => s.entries.length), [8, 10, 2, 26]);
	assert.equal(editorSections[0].entries[0].accelerator, '<Primary>r');
	await tick(20);
	assert.equal(fs.writes.length, 46);
	assert.ok(fs.writes.every(([p]) => p === HOME_FILE));
	assert.equal(fs.writes.at(-1)[1], fixture('fresh'));
	// Each save writes the map as it was when the entry was added.
	assert.equal(fs.writes[0][1].split('\n').filter(l => l.includes('gtk_accel_path')).length, 1);
	await tick(1100);
	assert.equal(fs.writes.length, 47);
	assert.equal(fs.writes.at(-1)[1], fixture('fresh'));
	// No file existed at start, so there is still no monitor.
	assert.equal(fs.watches.size, 0);
	await model.xfdesktop_keyboard_shortcuts_shutdown();
});

test('an existing accels.scm is merged, unknown paths kept and commented by value, and watched where it was found', async () => {
	const fs = guest({['/etc/xdg/xfce4/desktop/accels.scm']: LOADED});
	const model = await settingsProcess(fs);
	assert.deepEqual([...fs.watches.keys()], ['/etc/xdg/xfce4/desktop/accels.scm']);
	xfdesktop_keyboard_shortcut_settings_init(model);
	await tick(20);
	// 44 of the 46 paths were not in the file.
	assert.equal(fs.writes.length, 44);
	assert.equal(fs.writes.at(-1)[1], fixture('loaded'));
	// The save location now holds the file, so the monitor moves there.
	assert.deepEqual([...fs.watches.keys()], [HOME_FILE]);
	await model.xfdesktop_keyboard_shortcuts_shutdown();
	assert.equal(fs.watches.size, 0);
});

test('an external change reloads into the map without resetting other entries and saves again', async () => {
	const fs = guest({[HOME_FILE]: LOADED});
	const model = await settingsProcess(fs);
	xfdesktop_keyboard_shortcut_settings_init(model);
	await tick(20);
	const before = fs.writes.length;
	fs.data.set(HOME_FILE, Buffer.from('(gtk_accel_path "<Actions>/XfceDesktop/reload-1" "F6")\n', 'latin1'));
	fs.fire(HOME_FILE);
	await tick(20);
	// One change from the file plus the dummy reload signal: two saves.
	assert.equal(fs.writes.length - before, 2);
	const text = fs.writes.at(-1)[1];
	assert.match(text, /^\(gtk_accel_path "<Actions>\/XfceDesktop\/reload-1" "F6"\)$/m);
	assert.match(text, /^\(gtk_accel_path "<Actions>\/XfceDesktop\/reload" "<Primary>F8"\)$/m);
	// The editor was built before and keeps its labels.
	assert.equal(editor.xfce_shortcuts_editor_lookup(model, '<Actions>/XfceDesktop/reload-1'), 'F6');
	// Deleted: the directory is watched; a new file there is loaded.
	fs.data.delete(HOME_FILE);
	fs.fire(HOME_FILE);
	await tick(20);
	assert.deepEqual([...fs.watches.keys()], ['/home/user/.config/xfce4/desktop']);
	fs.data.set(HOME_FILE, Buffer.from('(gtk_accel_path "<Actions>/XfceDesktop/reload-1" "F7")\n', 'latin1'));
	fs.fire('/home/user/.config/xfce4/desktop');
	await tick(20);
	assert.deepEqual([...fs.watches.keys()], [HOME_FILE]);
	assert.equal(editor.xfce_shortcuts_editor_lookup(model, '<Actions>/XfceDesktop/reload-1'), 'F7');
	await model.xfdesktop_keyboard_shortcuts_shutdown();
});

// The libxfce4ui editor (src/xfce/libxfce4ui/xfce-shortcuts-editor.ts, tested
// in its own suite) runs in the view on this accel map through the worker's
// accel-foreach and accel-change messages.
const change = (model, path, accel) => {
	const {key, mods} = gtk_accelerator_parse(accel);
	return model.accel_map.gtk_accel_map_change_entry(path, key, mods, true);
};
const holder = (model, accel) => {
	const {key, mods} = gtk_accelerator_parse(accel);
	let found = null;
	model.accel_map.gtk_accel_map_foreach_unfiltered((path, k, m) => { if (found === null && k === key && m === mods) found = path; });
	return found;
};

test('the accel map answers the editor: conflicts, edits, clears and resets', async () => {
	const fs = guest();
	const model = await settingsProcess(fs);
	xfdesktop_keyboard_shortcut_settings_init(model);
	await tick(20);
	fs.writes.length = 0;
	const reload = '<Actions>/XfceDesktop/reload';
	assert.equal(holder(model, 'F5'), '<Actions>/XfceDesktop/reload-1');
	// The current shortcut again: gtk_accel_map_change_entry returns FALSE.
	assert.equal(change(model, reload, '<Control>r'), false);
	assert.equal(change(model, reload, '<Shift><Control>F8'), true);
	assert.equal(editor.xfce_shortcuts_editor_lookup(model, reload), '<Primary><Shift>F8');
	await tick(20);
	assert.equal(fs.writes.length, 1);
	assert.match(fs.writes[0][1], /^\(gtk_accel_path "<Actions>\/XfceDesktop\/reload" "<Primary><Shift>F8"\)$/m);
	assert.equal(model.accel_map.gtk_accel_map_change_entry(reload, 0, 0, true), true);
	assert.equal(model.accel_map.gtk_accel_map_change_entry(reload, 0, 0, true), false);
	assert.equal(change(model, reload, '<Primary>r'), true);
	// Escape is unselect-all's default, so a reset to it is a conflict.
	assert.equal(holder(model, 'Escape'), '<Actions>/XfdesktopIconView/unselect-all');
	await tick(1100);
	await model.xfdesktop_keyboard_shortcuts_shutdown();
	assert.equal(sections.flatMap(s => s.entries).length, 46);
});

test('edits after registration produce the oracle file', async () => {
	const fs = guest();
	const model = await settingsProcess(fs);
	xfdesktop_keyboard_shortcut_settings_init(model);
	change(model, '<Actions>/XfceDesktop/next-background', '<Primary><Alt>n');
	change(model, '<Actions>/XfdesktopFileIconManager/rename', '<Shift>F2');
	assert.equal(model.accel_map_text(), fixture('edited'));
	for (const name of ['crlf', 'garbage']) {
		const input = name === 'crlf'
			? '(gtk_accel_path "<Actions>/Foo/a" "a")\r\n(gtk_accel_path "<Actions>/Foo/b" "b")\r\n'
			: '(gtk_accel_path "<Actions>/Foo/a" "a" extra)\n(foo "x")\n(gtk_accel_path "<Actions>/Foo/c" "c")\n';
		const other = await settingsProcess(guest({[HOME_FILE]: input}));
		other.xfdesktop_get_actions();
		assert.equal(other.accel_map_text(), fixture(name));
		await other.xfdesktop_keyboard_shortcuts_shutdown();
	}
	await tick(1100);
	await model.xfdesktop_keyboard_shortcuts_shutdown();
});
