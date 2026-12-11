import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtRegistry } = await import('./registry.ts');
const { RegValueType } = await import('./types.ts');
const {
	PORTABLE_APP_BASE_URL,
	applyPortableAppRegistryOverlay,
	clearPortableAppCache,
	fetchPortableAppIndex,
	fetchPortableAppManifest,
	installPortableAppPackage,
	selectPortableAppVersion,
} = await import('./appPackageManager.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function sha256Hex(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		files,
		dirs,
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(String(data)));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			const prefix = path === '/' ? '/' : path + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== path && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names].sort();
		},
		async mkdir(path, opts) {
			if (opts?.recursive) {
				const parts = path.split('/').filter(Boolean);
				let cur = '';
				for (const part of parts) {
					cur += '/' + part;
					dirs.add(cur);
				}
			} else {
				dirs.add(path);
			}
		},
		async rm(path, opts) {
			files.delete(path);
			if (opts?.recursive) {
				const prefix = path + '/';
				for (const f of [...files.keys()]) {
					if (f.startsWith(prefix)) files.delete(f);
				}
				for (const d of [...dirs]) {
					if (d === path || d.startsWith(prefix)) dirs.delete(d);
				}
			}
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async stat(path) {
			const b = files.get(path);
			if (b) return { isFile: true, isDirectory: false, size: b.byteLength, mtimeMs: 0 };
			if (dirs.has(path)) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async rename(from, to) {
			const b = files.get(from);
			if (!b) throw Object.assign(new Error(`ENOENT: ${from}`), { code: 'ENOENT' });
			ensureParents(to);
			files.set(to, b);
			files.delete(from);
		},
	};
}

function makeMockResponse(bytes, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: new Headers({ 'content-type': 'application/octet-stream' }),
		async arrayBuffer() {
			return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		},
	};
}

test('parallel .vapp.br + manifest fetch, SHA-256 deduplicated multi-version unpack, exact casing, and registry overlay', async () => {
	clearPortableAppCache();

	const exe160 = enc.encode('MZ-BLENDER-1.60-BIN');
	const exe204 = enc.encode('MZ-BLENDER-2.04-BIN');
	const sharedDll = enc.encode('MZ-SHARED-GLUT32-DLL');
	const bkeyDotfile = enc.encode('BLENDER-KEY-EXACT-CASE');

	// Solid archive layout: [exe160 | sharedDll | bkeyDotfile | exe204]
	// Both versions share sharedDll (offset = exe160.length) and bkeyDotfile!
	const rawArchive = new Uint8Array(
		exe160.length + sharedDll.length + bkeyDotfile.length + exe204.length,
	);
	let off = 0;
	const offExe160 = off;
	rawArchive.set(exe160, off);
	off += exe160.length;
	const offDll = off;
	rawArchive.set(sharedDll, off);
	off += sharedDll.length;
	const offBkey = off;
	rawArchive.set(bkeyDotfile, off);
	off += bkeyDotfile.length;
	const offExe204 = off;
	rawArchive.set(exe204, off);

	const compArchive = new Uint8Array(brotliCompressSync(rawArchive));

	const manifest = {
		schemaVersion: 1,
		appId: 'blender',
		displayName: 'Blender',
		category: '3d-graphics',
		kind: 'installed',
		startMenuPath: ['Windows 2000 Apps', 'Graphics'],
		vappUrl: 'https://mock.local/apps/blender.vapp.br',
		vappSha256: sha256Hex(rawArchive),
		vappRawBytes: rawArchive.byteLength,
		vappBrBytes: compArchive.byteLength,
		compressionRatio: 1.5,
		uniqueFileCount: 4,
		versions: [
			{
				versionId: 'win2k-1.60',
				osId: 'win2k',
				osName: 'Windows 2000',
				versionLabel: '1.60',
				installDir: 'Program Files/Blender1.60',
				entrypoint: 'Blender.exe',
				arch: 'x86',
				startMenuPath: ['Windows 2000 Apps', 'Graphics'],
				fileCount: 3,
				rawBytes: exe160.length + sharedDll.length + bkeyDotfile.length,
				files: [
					{
						relPath: 'Blender.exe',
						size: exe160.length,
						sha256: sha256Hex(exe160),
						vappOffset: offExe160,
						role: 'exe',
						arch: 'x86',
					},
					{
						relPath: 'WINNT/system32/glut32.dll',
						targetPath: 'WINNT/system32/glut32.dll',
						size: sharedDll.length,
						sha256: sha256Hex(sharedDll),
						vappOffset: offDll,
						role: 'dll',
						arch: 'x86',
					},
					{
						relPath: '.Bkey',
						size: bkeyDotfile.length,
						sha256: sha256Hex(bkeyDotfile),
						vappOffset: offBkey,
						role: 'config',
					},
				],
				configs: ['.Bkey'],
				registryOverlay: [
					{
						hive: 'HKLM',
						keyPath: 'SOFTWARE\\NaN\\Blender',
						values: {
							InstallDir: { type: RegValueType.REG_SZ, data: 'C:\\Program Files\\Blender1.60' },
							Version: { type: RegValueType.REG_DWORD, data: 160 },
						},
					},
					{
						hive: 'HKCR',
						keyPath: '.blend',
						values: {
							'': { type: RegValueType.REG_SZ, data: 'Blender.File' },
						},
					},
				],
			},
			{
				versionId: 'win2k-2.04',
				osId: 'win2k',
				osName: 'Windows 2000',
				versionLabel: '2.04',
				installDir: 'Program Files/blender204',
				entrypoint: 'blender.exe',
				arch: 'x86',
				startMenuPath: ['Windows 2000 Apps', 'Graphics'],
				fileCount: 3,
				rawBytes: exe204.length + sharedDll.length + bkeyDotfile.length,
				files: [
					{
						relPath: 'blender.exe',
						size: exe204.length,
						sha256: sha256Hex(exe204),
						vappOffset: offExe204,
						role: 'exe',
						arch: 'x86',
					},
					{
						relPath: 'WINNT/system32/glut32.dll',
						targetPath: 'WINNT/system32/glut32.dll',
						size: sharedDll.length,
						sha256: sha256Hex(sharedDll),
						vappOffset: offDll,
						role: 'dll',
						arch: 'x86',
					},
					{
						relPath: '.B.blend',
						size: bkeyDotfile.length,
						sha256: sha256Hex(bkeyDotfile),
						vappOffset: offBkey,
						role: 'config',
					},
				],
				configs: ['.B.blend'],
				registryOverlay: [
					{
						hive: 'HKLM',
						keyPath: 'SOFTWARE\\NaN\\Blender',
						values: {
							InstallDir: { type: RegValueType.REG_SZ, data: 'C:\\Program Files\\blender204' },
							Version: { type: RegValueType.REG_DWORD, data: 204 },
							SearchPaths: { type: RegValueType.REG_MULTI_SZ, data: ['C:\\Program Files\\blender204', 'C:\\'] },
							Magic: { type: RegValueType.REG_BINARY, data: 'deadbeef' },
						},
					},
					{
						hive: 'HKCU',
						keyPath: 'Software\\BlenderFoundation',
						values: {
							Home: { type: RegValueType.REG_EXPAND_SZ, data: '%USERPROFILE%\\.blender' },
						},
					},
				],
			},
		],
	};

	const compManifest = new Uint8Array(brotliCompressSync(enc.encode(JSON.stringify(manifest))));
	const inFlight = [];
	let maxConcurrent = 0;

	const mockFetch = async (url) => {
		inFlight.push(url);
		if (inFlight.length > maxConcurrent) maxConcurrent = inFlight.length;
		// Yield one microtask so Promise.all registers both requests concurrently
		await Promise.resolve();
		const idx = inFlight.indexOf(url);
		if (idx >= 0) inFlight.splice(idx, 1);
		if (url.endsWith('blender.manifest.json.br')) return makeMockResponse(compManifest);
		if (url.endsWith('blender.vapp.br')) return makeMockResponse(compArchive);
		return makeMockResponse(new Uint8Array(0), 404);
	};

	// Install Blender 2.04 (default latest on win2k)
	const fs = createMemoryFs();
	const reg = new NtRegistry('/home/user/.wine');
	const res204 = await installPortableAppPackage('blender', 'win2k', fs, reg, {
		baseUrl: 'https://mock.local/apps',
		fetchImpl: mockFetch,
		bypassCache: true,
	});

	assert.equal(maxConcurrent, 2, 'manifest and .vapp.br must be fetched in parallel');
	assert.equal(res204.appId, 'blender');
	assert.equal(res204.osId, 'win2k');
	assert.equal(res204.versionId, 'win2k-2.04');
	assert.equal(res204.entrypointVfsPath, '/home/user/.wine/drive_c/Program Files/blender204/blender.exe');
	assert.equal(res204.entrypointWinPath, 'C:\\Program Files\\blender204\\blender.exe');
	assert.equal(res204.filesWritten.length, 3);
	assert.equal(res204.registryKeysApplied, 2);
	assert.deepEqual(res204.configs, ['/home/user/.wine/drive_c/Program Files/blender204/.B.blend']);

	// Verify exact file bytes & exact dotfile casing
	assert.equal(await fs.readFile('/home/user/.wine/drive_c/Program Files/blender204/blender.exe'), 'MZ-BLENDER-2.04-BIN');
	assert.equal(await fs.readFile('/home/user/.wine/drive_c/Program Files/blender204/.B.blend'), 'BLENDER-KEY-EXACT-CASE');
	assert.equal(await fs.readFile('/home/user/.wine/drive_c/WINNT/system32/glut32.dll'), 'MZ-SHARED-GLUT32-DLL');

	// Verify registry overlay values
	const dirVal = reg.queryValue('HKLM\\SOFTWARE\\NaN\\Blender', 'InstallDir');
	assert.deepEqual(dirVal, { type: RegValueType.REG_SZ, data: 'C:\\Program Files\\blender204' });
	const verVal = reg.queryValue('HKLM\\SOFTWARE\\NaN\\Blender', 'Version');
	assert.deepEqual(verVal, { type: RegValueType.REG_DWORD, data: 204 });
	const multiVal = reg.queryValue('HKLM\\SOFTWARE\\NaN\\Blender', 'SearchPaths');
	assert.deepEqual(multiVal, {
		type: RegValueType.REG_MULTI_SZ,
		data: ['C:\\Program Files\\blender204', 'C:\\'],
	});
	const binVal = reg.queryValue('HKLM\\SOFTWARE\\NaN\\Blender', 'Magic');
	assert.equal(binVal?.type, RegValueType.REG_BINARY);
	assert.deepEqual(Array.from(binVal.data), [0xde, 0xad, 0xbe, 0xef]);
	const hkcuVal = reg.queryValue('HKCU\\Software\\BlenderFoundation', 'Home');
	assert.deepEqual(hkcuVal, { type: RegValueType.REG_EXPAND_SZ, data: '%USERPROFILE%\\.blender' });

	// Now install explicit versionId win2k-1.60 from the same deduplicated .vapp.br
	const res160 = await installPortableAppPackage('blender', 'win2k', fs, reg, {
		baseUrl: 'https://mock.local/apps',
		fetchImpl: mockFetch,
		versionId: 'win2k-1.60',
	});
	assert.equal(res160.versionId, 'win2k-1.60');
	assert.equal(await fs.readFile('/home/user/.wine/drive_c/Program Files/Blender1.60/Blender.exe'), 'MZ-BLENDER-1.60-BIN');
	assert.equal(await fs.readFile('/home/user/.wine/drive_c/Program Files/Blender1.60/.Bkey'), 'BLENDER-KEY-EXACT-CASE');
	assert.deepEqual(reg.queryValue('HKCR\\.blend', ''), { type: RegValueType.REG_SZ, data: 'Blender.File' });
});

test('selectPortableAppVersion falls back cleanly across Windows versions', () => {
	const manifest = {
		schemaVersion: 1,
		appId: 'demo',
		displayName: 'Demo',
		category: 'utilities',
		kind: 'installed',
		vappUrl: '',
		vappSha256: '',
		vappRawBytes: 0,
		vappBrBytes: 0,
		compressionRatio: 1,
		uniqueFileCount: 0,
		versions: [
			{
				versionId: 'win95',
				osId: 'win95',
				osName: 'Windows 95',
				versionLabel: '1.0',
				installDir: 'Program Files/Demo',
				entrypoint: 'demo.exe',
				arch: 'x86',
				fileCount: 0,
				rawBytes: 0,
				files: [],
				configs: [],
				registryOverlay: [],
			},
			{
				versionId: 'win2k',
				osId: 'win2k',
				osName: 'Windows 2000',
				versionLabel: '2.0',
				installDir: 'Program Files/Demo',
				entrypoint: 'demo.exe',
				arch: 'x86',
				fileCount: 0,
				rawBytes: 0,
				files: [],
				configs: [],
				registryOverlay: [],
			},
		],
	};

	assert.equal(selectPortableAppVersion(manifest, 'win11').osId, 'win2k');
	assert.equal(selectPortableAppVersion(manifest, 'win98').osId, 'win95');
	assert.equal(selectPortableAppVersion(manifest, 'win2k', 'win95').osId, 'win95');
});

test('applyPortableAppRegistryOverlay handles empty keys and multiple hives', () => {
	const reg = new NtRegistry('/home/user/.wine');
	const count = applyPortableAppRegistryOverlay(reg, [
		{ hive: 'HKLM', keyPath: 'SOFTWARE\\TestApp\\EmptyKey', values: {} },
		{
			hive: 'HKCU',
			keyPath: 'Software\\TestApp',
			values: { Enabled: { type: RegValueType.REG_DWORD, data: 1 } },
		},
	]);
	assert.equal(count, 2);
	assert.equal(reg.hasKey('HKLM\\SOFTWARE\\TestApp\\EmptyKey'), true);
	assert.deepEqual(reg.queryValue('HKCU\\Software\\TestApp', 'Enabled'), {
		type: RegValueType.REG_DWORD,
		data: 1,
	});
});

test('live fetch check of index.json.br and blender from pages.eli.gift', async () => {
	clearPortableAppCache();
	const index = await fetchPortableAppIndex({ baseUrl: PORTABLE_APP_BASE_URL, bypassCache: true });
	assert.equal(index.schemaVersion, 1);
	assert.ok(index.summary.appCount >= 50, `expected >= 50 apps, got ${index.summary.appCount}`);
	assert.ok(index.apps.blender, 'blender must exist in live index');
	assert.ok(index.apps.blender.versionCount >= 2, 'blender must bundle multiple versions (1.60 + 2.04)');
	assert.ok(index.apps['windows-shell'], 'windows-shell subsystem must exist');
	assert.ok(index.apps['dos-shell'], 'dos-shell package must exist');

	const manifest = await fetchPortableAppManifest('blender', {
		baseUrl: PORTABLE_APP_BASE_URL,
		bypassCache: true,
	});
	assert.equal(manifest.appId, 'blender');
	assert.ok(manifest.versions.length >= 2);
	assert.ok(Array.isArray(manifest.startMenuPath) && manifest.startMenuPath.length >= 2);

	const fs = createMemoryFs();
	const reg = new NtRegistry('/home/user/.wine');
	const installed = await installPortableAppPackage('blender', 'win2k', fs, reg, {
		baseUrl: PORTABLE_APP_BASE_URL,
		bypassCache: true,
	});
	assert.equal(installed.appId, 'blender');
	assert.equal(installed.osId, 'win2k');
	assert.ok(installed.filesWritten.length >= 4, `expected >= 4 files written, got ${installed.filesWritten.length}`);
	assert.equal(await fs.exists(installed.entrypointVfsPath), true);
	const epBytes = await fs.readFileBytes(installed.entrypointVfsPath);
	assert.equal(epBytes[0], 0x4d, 'entrypoint must start with MZ');
	assert.equal(epBytes[1], 0x5a, 'entrypoint must start with MZ');
});
