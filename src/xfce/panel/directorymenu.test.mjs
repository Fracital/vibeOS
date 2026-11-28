import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DirectoryMenuPlugin, patternMatches, sortDirectoryEntries, commandlineArgPath, directoryMenuRemoteEvent} from './plugins/directorymenu/directorymenu.ts';

const enc = text => new TextEncoder().encode(text);

// a guest tree: paths ending in "/" are directories, others files with text
function guest(tree, {programs = [], mime = {}} = {}) {
	const calls = [], errors = [];
	const files = new Map(Object.entries(tree));
	const isDir = path => files.has(path + '/') || [...files.keys()].some(k => k.startsWith(path + '/'));
	const services = {
		env: {HOME: '/home/xfce', PATH: '/usr/bin', LANG: 'C'},
		icons: {lookup: async name => name === 'text-markdown' ? undefined : {url: name}},
		garcon: {listApplications: async () => [{id: 'thunar.desktop', exec: 'thunar %F', name: 'Thunar', categories: [], keywords: [], path: ''}]},
		fs: {
			readDir: async path => {
				calls.push(['read', path]);
				const names = new Set();
				for (const key of files.keys()) if (key.startsWith(path + '/')) names.add(key.slice(path.length + 1).split('/')[0]);
				names.delete('');
				return [...names];
			},
			stat: async path => {
				if (programs.includes(path)) return {directory: false, executable: true, mtime: 0, size: 0};
				if (isDir(path)) return {directory: true, mtime: 0, size: 0};
				if (!files.has(path)) throw Error('ENOENT');
				const name = path.split('/').at(-1);
				return {directory: false, mtime: Number(/(\d+)/.exec(name)?.[1] ?? 0), size: 0, mimeType: mime[name] ?? 'text/plain'};
			},
			readFile: async path => { if (!files.has(path)) throw Error('ENOENT'); return enc(files.get(path)); },
			mkdir: async path => { calls.push(['mkdir', path]); files.set(path + '/', ''); },
			writeFile: async (path, data) => { calls.push(['create', path]); files.set(path, ''); },
			openUrl: async path => ({url: 'blob:' + path, releaseId: path}), releaseUrl: () => {},
		},
		launcher: {
			spawn: async (argv, options) => { calls.push(['spawn', argv, options?.cwd]); return 1; },
			spawnCapture: async argv => { calls.push(['capture', argv]); return {stdout: enc('thunar.desktop\n'), stderr: new Uint8Array(), status: 0}; },
			openUri: async uri => calls.push(['uri', uri]),
			launch: async entry => calls.push(['launch', entry.id]),
		},
	};
	return {services, calls, errors, showError: (p, s) => errors.push([p, s])};
}

test('GPatternSpec wildcards, filename collation and the sort modes', () => {
	assert.equal(patternMatches('*.txt', 'hello.txt'), true);
	assert.equal(patternMatches('a?.txt', 'ab.txt'), true);
	assert.equal(patternMatches('a[1].txt', 'a1.txt'), false);
	assert.equal(patternMatches('a[1].txt', 'a[1].txt'), true);
	const entries = [['file10', 5], ['file2', 9], ['.hidden', 0], ['dir', 0]].map(([name, mtime]) => ({name, info: {directory: name === 'dir', mtime}}));
	assert.deepEqual(sortDirectoryEntries([...entries], false, false).map(e => e.name), ['dir', '.hidden', 'file2', 'file10']);
	assert.deepEqual(sortDirectoryEntries([...entries], false, true).map(e => e.name), ['dir', '.hidden', 'file10', 'file2']);
	assert.deepEqual(sortDirectoryEntries([...entries], true, false).map(e => e.name), ['dir', '.hidden', 'file2', 'file10']);
	assert.deepEqual(sortDirectoryEntries([...entries], true, true).map(e => e.name), ['dir', '.hidden', 'file10', 'file2']);
	assert.equal(commandlineArgPath('file:///home/x/My%20Docs', '/'), '/home/x/My Docs');
	assert.equal(commandlineArgPath('Music/../Videos', '/home/x'), '/home/x/Videos');
	assert.deepEqual(directoryMenuRemoteEvent('popup', true), {handled: true, atPointer: true});
	assert.deepEqual(directoryMenuRemoteEvent('other', true), {handled: false, atPointer: false});
});

test('properties default like directory_menu_plugin_init and base-directory falls back to home', async () => {
	const {services} = guest({});
	const plugin = new DirectoryMenuPlugin(services, {}, 1, 24);
	assert.deepEqual(await plugin.snapshot(), {path: '/home/xfce', icon: 'folder', tooltip: '/home/xfce'});
	for (const [key, value] of [['open-folder', true], ['open-in-terminal', true], ['new-folder', true], ['new-document', true], ['sort-mode', 0], ['sort-reversed', false], ['file-pattern', ''], ['hidden-files', false], ['icon-name', 'folder']])
		assert.equal(plugin.getProperty(key), value, key);
	const other = new DirectoryMenuPlugin(services, {'base-directory': 'file:///tmp/x', 'icon-name': ''}, 1, 24);
	assert.equal(other.getProperty('base-directory'), '/tmp/x');
	assert.equal(other.getProperty('icon-name'), 'folder');
});

test('menu load: action items, separator, hidden files, patterns and desktop files', async () => {
	const {services, calls} = guest({
		'/home/xfce/folder/a': '', '/home/xfce/.dot/x': '', '/home/xfce/secret.txt': '', '/home/xfce/.hidden': 'secret.txt\n',
		'/home/xfce/readme.txt': '', '/home/xfce/no.png': '', '/home/xfce/notes.md': '',
		'/home/xfce/app.desktop': '[Desktop Entry]\nType=Application\nName=My App\nExec=myapp\nIcon=myapp\nComment=Does things\n',
		'/home/xfce/gone.desktop': '[Desktop Entry]\nType=Application\nName=Gone\nExec=gone\nHidden=true\n',
		'/home/xfce/link.desktop': '[Desktop Entry]\nType=Link\nName=Web\nURL=https://example.com\n',
	}, {mime: {'notes.md': 'text/markdown'}});
	const plugin = new DirectoryMenuPlugin(services, {'file-pattern': '*.txt;*.md;*.desktop'}, 1, 24);
	assert.deepEqual(calls, []);
	const menu = await plugin.menuLoad('/home/xfce');
	assert.deepEqual(menu.map(i => i.label), ['Open Folder', 'Open in Terminal', 'Create Folder...', 'Create Text Document...', '', 'folder', 'My App', 'link.desktop', 'notes.md', 'readme.txt']);
	assert.deepEqual(menu.slice(0, 4).map(i => i.icon), ['folder-open', 'utilities-terminal', 'folder-new', 'document-new']);
	const app = menu.find(i => i.label === 'My App');
	assert.equal(app.icon, 'myapp');
	assert.equal(app.tooltip, 'Does things');
	assert.equal(menu.find(i => i.label === 'notes.md').icon, 'text-x-generic');
	// hidden files shown first among files, still filtered by pattern
	const hidden = new DirectoryMenuPlugin(services, {'file-pattern': '*.txt', 'hidden-files': true, 'open-folder': false, 'open-in-terminal': false, 'new-folder': false}, 1, 24);
	assert.deepEqual((await hidden.menuLoad('/home/xfce')).map(i => i.label), ['Create Text Document...', '.dot', 'folder', 'secret.txt', 'readme.txt']);
	// no patterns: directories only, the separator needs open-folder or open-in-terminal
	const dirs = new DirectoryMenuPlugin(services, {'open-folder': false, 'open-in-terminal': false}, 1, 24);
	assert.deepEqual((await dirs.menuLoad('/home/xfce')).map(i => i.label), ['Create Folder...', 'Create Text Document...', 'folder']);
	// unknown paths are refused, loaded subdirectories are allowed
	assert.deepEqual(await plugin.menuLoad('/etc'), []);
	// "folder" holds only "a", which no pattern matches: no separator
	assert.deepEqual((await plugin.menuLoad('/home/xfce/folder')).map(i => i.kind), ['action', 'action', 'action', 'action']);
});

test('activation: preferred applications, default handlers and desktop files', async () => {
	const {services, calls, errors, showError} = guest({
		'/home/xfce/readme.txt': '',
		'/home/xfce/app.desktop': '[Desktop Entry]\nType=Application\nName=My App\nExec=myapp\n',
		'/home/xfce/.config/xfce4/helpers.rc': 'FileManager=thunar-helper\n',
		'/usr/share/xfce4/helpers/thunar-helper.desktop': '[Desktop Entry]\nX-XFCE-Binaries=nothere;thunar;\n',
	}, {programs: ['/usr/bin/thunar', '/usr/bin/xfce4-mime-helper']});
	const plugin = new DirectoryMenuPlugin(services, {'file-pattern': '*'}, 1, 24, showError);
	await plugin.menuLoad('/home/xfce');
	calls.length = 0;
	await plugin.activate('open', '/home/xfce');
	await plugin.activate('terminal', '/home/xfce');
	await plugin.activate('launch', '/home/xfce/readme.txt');
	await plugin.activate('launch', '/home/xfce/app.desktop');
	await plugin.activate('launch', '/etc/passwd');
	assert.deepEqual(calls, [
		['spawn', ['/usr/bin/thunar', '/home/xfce'], '/home/xfce'],
		['spawn', ['/usr/bin/xfce4-mime-helper', '--launch', 'TerminalEmulator'], '/home/xfce'],
		['uri', 'file:///home/xfce/readme.txt'],
		['launch', 'app.desktop'],
	]);
	assert.deepEqual(errors, []);
});

test('without xfce4-mime-helper the fallback finds the default file manager', async () => {
	const {services, calls, errors, showError} = guest({'/home/xfce/x': ''}, {programs: ['/usr/bin/thunar', '/usr/bin/xdg-mime']});
	const plugin = new DirectoryMenuPlugin(services, {}, 1, 24, showError);
	await plugin.activate('open', '/home/xfce');
	assert.deepEqual(calls.filter(c => c[0] !== 'read'), [['capture', ['xdg-mime', 'query', 'default', 'inode/directory']], ['spawn', ['/usr/bin/thunar', '/home/xfce'], '/home/xfce']]);
	await plugin.activate('terminal', '/home/xfce');
	assert.deepEqual(errors, [['Failed to execute the preferred application for category "TerminalEmulator"', 'Could not find fallback TerminalEmulator application']]);
});

test('create new folder or document, existing names fail with the error dialog', async () => {
	const {services, calls, errors, showError} = guest({'/home/xfce/taken': ''}, {programs: ['/usr/bin/xfce4-mime-helper']});
	const plugin = new DirectoryMenuPlugin(services, {}, 1, 24, showError);
	assert.match(DirectoryMenuPlugin.initialName(new Date(2026, 10, 28, 9, 5, 7)), /^2026-11-28 09:05:07$/);
	await plugin.create('/home/xfce', 'new', true, false);
	await plugin.create('/home/xfce', 'doc.txt', false, true);
	await plugin.create('/home/xfce', 'taken', false, false);
	await plugin.create('/home/xfce', '', true, false);
	await plugin.create('/etc', 'x', true, false);
	await plugin.create('/home/xfce', 'new', true, true);
	assert.deepEqual(calls, [['mkdir', '/home/xfce/new'], ['create', '/home/xfce/doc.txt'], ['uri', 'file:///home/xfce/doc.txt']]);
	assert.deepEqual(errors.map(e => e[0]), ['Failed to create folder: /home/xfce/taken', 'Failed to create folder: /home/xfce/new']);
});
