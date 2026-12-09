import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({
	resolve(specifier, context, next) {
		try { return next(specifier, context); }
		catch (e) {
			if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
			throw e;
		}
	},
});

const { ThunarFileCache, localLocation } = await import('../thunar-file.ts');
const { ThunarFolderCache } = await import('../thunar-folder.ts');
const { ThunarPreferences, ensureDefaultThumbnailMode } = await import('../thunar-preferences.ts');
const { ThunarStandardView } = await import('../thunar-standard-view.ts');
const { ThunarThumbnailer, computeThumbnailDimensions, imageMimeForFile } = await import('../thunar-thumbnailer.ts');

function prefChannel(initial = {}) {
	const store = new Map(Object.entries(initial));
	const handlers = new Map();
	let next = 1;
	const emit = (path, value) => { for (const fn of handlers.values()) fn(channel, path, value); };
	const channel = {
		async getProperty(p) { return store.get(p); },
		getCached(p) { return store.get(p); },
		async setProperty(p, v) { store.set(p, v); emit(p, v); },
		async resetProperty(p) { store.delete(p); emit(p, undefined); },
		async hasProperty(p) { return store.has(p); },
		async prefetch() {},
		connect(_name, fn) { handlers.set(next, fn); return next++; },
		disconnect(id) { handlers.delete(id); },
	};
	return { channel, store };
}

function mockFs(files) {
	const reads = [];
	return {
		reads,
		async stat(path) {
			const entry = files.get(path);
			if (!entry) throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
			return { directory: !!entry.dir, size: entry.bytes?.byteLength ?? 0, mtime: entry.mtime ?? 1000, mode: entry.dir ? 0o40755 : 0o100644 };
		},
		async readDir(path) {
			const entry = files.get(path);
			if (!entry?.dir) throw Object.assign(new Error('ENOTDIR: ' + path), { code: 'ENOTDIR' });
			return entry.dir;
		},
		async readFile(path) {
			reads.push(path);
			const entry = files.get(path);
			if (!entry?.bytes) throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
			return entry.bytes;
		},
	};
}

test('misc-thumbnail-mode defaults to ALWAYS and upgrades inherited system NEVER', async () => {
	const p = new ThunarPreferences(null, { trash: false, metadata: false });
	assert.equal(p.getProperty('misc-thumbnail-mode'), 'THUNAR_THUMBNAIL_MODE_ALWAYS');

	// Inherited system NEVER with no user thunar.xml -> promoted to ALWAYS.
	const f1 = prefChannel({ '/last-view': 'ThunarIconView', '/misc-thumbnail-mode': 'THUNAR_THUMBNAIL_MODE_NEVER' });
	const p1 = new ThunarPreferences(f1.channel, { trash: false, metadata: false });
	await p1.init();
	const emptyFs = mockFs(new Map());
	await ensureDefaultThumbnailMode(p1, emptyFs, '/home/user/.config');
	assert.equal(p1.getProperty('misc-thumbnail-mode'), 'THUNAR_THUMBNAIL_MODE_ALWAYS');

	// User explicitly wrote misc-thumbnail-mode="THUNAR_THUMBNAIL_MODE_NEVER" -> preserved.
	const f2 = prefChannel({ '/last-view': 'ThunarIconView', '/misc-thumbnail-mode': 'THUNAR_THUMBNAIL_MODE_NEVER' });
	const p2 = new ThunarPreferences(f2.channel, { trash: false, metadata: false });
	await p2.init();
	const userXmlFs = mockFs(new Map([
		['/home/user/.config/xfce4/xfconf/xfce-perchannel-xml/thunar.xml', {
			bytes: new TextEncoder().encode('<channel name="thunar"><property name="misc-thumbnail-mode" type="string" value="THUNAR_THUMBNAIL_MODE_NEVER"/></channel>'),
		}],
	]));
	await ensureDefaultThumbnailMode(p2, userXmlFs, '/home/user/.config');
	assert.equal(p2.getProperty('misc-thumbnail-mode'), 'THUNAR_THUMBNAIL_MODE_NEVER');
});

test('imageMimeForFile and computeThumbnailDimensions handle supported formats and aspect ratios', () => {
	for (const [name, expected] of [
		['photo.png', 'image/png'],
		['wall.JPG', 'image/jpeg'],
		['shot.jpeg', 'image/jpeg'],
		['hero.webp', 'image/webp'],
		['anim.gif', 'image/gif'],
		['icon.svg', 'image/svg+xml'],
		['old.bmp', 'image/bmp'],
		['favicon.ico', 'image/x-icon'],
		['notes.txt', null],
	]) {
		assert.equal(imageMimeForFile({ getBasename: () => name, getContentType: () => null }), expected);
	}
	assert.deepEqual(computeThumbnailDimensions(1920, 1080, 128), { width: 128, height: 72 });
	assert.deepEqual(computeThumbnailDimensions(64, 32, 128), { width: 64, height: 32 });
});

test('ThunarThumbnailer caches by uri+mtime+size, deduplicates in-flight, respects mode and max size, and evicts LRU', async () => {
	const filesMap = new Map([
		['/home/user/Pictures', { dir: ['a.png', 'b.jpg', 'c.webp', 'big.png', 'notes.txt'] }],
		['/home/user/Pictures/a.png', { bytes: new Uint8Array([1, 2, 3]), mtime: 100 }],
		['/home/user/Pictures/b.jpg', { bytes: new Uint8Array([4, 5, 6]), mtime: 200 }],
		['/home/user/Pictures/c.webp', { bytes: new Uint8Array([7, 8, 9]), mtime: 300 }],
		['/home/user/Pictures/big.png', { bytes: new Uint8Array(2048), mtime: 400 }],
		['/home/user/Pictures/notes.txt', { bytes: new Uint8Array([65, 66]), mtime: 500 }],
	]);
	const fs = mockFs(filesMap);
	const fc = prefChannel({ '/last-view': 'ThunarIconView', '/misc-thumbnail-mode': 'THUNAR_THUMBNAIL_MODE_ALWAYS' });
	const prefs = new ThunarPreferences(fc.channel, { trash: false, metadata: false });
	await prefs.init();
	const cache = new ThunarFileCache(fs);
	let decodedCount = 0;
	const thumbnailer = new ThunarThumbnailer(fs, prefs, {
		maxEntries: 2,
		decode: async (_bytes, mime) => `data:${mime};thumb=${++decodedCount}`,
	});

	const a = await cache.get(localLocation('/home/user/Pictures/a.png'));
	const b = await cache.get(localLocation('/home/user/Pictures/b.jpg'));
	const c = await cache.get(localLocation('/home/user/Pictures/c.webp'));
	const big = await cache.get(localLocation('/home/user/Pictures/big.png'));
	const txt = await cache.get(localLocation('/home/user/Pictures/notes.txt'));

	// Non-image skipped.
	assert.equal(thumbnailer.shouldThumbnail(txt), false);
	assert.equal(await thumbnailer.thumbnail(txt), null);

	// Concurrent calls deduplicate.
	const [a1, a2] = await Promise.all([thumbnailer.thumbnail(a), thumbnailer.thumbnail(a)]);
	assert.equal(a1, 'data:image/png;thumb=1');
	assert.equal(a2, a1);
	assert.equal(decodedCount, 1);
	assert.equal(thumbnailer.peek(a), a1);

	// Cache hit on b, then touch a so b is LRU, then c evicts b.
	const b1 = await thumbnailer.thumbnail(b);
	assert.equal(b1, 'data:image/jpeg;thumb=2');
	assert.equal(thumbnailer.peek(a), a1);
	const c1 = await thumbnailer.thumbnail(c);
	assert.equal(c1, 'data:image/webp;thumb=3');
	assert.equal(thumbnailer.peek(a), a1);
	assert.equal(thumbnailer.peek(b), undefined);

	// mtime change invalidates key.
	a.updateInfo({ ...a.getInfo(), mtime: 999 });
	assert.equal(thumbnailer.peek(a), undefined);
	const aUpdated = await thumbnailer.thumbnail(a);
	assert.equal(aUpdated, 'data:image/png;thumb=4');

	// Max file size preference respected.
	await prefs.set('misc-thumbnail-max-file-size', 1024n);
	assert.equal(thumbnailer.shouldThumbnail(big), false);

	// NEVER disables thumbnails.
	await prefs.set('misc-thumbnail-mode', 'THUNAR_THUMBNAIL_MODE_NEVER');
	assert.equal(thumbnailer.shouldThumbnail(a), false);
	assert.equal(thumbnailer.peek(a), null);

	thumbnailer.dispose();
	cache.dispose();
	prefs.dispose();
});

test('ThunarStandardView asynchronously applies thumbnails to rows and updates on mode change', async () => {
	const filesMap = new Map([
		['/home/user/Pictures', { dir: ['wall.png', 'readme.txt'] }],
		['/home/user/Pictures/wall.png', { bytes: new Uint8Array([1, 2, 3, 4]), mtime: 100 }],
		['/home/user/Pictures/readme.txt', { bytes: new Uint8Array([65, 66]), mtime: 100 }],
	]);
	const fs = mockFs(filesMap);
	const fc = prefChannel({ '/last-view': 'ThunarIconView', '/misc-thumbnail-mode': 'THUNAR_THUMBNAIL_MODE_ALWAYS' });
	const prefs = new ThunarPreferences(fc.channel, { trash: false, metadata: false });
	await prefs.init();
	const files = new ThunarFileCache(fs);
	const folders = new ThunarFolderCache(fs, files);
	const thumbnailer = new ThunarThumbnailer(fs, prefs, {
		decode: async (_bytes, mime) => `data:${mime};thumb-ok`,
	});
	const view = new ThunarStandardView({
		files,
		folders,
		preferences: prefs,
		metadata: {
			async describe() { return { description: 'image', iconUrl: 'mime-icon' }; },
			async icon() { return 'mime-icon'; },
		},
		thumbnailer,
		home: '/home/user',
		scale: () => 1,
		launch: async () => {},
		error: err => { throw err; },
	});

	await view.navigate('/home/user/Pictures');
	await new Promise(r => setTimeout(r, 40));
	let rows = view.snapshot().rows;
	assert.equal(rows.find(r => r.uri.endsWith('/wall.png'))?.iconUrl, 'data:image/png;thumb-ok');
	assert.equal(rows.find(r => r.uri.endsWith('/readme.txt'))?.iconUrl, 'mime-icon');

	// Turning thumbnails off restores the MIME icon.
	await prefs.set('misc-thumbnail-mode', 'THUNAR_THUMBNAIL_MODE_NEVER');
	await new Promise(r => setTimeout(r, 40));
	rows = view.snapshot().rows;
	assert.equal(rows.find(r => r.uri.endsWith('/wall.png'))?.iconUrl, 'mime-icon');

	view.dispose();
	thumbnailer.dispose();
	folders.dispose();
	files.dispose();
	prefs.dispose();
});
