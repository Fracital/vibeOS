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

const { GuestMemory } = await import('./memory.ts');
const { GuestFileReadCache, fsWriteState } = await import('./fileReadCache.ts');
const { wantsRealImportDll, prefetchImportClosure } = await import('./importPrefetch.ts');
const { StartupApiPack, resolveHleExportAlias } = await import('./startupApis.ts');

function memoryFs() {
	const files = new Map();
	let reads = 0;
	return {
		files,
		get reads() {
			return reads;
		},
		async readFileBytes(p) {
			reads++;
			const b = files.get(p);
			if (!b) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
			return b;
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async writeFile(p, d) {
			files.set(p, new TextEncoder().encode(d));
		},
		async rm(p) {
			files.delete(p);
		},
		async rename(a, b) {
			files.set(b, files.get(a));
			files.delete(a);
		},
	};
}

test('file read cache serves repeated small reads from one VFS read', async () => {
	const fs = memoryFs();
	fs.files.set('/f', Uint8Array.from({ length: 100 }, (_, i) => i));
	const cache = new GuestFileReadCache(fs);
	assert.equal(cache.tryReadSync('/f', 0, 4), null);
	const first = await cache.read('/f', 0, 4);
	assert.deepEqual([...first.data], [0, 1, 2, 3]);
	for (let pos = 4; pos < 100; pos += 8) {
		const hit = cache.tryReadSync('/f', pos, 8);
		assert.equal(hit.data[0], pos);
	}
	assert.equal(fs.reads, 1);
	const tail = cache.tryReadSync('/f', 96, 64);
	assert.equal(tail.bytesRead, 4);
	assert.equal(cache.tryReadSync('/f', 200, 4).bytesRead, 0);
	assert.equal(await cache.read('/missing', 0, 4), null);
});

test('file read cache drops copies after any write through the fs', async () => {
	const fs = memoryFs();
	fs.files.set('/f', Uint8Array.of(1, 2, 3));
	const cache = new GuestFileReadCache(fs);
	await cache.read('/f', 0, 3);
	assert.ok(cache.tryReadSync('/f', 0, 3));
	const gen = fsWriteState(fs).gen;
	await fs.writeFileBytes('/f', Uint8Array.of(9, 9, 9));
	assert.ok(fsWriteState(fs).gen > gen);
	assert.equal(cache.tryReadSync('/f', 0, 3), null);
	const fresh = await cache.read('/f', 0, 3);
	assert.deepEqual([...fresh.data], [9, 9, 9]);
});

test('import prefetch skips HLE-native DLLs and wants app runtimes', () => {
	for (const dll of ['kernel32.dll', 'USER32.DLL', 'comctl32.dll', 'msvcrt.dll', 'api-ms-win-core-heap-l1-1-0.dll', 'ole32.dll']) {
		assert.equal(wantsRealImportDll(dll), false, dll);
	}
	for (const dll of ['mfc42u.dll', 'MFC42.DLL', 'olesvr32.dll', 'scilexer.dll', 'msftedit.dll']) {
		assert.equal(wantsRealImportDll(dll), true, dll);
	}
});

// smallest PE32 image the pe.ts parser accepts, with one import descriptor
function tinyPe(machine, importDll) {
	const buf = new Uint8Array(0x400);
	const dv = new DataView(buf.buffer);
	dv.setUint16(0, 0x5a4d, true);
	dv.setUint32(0x3c, 0x40, true);
	dv.setUint32(0x40, 0x4550, true);
	dv.setUint16(0x44, machine, true);
	dv.setUint16(0x46, 1, true);
	dv.setUint16(0x54, 0xe0, true);
	dv.setUint16(0x56, 0x0102, true);
	const opt = 0x58;
	dv.setUint16(opt, 0x10b, true);
	dv.setUint32(opt + 28, 0x400000, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint32(opt + 56, 0x2000, true);
	dv.setUint32(opt + 60, 0x200, true);
	dv.setUint16(opt + 68, 2, true);
	dv.setUint32(opt + 92, 16, true);
	const sec = opt + 0xe0;
	buf.set(new TextEncoder().encode('.idata'), sec);
	dv.setUint32(sec + 8, 0x1000, true);
	dv.setUint32(sec + 12, 0x1000, true);
	dv.setUint32(sec + 16, 0x200, true);
	dv.setUint32(sec + 20, 0x200, true);
	if (importDll) {
		dv.setUint32(opt + 96 + 8, 0x1000, true);
		dv.setUint32(opt + 96 + 12, 40, true);
		// descriptor at 0x1000 (file 0x200): name RVA 0x1100, no thunks
		dv.setUint32(0x200 + 12, 0x1100, true);
		buf.set(new TextEncoder().encode(importDll), 0x300);
	}
	return buf;
}

test('import prefetch walks the real-DLL closure one level at a time', async () => {
	const exe = tinyPe(0x14c, 'mfc42u.dll');
	const mfc = tinyPe(0x14c, 'olesvr32.dll');
	const ole = tinyPe(0x14c, null);
	const asked = [];
	const res = await prefetchImportClosure(
		exe,
		() => false,
		async (name) => {
			asked.push(name);
			return name === 'mfc42u.dll' ? mfc : name === 'olesvr32.dll' ? ole : null;
		},
	);
	assert.deepEqual(asked, ['mfc42u.dll', 'olesvr32.dll']);
	assert.deepEqual([...res.files.keys()], ['mfc42u.dll', 'olesvr32.dll']);
	assert.deepEqual(res.missing, []);

	const wrongArch = await prefetchImportClosure(exe, () => false, async () => tinyPe(0x8664, null));
	assert.deepEqual(wrongArch.missing, ['mfc42u.dll']);
	assert.equal(wrongArch.files.size, 0);
});

test('export aliases map LongPtr, x64 operator new and comctl32 string ordinals', () => {
	assert.deepEqual(resolveHleExportAlias('user32.dll', 'GetWindowLongPtrW'), { dll: 'user32.dll', fn: 'GetWindowLongW' });
	assert.deepEqual(resolveHleExportAlias('msvcrt.dll', '??2@YAPEAX_K@Z'), { dll: 'msvcrt.dll', fn: '??2@YAPAXI@Z' });
	assert.deepEqual(resolveHleExportAlias('comctl32.dll', 'Ordinal#350'), { dll: 'shlwapi.dll', fn: 'StrChrA' });
	assert.equal(resolveHleExportAlias('kernel32.dll', 'GetWindowLongPtrW'), null);
	assert.equal(resolveHleExportAlias('user32.dll', 'CreateWindowExW'), null);
});

// stack-based stdcall/cdecl harness over GuestMemory
function harness() {
	const mem = new GuestMemory(16);
	const cpu = { esp: 0x80000, eax: 0, popped: 0, lastError: 0, regs: new Uint32Array(8) };
	const pack = new StartupApiPack({
		mem,
		readArg: (c, i) => mem.readU32(c.esp + 4 + i * 4),
		returnStdcall: (c, v, n) => {
			c.eax = v >>> 0;
			c.popped = n;
		},
		returnCdecl: (c, v) => {
			c.eax = v >>> 0;
			c.popped = 0;
		},
		crtDataExport: () => null,
		ansiCodePage: () => 1252,
		isX64: () => false,
		setLastError: (code) => {
			cpu.lastError = code;
		},
		currentTid: () => 1204,
		threadHandleForTid: (tid) => (tid === 1300 ? 0x5c : 0),
		screenSize: () => ({ width: 1024, height: 768 }),
	});
	const call = (dll, fn, args) => {
		args.forEach((a, i) => mem.writeU32(cpu.esp + 4 + i * 4, a >>> 0));
		assert.equal(pack.dispatch(cpu, dll, fn), true, fn);
		return cpu.eax;
	};
	return { mem, cpu, call };
}

test('__RTDynamicCast follows the RTTI base class array', () => {
	const { mem, call } = harness();
	const base = 0x10000;
	const td = (addr, name) => {
		mem.writeU32(addr, 0);
		mem.writeU32(addr + 4, 0);
		mem.writeCString(addr + 8, name, name.length + 1);
		return addr;
	};
	const tDerived = td(base + 0x000, '.?AVCDerived@@');
	const tBase2 = td(base + 0x100, '.?AVCBase2@@');
	const tOther = td(base + 0x200, '.?AVCOther@@');
	const bcd = (addr, type, mdisp) => {
		mem.writeU32(addr, type);
		mem.writeU32(addr + 4, 0);
		mem.writeU32(addr + 8, mdisp >>> 0);
		mem.writeU32(addr + 12, 0xffffffff);
		mem.writeU32(addr + 16, 0);
		return addr;
	};
	const bcdDerived = bcd(base + 0x300, tDerived, 0);
	const bcdBase2 = bcd(base + 0x340, tBase2, 8);
	const baseArray = base + 0x380;
	mem.writeU32(baseArray, bcdDerived);
	mem.writeU32(baseArray + 4, bcdBase2);
	const chd = base + 0x3a0;
	mem.writeU32(chd + 8, 2);
	mem.writeU32(chd + 12, baseArray);
	const col = base + 0x3c0;
	mem.writeU32(col + 4, 0);
	mem.writeU32(col + 12, tDerived);
	mem.writeU32(col + 16, chd);
	const vftable = base + 0x404;
	mem.writeU32(vftable - 4, col);
	const obj = base + 0x500;
	mem.writeU32(obj, vftable);

	assert.equal(call('msvcrt.dll', '__RTDynamicCast', [obj, 0, tDerived, tBase2, 0]), obj + 8);
	assert.equal(call('msvcrt.dll', '__RTDynamicCast', [obj, 0, tDerived, tDerived, 0]), obj);
	assert.equal(call('msvcrt.dll', '__RTDynamicCast', [obj, 0, tDerived, tOther, 0]), 0);
	assert.equal(call('msvcrt.dll', '__RTDynamicCast', [0, 0, tDerived, tBase2, 0]), 0);
	assert.equal(call('msvcrt.dll', '__RTtypeid', [obj]), tDerived);
	assert.equal(call('msvcrt.dll', '__RTCastToVoid', [obj]), obj);
});

test('shlwapi StrCmpNA, StrCSpnA and StrRStrIW', () => {
	const { mem, call } = harness();
	mem.writeCString(0x1000, 'Hello world', 32);
	mem.writeCString(0x1100, 'Help', 32);
	assert.equal(call('shlwapi.dll', 'StrCmpNA', [0x1000, 0x1100, 3]), 0);
	assert.equal(call('shlwapi.dll', 'StrCmpNA', [0x1000, 0x1100, 4]) | 0, -1);
	mem.writeCString(0x1200, 'ow', 8);
	assert.equal(call('shlwapi.dll', 'StrCSpnA', [0x1000, 0x1200]), 4);
	mem.writeWString(0x2000, 'abcABCabc', 32);
	mem.writeWString(0x2100, 'ABC', 8);
	assert.equal(call('shlwapi.dll', 'StrRStrIW', [0x2000, 0, 0x2100]), 0x2000 + 12);
	assert.equal(call('shlwapi.dll', 'StrRStrIW', [0x2000, 0x2000 + 12, 0x2100]), 0x2000 + 6);
});

test('word accessors and TranslateAccelerator alias the long and ANSI exports', () => {
	assert.deepEqual(resolveHleExportAlias('user32.dll', 'GetWindowWord'), { dll: 'user32.dll', fn: 'GetWindowLongA' });
	assert.deepEqual(resolveHleExportAlias('user32.dll', 'GetClassWord'), { dll: 'user32.dll', fn: 'GetClassLongA' });
	assert.deepEqual(resolveHleExportAlias('user32.dll', 'TranslateAccelerator'), { dll: 'user32.dll', fn: 'TranslateAcceleratorA' });
});

test('kernel32 startup gaps: OpenThread, VerSetConditionMask, FindStringOrdinal', () => {
	const { mem, cpu, call } = harness();
	assert.equal(call('kernel32.dll', 'OpenThread', [0x1f03ff, 0, 1204]), 0xfffffffe);
	assert.equal(call('kernel32.dll', 'OpenThread', [0x1f03ff, 0, 1300]), 0x5c);
	assert.equal(call('kernel32.dll', 'OpenThread', [0x1f03ff, 0, 999]), 0);
	assert.equal(cpu.lastError, 87);
	// VER_MAJORVERSION (bit 1) with VER_GREATER_EQUAL (3) sets bits 3..5
	assert.equal(call('kernel32.dll', 'VerSetConditionMask', [0, 0, 2, 3]), 3 << 3);
	assert.equal(cpu.regs[2], 0);
	assert.equal(call('kernelbase.dll', 'VerSetConditionMask', [3 << 3, 0, 1, 3]), (3 << 3) | 3);
	const src = 0x20000;
	const val = 0x20100;
	mem.writeWString(src, 'Hello World', 12);
	mem.writeWString(val, 'world', 6);
	assert.equal(call('kernel32.dll', 'FindStringOrdinal', [0x00100000, src, -1, val, -1, 1]), 6);
	assert.equal(call('kernel32.dll', 'FindStringOrdinal', [0x00100000, src, -1, val, -1, 0]), 0xffffffff);
	assert.equal(cpu.lastError, 0);
	assert.equal(call('kernel32.dll', 'FindStringOrdinal', [0x00200000, src, 5, val, 5, 1]), 0xffffffff);
});

test('user32 startup gaps: VkKeyScan, keyboard layouts, popup position', () => {
	const { mem, call } = harness();
	assert.equal(call('user32.dll', 'VkKeyScanW', [0x61]), 0x41);
	assert.equal(call('user32.dll', 'VkKeyScanW', [0x41]), 0x141);
	assert.equal(call('user32.dll', 'VkKeyScanA', [0x3f]), 0x1bf);
	assert.equal(call('user32.dll', 'VkKeyScanW', [0x0d]), 0x0d);
	assert.equal(call('user32.dll', 'VkKeyScanW', [0x01]), 0x241);
	assert.equal(call('user32.dll', 'VkKeyScanW', [0x263a]), 0xffffffff);
	assert.equal(call('user32.dll', 'GetKeyboardLayoutList', [4, 0x20000]), 1);
	assert.equal(mem.readU32(0x20000), 0x04090409);
	assert.equal(call('user32.dll', 'InSendMessage', []), 0);
	mem.writeU32(0x20100, 1000);
	mem.writeU32(0x20104, 700);
	mem.writeU32(0x20108, 100);
	mem.writeU32(0x2010c, 200);
	assert.equal(call('user32.dll', 'CalculatePopupWindowPosition', [0x20100, 0x20108, 0, 0, 0x20200]), 1);
	assert.deepEqual([0, 4, 8, 12].map((o) => mem.readU32(0x20200 + o)), [924, 568, 1024, 768]);
});

test('advapi32 SID accessors and ntdll token probes', () => {
	const { mem, call } = harness();
	const sid = 0x20000;
	assert.equal(call('advapi32.dll', 'GetSidSubAuthorityCount', [sid]), sid + 1);
	assert.equal(call('advapi32.dll', 'GetSidSubAuthority', [sid, 2]), sid + 16);
	mem.writeU32(0x20100, 0x1234);
	assert.equal(call('ntdll.dll', 'NtOpenThreadToken', [0xfffffffe, 8, 0, 0x20100]), 0xc000007c);
	assert.equal(mem.readU32(0x20100), 0);
});

test('shlwapi ANSI argument helpers', () => {
	const { mem, call } = harness();
	const p = 0x20000;
	mem.writeCString(p, '"C:\\Program Files\\a.exe" -x y', 64);
	assert.equal(mem.readCString(call('shlwapi.dll', 'PathGetArgsA', [p]), 64), '-x y');
	call('shlwapi.dll', 'PathRemoveArgsA', [p]);
	assert.equal(mem.readCString(p, 64), '"C:\\Program Files\\a.exe"');
	mem.writeCString(p, '  padded  ', 64);
	call('shlwapi.dll', 'PathRemoveBlanksA', [p]);
	assert.equal(mem.readCString(p, 64), 'padded');
});
