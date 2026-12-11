import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const { GuestMemory, PEB_ADDR, TEB_ADDR } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry, ModuleLoader } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { NTDLL_BRIDGE_HANDLE_BASE, NtdllHleBridge } = await import('../ntdll/hleBridge.ts');
const { PeStubRegistry } = await import('../peStubPack.ts');

const STATUS_SUCCESS = 0;
const STATUS_TIMEOUT = 0x102;
const STATUS_INVALID_HANDLE = 0xc000_0008;
const STATUS_OBJECT_NAME_NOT_FOUND = 0xc000_0034;
const STATUS_DLL_NOT_FOUND = 0xc000_0135;
const STATUS_PROCEDURE_NOT_FOUND = 0xc000_007a;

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
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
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
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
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
	const stackBase = mem.heapAlloc(65536, true);
	cpu.esp = (stackBase + 65536 - 0x100) >>> 0;

	// returns eax plus how many argument bytes the callee popped
	async function call(dll, fn, args = []) {
		cpu.esp = (cpu.esp - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}

	const unicodeString = (text) => {
		const buf = mem.heapAlloc((text.length + 1) * 2, true);
		mem.writeWString(buf, text, text.length + 1);
		const us = mem.heapAlloc(8, true);
		mem.writeU16(us, text.length * 2);
		mem.writeU16(us + 2, (text.length + 1) * 2);
		mem.writeU32(us + 4, buf);
		return us;
	};
	const ansiString = (text) => {
		const buf = mem.heapAlloc(text.length + 1, true);
		mem.writeCString(buf, text, text.length + 1);
		const as = mem.heapAlloc(8, true);
		mem.writeU16(as, text.length);
		mem.writeU16(as + 2, text.length + 1);
		mem.writeU32(as + 4, buf);
		return as;
	};
	const objectAttributes = (name) => {
		const oa = mem.heapAlloc(24, true);
		mem.writeU32(oa, 24);
		mem.writeU32(oa + 8, name ? unicodeString(name) : 0);
		return oa;
	};

	return { kernel, mem, cpu, win32, imports, call, unicodeString, ansiString, objectAttributes };
}

test('ntdll event calls implemented only by syscalls.ts resolve through win32Hle with stdcall pops', async () => {
	const { mem, call, objectAttributes } = await createSubsystem();
	const pHandle = mem.heapAlloc(4, true);

	// NtCreateEvent(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, EVENT_TYPE, BOOLEAN)
	const created = await call('ntdll.dll', 'NtCreateEvent', [pHandle, 0x1f0003, objectAttributes(null), 1, 0]);
	assert.equal(created.eax, STATUS_SUCCESS);
	assert.equal(created.popped, 20);
	const h = mem.readU32(pHandle);
	assert.equal(h & 0xff00_0000, NTDLL_BRIDGE_HANDLE_BASE, 'handle lives in the bridge range');

	// unsignaled synchronization event: zero timeout reports STATUS_TIMEOUT
	const zero = mem.heapAlloc(8, true);
	mem.writeU64(zero, 0n);
	assert.equal((await call('ntdll.dll', 'NtWaitForSingleObject', [h, 0, zero])).eax, STATUS_TIMEOUT);

	const prev = mem.heapAlloc(4, true);
	mem.writeU32(prev, 0xffff_ffff);
	const set = await call('ntdll.dll', 'ZwSetEvent', [h, prev]);
	assert.equal(set.eax, STATUS_SUCCESS);
	assert.equal(set.popped, 8);
	assert.equal(mem.readU32(prev), 0);

	// EVENT_BASIC_INFORMATION { EventType, EventState }
	const info = mem.heapAlloc(8, true);
	const retLen = mem.heapAlloc(4, true);
	assert.equal((await call('ntdll.dll', 'NtQueryEvent', [h, 0, info, 8, retLen])).eax, STATUS_SUCCESS);
	assert.equal(mem.readU32(info), 1);
	assert.equal(mem.readU32(info + 4), 1);
	assert.equal(mem.readU32(retLen), 8);

	// the wait consumes the synchronization event
	assert.equal((await call('ntdll.dll', 'NtWaitForSingleObject', [h, 0, zero])).eax, STATUS_SUCCESS);
	assert.equal((await call('ntdll.dll', 'NtWaitForSingleObject', [h, 0, zero])).eax, STATUS_TIMEOUT);

	// hand-written NtClose keeps priority and also releases the ported object
	assert.equal((await call('ntdll.dll', 'NtClose', [h])).eax, STATUS_SUCCESS);
	assert.equal((await call('ntdll.dll', 'NtSetEvent', [h, 0])).eax, STATUS_INVALID_HANDLE);
});

test('named semaphores, process and thread information and system time come from syscalls.ts', async () => {
	const { mem, call, objectAttributes } = await createSubsystem();
	const pHandle = mem.heapAlloc(4, true);
	assert.equal(
		(await call('ntdll.dll', 'NtCreateSemaphore', [pHandle, 0x1f0003, objectAttributes('\\BaseNamedObjects\\vibeSem'), 1, 2])).eax,
		STATUS_SUCCESS,
	);
	const pOpened = mem.heapAlloc(4, true);
	const opened = await call('ntdll.dll', 'NtOpenSemaphore', [pOpened, 0x1f0003, objectAttributes('\\BaseNamedObjects\\vibeSem')]);
	assert.equal(opened.eax, STATUS_SUCCESS);
	assert.equal(opened.popped, 12);
	const prev = mem.heapAlloc(4, true);
	assert.equal((await call('ntdll.dll', 'NtReleaseSemaphore', [mem.readU32(pOpened), 1, prev])).eax, STATUS_SUCCESS);
	assert.equal(mem.readU32(prev), 1);

	// PROCESS_BASIC_INFORMATION points at the real guest PEB and pid
	const pbi = mem.heapAlloc(24, true);
	const q = await call('ntdll.dll', 'NtQueryInformationProcess', [0xffff_ffff, 0, pbi, 24, 0]);
	assert.equal(q.eax, STATUS_SUCCESS);
	assert.equal(q.popped, 20);
	assert.equal(mem.readU32(pbi + 4), PEB_ADDR);
	assert.equal(mem.readU32(pbi + 16), 1200);
	assert.equal((await call('ntdll.dll', 'NtQueryInformationProcess', [0xffff_ffff, 0, pbi, 8, 0])).eax, 0xc000_0004);

	// ThreadHideFromDebugger then THREAD_BASIC_INFORMATION
	assert.equal((await call('ntdll.dll', 'NtSetInformationThread', [0xffff_fffe, 17, 0, 0])).eax, STATUS_SUCCESS);
	const tbi = mem.heapAlloc(28, true);
	assert.equal((await call('ntdll.dll', 'NtQueryInformationThread', [0xffff_fffe, 0, tbi, 28, 0])).eax, STATUS_SUCCESS);
	assert.equal(mem.readU32(tbi + 4), TEB_ADDR);
	assert.equal(mem.readU32(tbi + 12), 1204);

	const ft = mem.heapAlloc(8, true);
	const before = BigInt(Date.now()) * 10_000n + 116_444_736_000_000_000n;
	assert.equal((await call('ntdll.dll', 'ZwQuerySystemTime', [ft])).eax, STATUS_SUCCESS);
	assert.ok(mem.readU64(ft) >= before - 10_000_000n);
});

test('NtQueryAttributesFile reads the shared NtKernel file system', async () => {
	const { kernel, mem, call, objectAttributes } = await createSubsystem();
	const posix = kernel.objectManager.windowsToPosix('C:\\vibe\\probe.txt');
	await kernel.fs.writeFileBytes(posix, new Uint8Array(10));
	const fbi = mem.heapAlloc(40, true);
	const res = await call('ntdll.dll', 'NtQueryAttributesFile', [objectAttributes('\\??\\C:\\vibe\\probe.txt'), fbi]);
	assert.equal(res.eax, STATUS_SUCCESS);
	assert.equal(res.popped, 8);
	assert.equal(mem.readU32(fbi + 32), 0x20, 'FILE_ATTRIBUTE_ARCHIVE');
	assert.ok(mem.readU64(fbi + 16) > 0n);
	assert.equal(
		(await call('ntdll.dll', 'NtQueryAttributesFile', [objectAttributes('\\??\\C:\\vibe\\missing.txt'), fbi])).eax,
		STATUS_OBJECT_NAME_NOT_FOUND,
	);
});

test('Ldr* calls agree with kernel32 module and procedure resolution', async () => {
	const { mem, call, unicodeString, ansiString } = await createSubsystem();
	const name = mem.heapAlloc(32, true);
	mem.writeWString(name, 'kernel32.dll', 13);
	const viaK32 = (await call('kernel32.dll', 'GetModuleHandleW', [name])).eax;

	const pBase = mem.heapAlloc(4, true);
	const got = await call('ntdll.dll', 'LdrGetDllHandle', [0, 0, unicodeString('kernel32.dll'), pBase]);
	assert.equal(got.eax, STATUS_SUCCESS);
	assert.equal(got.popped, 16);
	assert.equal(mem.readU32(pBase), viaK32);

	const proc = mem.heapAlloc(16, true);
	mem.writeCString(proc, 'GetTickCount', 16);
	const k32Proc = (await call('kernel32.dll', 'GetProcAddress', [viaK32, proc])).eax;
	const pProc = mem.heapAlloc(4, true);
	assert.equal((await call('ntdll.dll', 'LdrGetProcedureAddress', [viaK32, ansiString('GetTickCount'), 0, pProc])).eax, STATUS_SUCCESS);
	assert.equal(mem.readU32(pProc), k32Proc);

	// advapi32 Net* probes stay NULL through both paths
	const advapi = (await call('ntdll.dll', 'LdrLoadDll', [0, 0, unicodeString('advapi32.dll'), pBase])).eax;
	assert.equal(advapi, STATUS_SUCCESS);
	assert.equal(
		(await call('ntdll.dll', 'LdrGetProcedureAddress', [mem.readU32(pBase), ansiString('NetUserGetLocalGroups'), 0, pProc])).eax,
		STATUS_PROCEDURE_NOT_FOUND,
	);
	assert.equal((await call('ntdll.dll', 'LdrGetProcedureAddress', [0x0bad_0000, ansiString('Foo'), 0, pProc])).eax, STATUS_DLL_NOT_FOUND);

	const cookie = mem.heapAlloc(4, true);
	assert.equal((await call('ntdll.dll', 'LdrRegisterDllNotification', [0, 0x0040_1000, 0, cookie])).eax, STATUS_SUCCESS);
	assert.equal((await call('ntdll.dll', 'LdrUnregisterDllNotification', [mem.readU32(cookie)])).eax, STATUS_SUCCESS);
});

test('NTDLL CRT gaps from ldrCrt.ts use cdecl, _aulldvrm returns the remainder in EBX:ECX', async () => {
	const { cpu, call } = await createSubsystem();
	const digit = await call('ntdll.dll', 'isdigit', [0x37]);
	assert.equal(digit.eax, 1);
	assert.equal(digit.popped, 0);
	assert.equal((await call('ntdll.dll', 'towupper', [0x61])).eax, 0x41);

	// 0x1_0000_0005 / 2 = 0x8000_0002 rem 1
	const dv = await call('ntdll.dll', '_aulldvrm', [5, 1, 2, 0]);
	assert.equal(dv.popped, 16);
	assert.equal(dv.eax, 0x8000_0002);
	assert.equal(cpu.edx >>> 0, 0);
	assert.equal(cpu.ecx >>> 0, 1);
	assert.equal(cpu.ebx >>> 0, 0);
});

test('bridge leaves handles it does not own to the existing fallbacks', async () => {
	const mem = new GuestMemory();
	const bridge = new NtdllHleBridge(mem);
	assert.equal(await bridge.tryDispatch('NtSetEvent', [0x0007_0004, 0]), null);
	assert.equal(await bridge.tryDispatch('NtQueryInformationProcess', [0x0000_0104, 0, 0, 0, 0]), null);
	assert.equal(await bridge.tryDispatch('NtQuerySystemInformation', [0, 0, 0, 0]), null);
	assert.equal(await bridge.closeHandle(0x0007_0004), false);
});

// minimal PE32 exe with only .text and .idata, enough for ModuleLoader import walking
function buildImportExe(imports) {
	const IDATA_RVA = 0x2000;
	const idata = new Uint8Array(0x1000);
	const iv = new DataView(idata.buffer);
	let cur = (imports.length + 1) * 20;
	const align4 = (n) => (n + 3) & ~3;
	const putStr = (off, s) => {
		for (let i = 0; i < s.length; i++) idata[off + i] = s.charCodeAt(i);
		idata[off + s.length] = 0;
		return off + s.length + 1;
	};
	imports.forEach((imp, d) => {
		cur = align4(cur);
		const ilt = cur;
		cur += (imp.funcs.length + 1) * 4;
		const iat = cur;
		cur += (imp.funcs.length + 1) * 4;
		const nameOff = cur;
		cur = align4(putStr(cur, imp.dll));
		imp.funcs.forEach((f, i) => {
			let v;
			if (typeof f === 'number') {
				v = (0x8000_0000 | f) >>> 0;
			} else {
				v = IDATA_RVA + cur;
				cur = align4(putStr(cur + 2, f));
			}
			iv.setUint32(ilt + i * 4, v, true);
			iv.setUint32(iat + i * 4, v, true);
		});
		iv.setUint32(d * 20, IDATA_RVA + ilt, true);
		iv.setUint32(d * 20 + 12, IDATA_RVA + nameOff, true);
		iv.setUint32(d * 20 + 16, IDATA_RVA + iat, true);
	});

	const file = new Uint8Array(0x200 + 0x200 + 0x1000);
	const v = new DataView(file.buffer);
	file[0] = 0x4d;
	file[1] = 0x5a;
	v.setUint32(0x3c, 0x80, true);
	v.setUint32(0x80, 0x0000_4550, true);
	v.setUint16(0x84, 0x014c, true);
	v.setUint16(0x86, 2, true);
	v.setUint16(0x94, 0xe0, true);
	v.setUint16(0x96, 0x0102, true);
	const o = 0x98;
	v.setUint16(o, 0x010b, true);
	v.setUint32(o + 16, 0x1000, true);
	v.setUint32(o + 20, 0x1000, true);
	v.setUint32(o + 24, 0x2000, true);
	v.setUint32(o + 28, 0x0040_0000, true);
	v.setUint32(o + 32, 0x1000, true);
	v.setUint32(o + 36, 0x200, true);
	v.setUint16(o + 40, 4, true);
	v.setUint16(o + 48, 4, true);
	v.setUint32(o + 56, 0x3000, true);
	v.setUint32(o + 60, 0x200, true);
	v.setUint16(o + 68, 2, true);
	v.setUint32(o + 72, 0x10_0000, true);
	v.setUint32(o + 76, 0x1000, true);
	v.setUint32(o + 80, 0x10_0000, true);
	v.setUint32(o + 84, 0x1000, true);
	v.setUint32(o + 92, 16, true);
	v.setUint32(o + 104, IDATA_RVA, true);
	v.setUint32(o + 108, cur, true);
	const sec = (at, name, va, rawPtr, rawSize, chars) => {
		for (let i = 0; i < name.length; i++) file[at + i] = name.charCodeAt(i);
		v.setUint32(at + 8, 0x1000, true);
		v.setUint32(at + 12, va, true);
		v.setUint32(at + 16, rawSize, true);
		v.setUint32(at + 20, rawPtr, true);
		v.setUint32(at + 36, chars, true);
	};
	sec(0x178, '.text', 0x1000, 0x200, 0x200, 0x6000_0020);
	sec(0x1a0, '.idata', IDATA_RVA, 0x400, 0x1000, 0xc000_0040);
	file[0x200] = 0xc3;
	file.set(idata, 0x400);
	return file;
}

const STUB_IMPORTS = [
	{ dll: 'dwmapi.dll', funcs: ['DwmFlush', 'DwmIsCompositionEnabled'] },
	{ dll: 'vibeos_missing.dll', funcs: ['MissingExport'] },
	{ dll: 'comctl32.dll', funcs: [17] },
];

test('imports from a DLL absent on disk resolve to HLE thunks backed by PeStubRegistry', () => {
	const registry = PeStubRegistry.fromBytes(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/catalogs/pe-stubs.json.br'))));
	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	loader.setPeStubRegistry(registry);
	const { module } = loader.loadExe('stubapp.exe', buildImportExe(STUB_IMPORTS), () => null);

	const byName = new Map(module.resolvedImports.map((r) => [`${r.dllName}!${r.funcName}`, r]));
	const flush = byName.get('dwmapi.dll!DwmFlush');
	assert.equal(flush.stub, true);
	assert.equal(imports.resolve(flush.thunkAddr).funcName, 'DwmFlush');
	assert.equal(mem.readU32(flush.iatAddr), flush.thunkAddr, 'IAT patched with the HLE thunk');
	assert.equal(byName.get('dwmapi.dll!DwmIsCompositionEnabled').stub, true);

	// unknown DLLs and pack ordinals (synthetic positions) give no stub evidence
	assert.equal(byName.get('vibeos_missing.dll!MissingExport').stub, undefined);
	assert.equal(byName.get('comctl32.dll!Ordinal#17').stub, undefined);
	assert.equal(byName.get('comctl32.dll!Ordinal#17').funcName, 'Ordinal#17', 'ordinal thunk name unchanged');
	assert.deepEqual(loader.importStats, { guest: 0, stub: 2, hle: 1, unknownDll: 1, guestMissing: 0 });
	assert.deepEqual([...loader.unknownImportDlls], ['vibeos_missing.dll']);
});

test('without a loaded PeStubRegistry the loader patches the same thunks and waits on nothing', () => {
	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	loader.setPeStubRegistry(null);
	const { module } = loader.loadExe('stubapp.exe', buildImportExe(STUB_IMPORTS), () => null);
	assert.equal(module.resolvedImports.length, 4);
	assert.ok(module.resolvedImports.every((r) => r.stub === undefined && r.thunkAddr >>> 0 >= 0xf100_0000));
	assert.deepEqual(loader.importStats, { guest: 0, stub: 0, hle: 4, unknownDll: 0, guestMissing: 0 });
});
