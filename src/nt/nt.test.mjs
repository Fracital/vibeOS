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

const { parsePeImage, isPeBinary, PeParseError } = await import('./pe.ts');
const { NtObjectManager } = await import('./objectManager.ts');
const { NtRegistry } = await import('./registry.ts');
const { NtKernel } = await import('./ntoskrnl.ts');
const { Win32Subsystem } = await import('./win32.ts');
const { NtFileDisposition, NtAccessMask, NtStatus, PeMachine, PeSubsystem, RegValueType } = await import('./types.ts');
const { registerCommands } = await import('../userland/wine.command.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Minimal in-memory FSBackend / NtFsLike for deterministic tests.
 */
function createMemoryFs(initialFiles = {}) {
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

	for (const [k, v] of Object.entries(initialFiles)) {
		ensureParents(k);
		files.set(k, v instanceof Uint8Array ? v : enc.encode(String(v)));
	}

	return {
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
					const rest = d.slice(prefix.length);
					const seg = rest.split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const rest = f.slice(prefix.length);
					const seg = rest.split('/')[0];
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
			if (files.has(path)) {
				files.delete(path);
				return;
			}
			if (dirs.has(path)) {
				const prefix = path === '/' ? '/' : path + '/';
				if (opts?.recursive) {
					for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
					for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
				}
				dirs.delete(path);
				return;
			}
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async stat(path) {
			if (dirs.has(path)) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1700000000000 };
			}
			const b = files.get(path);
			if (b) {
				return { isFile: true, isDirectory: false, size: b.length, mtimeMs: 1700000000000 };
			}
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

/**
 * Build a minimal but structurally valid PE32 or PE32+ binary with .text and .idata sections.
 */
function buildSyntheticPe({ pe32Plus = false, machine, subsystem = PeSubsystem.WINDOWS_CUI, dllName, fnNames }) {
	const buf = new Uint8Array(0x800);
	const view = new DataView(buf.buffer);

	// DOS header
	view.setUint16(0, 0x5a4d, true); // 'MZ'
	const eLfanew = 0x80;
	view.setUint32(0x3c, eLfanew, true);

	// PE signature
	view.setUint32(eLfanew, 0x00004550, true); // 'PE\0\0'

	// COFF header (20 bytes at eLfanew + 4)
	const coff = eLfanew + 4;
	const optSize = pe32Plus ? 240 : 224;
	view.setUint16(coff, machine, true);
	view.setUint16(coff + 2, 2, true); // 2 sections: .text, .idata
	view.setUint32(coff + 4, 0x67500000, true);
	view.setUint16(coff + 16, optSize, true);
	view.setUint16(coff + 18, 0x0002, true); // IMAGE_FILE_EXECUTABLE_IMAGE

	// Optional header
	const opt = coff + 20;
	view.setUint16(opt, pe32Plus ? 0x020b : 0x010b, true);
	view.setUint32(opt + 16, 0x1000, true); // AddressOfEntryPoint
	if (pe32Plus) {
		view.setBigUint64(opt + 24, 0x140000000n, true);
	} else {
		view.setUint32(opt + 28, 0x00400000, true);
	}
	view.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	view.setUint32(opt + 36, 0x200, true); // FileAlignment
	view.setUint16(opt + 40, 10, true); // MajorOperatingSystemVersion
	view.setUint16(opt + 42, 0, true);
	view.setUint32(opt + 56, 0x3000, true); // SizeOfImage
	view.setUint32(opt + 60, 0x200, true); // SizeOfHeaders
	view.setUint16(opt + 68, subsystem, true);

	const numRvaOff = pe32Plus ? opt + 108 : opt + 92;
	const dataDirOff = pe32Plus ? opt + 112 : opt + 96;
	view.setUint32(numRvaOff, 16, true);
	// DataDirectory[1] = Import Table at RVA 0x2000, size 0x100
	view.setUint32(dataDirOff + 8, 0x2000, true);
	view.setUint32(dataDirOff + 12, 0x100, true);

	// Section table at opt + optSize
	const secOff = opt + optSize;
	// Section 0: .text (RVA 0x1000, raw 0x200)
	buf.set(enc.encode('.text'), secOff);
	view.setUint32(secOff + 8, 0x100, true);
	view.setUint32(secOff + 12, 0x1000, true);
	view.setUint32(secOff + 16, 0x200, true);
	view.setUint32(secOff + 20, 0x200, true);
	view.setUint32(secOff + 36, 0x60000020, true);

	// Section 1: .idata (RVA 0x2000, raw 0x400)
	const sec1 = secOff + 40;
	buf.set(enc.encode('.idata'), sec1);
	view.setUint32(sec1 + 8, 0x200, true);
	view.setUint32(sec1 + 12, 0x2000, true);
	view.setUint32(sec1 + 16, 0x200, true);
	view.setUint32(sec1 + 20, 0x400, true);
	view.setUint32(sec1 + 36, 0xc0000040, true);

	// Populate .idata at file offset 0x400 (RVA 0x2000)
	// Import Descriptor 0 at 0x400 (20 bytes), null terminator at 0x414
	const thunkTableRva = 0x2040;
	const thunkTableOff = 0x440;
	const dllNameRva = 0x2080;
	const dllNameOff = 0x480;
	view.setUint32(0x400, thunkTableRva, true); // OriginalFirstThunk
	view.setUint32(0x400 + 12, dllNameRva, true); // Name RVA
	view.setUint32(0x400 + 16, thunkTableRva, true); // FirstThunk

	buf.set(enc.encode(dllName + '\0'), dllNameOff);

	let hintCursorOff = 0x4b0;
	let hintCursorRva = 0x20b0;
	const stride = pe32Plus ? 8 : 4;
	for (let i = 0; i < fnNames.length; i++) {
		if (pe32Plus) {
			view.setBigUint64(thunkTableOff + i * stride, BigInt(hintCursorRva), true);
		} else {
			view.setUint32(thunkTableOff + i * stride, hintCursorRva, true);
		}
		view.setUint16(hintCursorOff, i, true); // Hint
		const fnBytes = enc.encode(fnNames[i] + '\0');
		buf.set(fnBytes, hintCursorOff + 2);
		const advance = (2 + fnBytes.length + 1) & ~1;
		hintCursorOff += advance;
		hintCursorRva += advance;
	}

	return buf;
}

function createCommandRunner(fs, { cwd = '/home/user', env = {}, apps } = {}) {
	const commands = new Map();
	registerCommands((name, mod) => commands.set(name, mod.run));
	return async (name, argv = []) => {
		const run = commands.get(name);
		assert.ok(run, `command '${name}' should be registered`);
		let stdout = '';
		let stderr = '';
		const prevApps = globalThis.vibeosApps;
		if (apps !== undefined) globalThis.vibeosApps = apps;
		try {
			const ctx = {
				pid: 100,
				argv,
				cwd,
				env: { USER: 'user', HOME: '/home/user', ...env },
				fs,
				vfs: {},
				caller: { pid: 100 },
				manager: {},
				signal: new AbortController().signal,
				onSignal: () => () => {},
				kernelCall: async () => {
					throw new Error('ENOSYS');
				},
				read: async () => new Uint8Array(0),
				write: async (data) => {
					stdout += typeof data === 'string' ? data : dec.decode(data);
				},
				error: async (data) => {
					stderr += typeof data === 'string' ? data : dec.decode(data);
				},
			};
			const status = await run(ctx);
			return { status, stdout, stderr };
		} finally {
			if (apps !== undefined) globalThis.vibeosApps = prevApps;
		}
	};
}

test('PE32 and PE32+ parser decodes headers, sections, and imports and rejects invalid images', () => {
	const pe32Bytes = buildSyntheticPe({
		pe32Plus: false,
		machine: PeMachine.I386,
		subsystem: PeSubsystem.WINDOWS_CUI,
		dllName: 'kernel32.dll',
		fnNames: ['ExitProcess', 'WriteConsoleW'],
	});
	assert.equal(isPeBinary(pe32Bytes), true);
	const pe32 = parsePeImage(pe32Bytes);
	assert.equal(pe32.isPe32Plus, false);
	assert.equal(pe32.machine, PeMachine.I386);
	assert.equal(pe32.subsystemName, 'WINDOWS_CUI');
	assert.equal(pe32.entryPointRva, 0x1000);
	assert.equal(pe32.imageBase, 0x00400000n);
	assert.deepEqual(
		pe32.sections.map((s) => s.name),
		['.text', '.idata'],
	);
	assert.deepEqual(pe32.imports, [{ dllName: 'kernel32.dll', functions: ['ExitProcess', 'WriteConsoleW'] }]);

	const pe64Bytes = buildSyntheticPe({
		pe32Plus: true,
		machine: PeMachine.AMD64,
		subsystem: PeSubsystem.WINDOWS_GUI,
		dllName: 'ntdll.dll',
		fnNames: ['NtCreateFile', 'NtClose'],
	});
	const pe64 = parsePeImage(pe64Bytes);
	assert.equal(pe64.isPe32Plus, true);
	assert.equal(pe64.machine, PeMachine.AMD64);
	assert.equal(pe64.subsystemName, 'WINDOWS_GUI');
	assert.equal(pe64.imageBase, 0x140000000n);
	assert.deepEqual(pe64.imports, [{ dllName: 'ntdll.dll', functions: ['NtCreateFile', 'NtClose'] }]);

	assert.equal(isPeBinary(enc.encode('not a pe file')), false);
	assert.throws(() => parsePeImage(enc.encode('not a pe file')), PeParseError);
	const badPeSig = new Uint8Array(pe32Bytes);
	badPeSig[0x80] = 0x00;
	assert.throws(() => parsePeImage(badPeSig), PeParseError);
});

test('NT Object Manager translates Windows/NT paths and bootstraps ~/.wine prefix', async () => {
	const fs = createMemoryFs();
	const om = new NtObjectManager('/home/user/.wine');

	assert.equal(
		om.windowsToPosix('C:\\Windows\\System32\\notepad.exe'),
		'/home/user/.wine/drive_c/Windows/System32/notepad.exe',
	);
	assert.equal(
		om.posixToWindows('/home/user/.wine/drive_c/Windows/System32/notepad.exe'),
		'C:\\Windows\\System32\\notepad.exe',
	);
	assert.equal(om.windowsToPosix('Z:\\etc\\hosts'), '/etc/hosts');
	assert.equal(om.posixToWindows('/etc/hosts'), 'Z:\\etc\\hosts');
	assert.equal(om.windowsToPosix('\\??\\C:\\Temp\\demo.txt'), '/home/user/.wine/drive_c/Temp/demo.txt');
	assert.equal(om.windowsToPosix('\\\\?\\C:\\Temp\\demo.txt'), '/home/user/.wine/drive_c/Temp/demo.txt');
	assert.equal(
		om.windowsToPosix('\\Device\\HarddiskVolume1\\Windows\\win.ini'),
		'/home/user/.wine/drive_c/Windows/win.ini',
	);

	await om.bootstrapPrefix(fs);
	assert.equal(await fs.exists('/home/user/.wine/drive_c/Windows/System32'), true);
	assert.equal(await fs.exists('/home/user/.wine/drive_c/Windows/SysWOW64'), true);
	assert.equal(await fs.exists('/home/user/.wine/drive_c/Program Files'), true);
	assert.equal(await fs.exists('/home/user/.wine/drive_c/Users/user/Desktop'), true);
	assert.equal(await fs.exists('/home/user/.wine/drive_c/Windows/win.ini'), true);
});

test('Windows Registry reads, writes, and persists Wine .reg hives', async () => {
	const fs = createMemoryFs();
	const reg = new NtRegistry('/home/user/.wine');

	assert.equal(
		reg.queryString('HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment', 'OS'),
		'Windows_NT',
	);
	assert.equal(
		reg.queryString('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'SystemRoot'),
		'C:\\Windows',
	);

	reg.setValue('HKCU\\Software\\VibeTest', 'Greeting', { type: RegValueType.REG_SZ, data: 'hello world' });
	reg.setValue('HKCU\\Software\\VibeTest', 'Count', { type: RegValueType.REG_DWORD, data: 42 });
	reg.setWindowsVersion('win10');
	await reg.save(fs, true);

	assert.equal(await fs.exists('/home/user/.wine/system.reg'), true);
	assert.equal(await fs.exists('/home/user/.wine/user.reg'), true);

	const reloaded = new NtRegistry('/home/user/.wine');
	await reloaded.load(fs);
	assert.equal(reloaded.queryString('HKCU\\Software\\VibeTest', 'Greeting'), 'hello world');
	assert.deepEqual(reloaded.queryValue('HKCU\\Software\\VibeTest', 'Count'), {
		type: RegValueType.REG_DWORD,
		data: 42,
	});
	assert.equal(reloaded.getWindowsVersionKey(), 'win10');
	assert.equal(reloaded.queryString('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentBuild'), '19045');
});

test('NtKernel syscalls create/write/read/close files and open/query/set registry keys', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const created = await kernel.NtCreateFile(
		'C:\\Temp\\hello.txt',
		NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE,
		NtFileDisposition.FILE_OVERWRITE_IF,
	);
	assert.equal(created.status, NtStatus.STATUS_SUCCESS);
	const payload = enc.encode('LiberNT syscall test');
	const wr = await kernel.NtWriteFile(created.handle, payload);
	assert.equal(wr.status, NtStatus.STATUS_SUCCESS);
	assert.equal(wr.bytesWritten, payload.length);

	const rd = await kernel.NtReadFile(created.handle, 100, 0);
	assert.equal(rd.status, NtStatus.STATUS_SUCCESS);
	assert.equal(dec.decode(rd.data), 'LiberNT syscall test');

	assert.equal(kernel.NtClose(created.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(kernel.NtClose(created.handle), NtStatus.STATUS_INVALID_HANDLE);

	const keyRes = kernel.NtCreateKey('HKCU\\Software\\SyscallTest');
	assert.equal(keyRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(
		await kernel.NtSetValueKey(keyRes.handle, 'Mode', { type: RegValueType.REG_SZ, data: 'ok' }),
		NtStatus.STATUS_SUCCESS,
	);
	const qv = kernel.NtQueryValueKey(keyRes.handle, 'Mode');
	assert.equal(qv.status, NtStatus.STATUS_SUCCESS);
	assert.equal(qv.value?.data, 'ok');
	assert.equal(kernel.NtClose(keyRes.handle), NtStatus.STATUS_SUCCESS);

	const sys = kernel.NtQuerySystemInformation();
	assert.equal(sys.status, NtStatus.STATUS_SUCCESS);
	assert.equal(sys.info.systemRoot, 'C:\\Windows');
});

test('cmd /c executes ver, echo, set, dir, type, systeminfo, chaining, and .bat scripts', async () => {
	const fs = createMemoryFs({
		'/home/user/.wine/drive_c/Temp/sample.txt': 'line one\nline two\n',
		'/home/user/.wine/drive_c/Temp/hello.bat': '@echo off\nset GREET=Hello\necho %GREET% %1\n',
	});
	const run = createCommandRunner(fs, { cwd: '/home/user/.wine/drive_c/Temp' });

	const verRes = await run('cmd', ['/c', 'ver']);
	assert.equal(verRes.status, 0);
	assert.match(verRes.stdout, /LiberNT 11 Pro/);

	const setEchoRes = await run('cmd', ['/c', 'set FOO=bar && echo %FOO%']);
	assert.equal(setEchoRes.status, 0);
	assert.equal(setEchoRes.stdout.trim(), 'bar');

	const dirRes = await run('cmd', ['/c', 'dir /b C:\\Temp']);
	assert.equal(dirRes.status, 0);
	assert.match(dirRes.stdout, /sample\.txt/);

	const typeRes = await run('cmd', ['/c', 'type C:\\Temp\\sample.txt']);
	assert.equal(typeRes.status, 0);
	assert.match(typeRes.stdout, /line one/);

	const sysRes = await run('cmd', ['/c', 'systeminfo']);
	assert.equal(sysRes.status, 0);
	assert.match(sysRes.stdout, /Windows Directory:\s+C:\\Windows/);

	const batRes = await run('cmd', ['/c', 'C:\\Temp\\hello.bat', 'vibeOS']);
	assert.equal(batRes.status, 0);
	assert.equal(batRes.stdout.trim(), 'Hello vibeOS');
});

test('wine, winepath, winecfg, calc, winver, regedit, notepad, and explorer commands work end-to-end', async () => {
	const pe64 = buildSyntheticPe({
		pe32Plus: true,
		machine: PeMachine.AMD64,
		subsystem: PeSubsystem.WINDOWS_CUI,
		dllName: 'kernel32.dll',
		fnNames: ['ExitProcess', 'WriteConsoleW'],
	});
	const fs = createMemoryFs({
		'/home/user/.wine/drive_c/Temp/demo.exe': pe64,
	});
	const launched = [];
	const mockApps = {
		launch: async (name, args) => {
			launched.push({ name, args });
			return true;
		},
		open: () => false,
	};
	const run = createCommandRunner(fs, { apps: mockApps });

	const ver = await run('wine', ['--version']);
	assert.equal(ver.status, 0);
	assert.match(ver.stdout, /wine-10\.0/);

	const wpUnix = await run('winepath', ['-u', 'C:\\Windows\\System32\\notepad.exe']);
	assert.equal(wpUnix.status, 0);
	assert.equal(wpUnix.stdout.trim(), '/home/user/.wine/drive_c/Windows/System32/notepad.exe');

	const wpWin = await run('winepath', ['-w', '/etc/hosts']);
	assert.equal(wpWin.status, 0);
	assert.equal(wpWin.stdout.trim(), 'Z:\\etc\\hosts');

	const inspect = await run('wine', ['--inspect', 'C:\\Temp\\demo.exe']);
	assert.equal(inspect.status, 0);
	assert.match(inspect.stdout, /PE32\+ \(64-bit\) Executable/);
	assert.match(inspect.stdout, /2\/2 imported symbols recognized/);

	const execPe = await run('wine', ['C:\\Temp\\demo.exe']);
	assert.equal(execPe.status, 126);
	assert.match(execPe.stderr, /STATUS_NOT_IMPLEMENTED/);

	const calcRes = await run('calc', ['(10 + 5) * 3']);
	assert.equal(calcRes.status, 0);
	assert.equal(calcRes.stdout.trim(), '45');

	const winverRes = await run('winver.exe', []);
	assert.equal(winverRes.status, 0);
	assert.deepEqual(launched[0], { name: 'wine-winver', args: [] });

	const notepadRes = await run('notepad', ['C:\\Temp\\notes.txt']);
	assert.equal(notepadRes.status, 0);
	assert.deepEqual(launched[1], { name: 'wine-notepad', args: ['/home/user/.wine/drive_c/Temp/notes.txt'] });

	const explorerRes = await run('explorer.exe', ['C:\\Windows']);
	assert.equal(explorerRes.status, 0);
	assert.deepEqual(launched[2], { name: 'thunar', args: ['/home/user/.wine/drive_c/Windows'] });

	const cfgSet = await run('winecfg', ['-v', 'win7']);
	assert.equal(cfgSet.status, 0);
	assert.match(cfgSet.stdout, /Windows 7 Ultimate/);

	const regQuery = await run('regedit', ['query', 'HKCU\\Software\\Wine', 'Version']);
	assert.equal(regQuery.status, 0);
	assert.match(regQuery.stdout, /win7/);

	const win32 = new Win32Subsystem(new NtKernel(fs));
	assert.equal(win32.hasExport('kernel32.dll', 'CreateFileW'), true);
	assert.equal(win32.hasExport('ntdll.dll', 'NtCreateFile'), true);
});
