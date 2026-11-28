import test from 'node:test';
import assert from 'node:assert/strict';
import { XfconfChannel, variantFor } from '../../../../vgtk/platform/xfconfChannel.ts';
import { XfdesktopBackdropCycler, xfdesktopBackdropCyclerNew, gUtf8CollateKeyForFilename, canonicalizeFilename } from '../../backdrop/xfdesktop-backdrop-cycler.ts';
import { CyclePeriod, DEFAULT_BACKDROP, ImageStyle } from '../../backdrop/types.ts';

export class MemoryTransport {
	constructor(entries) {
		this.store = new Map(entries.map(([path, value]) => [path, variantFor(value)]));
		this.writes = [];
	}
	async get(_channel, path) { return structuredClone(this.store.get(path)); }
	async getAll(_channel, base) {
		return Object.fromEntries([...this.store].filter(([path]) => base === '/' || path === base || path.startsWith(base + '/')).map(([path, value]) => [path, structuredClone(value)]));
	}
	async set(_channel, path, value) { this.store.set(path, value); this.writes.push([path, value.value ?? value]); }
	async reset(_channel, path) { this.store.delete(path); }
	subscribe() { return () => {}; }
}

export async function memoryChannel(entries) {
	const transport = new MemoryTransport(entries);
	const channel = new XfconfChannel('xfce4-desktop', transport);
	await channel.prefetch('/');
	return { channel, transport };
}

export function memoryFs(tree) {
	const watches = new Map();
	return {
		tree,
		watches,
		async readDir(path) {
			if (!(path in tree)) throw Object.assign(Error('No such file or directory'), { code: 'ENOENT' });
			return [...tree[path]];
		},
		async stat(path) {
			const dir = path.slice(0, path.lastIndexOf('/')) || '/';
			const name = path.slice(path.lastIndexOf('/') + 1);
			if (!tree[dir]?.includes(name)) throw Object.assign(Error('No such file or directory'), { code: 'ENOENT' });
			return { size: 1, mtime: 0, directory: false, mimeType: name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : 'text/plain' };
		},
		watch(path, callback) {
			watches.set(path, callback);
			return () => watches.delete(path);
		},
	};
}

const flush = async () => {
	for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
};

// g_utf8_collate_key_for_filename keys from the host oracle
// (oracle/collate-oracle.c, GLib 2.84 under C.UTF-8, whose strxfrm copies
// like Emscripten musl's).
const oracleKeys = [
	['/wall/1.png', '2f77616c6c2f010101023101010101706e67'],
	['/wall/10.png', '2f77616c6c2f010101023a313001010101706e67'],
	['/wall/02.png', '2f77616c6c2f010101023201010101706e6701'],
	['/wall/002.png', '2f77616c6c2f010101023201010101706e6702'],
	['/wall/0.png', '2f77616c6c2f010101023001010101706e67'],
	['/wall/\ufb01le.png', '2f77616c6c2f66696c6501010101706e67'],
	['/wall/A\u030angstr\u00f6m2.png', '2f77616c6c2f c3856e67737472c3b66d 010101023201010101706e67'.replace(/ /g, '')],
];
const oracleOrder = ['/wall/.hidden.png', '/wall/0.png', '/wall/00.png', '/wall/000.png', '/wall/1.png', '/wall/2.png', '/wall/02.png', '/wall/002.png',
	'/wall/10.png', '/wall/ Space.png', '/wall/A.png', '/wall/B.png', '/wall/_under.png', '/wall/a.a', '/wall/a.b.png', '/wall/a.png', '/wall/a1b2.png',
	'/wall/a1b10.png', '/wall/a-.a', '/wall/a-.png', '/wall/aa.a', '/wall/aa.png', '/wall/b.png', '/wall/event.c', '/wall/event.h', '/wall/eventgenerator.c',
	'/wall/file1', '/wall/file5', '/wall/file10', '/wall/file26', '/wall/file100', '/wall/file:foo', '/wall/x099.png', '/wall/x0099.png',
	'/wall/x99999999999999999999.png', '/wall/~tilde.png', '/wall/\u00c5ngstr\u00f6m.png', '/wall/\u65e5\u672c\u8a9e.png', '/wall/\u{1f600}.png'];

test('filename collation keys and sort order match GLib under C.UTF-8', () => {
	for (const [path, hex] of oracleKeys) assert.equal(Buffer.from(gUtf8CollateKeyForFilename(path)).toString('hex'), hex, path);
	// 256 leading zeros wrap to a zero byte, which ends g_string_append
	assert.equal(Buffer.from(gUtf8CollateKeyForFilename('/' + '0'.repeat(256) + '1')).toString('hex'), '2f0101010231');
	const c = new XfdesktopBackdropCycler();
	c.setImageFilename('/wall/x.png');
	c.setEnabled(true);
	c.loadImageFiles([...oracleOrder].reverse().reverse());
	assert.deepEqual(c.imageFiles, oracleOrder);
	assert.equal(canonicalizeFilename('/a//b/./c/../d'), '/a/b/d');
});

test('chronological epoch uses the float division of the C source', () => {
	// oracle cases where a double division would pick the next image
	for (const [n, hour, epoch] of [[9, 8, 2], [9, 16, 5], [10, 12, 4], [14, 12, 6], [15, 8, 4], [18, 4, 2], [20, 6, 4]]) {
		const c = new XfdesktopBackdropCycler();
		c.setImageFilename('/wall/000.png');
		c.setEnabled(true);
		c.setPeriod(CyclePeriod.Chronological);
		c.loadImageFiles(Array.from({ length: n }, (_, i) => '/wall/' + String(i).padStart(3, '0') + '.png'));
		assert.equal(c.chooseChronological(new Date(2026, 10, 25, hour, 0, 0)), '/wall/' + String(epoch).padStart(3, '0') + '.png', n + ' ' + hour);
	}
});

test('construction applies the G_PARAM_CONSTRUCT defaults', () => {
	const c = new XfdesktopBackdropCycler();
	assert.equal(c.getProperty('image-filename'), DEFAULT_BACKDROP);
	assert.equal(c.getProperty('image-style'), ImageStyle.Zoomed);
	assert.equal(c.getProperty('period'), CyclePeriod.Minutes);
	assert.equal(c.getProperty('timer'), 10);
	assert.equal(c.getProperty('enabled'), false);
	assert.equal(c.getProperty('random-order'), false);
	const none = new XfdesktopBackdropCycler({ imageFilename: null });
	assert.equal(none.getProperty('image-filename'), null);
	assert.equal(none.isEnabled(), false);
	assert.equal(xfdesktopBackdropCyclerNew(null, '/x', null, {}), null);
});

test('bound cycler lists, cycles on its timer and writes last-image without reacting to it', async t => {
	const prefix = '/backdrop/screen0/monitorBroadway-0/workspace0';
	const { channel, transport } = await memoryChannel([
		[prefix + '/last-image', '/wall/b.png'],
		[prefix + '/image-style', ImageStyle.Zoomed],
		[prefix + '/backdrop-cycle-enable', true],
		[prefix + '/backdrop-cycle-period', CyclePeriod.Seconds],
		[prefix + '/backdrop-cycle-timer', 5],
	]);
	const fs = memoryFs({ '/wall': ['a.png', 'b.png', 'notes.txt', '10.png', '9.png'] });
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
	const cycler = xfdesktopBackdropCyclerNew(channel, prefix, '/wall/b.png', { fs });
	try {
		await flush();
		assert.deepEqual(cycler.imageFiles, ['/wall/9.png', '/wall/10.png', '/wall/a.png', '/wall/b.png']);
		assert.equal(cycler.period, CyclePeriod.Seconds);
		assert.equal(cycler.timer, 5);
		assert.ok(fs.watches.has('/wall'));
		t.mock.timers.tick(5000);
		await flush();
		assert.equal(channel.getCached(prefix + '/last-image'), '/wall/9.png');
		assert.equal(cycler.curImageFile, '/wall/9.png');
		t.mock.timers.tick(5000);
		await flush();
		assert.equal(channel.getCached(prefix + '/last-image'), '/wall/10.png');

		// an external selection resets the timer
		t.mock.timers.tick(3000);
		channel.receive(prefix + '/last-image', variantFor('/wall/a.png'));
		assert.equal(cycler.curImageFile, '/wall/a.png');
		t.mock.timers.tick(4000);
		await flush();
		assert.equal(channel.getCached(prefix + '/last-image'), '/wall/a.png');
		t.mock.timers.tick(1000);
		await flush();
		assert.equal(channel.getCached(prefix + '/last-image'), '/wall/b.png');

		// directory monitor: CREATED adds sorted media files only
		fs.tree['/wall'].push('5.png', 'more.txt');
		fs.watches.get('/wall')();
		await flush();
		assert.deepEqual(cycler.imageFiles, ['/wall/5.png', '/wall/9.png', '/wall/10.png', '/wall/a.png', '/wall/b.png']);

		// DELETED of every image stops the timer
		fs.tree['/wall'] = ['notes.txt'];
		fs.watches.get('/wall')();
		await flush();
		assert.deepEqual(cycler.imageFiles, []);
		assert.equal(cycler.timerId, 0);

		// a timer over G_MAXUSHORT is clamped by the pspec; the binding blocks
		// its own notify while setting, so the channel keeps the value
		channel.receive(prefix + '/backdrop-cycle-timer', variantFor(70000));
		assert.equal(cycler.timer, 65535);
		await flush();
		assert.equal(channel.getCached(prefix + '/backdrop-cycle-timer'), 70000);

		// disabling clears the lists
		fs.tree['/wall'] = ['a.png', 'b.png'];
		channel.receive(prefix + '/backdrop-cycle-enable', variantFor(false));
		assert.equal(cycler.isEnabled(), false);
		assert.deepEqual(cycler.imageFiles, []);
		assert.ok(transport.writes.some(([path]) => path === prefix + '/last-image'));
	} finally {
		cycler.dispose();
	}
	assert.equal(fs.watches.size, 0);
});

test('random order exhausts the pool and returns to sorted order', async () => {
	const prefix = '/backdrop/screen0/monitorBroadway-0/workspace1';
	const { channel } = await memoryChannel([
		[prefix + '/backdrop-cycle-enable', true],
		[prefix + '/backdrop-cycle-random-order', true],
		[prefix + '/backdrop-cycle-timer', 0],
	]);
	const fs = memoryFs({ '/r': ['c.png', 'a.png', 'b.png'] });
	let n = 0;
	const cycler = xfdesktopBackdropCyclerNew(channel, prefix, '/r/a.png', { fs, random: () => [0.9, 0, 0.5][n++ % 3] });
	try {
		await flush();
		// listed while random-order was still unbound, so sorted as in C
		assert.deepEqual(cycler.imageFiles, ['/r/a.png', '/r/b.png', '/r/c.png']);
		const picked = [cycler.doCycle(), cycler.doCycle(), cycler.doCycle()];
		assert.equal(new Set(picked).size, 3);
		assert.deepEqual(cycler.imageFiles, []);
		cycler.cycleBackdrop();
		assert.equal(cycler.usedImageFiles.length, 1);
		channel.receive(prefix + '/backdrop-cycle-random-order', variantFor(false));
		assert.deepEqual(cycler.imageFiles, ['/r/a.png', '/r/b.png', '/r/c.png']);
		assert.equal(cycler.getPropertyPrefix(), prefix);
	} finally {
		cycler.dispose();
	}
});

test('changing directory drops the lists and the monitor', async () => {
	const prefix = '/backdrop/screen0/monitorBroadway-0/workspace2';
	const { channel } = await memoryChannel([[prefix + '/backdrop-cycle-enable', true], [prefix + '/backdrop-cycle-timer', 0]]);
	const fs = memoryFs({ '/one': ['a.png', 'b.png'], '/two': ['z.png'] });
	const cycler = xfdesktopBackdropCyclerNew(channel, prefix, '/one/a.png', { fs });
	try {
		await flush();
		assert.deepEqual(cycler.imageFiles, ['/one/a.png', '/one/b.png']);
		channel.receive(prefix + '/last-image', variantFor('/two/z.png'));
		assert.deepEqual(cycler.imageFiles, []);
		await flush();
		assert.deepEqual(cycler.imageFiles, ['/two/z.png']);
		assert.deepEqual([...fs.watches.keys()], ['/two']);
	} finally {
		cycler.dispose();
	}
});
