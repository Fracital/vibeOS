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
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const {
	ModernWin32DllPack,
	resolveApiSetDll,
	S_OK,
	S_FALSE,
	E_OUTOFMEMORY,
	RPC_S_OK,
	RPC_S_INVALID_STRING_UUID,
	SEC_E_OK,
	CRYPT_STRING_BASE64,
	CRYPT_STRING_NOCRLF,
	CRYPT_STRING_HEXRAW,
	CR_SUCCESS,
	HIDP_STATUS_SUCCESS,
	ERROR_SUCCESS,
} = await import('./modernWin32Dlls.ts');

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const pack = new ModernWin32DllPack({ imports, ...options });

	function callStdcall(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		const handled = pack.dispatch(cpu, dll, fn);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_1000, `${dll}!${fn} should return to caller`);
		assert.equal(cpu.esp, espBefore, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	}

	function callCdecl(dll, fn, args = []) {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_2000);
		const handled = pack.dispatch(cpu, dll, fn);
		assert.equal(handled, true, `Expected ${dll}!${fn} to be dispatched`);
		assert.equal(cpu.eip, 0x0040_2000, `${dll}!${fn} should return to caller`);
		const expectedEsp = (espBefore - args.length * 4) >>> 0;
		assert.equal(cpu.esp, expectedEsp, `${dll}!${fn} cdecl stack balance mismatch`);
		cpu.esp = espBefore;
		return cpu.eax >>> 0;
	}

	function callCdecl64(dll, fn, args = []) {
		const low = callCdecl(dll, fn, args);
		const high = cpu.edx >>> 0;
		return (BigInt(high) << 32n) | BigInt(low);
	}

	function callCom(objAddr, slotIndex, extraArgs = []) {
		const vtableAddr = mem.readU32(objAddr);
		const thunkAddr = mem.readU32(vtableAddr + slotIndex * 4);
		const entry = imports.resolve(thunkAddr);
		assert.ok(entry, `COM vtable slot ${slotIndex} did not resolve to a registered thunk`);
		return callStdcall(entry.dllName, entry.funcName, [objAddr, ...extraArgs]);
	}

	return { mem, cpu, imports, pack, callStdcall, callCdecl, callCdecl64, callCom };
}

test('resolveApiSetDll maps Windows API-Set forwarders to canonical HLE DLLs', () => {
	assert.equal(resolveApiSetDll('api-ms-win-crt-runtime-l1-1-0.dll'), 'msvcrt.dll');
	assert.equal(resolveApiSetDll('API-MS-WIN-CRT-HEAP-L1-1-0.DLL'), 'msvcrt.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-shlwapi-legacy-l1-1-0.dll'), 'shlwapi.dll');
	assert.equal(resolveApiSetDll('api-ms-win-downlevel-shlwapi-l1-1-0.dll'), 'shlwapi.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-registry-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-security-base-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-eventing-provider-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-service-management-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-com-l1-1-0.dll'), 'ole32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-downlevel-ole32-l1-1-0.dll'), 'ole32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-version-l1-1-0.dll'), 'version.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-psapi-l1-1-0.dll'), 'psapi.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-synch-l1-2-0.dll'), 'kernel32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-downlevel-kernel32-l2-1-0.dll'), 'kernel32.dll');
	assert.equal(resolveApiSetDll('ext-ms-win-ntuser-window-l1-1-0.dll'), 'user32.dll');
	// Non-API-set names remain unchanged
	assert.equal(resolveApiSetDll('user32.dll'), 'user32.dll');
	assert.equal(resolveApiSetDll('Kernel32.DLL'), 'Kernel32.DLL');
	assert.equal(resolveApiSetDll('my_custom.dll'), 'my_custom.dll');
});

test('rpcrt4.dll UuidCreate, UuidToStringW, UuidFromStringW, UuidEqual, UuidIsNil, RpcStringFreeW', () => {
	const { mem, callStdcall } = createHarness();
	const uuid1 = mem.heapAlloc(16, true);
	const uuid2 = mem.heapAlloc(16, true);
	const strPtrOut = mem.heapAlloc(4, true);
	const statusOut = mem.heapAlloc(4, true);

	// Nil check before creation
	assert.equal(callStdcall('rpcrt4.dll', 'UuidIsNil', [uuid1, statusOut]), 1);
	assert.equal(mem.readU32(statusOut), RPC_S_OK);

	// Generate UUID v4
	assert.equal(callStdcall('rpcrt4.dll', 'UuidCreate', [uuid1]), RPC_S_OK);
	assert.equal(callStdcall('rpcrt4.dll', 'UuidIsNil', [uuid1, statusOut]), 0);

	// Format to UTF-16LE string
	assert.equal(callStdcall('rpcrt4.dll', 'UuidToStringW', [uuid1, strPtrOut]), RPC_S_OK);
	const wstrAddr = mem.readU32(strPtrOut);
	assert.ok(wstrAddr !== 0);
	const uuidStr = mem.readWString(wstrAddr, 64);
	assert.match(uuidStr, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

	// Parse back and verify equality
	assert.equal(callStdcall('rpcrt4.dll', 'UuidFromStringW', [wstrAddr, uuid2]), RPC_S_OK);
	assert.equal(callStdcall('rpcrt4.dll', 'UuidEqual', [uuid1, uuid2, statusOut]), 1);
	assert.equal(callStdcall('rpcrt4.dll', 'UuidCompare', [uuid1, uuid2, statusOut]), 0);

	// Invalid UUID string returns RPC_S_INVALID_STRING_UUID
	const badStr = mem.allocStaticStringA('not-a-uuid');
	assert.equal(callStdcall('rpcrt4.dll', 'UuidFromStringA', [badStr, uuid2]), RPC_S_INVALID_STRING_UUID);

	// Free RPC string
	assert.equal(callStdcall('rpcrt4.dll', 'RpcStringFreeW', [strPtrOut]), RPC_S_OK);
	assert.equal(mem.readU32(strPtrOut), 0);
});

test('crypt32.dll CryptProtectData and CryptUnprotectData DPAPI round-trip with entropy and description', () => {
	const { mem, callStdcall } = createHarness();
	const secret = new TextEncoder().encode('Supermium-DPAPI-Secret-Key-12345!');
	const entropyBytes = new TextEncoder().encode('extra-salt');
	const wrongEntropyBytes = new TextEncoder().encode('wrong-salt');

	const secretBuf = mem.heapAlloc(secret.length, false);
	mem.writeBytes(secretBuf, secret);
	const inBlob = mem.heapAlloc(8, true);
	mem.writeU32(inBlob, secret.length);
	mem.writeU32(inBlob + 4, secretBuf);

	const entBuf = mem.heapAlloc(entropyBytes.length, false);
	mem.writeBytes(entBuf, entropyBytes);
	const entBlob = mem.heapAlloc(8, true);
	mem.writeU32(entBlob, entropyBytes.length);
	mem.writeU32(entBlob + 4, entBuf);

	const wrongEntBuf = mem.heapAlloc(wrongEntropyBytes.length, false);
	mem.writeBytes(wrongEntBuf, wrongEntropyBytes);
	const wrongEntBlob = mem.heapAlloc(8, true);
	mem.writeU32(wrongEntBlob, wrongEntropyBytes.length);
	mem.writeU32(wrongEntBlob + 4, wrongEntBuf);

	const descrIn = mem.allocStaticStringW('Browser Cookie Key');
	const protectedBlob = mem.heapAlloc(8, true);
	const unprotectedBlob = mem.heapAlloc(8, true);
	const descrOutPtr = mem.heapAlloc(4, true);

	assert.equal(
		callStdcall('crypt32.dll', 'CryptProtectData', [inBlob, descrIn, entBlob, 0, 0, 0, protectedBlob]),
		1,
	);
	const encLen = mem.readU32(protectedBlob);
	const encPtr = mem.readU32(protectedBlob + 4);
	assert.ok(encLen > secret.length);
	assert.ok(encPtr !== 0);

	// Wrong entropy must fail integrity check
	assert.equal(
		callStdcall('crypt32.dll', 'CryptUnprotectData', [protectedBlob, 0, wrongEntBlob, 0, 0, 0, unprotectedBlob]),
		0,
	);

	// Matching entropy succeeds and recovers plaintext + description
	assert.equal(
		callStdcall('crypt32.dll', 'CryptUnprotectData', [protectedBlob, descrOutPtr, entBlob, 0, 0, 0, unprotectedBlob]),
		1,
	);
	const decLen = mem.readU32(unprotectedBlob);
	const decPtr = mem.readU32(unprotectedBlob + 4);
	assert.equal(decLen, secret.length);
	assert.deepEqual(mem.readBytes(decPtr, decLen), secret);
	assert.equal(mem.readWString(mem.readU32(descrOutPtr), 128), 'Browser Cookie Key');
});

test('crypt32.dll CryptBinaryToStringA and CryptStringToBinaryA base64 & hex round-trip', () => {
	const { mem, callStdcall } = createHarness();
	const payload = new Uint8Array([0x00, 0x01, 0x02, 0xfe, 0xff, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
	const binIn = mem.heapAlloc(payload.length, false);
	mem.writeBytes(binIn, payload);
	const cchPtr = mem.heapAlloc(4, true);

	// Query required base64 string length
	const flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
	assert.equal(callStdcall('crypt32.dll', 'CryptBinaryToStringA', [binIn, payload.length, flags, 0, cchPtr]), 1);
	const neededChars = mem.readU32(cchPtr);
	assert.ok(neededChars > payload.length);

	// Encode to base64
	const strBuf = mem.heapAlloc(neededChars, true);
	assert.equal(callStdcall('crypt32.dll', 'CryptBinaryToStringA', [binIn, payload.length, flags, strBuf, cchPtr]), 1);
	const b64 = mem.readCString(strBuf, neededChars);
	assert.equal(b64, Buffer.from(payload).toString('base64'));
	assert.equal(mem.readU32(cchPtr), b64.length);

	// Decode base64 back to binary
	const cbBinPtr = mem.heapAlloc(4, true);
	assert.equal(callStdcall('crypt32.dll', 'CryptStringToBinaryA', [strBuf, 0, CRYPT_STRING_BASE64, 0, cbBinPtr, 0, 0]), 1);
	assert.equal(mem.readU32(cbBinPtr), payload.length);

	const binOut = mem.heapAlloc(payload.length, true);
	assert.equal(callStdcall('crypt32.dll', 'CryptStringToBinaryA', [strBuf, 0, CRYPT_STRING_BASE64, binOut, cbBinPtr, 0, 0]), 1);
	assert.deepEqual(mem.readBytes(binOut, payload.length), payload);

	// Hex round-trip
	assert.equal(callStdcall('crypt32.dll', 'CryptBinaryToStringA', [binIn, payload.length, CRYPT_STRING_HEXRAW, 0, cchPtr]), 1);
	const hexBuf = mem.heapAlloc(mem.readU32(cchPtr), true);
	assert.equal(callStdcall('crypt32.dll', 'CryptBinaryToStringA', [binIn, payload.length, CRYPT_STRING_HEXRAW, hexBuf, cchPtr]), 1);
	assert.equal(mem.readCString(hexBuf, 64), '000102feff48656c6c6f');
});

test('crypt32.dll certificate store enumeration and chain verification', () => {
	const { mem, callStdcall } = createHarness();
	const rootName = mem.allocStaticStringW('ROOT');
	const store = callStdcall('crypt32.dll', 'CertOpenSystemStoreW', [0, rootName]);
	assert.ok(store !== 0);

	const cert = callStdcall('crypt32.dll', 'CertEnumCertificatesInStore', [store, 0]);
	assert.ok(cert !== 0);

	const nameBuf = mem.heapAlloc(128, true);
	const chars = callStdcall('crypt32.dll', 'CertGetNameStringW', [cert, 4, 0, 0, nameBuf, 64]);
	assert.ok(chars > 1);
	assert.ok(mem.readWString(nameBuf, 64).includes('vibeOS'));

	const chainPtrOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('crypt32.dll', 'CertGetCertificateChain', [0, cert, 0, store, 0, 0, 0, chainPtrOut]), 1);
	const chainAddr = mem.readU32(chainPtrOut);
	assert.ok(chainAddr !== 0);

	const policyStatus = mem.heapAlloc(16, true);
	mem.writeU32(policyStatus, 16);
	mem.writeU32(policyStatus + 4, 0x1234);
	assert.equal(callStdcall('crypt32.dll', 'CertVerifyCertificateChainPolicy', [1, chainAddr, 0, policyStatus]), 1);
	assert.equal(mem.readU32(policyStatus + 4), 0);

	callStdcall('crypt32.dll', 'CertFreeCertificateChain', [chainAddr]);
	assert.equal(callStdcall('crypt32.dll', 'CertFreeCertificateContext', [cert]), 1);
	assert.equal(callStdcall('crypt32.dll', 'CertCloseStore', [store, 0]), 1);
});

test('userenv.dll GetUserProfileDirectoryW and CreateEnvironmentBlock', () => {
	const { mem, callStdcall } = createHarness();
	const sizePtr = mem.heapAlloc(4, true);
	mem.writeU32(sizePtr, 0);

	// Size query fails with required length written
	assert.equal(callStdcall('userenv.dll', 'GetUserProfileDirectoryW', [0, 0, sizePtr]), 0);
	const needed = mem.readU32(sizePtr);
	assert.equal(needed, 'C:\\Users\\user'.length + 1);

	const dirBuf = mem.heapAlloc(needed * 2, true);
	assert.equal(callStdcall('userenv.dll', 'GetUserProfileDirectoryW', [0, dirBuf, sizePtr]), 1);
	assert.equal(mem.readWString(dirBuf, needed), 'C:\\Users\\user');

	// Environment block
	const envPtrOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('userenv.dll', 'CreateEnvironmentBlock', [envPtrOut, 0, 0]), 1);
	const envBlock = mem.readU32(envPtrOut);
	assert.ok(envBlock !== 0);
	const firstEntry = mem.readWString(envBlock, 256);
	assert.ok(firstEntry.includes('='), `Expected KEY=VALUE env entry, got ${firstEntry}`);
	assert.equal(callStdcall('userenv.dll', 'DestroyEnvironmentBlock', [envBlock]), 1);
});

test('hid.dll HidD_GetHidGuid, HidD_GetAttributes, HidP_GetCaps', () => {
	const { mem, callStdcall } = createHarness();
	const guidBuf = mem.heapAlloc(16, true);
	callStdcall('hid.dll', 'HidD_GetHidGuid', [guidBuf]);

	// {4D1E55B2-F16F-11CF-88CB-001111000030}
	assert.equal(mem.readU32(guidBuf + 0), 0x4d1e_55b2);
	assert.equal(mem.readU16(guidBuf + 4), 0xf16f);
	assert.equal(mem.readU16(guidBuf + 6), 0x11cf);
	assert.deepEqual(mem.readBytes(guidBuf + 8, 8), new Uint8Array([0x88, 0xcb, 0x00, 0x11, 0x11, 0x00, 0x00, 0x30]));

	const attrBuf = mem.heapAlloc(12, true);
	assert.equal(callStdcall('hid.dll', 'HidD_GetAttributes', [1, attrBuf]), 1);
	assert.equal(mem.readU32(attrBuf), 12);

	const ppData = mem.heapAlloc(4, true);
	assert.equal(callStdcall('hid.dll', 'HidD_GetPreparsedData', [1, ppData]), 1);
	const preparsed = mem.readU32(ppData);
	assert.ok(preparsed !== 0);

	const capsBuf = mem.heapAlloc(64, true);
	assert.equal(callStdcall('hid.dll', 'HidP_GetCaps', [preparsed, capsBuf]), HIDP_STATUS_SUCCESS);
	assert.equal(mem.readU16(capsBuf + 2), 1); // Generic Desktop usage page
	assert.equal(callStdcall('hid.dll', 'HidD_FreePreparsedData', [preparsed]), 1);
});

test('urlmon.dll ObtainUserAgentString, IsValidURL, FindMimeFromData, CoInternetCreateSecurityManager', () => {
	const { mem, callStdcall, callCom } = createHarness();
	const cbSizePtr = mem.heapAlloc(4, true);
	mem.writeU32(cbSizePtr, 4);

	// Buffer too small returns E_OUTOFMEMORY and writes required length
	assert.equal(callStdcall('urlmon.dll', 'ObtainUserAgentString', [0, 0, cbSizePtr]), E_OUTOFMEMORY);
	const needed = mem.readU32(cbSizePtr);
	assert.ok(needed > 20);

	const uaBuf = mem.heapAlloc(needed, true);
	assert.equal(callStdcall('urlmon.dll', 'ObtainUserAgentString', [0, uaBuf, cbSizePtr]), S_OK);
	const ua = mem.readCString(uaBuf, needed);
	assert.ok(ua.startsWith('Mozilla/5.0'), `Unexpected User-Agent: ${ua}`);

	// IsValidURL
	const validUrl = mem.allocStaticStringW('https://example.com/index.html');
	const invalidUrl = mem.allocStaticStringW('not a url');
	assert.equal(callStdcall('urlmon.dll', 'IsValidURL', [0, validUrl, 0]), S_OK);
	assert.equal(callStdcall('urlmon.dll', 'IsValidURL', [0, invalidUrl, 0]), S_FALSE);

	// FindMimeFromData
	const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html></html>');
	const htmlBuf = mem.heapAlloc(htmlBytes.length, false);
	mem.writeBytes(htmlBuf, htmlBytes);
	const mimeOutPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('urlmon.dll', 'FindMimeFromData', [0, 0, htmlBuf, htmlBytes.length, 0, 0, mimeOutPtr, 0]),
		S_OK,
	);
	assert.equal(mem.readWString(mem.readU32(mimeOutPtr), 64), 'text/html');

	// CoInternetCreateSecurityManager COM MapUrlToZone (slot 5)
	const ppSM = mem.heapAlloc(4, true);
	assert.equal(callStdcall('urlmon.dll', 'CoInternetCreateSecurityManager', [0, ppSM, 0]), S_OK);
	const smObj = mem.readU32(ppSM);
	const zoneOut = mem.heapAlloc(4, true);
	assert.equal(callCom(smObj, 5, [validUrl, zoneOut, 0]), S_OK);
	assert.equal(mem.readU32(zoneOut), 3); // URLZONE_INTERNET
	callCom(smObj, 2); // Release
});

test('uiautomationcore.dll UiaClientsAreListening, UiaHostProviderFromHwnd, UiaLookupId', () => {
	const { mem, callStdcall } = createHarness();
	assert.equal(callStdcall('uiautomationcore.dll', 'UiaClientsAreListening', []), 0);

	const ppProv = mem.heapAlloc(4, true);
	assert.equal(callStdcall('uiautomationcore.dll', 'UiaHostProviderFromHwnd', [0x1234, ppProv]), S_OK);
	assert.ok(mem.readU32(ppProv) !== 0);

	const guid = mem.heapAlloc(16, true);
	mem.writeU32(guid, 0x1122_3344);
	const id1 = callStdcall('uiautomationcore.dll', 'UiaLookupId', [1, guid]);
	const id2 = callStdcall('uiautomationcore.dll', 'UiaLookupId', [1, guid]);
	assert.ok(id1 > 0);
	assert.equal(id1, id2);
});

test('secur32.dll, ncrypt.dll, cfgmgr32.dll, propsys.dll, oleacc.dll basic workflows', () => {
	const { mem, callStdcall, callCom } = createHarness();

	// secur32 / sspicli
	const pkgCount = mem.heapAlloc(4, true);
	const pkgInfoPtr = mem.heapAlloc(4, true);
	assert.equal(callStdcall('sspicli.dll', 'EnumerateSecurityPackagesW', [pkgCount, pkgInfoPtr]), SEC_E_OK);
	assert.ok(mem.readU32(pkgCount) >= 3);
	assert.equal(callStdcall('secur32.dll', 'FreeContextBuffer', [mem.readU32(pkgInfoPtr)]), SEC_E_OK);

	// ncrypt
	const hProvOut = mem.heapAlloc(4, true);
	const hKeyOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('ncrypt.dll', 'NCryptOpenStorageProvider', [hProvOut, 0, 0]), ERROR_SUCCESS);
	const hProv = mem.readU32(hProvOut);
	const alg = mem.allocStaticStringW('RSA');
	const keyName = mem.allocStaticStringW('test-key');
	assert.equal(callStdcall('ncrypt.dll', 'NCryptCreatePersistedKey', [hProv, hKeyOut, alg, keyName, 0, 0]), ERROR_SUCCESS);
	const hKey = mem.readU32(hKeyOut);
	assert.equal(callStdcall('ncrypt.dll', 'NCryptFinalizeKey', [hKey, 0]), ERROR_SUCCESS);
	const sigLenOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('ncrypt.dll', 'NCryptSignHash', [hKey, 0, 0, 0, 0, 0, sigLenOut, 0]), ERROR_SUCCESS);
	assert.equal(mem.readU32(sigLenOut), 256);
	assert.equal(callStdcall('ncrypt.dll', 'NCryptFreeObject', [hKey]), ERROR_SUCCESS);

	// cfgmgr32
	const listSizeOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('cfgmgr32.dll', 'CM_Get_Device_Interface_List_SizeW', [listSizeOut, 0, 0, 0]), CR_SUCCESS);
	assert.equal(mem.readU32(listSizeOut), 1);

	// propsys + IPropertyStore COM
	const pkey = mem.heapAlloc(20, true);
	const propName = mem.allocStaticStringW('System.AppUserModel.ID');
	assert.equal(callStdcall('propsys.dll', 'PSGetPropertyKeyFromName', [propName, pkey]), S_OK);
	const pvIn = mem.heapAlloc(16, true);
	const pvVal = mem.allocStaticStringW('Supermium.Browser');
	assert.equal(callStdcall('propsys.dll', 'InitPropVariantFromString', [pvVal, pvIn]), S_OK);
	const ppStore = mem.heapAlloc(4, true);
	assert.equal(callStdcall('propsys.dll', 'PSCreateMemoryPropertyStore', [0, ppStore]), S_OK);
	const storeObj = mem.readU32(ppStore);
	assert.equal(callCom(storeObj, 6, [pkey, pvIn]), S_OK); // SetValue
	const pvOut = mem.heapAlloc(16, true);
	assert.equal(callCom(storeObj, 5, [pkey, pvOut]), S_OK); // GetValue
	const strAllocOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('propsys.dll', 'PropVariantToStringAlloc', [pvOut, strAllocOut]), S_OK);
	assert.equal(mem.readWString(mem.readU32(strAllocOut), 128), 'Supermium.Browser');
	callCom(storeObj, 2); // Release

	// oleacc
	const ppAcc = mem.heapAlloc(4, true);
	assert.equal(callStdcall('oleacc.dll', 'AccessibleObjectFromWindow', [0x100, 0, 0, ppAcc]), S_OK);
	assert.ok(mem.readU32(ppAcc) !== 0);
	assert.equal(callStdcall('oleacc.dll', 'GetProcessHandleFromHwnd', [0x100]), 0xffff_ffff);
});

test('msvcp140.dll and vcruntime140.dll concurrency, perf counter, mutex, and exception helpers', () => {
	const { mem, cpu, callCdecl, callCdecl64, callStdcall } = createHarness({ hardwareConcurrency: 8 });

	assert.equal(callCdecl('msvcp140.dll', '_Thrd_hardware_concurrency'), 8);
	assert.ok(callCdecl('msvcp140.dll', '_Thrd_id') > 0);

	const freq = callCdecl64('msvcp140.dll', '_Query_perf_frequency');
	assert.equal(freq, 10_000_000n);

	const t1 = callCdecl64('msvcp140.dll', '_Query_perf_counter');
	const t2 = callCdecl64('msvcp140.dll', '_Query_perf_counter');
	assert.ok(t1 > 0n);
	assert.ok(t2 >= t1);

	const xticks = callCdecl64('msvcp140.dll', '_Xtime_get_ticks');
	assert.ok(xticks > 1_700_000_000_0000000n);

	// Mutex & condvar lifecycle
	const mtx = mem.heapAlloc(48, true);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_init_in_situ', [mtx, 1]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_lock', [mtx]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_unlock', [mtx]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_destroy_in_situ', [mtx]), 0);

	const cnd = mem.heapAlloc(48, true);
	assert.equal(callCdecl('msvcp140.dll', '_Cnd_init_in_situ', [cnd]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Cnd_signal', [cnd]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Cnd_broadcast', [cnd]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Cnd_destroy_in_situ', [cnd]), 0);

	// Per-thread mutex ownership across cooperative _Cnd_timedwait + noreturn _Throw_Cpp_error
	{
		let activeTid = 1244;
		const mtPack = new ModernWin32DllPack({
			getCurrentThreadId: () => activeTid,
		});
		const mtStack = mem.heapAlloc(0x10000, true);
		const callMt = (fn, args = []) => {
			cpu.esp = (mtStack + 0x8000) >>> 0;
			for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i]);
			cpu.push32(0x12345678);
			assert.equal(mtPack.dispatch(cpu, 'msvcp140.dll', fn), true);
			return cpu.eax >>> 0;
		};
		const sharedMtx = mem.heapAlloc(48, true);
		const sharedCnd = mem.heapAlloc(48, true);
		assert.equal(callMt('_Mtx_init_in_situ', [sharedMtx, 1]), 0);
		assert.equal(callMt('_Cnd_init_in_situ', [sharedCnd]), 0);
		// Worker thread 1244 acquires sharedMtx and yields in _Cnd_timedwait
		activeTid = 1244;
		assert.equal(callMt('_Mtx_lock', [sharedMtx]), 0);
		assert.equal(callMt('_Mtx_current_owns', [sharedMtx]), 1);
		assert.equal(callMt('_Cnd_timedwait', [sharedCnd, sharedMtx, 0]), 0);
		// Main thread 1204 acquires and releases sharedMtx while 1244 is waiting
		activeTid = 1204;
		assert.equal(callMt('_Mtx_lock', [sharedMtx]), 0);
		assert.equal(callMt('_Mtx_unlock', [sharedMtx]), 0);
		assert.equal(callMt('_Mtx_current_owns', [sharedMtx]), 0);
		// Worker thread 1244 resumes and checks _Mtx_current_owns: must STILL be 1!
		activeTid = 1244;
		assert.equal(callMt('_Mtx_current_owns', [sharedMtx]), 1);
		// _Mtx_trylock on a non-recursive mutex held by another tid OR same tid returns _Thrd_busy (2) + WAIT_TIMEOUT (258)
		activeTid = 1204;
		assert.equal(callMt('_Mtx_trylock', [sharedMtx]), 2);
		assert.equal(mtPack.lastError, 258);
		activeTid = 1244;
		assert.equal(callMt('_Mtx_trylock', [sharedMtx]), 2);
		assert.equal(mtPack.lastError, 258);
		assert.equal(callMt('_Mtx_unlock', [sharedMtx]), 0);
		assert.equal(callMt('_Mtx_current_owns', [sharedMtx]), 0);
		// Recursive mutex (_Mtx_recursive = 0x100) allows same-tid _Mtx_trylock
		const recMtx = mem.heapAlloc(48, true);
		assert.equal(callMt('_Mtx_init_in_situ', [recMtx, 0x101]), 0);
		assert.equal(callMt('_Mtx_trylock', [recMtx]), 0);
		assert.equal(callMt('_Mtx_trylock', [recMtx]), 0);
		assert.equal(callMt('_Mtx_unlock', [recMtx]), 0);
		assert.equal(callMt('_Mtx_unlock', [recMtx]), 0);
		// [[noreturn]] ?_Throw_Cpp_error@std@@YAXH@Z routes through onThrowCxxException when provided
		const caughtCalls = [];
		const catchPack = new ModernWin32DllPack({
			getCurrentThreadId: () => 1244,
			onThrowCxxException: (_c, types, msg, src) => {
				caughtCalls.push({ types, msg, src });
				return true;
			},
		});
		cpu.esp = (mtStack + 0x8000) >>> 0;
		cpu.push32(4);
		cpu.push32(0x12345678);
		assert.equal(catchPack.dispatch(cpu, 'msvcp140.dll', '?_Throw_Cpp_error@std@@YAXH@Z'), true);
		assert.equal(caughtCalls.length, 1);
		assert.ok(caughtCalls[0].types.includes('.?AVsystem_error@std@@'));
		// Unhandled [[noreturn]] ?_Throw_Cpp_error@std@@YAXH@Z must throw/halt, never return into 0xCC padding
		assert.throws(
			() => callMt('?_Throw_Cpp_error@std@@YAXH@Z', [4]),
			/\?_Throw_Cpp_error@std@@YAXH@Z\(4\)/,
		);
	}

	// vcruntime140 exception & RTTI helpers
	assert.equal(callCdecl('vcruntime140.dll', '__CxxFrameHandler3', [0, 0, 0, 0]), 1);
	assert.equal(callCdecl('vcruntime140_1.dll', '__CxxFrameHandler4', [0, 0, 0, 0]), 1);
	assert.equal(callCdecl('vcruntime140.dll', '__uncaught_exceptions'), 0);

	const excFrom = mem.heapAlloc(8, true);
	const excTo = mem.heapAlloc(8, true);
	const msgAddr = mem.allocStaticStringA('std::runtime_error');
	mem.writeU32(excFrom, msgAddr);
	mem.writeU8(excFrom + 4, 1);
	callCdecl('vcruntime140.dll', '__std_exception_copy', [excFrom, excTo]);
	const copiedPtr = mem.readU32(excTo);
	assert.ok(copiedPtr !== 0 && copiedPtr !== msgAddr);
	assert.equal(mem.readCString(copiedPtr, 64), 'std::runtime_error');
	callCdecl('vcruntime140.dll', '__std_exception_destroy', [excTo]);
	assert.equal(mem.readU32(excTo), 0);

	// _CxxThrowException is noreturn: an uncaught throw halts at the throw site with a structured GuestExceptionError
	assert.throws(
		() => callStdcall('vcruntime140.dll', '_CxxThrowException', [0x1234, 0]),
		(err) => {
			assert.equal(err.name, 'GuestExceptionError');
			assert.equal(err.code, 0xe06d_7363);
			assert.equal(err.eip, 0x0040_1000);
			assert.equal(err.report.exceptionObject, 0x1234);
			return true;
		},
	);
	cpu.halted = false;
	const curExcSlot = callCdecl('vcruntime140.dll', '__current_exception');
	assert.equal(mem.readU32(curExcSlot), 0x1234);
});

test('resolveApiSetDll routes localregistry, winbrand, and appmodel-shellexecute; oleacc!GetRoleTextW/A works', () => {
	assert.equal(resolveApiSetDll('api-ms-win-core-localregistry-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('API-MS-Win-Core-LocalRegistry-L1-1-1.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('api-ms-win-core-registry-l1-1-0.dll'), 'advapi32.dll');
	assert.equal(resolveApiSetDll('ext-ms-win-branding-winbrand-l1-1-0.dll'), 'winbrand.dll');
	assert.equal(resolveApiSetDll('ext-ms-win-appmodel-shellexecute-l1-1-0.dll'), 'shell32.dll');

	const { mem, callStdcall } = createHarness();
	const lenW = callStdcall('oleacc.dll', 'GetRoleTextW', [43, 0, 0]);
	assert.equal(lenW, 'push button'.length);
	const bufW = mem.heapAlloc(64, true);
	const writtenW = callStdcall('oleacc.dll', 'GetRoleTextW', [43, bufW, 32]);
	assert.equal(writtenW, 'push button'.length);
	assert.equal(mem.readWString(bufW, 32), 'push button');

	const bufA = mem.heapAlloc(64, true);
	const writtenA = callStdcall('oleacc.dll', 'GetRoleTextA', [22, bufA, 32]);
	assert.equal(writtenA, 'tool bar'.length);
	assert.equal(mem.readCString(bufA, 32), 'tool bar');
});

test('msvcrtStdio: swprintf_s, _snwprintf_s, sprintf_s, _snprintf_s, _local_unwind4, and initial environment exports', async () => {
	const { MsvcrtStdio } = await import('./msvcrtStdio.ts');
	const { NtKernel } = await import('../ntoskrnl.ts');
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const stackBase = mem.virtualAlloc(0x0040_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;

	const env = new Map([['PATH', 'C:\\Windows\\System32'], ['OS', 'Windows_NT']]);
	const crt = new MsvcrtStdio({
		kernel: new NtKernel({
			async readFile() { throw new Error('ENOENT'); },
			async readFileBytes() { throw new Error('ENOENT'); },
			async writeFile() {},
			async writeFileBytes() {},
			async exists() { return false; },
			async mkdir() {},
			async readdir() { return []; },
			async stat() { throw new Error('ENOENT'); },
			async unlink() {},
			async rmdir() {},
		}),
		mem,
		env,
	});

	async function callCrt(fn, args = []) {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		cpu.eax = 0xdead_beef;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const ok = await crt.dispatch(cpu, fn);
		assert.equal(ok, true, `${fn} should be handled`);
		assert.equal(cpu.eip >>> 0, retAddr);
		return cpu.eax >>> 0;
	}

	// swprintf_s & _snwprintf_s
	const wbuf = mem.heapAlloc(128, true);
	const wfmt = mem.allocStaticStringW('Val=%d');
	assert.equal(await callCrt('swprintf_s', [wbuf, 64, wfmt, 42]), 6);
	assert.equal(mem.readWString(wbuf, 64), 'Val=42');

	assert.equal(await callCrt('_snwprintf_s', [wbuf, 64, 0xffff_ffff, wfmt, 7]), 5);
	assert.equal(mem.readWString(wbuf, 64), 'Val=7');

	// sprintf_s & _snprintf_s
	const abuf = mem.heapAlloc(128, true);
	const afmt = mem.allocStaticStringA('N=%u');
	assert.equal(await callCrt('sprintf_s', [abuf, 64, afmt, 99]), 4);
	assert.equal(mem.readCString(abuf, 64), 'N=99');

	assert.equal(await callCrt('_snprintf_s', [abuf, 64, 0xffff_ffff, afmt, 5]), 3);
	assert.equal(mem.readCString(abuf, 64), 'N=5');

	// _get_initial_narrow_environment & _get_initial_wide_environment
	const nEnv = await callCrt('_get_initial_narrow_environment');
	assert.notEqual(nEnv, 0);
	assert.equal(mem.readCString(mem.readU32(nEnv), 64), 'PATH=C:\\Windows\\System32');

	const wEnv = await callCrt('_get_initial_wide_environment');
	assert.notEqual(wEnv, 0);
	assert.equal(mem.readWString(mem.readU32(wEnv), 64), 'PATH=C:\\Windows\\System32');

	// _local_unwind4 updates TryLevel to -2 cleanly without crashing
	const cookiePtr = mem.heapAlloc(4, true);
	mem.writeU32(cookiePtr, 0x1234_5678);
	const scopeTable = mem.heapAlloc(64, true);
	mem.writeU32(scopeTable + 16 + 0, (-2) >>> 0); // EnclosingLevel = -2
	mem.writeU32(scopeTable + 16 + 4, 1); // non-zero filter (catch, not finally)
	mem.writeU32(scopeTable + 16 + 8, 0);
	const rn = mem.heapAlloc(24, true);
	mem.writeU32(rn + 8, (scopeTable ^ 0x1234_5678) >>> 0);
	mem.writeU32(rn + 12, 0); // TryLevel = 0
	assert.equal(await callCrt('_local_unwind4', [cookiePtr, rn, (-2) >>> 0]), 0);
	assert.equal(mem.readU32(rn + 12) | 0, -2);
});

test('msvcp140 basic_streambuf ctor, _Init, and swap preserve indirect pointers', () => {
	const { cpu, mem, pack } = createHarness();
	const stackBase = mem.virtualAlloc(0x0080_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;

	function callThiscall(fn, selfPtr, args = []) {
		cpu.ecx = selfPtr >>> 0;
		cpu.esp = initialEsp;
		cpu.eip = 0;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const ok = pack.dispatch(cpu, 'msvcp140.dll', fn);
		assert.equal(ok, true, `${fn} should be handled`);
		assert.equal(cpu.eip >>> 0, retAddr);
		assert.equal(cpu.esp >>> 0, (initialEsp + 4 + args.length * 4) >>> 0);
		return cpu.eax >>> 0;
	}

	const a = mem.heapAlloc(0x40, true);
	const b = mem.heapAlloc(0x40, true);
	// Fill with stack-like garbage so uninitialized indirect pointers are caught
	for (let off = 0; off < 0x38; off += 4) {
		mem.writeU32(a + off, 0x0083_6f51);
		mem.writeU32(b + off, 0x0083_6f51);
	}
	mem.writeU32(a + 0x00, 0x03e3_3e40); // vtable
	mem.writeU32(b + 0x00, 0x03e3_3e44);

	assert.equal(callThiscall('??0?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAE@XZ', a), a);
	assert.equal(callThiscall('??0?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAE@XZ', b), b);
	// vtable preserved
	assert.equal(mem.readU32(a + 0x00), 0x03e3_3e40);
	assert.equal(mem.readU32(b + 0x00), 0x03e3_3e44);
	// All 6 indirect pointers point into the object itself
	for (const [indOff, valOff] of [[0x0c, 0x04], [0x10, 0x08], [0x1c, 0x14], [0x20, 0x18], [0x2c, 0x24], [0x30, 0x28]]) {
		assert.equal(mem.readU32(a + indOff), (a + valOff) >>> 0);
		assert.equal(mem.readU32(a + valOff), 0);
		assert.equal(mem.readU32(b + indOff), (b + valOff) >>> 0);
		assert.equal(mem.readU32(b + valOff), 0);
	}
	assert.equal(mem.readU32(a + 0x34), 0);

	// Populate distinct buffer fields, swap, and confirm indirect pointers stay self-referential
	mem.writeU32(a + 0x04, 0x1111_0001);
	mem.writeU32(a + 0x08, 0x1111_0002);
	mem.writeU32(a + 0x34, 0xaaaa_0001);
	mem.writeU32(b + 0x04, 0x2222_0001);
	mem.writeU32(b + 0x08, 0x2222_0002);
	mem.writeU32(b + 0x34, 0xbbbb_0002);
	assert.equal(callThiscall('?swap@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEXAAV12@@Z', a, [b]), a);
	assert.equal(mem.readU32(a + 0x04), 0x2222_0001);
	assert.equal(mem.readU32(a + 0x08), 0x2222_0002);
	assert.equal(mem.readU32(a + 0x34), 0xbbbb_0002);
	assert.equal(mem.readU32(b + 0x04), 0x1111_0001);
	assert.equal(mem.readU32(b + 0x08), 0x1111_0002);
	assert.equal(mem.readU32(b + 0x34), 0xaaaa_0001);
	assert.equal(mem.readU32(a + 0x0c), (a + 0x04) >>> 0);
	assert.equal(mem.readU32(b + 0x0c), (b + 0x04) >>> 0);

	// _Init resets buffer fields and indirect pointers while preserving vtable and _Plocale
	assert.equal(callThiscall('?_Init@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEXXZ', a), a);
	assert.equal(mem.readU32(a + 0x00), 0x03e3_3e40);
	assert.equal(mem.readU32(a + 0x04), 0);
	assert.equal(mem.readU32(a + 0x0c), (a + 0x04) >>> 0);
	assert.equal(mem.readU32(a + 0x34), 0xbbbb_0002);

	// basic_ios::imbue, ios_base::getloc, basic_ostream::flush, and std::setw
	const locSret = mem.heapAlloc(16, false);
	mem.writeU32(locSret, 0xdead_beef);
	mem.writeU32(locSret + 4, 0x0850_ff18);
	assert.equal(callThiscall('?imbue@?$basic_ios@DU?$char_traits@D@std@@@std@@QAE?AVlocale@2@ABV32@@Z', a, [locSret, b]), locSret);
	assert.equal(mem.readU32(locSret), 0);
	assert.equal(mem.readU32(locSret + 4), 0);

	mem.writeU32(locSret, 0xdead_beef);
	mem.writeU32(locSret + 4, 0x2d74_6f08);
	assert.equal(callThiscall('?getloc@ios_base@std@@QBE?AVlocale@2@XZ', a, [locSret]), locSret);
	assert.equal(mem.readU32(locSret), 0);
	assert.equal(mem.readU32(locSret + 4), 0);

	assert.equal(callThiscall('?flush@?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV12@XZ', a), a);

	const smanip = mem.heapAlloc(16, true);
	cpu.esp = initialEsp;
	mem.writeU32(cpu.esp, retAddr);
	mem.writeU32(cpu.esp + 4, smanip);
	mem.writeU32(cpu.esp + 8, 8);
	mem.writeU32(cpu.esp + 12, 0);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?setw@std@@YA?AU?$_Smanip@_J@1@_J@Z'), true);
	assert.equal(cpu.eax >>> 0, smanip);
	assert.equal(cpu.esp >>> 0, (initialEsp + 4) >>> 0);
	assert.ok(mem.readU32(smanip) !== 0);
	assert.equal(mem.readU32(smanip + 4), 0);
	assert.equal(mem.readU32(smanip + 8), 8);
	assert.equal(mem.readU32(smanip + 12), 0);
});

test('vcruntime140 __std_type_info_hash and msvcrt SSE2 _libm_sse2_*_precise intrinsics', async () => {
	const { mem, callCdecl } = createHarness();
	const ti = mem.heapAlloc(64, true);
	const name = '.?AVexception@std@@';
	for (let i = 0; i < name.length; i++) mem.writeU8(ti + 4 + i, name.charCodeAt(i));
	mem.writeU8(ti + 4 + name.length, 0);
	const h = callCdecl('vcruntime140.dll', '__std_type_info_hash', [ti]);
	let expected = 2166136261 >>> 0;
	for (let i = 1; i < name.length; i++) {
		expected = Math.imul((expected ^ name.charCodeAt(i)) >>> 0, 16777619) >>> 0;
	}
	assert.equal(h, expected);
	assert.equal(callCdecl('vcruntime140.dll', '__std_type_info_hash', [0]), 0);

	const { MsvcrtStdio } = await import('./msvcrtStdio.ts');
	const { NtKernel } = await import('../ntoskrnl.ts');
	const cpu = new X86Cpu(mem);
	const stackBase = mem.virtualAlloc(0x0041_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;
	const crt = new MsvcrtStdio({
		kernel: new NtKernel({
			async readFile() { throw new Error('ENOENT'); },
			async readFileBytes() { throw new Error('ENOENT'); },
			async writeFile() {},
			async exists() { return false; },
			async stat() { throw new Error('ENOENT'); },
			async listDir() { return []; },
			async mkdir() {},
			async deleteFile() {},
		}),
		mem,
		env: new Map(),
		getCwdPosix: () => '/',
		getMainModulePath: () => 'C:\\test.exe',
		getCommandLine: () => 'test.exe',
		onStdout: () => {},
		onStderr: () => {},
		onExit: () => {},
	});

	cpu.esp = initialEsp;
	cpu.eax = 0x1357_9bdf;
	cpu.xmmF64[0] = 10.0;
	cpu.xmmF64[2] = 6.0;
	mem.writeU32(cpu.esp, retAddr);
	assert.equal(await crt.dispatch(cpu, '_libm_sse2_pow_precise'), true);
	assert.equal(cpu.xmmF64[0], 1_000_000.0);
	assert.equal(cpu.eax >>> 0, 0x1357_9bdf);
	assert.equal(cpu.esp >>> 0, (initialEsp + 4) >>> 0);

	cpu.esp = initialEsp;
	cpu.xmmF64[0] = Math.PI / 2;
	mem.writeU32(cpu.esp, retAddr);
	assert.equal(await crt.dispatch(cpu, '_libm_sse2_sin_precise'), true);
	assert.ok(Math.abs(cpu.xmmF64[0] - 1.0) < 1e-12);

	cpu.esp = initialEsp;
	cpu.xmmF64[0] = 0.0;
	mem.writeU32(cpu.esp, retAddr);
	assert.equal(await crt.dispatch(cpu, '_libm_sse2_cos_precise'), true);
	assert.equal(cpu.xmmF64[0], 1.0);
});

test('msvcp140 vbbase ctors pop hidden init-vbbase arg (basic_ostream/istream=3, basic_iostream=2)', () => {
	const { cpu, mem, pack } = createHarness();
	const sp = (mem.virtualAlloc(0x0042_0000, 0x10000) + 0x8000) >>> 0;
	const retAddr = 0x0040_1000;
	const run = (fn, self, args) => {
		cpu.esp = sp;
		cpu.ecx = self;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.equal(pack.dispatch(cpu, 'msvcp140.dll', fn), true);
		return { eax: cpu.eax >>> 0, espDelta: (cpu.esp - sp) >>> 0 };
	};
	const rOut = run('??0?$basic_ostream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@_N@Z', 0x1000, [0x2000, 0, 0]);
	assert.equal(rOut.eax, 0x1000);
	assert.equal(rOut.espDelta, 16); // ret + 3 args
	const rIn = run('??0?$basic_istream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@_N@Z', 0x1000, [0x2000, 0, 0]);
	assert.equal(rIn.eax, 0x1000);
	assert.equal(rIn.espDelta, 16); // ret + 3 args
	const rIO = run('??0?$basic_iostream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@@Z', 0x1000, [0x2000, 0]);
	assert.equal(rIO.eax, 0x1000);
	assert.equal(rIO.espDelta, 12); // ret + 2 args
});

test('msvcp140 __ExceptionPtr*, time_put::put, and ios_base::flags', () => {
	const { cpu, mem, pack } = createHarness();
	const sp = (mem.virtualAlloc(0x0043_0000, 0x10000) + 0x8000) >>> 0;
	const retAddr = 0x0040_1000;
	const callCdecl = (fn, args) => {
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.equal(pack.dispatch(cpu, 'msvcp140.dll', fn), true);
		assert.equal((cpu.esp - sp) >>> 0, 4);
		return cpu.eax >>> 0;
	};
	const ep = mem.heapAlloc(8, false);
	mem.writeU32(ep, 0x1234_5678);
	mem.writeU32(ep + 4, 0x9abc_def0);
	callCdecl('?__ExceptionPtrCreate@@YAXPAX@Z', [ep]);
	assert.equal(mem.readU32(ep), 0);
	assert.equal(mem.readU32(ep + 4), 0);
	assert.equal(callCdecl('?__ExceptionPtrToBool@@YA_NPBX@Z', [ep]), 0);
	mem.writeU32(ep, 0xdead_beef);
	assert.equal(callCdecl('?__ExceptionPtrToBool@@YA_NPBX@Z', [ep]), 1);
	callCdecl('?__ExceptionPtrDestroy@@YAXPAX@Z', [ep]);
	assert.equal(mem.readU32(ep), 0);

	const ios = mem.heapAlloc(0x40, true);
	mem.writeU32(ios + 0x14, 0x0201);
	cpu.esp = sp;
	cpu.ecx = ios;
	mem.writeU32(sp, retAddr);
	mem.writeU32(sp + 4, 0x0402);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?flags@ios_base@std@@QAEHH@Z'), true);
	assert.equal(cpu.eax >>> 0, 0x0201);
	assert.equal(mem.readU32(ios + 0x14), 0x0402);

	const sret = mem.heapAlloc(8, true);
	cpu.esp = sp;
	cpu.ecx = 0x1000;
	mem.writeU32(sp, retAddr);
	const args = [sret, 0x1111_2222, 0x3333_4444, ios, 0x20, 0, 0, 0];
	for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?put@?$time_put@DV?$ostreambuf_iterator@DU?$char_traits@D@std@@@std@@@std@@QBE?AV?$ostreambuf_iterator@DU?$char_traits@D@std@@@2@V32@AAVios_base@2@DPBUtm@@PBD3@Z'), true);
	assert.equal(cpu.eax >>> 0, sret);
	assert.equal((cpu.esp - sp) >>> 0, 4 + 8 * 4);
	assert.equal(mem.readU32(sret), 0x1111_2222);
	assert.equal(mem.readU32(sret + 4), 0x3333_4444);
});

test('Studio audit additions: CompleteAuthToken, CertGetCertificateContextProperty, _purecall, __CxxLongjmpUnwind, _Aligned_get_default_resource', () => {
	const { pack, cpu, mem } = createHarness();
	const retAddr = 0x0040_9999;
	const sp = 0x001f_f000;

	const callStd = (dll, fn, args) => {
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.equal(pack.dispatch(cpu, dll, fn), true);
		assert.equal((cpu.esp - sp) >>> 0, 4 + args.length * 4);
		assert.equal(cpu.eip >>> 0, retAddr);
		return cpu.eax >>> 0;
	};
	const callCdecl = (dll, fn, args) => {
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.equal(pack.dispatch(cpu, dll, fn), true);
		assert.equal((cpu.esp - sp) >>> 0, 4);
		assert.equal(cpu.eip >>> 0, retAddr);
		return cpu.eax >>> 0;
	};

	// secur32.dll!CompleteAuthToken
	assert.equal(callStd('secur32.dll', 'CompleteAuthToken', [0, 0]), 0x8009_0301); // SEC_E_INVALID_HANDLE
	const hCtx = mem.heapAlloc(8, true);
	assert.equal(callStd('secur32.dll', 'CompleteAuthToken', [hCtx, 0]), 0); // SEC_E_OK

	// crypt32.dll!CertGetCertificateContextProperty
	const pcb = mem.heapAlloc(4, true);
	assert.equal(callStd('crypt32.dll', 'CertGetCertificateContextProperty', [0, 3, 0, pcb]), 0);
	const fakeCtx = mem.heapAlloc(20, true);
	assert.equal(callStd('crypt32.dll', 'CertGetCertificateContextProperty', [fakeCtx, 3, 0, pcb]), 0);
	assert.equal(pack.lastError, 0x8009_2004); // CRYPT_E_NOT_FOUND

	// vcruntime140.dll!_purecall ([[noreturn]] must halt cleanly, never return into 0xCC padding)
	assert.throws(() => callCdecl('vcruntime140.dll', '_purecall', []), /_purecall/);
	assert.equal(cpu.halted, true);
	cpu.halted = false;
	assert.equal(callStd('vcruntime140.dll', '__CxxLongjmpUnwind', [0]), 0);

	// msvcp140_1.dll!_Aligned_get_default_resource
	const resPtr = callCdecl('msvcp140_1.dll', '_Aligned_get_default_resource', []);
	assert.ok(resPtr !== 0);
	const resPtr2 = callCdecl('msvcp140_1.dll', '_Aligned_get_default_resource', []);
	assert.equal(resPtr2, resPtr);
	assert.ok(mem.readU32(resPtr) !== 0);
});

test('Studio batch Win32/Networking/Media/Kernel32/DbgHelp coverage exports', async () => {
	const { lookupCoverage, runCoverage } = await import('./apiCoverage.ts');
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const windows = new Map([
		[0x101, { hwnd: 0x101, parentHwnd: 0, className: 'RobloxStudioClass', text: '', x: 0, y: 0, width: 100, height: 100, style: 0, exStyle: 0, controlId: 0, visible: true, enabled: true, wndProc: 0, hMenu: 0, userData: 0, extraBytes: new Map() }],
	]);
	const host = {
		kernel: null,
		mem,
		imports,
		env: new Map(),
		fileHandles: new Map(),
		openProcessHandles: new Map(),
		windows,
		menus: new Map(),
		compatProfile: 'win10',
		pid: 1,
		screenWidth: 1024,
		screenHeight: 768,
		currentDir: 'C:\\',
		messageQueue: [],
		keyState: new Uint8Array(256),
		accelTables: new Map(),
		clipboardFormats: new Map(),
		windowProps: new Map(),
		captureHwnd: 0,
		focusHwnd: 0,
		activeHwnd: 0,
		cursorX: 0,
		cursorY: 0,
		currentCursor: 0,
		gdi: { getDc: () => undefined },
		brushOrgs: new Map(),
		async dispatch(c, thunkAddr) {
			const entry = imports.resolve(thunkAddr);
			if (!entry) return;
			const fn = entry.funcName;
			const dll = entry.dllName.toLowerCase();
			if (dll === 'iphlpapi.dll' && fn === 'GetIfTable') {
				const buf = mem.readU32(c.esp + 4);
				const pSize = mem.readU32(c.esp + 8);
				mem.writeU32(pSize, 4 + 860);
				if (buf !== 0) {
					mem.writeU32(buf, 1);
					mem.writeU32(buf + 4 + 512, 7); // index
					mem.writeU32(buf + 4 + 516, 6); // MIB_IF_TYPE_ETHERNET
				}
				c.eip = mem.readU32(c.esp);
				c.esp = (c.esp + 16) >>> 0;
				c.eax = buf === 0 ? 122 : 0;
			} else if (dll === 'ws2_32.dll' && fn === 'WSASetLastError') {
				mem.setLastError(mem.readU32(c.esp + 4));
				c.eip = mem.readU32(c.esp);
				c.esp = (c.esp + 8) >>> 0;
				c.eax = 0;
			} else if (dll === 'kernel32.dll' && (fn === 'LeaveCriticalSection' || fn === 'EnterCriticalSection' || fn === 'Sleep')) {
				c.eip = mem.readU32(c.esp);
				c.esp = (c.esp + 8) >>> 0;
				c.eax = 0;
			}
		},
		tryDispatchSync: () => false,
		isX64Cpu: () => false,
		unresolvedImport: () => {},
	};

	const sp = mem.heapAlloc(4096, true) + 2048;
	const retAddr = 0x0040_9999;
	const callCov = async (dll, fn, args = []) => {
		const entry = lookupCoverage(dll, fn);
		assert.ok(entry, `Missing coverage entry for ${dll}!${fn}`);
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		await runCoverage(entry, host, cpu, dll, fn);
		assert.equal(cpu.eip >>> 0, retAddr, `${dll}!${fn} return address mismatch`);
		assert.equal((cpu.esp - sp) >>> 0, 4 + args.length * 4, `${dll}!${fn} stdcall stack balance mismatch`);
		return cpu.eax >>> 0;
	};

	// ws2_32.dll byte order + getnameinfo
	const out32 = mem.heapAlloc(4, true);
	const out16 = mem.heapAlloc(4, true);
	assert.equal(await callCov('ws2_32.dll', 'WSAHtonl', [1, 0x1234_5678, out32]), 0);
	assert.equal(mem.readU32(out32), 0x7856_3412);
	assert.equal(await callCov('ws2_32.dll', 'WSANtohl', [1, 0x7856_3412, out32]), 0);
	assert.equal(mem.readU32(out32), 0x1234_5678);
	assert.equal(await callCov('ws2_32.dll', 'WSANtohs', [1, 0x5000, out16]), 0);
	assert.equal(mem.readU16(out16), 80);

	const sa = mem.heapAlloc(16, true);
	mem.writeU16(sa, 2); // AF_INET
	mem.writeU16(sa + 2, 0xbb01); // port 443 in network byte order
	mem.writeU8(sa + 4, 127); mem.writeU8(sa + 5, 0); mem.writeU8(sa + 6, 0); mem.writeU8(sa + 7, 1);
	const nodeBuf = mem.heapAlloc(64, true);
	const svcBuf = mem.heapAlloc(16, true);
	assert.equal(await callCov('ws2_32.dll', 'getnameinfo', [sa, 16, nodeBuf, 64, svcBuf, 16, 0]), 0);
	assert.equal(mem.readCString(nodeBuf), '127.0.0.1');
	assert.equal(mem.readCString(svcBuf), '443');

	// mswsock.dll AcceptEx + GetAcceptExSockaddrs
	const acceptBuf = mem.heapAlloc(128, true);
	mem.writeU16(acceptBuf + 16, 2);
	mem.writeU16(acceptBuf + 48, 2);
	const ppL = mem.heapAlloc(4, true); const pLL = mem.heapAlloc(4, true);
	const ppR = mem.heapAlloc(4, true); const pRL = mem.heapAlloc(4, true);
	await callCov('mswsock.dll', 'GetAcceptExSockaddrs', [acceptBuf, 16, 32, 32, ppL, pLL, ppR, pRL]);
	assert.equal(mem.readU32(ppL), acceptBuf + 16);
	assert.equal(mem.readU32(pLL), 16);
	assert.equal(mem.readU32(ppR), acceptBuf + 48);
	assert.equal(mem.readU32(pRL), 16);
	assert.equal(await callCov('mswsock.dll', 'AcceptEx', [1, 2, acceptBuf, 16, 32, 32, out32, 0]), 0);

	// iphlpapi.dll LUID conversions
	const luidBuf = mem.heapAlloc(8, true);
	const idxBuf = mem.heapAlloc(4, true);
	const guidBuf = mem.heapAlloc(16, true);
	assert.equal(await callCov('iphlpapi.dll', 'ConvertInterfaceIndexToLuid', [7, luidBuf]), 0);
	assert.equal(await callCov('iphlpapi.dll', 'ConvertInterfaceLuidToIndex', [luidBuf, idxBuf]), 0);
	assert.equal(mem.readU32(idxBuf), 7);
	assert.equal(await callCov('iphlpapi.dll', 'ConvertInterfaceLuidToGuid', [luidBuf, guidBuf]), 0);

	// user32.dll RawInput, IsTouchWindow, RealGetWindowClassW
	const cntBuf = mem.heapAlloc(4, true);
	assert.equal(await callCov('user32.dll', 'GetRawInputDeviceList', [0, cntBuf, 8]), 0);
	assert.equal(mem.readU32(cntBuf), 2);
	const devList = mem.heapAlloc(16, true);
	assert.equal(await callCov('user32.dll', 'GetRawInputDeviceList', [devList, cntBuf, 8]), 2);
	const mouseHandle = mem.readU32(devList);
	const infoSz = mem.heapAlloc(4, true);
	mem.writeU32(infoSz, 32);
	const devInfo = mem.heapAlloc(32, true);
	assert.equal(await callCov('user32.dll', 'GetRawInputDeviceInfoA', [mouseHandle, 0x2000_000b, devInfo, infoSz]), 32);
	assert.equal(await callCov('user32.dll', 'IsTouchWindow', [0x101, out32]), 0);
	const clsW = mem.heapAlloc(128, true);
	assert.equal(await callCov('user32.dll', 'RealGetWindowClassW', [0x101, clsW, 64]), 'RobloxStudioClass'.length);

	// uxtheme.dll
	assert.equal(await callCov('uxtheme.dll', 'GetThemeEnumValue', [1, 1, 1, 1, out32]), 0x8007_0490);
	assert.equal(await callCov('uxtheme.dll', 'GetThemePropertyOrigin', [1, 1, 1, 1, out32]), 0);
	assert.equal(mem.readU32(out32), 4); // PO_NOTFOUND
	const lfBuf = mem.heapAlloc(92, true);
	assert.equal(await callCov('uxtheme.dll', 'GetThemeSysFont', [1, 801, lfBuf]), 0);
	assert.equal(await callCov('uxtheme.dll', 'GetThemeTransitionDuration', [1, 1, 1, 2, 1, out32]), 0);

	// advapi32.dll GetEffectiveRightsFromAclW (NULL DACL)
	assert.equal(await callCov('advapi32.dll', 'GetEffectiveRightsFromAclW', [0, out32, out32]), 0);
	assert.equal(mem.readU32(out32), 0x001f_01ff);

	// dwmapi.dll
	assert.equal(await callCov('dwmapi.dll', 'DwmDefWindowProc', [0x101, 0x84, 0, 0, out32]), 0);

	// dbghelp.dll (DWORD64 = 2 stack dwords on x86)
	assert.equal(await callCov('dbghelp.dll', 'MiniDumpWriteDump', [1, 2, 3, 0, 0, 0, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'StackWalk64', [0x14c, 1, 2, 0, 0, 0, 0, 0, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymFunctionTableAccess64', [1, 0x400000, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymGetModuleBase64', [1, 0x400000, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymFromAddrW', [1, 0x400000, 0, 0, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymGetLineFromAddr64', [1, 0x400000, 0, 0, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymGetLineFromAddrW64', [1, 0x400000, 0, 0, 0]), 0);
	assert.equal(await callCov('dbghelp.dll', 'SymGetSymFromAddr64', [1, 0x400000, 0, 0, 0]), 0);

	// mfplat.dll + msdmo.dll
	const ppObj = mem.heapAlloc(4, true);
	assert.equal(await callCov('mfplat.dll', 'MFCreateMemoryBuffer', [64, ppObj]), 0);
	assert.ok(mem.readU32(ppObj) !== 0);
	assert.equal(await callCov('mfplat.dll', 'MFCreateAlignedMemoryBuffer', [64, 16, ppObj]), 0);
	assert.ok(mem.readU32(ppObj) !== 0);
	assert.equal(await callCov('mfplat.dll', 'MFCreateMediaType', [ppObj]), 0);
	assert.ok(mem.readU32(ppObj) !== 0);
	assert.equal(await callCov('mfplat.dll', 'MFCreateSample', [ppObj]), 0);
	assert.ok(mem.readU32(ppObj) !== 0);
	assert.equal(await callCov('mfplat.dll', 'MFTEnumEx', [0, 0, 0, 0, ppObj, out32]), 0);
	assert.equal(mem.readU32(out32), 0);

	const dmoMt = mem.heapAlloc(72, true);
	assert.equal(await callCov('msdmo.dll', 'MoInitMediaType', [dmoMt, 32]), 0);
	assert.equal(mem.readU32(dmoMt + 64), 32);
	assert.ok(mem.readU32(dmoMt + 68) !== 0);
	assert.equal(await callCov('msdmo.dll', 'MoFreeMediaType', [dmoMt]), 0);
	assert.equal(mem.readU32(dmoMt + 68), 0);

	// kernel32.dll SleepConditionVariableCS + ReadFileEx/WriteFileEx existence & timeout
	const cvPtr = mem.heapAlloc(4, true);
	const csPtr = mem.heapAlloc(24, true);
	assert.equal(await callCov('kernel32.dll', 'SleepConditionVariableCS', [cvPtr, csPtr, 0]), 0);
	assert.equal(mem.getLastError(), 1460); // ERROR_TIMEOUT
	assert.ok(lookupCoverage('kernel32.dll', 'ReadFileEx'));
	assert.ok(lookupCoverage('kernel32.dll', 'WriteFileEx'));

	// Verify already-implemented exports flagged by regex audit
	assert.ok(lookupCoverage('advapi32.dll', 'GetNamedSecurityInfoA'));
	assert.ok(lookupCoverage('advapi32.dll', 'GetNamedSecurityInfoW'));
	assert.ok(lookupCoverage('advapi32.dll', 'RegisterEventSourceW'));
	assert.ok(lookupCoverage('advapi32.dll', 'ReportEventW'));
	assert.ok(lookupCoverage('setupapi.dll', 'SetupDiGetDeviceInterfaceDetailA'));
	assert.ok(lookupCoverage('setupapi.dll', 'SetupDiGetDeviceRegistryPropertyA'));
	assert.ok(lookupCoverage('oleaut32.dll', 'Ordinal#26'));
});

test('msvcp140 _Yarn<char>::c_str and _Locinfo::_Getcoll', () => {
	const { pack, cpu, mem } = createHarness();
	const retAddr = 0x0040_9999;
	const sp = 0x001f_f000;

	// _Yarn<char>::c_str returns static empty string when null
	const yarn = mem.heapAlloc(8, true);
	cpu.esp = sp;
	cpu.ecx = yarn;
	mem.writeU32(sp, retAddr);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?c_str@?$_Yarn@D@std@@QBEPBDXZ'), true);
	const emptyPtr = cpu.eax >>> 0;
	assert.ok(emptyPtr !== 0);
	assert.equal(mem.readU8(emptyPtr), 0);
	assert.equal((cpu.esp - sp) >>> 0, 4);

	// _Yarn<char>::c_str returns stored pointer after operator=
	const strPtr = mem.heapAlloc(8, true);
	mem.writeCString(strPtr, 'C');
	cpu.esp = sp;
	cpu.ecx = yarn;
	mem.writeU32(sp, retAddr);
	mem.writeU32(sp + 4, strPtr);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '??4?$_Yarn@D@std@@QAEAAV01@PBD@Z'), true);
	assert.equal(cpu.eax >>> 0, yarn);

	cpu.esp = sp;
	cpu.ecx = yarn;
	mem.writeU32(sp, retAddr);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?c_str@?$_Yarn@D@std@@QBEPBDXZ'), true);
	assert.equal(cpu.eax >>> 0, strPtr);
	assert.equal(mem.readCString(cpu.eax >>> 0), 'C');
	assert.equal((cpu.esp - sp) >>> 0, 4);

	// _Locinfo::_Getcoll writes zeroed 8-byte _Collvec and returns sret pointer
	const locinfo = mem.heapAlloc(64, true);
	const collvec = mem.heapAlloc(16, true);
	mem.writeU32(collvec, 0xdead_beef);
	mem.writeU32(collvec + 4, 0xcafe_babe);
	cpu.esp = sp;
	cpu.ecx = locinfo;
	mem.writeU32(sp, retAddr);
	mem.writeU32(sp + 4, collvec);
	assert.equal(pack.dispatch(cpu, 'msvcp140.dll', '?_Getcoll@_Locinfo@std@@QBE?AU_Collvec@@XZ'), true);
	assert.equal(cpu.eax >>> 0, collvec);
	assert.equal(mem.readU32(collvec), 0);
	assert.equal(mem.readU32(collvec + 4), 0);
	assert.equal((cpu.esp - sp) >>> 0, 8);
});

test('all audited [[noreturn]] msvcp140/vcruntime140/CRT handlers unwind or halt and never return into 0xCC padding', async () => {
	const { pack, cpu, mem, imports } = createHarness();
	const retAddr = 0x0040_9999;
	const sp = 0x001f_f000;
	const msgPtr = mem.heapAlloc(32, true);
	mem.writeCString(msgPtr, 'bounds error');

	const msvcpNoreturn = [
		['?_Xbad_alloc@std@@YAXXZ', []],
		['?_Xout_of_range@std@@YAXPBD@Z', [msgPtr]],
		['?_Xinvalid_argument@std@@YAXPBD@Z', [msgPtr]],
		['?_Xoverflow_error@std@@YAXPBD@Z', [msgPtr]],
		['?_Xbad_function_call@std@@YAXXZ', []],
		['?_Throw_C_error@std@@YAXH@Z', [12]],
		['?_Throw_future_error@std@@YAXABVerror_code@1@@Z', [0]],
		['?_Rethrow_future_exception@std@@YAXVexception_ptr@1@@Z', [0]],
		['?__ExceptionPtrRethrow@@YAXPBX@Z', [0]],
		['?_Xregex_error@std@@YAXW4error_type@regex_constants@1@@Z', [2]],
	];

	// 1. Uncaught path: every [[noreturn]] helper must halt/throw, never return to retAddr.
	for (const [fn, args] of msvcpNoreturn) {
		cpu.halted = false;
		cpu.eip = 0x1234_0000;
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.throws(() => pack.dispatch(cpu, 'msvcp140.dll', fn), /Unhandled C\+\+ exception/);
		assert.equal(cpu.halted, true, `${fn} must halt CPU when uncaught`);
		assert.equal(cpu.esp >>> 0, sp, `${fn} must not pop return address and return into post-call padding`);
	}

	// 2. Caught path: routes through onThrowCxxException when a guest catch block matches.
	const caught = [];
	const catchPack = new ModernWin32DllPack({
		onThrowCxxException: (_cpu, typeNames, _msg, source) => {
			caught.push({ typeNames, source });
			return true;
		},
	});
	for (const [fn, args] of msvcpNoreturn) {
		cpu.halted = false;
		cpu.esp = sp;
		mem.writeU32(sp, retAddr);
		for (let i = 0; i < args.length; i++) mem.writeU32(sp + 4 + i * 4, args[i]);
		assert.equal(catchPack.dispatch(cpu, 'msvcp140.dll', fn), true);
		assert.equal(cpu.halted, false);
	}
	assert.equal(caught.length, msvcpNoreturn.length);

	// 3. CRT [[noreturn]] exports in Win32HleSubsystem: _Exit, ?terminate@@YAXXZ, _wassert.
	const { Win32HleSubsystem } = await import('./win32Hle.ts');
	const { NtKernel } = await import('../ntoskrnl.ts');
	const dummyFs = {
		async readFile() { throw new Error('ENOENT'); },
		async writeFile() {},
		async readFileBytes() { throw new Error('ENOENT'); },
		async writeFileBytes() {},
		async readdir() { return []; },
		async mkdir() {},
		async stat() { return null; },
		async rm() {},
		async exists() { return false; },
		async rename() {},
	};
	for (const [dll, fn, args, expectedExit] of [
		['api-ms-win-crt-runtime-l1-1-0.dll', '_Exit', [42], 42],
		['msvcrt.dll', '?terminate@@YAXXZ', [], 3],
		['api-ms-win-crt-runtime-l1-1-0.dll', '_wassert', [0, 0, 99], 3],
	]) {
		const subMem = new GuestMemory(16, 64);
		const subCpu = new X86Cpu(subMem);
		const subImports = new HleImportRegistry();
		const win32 = new Win32HleSubsystem(new NtKernel(dummyFs), subMem, subImports, { compatProfile: 'win10' });
		const subSp = subMem.heapAlloc(4096, true) + 2048;
		subCpu.esp = subSp;
		subMem.writeU32(subSp, retAddr);
		for (let i = 0; i < args.length; i++) subMem.writeU32(subSp + 4 + i * 4, args[i]);
		const stub = subImports.register(dll, fn).thunkAddr;
		await win32.dispatch(subCpu, stub);
		assert.equal(subCpu.halted, true, `${dll}!${fn} must halt CPU`);
		assert.equal(win32.exited, true, `${dll}!${fn} must mark process exited`);
		assert.equal(win32.exitCode, expectedExit, `${dll}!${fn} exit code`);
		assert.notEqual(subCpu.eip >>> 0, retAddr, `${dll}!${fn} must not return to caller`);
	}
});

test('msvcp140!basic_streambuf::xsputn stub executes from a dedicated PAGE_EXECUTE_READ page', () => {
	const { mem, cpu, callStdcall, pack } = createHarness();
	const sb = mem.heapAlloc(0x40, true);
	const str = mem.heapAlloc(16, true);
	mem.writeBytes(str, new TextEncoder().encode('hello'));
	// Leave put area pointers null so xsputn routes to ensureStreambufXsputnStub.
	cpu.ecx = sb;
	const retAddr = 0x0040_3000;
	const espBefore = cpu.esp;
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, 0); // count high dword
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, 5); // count low dword
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, str); // const char* ptr
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, retAddr);
	const handled = pack.dispatch(cpu, 'msvcp140.dll', '?xsputn@?$basic_streambuf@DU?$char_traits@D@std@@@std@@MAE_JPBD_J@Z');
	assert.equal(handled, true);
	const stubAddr = cpu.eip >>> 0;
	assert.notEqual(stubAddr, 0);
	assert.notEqual(stubAddr, retAddr);
	assert.equal(mem.getPageProtect(stubAddr), 0x20, 'xsputn stub must reside on a PAGE_EXECUTE_READ page');
	assert.equal(mem.getPageProtect(sb), 0x04, 'neighboring heap allocation must stay PAGE_READWRITE');
	cpu.esp = espBefore;
	assert.ok(callStdcall);
});

test('msvcp140!_Cnd_wait releases mutex while waiting and restores recursive lock depth on wakeup', async () => {
	let currentTid = 101;
	let observedMtxWordDuringWait = -1;
	let observedWorkerTrylockDuringWait = -1;
	let observedMainOwnsDuringWait = -1;

	const { mem, cpu, pack, callCdecl } = createHarness({
		getCurrentThreadId: () => currentTid,
		onCondWait: async () => {
			// Switch to a second thread while the waiter is parked in _Cnd_wait.
			currentTid = 202;
			observedMtxWordDuringWait = mem.readU32(mtx);
			observedMainOwnsDuringWait = 0;
			observedWorkerTrylockDuringWait = callCdecl('msvcp140.dll', '_Mtx_trylock', [mtx]);
			assert.equal(callCdecl('msvcp140.dll', '_Mtx_current_owns', [mtx]), 1);
			assert.equal(callCdecl('msvcp140.dll', '_Mtx_unlock', [mtx]), 0);
			currentTid = 101;
		},
	});
	const cond = mem.heapAlloc(64, true);
	const mtx = mem.heapAlloc(64, true);

	assert.equal(callCdecl('msvcp140.dll', '_Mtx_init_in_situ', [mtx, 0x101]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_lock', [mtx]), 0);
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_lock', [mtx]), 0);
	assert.equal(mem.readU32(mtx), 2);

	const espBefore = cpu.esp;
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, mtx);
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, cond);
	cpu.esp = (cpu.esp - 4) >>> 0;
	mem.writeU32(cpu.esp, 0x0040_2000);
	const handled = await pack.dispatchAsync(cpu, 'msvcp140.dll', '_Cnd_wait');
	assert.equal(handled, true);
	assert.equal(cpu.eax >>> 0, 0);
	assert.equal(cpu.eip >>> 0, 0x0040_2000);
	cpu.esp = espBefore;

	assert.equal(observedMtxWordDuringWait, 0, 'mutex must be unlocked while thread waits in _Cnd_wait');
	assert.equal(observedMainOwnsDuringWait, 0);
	assert.equal(observedWorkerTrylockDuringWait, 0, 'another thread must be able to _Mtx_trylock while waiter sleeps');
	assert.equal(callCdecl('msvcp140.dll', '_Mtx_current_owns', [mtx]), 1, 'waiter must reacquire mutex on wakeup');
	assert.equal(mem.readU32(mtx), 2, 'recursive lock depth must be preserved across _Cnd_wait');
});

test('msvcp140!locale::_Getgloballocale returns a persistent valid _Locimp pointer', () => {
	const { mem, callCdecl } = createHarness();
	const locimp1 = callCdecl('msvcp140.dll', '?_Getgloballocale@locale@std@@CAPAV_Locimp@12@XZ', []);
	assert.notEqual(locimp1, 0, '_Getgloballocale must return non-null _Locimp*');
	assert.notEqual(mem.readU32(locimp1), 0, '_Locimp vtable pointer must be initialized');
	assert.ok(mem.readU32(locimp1 + 4) >= 1, '_Locimp refcount must be at least 1');

	const locimp2 = callCdecl('msvcp140.dll', '?_Getgloballocale@locale@std@@CAPAV_Locimp@12@XZ', []);
	assert.equal(locimp2, locimp1, '_Getgloballocale must return the same persistent _Locimp*');

	const initLocimp = callCdecl('msvcp140.dll', '?_Init@locale@std@@CAPAV_Locimp@12@_N@Z', [1]);
	assert.equal(initLocimp, locimp1, '_Init and _Getgloballocale must share the global _Locimp*');
});
