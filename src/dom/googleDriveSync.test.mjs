import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GoogleDriveManager,
	buildGoogleOAuthUrl,
	extractOAuthTokenFromUrl,
} = await import('./googleDriveSync.ts');
const {
	GOOGLE_DRIVE_ICON_DATA_URI,
	GOOGLE_DRIVE_ICON_DIMMED_DATA_URI,
	ThunarShortcutsModel,
} = await import('../xfce/thunar/thunar-shortcuts-model.ts');

function createMockDriveServer() {
	let seq = 1;
	const files = new Map();
	const contents = new Map();
	const addEntry = (entry, data = new Uint8Array(0)) => {
		const id = entry.id ?? 'f' + seq++;
		const full = {
			id,
			name: entry.name,
			mimeType: entry.mimeType ?? 'application/octet-stream',
			size: String(data.byteLength),
			modifiedTime: entry.modifiedTime ?? '2026-12-09T12:00:00.000Z',
			createdTime: entry.createdTime ?? '2026-12-09T12:00:00.000Z',
			parents: entry.parents ?? ['root'],
			trashed: false,
		};
		files.set(id, full);
		contents.set(id, data);
		return full;
	};

	addEntry(
		{ id: 'doc1', name: 'readme.txt', mimeType: 'text/plain', parents: ['root'] },
		new TextEncoder().encode('hello from drive')
	);
	addEntry({ id: 'dir1', name: 'Projects', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] });
	addEntry(
		{ id: 'doc2', name: 'notes.md', mimeType: 'text/markdown', parents: ['dir1'] },
		new TextEncoder().encode('# Notes\n')
	);

	let downloadCount = 0;

	const fetchImpl = async (url, init = {}) => {
		const parsed = new URL(url);
		const method = (init.method ?? 'GET').toUpperCase();
		if (!init.headers || init.headers.Authorization !== 'Bearer valid-token') {
			return new Response('Unauthorized', { status: 401 });
		}

		if (parsed.pathname === '/drive/v3/about') {
			return Response.json({
				user: { displayName: 'Vida', emailAddress: 'vida@example.com' },
				storageQuota: { limit: '16106127360', usage: '1048576' },
			});
		}
		if (parsed.pathname === '/drive/v3/changes/startPageToken') {
			return Response.json({ startPageToken: '100' });
		}
		if (parsed.pathname === '/drive/v3/changes') {
			return Response.json({ newStartPageToken: '101', changes: [] });
		}
		if (parsed.pathname === '/drive/v3/files' && method === 'GET') {
			const q = parsed.searchParams.get('q') ?? '';
			const match = /'([^']+)' in parents/.exec(q);
			const parentId = match ? match[1] : 'root';
			const listed = [...files.values()].filter((f) => !f.trashed && f.parents.includes(parentId));
			return Response.json({ files: listed });
		}
		if (parsed.pathname === '/drive/v3/files' && method === 'POST') {
			const body = JSON.parse(String(init.body));
			const created = addEntry({
				name: body.name,
				mimeType: body.mimeType,
				parents: body.parents ?? ['root'],
			});
			return Response.json(created);
		}
		if (parsed.pathname === '/upload/drive/v3/files' && method === 'POST') {
			const raw = new Uint8Array(init.body);
			const text = new TextDecoder().decode(raw);
			const jsonMatch = /\{[^\r\n]+\}/.exec(text);
			const meta = jsonMatch ? JSON.parse(jsonMatch[0]) : { name: 'upload.bin', parents: ['root'] };
			const parts = text.split('\r\n\r\n');
			const payloadText = parts.length >= 3 ? parts[2].split('\r\n--')[0] : '';
			const created = addEntry(
				{ name: meta.name, parents: meta.parents ?? ['root'], mimeType: 'application/octet-stream' },
				new TextEncoder().encode(payloadText)
			);
			return Response.json(created);
		}
		const uploadMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(parsed.pathname);
		if (uploadMatch && method === 'PATCH') {
			const id = decodeURIComponent(uploadMatch[1]);
			const entry = files.get(id);
			if (!entry) return new Response('Not Found', { status: 404 });
			const bytes = new Uint8Array(init.body);
			contents.set(id, bytes);
			entry.size = String(bytes.byteLength);
			entry.modifiedTime = new Date(Date.now() + 2000).toISOString();
			return Response.json(entry);
		}
		const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(parsed.pathname);
		if (fileMatch && method === 'GET' && parsed.searchParams.get('alt') === 'media') {
			const id = decodeURIComponent(fileMatch[1]);
			const data = contents.get(id);
			if (!data) return new Response('Not Found', { status: 404 });
			downloadCount++;
			return new Response(data, { status: 200 });
		}
		if (fileMatch && method === 'PATCH') {
			const id = decodeURIComponent(fileMatch[1]);
			const entry = files.get(id);
			if (!entry) return new Response('Not Found', { status: 404 });
			const body = JSON.parse(String(init.body));
			if (body.trashed !== undefined) entry.trashed = Boolean(body.trashed);
			if (body.name) entry.name = body.name;
			const addP = parsed.searchParams.get('addParents');
			const remP = parsed.searchParams.get('removeParents');
			if (remP) entry.parents = entry.parents.filter((p) => p !== remP);
			if (addP && !entry.parents.includes(addP)) entry.parents.push(addP);
			return Response.json(entry);
		}
		return new Response('Unhandled ' + method + ' ' + url, { status: 500 });
	};

	return { fetchImpl, files, contents, getDownloadCount: () => downloadCount };
}

test('OAuth URL builder and redirect token extraction', () => {
	const url = buildGoogleOAuthUrl('custom-client-123', 'https://vibeos.fracit.al/oauth/gdrive-callback', 'nonce1');
	assert.ok(url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
	assert.ok(url.includes('client_id=custom-client-123'));
	assert.ok(url.includes('response_type=token'));

	const extracted = extractOAuthTokenFromUrl(
		'https://vibeos.fracit.al/oauth/gdrive-callback#access_token=ya29.abc&expires_in=3600&token_type=Bearer'
	);
	assert.deepEqual(extracted, { accessToken: 'ya29.abc', expiresIn: 3600 });

	const err = extractOAuthTokenFromUrl('https://vibeos.fracit.al/oauth/gdrive-callback?error=access_denied');
	assert.deepEqual(err, { error: 'access_denied' });
});

test('GoogleDriveManager DriveFS mount, caching, CRUD, unmount/remount, and /home/user sync', async () => {
	const server = createMockDriveServer();
	const mgr = new GoogleDriveManager();
	mgr.setFetchImplementation(server.fetchImpl);

	assert.equal(mgr.isMounted(), false);

	const status = await mgr.connectWithToken('valid-token', { expiresIn: 3600, syncEnabled: false });
	assert.equal(status.connected, true);
	assert.equal(status.mounted, true);
	assert.equal(status.email, 'vida@example.com');

	const rootEntries = await mgr.readdir('/');
	assert.deepEqual(rootEntries.sort(), ['Projects', 'readme.txt']);

	const bytes1 = await mgr.readFileBytes('/readme.txt');
	assert.equal(new TextDecoder().decode(bytes1), 'hello from drive');
	assert.equal(server.getDownloadCount(), 1);

	// Second read hits blob cache without re-downloading.
	const bytes2 = await mgr.readFileBytes('/readme.txt');
	assert.equal(new TextDecoder().decode(bytes2), 'hello from drive');
	assert.equal(server.getDownloadCount(), 1);

	// Write, mkdir, rename, rm on /mnt/gdrive.
	await mgr.mkdir('/Uploads');
	await mgr.writeFileBytes('/Uploads/test.txt', new TextEncoder().encode('vibeOS drivefs'));
	const uploaded = await mgr.readFileBytes('/Uploads/test.txt');
	assert.equal(new TextDecoder().decode(uploaded), 'vibeOS drivefs');

	await mgr.rename('/Uploads/test.txt', '/Uploads/renamed.txt');
	const uploadsList = await mgr.readdir('/Uploads');
	assert.deepEqual(uploadsList, ['renamed.txt']);

	await mgr.rm('/Uploads/renamed.txt');
	assert.deepEqual(await mgr.readdir('/Uploads'), []);

	const quota = await mgr.statfs();
	assert.equal(quota.type, 'fuse.drivefs');
	assert.equal(quota.totalBytes, 16106127360);

	// Real-time /home/user sync pushes local files and .vibeos-inodes.json to vibeOS/.
	const localFiles = new Map([['/hello.txt', new TextEncoder().encode('from home')]]);
	const mockGuestFs = {
		subscribe: () => () => {},
		readdir: async (p) => (p === '/' ? ['hello.txt'] : []),
		lstat: async (p) => ({
			isFile: p === '/hello.txt',
			isDirectory: p === '/',
			isSymlink: false,
			size: localFiles.get(p)?.byteLength ?? 0,
			mtimeMs: Date.now() + 5000,
			atimeMs: Date.now(),
			ctimeMs: Date.now(),
			birthtimeMs: Date.now(),
			mode: 0o100644,
			uid: 1000,
			gid: 1000,
			nlink: 1,
			ino: 1,
			dev: 1,
			rdev: 0,
			blksize: 4096,
			blocks: 1,
		}),
		exists: async (p) => localFiles.has(p),
		readFileBytes: async (p) => localFiles.get(p),
		writeFileBytes: async (p, b) => {
			localFiles.set(p, b);
		},
		mkdir: async () => {},
		inodes: async () => new Map([['/hello.txt', { mode: 0o644, uid: 1000, gid: 1000 }]]),
		chmod: async () => {},
		utimes: async () => {},
		symlink: async () => {},
	};
	mgr.attachGuestFs(mockGuestFs);
	await mgr.setSyncEnabled(true);

	const vibeosDir = [...server.files.values()].find((f) => f.name === 'vibeOS' && f.mimeType === 'application/vnd.google-apps.folder');
	assert.ok(vibeosDir, 'vibeOS folder created on Google Drive');
	const syncedChildren = [...server.files.values()].filter((f) => f.parents.includes(vibeosDir.id)).map((f) => f.name);
	assert.ok(syncedChildren.includes('hello.txt'), 'local file synced to vibeOS/');
	assert.ok(syncedChildren.includes('.vibeos-inodes.json'), '.vibeos-inodes.json sidecar synced to vibeOS/');

	// Unmount keeps connection, dims sidebar; remount restores /mnt/gdrive; disconnect clears all.
	mgr.unmountDrive();
	assert.equal(mgr.isMounted(), false);
	assert.equal(mgr.getStatus().connected, true);

	assert.equal(await mgr.mountDrive(), true);
	assert.equal(mgr.isMounted(), true);

	mgr.disconnectDrive();
	assert.equal(mgr.isMounted(), false);
	assert.equal(mgr.getStatus().connected, false);
	assert.equal(mgr.getStatus().email, null);
});

test('ThunarShortcutsModel renders Google Drive dimmed when unmounted and full color with eject icon when mounted', async () => {
	let latestRows = [];
	const mockFs = {
		watch: () => () => {},
		readFile: async () => new Uint8Array(0),
	};
	const mockFiles = {
		getForUri: async (uri) => ({ uri, displayName: uri === 'file:///' ? 'File System' : 'user' }),
		retain: () => () => {},
	};
	const mockMetadata = {
		icon: async () => 'icon:folder',
		getSpecialDirs: async () => new Map(),
	};
	const mockIcons = {
		lookup: async (name) => ({ url: 'icon:' + name }),
	};
	const mockPrefs = {
		connect: () => 1,
		disconnect: () => {},
		getProperty: (name) => (name === 'shortcuts-icon-size' ? 'THUNAR_ICON_SIZE_24' : null),
	};

	const model = new ThunarShortcutsModel(
		mockFs,
		mockFiles,
		mockMetadata,
		mockIcons,
		mockPrefs,
		{ HOME: '/home/user' },
		() => 1,
		(rows) => {
			latestRows = rows;
		}
	);
	await model.reload();

	const unmountedRow = latestRows.find((r) => r.deviceId === 'gdrive');
	assert.ok(unmountedRow, 'Google Drive row present under Devices');
	assert.equal(unmountedRow.label, 'Google Drive');
	assert.equal(unmountedRow.mounted, false);
	assert.equal(unmountedRow.ejectIconUrl, '');
	assert.equal(unmountedRow.iconUrl, GOOGLE_DRIVE_ICON_DIMMED_DATA_URI);
	assert.ok(decodeURIComponent(unmountedRow.iconUrl).includes('#0066da'), 'uses official Google Drive SVG colors');

	model.setGoogleDriveState({ mounted: true, email: 'vida@example.com', syncEnabled: true, syncing: false });
	await model.reload();

	const mountedRow = latestRows.find((r) => r.deviceId === 'gdrive');
	assert.ok(mountedRow);
	assert.equal(mountedRow.mounted, true);
	assert.equal(mountedRow.uri, 'file:///mnt/gdrive');
	assert.equal(mountedRow.iconUrl, GOOGLE_DRIVE_ICON_DATA_URI);
	assert.equal(mountedRow.ejectIconUrl, 'icon:media-eject-symbolic');
	assert.ok(mountedRow.tooltip.includes('vida@example.com'));

	model.dispose();
});
