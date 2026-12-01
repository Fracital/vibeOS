// the worker half of the plugins' XfceIconChooserDialog (icon-chooser.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleIconChooserMessage, iconThemeSearchPath } from './icon-chooser.ts';

const enc = new TextEncoder();
function services(theme) {
	const files = {
		'/usr/share/icons/Mini/index.theme': '[Icon Theme]\nName=Mini\nDirectories=48x48/apps\n\n[48x48/apps]\nSize=48\nContext=Applications\n',
		'/usr/share/icons/Mini/48x48/apps/xfce4-panel-menu.png': '',
		'/usr/share/pixmaps/logo.png': '',
	};
	const dirs = new Set();
	for (const path of Object.keys(files)) for (let p = path; p.lastIndexOf('/') > 0;) { p = p.slice(0, p.lastIndexOf('/')); dirs.add(p); }
	const missing = path => Object.assign(Error('ENOENT ' + path), { code: 'ENOENT' });
	const lookups = [];
	return {
		lookups,
		xfconf: { channel: name => ({ getProperty: async path => name === 'xsettings' && path === '/Net/IconThemeName' ? theme : undefined }) },
		icons: { subscribe: () => () => {}, setTheme() {}, lookup: async (name, size, scale) => { lookups.push([name, size, scale]); return name === 'missing' ? undefined : { url: 'blob:' + name, path: '', size, scale, symbolic: false }; } },
		env: { HOME: '/home/u', XDG_DATA_DIRS: '/usr/share' },
		fs: {
			readFile: async path => { if (typeof files[path] !== 'string') throw missing(path); return enc.encode(files[path]); },
			readDir: async path => { if (!dirs.has(path)) throw missing(path); return [...new Set([...Object.keys(files), ...dirs].filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')).map(p => p.slice(path.length + 1)))]; },
			stat: async path => { if (dirs.has(path)) return { size: 0, mtime: 0, directory: true }; if (path in files) return { size: 1, mtime: 0, directory: false }; throw missing(path); },
		},
	};
}

test('icon theme search path follows HOME and the XDG data dirs', () => {
	assert.deepEqual(iconThemeSearchPath({ HOME: '/home/u', XDG_DATA_DIRS: '/usr/local/share:/usr/share' }),
		['/home/u/.icons', '/home/u/.local/share/icons', '/usr/local/share/icons', '/usr/share/icons', '/usr/share/pixmaps']);
});

test('model, icons, folder and resolve answers', async () => {
	const s = services('Mini'), replies = [];
	const send = reply => replies.push(reply);
	await handleIconChooserMessage(s, { kind: 'model', dialog: 3 }, send);
	assert.deepEqual(replies.pop(), { kind: 'model', dialog: 3, items: [{ iconName: 'logo', context: 11 }, { iconName: 'xfce4-panel-menu', context: 2 }] });
	await handleIconChooserMessage(s, { kind: 'icons', dialog: 3, names: ['logo', 'missing'], size: 48, scale: 2 }, send);
	assert.deepEqual(replies.pop(), { kind: 'icons', dialog: 3, urls: { logo: 'blob:logo' } });
	assert.deepEqual(s.lookups, [['logo', 48, 2], ['missing', 48, 2]]);
	await handleIconChooserMessage(s, { kind: 'folder', dialog: 3, path: '/usr/share/pixmaps', generation: 4 }, send);
	const folder = replies.pop();
	assert.equal(folder.generation, 4);
	assert.deepEqual(folder.entries.map(e => e.path), ['/usr/share/pixmaps/logo.png']);
	await handleIconChooserMessage(s, { kind: 'folder', dialog: 3, path: '/nowhere', generation: 5 }, send);
	assert.deepEqual(replies.pop().entries, []);
	await handleIconChooserMessage(s, { kind: 'resolve', request: 9, source: '/usr/share/pixmaps/logo.png', size: 48, scale: 1 }, send);
	assert.deepEqual(replies.pop(), { kind: 'resolve', request: 9, url: 'blob:/usr/share/pixmaps/logo.png' });
	await handleIconChooserMessage(s, { kind: 'resolve', request: 10, source: '', size: 48, scale: 1 }, send);
	assert.deepEqual(replies.pop(), { kind: 'resolve', request: 10, url: '' });
});
