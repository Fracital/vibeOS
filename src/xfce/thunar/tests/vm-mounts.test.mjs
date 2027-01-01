import test from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
module.registerHooks({
	resolve(specifier, context, nextResolve) {
		if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier)) {
			const base = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : rootDir;
			for (const ext of ['.ts', '.mts', '.js', '.mjs']) {
				try {
					return nextResolve(pathToFileURL(path.resolve(base, specifier + ext)).href, context);
				} catch {
					// try next extension
				}
			}
		}
		return nextResolve(specifier, context);
	},
});

const {
	vibeBoxStore,
	VIBEBOX_VM_MOUNTS_EVENT,
	VIBEBOX_VM_MOUNTS_LEGACY_EVENT,
} = await import('../../../dom/vibebox/model.ts');
const {
	clearMountedVmDisks,
	registerRunningVmDisk,
	syncLiveVmMounts,
	unregisterRunningVmDisk,
} = await import('../../../dom/vmDiskMount.ts');
const { gvfsManager } = await import('../../../gvfs/manager.ts');
const { ThunarShortcutsModel } = await import('../thunar-shortcuts-model.ts');
const { ThunarFileCache } = await import('../thunar-file.ts');
const { ThunarPreferences } = await import('../thunar-preferences.ts');

function createMockFs() {
	const dirs = new Set(['/', '/home', '/home/user', '/home/user/.config', '/home/user/.config/gtk-3.0']);
	return {
		async stat(p) {
			if (dirs.has(p)) return { directory: true, size: 0, mtimeMs: 0, mode: 0o040755 };
			throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
		},
		async lstat(p) {
			return this.stat(p);
		},
		async list() {
			return [];
		},
		async readFile() {
			throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
		},
		async mkdir() {},
		async writeFile() {},
		watch() {
			return () => {};
		},
	};
}

test('running and paused vibeBox VMs auto-mount into GVfs, emit live events, and appear in Thunar Devices sidebar', async () => {
	clearMountedVmDisks();
	const targetVm = vibeBoxStore.getVms().find((vm) => vm.id === 'vibedos-winxp') ?? vibeBoxStore.getVms()[0];
	assert.ok(targetVm, 'expected at least one default VM preset');

	const prevState = vibeBoxStore.getState(targetVm.id);
	const mockWindow = new EventTarget();
	const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
	const prevWindow = globalThis.window;
	globalThis.window = mockWindow;
	const receivedEvents = [];
	const onPrimary = (ev) => receivedEvents.push({ type: ev.type, detail: ev.detail });
	const onLegacy = (ev) => receivedEvents.push({ type: ev.type, detail: ev.detail });
	mockWindow.addEventListener(VIBEBOX_VM_MOUNTS_EVENT, onPrimary);
	mockWindow.addEventListener(VIBEBOX_VM_MOUNTS_LEGACY_EVENT, onLegacy);

	const fs = createMockFs();
	const files = new ThunarFileCache(fs);
	const prefs = new ThunarPreferences(null, { trash: false, metadata: false });
	const metadata = {
		async getSpecialDirs() {
			return new Map();
		},
		async icon() {
			return { url: 'icon://folder' };
		},
	};
	const icons = {
		async lookup(name) {
			return { url: `icon://${name}` };
		},
	};

	let latestRows = [];
	const shortcuts = new ThunarShortcutsModel(
		fs,
		files,
		metadata,
		icons,
		prefs,
		{ HOME: '/home/user' },
		() => 1,
		(rows) => {
			latestRows = rows;
		},
	);

	try {
		const mockDiskFs = {
			fsType: 'ntfs',
			async readdir(rel) {
				if (rel === '/') {
					return ['WINDOWS', 'AUTOEXEC.BAT'];
				}
				return [];
			},
			async stat(rel) {
				if (rel === '/' || rel === '/WINDOWS') return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1000 };
				if (rel === '/AUTOEXEC.BAT') return { isFile: true, isDirectory: false, size: 12, mtimeMs: 1000 };
				throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
			},
			async readFile() {
				return new TextEncoder().encode('@echo off\r\n');
			},
		};

		// Register running VM disk and transition state to running.
		registerRunningVmDisk(targetVm, { fs: mockDiskFs });
		vibeBoxStore.setState(targetVm.id, 'running');
		syncLiveVmMounts();

		assert.ok(
			receivedEvents.some((e) => e.type === VIBEBOX_VM_MOUNTS_EVENT && e.detail?.vmId === targetVm.id && e.detail?.state === 'running'),
			'expected vibeos:vm-mounts-changed event on running transition',
		);
		assert.ok(
			receivedEvents.some((e) => e.type === VIBEBOX_VM_MOUNTS_LEGACY_EVENT && e.detail?.vmId === targetVm.id),
			'expected vibebox-vm-mounts event on running transition',
		);

		const infosRunning = gvfsManager.listMountInfos();
		const xpRunningInfo = infosRunning.find((m) => m.key === `vm:${targetVm.id}`);
		assert.ok(xpRunningInfo, 'running VM must be listed in GVfsManager');
		assert.equal(xpRunningInfo.mounted, true);
		assert.equal(xpRunningInfo.friendlyPath, `/mnt/vm/${targetVm.id}`);
		assert.equal(xpRunningInfo.metadata?.vmState, 'running');
		assert.equal(xpRunningInfo.metadata?.isLive, true);
		assert.equal(xpRunningInfo.metadata?.protocol, 'mtp');

		// Clicking the mounted VM opens /mnt/vm/<vmId> and lists real C: drive files.
		const resolvedRoot = gvfsManager.resolvePosixPath(`/mnt/vm/${targetVm.id}`);
		assert.ok(resolvedRoot, 'GVfsManager must resolve /mnt/vm/<vmId>');
		const rootEntries = await resolvedRoot.mount.backend.readdir(resolvedRoot.relPath);
		assert.deepEqual(rootEntries, ['WINDOWS', 'AUTOEXEC.BAT']);

		// Feed GVfs mounts into ThunarShortcutsModel and verify Devices sidebar row.
		shortcuts.setGVfsMounts(infosRunning);
		await shortcuts.reload();
		const runningRow = latestRows.find((r) => r.deviceId === `gvfs:vm:${targetVm.id}`);
		assert.ok(runningRow, 'running VM must appear in Thunar Devices sidebar');
		assert.ok(runningRow.label.endsWith('(Running)'), `expected (Running) label, got ${runningRow.label}`);
		assert.equal(runningRow.uri, `file:///mnt/vm/${targetVm.id}`);
		assert.equal(runningRow.mounted, true);
		assert.ok(runningRow.ejectIconUrl, 'mounted VM row should include an eject icon');

		// Transition VM to paused and verify Thunar sidebar updates immediately.
		vibeBoxStore.setState(targetVm.id, 'paused');
		const infosPaused = gvfsManager.listMountInfos();
		const xpPausedInfo = infosPaused.find((m) => m.key === `vm:${targetVm.id}`);
		assert.equal(xpPausedInfo?.metadata?.vmState, 'paused');

		shortcuts.setGVfsMounts(infosPaused);
		await shortcuts.reload();
		const pausedRow = latestRows.find((r) => r.deviceId === `gvfs:vm:${targetVm.id}`);
		assert.ok(pausedRow?.label.endsWith('(Paused)'), `expected (Paused) label, got ${pausedRow?.label}`);

		// Transition VM to saved and verify metadata stays intact without "(Saved)" in label or tooltip.
		vibeBoxStore.setState(targetVm.id, 'saved');
		const infosSaved = gvfsManager.listMountInfos();
		const xpSavedInfo = infosSaved.find((m) => m.key === `vm:${targetVm.id}`);
		assert.equal(xpSavedInfo?.metadata?.vmState, 'saved');

		shortcuts.setGVfsMounts(infosSaved);
		await shortcuts.reload();
		const savedRow = latestRows.find((r) => r.deviceId === `gvfs:vm:${targetVm.id}`);
		assert.ok(savedRow, 'saved VM must appear in Thunar Devices sidebar');
		assert.ok(!savedRow.label.includes('(Saved)'), `expected no (Saved) in label, got ${savedRow.label}`);
		assert.ok(!savedRow.tooltip.includes('(Saved)'), `expected no (Saved) in tooltip, got ${savedRow.tooltip}`);
		assert.equal(savedRow.tooltip, `${xpSavedInfo.label} (VM disk) - /mnt/vm/${targetVm.id}`);

		// Unregister and verify clean removal.
		unregisterRunningVmDisk(targetVm.id, { keepOffline: false });
		vibeBoxStore.setState(targetVm.id, 'powered-off');
	} finally {
		mockWindow.removeEventListener(VIBEBOX_VM_MOUNTS_EVENT, onPrimary);
		mockWindow.removeEventListener(VIBEBOX_VM_MOUNTS_LEGACY_EVENT, onLegacy);
		if (hadWindow) globalThis.window = prevWindow;
		else delete globalThis.window;
		shortcuts.dispose();
		files.dispose();
		prefs.dispose();
		vibeBoxStore.setState(targetVm.id, prevState);
		clearMountedVmDisks();
	}
});
