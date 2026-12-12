import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

async function createSubsystem() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, strW };
}


const W = 'winmm.dll';
const K = 'kernel32.dll';
const MCI_ALL = 0xffff_ffff;

function strA(mem, s) {
	const p = mem.heapAlloc(s.length + 1, true);
	mem.writeCString(p, s, s.length + 1);
	return p;
}

test('MCI: the installed devices of the era, opened by type, with capabilities and product names', async () => {
	const { call, mem, win32, kernel } = await createSubsystem();
	win32.compatProfile = 'winnt4';
	const buf = mem.heapAlloc(256, true);
	const sys = mem.heapAlloc(32, true);
	mem.writeU32(sys + 4, buf);
	mem.writeU32(sys + 8, 128);
	mem.writeU32(sys + 16, MCI_ALL);
	assert.equal((await call(W, 'mciSendCommandA', [MCI_ALL, 0x810, 0x100, sys])).eax, 0); // MCI_SYSINFO_QUANTITY
	const count = mem.readU32(buf);

	assert.equal(count, 4);
	const names = [];
	for (let i = 1; i <= count; i++) {
		mem.writeU32(sys + 12, i);
		assert.equal((await call(W, 'mciSendCommandA', [MCI_ALL, 0x810, 0x400, sys])).eax, 0); // MCI_SYSINFO_NAME
		names.push(mem.readCString(buf, 64));
	}
	assert.deepEqual(names, ['AVIVideo', 'CDAudio', 'Sequencer', 'WaveAudio']);

	const open = mem.heapAlloc(20, true);
	mem.writeU32(open + 8, strA(mem, 'waveaudio'));
	assert.equal((await call(W, 'mciSendCommandA', [0, 0x803, 0x2000, open])).eax, 0); // MCI_OPEN_TYPE
	const id = mem.readU32(open + 4);
	assert.ok(id > 0);
	const caps = mem.heapAlloc(12, true);
	mem.writeU32(caps + 8, 8); // MCI_GETDEVCAPS_CAN_PLAY
	assert.equal((await call(W, 'mciSendCommandA', [id, 0x80b, 0x100, caps])).eax, 0);
	assert.equal(mem.readU32(caps + 4), 1);
	mem.writeU32(caps + 8, 4); // MCI_GETDEVCAPS_DEVICE_TYPE
	await call(W, 'mciSendCommandA', [id, 0x80b, 0x100, caps]);
	assert.equal(mem.readU32(caps + 4), 522); // MCI_DEVTYPE_WAVEFORM_AUDIO
	const info = mem.heapAlloc(12, true);
	mem.writeU32(info + 4, buf);
	mem.writeU32(info + 8, 64);
	assert.equal((await call(W, 'mciSendCommandA', [id, 0x80a, 0x100, info])).eax, 0); // MCI_INFO_PRODUCT
	assert.equal(mem.readCString(buf, 64), 'Sound');
	const set = mem.heapAlloc(12, true);
	mem.writeU32(set + 4, 3); // MCI_FORMAT_FRAMES
	assert.equal((await call(W, 'mciSendCommandA', [id, 0x80d, 0x400, set])).eax, 256 + 37); // MCIERR_BAD_TIME_FORMAT
	assert.equal((await call(W, 'mciSendCommandA', [id, 0x804, 0, 0])).eax, 0); // MCI_CLOSE
	assert.equal((await call(W, 'mciSendCommandA', [id, 0x804, 0, 0])).eax, 257); // MCIERR_INVALID_DEVICE_ID
	mem.writeU32(open + 8, strA(mem, 'videodisc'));
	assert.equal((await call(W, 'mciSendCommandA', [0, 0x803, 0x2000, open])).eax, 256 + 50); // MCIERR_DEVICE_NOT_INSTALLED
});

test('profile: ini files are read from the Windows directory, listed, written back, and NT maps sections to the registry', async () => {
	const { call, mem, kernel, win32 } = await createSubsystem();
	win32.compatProfile = 'winnt4';
	const posix = kernel.objectManager.windowsToPosix('C:\\Windows\\SYSTEM.INI');
	await kernel.fs.writeFileBytes(posix, new TextEncoder().encode('[boot]\r\nshell=progman.exe\r\n[386Enh]\r\nwoafont="dosapp.fon"\r\n'));
	const buf = mem.heapAlloc(256, true);
	const file = strA(mem, 'system.ini');
	let r = await call(K, 'GetPrivateProfileStringA', [strA(mem, 'BOOT'), strA(mem, 'Shell'), strA(mem, ''), buf, 256, file]);
	assert.equal(mem.readCString(buf, 64), 'progman.exe');
	assert.equal(r.eax, 11);
	await call(K, 'GetPrivateProfileStringA', [strA(mem, '386enh'), strA(mem, 'woafont'), 0, buf, 256, file]);
	assert.equal(mem.readCString(buf, 64), 'dosapp.fon', 'quotes are removed');
	r = await call(K, 'GetPrivateProfileStringA', [0, 0, 0, buf, 256, file]);
	assert.equal(r.eax, 'boot\x00386Enh\x00'.length);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, r.eax + 1)), 'boot\x00386Enh\x00\x00');
	r = await call(K, 'GetPrivateProfileStringA', [strA(mem, 'boot'), strA(mem, 'missing'), strA(mem, 'dflt  '), buf, 4, file]);
	assert.equal(r.eax, 3, 'a cut value returns nSize - 1');
	assert.equal(mem.readCString(buf, 8), 'dfl');

	assert.equal((await call(K, 'WritePrivateProfileStringA', [strA(mem, 'boot'), strA(mem, 'SCRNSAVE.EXE'), strA(mem, 'ssmyst.scr'), file])).eax, 1);
	const text = new TextDecoder().decode(await kernel.fs.readFileBytes(posix));
	assert.match(text, /\[boot\]\r\nshell=progman\.exe\r\nSCRNSAVE\.EXE=ssmyst\.scr/);
	assert.equal((await call(K, 'GetPrivateProfileIntA', [strA(mem, 'x'), strA(mem, 'y'), 42, file])).eax, 42);

	const reg = kernel.registry;
	reg.createKey('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\IniFileMapping\\system.ini');
	reg.setValue('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\IniFileMapping\\system.ini', 'MCI32', { type: 1, data: 'SYS:Microsoft\\Windows NT\\CurrentVersion\\MCI32' });
	reg.createKey('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\MCI32');
	reg.setValue('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\MCI32', 'WaveAudio', { type: 1, data: 'mciwave.dll' });
	reg.setValue('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\MCI32', 'CDAudio', { type: 1, data: 'mcicda.dll' });
	r = await call(K, 'GetPrivateProfileStringA', [strA(mem, 'MCI32'), 0, strA(mem, ''), buf, 256, file]);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, r.eax)), 'CDAudio\0WaveAudio\0');
	await call(K, 'GetPrivateProfileStringA', [strA(mem, 'mci32'), strA(mem, 'cdaudio'), 0, buf, 256, file]);
	assert.equal(mem.readCString(buf, 64), 'mcicda.dll');
});
