import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { XfdesktopFileIconModel, XfdesktopFileIconModelError } from '../../file-icons/xfdesktop-file-icon-model.ts';
import { XfdesktopFileIconModelFilter } from '../../file-icons/xfdesktop-file-icon-model-filter.ts';
import { newRegularFileIcon } from '../../file-icons/xfdesktop-regular-file-icon.ts';
import { newSpecialFileIcon } from '../../file-icons/xfdesktop-special-file-icon.ts';
import { XfdesktopIconViewModel } from '../../xfdesktop-icon-view-model.ts';

// The frozen guest rootfs the parity captures use, read only. Tests that
// need its shared-mime-info files skip when it is not on this machine.
const ROOTFS = '/home/dev/src/vibeos/.parity/ref-aefc3ef/native/session/rootfs';
let guestIndex;
function guestFile(path) {
	if (guestIndex === undefined) {
		guestIndex = null;
		if (existsSync(ROOTFS + '.json') && existsSync(ROOTFS + '.data')) {
			const index = JSON.parse(readFileSync(ROOTFS + '.json', 'utf8'));
			guestIndex = { files: new Map(index.files.map(entry => [entry[0], entry])), data: readFileSync(ROOTFS + '.data') };
		}
	}
	const entry = guestIndex?.files.get(path);
	return entry ? new Uint8Array(guestIndex.data.subarray(entry[2], entry[3])) : undefined;
}
const haveGuest = () => guestFile('/usr/share/mime/text/plain.xml') !== undefined;

const enoent = path => Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
const tick = () => new Promise(resolve => setImmediate(resolve));

// A guest file system: entries map a path to { dir, data, mime, mode, inode }.
function guest(entries, { guestMime = false } = {}) {
	const watches = new Map(), released = [], made = [];
	let inode = 100;
	for (const entry of entries.values()) entry.inode ??= ++inode;
	const parent = path => path.slice(0, path.lastIndexOf('/')) || '/';
	const fs = {
		readDir: async path => {
			if (!entries.get(path)?.dir) throw enoent(path);
			return [...entries.keys()].filter(p => p !== path && parent(p) === path).map(p => p.slice(path.length + (path === '/' ? 0 : 1)));
		},
		stat: async path => {
			const entry = entries.get(path);
			if (!entry) throw enoent(path);
			return {
				directory: !!entry.dir, kind: entry.dir ? 'directory' : 'regular', size: entry.data?.length ?? 0,
				mtime: entry.mtime ?? null, mimeType: entry.dir ? 'inode/directory' : entry.mime, inode: entry.inode,
				mode: entry.mode, readonly: entry.mode !== undefined && !(entry.mode & 0o222), symlink: entry.symlink,
			};
		},
		statfs: async path => {
			if (!entries.has(path)) throw enoent(path);
			return { type: 'guest', filesystemId: 'root', totalBytes: null, freeBytes: null, availableBytes: null };
		},
		readFile: async path => {
			const entry = entries.get(path);
			if (entry?.data) return entry.data;
			const fixture = guestMime ? guestFile(path) : undefined;
			if (fixture) return fixture;
			throw enoent(path);
		},
		mkdir: async (path) => { made.push(path); if (entries.has(parent(path)) && !entries.get(parent(path)).dir) throw Object.assign(Error('mkdir'), { code: 'ENOTDIR' }); entries.set(path, { dir: true, inode: ++inode }); },
		watch: (path, callback) => {
			const set = watches.get(path) ?? new Set();
			set.add(callback);
			watches.set(path, set);
			return () => set.delete(callback);
		},
		openUrl: async path => ({ url: 'blob:' + path, releaseId: path }),
		releaseUrl: id => released.push(id),
	};
	const fire = path => { for (const callback of watches.get(path) ?? []) callback(); };
	const watching = () => [...watches.values()].reduce((n, set) => n + set.size, 0);
	return { fs, fire, watching, released, made };
}

function services(fs, extra = {}) {
	const thumbReleases = [];
	return {
		thumbReleases,
		services: {
			env: { HOME: '/home/dev' },
			fs,
			icons: { lookup: async name => ({ url: 'icon:' + name, path: '/usr/share/icons/' + name + '.png' }) },
			thumbnails: { lookup: async path => path.endsWith('.png') ? { url: 'thumb:' + path, releaseId: path } : undefined, release: id => thumbReleases.push(id) },
			...extra,
		},
	};
}

const text = value => new TextEncoder().encode(value);

function desktopEntries() {
	return new Map([
		['/', { dir: true }],
		['/home', { dir: true }],
		['/home/dev', { dir: true }],
		['/home/dev/Desktop', { dir: true }],
		['/home/dev/Desktop/folder', { dir: true }],
		['/home/dev/Desktop/picture.png', { data: text('PNG'), mime: 'image/png' }],
		['/home/dev/.local', { dir: true }],
		['/home/dev/.local/share', { dir: true }],
		['/home/dev/.local/share/Trash', { dir: true }],
		['/home/dev/.local/share/Trash/files', { dir: true }],
		['/home/dev/.local/share/Trash/files/old.txt', { data: text('x'), mime: 'text/plain' }],
	]);
}

// The guest has no tumbler on the session bus, so, as in the wasm build,
// GetSupported fails, no file is thumbnailed and images keep their themed
// MIME icon; the platform thumbnail service is never asked.
test('enumeration adds special icons then files, follows per-file monitor events and retires icons', async () => {
	const entries = desktopEntries();
	const { fs, fire, watching } = guest(entries);
	const { services: platform, thumbReleases } = services(fs);
	let changed = 0;
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => changed++, error => { throw error; });
	const inserted = [];
	model.connect('row-inserted', (_m, key) => inserted.push(key));
	await model.start();
	assert.deepEqual(model.getIcons().map(icon => icon.label), ['Home', 'File System', 'Trash', 'folder', 'picture.png']);
	assert.deepEqual(inserted, ['/home/dev', '/', 'trash:///', '/home/dev/Desktop/folder', '/home/dev/Desktop/picture.png']);
	assert.deepEqual(model.getIcons(true).map(icon => icon.label), ['File System', 'Home', 'Trash', 'folder', 'picture.png']);
	assert.equal(model.getIcon('trash:///').iconName, 'user-trash-full');
	assert.equal(model.getIcon('trash:///').tooltip, 'Trash contains 1 item');
	assert.equal(model.getIcon('/home/dev/Desktop/picture.png').url, 'icon:image-png');
	assert.equal(changed, 1);

	entries.delete('/home/dev/Desktop/picture.png');
	entries.set('/home/dev/Desktop/new.png', { data: text('PNG2'), mime: 'image/png', inode: 999 });
	const removed = [];
	model.connect('icon-removed', (_m, icon) => removed.push(icon.id));
	fire('/home/dev/Desktop');
	await model.settled();
	assert.equal(changed, 2);
	assert.deepEqual(removed, ['/home/dev/Desktop/picture.png']);
	assert.equal(model.getIcon('/home/dev/Desktop/picture.png'), undefined);
	assert.equal(model.getIcon('/home/dev/Desktop/new.png').url, 'icon:image-png');
	assert.deepEqual(model.keys().slice(-2), ['/home/dev/Desktop/folder', '/home/dev/Desktop/new.png']);
	const retired = model.takeRetired();
	// Only leased images (thumbnails) retire; a themed icon has no lease.
	assert.deepEqual(retired.map(icon => [icon.id, icon.url]), []);
	retired.forEach(icon => icon.release());
	assert.deepEqual(thumbReleases, []);

	assert.ok(watching() > 0);
	model.dispose();
	assert.equal(watching(), 0);
	assert.deepEqual(thumbReleases, []);
});

test('a rename keeps the icon position and a changed desktop entry relabels its row', async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/app.desktop', { data: text('[Desktop Entry]\nName=Before\n'), mime: 'application/x-desktop', inode: 500 });
	const { fs, fire } = guest(entries);
	const { services: platform } = services(fs);
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, error => { throw error; });
	model.connect('icon-position-request', (_m, icon, position) => {
		if (icon.id === '/home/dev/Desktop/picture.png') Object.assign(position, { row: 2, col: 3 });
		return { id: 'Broadway-0' };
	});
	await model.start();
	assert.deepEqual(model.getIcon('/home/dev/Desktop/picture.png').getPosition(), { row: 2, col: 3 });
	assert.equal(model.getIcon('/home/dev/Desktop/picture.png').getMonitor().id, 'Broadway-0');

	const changedRows = [];
	model.connect('row-changed', (_m, key) => changedRows.push(key));
	entries.get('/home/dev/Desktop/app.desktop').data = text('[Desktop Entry]\nName=After\n');
	fire('/home/dev/Desktop');
	await model.settled();
	assert.equal(model.getIcon('/home/dev/Desktop/app.desktop').label, 'After');
	assert.ok(changedRows.includes('/home/dev/Desktop/app.desktop'));

	const entry = entries.get('/home/dev/Desktop/picture.png');
	entries.delete('/home/dev/Desktop/picture.png');
	entries.set('/home/dev/Desktop/renamed.png', entry);
	fire('/home/dev/Desktop');
	await model.settled();
	assert.equal(model.getIcon('/home/dev/Desktop/picture.png'), undefined);
	assert.deepEqual(model.getIcon('/home/dev/Desktop/renamed.png').getPosition(), { row: 2, col: 3 });
	model.dispose();
});

test('columns, canonical GFile lookup and folders-first priorities', async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/f\u00f6 o.png', { data: text('PNG'), mime: 'image/png' });
	const { fs } = guest(entries);
	const { services: platform } = services(fs);
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, error => { throw error; });
	await model.start();
	const path = '/home/dev/Desktop/f\u00f6 o.png';
	const icon = model.getIcon(path);
	assert.equal(model.getIconForFile('file:///home/dev/Desktop/f%C3%B6%20o.png'), icon);
	assert.equal(model.getIconForFile('/home/dev/Desktop/other/../f\u00f6 o.png'), icon);
	assert.equal(model.getIconForFile('trash:///'), model.getIcon('trash:///'));
	assert.equal(model.getIconIter(icon), path);
	assert.equal(model.getIconForFile('/home/dev/Desktop/missing'), undefined);
	assert.deepEqual(model.getValue(path, 0), { kind: 'emblemed', icon: { kind: 'themed', names: ['image-png', 'image-x-generic', 'document'] }, emblems: [] });
	assert.equal(model.getValue(path, 1), 1);
	assert.equal(model.getValue(path, 2), 'f\u00f6 o.png');
	assert.equal(model.getValue(path, 3), -1);
	assert.equal(model.getValue(path, 3, { row: 2, col: 3 }), 2);
	assert.equal(model.getValue(path, 4, { row: 2, col: 3 }), 3);
	assert.equal(model.getValue(path, 7), icon.tooltip);
	assert.equal(model.getValue('trash:///', 5), 0);
	assert.equal(model.getValue('/home/dev/Desktop/folder', 5), 2);
	assert.equal(model.getValue(path, 5), 3);
	model.sortFoldersBeforeFiles = false;
	assert.equal(model.getValue(path, 5), 2);
	assert.deepEqual(model.row(path), {
		key: path, image: 'icon:image-png', imageOpacity: 1, label: 'f\u00f6 o.png', row: -1, col: -1, sortPriority: 2,
		tooltipImage: 'icon:image-png', tooltipText: icon.tooltip, sensitive: true,
	});
	entries.delete(path);
	await model.reload();
	assert.equal(model.getIconIter(icon), undefined);
	assert.equal(model.row(path), null);
	model.dispose();
	assert.equal(model.getIconForFile('trash:///'), undefined);
});

test('a failed enumeration leaves only the special icons, as upstream reload does', async () => {
	const entries = desktopEntries();
	const { fs } = guest(entries);
	const { services: platform, thumbReleases } = services(fs);
	const errors = [];
	let fail = false;
	const readDir = fs.readDir;
	fs.readDir = async path => { if (fail && path === '/home/dev/Desktop') throw Object.assign(Error('Permission denied'), { code: 'EACCES' }); return readDir(path); };
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, () => {});
	model.connect('error', (_m, error) => errors.push([error.domain, error.code, error.message]));
	const removed = [];
	model.connect('icon-removed', (_m, icon) => removed.push(icon.id));
	let ready = 0;
	model.connect('ready', () => ready++);
	await model.start();
	assert.equal(ready, 1);
	fail = true;
	await model.reload();
	await model.settled();
	assert.deepEqual(model.keys(), ['/home/dev', '/', 'trash:///']);
	assert.deepEqual(errors, [['xfdesktop-file-icon-model-error-quark', XfdesktopFileIconModelError.FolderListFailed, 'Permission denied']]);
	assert.equal(ready, 1);
	assert.deepEqual(removed, []);
	model.takeRetired().forEach(icon => icon.release());
	assert.deepEqual(thumbReleases, []);
	fail = false;
	entries.delete('/home/dev/Desktop/folder');
	await model.reload();
	await model.settled();
	assert.equal(ready, 2);
	assert.deepEqual(removed, ['/home/dev/Desktop/folder']);
	model.dispose();
});

test('the desktop folder is created when missing and its errors carry upstream text', async () => {
	const entries = desktopEntries();
	entries.delete('/home/dev/Desktop/folder');
	entries.delete('/home/dev/Desktop/picture.png');
	entries.delete('/home/dev/Desktop');
	const { fs, made } = guest(entries);
	const { services: platform } = services(fs);
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, () => {});
	await model.start();
	assert.deepEqual(made, ['/home/dev/Desktop']);
	assert.equal(model.keys().length, 3);
	model.dispose();

	entries.set('/home/dev/blocker', { data: text('file') });
	const blocked = new XfdesktopFileIconModel(platform, '/home/dev/blocker/Desktop', '/home/dev', () => {}, () => {});
	const errors = [];
	blocked.connect('error', (_m, error) => errors.push([error.code, error.message]));
	await blocked.start();
	assert.deepEqual(errors, [[XfdesktopFileIconModelError.CantCreateDesktopFolder, 'Error creating directory /home/dev/blocker/Desktop: Not a directory']]);
	assert.deepEqual(blocked.keys(), []);
	blocked.dispose();

	const file = new XfdesktopFileIconModel(platform, '/home/dev/blocker', '/home/dev', () => {}, () => {});
	file.connect('error', (_m, error) => errors.push([error.code, error.message]));
	await file.start();
	assert.deepEqual(errors.at(-1), [XfdesktopFileIconModelError.DesktopNotFolder, 'A normal file with the same name already exists. Please delete or rename it.']);
	file.dispose();
});

test('hidden rules: dot files, backups and desktop entries hidden from Xfce', async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/.dot', { data: text('x'), mime: 'text/plain' });
	entries.set('/home/dev/Desktop/notes~', { data: text('x'), mime: 'text/plain' });
	entries.set('/home/dev/Desktop/gnome.desktop', { data: text('[Desktop Entry]\nName=G\nOnlyShowIn=GNOME;\n'), mime: 'application/x-desktop' });
	entries.set('/home/dev/Desktop/xfce.desktop', { data: text('[Desktop Entry]\nName=X\nOnlyShowIn=GNOME;XFCE;\n'), mime: 'application/x-desktop' });
	entries.set('/home/dev/Desktop/not.desktop', { data: text('[Desktop Entry]\nName=N\nNotShowIn=XFCE;\n'), mime: 'application/x-desktop' });
	entries.set('/home/dev/Desktop/off.desktop', { data: text('[Desktop Entry]\nName=O\nHidden=On\n'), mime: 'application/x-desktop' });
	const { fs } = guest(entries);
	const { services: platform } = services(fs);
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, error => { throw error; });
	await model.start();
	const hidden = Object.fromEntries(model.getIcons().filter(icon => icon.kind === 'regular').map(icon => [icon.id.split('/').at(-1), icon.isHiddenFile()]));
	assert.deepEqual(hidden, {
		folder: false, 'picture.png': false, '.dot': true, 'notes~': true,
		'gnome.desktop': true, 'xfce.desktop': false, 'not.desktop': true, 'off.desktop': true,
	});
	model.dispose();
});

test('the filter follows positions, the primary monitor and bound visibility settings', async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/.dot', { data: text('x'), mime: 'text/plain' });
	const { fs, fire } = guest(entries);
	const { services: platform } = services(fs);
	const settings = new Map([['/desktop-icons/file-icons/show-trash', false]]);
	const handlers = new Map();
	let nextHandler = 0;
	const channel = {
		getCached: path => settings.get(path),
		connect: (signal, callback) => { handlers.set(++nextHandler, [signal, callback]); return nextHandler; },
		disconnect: id => handlers.delete(id),
		setProperty: async () => {},
	};
	const change = (path, value) => {
		settings.set(path, value);
		for (const [signal, callback] of handlers.values()) if (signal === 'property-changed::' + path) callback(channel, path, value);
	};
	const model = new XfdesktopFileIconModel(platform, '/home/dev/Desktop', '/home/dev', () => {}, error => { throw error; });
	await model.start();
	const positions = new Map([['/home/dev/Desktop/folder', 'other']]);
	const configs = { lookup: id => positions.has(id) ? { monitor: { id: positions.get(id) } } : null };
	const primary = new XfdesktopFileIconModelFilter({ channel, positionConfigs: configs, monitor: { id: 'main', primary: true }, childModel: model });
	const other = new XfdesktopFileIconModelFilter({ channel, positionConfigs: configs, monitor: { id: 'other', primary: false }, childModel: model });
	assert.deepEqual(primary.keys(), ['/home/dev', '/', '/home/dev/Desktop/picture.png']);
	assert.deepEqual(other.keys(), ['/home/dev/Desktop/folder']);
	assert.equal(primary.row('/home/dev/Desktop/folder'), null);
	assert.equal(primary.row('/home/dev').label, 'Home');

	const events = [];
	primary.connect('row-inserted', (_f, key) => events.push(['inserted', key]));
	primary.connect('row-deleted', (_f, key) => events.push(['deleted', key]));
	change('/desktop-icons/show-hidden-files', true);
	change('/desktop-icons/file-icons/show-trash', true);
	change('/desktop-icons/file-icons/show-home', false);
	assert.deepEqual(events, [['inserted', '/home/dev/Desktop/.dot'], ['inserted', 'trash:///'], ['deleted', '/home/dev']]);
	assert.deepEqual(primary.keys(), ['/', 'trash:///', '/home/dev/Desktop/picture.png', '/home/dev/Desktop/.dot']);

	entries.set('/home/dev/Desktop/late.txt', { data: text('x'), mime: 'text/plain' });
	fire('/home/dev/Desktop');
	await model.settled();
	assert.deepEqual(events.at(-1), ['inserted', '/home/dev/Desktop/late.txt']);
	assert.equal(primary.getIcon('/home/dev/Desktop/late.txt').label, 'late.txt');
	primary.dispose();
	other.dispose();
	assert.equal(handlers.size, 0);
	model.dispose();
});

test('tooltips match the upstream formats with guest shared-mime-info descriptions', { skip: !haveGuest() && 'frozen guest rootfs not present' }, async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/notes.txt', { data: text('hello'), mime: 'text/plain', mtime: null });
	entries.set('/home/dev/Desktop/app.desktop', { data: text('[Desktop Entry]\nName=App\nComment=Starts the app\n'), mime: 'application/x-desktop' });
	const { fs } = guest(entries, { guestMime: true });
	const { services: platform } = services(fs);
	platform.env = { HOME: '/home/dev', XDG_DATA_DIRS: '/usr/share' };
	const notes = await newRegularFileIcon('/home/dev/Desktop/notes.txt', await fs.stat('/home/dev/Desktop/notes.txt'), platform, 48, 1, false);
	assert.equal(notes.tooltip, 'Name: notes.txt\nType: Plain text document\nSize: 5 bytes\nLast modified: Unknown');
	const app = await newRegularFileIcon('/home/dev/Desktop/app.desktop', await fs.stat('/home/dev/Desktop/app.desktop'), platform, 48, 1, false);
	assert.equal(app.tooltip, 'Starts the app\nName: App\nType: Desktop entry\nSize: 48 bytes\nLast modified: Unknown');
	const folder = await newRegularFileIcon('/home/dev/Desktop/folder', await fs.stat('/home/dev/Desktop/folder'), platform, 48, 1, false);
	assert.match(folder.tooltip, /^Name: folder\nType: Folder\nSize: 0 bytes\n/);
	const trash = await newSpecialFileIcon('trash', '/home/dev', platform, 48, 1);
	assert.equal(trash.tooltip, 'Trash contains 1 item');
	entries.set('/home/dev/.local/share/Trash/files/second', { data: text('y') });
	assert.equal((await newSpecialFileIcon('trash', '/home/dev', platform, 48, 1)).tooltip, 'Trash contains 2 items');
	for (const path of [...entries.keys()]) if (path.startsWith('/home/dev/.local/share/Trash/files/')) entries.delete(path);
	const empty = await newSpecialFileIcon('trash', '/home/dev', platform, 48, 1);
	assert.equal(empty.tooltip, 'Trash is empty');
	assert.equal(empty.iconName, 'user-trash');
	assert.equal((await newSpecialFileIcon('home', '/home/dev', platform, 48, 1)).tooltip, 'Home\nSize: 0 bytes\nLast modified: Unknown');
	assert.equal((await newSpecialFileIcon('filesystem', '/home/dev', platform, 48, 1)).iconName, 'drive-harddisk');
});

test('trash menu offers Empty Trash only when the trash has items', async () => {
	const entries = desktopEntries();
	const { fs } = guest(entries);
	const { services: platform } = services(fs);
	const emptied = [];
	const trash = await newSpecialFileIcon('trash', '/home/dev', platform, 48, 1);
	trash.context.fileUtils = { emptyTrash: async time => emptied.push(time), openFolders: async () => {}, execute: async () => {}, launch: async () => {} };
	const items = [];
	assert.equal(trash.populateContextMenu({ append: item => items.push(item) }), true);
	assert.deepEqual(items.map(item => [item.kind, item.label, item.icon, item.sensitive]), [
		['item', '_Open', 'document-open', true], ['separator', undefined, undefined, undefined], ['item', '_Empty Trash', 'user-trash-full', true],
	]);
	trash.menuWindow = { id: 'Broadway-0', time: 7 };
	items[2].activate();
	await tick();
	assert.deepEqual(emptied, [7]);
	const home = await newSpecialFileIcon('home', '/home/dev', platform, 48, 1);
	assert.equal(home.populateContextMenu({ append: () => assert.fail() }), false);
});

test('regular icon GIcons carry read-only and symlink emblems and honor show-emblems', async () => {
	const entries = desktopEntries();
	entries.set('/home/dev/Desktop/locked', { data: text('x'), mime: 'text/plain', mode: 0o100444, symlink: true });
	const { fs } = guest(entries);
	const { services: platform } = services(fs);
	const icon = await newRegularFileIcon('/home/dev/Desktop/locked', await fs.stat('/home/dev/Desktop/locked'), platform, 48, 1, false);
	assert.deepEqual(icon.getGicon(), {
		kind: 'emblemed', icon: { kind: 'themed', names: ['text-plain', 'text-x-generic', 'document'] },
		emblems: [{ kind: 'themed', names: ['emblem-readonly'] }, { kind: 'themed', names: ['emblem-symbolic-link'] }],
	});
	let pixbuf = 0;
	icon.connect('pixbuf-changed', () => pixbuf++);
	icon.setProperty('show-emblems', false);
	assert.equal(pixbuf, 1);
	assert.deepEqual(icon.getGicon(), { kind: 'themed', names: ['text-plain', 'text-x-generic', 'document'] });
	assert.equal(icon.iconName, 'text-plain');
	assert.equal(icon.canRenameFile(), true);
});

class ListModel extends XfdesktopIconViewModel {
	freed = [];
	iterForKey(key) { return 'iter:' + key; }
	modelItemFree(item) { this.freed.push(item); }
	getValue(iter, column) { return column === 2 ? this.getModelItem(iter) : undefined; }
}

test('the icon view model keeps upstream list iteration, paths and row signals', () => {
	const model = new ListModel();
	const signals = [];
	for (const name of ['row-inserted', 'row-changed', 'row-deleted']) model.connect(name, (_m, iter, index) => signals.push([name, iter, index]));
	assert.equal(model.getFlags(), 3);
	assert.equal(model.getNColumns(), 8);
	assert.equal(model.getColumnType(0), 'GIcon');
	assert.equal(model.getColumnType(8), 'void');
	assert.equal(model.append('a', 'A'), 'iter:a');
	model.append('b', 'B');
	model.append('c', 'C');
	assert.equal(model.iterNChildren(null), 3);
	assert.equal(model.iterChildren(null), 'iter:a');
	assert.equal(model.iterNext('iter:a'), 'iter:b');
	assert.equal(model.iterPrevious('iter:a'), null);
	assert.equal(model.iterNthChild(null, 2), 'iter:c');
	assert.equal(model.iterNthChild('iter:a', 0), null);
	assert.deepEqual(model.getPath('iter:c'), [2]);
	assert.equal(model.getIter([1]), 'iter:b');
	assert.equal(model.getIterForKey('b'), 'iter:b');
	model.changed('b');
	model.remove('b');
	assert.equal(model.iterNext('iter:a'), 'iter:c');
	assert.equal(model.getIterForKey('b'), null);
	assert.equal(model.row('iter:c').label, 'C');
	model.clear();
	assert.deepEqual(model.keys(), []);
	assert.deepEqual(model.freed, ['B', 'C', 'A']);
	// clear() reports every deletion at the original length, as upstream.
	assert.deepEqual(signals, [
		['row-inserted', 'iter:a', 0], ['row-inserted', 'iter:b', 1], ['row-inserted', 'iter:c', 2],
		['row-changed', 'iter:b', 1], ['row-deleted', 'iter:b', 1], ['row-deleted', 'iter:c', 2], ['row-deleted', 'iter:a', 2],
	]);
});
