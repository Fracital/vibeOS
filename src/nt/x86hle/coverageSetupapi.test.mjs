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
const S = await import('./coverageSetupapi.ts');
const { InfFile } = await import('./setupapiInf.ts');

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

const SA = 'setupapi.dll';
const INVALID = 0xffff_ffff;

function guid(mem, text) {
	const p = mem.heapAlloc(16, true);
	const h = text.replace(/[{}-]/g, '');
	mem.writeU32(p, parseInt(h.slice(0, 8), 16) >>> 0);
	mem.writeU16(p + 4, parseInt(h.slice(8, 12), 16));
	mem.writeU16(p + 6, parseInt(h.slice(12, 16), 16));
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(h.slice(16 + i * 2, 18 + i * 2), 16));
	return p;
}

const TEST_INF = [
	'; sample driver INF',
	'[Version]',
	'Signature="$Windows NT$"',
	'Class=Media',
	'ClassGUID={4D36E96C-E325-11CE-BFC1-08002BE10318}',
	'Provider=%Prov%',
	'DriverVer=07/01/2001,5.1.2600.0',
	'',
	'[Manufacturer]',
	'%Mfg%=Models',
	'',
	'[Models]',
	'%Dev.Desc% = Dev_Install, ROOT\\VIBESND, *PNPB003',
	'',
	'[Dev_Install.NT]',
	'AddReg = Dev_AddReg',
	'CopyFiles = Dev_Copy',
	'',
	'[Dev_AddReg]',
	'HKLM,"Software\\Vibe Test",Name,,"%Dev.Desc%"',
	'HKLM,"Software\\Vibe Test",Count,0x10001,42',
	'',
	'[Dev_Copy]',
	'vibesnd.sys',
	'',
	'[DestinationDirs]',
	'Dev_Copy = 12',
	'',
	'[Numbers]',
	'Small = 7',
	'Hex = 0x1F, "quoted, text", tail ; comment',
	'Small = 9',
	'Long = first, \\',
	'  second',
	'',
	'[Strings]',
	'Prov="Vibe Labs"',
	'Mfg="Vibe"',
	'Dev.Desc="Vibe ""Wave"" Device"',
	'',
].join('\r\n');

test('setupapi coverage: INF parser keys, quotes, continuations and strings', () => {
	const inf = new InfFile('C:\\x.inf', TEST_INF);
	const nums = inf.section('numbers');
	assert.equal(nums.lines.length, 4);
	assert.deepEqual(nums.lines[1], { key: 'Hex', fields: ['0x1F', 'quoted, text', 'tail'] });
	assert.deepEqual(nums.lines[3].fields, ['first', 'second']);
	assert.equal(inf.field(inf.section('Models').lines[0], 0), 'Vibe "Wave" Device');
	assert.equal(inf.versionValue('Provider'), 'Vibe Labs');
	assert.equal(inf.style, 2);
	assert.equal(inf.field(inf.section('Dev_Copy').lines[0], 0), 'vibesnd.sys');
	assert.equal(S.parseInfInt('0x1F'), 31);
	assert.equal(S.parseInfInt('abc'), null);
	assert.equal(
		S.actualSectionName((n) => n === 'Dev_Install.NT', 'Dev_Install'),
		'Dev_Install.NT'
	);
	assert.deepEqual(S.parseDriverVer('07/01/2001,5.1.2600.0').version, (5n << 48n) | (1n << 32n) | (2600n << 16n));
});

async function withInf() {
	const t = await createSubsystem();
	const { kernel } = t;
	await kernel.fs.writeFileBytes(
		kernel.objectManager.windowsToPosix('C:\\Windows\\inf\\vibetest.inf'),
		new TextEncoder().encode(TEST_INF)
	);
	return t;
}

test('setupapi coverage: INF lookups through INFCONTEXT', async () => {
	const { call, mem, strW } = await withInf();
	const err = mem.heapAlloc(4, true);
	const h = (await call(SA, 'SetupOpenInfFileW', [strW('vibetest.inf'), 0, 2, err])).eax;
	assert.notEqual(h, INVALID);
	const ctx = mem.heapAlloc(16, true);
	assert.equal((await call(SA, 'SetupFindFirstLineW', [h, strW('Numbers'), strW('small'), ctx])).eax, 1);
	assert.equal(mem.readU32(ctx), h);
	const n = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'SetupGetIntField', [ctx, 1, n])).eax, 1);
	assert.equal(mem.readU32(n), 7);
	const next = mem.heapAlloc(16, true);
	assert.equal((await call(SA, 'SetupFindNextMatchLineW', [ctx, strW('Small'), next])).eax, 1);
	await call(SA, 'SetupGetIntField', [next, 1, n]);
	assert.equal(mem.readU32(n), 9);
	assert.equal((await call(SA, 'SetupFindNextMatchLineW', [next, strW('Small'), next])).eax, 0);
	assert.equal(mem.getLastError(), 0xe000_0102);
	assert.equal((await call(SA, 'SetupGetLineCountW', [h, strW('numbers')])).eax, 4);
	assert.equal((await call(SA, 'SetupGetLineCountW', [h, strW('nope')])).eax, INVALID);
	assert.equal((await call(SA, 'SetupGetLineByIndexW', [h, strW('Numbers'), 1, ctx])).eax, 1);
	assert.equal((await call(SA, 'SetupGetFieldCount', [ctx])).eax, 3);
	const buf = mem.heapAlloc(256, true);
	const req = mem.heapAlloc(4, true);
	const r = await call(SA, 'SetupGetStringFieldW', [ctx, 2, buf, 100, req]);
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 1);
	assert.equal(mem.readWString(buf), 'quoted, text');
	assert.equal(mem.readU32(req), 13);
	assert.equal((await call(SA, 'SetupGetStringFieldW', [ctx, 2, buf, 5, req])).eax, 0);
	assert.equal(mem.getLastError(), 122);
	assert.equal((await call(SA, 'SetupGetLineTextW', [0, h, strW('Strings'), strW('Prov'), buf, 100, req])).eax, 1);
	assert.equal(mem.readWString(buf), 'Vibe Labs');
	await call(SA, 'SetupGetLineByIndexW', [h, strW('Models'), 0, ctx]);
	assert.equal(mem.readWString((await call(SA, 'pSetupGetField', [ctx, 0])).eax), 'Vibe "Wave" Device');
	assert.equal((await call(SA, 'SetupFindFirstLineW', [h, strW('Missing'), 0, ctx])).eax, 0);
	assert.equal(mem.getLastError(), 0xe000_0101);

	// version information
	const need = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'SetupGetInfInformationW', [h, 1, 0, 0, need])).eax, 1);
	const info = mem.heapAlloc(mem.readU32(need), true);
	assert.equal((await call(SA, 'SetupGetInfInformationW', [h, 1, info, mem.readU32(need), need])).eax, 1);
	assert.equal(mem.readU32(info + 4), 1);
	assert.equal(
		(await call(SA, 'SetupQueryInfVersionInformationW', [info, 0, strW('provider'), buf, 100, req])).eax,
		1
	);
	assert.equal(mem.readWString(buf), 'Vibe Labs');
	const ext = mem.heapAlloc(4, true);
	assert.equal(
		(await call(SA, 'SetupDiGetActualSectionToInstallW', [h, strW('Dev_Install'), buf, 100, req, ext])).eax,
		1
	);
	assert.equal(mem.readWString(buf), 'Dev_Install.NT');
	assert.equal(mem.readU32(ext), buf + 'Dev_Install'.length * 2);
	await call(SA, 'SetupCloseInfFile', [h]);

	assert.equal((await call(SA, 'SetupOpenInfFileW', [strW('nosuch.inf'), 0, 2, err])).eax, INVALID);
	assert.equal(mem.getLastError(), 2);
	assert.equal((await call(SA, 'SetupOpenInfFileW', [strW('vibetest.inf'), strW('Net'), 2, err])).eax, INVALID);
	assert.equal(mem.getLastError(), 0xe000_0201);
});

test('setupapi coverage: device information sets, classes and properties', async () => {
	const { call, mem, strW } = await createSubsystem();
	const display = guid(mem, '{4D36E968-E325-11CE-BFC1-08002BE10318}');
	const buf = mem.heapAlloc(512, true);
	const req = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'SetupDiClassNameFromGuidW', [display, buf, 64, req])).eax, 1);
	assert.equal(mem.readWString(buf), 'Display');
	assert.equal((await call(SA, 'SetupDiGetClassDescriptionW', [display, buf, 64, req])).eax, 1);
	assert.equal(mem.readWString(buf), 'Display adapters');
	const list = mem.heapAlloc(64, true);
	assert.equal((await call(SA, 'SetupDiClassGuidsFromNameW', [strW('hidclass'), list, 4, req])).eax, 1);
	assert.equal(mem.readU32(req), 1);
	assert.equal(mem.readU32(list), 0x745a17a0);

	const set = (await call(SA, 'SetupDiGetClassDevsExW', [display, 0, 0, 2, 0, 0, 0])).eax;
	assert.notEqual(set, INVALID);
	const dev = mem.heapAlloc(28, true);
	mem.writeU32(dev, 28);
	assert.equal((await call(SA, 'SetupDiEnumDeviceInfo', [set, 0, dev])).eax, 0);
	assert.equal(mem.getLastError(), 259);
	const cls = mem.heapAlloc(16, true);
	assert.equal((await call(SA, 'SetupDiGetDeviceInfoListClass', [set, cls])).eax, 1);
	assert.equal(mem.readU32(cls), 0x4d36e968);

	assert.equal(
		(await call(SA, 'SetupDiCreateDeviceInfoW', [set, strW('VibeDisp'), display, strW('Vibe Display'), 0, 1, dev]))
			.eax,
		1
	);
	assert.equal((await call(SA, 'SetupDiGetDeviceInstanceIdW', [set, dev, buf, 200, req])).eax, 1);
	assert.equal(mem.readWString(buf), 'ROOT\\VIBEDISP\\0000');
	assert.equal((await call(SA, 'SetupDiEnumDeviceInfo', [set, 0, dev])).eax, 1);

	// install parameters round-trip
	const prm = mem.heapAlloc(556, true);
	mem.writeU32(prm, 556);
	assert.equal((await call(SA, 'SetupDiGetDeviceInstallParamsW', [set, dev, prm])).eax, 1);
	mem.writeU32(prm + 4, 0x1_0000);
	mem.writeWString(prm + 36, 'C:\\drv\\x.inf', 260);
	assert.equal((await call(SA, 'SetupDiSetDeviceInstallParamsW', [set, dev, prm])).eax, 1);
	mem.zero(prm + 4, 552);
	await call(SA, 'SetupDiGetDeviceInstallParamsW', [set, dev, prm]);
	assert.equal(mem.readU32(prm + 4), 0x1_0000);
	assert.equal(mem.readWString(prm + 36), 'C:\\drv\\x.inf');
	mem.writeU32(prm, 100);
	assert.equal((await call(SA, 'SetupDiGetDeviceInstallParamsW', [set, dev, prm])).eax, 0);
	assert.equal(mem.getLastError(), 1784);

	// registry properties
	const type = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'SetupDiGetDeviceRegistryPropertyW', [set, dev, 0, type, buf, 200, req])).eax, 1);
	assert.equal(mem.readWString(buf), 'Vibe Display');
	const hw = strW('ROOT\\VIBEDISP\0\0');
	assert.equal((await call(SA, 'SetupDiSetDeviceRegistryPropertyW', [set, dev, 1, hw, 32])).eax, 1);
	assert.equal((await call(SA, 'SetupDiGetDeviceRegistryPropertyA', [set, dev, 1, type, buf, 200, req])).eax, 1);
	assert.equal(mem.readU32(type), 7);
	assert.equal(mem.readCString(buf), 'ROOT\\VIBEDISP');
	assert.equal((await call(SA, 'SetupDiGetDeviceRegistryPropertyW', [set, dev, 8, type, buf, 200, req])).eax, 1);
	assert.equal(mem.readWString(buf), '{4D36E968-E325-11CE-BFC1-08002BE10318}');
	assert.equal((await call(SA, 'SetupDiGetDeviceRegistryPropertyW', [set, dev, 0xc, type, buf, 200, req])).eax, 0);
	assert.equal(mem.getLastError(), 13);

	// class install parameters
	const cip = mem.heapAlloc(16, true);
	mem.writeU32(cip, 8);
	mem.writeU32(cip + 4, 0x12);
	mem.writeU32(cip + 8, 1);
	assert.equal((await call(SA, 'SetupDiSetClassInstallParamsW', [set, dev, cip, 16])).eax, 1);
	const back = mem.heapAlloc(16, true);
	mem.writeU32(back, 8);
	assert.equal((await call(SA, 'SetupDiGetClassInstallParamsW', [set, dev, back, 16, req])).eax, 1);
	assert.equal(mem.readU32(back + 8), 1);

	const hk = (await call(SA, 'SetupDiOpenClassRegKey', [display, 0x2_0019])).eax;
	assert.notEqual(hk, INVALID);
	assert.equal((await call(SA, 'SetupDiDestroyDeviceInfoList', [set])).eax, 1);
});

test('setupapi coverage: configuration manager root devnode and registered children', async () => {
	const { call, mem, strW } = await createSubsystem();
	const dn = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'CM_Locate_DevNodeW', [dn, 0, 0])).eax, 0);
	assert.equal(mem.readU32(dn), 1);
	const buf = mem.heapAlloc(256, true);
	assert.equal((await call(SA, 'CM_Get_Device_IDW', [1, buf, 100, 0])).eax, 0);
	assert.equal(mem.readWString(buf), 'HTREE\\ROOT\\0');
	assert.equal((await call(SA, 'CM_Get_Parent', [dn, 1, 0])).eax, 0xd);
	const len = mem.heapAlloc(4, true);
	assert.equal((await call('cfgmgr32.dll', 'CM_Get_Device_ID_List_SizeW', [len, strW('PCI'), 1])).eax, 0);
	assert.equal(mem.readU32(len), 1);
	assert.equal((await call(SA, 'CMP_WaitNoPendingInstallEvents', [0xffff_ffff])).eax, 0);
	const status = mem.heapAlloc(8, true);
	assert.equal((await call(SA, 'CM_Get_DevNode_Status', [status, status + 4, 1, 0])).eax, 0);
	assert.equal(mem.readU32(status + 4), 0);

	// a device registered through SetupDi becomes a child of the root
	const media = guid(mem, '{4D36E96C-E325-11CE-BFC1-08002BE10318}');
	const set = (await call(SA, 'SetupDiCreateDeviceInfoListExW', [media, 0, 0, 0])).eax;
	const dev = mem.heapAlloc(28, true);
	mem.writeU32(dev, 28);
	assert.equal(
		(await call(SA, 'SetupDiCreateDeviceInfoW', [set, strW('ROOT\\MEDIA\\0007'), media, 0, 0, 0, dev])).eax,
		1
	);
	assert.equal((await call(SA, 'SetupDiRegisterDeviceInfo', [set, dev, 0, 0, 0, 0])).eax, 1);
	const devInst = mem.readU32(dev + 20);
	assert.equal((await call(SA, 'CM_Locate_DevNodeW', [dn, strW('root\\media\\0007'), 0])).eax, 0);
	assert.equal(mem.readU32(dn), devInst);
	assert.equal((await call(SA, 'CM_Get_Child', [dn, 1, 0])).eax, 0);
	assert.equal(mem.readU32(dn), devInst);
	assert.equal((await call('cfgmgr32.dll', 'CM_Get_Device_ID_List_SizeW', [len, strW('ROOT'), 1])).eax, 0);
	assert.equal(mem.readU32(len), 'ROOT\\MEDIA\\0007'.length + 2);
	assert.equal((await call(SA, 'CM_Get_DevNode_Status', [status, status + 4, devInst, 0])).eax, 0);
	assert.equal(mem.readU32(status + 4), 28);
	assert.equal((await call(SA, 'SetupDiRemoveDevice', [set, dev])).eax, 1);
	assert.equal((await call(SA, 'CM_Locate_DevNodeW', [dn, strW('ROOT\\MEDIA\\0007'), 0])).eax, 0xd);
});

test('setupapi coverage: file queues and install sections write files and registry values', async () => {
	const { call, mem, strW, kernel } = await withInf();
	const posix = (p) => kernel.objectManager.windowsToPosix(p);
	await kernel.fs.writeFileBytes(posix('C:\\src\\a.txt'), new Uint8Array([1, 2, 3]));
	const q = (await call(SA, 'SetupOpenFileQueue')).eax;
	assert.ok(q !== 0);
	assert.equal(
		(
			await call(SA, 'SetupQueueCopyW', [
				q,
				strW('C:\\src'),
				0,
				strW('a.txt'),
				0,
				0,
				strW('C:\\dst\\sub'),
				strW('b.txt'),
				0,
			])
		).eax,
		1
	);
	const r = await call(SA, 'SetupCommitFileQueueW', [0, q, 0, 0]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 1);
	assert.deepEqual([...(await kernel.fs.readFileBytes(posix('C:\\dst\\sub\\b.txt')))], [1, 2, 3]);
	assert.equal((await call(SA, 'SetupCloseFileQueue', [q])).eax, 1);

	// the INF install section copies vibesnd.sys to %windir%\System32\drivers and writes AddReg values
	await kernel.fs.writeFileBytes(posix('C:\\Windows\\inf\\vibesnd.sys'), new Uint8Array([9]));
	const err = mem.heapAlloc(4, true);
	const h = (await call(SA, 'SetupOpenInfFileW', [strW('vibetest.inf'), 0, 2, err])).eax;
	const inst = await call(SA, 'SetupInstallFromInfSectionW', [
		0,
		h,
		strW('Dev_Install.NT'),
		0x14,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
	]);
	assert.equal(inst.popped, 44);
	assert.equal(inst.eax, 1);
	assert.deepEqual([...(await kernel.fs.readFileBytes(posix('C:\\Windows\\System32\\drivers\\vibesnd.sys')))], [9]);
	const hk = mem.heapAlloc(4, true);
	assert.equal(
		(await call('advapi32.dll', 'RegOpenKeyExW', [0x8000_0002, strW('Software\\Vibe Test'), 0, 0x2_0019, hk])).eax,
		0
	);
	const data = mem.heapAlloc(128, true);
	const cb = mem.heapAlloc(4, true);
	mem.writeU32(cb, 128);
	assert.equal(
		(await call('advapi32.dll', 'RegQueryValueExW', [mem.readU32(hk), strW('Name'), 0, 0, data, cb])).eax,
		0
	);
	assert.equal(mem.readWString(data), 'Vibe "Wave" Device');
	mem.writeU32(cb, 128);
	assert.equal(
		(await call('advapi32.dll', 'RegQueryValueExW', [mem.readU32(hk), strW('Count'), 0, 0, data, cb])).eax,
		0
	);
	assert.equal(mem.readU32(data), 42);
	await call(SA, 'SetupCloseInfFile', [h]);
});

test('setupapi coverage: compatible driver lists from an INF', async () => {
	const { call, mem, strW } = await withInf();
	const media = guid(mem, '{4D36E96C-E325-11CE-BFC1-08002BE10318}');
	const set = (await call(SA, 'SetupDiCreateDeviceInfoListExW', [media, 0, 0, 0])).eax;
	const dev = mem.heapAlloc(28, true);
	mem.writeU32(dev, 28);
	await call(SA, 'SetupDiCreateDeviceInfoW', [set, strW('VibeSnd'), media, 0, 0, 1, dev]);
	await call(SA, 'SetupDiSetDeviceRegistryPropertyW', [set, dev, 1, strW('ROOT\\VIBESND\0\0'), 30]);
	assert.equal((await call(SA, 'SetupDiBuildDriverInfoList', [set, dev, 2])).eax, 1);
	const drv = mem.heapAlloc(1564, true);
	mem.writeU32(drv, 1564);
	assert.equal((await call(SA, 'SetupDiEnumDriverInfoW', [set, dev, 2, 0, drv])).eax, 1);
	assert.equal(mem.readWString(drv + 12), 'Vibe "Wave" Device');
	assert.equal(mem.readWString(drv + 12 + 512), 'Vibe');
	assert.equal(mem.readWString(drv + 12 + 1024), 'Vibe Labs');
	assert.equal((await call(SA, 'SetupDiEnumDriverInfoW', [set, dev, 2, 1, drv])).eax, 0);
	assert.equal(mem.getLastError(), 259);
	assert.equal((await call(SA, 'SetupDiGetSelectedDriverW', [set, dev, drv])).eax, 0);
	assert.equal(mem.getLastError(), 0xe000_0203);
	assert.equal((await call(SA, 'SetupDiCallClassInstaller', [0x17, set, dev])).eax, 1);
	assert.equal((await call(SA, 'SetupDiGetSelectedDriverW', [set, dev, drv])).eax, 1);
	const detail = mem.heapAlloc(4096, true);
	mem.writeU32(detail, 1570);
	const req = mem.heapAlloc(4, true);
	assert.equal((await call(SA, 'SetupDiGetDriverInfoDetailW', [set, dev, drv, detail, 4096, req])).eax, 1);
	assert.equal(mem.readWString(detail + 24), 'Dev_Install');
	assert.equal(mem.readWString(detail + 1568), 'ROOT\\VIBESND');
	assert.equal(mem.readWString(detail + 1568 + mem.readU32(detail + 12) * 2), '*PNPB003');
});
