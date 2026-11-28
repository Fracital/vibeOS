// common/xfdesktop-common.ts, xfdesktop-extensions.ts, xfdesktop-mime-type.ts
// and the GLib helpers they use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { XfconfChannel } from '../../../../vgtk/platform/xfconfChannel.ts';
import {
	xfdesktopComparePaths, xfceTranslateImageStyles, xfdesktopRemoveWhitspaces, xfdesktopMenuCreateMenuItemWithMarkup,
	xfdesktopMenuCreateMenuItemWithMnemonic, xfdesktopGetMonitorNum, xfdesktopGetCurrentMonitorNum,
	xfdesktopWorkspaceGetNumberAndTotal, xfdesktopFindToplevel, xfdesktopFindXfwSeatForGdkSeat,
	xfdesktopFindActiveWorkspaceOnMonitor, xfdesktopDebugSet, xfdesktopDebug, setXfdesktopDebugSink, gStrdupPrintf,
	xfdesktopMigrateBackdropSettings,
} from '../../common/xfdesktop-common.ts';
import { xfdesktopGListAppend, xfdesktopGListLast } from '../../common/xfdesktop-extensions.ts';
import { isPixbufMimetype, xfdesktopFileHasMediaMimeType, xfdesktopGetFileMimeType, xfdesktopMediaMimeTypeToFilter } from '../../common/xfdesktop-mime-type.ts';
import { gComputeChecksumMd5 } from '../../common/gchecksum.ts';
import { GContentTypes } from '../../common/gcontenttype.ts';

test('paths, image styles and whitespace', () => {
	assert.equal(xfdesktopComparePaths('/a', '/a'), 0);
	assert.ok(xfdesktopComparePaths('/a', '/b') < 0);
	assert.equal(xfdesktopComparePaths(null, '/b'), -1);
	assert.equal(xfdesktopComparePaths('/b', null), 1);
	assert.deepEqual([-1, 0, 1, 6, 7, 3].map(xfceTranslateImageStyles), [3, 3, 1, 6, 3, 3]);
	assert.equal(xfdesktopRemoveWhitspaces(' /backdrop/screen0/monitor HDMI 1\t/x '), '/backdrop/screen0/monitorHDMI1/x');
});

test('menu items carry markup or mnemonic, and images follow gtk-menu-images', () => {
	assert.deepEqual(xfdesktopMenuCreateMenuItemWithMnemonic('_Open', 'icon.png'), { kind: 'item', label: '_Open', useUnderline: true });
	assert.deepEqual(xfdesktopMenuCreateMenuItemWithMarkup('<b>x</b>', { url: 'i', symbolic: true }, { gtkMenuImages: true }),
		{ kind: 'item', label: '<b>x</b>', url: 'i', symbolic: true, useMarkup: true });
	assert.deepEqual(xfdesktopMenuCreateMenuItemWithMnemonic('_Close', null, { gtkMenuImages: true }), { kind: 'item', label: '_Close', useUnderline: true });
});

const monitors = [
	{ id: 'a', x: 0, y: 0, width: 100, height: 100 },
	{ id: 'b', x: 100, y: 0, width: 100, height: 100 },
];
const display = { monitors: () => monitors, subscribe: () => () => {}, activeMonitor: () => 'a' };

test('monitor numbers and the monitor at a point', () => {
	const warnings = [];
	const warn = console.warn;
	console.warn = message => warnings.push(message);
	try {
		assert.equal(xfdesktopGetMonitorNum(display, 'b'), 1);
		assert.equal(xfdesktopGetMonitorNum(display, 'c'), 0);
	} finally {
		console.warn = warn;
	}
	assert.deepEqual(warnings, ['unable to get the monitor number']);
	assert.equal(xfdesktopGetCurrentMonitorNum(display, { x: 150, y: 10 }), 1);
	// outside every monitor: the nearest one
	assert.equal(xfdesktopGetCurrentMonitorNum(display, { x: 260, y: 500 }), 1);
	assert.equal(xfdesktopGetCurrentMonitorNum(display, { x: -5, y: -5 }), 0);
});

test('workspace numbers run across groups', () => {
	const screen = {
		display,
		windows: { listWorkspaces: () => [], getWorkspace: () => 0 },
		workspaceGroups: { listGroups: () => [
			{ id: 'g1', workspaceIds: [10, 11], activeWorkspace: 11, canCreate: false, removableWorkspaceIds: [], monitors: ['a'] },
			{ id: 'g2', workspaceIds: [20, 21, 22], activeWorkspace: 20, canCreate: false, removableWorkspaceIds: [], monitors: ['b'] },
		] },
	};
	assert.deepEqual(xfdesktopWorkspaceGetNumberAndTotal(screen, 21), { ok: true, workspaceNumber: 3, totalWorkspaceCount: 5 });
	assert.deepEqual(xfdesktopWorkspaceGetNumberAndTotal(screen, 99), { ok: false, workspaceNumber: -1, totalWorkspaceCount: 5 });
	assert.equal(xfdesktopFindActiveWorkspaceOnMonitor(screen, 'b'), 20);
	assert.equal(xfdesktopFindActiveWorkspaceOnMonitor(screen, null), null);
	const dummy = { display, windows: { listWorkspaces: () => [{ id: 0, name: '1' }], getWorkspace: () => 0 } };
	assert.equal(xfdesktopFindActiveWorkspaceOnMonitor(dummy, 'b'), 0);
});

test('toplevels through menus, and seats by position', () => {
	const window = { kind: 'window', parent: null };
	const box = { kind: 'box', parent: window };
	const menu = { kind: 'menu', parent: null, attach: box };
	const item = { kind: 'item', parent: menu };
	const types = { isMenu: w => w.kind === 'menu', isWindow: w => w.kind === 'window', getAttachWidget: w => w.attach };
	assert.equal(xfdesktopFindToplevel(box, types), window);
	// the attach widget is not a window, and the menu has no parent
	assert.equal(xfdesktopFindToplevel(item, types), null);
	menu.attach = window;
	assert.equal(xfdesktopFindToplevel(item, types), window);
	assert.equal(xfdesktopFindXfwSeatForGdkSeat(['g0', 'g1'], ['x0', 'x1'], 'g1', 'g0'), 'x1');
	assert.equal(xfdesktopFindXfwSeatForGdkSeat(['g0', 'g1'], ['x0', 'x1'], null, 'g0'), 'x0');
	assert.equal(xfdesktopFindXfwSeatForGdkSeat(['g0'], ['x0', 'x1'], 'g0', 'g0'), null);
});

test('XF_DEBUG prints in the DBG format once enabled', () => {
	const lines = [];
	setXfdesktopDebugSink(line => lines.push(line));
	xfdesktopDebug('f', 'x.c', 1, 'off');
	xfdesktopDebugSet(true);
	xfdesktopComparePaths('/a', null);
	xfdesktopDebugSet(false);
	assert.deepEqual(lines, [
		'DBG[../src/xfdesktop-37729c47/common/xfdesktop-common.c:421] xfdesktop_debug_set(): debugging enabled',
		'DBG[../src/xfdesktop-37729c47/common/xfdesktop-common.c:115] xfdesktop_compare_paths(): a /a, b (null)',
	]);
	assert.equal(gStrdupPrintf('%d|%5s|%-3d|%u|%f|%%', 7.9, 'ab', 4, -1, 1.5), '7|   ab|4  |4294967295|1.500000|%');
});

test('GList append hands back the link and the length', () => {
	let { list, newLink, newLength } = xfdesktopGListAppend(null, 'a');
	assert.equal(newLength, 1);
	assert.equal(list, newLink);
	({ list, newLink, newLength } = xfdesktopGListAppend(list, 'b'));
	assert.equal(newLength, 2);
	assert.equal(newLink.prev, list);
	assert.deepEqual(xfdesktopGListLast(list), { last: newLink, length: 2 });
	assert.deepEqual(xfdesktopGListLast(null), { last: null, length: 0 });
});

test('pixbuf MIME types are the wasm build loaders, PNG and GIF', async () => {
	assert.equal(isPixbufMimetype('image/png'), true);
	assert.equal(isPixbufMimetype('image/gif'), true);
	assert.equal(isPixbufMimetype('image/jpeg'), false);
	assert.equal(isPixbufMimetype('image/svg+xml'), false);
	const fs = { stat: async path => {
		if (path === '/missing') throw Error('ENOENT');
		return { size: 1, mtime: 0, directory: false, mimeType: { '/a.png': 'image/png', '/a.jpg': 'image/jpeg' }[path] };
	} };
	assert.equal(await xfdesktopGetFileMimeType(fs, '/missing'), null);
	assert.equal(await xfdesktopGetFileMimeType(fs, '/unknown'), 'application/octet-stream');
	assert.equal(await xfdesktopFileHasMediaMimeType(fs, '/a.png'), true);
	assert.equal(await xfdesktopFileHasMediaMimeType(fs, '/a.jpg'), false);
	const calls = [];
	xfdesktopMediaMimeTypeToFilter({ addPixbufFormats: () => calls.push('pixbuf'), addMimeType: type => calls.push(type) });
	assert.deepEqual(calls, ['pixbuf']);
});

test('MD5 and content type subclassing', () => {
	assert.equal(gComputeChecksumMd5(''), 'd41d8cd98f00b204e9800998ecf8427e');
	assert.equal(gComputeChecksumMd5('file:///home/jens/photos/me.png'), 'c6ee772d9e49320e97ec29a7eb5b1697');
	// vectors from Python hashlib.md5
	assert.equal(gComputeChecksumMd5('a'.repeat(200)), '887f30b43b2867f4a9accceee7d16e6c');
	assert.equal(gComputeChecksumMd5('file:///h%C3%A9/\u00e9'), '6d0d682a26a2f83be0697a7e7872d2b2');
	const types = new GContentTypes('image/x-png image/png\n', 'image/svg+xml application/xml\napplication/xml text/plain\n');
	assert.equal(types.isA('image/x-png', 'image/png'), true);
	assert.equal(types.isA('image/png', 'image/*'), true);
	assert.equal(types.isA('image/svg+xml', 'text/plain'), true);
	assert.equal(types.isA('text/x-c', 'text/plain'), true);
	assert.equal(types.isA('inode/directory', 'application/octet-stream'), false);
	assert.equal(types.isA('image/png', 'image/gif'), false);
});

class MemoryTransport {
	store = new Map();
	log = [];
	async get(_c, path) { return structuredClone(this.store.get(path)); }
	async getAll(_c, base) { return Object.fromEntries([...this.store].filter(([p]) => p === base || p.startsWith(base + '/'))); }
	async set(_c, path, value) { this.log.push(['set', path, value]); this.store.set(path, structuredClone(value)); }
	async reset(_c, path) { this.log.push(['reset', path]); this.store.delete(path); }
	subscribe() { return () => {}; }
}

test('backdrop settings migrate from 4.10 names to per-workspace ones', async () => {
	const transport = new MemoryTransport();
	const q = value => ({ signature: 'q', value });
	transport.store.set('/backdrop/screen0/monitor0/color1', { signature: 'av', value: [q(65535), q(0), q(32768), q(65535)] });
	transport.store.set('/backdrop/screen0/monitor0/image-show', { signature: 'b', value: false });
	transport.store.set('/backdrop/screen0/monitor0/image-path', { signature: 's', value: '/usr/share/backgrounds/xfce/xfce-teal.png' });
	transport.store.set('/backdrop/screen0/monitor0/color-style', { signature: 'i', value: 1 });
	transport.store.set('/backdrop/screen0/monitor3/color-style', { signature: 'i', value: 2 });
	transport.store.set('/backdrop/screen0/monitor0/workspace1/image-style', { signature: 'i', value: 5 });
	transport.store.set('/backdrop/single-workspace-mode', { signature: 'b', value: true });
	const channel = new XfconfChannel('xfce4-desktop', transport);
	const screen = { display: { monitors: () => [{ id: 'viewport', x: 0, y: 0, width: 10, height: 10 }] }, windows: { listWorkspaces: () => [{ id: 0 }, { id: 1 }], getWorkspace: () => 0 } };
	const messages = [];
	const info = console.info;
	console.info = message => messages.push(message);
	try {
		await xfdesktopMigrateBackdropSettings(screen, channel);
	} finally {
		console.info = info;
	}
	const value = path => transport.store.get(path);
	const d = v => ({ signature: 'd', value: v });
	assert.deepEqual(value('/backdrop/screen0/monitor0/workspace0/rgba1'), { signature: 'av', value: [d(1), d(0), d(32768 / 65535), d(1)] });
	assert.deepEqual(value('/backdrop/screen0/monitor0/workspace0/image-style'), { signature: 'i', value: 0 });
	assert.deepEqual(value('/backdrop/screen0/monitor0/workspace1/image-style'), { signature: 'i', value: 5 });
	// image-path became last-image, then the PNG name became the SVG one
	assert.deepEqual(value('/backdrop/screen0/monitor0/workspace1/last-image'), { signature: 's', value: '/usr/share/backgrounds/xfce/xfce-teal.svg' });
	assert.deepEqual(value('/backdrop/screen0/monitor0/workspace0/color-style'), { signature: 'i', value: 1 });
	for (const old of ['color1', 'image-show', 'image-path', 'color-style']) assert.equal(value('/backdrop/screen0/monitor0/' + old), undefined);
	assert.equal(value('/backdrop/screen0/monitor3/color-style'), undefined);
	assert.deepEqual(value('/backdrop/single-workspace-mode'), { signature: 'b', value: true });
	assert.deepEqual(value('/last-settings-migration-version'), { signature: 'u', value: 1 });
	assert.ok(messages.includes('New property /backdrop/screen0/monitor0/workspace1/image-style already exists; not migrating'));
	assert.ok(messages.includes('Unable to migrate old setting /backdrop/screen0/monitor3/color-style; monitor 3 is not currently attached'));

	// a second run only stamps the version again
	transport.log.length = 0;
	await xfdesktopMigrateBackdropSettings(screen, channel);
	assert.deepEqual(transport.log, []);
});
