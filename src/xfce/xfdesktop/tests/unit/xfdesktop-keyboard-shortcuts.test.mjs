// common/xfdesktop-keyboard-shortcuts.ts: accels.scm lookup, load, the
// delayed save and its bytes (against gtk_accel_map_save of real GTK, the
// gtk-accel-boot fixture), on an in-memory file system.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	getDesktopActions, getIconViewActions, getWindowIconManagerActions, getFileIconManagerActions,
	xfdesktopKeyboardShortcutsInit, xfdesktopKeyboardShortcutsSave, xfdesktopKeyboardShortcutsShutdown,
} from '../../common/xfdesktop-keyboard-shortcuts.ts';
import { GtkAccelMap, gtkAccelMapLookupEntry, gtkAccelMapChangeEntry } from '../../common/gtk-accel.ts';
import { gdkKeyvalFromName } from '../../common/gdk-keys.ts';

class MemoryFs {
	files = new Map();
	dirs = new Set(['/']);
	writes = [];
	watchers = new Set();
	async stat(path) {
		if (this.dirs.has(path)) return { size: 0, mtime: 0, directory: true, kind: 'directory' };
		if (this.files.has(path)) return { size: this.files.get(path).length, mtime: this.files.get(path).length, directory: false, kind: 'regular' };
		throw Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
	}
	async mkdir(path) {
		let at = '';
		for (const part of path.split('/').filter(Boolean)) this.dirs.add(at += '/' + part);
	}
	async readFile(path) {
		if (!this.files.has(path)) throw Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
		return this.files.get(path);
	}
	async writeFile(path, data) {
		this.writes.push(path);
		this.files.set(path, data);
		this.poke();
	}
	async readDir(path) {
		const prefix = path + '/';
		return [...this.files.keys(), ...this.dirs].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')).map(p => p.slice(prefix.length));
	}
	watch(path, callback) {
		const watcher = { path, callback };
		this.watchers.add(watcher);
		return () => this.watchers.delete(watcher);
	}
	poke() {
		for (const watcher of [...this.watchers]) watcher.callback();
	}
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const text = bytes => new TextDecoder().decode(bytes);

test('accels.scm is found in the config dirs, loaded, watched and saved once a burst ends', async () => {
	const fs = new MemoryFs();
	const env = { HOME: '/home/xfce', XDG_CONFIG_DIRS: '/etc/xdg' };
	fs.dirs.add('/etc/xdg/xfce4/desktop');
	fs.files.set('/etc/xdg/xfce4/desktop/accels.scm', new TextEncoder().encode('(gtk_accel_path "<Actions>/XfceDesktop/reload" "<Primary><Shift>r")\n'));
	const services = { env, fs, prgname: 'xfdesktop' };

	const dummies = [];
	GtkAccelMap.get().connect('changed', (_map, path) => dummies.push(path));
	await xfdesktopKeyboardShortcutsInit(services);
	assert.deepEqual(dummies.slice(-1), ['<Actions>/Xfdesktop/dummy']);
	// libxfce4util made the XDG home directories on first use.
	assert.ok(fs.dirs.has('/home/xfce/.config'));
	assert.deepEqual(gtkAccelMapLookupEntry('<Actions>/XfceDesktop/reload').accelMods, 5);

	// The file loaded first: the default does not replace it.
	getDesktopActions(null);
	assert.equal(gtkAccelMapLookupEntry('<Actions>/XfceDesktop/reload').accelMods, 5);
	getIconViewActions(null);
	getWindowIconManagerActions(null);
	getFileIconManagerActions(null);
	assert.deepEqual(fs.writes, []);

	// A change to the watched file reloads it.
	fs.files.set('/etc/xdg/xfce4/desktop/accels.scm', new TextEncoder().encode('(gtk_accel_path "<Actions>/XfceDesktop/reload" "F9")\n'));
	await new Promise(resolve => setTimeout(resolve, 0));
	fs.poke();
	await settle();
	assert.equal(gtkAccelMapLookupEntry('<Actions>/XfceDesktop/reload').accelKey, gdkKeyvalFromName('F9'));

	// shutdown saves what is still waiting, to the save location.
	gtkAccelMapChangeEntry('<Actions>/XfdesktopIconView/select-all', gdkKeyvalFromName('b'), 4, true);
	await xfdesktopKeyboardShortcutsShutdown(services);
	assert.deepEqual(fs.writes, ['/home/xfce/.config/xfce4/desktop/accels.scm']);
	const saved = text(fs.files.get('/home/xfce/.config/xfce4/desktop/accels.scm'));
	assert.match(saved, /^; xfdesktop GtkAccelMap rc-file {9}-\*- scheme -\*-\n; this file is an automated accelerator map dump\n;\n/);
	assert.match(saved, /\n\(gtk_accel_path "<Actions>\/XfceDesktop\/reload" "F9"\)\n/);
	assert.match(saved, /\n\(gtk_accel_path "<Actions>\/XfdesktopIconView\/select-all" "<Primary>b"\)\n/);
	assert.match(saved, /\n; \(gtk_accel_path "<Actions>\/XfceDesktop\/reload-1" "F5"\)\n/);
	assert.equal(fs.watchers.size, 0);
});

test('a fresh map saves the bytes real GTK writes', async () => {
	GtkAccelMap.reset();
	// Getters already ran in this process; register the same entries again
	// in their order, as the oracle script does.
	const { xfceGtkAccelMapAddEntries } = await import('../../common/gtk-accel.ts');
	for (const table of [getDesktopActions(null), getIconViewActions(null), getWindowIconManagerActions(null), getFileIconManagerActions(null)]) {
		xfceGtkAccelMapAddEntries(table);
	}
	const fs = new MemoryFs();
	await xfdesktopKeyboardShortcutsSave({ env: { HOME: '/home/xfce' }, fs, prgname: 'xfdesktop' });
	const expected = readFileSync('src/xfce/xfdesktop/tests/unit/fixtures/gtk-accel-boot.expected', 'utf8').replace(/--end\n$/, '');
	assert.equal(text(fs.files.get('/home/xfce/.config/xfce4/desktop/accels.scm')), expected);
});
