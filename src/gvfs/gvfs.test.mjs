import assert from 'node:assert/strict';
import test from 'node:test';
import {
	GVFS_META_ANNOTATION,
	GVFS_META_CUSTOM_ICON,
	GVFS_META_EMBLEMS,
	GVFS_META_HIGHLIGHT_BG,
	GVFS_META_HIGHLIGHT_FG,
	GVFS_META_TRUSTED,
	GVfsMetadataStore,
	normalizeMetadataUri,
} from './metadata.ts';
import {
	GVfsTrashBackend,
	formatTrashInfo,
	parseTrashInfo,
} from './trash.ts';
import { GVFS_MOUNT_ROOT, GVfsManager } from './manager.ts';

function createMemoryStorage() {
	const data = new Map();
	return {
		getItem(key) {
			return data.has(key) ? data.get(key) : null;
		},
		setItem(key, value) {
			data.set(key, String(value));
		},
		removeItem(key) {
			data.delete(key);
		},
	};
}

function createMemoryFs() {
	const dirs = new Set(['/', '/home', '/home/user', '/home/user/Desktop']);
	const files = new Map();
	const norm = (p) => {
		const cleaned = p.replace(/\/+/g, '/');
		return cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned;
	};
	const fsErr = (code, op, path) => {
		const err = new Error(code + ': ' + op + " '" + path + "'");
		err.code = code;
		err.path = path;
		return err;
	};
	const makeStat = (path, isDir, size) => ({
		isFile: !isDir,
		isDirectory: isDir,
		isSymlink: false,
		size,
		mtimeMs: 1700000000000,
		atimeMs: 1700000000000,
		ctimeMs: 1700000000000,
		mode: isDir ? 0o040755 : 0o100644,
		uid: 1000,
		gid: 1000,
		ino: 1,
		nlink: 1,
		rdev: 0,
		blksize: 4096,
		blocks: Math.ceil(size / 512),
	});
	return {
		async stat(raw) {
			const p = norm(raw);
			if (dirs.has(p)) return makeStat(p, true, 0);
			if (files.has(p)) return makeStat(p, false, files.get(p).byteLength);
			throw fsErr('ENOENT', 'stat', p);
		},
		async exists(raw) {
			const p = norm(raw);
			return dirs.has(p) || files.has(p);
		},
		async readdir(raw) {
			const p = norm(raw);
			if (!dirs.has(p)) throw fsErr('ENOENT', 'readdir', p);
			const prefix = p === '/' ? '/' : p + '/';
			const entries = new Set();
			for (const d of dirs) {
				if (d !== p && d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					if (rest && !rest.includes('/')) entries.add(rest);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const rest = f.slice(prefix.length);
					if (rest && !rest.includes('/')) entries.add(rest);
				}
			}
			return [...entries].sort();
		},
		async readFileBytes(raw) {
			const p = norm(raw);
			const data = files.get(p);
			if (!data) throw fsErr('ENOENT', 'open', p);
			return new Uint8Array(data);
		},
		async writeFileBytes(raw, data) {
			const p = norm(raw);
			files.set(p, new Uint8Array(data));
		},
		async mkdir(raw, options) {
			const p = norm(raw);
			if (options?.recursive) {
				const parts = p.split('/').filter(Boolean);
				let cur = '';
				for (const part of parts) {
					cur += '/' + part;
					dirs.add(cur);
				}
				return;
			}
			dirs.add(p);
		},
		async rm(raw, options) {
			const p = norm(raw);
			if (files.has(p)) {
				files.delete(p);
				return;
			}
			if (dirs.has(p)) {
				if (options?.recursive) {
					const prefix = p + '/';
					for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
					for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
				}
				dirs.delete(p);
				return;
			}
			throw fsErr('ENOENT', 'rm', p);
		},
		async rename(rawFrom, rawTo) {
			const from = norm(rawFrom);
			const to = norm(rawTo);
			if (files.has(from)) {
				files.set(to, files.get(from));
				files.delete(from);
				return;
			}
			if (dirs.has(from)) {
				dirs.add(to);
				dirs.delete(from);
				const prefix = from + '/';
				for (const [f, bytes] of [...files.entries()]) {
					if (f.startsWith(prefix)) {
						files.set(to + f.slice(from.length), bytes);
						files.delete(f);
					}
				}
				for (const d of [...dirs]) {
					if (d.startsWith(prefix)) {
						dirs.add(to + d.slice(from.length));
						dirs.delete(d);
					}
				}
				return;
			}
			throw fsErr('ENOENT', 'rename', from);
		},
		async statfs() {
			return {
				type: 'opfs',
				filesystemId: 'opfs',
				totalBytes: 1024 * 1024 * 1024,
				freeBytes: 512 * 1024 * 1024,
				availableBytes: 512 * 1024 * 1024,
				usedBytes: 512 * 1024 * 1024,
				maxNameLength: 255,
				capacityScope: 'origin',
			};
		},
	};
}

test('GVfsMetadataStore persists standard keys, normalizes URIs, and emits events', () => {
	const storage = createMemoryStorage();
	const store = new GVfsMetadataStore({ storage });
	const events = [];
	const unsub = store.subscribeMetadata((event) => events.push(event));

	assert.equal(
		normalizeMetadataUri('/home/user/My Notes.txt'),
		normalizeMetadataUri('file:///home/user/My%20Notes.txt')
	);

	store.setMetadata('/home/user/My Notes.txt', GVFS_META_HIGHLIGHT_BG, 'rgb(255,230,128)');
	store.setMetadata('file:///home/user/My%20Notes.txt', GVFS_META_HIGHLIGHT_FG, 'rgb(20,20,20)');
	store.setMetadata('/home/user/My Notes.txt', GVFS_META_EMBLEMS, ['emblem-favorite', 'emblem-important']);
	store.setMetadata('/home/user/My Notes.txt', GVFS_META_CUSTOM_ICON, 'folder-music');
	store.setMetadata('/home/user/My Notes.txt', GVFS_META_ANNOTATION, 'Important project notes');
	store.setMetadata('/home/user/My Notes.txt', GVFS_META_TRUSTED, 'true');

	assert.equal(store.getMetadata('file:///home/user/My%20Notes.txt', GVFS_META_HIGHLIGHT_BG), 'rgb(255,230,128)');
	assert.deepEqual(store.getMetadata('/home/user/My Notes.txt', GVFS_META_EMBLEMS), [
		'emblem-favorite',
		'emblem-important',
	]);

	// Verify persistence across fresh store instances.
	const reloaded = new GVfsMetadataStore({ storage });
	const all = reloaded.getAllMetadata('file:///home/user/My%20Notes.txt');
	assert.equal(all[GVFS_META_HIGHLIGHT_BG], 'rgb(255,230,128)');
	assert.equal(all[GVFS_META_HIGHLIGHT_FG], 'rgb(20,20,20)');
	assert.deepEqual(all[GVFS_META_EMBLEMS], ['emblem-favorite', 'emblem-important']);
	assert.equal(all[GVFS_META_CUSTOM_ICON], 'folder-music');
	assert.equal(all[GVFS_META_ANNOTATION], 'Important project notes');
	assert.equal(all[GVFS_META_TRUSTED], 'true');

	// Move metadata on rename and unset a key.
	assert.equal(store.moveMetadata('/home/user/My Notes.txt', '/home/user/Renamed.txt'), true);
	assert.deepEqual(store.getAllMetadata('/home/user/My Notes.txt'), {});
	assert.equal(store.getMetadata('/home/user/Renamed.txt', GVFS_META_ANNOTATION), 'Important project notes');

	assert.equal(store.unsetMetadata('/home/user/Renamed.txt', GVFS_META_HIGHLIGHT_BG), true);
	assert.equal(store.getMetadata('/home/user/Renamed.txt', GVFS_META_HIGHLIGHT_BG), undefined);

	assert.equal(store.deleteMetadata('/home/user/Renamed.txt'), true);
	assert.deepEqual(store.getAllMetadata('/home/user/Renamed.txt'), {});

	unsub();
	assert.ok(events.some((e) => e.action === 'set'));
	assert.ok(events.some((e) => e.action === 'move'));
	assert.ok(events.some((e) => e.action === 'unset'));
	assert.ok(events.some((e) => e.action === 'delete'));
});

test('GVfsTrashBackend handles stat(/), moveToTrash, collisions, restoreFromTrash, and emptyTrash', async () => {
	const fs = createMemoryFs();
	const trash = new GVfsTrashBackend(fs, '/home/user');

	// Empty trash still returns valid root stat and statfs (no xfdesktop ENOENT error).
	const emptyStat = await trash.stat('/');
	assert.equal(emptyStat.isDirectory, true);
	assert.equal(emptyStat.trashItemCount, 0);
	const fsInfo = await trash.statfs();
	assert.equal(fsInfo.type, 'trash');
	assert.equal(fsInfo.filesystemId, 'gvfs:trash');

	// Trash info format roundtrip.
	const rawInfo = formatTrashInfo('/home/user/Desktop/hello world.txt', '2026-12-09T22:30:00');
	const parsed = parseTrashInfo(rawInfo);
	assert.deepEqual(parsed, {
		path: '/home/user/Desktop/hello world.txt',
		deletionDate: '2026-12-09T22:30:00',
	});

	// Move two files with the same basename to trash to verify collision handling.
	const enc = new TextEncoder();
	await fs.writeFileBytes('/home/user/Desktop/report.txt', enc.encode('first'));
	const item1 = await trash.moveToTrash('/home/user/Desktop/report.txt');
	assert.equal(item1.name, 'report.txt');
	assert.equal(await fs.exists('/home/user/Desktop/report.txt'), false);

	await fs.writeFileBytes('/home/user/Desktop/report.txt', enc.encode('second'));
	const item2 = await trash.moveToTrash('/home/user/Desktop/report.txt');
	assert.equal(item2.name, 'report.txt.2');

	const rootStat = await trash.stat('/');
	assert.equal(rootStat.trashItemCount, 2);

	const listed = await trash.listTrash();
	assert.equal(listed.length, 2);
	assert.equal(listed[0].originalPath, '/home/user/Desktop/report.txt');

	// Restore first item back to Desktop.
	const restoredPath = await trash.restoreFromTrash('report.txt');
	assert.equal(restoredPath, '/home/user/Desktop/report.txt');
	assert.equal(new TextDecoder().decode(await fs.readFileBytes('/home/user/Desktop/report.txt')), 'first');
	assert.equal((await trash.stat('/')).trashItemCount, 1);

	// Empty remaining items.
	const removed = await trash.emptyTrash();
	assert.equal(removed, 1);
	assert.equal((await trash.stat('/')).trashItemCount, 0);
	assert.deepEqual(await trash.readdir('/'), []);
});

test('GVfsManager handles dynamic mount/unmount lifecycle, POSIX paths, and events', async () => {
	const manager = new GVfsManager();
	const mountSnapshots = [];
	const changeEvents = [];
	const stopMounts = manager.subscribeMounts((mounts) => mountSnapshots.push(mounts.map((m) => m.key)));
	const stopChanges = manager.subscribeChanges((event) => changeEvents.push(event));

	let unmountedCount = 0;
	let backendListener = null;
	const mtpBackend = {
		scheme: 'mtp',
		id: 'pixel-9',
		label: 'Pixel 9',
		iconName: 'phone',
		mounted: true,
		removable: true,
		canEject: true,
		readOnly: false,
		friendlyMountPath: '/mnt/pixel-9',
		async stat() {
			return {
				isFile: false,
				isDirectory: true,
				isSymlink: false,
				size: 0,
				mtimeMs: 0,
				atimeMs: 0,
				ctimeMs: 0,
				mode: 0o040755,
				uid: 1000,
				gid: 1000,
				ino: 1,
				nlink: 2,
				rdev: 0,
				blksize: 4096,
				blocks: 0,
			};
		},
		async readdir() {
			return ['DCIM', 'Download'];
		},
		async readFile() {
			return new Uint8Array([1, 2, 3]);
		},
		unmount() {
			unmountedCount++;
		},
		subscribe(listener) {
			backendListener = listener;
			return () => {
				backendListener = null;
			};
		},
	};

	const mount = manager.mount(mtpBackend);
	assert.equal(mount.key, 'mtp:pixel-9');
	assert.equal(mount.mountPath, GVFS_MOUNT_ROOT + '/mtp:pixel-9');
	assert.equal(mount.friendlyPath, '/mnt/pixel-9');

	// Virtual ancestor resolution & friendly /mnt entries.
	assert.equal(manager.isVirtualAncestorDir('/run/user/1000/gvfs'), true);
	assert.deepEqual(manager.getVirtualSubdirs('/run/user/1000/gvfs'), ['mtp:pixel-9']);
	// /mnt/vm is always listed (vmDiskMount.ts mounts VM disks there)
	assert.deepEqual(manager.getFriendlyMntEntries(), ['pixel-9', 'vm']);

	// Resolve POSIX paths and URIs.
	const viaRun = manager.resolvePosixPath('/run/user/1000/gvfs/mtp:pixel-9/DCIM/photo.jpg');
	assert.equal(viaRun?.mount.key, 'mtp:pixel-9');
	assert.equal(viaRun?.relPath, '/DCIM/photo.jpg');

	const viaMnt = manager.resolvePosixPath('/mnt/pixel-9/Download');
	assert.equal(viaMnt?.mount.key, 'mtp:pixel-9');
	assert.equal(viaMnt?.relPath, '/Download');

	const viaUri = manager.resolveUri('mtp://pixel-9/DCIM/IMG_001.jpg');
	assert.equal(viaUri?.mount.key, 'mtp:pixel-9');
	assert.equal(viaUri?.relPath, '/DCIM/IMG_001.jpg');

	// Backend change event forwarding.
	backendListener?.({ type: 'create', path: '/DCIM/IMG_002.jpg' });
	assert.ok(changeEvents.some((e) => e.path === '/run/user/1000/gvfs/mtp:pixel-9/DCIM/IMG_002.jpg'));
	assert.ok(changeEvents.some((e) => e.path === '/mnt/pixel-9/DCIM/IMG_002.jpg'));

	// Unmount cleans up and triggers backend.unmount().
	assert.equal(await manager.unmount('mtp:pixel-9'), true);
	assert.equal(unmountedCount, 1);
	assert.equal(manager.resolvePosixPath('/mnt/pixel-9'), null);
	assert.deepEqual(manager.listMounts(), []);
	assert.deepEqual(mountSnapshots, [['mtp:pixel-9'], []]);

	stopMounts();
	stopChanges();
});
