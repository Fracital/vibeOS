import { registerHooks } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

registerHooks({
	resolve(specifier, context, next) {
		try { return next(specifier, context); }
		catch (error) {
			if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
			throw error;
		}
	},
});

const { ThunarFileCache, localLocation } = await import('../thunar-file.ts');
const { ThunarFileMetadata, sniffMagicContentType } = await import('../thunar-file-metadata.ts');
const { ThunarContentTypes } = await import('../thunar-content-types.ts');
const { ThunarPreferences } = await import('../thunar-preferences.ts');
const { buildStandardViewMenu } = await import('../thunar-context-menus.ts');
const { createExecutePolicy } = await import('../thunar-launcher.ts');
const { createStandardViewSession } = await import('../thunar-standard-view.ts');

const encoder = new TextEncoder();

function makeTestFs(entries) {
	const dirs = new Map();
	for (const path of Object.keys(entries)) {
		const slash = path.lastIndexOf('/');
		const dir = slash <= 0 ? '/' : path.slice(0, slash);
		const name = path.slice(slash + 1);
		if (!dirs.has(dir)) dirs.set(dir, []);
		if (name && !dirs.get(dir).includes(name)) dirs.get(dir).push(name);
	}
	return {
		async stat(path) {
			if (path in entries) {
				const e = entries[path];
				if (e.symlinkTarget) {
					const targetPath = e.symlinkTarget.startsWith('/') ? e.symlinkTarget : path.slice(0, path.lastIndexOf('/') + 1) + e.symlinkTarget;
					const target = entries[targetPath];
					if (!target) throw Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
					return { directory: false, size: target.bytes?.length ?? 0, mtime: 1, mode: target.mode ?? 0o100755, executable: ((target.mode ?? 0o100755) & 0o111) !== 0, symlink: true, symlinkTarget: e.symlinkTarget };
				}
				return { directory: !!e.directory, size: e.bytes?.length ?? 0, mtime: 1, mode: e.mode ?? (e.directory ? 0o40755 : 0o100644), executable: e.directory ? false : ((e.mode ?? 0o100644) & 0o111) !== 0, writable: e.writable };
			}
			if (dirs.has(path)) return { directory: true, size: 0, mtime: 1, mode: 0o40755, writable: path.startsWith('/home') };
			throw Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
		},
		async lstat(path) {
			if (path in entries && entries[path].symlinkTarget) {
				return { directory: false, kind: 'symbolic-link', size: 0, mtime: 1, mode: 0o120777, symlink: true, symlinkTarget: entries[path].symlinkTarget };
			}
			return this.stat(path);
		},
		async readFile(path) {
			const e = entries[path];
			if (!e || e.directory) throw Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
			if (e.symlinkTarget) {
				const targetPath = e.symlinkTarget.startsWith('/') ? e.symlinkTarget : path.slice(0, path.lastIndexOf('/') + 1) + e.symlinkTarget;
				return entries[targetPath].bytes ?? new Uint8Array();
			}
			return e.bytes ?? new Uint8Array();
		},
		async readDir(path) {
			return [...(dirs.get(path) ?? [])];
		},
	};
}

test('sniffMagicContentType detects ELF, WASM, and shebang scripts', () => {
	assert.equal(sniffMagicContentType(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1])), 'application/x-executable');
	assert.equal(sniffMagicContentType(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0])), 'application/x-executable');
	assert.equal(sniffMagicContentType(encoder.encode('#!/usr/bin/env python3\nprint(1)\n')), 'text/x-python3');
	assert.equal(sniffMagicContentType(encoder.encode('#!/bin/sh\nexec vibeos-open vscode "$@"\n')), 'application/x-shellscript');
	assert.equal(sniffMagicContentType(encoder.encode('#!/usr/bin/env node\nconsole.log(1)\n')), 'application/javascript');
	assert.equal(sniffMagicContentType(encoder.encode('plain text file\n')), null);
});

test('/bin and /usr/bin files get executable MIME, gear/script icons, descriptions, and execute eligibility', async () => {
	const fs = makeTestFs({
		'/bin/xfce4-terminal': { mode: 0o100755, bytes: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) },
		'/bin/busybox': { mode: 0o100755, bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]) },
		'/bin/ls': { symlinkTarget: 'busybox' },
		'/bin/stub': { mode: 0o100755, bytes: new Uint8Array() },
		'/bin/avbtool': { mode: 0o100755, bytes: encoder.encode('#!/usr/bin/env python3\nimport sys\n') },
		'/usr/local/bin/code': { mode: 0o100755, bytes: encoder.encode('#!/bin/sh\nexec vibeos-open vscode "$@"\n') },
		'/home/user/notes.txt': { mode: 0o100644, bytes: encoder.encode('hello world\n') },
		'/home/user/run.sh': { mode: 0o100755, bytes: encoder.encode('#!/bin/sh\necho hi\n') },
		'/home/user/a.out': { mode: 0o100755, bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]) },
		'/usr/share/mime/globs2': { mode: 0o100644, bytes: encoder.encode('50:text/plain:*.txt\n50:application/x-shellscript:*.sh\n') },
	});
	const availableIcons = new Set(['application-x-executable', 'text-x-python', 'text-x-script', 'text-x-generic']);
	const icons = {
		async lookup(name) { return availableIcons.has(name) ? { url: 'icon:' + name } : undefined; },
		setTheme() {},
		subscribe() { return () => {}; },
	};
	const env = { HOME: '/home/user', XDG_DATA_DIRS: '/usr/share' };
	const files = new ThunarFileCache(fs);
	const metadata = new ThunarFileMetadata(fs, icons, env);
	const types = new ThunarContentTypes({ fs, env }, metadata);
	const prefs = new ThunarPreferences(null, { trash: false, metadata: false });
	const policy = await createExecutePolicy({ env, prefs, metadata, types });

	try {
		const term = await files.getForUri('/bin/xfce4-terminal');
		assert.equal(await metadata.contentType(term), 'application/x-executable');
		const termRow = await metadata.describe(term, 24, 1, false);
		assert.equal(termRow.iconUrl, 'icon:application-x-executable');
		assert.equal(termRow.description, 'Executable');
		assert.deepEqual(await files.canExecute(term, policy), { canExecute: true, ask: false });

		const ls = await files.getForUri('/bin/ls');
		const lsRow = await metadata.describe(ls, 24, 1, false);
		assert.equal(lsRow.iconUrl, 'icon:application-x-executable');
		assert.equal(lsRow.description, 'Executable (link to busybox)');
		assert.deepEqual(await files.canExecute(ls, policy), { canExecute: true, ask: false });

		const stub = await files.getForUri('/bin/stub');
		assert.equal(await metadata.contentType(stub), 'application/x-executable');
		assert.deepEqual(await files.canExecute(stub, policy), { canExecute: true, ask: false });

		const avb = await files.getForUri('/bin/avbtool');
		assert.equal(await metadata.contentType(avb), 'text/x-python3');
		const avbRow = await metadata.describe(avb, 24, 1, false);
		assert.equal(avbRow.iconUrl, 'icon:text-x-python');
		assert.equal(avbRow.description, 'Python 3 script');
		assert.deepEqual(await files.canExecute(avb, policy), { canExecute: true, ask: false });

		const code = await files.getForUri('/usr/local/bin/code');
		assert.equal(await metadata.contentType(code), 'application/x-shellscript');
		assert.equal((await metadata.describe(code, 24, 1, false)).iconUrl, 'icon:text-x-script');
		assert.deepEqual(await files.canExecute(code, policy), { canExecute: true, ask: false });

		const aout = await files.getForUri('/home/user/a.out');
		assert.equal(await metadata.contentType(aout), 'application/x-executable');
		assert.deepEqual(await files.canExecute(aout, policy), { canExecute: true, ask: false });

		// User script outside system bin dirs still respects misc-exec-shell-scripts-by-default=never
		const userSh = await files.getForUri('/home/user/run.sh');
		assert.equal(await metadata.contentType(userSh), 'application/x-shellscript');
		assert.deepEqual(await files.canExecute(userSh, policy), { canExecute: false, ask: false });

		const notes = await files.getForUri('/home/user/notes.txt');
		assert.equal(await metadata.contentType(notes), 'text/plain');
		assert.deepEqual(await files.canExecute(notes, policy), { canExecute: false, ask: false });
	} finally {
		prefs.dispose();
		files.dispose();
	}
});

test('context menu shows Execute at top for /bin executable and double-clicking spawns binary instead of Mousepad', async () => {
	const fs = makeTestFs({
		'/bin/xfce4-terminal': { mode: 0o100755, bytes: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) },
		'/home/user/readme.txt': { mode: 0o100644, bytes: encoder.encode('hello\n') },
		'/usr/share/mime/globs2': { mode: 0o100644, bytes: encoder.encode('50:text/plain:*.txt\n') },
	});
	const env = { HOME: '/home/user', XDG_DATA_DIRS: '/usr/share' };
	const spawned = [];
	const openedUris = [];
	const launchedApps = [];
	const mousepad = { id: 'mousepad.desktop', name: 'Mousepad', displayName: 'Mousepad', icon: 'org.xfce.mousepad', commandline: 'mousepad %F', supportsFiles: true, supportsUris: false, shouldShow: true };
	const appInfo = {
		async defaultForType(mime) { return mime === 'text/plain' ? mousepad : null; },
		async allForType(mime) { return mime === 'text/plain' ? [mousepad] : []; },
		async queryDefaultHandler() { return null; },
		async launchAppInfo(app, uris) { launchedApps.push([app.id, uris]); return true; },
	};
	const icons = { async lookup(name) { return { url: 'icon:' + name }; }, setTheme() {}, subscribe() { return () => {}; } };
	const services = {
		fs,
		env,
		icons,
		appInfo,
		xfconf: { channel() { return null; } },
		display: { monitors() { return [{ id: 0, scale: 1 }]; }, activeMonitor() { return 0; }, subscribe() { return () => {}; } },
		launcher: {
			async spawn(argv, options) { spawned.push({ argv, options }); return 42; },
			async openUri(uri) { openedUris.push(uri); },
		},
	};
	const session = await createStandardViewSession({ id: 'test', services, send() {} });
	try {
		await session.view.navigate('/bin');
		const binDir = session.view.getCurrentDirectory();
		const term = await session.files.getForUri('/bin/xfce4-terminal');
		const menu = await buildStandardViewMenu({
			files: session.files, metadata: session.metadata, types: session.resources.types,
			prefs: session.preferences, fs, env, icons, scale: () => 1, home: '/home/user', appInfo, canPaste: async () => false,
		}, binDir, [term], { sortColumn: 'THUNAR_COLUMN_NAME', sortOrder: 'ascending', viewType: 'ThunarDetailsView', zoomLevel: 'THUNAR_ZOOM_LEVEL_38_PERCENT' });

		assert.equal(menu.items[0].kind, 'image');
		assert.equal(menu.items[0].label, '_Execute');
		assert.equal(menu.items[0].action, 'execute');
		assert.deepEqual(menu.items[0].icon, { kind: 'name', name: 'system-run' });

		// Double-click / activate /bin/xfce4-terminal -> spawns binary directly
		await session.view.activate(localLocation('/bin/xfce4-terminal').uri);
		assert.deepEqual(spawned, [{ argv: ['/bin/xfce4-terminal'], options: { cwd: '/bin' } }]);
		assert.deepEqual(launchedApps, []);
		assert.deepEqual(openedUris, []);

		// Double-click / activate /home/user/readme.txt -> opens in Mousepad
		await session.view.navigate('/home/user');
		await new Promise(resolve => setImmediate(resolve));
		await session.view.activate(localLocation('/home/user/readme.txt').uri);
		assert.deepEqual(launchedApps, [['mousepad.desktop', ['file:///home/user/readme.txt']]]);
	} finally {
		session.dispose();
	}
});
