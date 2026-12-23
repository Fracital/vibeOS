import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { tryDispatchExplorerDll, resetExplorerDllState } = await import('./explorerDlls.ts');
const { tryDispatchBulkApiCompat, resetBulkApiCompatState } = await import('./bulkApiCompat.ts');
const { ModernWin32DllPack } = await import('./modernWin32Dlls.ts');
const { CANONICAL_LOCAL_APPDATA, resolveCanonicalLocalAppData } = await import('./knownFolders.ts');

function createMemFs() {
	const dirs = new Set(['/']);
	const files = new Map();
	const norm = (p) => ('/' + String(p || '').replace(/\\/g, '/')).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
	return {
		async exists(p) {
			const k = norm(p);
			return files.has(k) || dirs.has(k);
		},
		async mkdir(p) {
			let cur = '';
			for (const part of norm(p).split('/').filter(Boolean)) {
				cur += '/' + part;
				dirs.add(cur);
			}
		},
		async stat(p) {
			const k = norm(p);
			if (files.has(k)) return { isDirectory: false, size: files.get(k).byteLength };
			if (dirs.has(k)) return { isDirectory: true, size: 0 };
			throw Object.assign(new Error(`ENOENT ${k}`), { code: 'ENOENT' });
		},
		async readdir(p) {
			const k = norm(p);
			const pref = k === '/' ? '/' : `${k}/`;
			const out = new Set();
			for (const d of dirs) if (d.startsWith(pref)) out.add(d.slice(pref.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(pref)) out.add(f.slice(pref.length).split('/')[0]);
			return [...out];
		},
		async readFileBytes(p) {
			const k = norm(p);
			const b = files.get(k);
			if (!b) throw Object.assign(new Error(`ENOENT ${k}`), { code: 'ENOENT' });
			return b;
		},
		async readFile(p) {
			return new TextDecoder().decode(await this.readFileBytes(p));
		},
		async writeFileBytes(p, b) {
			const k = norm(p);
			const i = k.lastIndexOf('/');
			if (i > 0) await this.mkdir(k.slice(0, i));
			files.set(k, b instanceof Uint8Array ? b : new Uint8Array(b));
		},
		async writeFile(p, s) {
			await this.writeFileBytes(p, new TextEncoder().encode(String(s)));
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async rmdir(p) {
			dirs.delete(norm(p));
		},
	};
}

function makeStackHelper(mem, cpu) {
	const stackBase = mem.virtualAlloc(0x0040_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;
	const readArg = (c, idx) => mem.readU32((c.esp + 4 + idx * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const ra = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = ra;
	};
	const setupCall = (args) => {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		cpu.eax = 0xdead_beef;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
	};
	return { readArg, returnStdcall, setupCall };
}

test('canonical LOCALAPPDATA matches across explorerDlls, modernWin32Dlls, bulkApiCompat, and guest Roblox path', () => {
	resetExplorerDllState();
	resetBulkApiCompatState();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const { readArg, returnStdcall, setupCall } = makeStackHelper(mem, cpu);

	const expected = CANONICAL_LOCAL_APPDATA;
	assert.equal(expected, 'C:\\Users\\user\\AppData\\Local');
	assert.equal(`${expected}\\Roblox`, 'C:\\Users\\user\\AppData\\Local\\Roblox');
	assert.equal(resolveCanonicalLocalAppData(), expected);

	// 1. shell32!SHGetKnownFolderPath (explorerDlls.ts)
	const ppszPath = mem.heapAlloc(4, true);
	setupCall([0, 0, 0, ppszPath]);
	assert.equal(tryDispatchExplorerDll('shell32.dll', 'SHGetKnownFolderPath', cpu, mem, readArg, returnStdcall), true);
	assert.equal(cpu.eax >>> 0, 0);
	const knownFolderPath = mem.readWString(mem.readU32(ppszPath), 260);
	assert.equal(knownFolderPath, expected, 'SHGetKnownFolderPath must match CANONICAL_LOCAL_APPDATA');

	// 2. userenv!CreateEnvironmentBlock LOCALAPPDATA (modernWin32Dlls.ts)
	const pack = new ModernWin32DllPack();
	const envPtrOut = mem.heapAlloc(4, true);
	setupCall([envPtrOut, 0, 0]);
	assert.equal(pack.dispatch(cpu, 'userenv.dll', 'CreateEnvironmentBlock'), true);
	assert.equal(cpu.eax >>> 0, 1);
	let cursor = mem.readU32(envPtrOut);
	let envLocalAppData = null;
	while (cursor !== 0) {
		const entry = mem.readWString(cursor, 512);
		if (!entry) break;
		if (entry.startsWith('LOCALAPPDATA=')) {
			envLocalAppData = entry.slice('LOCALAPPDATA='.length);
			break;
		}
		cursor += (entry.length + 1) * 2;
	}
	assert.equal(envLocalAppData, expected, 'CreateEnvironmentBlock LOCALAPPDATA must match CANONICAL_LOCAL_APPDATA');

	// 3. kernel32!ExpandEnvironmentStringsW("%LOCALAPPDATA%") (bulkApiCompat.ts)
	const srcPtr = mem.heapAlloc(64, true);
	const dstPtr = mem.heapAlloc(520, true);
	mem.writeWString(srcPtr, '%LOCALAPPDATA%');
	setupCall([srcPtr, dstPtr, 260]);
	assert.equal(tryDispatchBulkApiCompat(cpu, mem, 'kernel32.dll', 'ExpandEnvironmentStringsW'), true);
	const expanded = mem.readWString(dstPtr, 260);
	assert.equal(expanded, expected, 'ExpandEnvironmentStringsW(%LOCALAPPDATA%) must match CANONICAL_LOCAL_APPDATA');
});

test('win32Hle SHGetFolderPathW(0x001c), SHGetFolderLocation(0x001c), and guest LOCALAPPDATA env match canonical path', async () => {
	const kernel = new NtKernel(createMemFs());
	await kernel.init();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports);
	const { setupCall } = makeStackHelper(mem, cpu);

	const expected = CANONICAL_LOCAL_APPDATA;

	// Guest env LOCALAPPDATA
	const guestEnvLocal = win32.env.get('LOCALAPPDATA');

	// SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA=0x001c, NULL, 0, outBuf)
	const shGetFolderPathThunk = imports.register('shell32.dll', 'SHGetFolderPathW').thunkAddr;
	const outBuf = mem.heapAlloc(520, true);
	setupCall([0, 0x001c, 0, 0, outBuf]);
	await win32.dispatch(cpu, shGetFolderPathThunk);
	assert.equal(cpu.eax >>> 0, 0);
	const folderPathW = mem.readWString(outBuf, 260);

	// SHGetFolderLocation(NULL, CSIDL_LOCAL_APPDATA=0x001c, NULL, 0, &pidl) + SHGetPathFromIDListW
	const shGetFolderLocThunk = imports.register('shell32.dll', 'SHGetFolderLocation').thunkAddr;
	const shGetPathFromIdListThunk = imports.register('shell32.dll', 'SHGetPathFromIDListW').thunkAddr;
	const ppidl = mem.heapAlloc(4, true);
	setupCall([0, 0x001c, 0, 0, ppidl]);
	await win32.dispatch(cpu, shGetFolderLocThunk);
	assert.equal(cpu.eax >>> 0, 0);
	const pidl = mem.readU32(ppidl);
	const idListOut = mem.heapAlloc(520, true);
	setupCall([pidl, idListOut]);
	await win32.dispatch(cpu, shGetPathFromIdListThunk);
	const folderLocPath = mem.readWString(idListOut, 260);

	assert.deepEqual(
		{
			guestEnvLocal,
			shGetFolderPathW_0x001c: folderPathW,
			shGetFolderLocation_0x001c: folderLocPath,
		},
		{
			guestEnvLocal: expected,
			shGetFolderPathW_0x001c: expected,
			shGetFolderLocation_0x001c: expected,
		},
	);
});
