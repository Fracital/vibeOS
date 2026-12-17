import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	LiveSessionBlockDevice,
	VM_MOUNT_ROOT,
	classifyVmDiskFileRoute,
	clearMountedVmDisks,
	createVmMountedNtFs,
	dwmStyleToWin32HtmlTheme,
	getMountedVmDisk,
	getVmOsIconDataUri,
	inferVmDwmStyle,
	isVmMountPath,
	isWin32ExecutableName,
	listMountedVmDisks,
	notifyVmDiskWrite,
	onMountedVmDisksChanged,
	openVmDiskFile,
	parseVmMountPath,
	posixToZDrivePath,
	registerRunningVmDisk,
	unregisterRunningVmDisk,
	vmMountPathToWinPath,
	listVmDeviceEntries,
	vmDeviceIconUrl,
	winPathToVmMountPath,
	zDrivePathToPosix,
} = await import('./vmDiskMount.ts');
const { NtObjectManager } = await import('../nt/objectManager.ts');
const { gvfsManager } = await import('../gvfs/manager.ts');

function makeMockVm(overrides = {}) {
	return {
		id: 'vibedos-winxp',
		name: 'Windows XP (vibeDOS)',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows XP Professional',
		description: 'Test VM',
		engine: 'vibedos',
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['hda'],
		acpi: true,
		fastBoot: true,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			hda: {
				kind: 'hda',
				source: 'none',
				label: 'winxp.img',
			},
		},
		adapters: [],
		serialPorts: [],
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'ControlRight',
		...overrides,
	};
}

function makeMockDiskFs(tree) {
	const enc = new TextEncoder();
	const norm = (p) => {
		const cleaned = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		return cleaned ? '/' + cleaned : '/';
	};
	const findNode = (path) => {
		const p = norm(path);
		if (p === '/') return tree;
		const parts = p.slice(1).split('/');
		let cur = tree;
		for (const part of parts) {
			if (!cur || typeof cur !== 'object' || cur instanceof Uint8Array) return null;
			const key = Object.keys(cur).find((k) => k.toLowerCase() === part.toLowerCase());
			if (!key) return null;
			cur = cur[key];
		}
		return cur;
	};
	return {
		fsType: 'ntfs',
		label: 'WINXP',
		async stat(path) {
			const node = findNode(path);
			if (node === null || node === undefined) throw new Error(`ENOENT: ${path}`);
			if (node instanceof Uint8Array || typeof node === 'string') {
				const bytes = typeof node === 'string' ? enc.encode(node) : node;
				return { isFile: true, isDirectory: false, size: bytes.byteLength, mtimeMs: 1700000000000 };
			}
			return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1700000000000 };
		},
		async readdir(path) {
			const node = findNode(path);
			if (!node || node instanceof Uint8Array || typeof node === 'string') {
				throw new Error(`ENOTDIR: ${path}`);
			}
			return Object.keys(node);
		},
		async readFile(path) {
			const node = findNode(path);
			if (node instanceof Uint8Array) return node.slice();
			if (typeof node === 'string') return enc.encode(node);
			throw new Error(`ENOENT: ${path}`);
		},
		async statfs() {
			return { fsType: 'ntfs', label: 'WINXP', totalBytes: 1024 * 1024, freeBytes: 512 * 1024, blockSize: 4096 };
		},
	};
}

function makeMemoryNtFs(initial = {}) {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/tmp']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	for (const [k, v] of Object.entries(initial)) {
		files.set(k, typeof v === 'string' ? enc.encode(v) : v.slice());
		const parts = k.split('/').filter(Boolean);
		let acc = '';
		for (let i = 0; i < parts.length - 1; i++) {
			acc += '/' + parts[i];
			dirs.add(acc);
		}
	}
	return {
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (files.has(p)) {
				return { isFile: true, isDirectory: false, size: files.get(p).byteLength, mtimeMs: 1 };
			}
			if (dirs.has(p)) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1 };
			}
			throw new Error(`ENOENT: ${p}`);
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : `${p}/`;
			const out = new Set();
			for (const k of [...files.keys(), ...dirs.values()]) {
				if (k !== p && k.startsWith(prefix)) {
					const rest = k.slice(prefix.length).split('/')[0];
					if (rest) out.add(rest);
				}
			}
			return [...out].sort();
		},
		async readFileBytes(p) {
			const data = files.get(p);
			if (!data) throw new Error(`ENOENT: ${p}`);
			return data.slice();
		},
		async readFile(p) {
			return dec.decode(await this.readFileBytes(p));
		},
		async writeFileBytes(p, data) {
			files.set(p, data.slice());
		},
		async writeFile(p, text) {
			files.set(p, enc.encode(text));
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async rename(from, to) {
			const d = files.get(from);
			if (d) {
				files.set(to, d);
				files.delete(from);
			}
		},
	};
}

test('VM disk registry lifecycle and live change notifications', () => {
	clearMountedVmDisks();
	const snapshots = [];
	const unsub = onMountedVmDisksChanged((disks) => {
		snapshots.push(disks.map((d) => d.vmId));
	});

	const xpMount = registerRunningVmDisk(makeMockVm({ id: 'vibedos-winxp', name: 'Windows XP (vibeDOS)' }));
	assert.equal(xpMount.mountPath, '/mnt/vm/vibedos-winxp');
	assert.equal(xpMount.displayLabel, 'Windows XP (C:)');
	assert.equal(xpMount.dwmStyle, 'luna-blue');
	assert.equal(xpMount.winTheme, 'luna-blue');
	assert.equal(getMountedVmDisk('vibedos-winxp'), xpMount);
	assert.equal(listMountedVmDisks().length, 1);

	const w98Mount = registerRunningVmDisk(
		makeMockVm({ id: 'vibedos-win98', name: 'Windows 98 SE', osFamily: 'win98', osLabel: 'Windows 98 SE' }),
	);
	assert.equal(w98Mount.dwmStyle, 'classic98');
	assert.equal(w98Mount.winTheme, 'classic');
	assert.equal(listMountedVmDisks().length, 2);

	assert.equal(unregisterRunningVmDisk('vibedos-winxp'), true);
	assert.equal(unregisterRunningVmDisk('vibedos-winxp'), false);
	assert.equal(getMountedVmDisk('vibedos-winxp'), undefined);
	assert.equal(listMountedVmDisks().length, 1);

	unsub();
	clearMountedVmDisks();
	assert.deepEqual(snapshots, [['vibedos-winxp'], ['vibedos-winxp', 'vibedos-win98'], ['vibedos-win98']]);
});

test('path resolution between /mnt/vm/<id>/... and C:\\...', () => {
	clearMountedVmDisks();
	const mount = registerRunningVmDisk(makeMockVm({ id: 'vibedos-winxp' }));

	assert.equal(isVmMountPath(VM_MOUNT_ROOT), true);
	assert.equal(isVmMountPath('/mnt/vm/vibedos-winxp/WINDOWS/notepad.exe'), true);
	assert.equal(isVmMountPath('/home/user'), false);

	const parsed = parseVmMountPath('/mnt/vm/vibedos-winxp/WINDOWS/system32/calc.exe');
	assert.ok(parsed);
	assert.equal(parsed.vmId, 'vibedos-winxp');
	assert.equal(parsed.relPath, '/WINDOWS/system32/calc.exe');
	assert.equal(parsed.mount, mount);

	assert.equal(
		vmMountPathToWinPath('/mnt/vm/vibedos-winxp/WINDOWS/system32/calc.exe'),
		'C:\\WINDOWS\\system32\\calc.exe',
	);
	assert.equal(vmMountPathToWinPath('vibedos-winxp', '/'), 'C:\\');
	assert.equal(
		winPathToVmMountPath('vibedos-winxp', 'C:\\WINDOWS\\system32\\notepad.exe'),
		'/mnt/vm/vibedos-winxp/WINDOWS/system32/notepad.exe',
	);
	assert.equal(winPathToVmMountPath('vibedos-winxp', 'C:\\'), '/mnt/vm/vibedos-winxp');

	clearMountedVmDisks();
});

test('Z:\\ <-> / path mapping and NtObjectManager drive mapping', () => {
	assert.equal(posixToZDrivePath('/'), 'Z:\\');
	assert.equal(posixToZDrivePath('/home/user/notes.txt'), 'Z:\\home\\user\\notes.txt');
	assert.equal(zDrivePathToPosix('Z:\\'), '/');
	assert.equal(zDrivePathToPosix('Z:\\home\\user\\notes.txt'), '/home/user/notes.txt');
	assert.equal(zDrivePathToPosix('z:/tmp/demo.bin'), '/tmp/demo.bin');
	assert.equal(zDrivePathToPosix('C:\\WINDOWS\\notepad.exe'), null);

	const om = new NtObjectManager('/home/user/.wine');
	assert.equal(om.getDrive('C'), '/home/user/.wine/drive_c');
	assert.equal(om.getDrive('Z'), '/');
	assert.equal(om.windowsToPosix('Z:\\home\\user\\doc.txt'), '/home/user/doc.txt');
	assert.equal(om.posixToWindows('/home/user/doc.txt'), 'Z:\\home\\user\\doc.txt');

	let driveMask = 0;
	for (const drv of om.listDrives()) {
		driveMask |= 1 << (drv.letter.charCodeAt(0) - 65);
	}
	assert.equal((driveMask & (1 << 2)) !== 0, true, 'C: bit set');
	assert.equal((driveMask & (1 << 25)) !== 0, true, 'Z: bit set');
});

test('openVmDiskFile routes .exe/.com/.bat/.scr to vibeDOS Win32 HLE and non-EXE to native apps', async () => {
	clearMountedVmDisks();
	const mockFs = makeMockDiskFs({
		WINDOWS: {
			'notepad.exe': new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
			'readme.txt': 'Hello from Windows XP disk',
			'wallpaper.bmp': new Uint8Array([0x42, 0x4d, 0x00, 0x00]),
			'index.html': '<h1>Hi</h1>',
			'data.bin': new Uint8Array([1, 2, 3, 4]),
		},
	});
	const mount = registerRunningVmDisk(makeMockVm({ id: 'vibedos-winxp' }), { fs: mockFs });

	assert.equal(isWin32ExecutableName('notepad.exe'), true);
	assert.equal(isWin32ExecutableName('AUTOEXEC.BAT'), true);
	assert.equal(isWin32ExecutableName('command.com'), true);
	assert.equal(isWin32ExecutableName('sspipes.scr'), true);
	assert.equal(isWin32ExecutableName('readme.txt'), false);

	assert.deepEqual(classifyVmDiskFileRoute('vibedos-winxp', '/WINDOWS/notepad.exe'), {
		kind: 'win32-exe',
		vmId: 'vibedos-winxp',
		relPath: '/WINDOWS/notepad.exe',
		winPath: 'C:\\WINDOWS\\notepad.exe',
	});

	const calls = [];
	const mockApi = {
		openBrowser: (url) => calls.push({ kind: 'browser', url }),
	};

	await openVmDiskFile(mockApi, mount, '/WINDOWS/notepad.exe', {
		launchWin32Exe: (_api, m, rel) => calls.push({ kind: 'win32', vmId: m.vmId, rel }),
	});
	await openVmDiskFile(mockApi, mount, '/WINDOWS/readme.txt', {
		stageFile: async (_m, rel) => `/tmp/vm-open/vibedos-winxp/${rel.split('/').pop()}`,
		openStagedApp: (appId, args) => {
			calls.push({ kind: 'app', appId, args });
			return true;
		},
	});
	await openVmDiskFile(mockApi, mount, '/WINDOWS/wallpaper.bmp', {
		stageFile: async (_m, rel) => `/tmp/vm-open/vibedos-winxp/${rel.split('/').pop()}`,
		openStagedApp: (appId, args) => {
			calls.push({ kind: 'app', appId, args });
			return true;
		},
	});
	await openVmDiskFile(mockApi, mount, '/WINDOWS/data.bin', {
		stageFile: async (_m, rel) => `/tmp/vm-open/vibedos-winxp/${rel.split('/').pop()}`,
		openWith: (_api, staged) => calls.push({ kind: 'open-with', staged }),
	});

	assert.deepEqual(calls, [
		{ kind: 'win32', vmId: 'vibedos-winxp', rel: '/WINDOWS/notepad.exe' },
		{ kind: 'app', appId: 'org.xfce.mousepad', args: ['/tmp/vm-open/vibedos-winxp/readme.txt'] },
		{ kind: 'app', appId: 'ristretto', args: ['/tmp/vm-open/vibedos-winxp/wallpaper.bmp'] },
		{ kind: 'open-with', staged: '/tmp/vm-open/vibedos-winxp/data.bin' },
	]);

	clearMountedVmDisks();
});

test('createVmMountedNtFs bridges C:\\ to VM disk with write overlay and Z:\\ to vibeOS VFS', async () => {
	clearMountedVmDisks();
	const mockDiskFs = makeMockDiskFs({
		WINDOWS: {
			System32: {
				'cards.dll': new Uint8Array([0x4d, 0x5a, 0x01, 0x02]),
			},
			'win.ini': '[windows]\r\nload=\r\n',
		},
	});
	const mount = registerRunningVmDisk(makeMockVm({ id: 'vibedos-winxp' }), { fs: mockDiskFs });
	const hostVfs = makeMemoryNtFs({
		'/home/user/vibeos-note.txt': 'Hello from vibeOS Z drive!',
	});
	const ntFs = createVmMountedNtFs(hostVfs, mount, '/home/user/.wine');

	// Read from VM disk via C:\
	const dll = await ntFs.readFileBytes('/home/user/.wine/drive_c/WINDOWS/System32/cards.dll');
	assert.deepEqual([...dll], [0x4d, 0x5a, 0x01, 0x02]);

	// Write to C:\ goes to overlay without breaking hostVfs
	await ntFs.writeFile('/home/user/.wine/drive_c/Temp/app.log', 'written-in-overlay');
	assert.equal(await ntFs.readFile('/home/user/.wine/drive_c/Temp/app.log'), 'written-in-overlay');

	// Read and write on Z:\ (real vibeOS VFS)
	assert.equal(await ntFs.readFile('/home/user/vibeos-note.txt'), 'Hello from vibeOS Z drive!');
	await ntFs.writeFile('/home/user/saved-from-win32.txt', 'saved on Z:');
	assert.equal(await hostVfs.readFile('/home/user/saved-from-win32.txt'), 'saved on Z:');

	clearMountedVmDisks();
});

test('inferVmDwmStyle and dwmStyleToWin32HtmlTheme match Windows editions', () => {
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-win95', name: 'Windows 95', osFamily: 'win95', osLabel: 'Windows 95' })), 'classic95');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-win98', name: 'Windows 98', osFamily: 'win98', osLabel: 'Windows 98' })), 'classic98');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-win2k', name: 'Windows 2000', osFamily: 'win2k', osLabel: 'Windows 2000' })), 'classic2k');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-winxp', name: 'Windows XP', osFamily: 'win2k', osLabel: 'Windows XP' })), 'luna-blue');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-win7', name: 'Windows 7', osFamily: 'win2k', osLabel: 'Windows 7' })), 'aero-glass');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-tiny10', name: 'Tiny10', osFamily: 'win2k', osLabel: 'Windows 10' })), 'fluent-10');
	assert.equal(inferVmDwmStyle(makeMockVm({ id: 'vibedos-tiny11', name: 'Tiny11', osFamily: 'win2k', osLabel: 'Windows 11' })), 'mica-11');

	assert.equal(dwmStyleToWin32HtmlTheme('classic98'), 'classic');
	assert.equal(dwmStyleToWin32HtmlTheme('luna-blue'), 'luna-blue');
	assert.equal(dwmStyleToWin32HtmlTheme('aero-glass'), 'aero');
	assert.equal(dwmStyleToWin32HtmlTheme('fluent-10'), 'fluent10');
	assert.equal(dwmStyleToWin32HtmlTheme('mica-11'), 'mica11');
});

test('running VM registers into GVfsManager, exposes /mnt/vm/<id>, and supports unmount/remount without killing VM', async () => {
	clearMountedVmDisks();
	let invalidated = 0;
	const mockDiskFs = makeMockDiskFs({
		'AUTOEXEC.BAT': new TextEncoder().encode('echo hello\r\n'),
	});
	mockDiskFs.invalidateCache = () => {
		invalidated++;
	};

	const vm = makeMockVm({
		id: 'vibedos-win95',
		name: 'Windows 95 (vibeDOS)',
		osFamily: 'win95',
		osLabel: 'Windows 95 OSR2',
	});
	registerRunningVmDisk(vm, { fs: mockDiskFs });

	// Visible under /mnt -> vm -> vibedos-win95
	assert.deepEqual(gvfsManager.getFriendlyMntEntries(), ['vm']);
	assert.equal(gvfsManager.isVirtualAncestorDir('/mnt/vm'), true);
	// the first look under /mnt/vm also mounts every stopped VM whose image is readable
	assert.ok(gvfsManager.getVirtualSubdirs('/mnt/vm').includes('vibedos-win95'));

	const resolved = gvfsManager.resolvePosixPath('/mnt/vm/vibedos-win95/AUTOEXEC.BAT');
	assert.ok(resolved);
	assert.equal(resolved.mount.key, 'vm:vibedos-win95');
	assert.equal(resolved.mount.label, 'Windows 95');
	assert.equal(resolved.mount.pixelatedIcon, true);
	assert.equal(resolved.mount.iconUrl, '/icons/vm-os/win95.png');
	assert.equal(resolved.mount.dimmedIconUrl, '/icons/vm-os/win95-dimmed.png');
	assert.equal(resolved.relPath, '/AUTOEXEC.BAT');

	// reads go through; writes are refused, since the guest could never see them
	const bytes = await resolved.mount.backend.readFile('/AUTOEXEC.BAT');
	assert.equal(new TextDecoder().decode(bytes), 'echo hello\r\n');
	await assert.rejects(
		resolved.mount.backend.writeFile('/NOTES.TXT', new TextEncoder().encode('live from thunar')),
		(err) => err.code === 'EROFS',
	);
	const dirNames = await resolved.mount.backend.readdir('/');
	assert.ok(dirNames.includes('AUTOEXEC.BAT'));
	assert.ok(!dirNames.includes('NOTES.TXT'));

	// Live guest write invalidates FS cache and emits GVfs change event
	const events = [];
	const unsub = gvfsManager.subscribeChanges((ev) => events.push(ev));
	notifyVmDiskWrite('vibedos-win95');
	unsub();
	assert.equal(invalidated, 1);
	assert.ok(events.some((e) => e.type === 'modify' && e.path === '/mnt/vm/vibedos-win95'));

	// Unmounting keeps VM listed in Devices sidebar (dimmed, mounted: false) without removing it
	assert.equal(await gvfsManager.unmount('vm:vibedos-win95'), true);
	assert.equal(gvfsManager.resolvePosixPath('/mnt/vm/vibedos-win95'), null);
	// /mnt/vm itself stays, so a file manager open on it sees a directory
	assert.deepEqual(gvfsManager.getFriendlyMntEntries(), ['vm']);
	assert.equal(gvfsManager.isVirtualAncestorDir('/mnt/vm'), true);
	const infoAfterUnmount = gvfsManager.listMountInfos().find((m) => m.key === 'vm:vibedos-win95');
	assert.ok(infoAfterUnmount);
	assert.equal(infoAfterUnmount.mounted, false);

	// Remounting brings /mnt/vm/vibedos-win95 back live
	assert.equal(await gvfsManager.remount('vm:vibedos-win95'), true);
	assert.deepEqual(gvfsManager.getFriendlyMntEntries(), ['vm']);
	assert.ok(gvfsManager.resolvePosixPath('/mnt/vm/vibedos-win95'));

	// Shutting the VM down swaps the live mount for one read from its disk image
	const events2 = [];
	const unsub2 = gvfsManager.subscribeChanges((ev) => ev.path === '/mnt/vm/vibedos-win95' && events2.push(ev.type));
	unregisterRunningVmDisk('vibedos-win95');
	await new Promise((r) => setTimeout(r, 10));
	unsub2();
	const offline = gvfsManager.getMount('vm:vibedos-win95');
	assert.ok(offline);
	assert.equal(offline.mounted, true);
	assert.notEqual(offline.backend, resolved.mount.backend);
	assert.deepEqual(events2, ['unmount', 'mount']);

	// keepOffline: false removes it completely
	unregisterRunningVmDisk('vibedos-win95', { keepOffline: false });
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(gvfsManager.getMount('vm:vibedos-win95'), undefined);
	assert.deepEqual(gvfsManager.getFriendlyMntEntries(), ['vm']);
});

test('a stopped VM path that cannot be read is ENOENT and its root still opens', async () => {
	clearMountedVmDisks();
	const vm = makeMockVm({ id: 'broken-vm', name: 'Broken', osFamily: 'win95', osLabel: 'Windows 95' });
	const failing = makeMockDiskFs({});
	failing.readdir = async () => {
		throw new Error('unsupported filesystem');
	};
	failing.stat = async () => {
		throw new Error('fetch failed');
	};
	failing.readFile = async () => {
		throw new TypeError('network down');
	};
	registerRunningVmDisk(vm, { fs: failing });
	const backend = gvfsManager.getMount('vm:broken-vm').backend;
	assert.equal((await backend.stat('/')).isDirectory, true);
	assert.deepEqual(await backend.readdir('/'), []);
	await assert.rejects(backend.stat('/WINDOWS'), { code: 'ENOENT' });
	await assert.rejects(backend.readdir('/WINDOWS'), { code: 'ENOENT' });
	await assert.rejects(backend.readFile('/AUTOEXEC.BAT'), { code: 'ENOENT' });
	unregisterRunningVmDisk('broken-vm', { keepOffline: false });
});

test('getVmOsIconDataUri returns authentic 16x16 classic pixel-art PNGs matching the Thunar Devices eras', () => {
	const win101 = getVmOsIconDataUri('win31', 'Windows 1.01', 'vibedos-win101');
	const win203 = getVmOsIconDataUri('win31', 'Windows 2.03', 'vibedos-win203');
	const win95 = getVmOsIconDataUri('win95', 'Windows 95', 'vibedos-win95');
	const winnt4 = getVmOsIconDataUri('win2k', 'Windows NT 4.0', 'vibedos-winnt4');
	const win2k = getVmOsIconDataUri('win2k', 'Windows 2000', 'vibedos-win2k');
	const reactos = getVmOsIconDataUri('reactos', 'ReactOS', 'vibedos-reactos');
	const winxp = getVmOsIconDataUri('win2k', 'Windows XP', 'vibedos-winxp');
	const win7 = getVmOsIconDataUri('win7', 'Windows 7', 'vibedos-tiny7');
	const win81 = getVmOsIconDataUri('win81', 'Windows 8.1', 'vibedos-tiny81');
	const win10 = getVmOsIconDataUri('win10', 'Windows 10', 'vibedos-tiny10');
	const win11 = getVmOsIconDataUri('win2k', 'Windows 11', 'vibedos-tiny11');
	const linux = getVmOsIconDataUri('linux', 'Alpine Linux', 'alpine');
	const dos = getVmOsIconDataUri('dos', 'FreeDOS', 'freedos');

	for (const uri of [win101, win203, win95, winnt4, win2k, reactos, winxp, win7, win81, win10, win11, linux, dos]) {
		assert.ok(uri.startsWith('/icons/vm-os/') && uri.endsWith('.png'), `expected /icons/vm-os/*.png, got ${uri}`);
	}
	// Classic era groupings matching Untitled.webp:
	// Win 1.01 & 2.03 -> win101.png; Win 3.0..2000 & NT -> win95.png; ReactOS -> reactos.png;
	// Win XP & 7 -> winxp.png; Win 8.1 & 10 -> win10.png; Win 11 -> win11.png.
	assert.equal(win101, '/icons/vm-os/win101.png');
	assert.equal(win203, '/icons/vm-os/win101.png');
	assert.equal(win95, '/icons/vm-os/win95.png');
	assert.equal(winnt4, '/icons/vm-os/win95.png');
	assert.equal(win2k, '/icons/vm-os/win95.png');
	assert.equal(reactos, '/icons/vm-os/reactos.png');
	assert.equal(winxp, '/icons/vm-os/winxp.png');
	assert.equal(win7, '/icons/vm-os/winxp.png');
	assert.equal(win81, '/icons/vm-os/win10.png');
	assert.equal(win10, '/icons/vm-os/win10.png');
	assert.equal(win11, '/icons/vm-os/win11.png');
	assert.equal(linux, '/icons/vm-os/linux.png');
	assert.equal(dos, '/icons/vm-os/dos.png');
	assert.equal(getVmOsIconDataUri('win95', 'Windows 95', 'vibedos-win95', true), '/icons/vm-os/win95-dimmed.png');
});

test('LiveSessionBlockDevice coalesces 64 KiB read-ahead chunks and invalidates on write / notifyVmDiskWrite', async () => {
	const diskSize = 512 * 1024;
	const diskBytes = new Uint8Array(diskSize);
	for (let i = 0; i < diskSize; i++) {
		diskBytes[i] = (i * 31 + 7) & 0xff;
	}

	const rpcCalls = [];
	const mockSession = {
		async getLiveDiskInfo() {
			return { size: diskSize, sectorSize: 512, drive: 0x80, readOnly: false };
		},
		async readLiveDisk(offset, length) {
			rpcCalls.push({ offset, length });
			return diskBytes.slice(offset, Math.min(diskSize, offset + length));
		},
		async writeLiveDisk(offset, data) {
			diskBytes.set(data, offset);
		},
	};

	const dev = new LiveSessionBlockDevice(mockSession, diskSize, 512);

	// 100 small 512B/1KB/4KB NTFS-style reads within the first 64 KiB region -> ONLY 1 RPC!
	for (let i = 0; i < 100; i++) {
		const len = i % 3 === 0 ? 4096 : i % 2 === 0 ? 1024 : 512;
		const off = (i * 512) % (65536 - len);
		const slice = await dev.read(off, len);
		assert.equal(slice.byteLength, len);
		assert.equal(slice[0], diskBytes[off]);
		assert.equal(slice[len - 1], diskBytes[off + len - 1]);
	}
	assert.equal(rpcCalls.length, 1, '100 small reads inside one 64 KiB chunk should issue exactly 1 RPC');
	assert.deepEqual(rpcCalls[0], { offset: 0, length: 65536 });

	// Large read spanning 3 contiguous uncached 64 KiB chunks (chunks 2..4 = 192 KiB) -> 1 coalesced RPC!
	const bigSlice = await dev.read(131072 + 100, 150000);
	assert.equal(bigSlice.byteLength, 150000);
	assert.equal(bigSlice[0], diskBytes[131072 + 100]);
	assert.equal(bigSlice[149999], diskBytes[131072 + 100 + 149999]);
	assert.equal(rpcCalls.length, 2, 'contiguous multi-chunk read should coalesce into 1 RPC up to 256 KiB');
	assert.deepEqual(rpcCalls[1], { offset: 131072, length: 196608 });

	// Write invalidates affected chunk so next read observes updated live bytes
	const patched = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
	await dev.write(512, patched);
	const afterWrite = await dev.read(512, 4);
	assert.deepEqual([...afterWrite], [0xde, 0xad, 0xbe, 0xef]);
	assert.equal(rpcCalls.length, 3);

	// Live guest write via notifyVmDiskWrite(vmId) invalidates LiveSessionBlockDevice cache too
	clearMountedVmDisks();
	const liveRpcCalls = [];
	const liveImg = new Uint8Array(256 * 1024);
	// Minimal FAT12/16-like boot sector won't be needed if we test via LiveSessionBlockDevice + notifyVmDiskWrite:
	// Build a valid minimal FAT16 volume so ensureFs() opens LiveSessionBlockDevice through registerRunningVmDisk.
	const liveSession = {
		engine: 'vibedos',
		async getLiveDiskInfo() {
			return { size: liveImg.byteLength, sectorSize: 512, drive: 0x80, readOnly: false };
		},
		async readLiveDisk(offset, length) {
			liveRpcCalls.push({ offset, length });
			return liveImg.slice(offset, Math.min(liveImg.byteLength, offset + length));
		},
	};
	// Write a minimal valid FAT16 BPB at offset 0 with 1 file "HELLO.TXT" containing "V1"
	const dv = new DataView(liveImg.buffer);
	liveImg[0] = 0xeb;
	liveImg[1] = 0x3c;
	liveImg[2] = 0x90;
	dv.setUint16(11, 512, true); // bytesPerSector
	liveImg[13] = 1; // sectorsPerCluster
	dv.setUint16(14, 1, true); // reservedSectors
	liveImg[16] = 1; // numFATs
	dv.setUint16(17, 16, true); // rootEntryCount (1 sector)
	dv.setUint16(19, 512, true); // totalSectors16 (256 KiB)
	liveImg[21] = 0xf8; // media
	dv.setUint16(22, 2, true); // fatSize16 (2 sectors)
	liveImg.set(new TextEncoder().encode('FAT16   '), 54);
	liveImg[510] = 0x55;
	liveImg[511] = 0xaa;
	// FAT16 at sector 1 (offset 512): cluster 0=0xfff8, 1=0xffff, 2=0xffff (EOF)
	dv.setUint16(512, 0xfff8, true);
	dv.setUint16(514, 0xffff, true);
	dv.setUint16(516, 0xffff, true);
	// Root dir at sector 3 (offset 1536): entry "HELLO   TXT", cluster 2, size 2
	const entryOff = 3 * 512;
	const nameBytes = new TextEncoder().encode('HELLO   TXT');
	liveImg.set(nameBytes, entryOff);
	liveImg[entryOff + 11] = 0x20;
	dv.setUint16(entryOff + 26, 2, true);
	dv.setUint32(entryOff + 28, 2, true);
	// Data cluster 2 at sector 4 (offset 2048): "V1"
	liveImg.set(new TextEncoder().encode('V1'), 4 * 512);

	const mount = registerRunningVmDisk(
		makeMockVm({ id: 'vibedos-winnt4', name: 'Windows NT 4.0', osFamily: 'win2k', osLabel: 'Windows NT 4.0' }),
		{ session: liveSession },
	);
	const v1 = new TextDecoder().decode(await mount.readFile('/HELLO.TXT'));
	assert.equal(v1, 'V1');
	assert.equal(liveRpcCalls.length, 1, 'entire FAT mount + file read inside first 64 KiB should take 1 RPC');

	// Simulate guest mutating the live disk and notifying the host
	liveImg.set(new TextEncoder().encode('V2'), 4 * 512);
	notifyVmDiskWrite('vibedos-winnt4');

	const v2 = new TextDecoder().decode(await mount.readFile('/HELLO.TXT'));
	assert.equal(v2, 'V2', 'notifyVmDiskWrite must invalidate LiveSessionBlockDevice cache');
	assert.equal(liveRpcCalls.length, 2);

	clearMountedVmDisks();
});

test('listVmDeviceEntries always lists all 17 Windows + ReactOS VMs in canonical order with canonical classic era icons', () => {
	clearMountedVmDisks();
	const entries = listVmDeviceEntries();
	const expectedOrder = [
		['vibedos-tiny11', 'Windows 11'],
		['vibedos-tiny10', 'Windows 10'],
		['vibedos-tiny81', 'Windows 8.1'],
		['vibedos-tiny7', 'Windows 7'],
		['vibedos-winxp', 'Windows XP'],
		['vibedos-win2k', 'Windows 2000'],
		['vibedos-winnt4', 'Windows NT 4.0'],
		['vibedos-winnt35', 'Windows NT 3.51'],
		['vibedos-winnt31', 'Windows NT 3.1'],
		['vibedos-reactos', 'ReactOS'],
		['vibedos-winme', 'Windows ME'],
		['vibedos-win98', 'Windows 98'],
		['vibedos-win95', 'Windows 95'],
		['vibedos-win31', 'Windows 3.1'],
		['vibedos-win30', 'Windows 3.0'],
		['vibedos-win203', 'Windows 2.03'],
		['vibedos-win101', 'Windows 1.01'],
	];
	assert.ok(entries.length >= expectedOrder.length);
	const top17 = entries.slice(0, expectedOrder.length);
	assert.deepEqual(
		top17.map((e) => [e.vmId, e.name]),
		expectedOrder,
		'Top 17 Devices entries must match all Windows + ReactOS editions newest-to-oldest',
	);
	const icons = top17.map((e) => e.iconUrl);
	for (const entry of top17) {
		assert.ok(
			entry.iconUrl.startsWith('/icons/vm-os/') && entry.iconUrl.endsWith('.png'),
			`${entry.name} must use canonical /icons/vm-os/*.png icon`,
		);
		assert.equal(
			entry.iconUrl,
			vmDeviceIconUrl({ id: entry.vmId, name: entry.name, osFamily: entry.osFamily, osLabel: entry.osLabel }),
		);
	}
	assert.equal(
		new Set(icons).size,
		6,
		'Top 17 Windows + ReactOS editions map to the 6 canonical classic OS icons (win11, win10, winxp, win95, reactos, win101)',
	);
	clearMountedVmDisks();
});
