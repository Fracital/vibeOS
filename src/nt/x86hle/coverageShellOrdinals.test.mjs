import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { writeGuid, readGuid } = await import('./apiCoverageCore.ts');
const { isDomainLegalCookieDomain, variantTypeSize } = await import('./coverageMiscOrdinals.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) { const b = files.get(p); if (!b) throw enoent(p); return new TextDecoder().decode(b); },
		async writeFile(p, d) { files.set(p, new TextEncoder().encode(d)); },
		async readFileBytes(p) { const b = files.get(p); if (!b) throw enoent(p); return new Uint8Array(b); },
		async writeFileBytes(p, d) { files.set(p, new Uint8Array(d)); },
		async readdir() { return []; },
		async mkdir(p) { dirs.add(p); },
		async rm(p) { files.delete(p); },
		async exists(p) { return files.has(p) || dirs.has(p); },
		async stat(p) { if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 }; throw enoent(p); },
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
	console.log = console.warn = console.info = console.debug = () => {};
	async function callThunk(thunk, args) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		return { eax: cpu.eax >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	const call = (dll, fn, args = []) => callThunk(imports.register(dll, fn).thunkAddr, args);
	const comCall = async (obj, slot, args = []) => (await callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args])).eax;
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	return { mem, cpu, call, comCall, strW };
}

test('user32 ordinals of the Windows 7 to 8.1 shell', async () => {
	const { mem, call } = await createSubsystem();
	const r = await call('user32.dll', 'Ordinal#1554', [0x1234_5678, 0]);
	assert.equal(r.eax, 0);
	assert.equal(r.popped, 8);
	assert.equal((await call('kernel32.dll', 'GetLastError')).eax, 1400);
	assert.equal((await call('user32.dll', 'Ordinal#2000')).eax, 0);
	const rc = mem.heapAlloc(16, true);
	assert.equal((await call('user32.dll', 'Ordinal#2557', [rc, 2, 0])).popped, 12);
	const aw = mem.heapAlloc(4, true);
	mem.writeU32(aw, 77);
	assert.equal((await call('user32.dll', 'Ordinal#2521', [0xffff_ffff, aw])).eax, 1);
	assert.ok(mem.readU32(aw) <= 2, 'a PROCESS_DPI_AWARENESS value from shcore');
});

test('shell32 ordinals: interface probe, Darwin cache, task enumerator', async () => {
	const { mem, call, comCall, strW } = await createSubsystem();
	assert.equal((await call('shell32.dll', 'Ordinal#84', [0, 12])).eax, 1);
	const vtbl = mem.heapAlloc(12, true);
	const obj = mem.heapAlloc(4, true);
	mem.writeU32(obj, vtbl);
	mem.writeU32(vtbl + 8, 0x0040_1000);
	assert.equal((await call('shell32.dll', 'Ordinal#84', [obj, 12])).eax, 0);
	const out = mem.heapAlloc(4, true);
	assert.equal((await call('shell32.dll', 'Ordinal#719', [strW('{x}'), out])).eax, 0x8007_0002);
	assert.equal((await call('shell32.dll', 'Ordinal#732')).popped, 0);

	// two WVTASKITEMs with their canonical names
	const g1 = mem.heapAlloc(16, true);
	writeGuid(mem, g1, '{11111111-2222-3333-4444-555555555555}');
	const items = mem.heapAlloc(80, true);
	mem.writeU32(items, g1);
	mem.writeU32(items + 40, g1);
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call('shell32.dll', 'Ordinal#744', [0, items, 2, pp])).eax, 0);
	const en = mem.readU32(pp);
	const cmds = mem.heapAlloc(12, true);
	const fetched = mem.heapAlloc(4, true);
	assert.equal(await comCall(en, 3, [3, cmds, fetched]), 1, 'S_FALSE: only two');
	assert.equal(mem.readU32(fetched), 2);
	const cmd = mem.readU32(cmds);
	const guid = mem.heapAlloc(16, true);
	assert.equal(await comCall(cmd, 6, [guid]), 0);
	assert.equal(readGuid(mem, guid), '{11111111-2222-3333-4444-555555555555}');
	const st = mem.heapAlloc(4, true);
	mem.writeU32(st, 9);
	assert.equal(await comCall(cmd, 7, [0, 0, st]), 0);
	assert.equal(mem.readU32(st), 0, 'UIS_ENABLED without a get_State callback');
	assert.equal(await comCall(en, 5), 0, 'Reset');
	assert.equal(await comCall(en, 4, [5]), 1, 'Skip past the end');
	assert.equal(await comCall(en, 2), 0, 'Release');
});

test('wininet cookie domain rules', () => {
	assert.equal(isDomainLegalCookieDomain('yahoo.com', 'www.yahoo.com'), true);
	assert.equal(isDomainLegalCookieDomain('com', 'www.yahoo.com'), false);
	assert.equal(isDomainLegalCookieDomain('0.255.192', '255.0.255.192'), false);
	assert.equal(isDomainLegalCookieDomain('255.0.255.192', '255.0.255.192'), true);
	assert.equal(isDomainLegalCookieDomain('co.nz', 'www.example.co.nz'), false);
	assert.equal(isDomainLegalCookieDomain('example.co.nz', 'www.example.co.nz'), true);
	assert.equal(isDomainLegalCookieDomain('ab.tv', 'www.ab.tv'), true);
	assert.equal(isDomainLegalCookieDomain('ahoo.com', 'www.yahoo.com'), false, 'whole labels only');
});

test('VARIANT and SAFEARRAY wire marshaling round trips', async () => {
	const { mem, call, strW } = await createSubsystem();
	assert.equal(variantTypeSize(3), 4);
	const flags = mem.heapAlloc(4, true);
	const buf = mem.heapAlloc(0x400, true);
	// VT_I4
	const v = mem.heapAlloc(16, true);
	mem.writeU16(v, 3);
	mem.writeU32(v + 8, 0x1234_5678);
	const size = (await call('oleaut32.dll', 'Ordinal#287', [flags, 0, v])).eax;
	assert.equal(size, 24);
	const end = (await call('oleaut32.dll', 'Ordinal#288', [flags, buf, v])).eax;
	assert.equal(end - buf, 24);
	const v2 = mem.heapAlloc(16, true);
	assert.equal((await call('oleaut32.dll', 'Ordinal#289', [flags, buf, v2])).eax, end);
	assert.equal(mem.readU16(v2), 3);
	assert.equal(mem.readU32(v2 + 8), 0x1234_5678);
	// VT_BSTR
	const bstr = (await call('oleaut32.dll', 'SysAllocString', [strW('hello')])).eax;
	mem.writeU16(v, 8);
	mem.writeU32(v + 8, bstr);
	const bsize = (await call('oleaut32.dll', 'Ordinal#287', [flags, 0, v])).eax;
	const bend = (await call('oleaut32.dll', 'Ordinal#288', [flags, buf, v])).eax;
	assert.equal(bend - buf, bsize);
	await call('oleaut32.dll', 'Ordinal#289', [flags, buf, v2]);
	assert.equal(mem.readU16(v2), 8);
	assert.equal(mem.readWString(mem.readU32(v2 + 8), 16), 'hello');
	assert.equal((await call('oleaut32.dll', 'Ordinal#290', [flags, v2])).popped, 8);
	assert.equal(mem.readU16(v2), 0, 'freed variant is VT_EMPTY');
	// SAFEARRAY of 3 VT_I4
	const bounds = mem.heapAlloc(8, true);
	mem.writeU32(bounds, 3);
	const psa = (await call('oleaut32.dll', 'SafeArrayCreate', [3, 1, bounds])).eax;
	assert.notEqual(psa, 0);
	const data = mem.readU32(psa + 12);
	for (let i = 0; i < 3; i++) mem.writeU32(data + i * 4, 100 + i);
	const ppsa = mem.heapAlloc(4, true);
	mem.writeU32(ppsa, psa);
	const asize = (await call('oleaut32.dll', 'Ordinal#291', [flags, 0, ppsa])).eax;
	const aend = (await call('oleaut32.dll', 'Ordinal#292', [flags, buf, ppsa])).eax;
	assert.equal(aend - buf, asize);
	const ppsa2 = mem.heapAlloc(4, true);
	assert.equal((await call('oleaut32.dll', 'Ordinal#293', [flags, buf, ppsa2])).eax, aend);
	const psa2 = mem.readU32(ppsa2);
	assert.notEqual(psa2, 0);
	assert.equal(mem.readU32(psa2 + 16), 3);
	assert.equal(mem.readU32(mem.readU32(psa2 + 12) + 8), 102);
	await call('oleaut32.dll', 'Ordinal#294', [flags, ppsa2]);
});

test('winmm, version, urlmon, advapi32 and wsock32 rows', async () => {
	const { mem, cpu, call, strW } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call('winmm.dll', 'gfxCreateGfxFactoriesList', [strW('zone'), pp])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(pp)), 0, 'no GFX factories');
	assert.equal((await call('winmm.dll', 'gfxDestroyDeviceInterfaceList', [mem.readU32(pp)])).eax, 0);
	assert.equal((await call('winmm.dll', 'gfxEnumerateGfxs', [strW('zone'), 0x0040_1000, 0])).eax, 0);
	const add = mem.heapAlloc(24, true);
	mem.writeU32(add, strW('Zone'));
	mem.writeU32(add + 4, strW('\\\\?\\gfx'));
	assert.equal((await call('winmm.dll', 'gfxBatchChange', [0, 0, 0, 0, add, 1])).eax, 0);
	const id = mem.readU32(add + 16);
	assert.ok(id > 0);
	const rm = mem.heapAlloc(8, true);
	mem.writeU32(rm, id);
	assert.equal((await call('winmm.dll', 'gfxBatchChange', [rm, 1, 0, 0, 0, 0])).eax, 0);
	assert.equal((await call('winmm.dll', 'gfxBatchChange', [rm, 1, 0, 0, 0, 0])).eax, 1168, 'already removed');

	assert.equal((await call('version.dll', 'GetFileVersionInfoSizeExW', [0, strW('C:\\nope.dll'), pp])).popped, 12);
	assert.equal((await call('version.dll', 'GetFileVersionInfoExW', [0, strW('C:\\nope.dll'), 0, 4, pp])).popped, 20);

	assert.equal((await call('urlmon.dll', 'Ordinal#443', [2, 0])).eax, 0x8007_0057);
	assert.equal((await call('urlmon.dll', 'Ordinal#443', [2, pp])).eax, 0x8000_4005);
	assert.equal((await call('urlmon.dll', 'Ordinal#108')).eax, 0, 'workstation');

	const tm = await call('advapi32.dll', 'TraceMessage', [1, 0, 0, 0, 0]);
	assert.equal(tm.eax, 6);
	assert.equal(tm.popped, 0, 'cdecl');

	const info = mem.heapAlloc(40, true);
	mem.writeU32(info + 4, mem.heapAlloc(8, true));
	assert.equal((await call('wsock32.dll', 'Ordinal#1117', [0, 1, 0, info, 0, 0])).eax, 0, 'SERVICE_REGISTER');
	assert.equal((await call('wsock32.dll', 'Ordinal#1117', [0, 2, 0, info, 0, 0])).eax, 0, 'SERVICE_DEREGISTER');
	assert.equal((await call('wsock32.dll', 'Ordinal#1117', [0, 2, 0, info, 0, 0])).eax, 0xffff_ffff);
	void cpu;
});
