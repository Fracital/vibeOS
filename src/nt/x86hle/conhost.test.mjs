import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const { Win32Conhost, VGA_PALETTE_16, CAMPBELL_PALETTE_16, KEY_EVENT } = await import('./conhost.ts');
const { extractWin2kFile, extractWinXpFile } = await import('./remoteDiskExtractor.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);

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
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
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
			return [...names];
		},
		async mkdir(path, opts) {
			if (opts?.recursive) ensureParents(path);
			dirs.add(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { isDirectory: true, size: 0, mtimeMs: Date.now() };
			const f = files.get(path);
			if (f) return { isDirectory: false, size: f.length, mtimeMs: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async exists(path) {
			return dirs.has(path) || files.has(path);
		},
		async unlink(path) {
			files.delete(path);
		},
	};
}

test('Win32Conhost screen buffer, attributes, scroll, and interactive line editing', () => {
	const con = new Win32Conhost(80, 25, 100);
	assert.equal(VGA_PALETTE_16.length, 16);
	assert.equal(CAMPBELL_PALETTE_16.length, 16);

	con.setTextAttribute(0x1f); // Bright white on dark blue
	con.writeText('Hello\r\nWorld');
	assert.equal(con.cursorX, 5);
	assert.equal(con.cursorY, 1);
	assert.equal(con.attrs[0], 0x1f);
	assert.equal(con.getVisibleText(), 'Hello\nWorld');

	// Fill and clear
	con.fillOutputCharacter(0x20, 80 * 25, 0, 0);
	con.setCursorPosition(0, 0);
	assert.equal(con.getVisibleText(), '');

	// Interactive key input with Backspace, Enter, and ArrowUp history
	con.handleKeyDown('d', 0x44, false, false, false);
	con.handleKeyDown('i', 0x49, false, false, false);
	con.handleKeyDown('x', 0x58, false, false, false);
	con.handleKeyDown('Backspace', 0x08, false, false, false);
	con.handleKeyDown('r', 0x52, false, false, false);
	const ready = con.handleKeyDown('Enter', 0x0d, false, false, false);
	assert.equal(ready, true);
	assert.equal(con.readChars(256), 'dir\r\n');
	assert.equal(con.readChars(256), null);

	// Recall history with ArrowUp
	con.handleKeyDown('ArrowUp', 0x26, false, false, false);
	assert.equal(con.handleKeyDown('Enter', 0x0d, false, false, false), true);
	assert.equal(con.readChars(256), 'dir\r\n');

	// Input records were queued
	const recs = con.readInputRecords(4, true);
	assert.ok(recs.length > 0);
	assert.equal(recs[0].type, KEY_EVENT);
});

test('E2E: real Windows 2000 cmd.exe boots, runs ver/echo/dir/set/cls, and exits cleanly', async () => {
	const cmdBytes = await extractWin2kFile('WINNT/system32/cmd.exe', { useIdbCache: false });
	const nt = new NtKernel(createMemoryFs());
	await nt.init();

	const hle = new X86HleKernel({
		kernel: nt,
		maxSteps: 1_000_000,
	});
	await hle.loadBundle({
		exeName: 'cmd.exe',
		files: { 'cmd.exe': cmdBytes },
		args: ['cmd.exe'],
		cwd: 'C:\\',
	});

	// 1. Startup banner and C:\> prompt
	const r1 = await hle.runLoaded(1_000_000);
	assert.equal(r1.exited, false);
	assert.equal(hle.win32.waitingForConsoleInput, true);
	const startupText = hle.win32.conhost.getVisibleText();
	assert.match(startupText, /Microsoft Windows 2000 \[Version/);
	assert.match(startupText, /C:\\>/);

	// 2. ver
	hle.win32.conhost.feedInput('ver\r\n');
	await hle.runLoaded(1_000_000);
	assert.equal(hle.win32.waitingForConsoleInput, true);
	const afterVer = hle.win32.conhost.getVisibleText();
	assert.ok(afterVer.includes('C:\\>ver'));

	// 3. echo
	hle.win32.conhost.feedInput('echo Real Win32 cmd.exe!\r\n');
	await hle.runLoaded(1_000_000);
	assert.ok(hle.win32.conhost.getVisibleText().includes('Real Win32 cmd.exe!'));

	// 4. dir
	hle.win32.conhost.feedInput('dir\r\n');
	await hle.runLoaded(1_000_000);
	const afterDir = hle.win32.conhost.getVisibleText();
	assert.ok(afterDir.includes('Volume in drive C is VIBEOS'), `dir missing volume header:\n${afterDir}`);
	assert.ok(afterDir.includes('Directory of C:\\'), `dir missing directory header:\n${afterDir}`);
	assert.ok(afterDir.includes('Windows'), `dir missing Windows dir:\n${afterDir}`);
	assert.ok(afterDir.includes('cmd.exe'), `dir missing cmd.exe:\n${afterDir}`);

	// 5. set
	hle.win32.conhost.feedInput('set\r\n');
	await hle.runLoaded(1_000_000);
	const afterSet = hle.win32.conhost.getVisibleText();
	assert.ok(afterSet.includes('OS=Windows_NT'), `set missing OS=Windows_NT:\n${afterSet}`);
	assert.ok(afterSet.includes('COMSPEC='), `set missing COMSPEC:\n${afterSet}`);

	// 6. cls
	hle.win32.conhost.feedInput('cls\r\n');
	await hle.runLoaded(1_000_000);
	const afterCls = hle.win32.conhost.getVisibleText();
	assert.ok(!afterCls.includes('Volume in drive C'), `cls did not clear buffer:\n${afterCls}`);
	assert.ok(afterCls.includes('C:\\>'), `cls missing prompt:\n${afterCls}`);

	// 7. exit
	hle.win32.conhost.feedInput('exit\r\n');
	const rExit = await hle.runLoaded(1_000_000);
	assert.equal(rExit.exited, true);
});

test('E2E: real Windows XP cmd.exe boots, runs ver/dir, and exits cleanly with code 0', async () => {
	const cmdBytes = await extractWinXpFile('WINDOWS/system32/cmd.exe', { useIdbCache: false });
	const nt = new NtKernel(createMemoryFs());
	await nt.init();

	const hle = new X86HleKernel({
		kernel: nt,
		maxSteps: 1_000_000,
	});
	await hle.loadBundle({
		exeName: 'cmd.exe',
		files: { 'cmd.exe': cmdBytes },
		args: ['cmd.exe'],
		cwd: 'C:\\',
	});

	const r1 = await hle.runLoaded(1_000_000);
	assert.equal(r1.exited, false);
	assert.equal(hle.win32.waitingForConsoleInput, true);
	const banner = hle.win32.conhost.getVisibleText();
	assert.match(banner, /Microsoft Windows XP \[Version 5\.1\.2600\]/);
	assert.match(banner, /C:\\>/);

	hle.win32.conhost.feedInput('ver\r\n');
	await hle.runLoaded(1_000_000);
	assert.ok(hle.win32.conhost.getVisibleText().includes('C:\\>ver'));

	hle.win32.conhost.feedInput('dir\r\n');
	await hle.runLoaded(1_000_000);
	const afterDir = hle.win32.conhost.getVisibleText();
	assert.ok(afterDir.includes('Volume in drive C is VIBEOS'));
	assert.ok(afterDir.includes('cmd.exe'));

	hle.win32.conhost.feedInput('exit\r\n');
	const rExit = await hle.runLoaded(1_000_000);
	assert.equal(rExit.exited, true);
	assert.equal(rExit.exitCode, 0);
});
