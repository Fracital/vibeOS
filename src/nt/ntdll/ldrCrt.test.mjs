import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../../..');
const PACK_PATH = path.join(ROOT, 'public/catalogs/pe-stubs.json.br');

const { PeStubRegistry } = await import('../peStubPack.ts');
const {
	FlatCrtMemory,
	LdrNtStatus,
	LDR_ADDREF_DLL_PIN,
	LDR_DLL_NOTIFICATION_REASON_LOADED,
	LDR_DLL_NOTIFICATION_REASON_UNLOADED,
	LDR_GET_DLL_HANDLE_EX_PIN,
	LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT,
	LDRP_DONT_CALL_FOR_THREADS,
	LDRP_PINNED,
	NtdllCrt,
	NtdllLoader,
	RTL_PROCESS_MODULE_INFO_SIZE,
	join64,
	split64,
} = await import('./ldrCrt.ts');

// Helper utilities for writing/reading C and UTF-16 strings in FlatCrtMemory
function writeA(mem, addr, text) {
	for (let i = 0; i < text.length; i++) {
		mem.writeU8(addr + i, text.charCodeAt(i) & 0xff);
	}
	mem.writeU8(addr + text.length, 0);
	return addr;
}

function readA(mem, addr, maxLen = 4096) {
	let out = '';
	for (let i = 0; i < maxLen; i++) {
		const b = mem.readU8(addr + i);
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out;
}

function writeW(mem, addr, text) {
	for (let i = 0; i < text.length; i++) {
		mem.writeU16(addr + i * 2, text.charCodeAt(i) & 0xffff);
	}
	mem.writeU16(addr + text.length * 2, 0);
	return addr;
}

function readW(mem, addr, maxChars = 4096) {
	let out = '';
	for (let i = 0; i < maxChars; i++) {
		const w = mem.readU16(addr + i * 2);
		if (w === 0) break;
		out += String.fromCharCode(w);
	}
	return out;
}

function createSyntheticStubRegistry() {
	return PeStubRegistry.fromDocument({
		schemaVersion: 1,
		generatedAt: '2026-12-11T00:00:00Z',
		stubCount: 2,
		stubs: [
			{
				name: 'kernel32.dll',
				osId: 'win10',
				path: 'Windows/System32/kernel32.dll',
				fileSize: 0x20000,
				machine: 0x014c,
				imageBase: 0x76000000,
				sizeOfImage: 0x40000,
				entryPointRva: 0x1000,
				subsystem: 3,
				characteristics: 0x2102,
				dllCharacteristics: 0,
				timeDateStamp: 0x65000001,
				headersB64: '',
				exports: [
					['CreateFileW', 10, 0x1234],
					['GetProcAddress', 25, 0x2345],
					['VirtualAlloc', 42, 0x3456],
				],
				imports: {},
				sections: [],
			},
			{
				name: 'user32.dll',
				osId: 'win10',
				path: 'Windows/System32/user32.dll',
				fileSize: 0x30000,
				machine: 0x014c,
				imageBase: 0x76200000,
				sizeOfImage: 0x50000,
				entryPointRva: 0x1100,
				subsystem: 2,
				characteristics: 0x2102,
				dllCharacteristics: 0,
				timeDateStamp: 0x65000002,
				headersB64: '',
				exports: [
					['MessageBoxW', 5, 0x4560],
					['CreateWindowExW', 6, 0x4890],
				],
				imports: {},
				sections: [],
			},
		],
	});
}

// =============================================================================
// Part 1: NtdllLoader tests
// =============================================================================

test('1. NtdllLoader: LdrLoadDll, refcounting, LdrGetDllHandleEx, LdrAddRefDll, and LdrUnloadDll', () => {
	const stubReg = createSyntheticStubRegistry();
	const ldr = new NtdllLoader({ peStubRegistry: stubReg });

	// Missing DLL returns STATUS_DLL_NOT_FOUND
	const missing = ldr.LdrLoadDll(null, 0, 'nonexistent_xyz.dll');
	assert.equal(missing.status, LdrNtStatus.STATUS_DLL_NOT_FOUND);
	assert.equal(missing.moduleHandle, 0);

	// Load kernel32 (without .dll extension)
	const load1 = ldr.LdrLoadDll(null, 0, 'KERNEL32');
	assert.equal(load1.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(load1.moduleHandle, 0x76000000);
	assert.equal(load1.entry.loadCount, 1);

	// Loading again increments loadCount and returns same base
	const load2 = ldr.LdrLoadDll(null, 0, 'C:\\Windows\\System32\\kernel32.dll');
	assert.equal(load2.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(load2.moduleHandle, load1.moduleHandle);
	assert.equal(load2.entry.loadCount, 2);

	// LdrGetDllHandle does not change refcount
	const h1 = ldr.LdrGetDllHandle(null, 0, 'kernel32.dll');
	assert.equal(h1.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(h1.moduleHandle, load1.moduleHandle);
	assert.equal(load1.entry.loadCount, 2);

	// LdrGetDllHandleEx(0) increments refcount
	const h2 = ldr.LdrGetDllHandleEx(0, null, 0, 'kernel32');
	assert.equal(h2.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(load1.entry.loadCount, 3);

	// Invalid flag combo (UNCHANGED_REFCOUNT | PIN) fails
	const badFlags = ldr.LdrGetDllHandleEx(
		LDR_GET_DLL_HANDLE_EX_UNCHANGED_REFCOUNT | LDR_GET_DLL_HANDLE_EX_PIN,
		null,
		0,
		'kernel32.dll',
	);
	assert.equal(badFlags.status, LdrNtStatus.STATUS_INVALID_PARAMETER);

	// Unload down to 0 removes module
	assert.equal(ldr.LdrUnloadDll(load1.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(load1.entry.loadCount, 2);
	assert.equal(ldr.LdrUnloadDll(load1.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(load1.entry.loadCount, 1);
	assert.equal(ldr.LdrUnloadDll(load1.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(ldr.getModuleByBase(load1.moduleHandle), undefined);
	assert.equal(ldr.LdrUnloadDll(load1.moduleHandle), LdrNtStatus.STATUS_DLL_NOT_FOUND);

	// Pinned module cannot be unloaded
	const u32 = ldr.LdrLoadDll(null, 0, 'user32.dll');
	assert.equal(u32.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(ldr.LdrAddRefDll(LDR_ADDREF_DLL_PIN, u32.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.ok((u32.entry.flags & LDRP_PINNED) !== 0);
	assert.equal(ldr.LdrUnloadDll(u32.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.ok(ldr.getModuleByBase(u32.moduleHandle), 'pinned DLL must remain loaded');
});

test('2. NtdllLoader: PeStubRegistry export resolution (name, case-insensitive, ordinal, real pack)', () => {
	const stubReg = fs.existsSync(PACK_PATH)
		? PeStubRegistry.fromBytes(new Uint8Array(fs.readFileSync(PACK_PATH)))
		: createSyntheticStubRegistry();

	const ldr = new NtdllLoader({ peStubRegistry: stubReg });
	const k32 = ldr.LdrLoadDll(null, 0, 'kernel32.dll');
	assert.equal(k32.status, LdrNtStatus.STATUS_SUCCESS);

	const cf = ldr.LdrGetProcedureAddress(k32.moduleHandle, 'CreateFileW', 0);
	assert.equal(cf.status, LdrNtStatus.STATUS_SUCCESS);
	assert.ok(cf.procedureAddress > k32.moduleHandle);

	// Case-insensitive lookup
	const cfLower = ldr.LdrGetProcedureAddress(k32.moduleHandle, 'createfilew', 0);
	assert.equal(cfLower.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(cfLower.procedureAddress, cf.procedureAddress);

	// Ordinal lookup via numeric ordinal and "#N" string
	const expMatch = stubReg.resolveExport('kernel32.dll', 'CreateFileW');
	assert.ok(expMatch);
	const byOrd = ldr.LdrGetProcedureAddress(k32.moduleHandle, null, expMatch.ordinal);
	assert.equal(byOrd.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(byOrd.procedureAddress, cf.procedureAddress);

	const byHashOrd = ldr.LdrGetProcedureAddress(k32.moduleHandle, `#${expMatch.ordinal}`, 0);
	assert.equal(byHashOrd.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(byHashOrd.procedureAddress, cf.procedureAddress);

	// Missing export / ordinal
	assert.equal(
		ldr.LdrGetProcedureAddress(k32.moduleHandle, 'NotARealApiXYZ', 0).status,
		LdrNtStatus.STATUS_PROCEDURE_NOT_FOUND,
	);
	assert.equal(
		ldr.LdrGetProcedureAddress(k32.moduleHandle, null, 65000).status,
		LdrNtStatus.STATUS_ORDINAL_NOT_FOUND,
	);
});

test('3. NtdllLoader: DLL notifications, LdrEnumerateLoadedModules, LdrQueryProcessModuleInformation', () => {
	const stubReg = createSyntheticStubRegistry();
	const ldr = new NtdllLoader({ peStubRegistry: stubReg });

	const events = [];
	const reg = ldr.LdrRegisterDllNotification(
		0,
		(reason, data, ctx) => {
			events.push({ reason, baseDllName: data.baseDllName, dllBase: data.dllBase, ctx });
		},
		'ctx-tag',
	);
	assert.equal(reg.status, LdrNtStatus.STATUS_SUCCESS);
	assert.ok(reg.cookie > 0);

	const k32 = ldr.LdrLoadDll(null, 0, 'kernel32.dll');
	const u32 = ldr.LdrLoadDll(null, 0, 'user32.dll');
	assert.equal(events.length, 2);
	assert.equal(events[0].reason, LDR_DLL_NOTIFICATION_REASON_LOADED);
	assert.equal(events[0].baseDllName, 'kernel32.dll');
	assert.equal(events[0].ctx, 'ctx-tag');
	assert.equal(events[1].baseDllName, 'user32.dll');

	// Enumerate all modules
	const seen = [];
	const enumStatus = ldr.LdrEnumerateLoadedModules(0, (mod) => {
		seen.push(mod.baseDllName);
	});
	assert.equal(enumStatus, LdrNtStatus.STATUS_SUCCESS);
	assert.deepEqual(seen, ['kernel32.dll', 'user32.dll']);

	// Early stop during enumeration
	const stopped = [];
	ldr.LdrEnumerateLoadedModules(0, (mod, _ctx, stop) => {
		stopped.push(mod.baseDllName);
		stop.stop = true;
	});
	assert.deepEqual(stopped, ['kernel32.dll']);

	// LdrQueryProcessModuleInformation: buffer too small then sufficient
	const expectedSize = 4 + 2 * RTL_PROCESS_MODULE_INFO_SIZE;
	const tooSmall = ldr.LdrQueryProcessModuleInformation(16);
	assert.equal(tooSmall.status, LdrNtStatus.STATUS_INFO_LENGTH_MISMATCH);
	assert.equal(tooSmall.requiredSize, expectedSize);

	const okQuery = ldr.LdrQueryProcessModuleInformation(expectedSize);
	assert.equal(okQuery.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(okQuery.modules.length, 2);
	assert.equal(okQuery.modules[0].imageBase, k32.moduleHandle);
	assert.equal(okQuery.modules[1].imageBase, u32.moduleHandle);

	// Unload fires UNLOADED notification, then unregister stops further events
	assert.equal(ldr.LdrUnloadDll(u32.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(events.length, 3);
	assert.equal(events[2].reason, LDR_DLL_NOTIFICATION_REASON_UNLOADED);
	assert.equal(events[2].baseDllName, 'user32.dll');

	assert.equal(ldr.LdrUnregisterDllNotification(reg.cookie), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(ldr.LdrUnregisterDllNotification(reg.cookie), LdrNtStatus.STATUS_INVALID_PARAMETER);

	assert.equal(ldr.LdrUnloadDll(k32.moduleHandle), LdrNtStatus.STATUS_SUCCESS);
	assert.equal(events.length, 3);
});

test('4. NtdllLoader: LdrFindResource_U, LdrAccessResource, LdrDisableThreadCallouts, Shutdown, DelayLoad', () => {
	const mem = new FlatCrtMemory(128 * 1024);
	const stubReg = createSyntheticStubRegistry();
	const callouts = [];
	const ldr = new NtdllLoader({
		peStubRegistry: stubReg,
		memory: mem,
		onDllCallout: (mod, reason) => callouts.push(`${mod.baseDllName}:${reason}`),
	});

	// Register a module with a resource payload
	const appMod = ldr.registerModule({
		baseAddress: 0x00010000,
		sizeOfImage: 0x00008000,
		baseDllName: 'app.exe',
		fullDllName: 'C:\\app.exe',
	});
	const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
	mem.writeBytes(appMod.baseAddress + 0x2000, payload);
	assert.equal(
		ldr.registerResource(appMod.baseAddress, 10, 'MANIFEST', 0x0409, {
			offsetToData: 0x2000,
			size: 4,
			codePage: 0,
			reserved: 0,
		}),
		true,
	);

	// Exact match
	const found = ldr.LdrFindResource_U(appMod.baseAddress, { type: 10, name: 'manifest', language: 0x0409 });
	assert.equal(found.status, LdrNtStatus.STATUS_SUCCESS);
	const accessed = ldr.LdrAccessResource(appMod.baseAddress, found.resourceDataEntry);
	assert.equal(accessed.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(accessed.dataAddress, appMod.baseAddress + 0x2000);
	assert.equal(accessed.size, 4);
	assert.deepEqual(accessed.data, payload);

	// Language 0 fallback & primary language fallback (0x0809 UK English -> primary 0x09 -> 0x0409)
	assert.equal(
		ldr.LdrFindResource_U(appMod.baseAddress, { type: 10, name: 'MANIFEST', language: 0 }).status,
		LdrNtStatus.STATUS_SUCCESS,
	);
	assert.equal(
		ldr.LdrFindResource_U(appMod.baseAddress, { type: 10, name: 'MANIFEST', language: 0x0809 }).status,
		LdrNtStatus.STATUS_SUCCESS,
	);
	assert.equal(
		ldr.LdrFindResource_U(appMod.baseAddress, { type: 10, name: 'MANIFEST', language: 0x0411 }).status,
		LdrNtStatus.STATUS_RESOURCE_LANG_NOT_FOUND,
	);
	assert.equal(
		ldr.LdrFindResource_U(appMod.baseAddress, { type: 99, name: 'MANIFEST', language: 0 }).status,
		LdrNtStatus.STATUS_RESOURCE_TYPE_NOT_FOUND,
	);

	// Delay-loaded API resolution + IAT thunk patching
	const iatAddr = 0x0500;
	const resolved = ldr.LdrResolveDelayLoadedAPI(
		appMod.baseAddress,
		{ dllName: 'user32.dll', importByName: true, procedureName: 'MessageBoxW' },
		null,
		null,
		iatAddr,
	);
	assert.equal(resolved.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(mem.readU32(iatAddr), resolved.procedureAddress);

	// Delay-load failure hook fallback
	const hooked = ldr.LdrResolveDelayLoadedAPI(
		appMod.baseAddress,
		{ dllName: 'missing_delay.dll', importByName: true, procedureName: 'Foo' },
		() => 0x12345678,
		null,
		iatAddr + 4,
	);
	assert.equal(hooked.status, LdrNtStatus.STATUS_SUCCESS);
	assert.equal(hooked.procedureAddress, 0x12345678);
	assert.equal(mem.readU32(iatAddr + 4), 0x12345678);

	// Disable thread callouts on app.exe, then run LdrShutdownThread & LdrShutdownProcess
	assert.equal(ldr.LdrDisableThreadCalloutsForDll(appMod.baseAddress), LdrNtStatus.STATUS_SUCCESS);
	assert.ok((appMod.flags & LDRP_DONT_CALL_FOR_THREADS) !== 0);

	callouts.length = 0;
	ldr.LdrShutdownThread();
	assert.deepEqual(callouts, ['user32.dll:thread_detach']);

	callouts.length = 0;
	ldr.LdrShutdownProcess();
	assert.deepEqual(callouts, ['user32.dll:process_detach', 'app.exe:process_detach']);
	assert.equal(ldr.isProcessShuttingDown(), true);
});

// =============================================================================
// Part 2: NtdllCrt tests
// =============================================================================

test('5. NtdllCrt: memory ops (memcpy, memmove overlap, memset, memcmp, memchr)', () => {
	const mem = new FlatCrtMemory(64 * 1024);
	const crt = new NtdllCrt(mem);

	writeA(mem, 0x100, 'ABCDEFGHIJ');
	crt.memcpy(0x200, 0x100, 10);
	assert.equal(readA(mem, 0x200, 10), 'ABCDEFGHIJ');
	assert.equal(crt.memcmp(0x100, 0x200, 10), 0);

	// Overlapping memmove forward (dst > src)
	crt.memmove(0x202, 0x200, 6);
	assert.equal(readA(mem, 0x200, 10), 'ABABCDEFII'.replace('II', 'IJ'));

	// Overlapping memmove backward (dst < src)
	writeA(mem, 0x300, '0123456789');
	crt.memmove(0x300, 0x303, 5);
	assert.equal(readA(mem, 0x300, 10), '3456756789');

	// memset + memchr + memcmp
	crt.memset(0x400, 0x5a, 8);
	assert.equal(mem.readU8(0x400), 0x5a);
	assert.equal(mem.readU8(0x407), 0x5a);
	mem.writeU8(0x405, 0x21);
	assert.equal(crt.memchr(0x400, 0x21, 8), 0x405);
	assert.equal(crt.memchr(0x400, 0x99, 8), 0);
	assert.ok(crt.memcmp(0x400, 0x405, 1) > 0);
});

test('6. NtdllCrt: narrow & wide string operations and ctype helpers', () => {
	const mem = new FlatCrtMemory(64 * 1024);
	const crt = new NtdllCrt(mem);

	// Narrow strings
	const s1 = writeA(mem, 0x100, 'Hello');
	const s2 = writeA(mem, 0x120, 'hello');
	const s3 = writeA(mem, 0x140, ' World!');
	assert.equal(crt.strlen(s1), 5);
	assert.equal(crt.strnlen(s1, 3), 3);
	assert.equal(crt.strnlen(s1, 20), 5);
	assert.ok(crt.strcmp(s1, s2) < 0);
	assert.equal(crt._stricmp(s1, s2), 0);
	assert.equal(crt.strncmp(s1, writeA(mem, 0x160, 'Helium'), 3), 0);
	assert.equal(crt._strnicmp(s1, writeA(mem, 0x180, 'heLIUM'), 3), 0);

	const buf = 0x200;
	crt.strcpy(buf, s1);
	crt.strcat(buf, s3);
	assert.equal(readA(mem, buf), 'Hello World!');
	crt.strncat(buf, writeA(mem, 0x1a0, '12345'), 3);
	assert.equal(readA(mem, buf), 'Hello World!123');

	// strncpy zero-pads remainder
	crt.memset(0x240, 0xff, 10);
	crt.strncpy(0x240, writeA(mem, 0x1c0, 'abc'), 6);
	assert.equal(readA(mem, 0x240), 'abc');
	assert.equal(mem.readU8(0x243), 0);
	assert.equal(mem.readU8(0x244), 0);
	assert.equal(mem.readU8(0x245), 0);
	assert.equal(mem.readU8(0x246), 0xff);

	assert.equal(crt.strchr(buf, 'o'.charCodeAt(0)), buf + 4);
	assert.equal(crt.strrchr(buf, 'o'.charCodeAt(0)), buf + 7);
	assert.equal(crt.strstr(buf, writeA(mem, 0x1d0, 'World')), buf + 6);
	assert.equal(crt.strstr(buf, writeA(mem, 0x1e0, 'Missing')), 0);

	// Wide strings
	const w1 = writeW(mem, 0x400, 'VibeOS');
	const w2 = writeW(mem, 0x440, 'vibeos');
	const w3 = writeW(mem, 0x480, ' NT');
	assert.equal(crt.wcslen(w1), 6);
	assert.equal(crt.wcsnlen(w1, 4), 4);
	assert.ok(crt.wcscmp(w1, w2) < 0);
	assert.equal(crt._wcsicmp(w1, w2), 0);
	assert.equal(crt.wcsncmp(w1, writeW(mem, 0x4c0, 'VibeX'), 4), 0);
	assert.equal(crt._wcsnicmp(w1, writeW(mem, 0x500, 'vIbEx'), 4), 0);

	const wbuf = 0x600;
	crt.wcscpy(wbuf, w1);
	crt.wcscat(wbuf, w3);
	assert.equal(readW(mem, wbuf), 'VibeOS NT');
	crt.wcsncat(wbuf, writeW(mem, 0x540, '6.1.7601'), 3);
	assert.equal(readW(mem, wbuf), 'VibeOS NT6.1');

	crt.wcsncpy(0x700, writeW(mem, 0x580, 'hi'), 5);
	assert.equal(readW(mem, 0x700), 'hi');
	assert.equal(mem.readU16(0x704), 0);
	assert.equal(mem.readU16(0x708), 0);

	assert.equal(crt.wcschr(wbuf, 'N'.charCodeAt(0)), wbuf + 7 * 2);
	assert.equal(crt.wcsrchr(wbuf, 'i'.charCodeAt(0)), wbuf + 1 * 2);
	assert.equal(crt.wcsstr(wbuf, writeW(mem, 0x5c0, 'OS NT')), wbuf + 4 * 2);

	// ctype
	assert.equal(crt.tolower('Z'.charCodeAt(0)), 'z'.charCodeAt(0));
	assert.equal(crt.toupper('a'.charCodeAt(0)), 'A'.charCodeAt(0));
	assert.equal(crt.towlower('G'.charCodeAt(0)), 'g'.charCodeAt(0));
	assert.equal(crt.towupper('g'.charCodeAt(0)), 'G'.charCodeAt(0));
	assert.equal(crt.isdigit('7'.charCodeAt(0)), 1);
	assert.equal(crt.isdigit('a'.charCodeAt(0)), 0);
	assert.equal(crt.isxdigit('f'.charCodeAt(0)), 1);
	assert.equal(crt.isalpha('Q'.charCodeAt(0)), 1);
	assert.equal(crt.isalnum('9'.charCodeAt(0)), 1);
	assert.equal(crt.isspace('\t'.charCodeAt(0)), 1);
});

test('7. NtdllCrt: numeric conversions (atoi, _atoi64, _wtoi, strtol/wcstoul, _itoa/_ultow)', () => {
	const mem = new FlatCrtMemory(64 * 1024);
	const crt = new NtdllCrt(mem);

	assert.equal(crt.atoi(writeA(mem, 0x100, '  -42xyz')), -42);
	assert.equal(crt.atol(writeA(mem, 0x120, '+12345')), 12345);
	assert.equal(crt._atoi64(writeA(mem, 0x140, '9223372036854775000')), 9223372036854775000n);
	assert.equal(crt._wtoi(writeW(mem, 0x180, ' -987')), -987);
	assert.equal(crt._wtol(writeW(mem, 0x1c0, '65536')), 65536);

	const endPtrAddr = 0x200;
	const hexAddr = writeA(mem, 0x220, '0x1aF_rest');
	assert.equal(crt.strtol(hexAddr, endPtrAddr, 0), 0x1af);
	assert.equal(mem.readU32(endPtrAddr), hexAddr + 5);

	const uHex = writeA(mem, 0x240, '0xFFFFFFFF');
	assert.equal(crt.strtoul(uHex, 0, 16), 0xffffffff);

	const wOct = writeW(mem, 0x280, '0755!');
	assert.equal(crt.wcstol(wOct, endPtrAddr, 0), 0o755);
	assert.equal(mem.readU32(endPtrAddr), wOct + 4 * 2);
	assert.equal(crt.wcstoul(writeW(mem, 0x2c0, 'deadbeef'), 0, 16), 0xdeadbeef);

	crt._itoa(-1234, 0x300, 10);
	assert.equal(readA(mem, 0x300), '-1234');
	crt._itoa(0xbeef, 0x320, 16);
	assert.equal(readA(mem, 0x320), 'beef');
	crt._itow(-99, 0x340, 10);
	assert.equal(readW(mem, 0x340), '-99');
	crt._ultoa(0xdeadbeef, 0x380, 16);
	assert.equal(readA(mem, 0x380), 'deadbeef');
	crt._ultow(4294967295, 0x3c0, 10);
	assert.equal(readW(mem, 0x3c0), '4294967295');
});

test('8. NtdllCrt: formatted _vsnprintf, _snprintf, sprintf, _snwprintf, _vsnwprintf', () => {
	const mem = new FlatCrtMemory(64 * 1024);
	const crt = new NtdllCrt(mem);

	const narrowName = writeA(mem, 0x100, 'ntdll');
	const wideName = writeW(mem, 0x140, 'kernel32');

	// Narrow formatting with width, zero-pad, left-align, precision, %p, %ls, %I64d, %I64x
	const outA = 0x200;
	const n1 = crt._vsnprintf(
		outA,
		256,
		'[%05d] [%-6s] [%.4ls] 0x%X %p %I64d %I64x %c %%',
		[42, narrowName, wideName, 0xab, 0x76001234, -9000000000000n, 0x123456789abcdef0n, 'Z'.charCodeAt(0)],
	);
	assert.equal(
		readA(mem, outA),
		'[00042] [ntdll ] [kern] 0xAB 76001234 -9000000000000 123456789abcdef0 Z %',
	);
	assert.equal(n1, readA(mem, outA).length);

	// Truncation returns -1 in _snprintf
	const truncRet = crt._snprintf(0x400, 5, 'HelloWorld');
	assert.equal(truncRet, -1);
	assert.equal(readA(mem, 0x400, 5), 'Hello');

	// Wide formatting with %s (wide), %S (narrow), %hs (narrow), %llu, %08X
	const outW = 0x500;
	const n2 = crt._snwprintf(
		outW,
		256,
		'%s:%S:%hs:%llu:%08X:%s',
		wideName,
		narrowName,
		narrowName,
		18446744073709551615n,
		0x1234,
		0,
	);
	assert.equal(readW(mem, outW), 'kernel32:ntdll:ntdll:18446744073709551615:00001234:(null)');
	assert.equal(n2, readW(mem, outW).length);

	// Wide truncation
	const truncW = crt._vsnwprintf(0x800, 4, 'ABCDEFG', []);
	assert.equal(truncW, -1);
	assert.equal(readW(mem, 0x800, 4), 'ABCD');

	// sprintf & swprintf
	assert.equal(crt.sprintf(0x900, '%i/%u', -7, 0xffffffff), 13);
	assert.equal(readA(mem, 0x900), '-7/4294967295');
	assert.equal(crt.swprintf(0x980, '%C-%c', 'A'.charCodeAt(0), 'B'.charCodeAt(0)), 3);
	assert.equal(readW(mem, 0x980), 'A-B');
});

test('9. NtdllCrt: qsort and bsearch on guest arrays', () => {
	const mem = new FlatCrtMemory(64 * 1024);
	const crt = new NtdllCrt(mem);

	const arrBase = 0x1000;
	const values = [42, -5, 100, 0, 7, -5, 19];
	for (let i = 0; i < values.length; i++) {
		mem.writeU32(arrBase + i * 4, values[i] >>> 0);
	}

	const cmpI32 = (a, b) => {
		const va = mem.readU32(a) | 0;
		const vb = mem.readU32(b) | 0;
		return va < vb ? -1 : va > vb ? 1 : 0;
	};

	crt.qsort(arrBase, values.length, 4, cmpI32);

	const sorted = [];
	for (let i = 0; i < values.length; i++) {
		sorted.push(mem.readU32(arrBase + i * 4) | 0);
	}
	assert.deepEqual(sorted, [-5, -5, 0, 7, 19, 42, 100]);

	// bsearch hit
	const keyAddr = 0x1200;
	mem.writeU32(keyAddr, 19);
	const foundAddr = crt.bsearch(keyAddr, arrBase, values.length, 4, cmpI32);
	assert.equal(foundAddr, arrBase + 4 * 4);
	assert.equal(mem.readU32(foundAddr) | 0, 19);

	// bsearch miss
	mem.writeU32(keyAddr, 55);
	assert.equal(crt.bsearch(keyAddr, arrBase, values.length, 4, cmpI32), 0);
});

test('10. NtdllCrt: 64-bit x86 MSVC/NTDLL math intrinsics (_allmul, _alldiv, _aulldiv, _allshr, _alldvrm, etc.)', () => {
	const mem = new FlatCrtMemory(4096);
	const crt = new NtdllCrt(mem);

	// _allmul
	assert.equal(crt._allmul(1_000_000_000n, 3_000_000_000n), 3_000_000_000_000_000_000n);
	assert.equal(crt._allmul(-123456789n, 987654321n), -121932631112635269n);

	// _alldiv & _allrem
	assert.equal(crt._alldiv(-100_000_000_007n, 10n), -10_000_000_000n);
	assert.equal(crt._allrem(-100_000_000_007n, 10n), -7n);
	assert.equal(crt._alldiv(-0x8000_0000_0000_0000n, -1n), -0x8000_0000_0000_0000n);
	assert.equal(crt._allrem(-0x8000_0000_0000_0000n, -1n), 0n);

	// _aulldiv & _aullrem (high bit set treated as unsigned)
	assert.equal(crt._aulldiv(0xffff_ffff_ffff_ffffn, 2n), 0x7fff_ffff_ffff_ffffn);
	assert.equal(crt._aullrem(0xffff_ffff_ffff_ffffn, 16n), 15n);

	// _allshl, _allshr, _aullshr
	assert.equal(crt._allshl(1n, 40), 0x100_0000_0000n);
	assert.equal(crt._allshl(1n, 64), 0n);
	assert.equal(crt._allshr(-16n, 2), -4n);
	assert.equal(crt._allshr(-16n, 64), -1n);
	assert.equal(crt._allshr(16n, 64), 0n);
	assert.equal(crt._aullshr(0x8000_0000_0000_0000n, 1), 0x4000_0000_0000_0000n);
	assert.equal(crt._aullshr(0xffff_ffff_ffff_ffffn, 64), 0n);

	// _alldvrm & _aulldvrm
	assert.deepEqual(crt._alldvrm(-1000n, 33n), { quotient: -30n, remainder: -10n });
	assert.deepEqual(crt._aulldvrm(0x1_0000_0005n, 0x10000n), {
		quotient: 0x10000n,
		remainder: 5n,
	});

	// join64 / split64 register-pair helpers
	const joined = join64(0x89abcdef, 0x01234567);
	assert.equal(joined, 0x0123456789abcdefn);
	assert.deepEqual(split64(joined), { lo: 0x89abcdef, hi: 0x01234567 });

	// Division by zero throws RangeError
	assert.throws(() => crt._alldiv(10n, 0n), RangeError);
	assert.throws(() => crt._aulldiv(10n, 0n), RangeError);
});
