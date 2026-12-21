import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-explorer.wasm');

const {
	ExplorerWasmInstance,
	EXPLORER_ACTION,
	EXPLORER_ERA,
	EXPLORER_ITEM_KIND,
	loadExplorerWasmFromBytes,
} = await import('./wasmExplorerLoader.ts');
const {
	ExplorerFsBridge,
	createDirectVfsSource,
	createMountedDiskSource,
	winPathToRelPosix,
} = await import('./explorerFsBridge.ts');

let exportsCache = null;
async function getExports() {
	if (!exportsCache) {
		const bytes = fs.readFileSync(wasmPath);
		exportsCache = await loadExplorerWasmFromBytes(bytes);
	}
	return exportsCache;
}

function makeMockMountedDisk(tree) {
	const calls = [];
	return {
		calls,
		async listDir(relPath = '/') {
			calls.push(relPath);
			const key = Object.keys(tree).find((k) => k.toLowerCase() === relPath.toLowerCase());
			return key ? tree[key] : [];
		},
	};
}

const SAMPLE_GUEST_TREE = {
	'/': [
		{ name: '..', directory: true, size: 0 },
		{ name: '.', directory: true, size: 0 },
		{ name: 'pagefile.sys', directory: false, size: 536870912 },
		{ name: 'WINDOWS', directory: true, size: 0 },
		{ name: 'boot.ini', directory: false, size: 211 },
		{ name: 'Documents and Settings', directory: true, size: 0 },
		{ name: 'Program Files', directory: true, size: 0 },
		{ name: 'ntldr', directory: false, size: 250048 },
	],
	'/WINDOWS': [
		{ name: 'win.ini', directory: false, size: 219 },
		{ name: 'system32', directory: true, size: 0 },
		{ name: 'explorer.exe', directory: false, size: 1033728 },
		{ name: 'Temp', directory: true, size: 0 },
		{ name: 'notepad.exe', directory: false, size: 69120 },
	],
	'/WINDOWS/system32': [
		{ name: 'drivers', directory: true, size: 0 },
		{ name: 'cmd.exe', directory: false, size: 389120 },
		{ name: 'kernel32.dll', directory: false, size: 989696 },
	],
};

test('winPathToRelPosix maps C:\\ root to /', () => {
	assert.equal(winPathToRelPosix('C:\\'), '/');
	assert.equal(winPathToRelPosix('c:'), '/');
	assert.equal(winPathToRelPosix('C:/'), '/');
});

test('winPathToRelPosix normalizes nested paths with mixed slashes', () => {
	assert.equal(winPathToRelPosix('c:/Windows\\\\system32/'), '/Windows/system32');
	assert.equal(winPathToRelPosix('C:\\Documents and Settings\\Administrator'), '/Documents and Settings/Administrator');
});

test('winPathToRelPosix returns null for non-C drives', () => {
	assert.equal(winPathToRelPosix('D:\\'), null);
	assert.equal(winPathToRelPosix('Z:\\home\\dev'), null);
});

test('createMountedDiskSource maps directory flag and clamps invalid sizes', async () => {
	const disk = makeMockMountedDisk({
		'/': [
			{ name: 'WINDOWS', directory: true, size: -1 },
			{ name: 'boot.ini', directory: false, size: 211.9 },
			{ name: 'corrupt.bin', directory: false, size: Number.NaN },
		],
	});
	const source = createMountedDiskSource(disk);
	const entries = await source.list('C:\\');
	assert.deepEqual(entries, [
		{ name: 'WINDOWS', isDirectory: true, size: 0 },
		{ name: 'boot.ini', isDirectory: false, size: 211 },
		{ name: 'corrupt.bin', isDirectory: false, size: 0 },
	]);
	assert.deepEqual(disk.calls, ['/']);
});

test('createMountedDiskSource returns null for non-C drives without calling listDir', async () => {
	const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
	const source = createMountedDiskSource(disk);
	const result = await source.list('D:\\Games');
	assert.equal(result, null);
	assert.deepEqual(disk.calls, []);
});

test('ExplorerFsBridge over MountedDiskSource filters dots, sorts folder-first, and preserves sizes', async () => {
	const exports = await getExports();
	const explorer = new ExplorerWasmInstance(exports, 640, 420, EXPLORER_ERA.XpLunaBlue);
	try {
		const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
		const bridge = new ExplorerFsBridge({
			explorer,
			source: createMountedDiskSource(disk),
		});
		const res = await bridge.loadDirectory('C:\\');
		assert.equal(res.root, 'C:\\');
		assert.equal(res.itemCount, 6);
		const names = [];
		const kinds = [];
		const sizes = [];
		for (let i = 0; i < res.itemCount; i++) {
			names.push(explorer.getItemName(i));
			kinds.push(explorer.getItemKind(i));
			sizes.push(explorer.getItemSize(i));
		}
		assert.deepEqual(names, [
			'Documents and Settings',
			'Program Files',
			'WINDOWS',
			'boot.ini',
			'ntldr',
			'pagefile.sys',
		]);
		assert.deepEqual(kinds, [
			EXPLORER_ITEM_KIND.Folder,
			EXPLORER_ITEM_KIND.Folder,
			EXPLORER_ITEM_KIND.Folder,
			EXPLORER_ITEM_KIND.File,
			EXPLORER_ITEM_KIND.File,
			EXPLORER_ITEM_KIND.File,
		]);
		assert.deepEqual(sizes, [0, 0, 0, 211, 250048, 536870912]);
	} finally {
		explorer.dispose();
	}
});

test('ExplorerFsBridge double-click navigates into subdirectory from live MountedDiskSource', async () => {
	const exports = await getExports();
	const explorer = new ExplorerWasmInstance(exports, 640, 420, EXPLORER_ERA.XpLunaBlue);
	try {
		const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
		const bridge = new ExplorerFsBridge({
			explorer,
			source: createMountedDiskSource(disk),
		});
		await bridge.loadDirectory('C:\\');
		// Row 2 is 'WINDOWS' (index 2: folders sorted alphabetically).
		// Row Y in XP Explorer layout: list starts at y=84, row height=20 -> row 2 center is y=134, x=260.
		const nav = await bridge.handleDoubleClick(260, 134);
		assert.equal(nav.action, EXPLORER_ACTION.Navigated);
		assert.equal(nav.root, 'C:\\WINDOWS');
		assert.equal(nav.itemCount, 5);
		assert.equal(explorer.getItemName(0), 'system32');
		assert.equal(explorer.getItemName(1), 'Temp');
		assert.equal(explorer.getItemName(2), 'explorer.exe');
		assert.equal(explorer.getItemSize(2), 1033728);
		assert.ok(disk.calls.includes('/WINDOWS'));
	} finally {
		explorer.dispose();
	}
});

test('ExplorerFsBridge toolbar Back click reloads parent directory from live source', async () => {
	const exports = await getExports();
	const explorer = new ExplorerWasmInstance(exports, 640, 420, EXPLORER_ERA.XpLunaBlue);
	try {
		const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
		const bridge = new ExplorerFsBridge({
			explorer,
			source: createMountedDiskSource(disk),
		});
		await bridge.loadDirectory('C:\\');
		await bridge.handleDoubleClick(260, 134);
		assert.equal(explorer.getRoot(), 'C:\\WINDOWS');

		// Toolbar Back button hit box: x in [8..60], y in [2..28]
		const back = await bridge.handleClick(24, 16);
		assert.equal(back.action, EXPLORER_ACTION.Back);
		assert.equal(back.root, 'C:\\');
		assert.equal(back.itemCount, 6);
		assert.deepEqual(disk.calls, ['/', '/WINDOWS', '/']);
	} finally {
		explorer.dispose();
	}
});

test('ExplorerFsBridge Backspace key reloads parent directory from live source', async () => {
	const exports = await getExports();
	const explorer = new ExplorerWasmInstance(exports, 640, 420, EXPLORER_ERA.XpLunaBlue);
	try {
		const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
		const bridge = new ExplorerFsBridge({
			explorer,
			source: createMountedDiskSource(disk),
		});
		await bridge.loadDirectory('C:\\');
		await bridge.handleDoubleClick(260, 134);
		assert.equal(explorer.getRoot(), 'C:\\WINDOWS');

		const back = await bridge.handleKey(0x08);
		assert.equal(back.action, EXPLORER_ACTION.Back);
		assert.equal(back.root, 'C:\\');
		assert.equal(back.itemCount, 6);
	} finally {
		explorer.dispose();
	}
});

test('ExplorerFsBridge double-click on file invokes onActivateFile without navigating', async () => {
	const exports = await getExports();
	const explorer = new ExplorerWasmInstance(exports, 640, 420, EXPLORER_ERA.XpLunaBlue);
	try {
		const disk = makeMockMountedDisk(SAMPLE_GUEST_TREE);
		const activated = [];
		const bridge = new ExplorerFsBridge({
			explorer,
			source: createMountedDiskSource(disk),
			onActivateFile: (fullWinPath, name, size) => activated.push({ fullWinPath, name, size }),
		});
		await bridge.loadDirectory('C:\\');
		// Row 3 is 'boot.ini' (size 211).
		const res = await bridge.handleDoubleClick(260, 154);
		assert.equal(res.action, EXPLORER_ACTION.Activated);
		assert.equal(res.root, 'C:\\');
		assert.deepEqual(activated, [{ fullWinPath: 'C:\\boot.ini', name: 'boot.ini', size: 211 }]);
	} finally {
		explorer.dispose();
	}
});

test('createDirectVfsSource uses listDirWithStats fast path when available', async () => {
	let fastCalls = 0;
	let fallbackCalls = 0;
	const mockFs = {
		async listDirWithStats(posixDir) {
			fastCalls++;
			if (posixDir === '/drive_c') {
				return [
					{ name: 'WINDOWS', isDirectory: true, size: 0, mtimeMs: 1 },
					{ name: 'boot.ini', isDirectory: false, size: 211, mtimeMs: 1 },
				];
			}
			return [];
		},
		async readdir() {
			fallbackCalls++;
			return [];
		},
		async stat() {
			fallbackCalls++;
			return { isFile: true, isDirectory: false, size: 0, mtimeMs: 0 };
		},
		async readFile() { return ''; },
		async writeFile() {},
		async readFileBytes() { return new Uint8Array(); },
		async writeFileBytes() {},
		async mkdir() {},
		async rm() {},
		async exists() { return true; },
		async rename() {},
	};
	const source = createDirectVfsSource(mockFs);
	const t0 = performance.now();
	const entries = await source.list('C:\\');
	const dt = performance.now() - t0;
	assert.equal(fastCalls, 1);
	assert.equal(fallbackCalls, 0);
	assert.equal(entries?.length, 2);
	assert.equal(entries?.[1].name, 'boot.ini');
	assert.equal(entries?.[1].size, 211);
	assert.ok(dt < 100);
});

test('createDirectVfsSource falls back to readdir + stat when listDirWithStats is absent', async () => {
	let readdirCalls = 0;
	let statCalls = 0;
	const mockFs = {
		async readdir(posixDir) {
			readdirCalls++;
			return posixDir === '/drive_c/WINDOWS' ? ['system32', 'notepad.exe'] : [];
		},
		async stat(p) {
			statCalls++;
			if (p.endsWith('/system32')) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1 };
			return { isFile: true, isDirectory: false, size: 69120, mtimeMs: 1 };
		},
		async readFile() { return ''; },
		async writeFile() {},
		async readFileBytes() { return new Uint8Array(); },
		async writeFileBytes() {},
		async mkdir() {},
		async rm() {},
		async exists() { return true; },
		async rename() {},
	};
	const source = createDirectVfsSource(mockFs);
	const entries = await source.list('C:\\WINDOWS');
	assert.equal(readdirCalls, 1);
	assert.equal(statCalls, 2);
	assert.equal(entries?.length, 2);
	assert.equal(entries?.[0].isDirectory, true);
	assert.equal(entries?.[1].size, 69120);
});

test('source contract: DesktopAPI, VmSession, VibeNativeWinSession, desktop.ts, and apps.ts wire live FS', () => {
	const typesSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/types.ts'), 'utf8');
	const sessionSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/vibebox/session.ts'), 'utf8');
	const nativeSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/vibebox/vibeNativeWinSession.ts'), 'utf8');
	const desktopSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/desktop.ts'), 'utf8');
	const appsSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/apps.ts'), 'utf8');

	assert.match(typesSrc, /getGuestFsSource\?\(presetKey\?: string\):/);
	assert.match(sessionSrc, /getGuestFsSource\?\(\):/);
	assert.match(nativeSrc, /getGuestFsSource\(\): ExplorerFsSource \| null/);
	assert.match(desktopSrc, /getGuestFsSource:\s*resolveGuestFsSource/);
	assert.match(appsSrc, /const guestSource = api\.getGuestFsSource\?\.\('winxp'\) \?\? undefined;/);
	assert.match(appsSrc, /source:\s*guestSource/);
});
