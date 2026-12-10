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
const {
	WinSecurityDllPack,
	ERROR_SUCCESS,
	ERROR_NOT_FOUND,
	ERROR_INVALID_USER_BUFFER,
	ERROR_NO_SUCH_DOMAIN,
	STATUS_SUCCESS,
	STATUS_AUTH_TAG_MISMATCH,
	CRYPTPROTECTMEMORY_SAME_PROCESS,
	BCRYPT_ALG_HANDLE_HMAC_FLAG,
	BCRYPT_BLOCK_PADDING,
	BCRYPT_USE_SYSTEM_PREFERRED_RNG,
	BCRYPT_KEY_DATA_BLOB_MAGIC,
	CRED_TYPE_GENERIC,
	CRED_PERSIST_SESSION,
	VAULT_ELEMENT_TYPE_STRING,
	CALG_SHA_256,
	CALG_AES_128,
	HP_HASHVAL,
	HP_HASHSIZE,
	PLAINTEXTKEYBLOB,
	NERR_Success,
} = await import('./winSecurityDlls.ts');

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const pack = new WinSecurityDllPack(options);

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

	function allocW(text) {
		const ptr = mem.heapAlloc((text.length + 1) * 2, true);
		mem.writeWString(ptr, text);
		return ptr;
	}

	function allocA(text) {
		const ptr = mem.heapAlloc(text.length + 1, true);
		mem.writeCString(ptr, text);
		return ptr;
	}

	return { mem, cpu, pack, callStdcall, allocW, allocA };
}

function toHex(bytes) {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

test('dpapi.dll CryptProtectMemory and CryptUnprotectMemory in-place round-trip', () => {
	const { mem, pack, callStdcall } = createHarness();
	const buf = mem.heapAlloc(32, false);
	const original = new Uint8Array(32);
	for (let i = 0; i < 32; i++) original[i] = (i * 7 + 3) & 0xff;
	mem.writeBytes(buf, original);

	// Non-16-byte aligned size must fail
	assert.equal(callStdcall('dpapi.dll', 'CryptProtectMemory', [buf, 15, CRYPTPROTECTMEMORY_SAME_PROCESS]), 0);
	assert.equal(pack.lastError, ERROR_INVALID_USER_BUFFER);

	// Protect in-place via dpapi.dll
	assert.equal(callStdcall('dpapi.dll', 'CryptProtectMemory', [buf, 32, CRYPTPROTECTMEMORY_SAME_PROCESS]), 1);
	const encrypted = new Uint8Array(mem.readBytes(buf, 32));
	assert.notDeepEqual(encrypted, original, 'Ciphertext must differ from plaintext');

	// Unprotect in-place via crypt32.dll forwarding
	assert.equal(callStdcall('crypt32.dll', 'CryptUnprotectMemory', [buf, 32, CRYPTPROTECTMEMORY_SAME_PROCESS]), 1);
	const restored = new Uint8Array(mem.readBytes(buf, 32));
	assert.deepEqual(restored, original, 'Restored bytes must match original plaintext exactly');
});

test('dpapi.dll CryptProtectDataNoUI and CryptUnprotectDataNoUI with password check', () => {
	const { mem, callStdcall, allocW } = createHarness();
	const secretText = new TextEncoder().encode('super-secret-chromium-cookie-key');
	const inData = mem.heapAlloc(secretText.length, false);
	mem.writeBytes(inData, secretText);
	const inBlob = mem.heapAlloc(8, true);
	mem.writeU32(inBlob, secretText.length);
	mem.writeU32(inBlob + 4, inData);

	const descrPtr = allocW('CookieKey');
	const pwdBytes = new TextEncoder().encode('my-passphrase');
	const pwdPtr = mem.heapAlloc(pwdBytes.length, false);
	mem.writeBytes(pwdPtr, pwdBytes);
	const encBlob = mem.heapAlloc(8, true);

	assert.equal(
		callStdcall('dpapi.dll', 'CryptProtectDataNoUI', [
			inBlob, descrPtr, 0, 0, 0, 0, pwdPtr, pwdBytes.length, encBlob,
		]),
		1,
	);
	const encLen = mem.readU32(encBlob);
	assert.ok(encLen > secretText.length);

	// Wrong password must fail
	const badPwd = new TextEncoder().encode('wrong-pass');
	const badPwdPtr = mem.heapAlloc(badPwd.length, false);
	mem.writeBytes(badPwdPtr, badPwd);
	const decBlob = mem.heapAlloc(8, true);
	assert.equal(
		callStdcall('dpapi.dll', 'CryptUnprotectDataNoUI', [
			encBlob, 0, 0, 0, 0, 0, badPwdPtr, badPwd.length, decBlob,
		]),
		0,
	);

	// Correct password restores exact plaintext and description
	const outDescrPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('dpapi.dll', 'CryptUnprotectDataNoUI', [
			encBlob, outDescrPtr, 0, 0, 0, 0, pwdPtr, pwdBytes.length, decBlob,
		]),
		1,
	);
	const decLen = mem.readU32(decBlob);
	const decBuf = mem.readU32(decBlob + 4);
	assert.equal(decLen, secretText.length);
	assert.deepEqual(new Uint8Array(mem.readBytes(decBuf, decLen)), secretText);
	assert.equal(mem.readWString(mem.readU32(outDescrPtr)), 'CookieKey');
});

test('advapi32.dll Credential Manager CredWriteW -> CredReadW -> CredEnumerateW -> CredDeleteW -> CredFree', () => {
	const { mem, pack, callStdcall, allocW } = createHarness();
	const targetPtr = allocW('Chrome Safe Storage');
	const userPtr = allocW('vida');
	const commentPtr = allocW('browser sync');
	const secret = new TextEncoder().encode('p@ssw0rd-1234');
	const blobPtr = mem.heapAlloc(secret.length, false);
	mem.writeBytes(blobPtr, secret);

	const cred = mem.heapAlloc(52, true);
	mem.writeU32(cred + 4, CRED_TYPE_GENERIC);
	mem.writeU32(cred + 8, targetPtr);
	mem.writeU32(cred + 12, commentPtr);
	mem.writeU32(cred + 24, secret.length);
	mem.writeU32(cred + 28, blobPtr);
	mem.writeU32(cred + 32, CRED_PERSIST_SESSION);
	mem.writeU32(cred + 48, userPtr);

	// Write
	assert.equal(callStdcall('advapi32.dll', 'CredWriteW', [cred, 0]), 1);

	// Read
	const readOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CredReadW', [targetPtr, CRED_TYPE_GENERIC, 0, readOut]), 1);
	const readStruct = mem.readU32(readOut);
	assert.ok(readStruct !== 0);
	assert.equal(mem.readWString(mem.readU32(readStruct + 8)), 'Chrome Safe Storage');
	assert.equal(mem.readWString(mem.readU32(readStruct + 48)), 'vida');
	const readBlobSize = mem.readU32(readStruct + 24);
	const readBlobPtr = mem.readU32(readStruct + 28);
	assert.deepEqual(new Uint8Array(mem.readBytes(readBlobPtr, readBlobSize)), secret);
	callStdcall('advapi32.dll', 'CredFree', [readStruct]);

	// Enumerate with wildcard filter
	const filterPtr = allocW('Chrome*');
	const countOut = mem.heapAlloc(4, true);
	const listOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CredEnumerateW', [filterPtr, 0, countOut, listOut]), 1);
	assert.equal(mem.readU32(countOut), 1);
	const arrPtr = mem.readU32(listOut);
	const firstCred = mem.readU32(arrPtr);
	assert.equal(mem.readWString(mem.readU32(firstCred + 8)), 'Chrome Safe Storage');
	callStdcall('advapi32.dll', 'CredFree', [arrPtr]);

	// Marshal and unmarshal username credential
	const unameStruct = mem.heapAlloc(4, true);
	mem.writeU32(unameStruct, userPtr);
	const marshaledOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CredMarshalCredentialW', [3, unameStruct, marshaledOut]), 1);
	const marshaledPtr = mem.readU32(marshaledOut);
	const unTypeOut = mem.heapAlloc(4, true);
	const unCredOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('credui.dll', 'CredUnmarshalCredentialW', [marshaledPtr, unTypeOut, unCredOut]), 1);
	assert.equal(mem.readU32(unTypeOut), 3);
	assert.equal(mem.readWString(mem.readU32(mem.readU32(unCredOut))), 'vida');
	callStdcall('advapi32.dll', 'CredFree', [marshaledPtr]);
	callStdcall('advapi32.dll', 'CredFree', [mem.readU32(unCredOut)]);

	// Delete and confirm CredReadW returns NOT_FOUND
	assert.equal(callStdcall('advapi32.dll', 'CredDeleteW', [targetPtr, CRED_TYPE_GENERIC, 0]), 1);
	assert.equal(callStdcall('advapi32.dll', 'CredReadW', [targetPtr, CRED_TYPE_GENERIC, 0, readOut]), 0);
	assert.equal(pack.lastError, ERROR_NOT_FOUND);
});

test('vaultcli.dll VaultOpenVault -> VaultAddItem -> VaultGetItem -> VaultRemoveItem -> VaultCloseVault', () => {
	const { mem, callStdcall, allocW } = createHarness();
	const hVaultOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vaultcli.dll', 'VaultOpenVault', [0, 0, hVaultOut]), ERROR_SUCCESS);
	const hVault = mem.readU32(hVaultOut);
	assert.ok(hVault >= 0x6400_0004);

	// Enumerate vaults
	const vCountOut = mem.heapAlloc(4, true);
	const vGuidsOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vaultcli.dll', 'VaultEnumerateVaults', [0, vCountOut, vGuidsOut]), ERROR_SUCCESS);
	assert.ok(mem.readU32(vCountOut) >= 1);
	callStdcall('vaultcli.dll', 'VaultFree', [mem.readU32(vGuidsOut)]);

	// Build a VAULT_ITEM (56 bytes) with Resource, Identity, Authenticator elements
	const schemaGuid = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
	const schemaPtr = mem.heapAlloc(16, false);
	mem.writeBytes(schemaPtr, schemaGuid);

	const makeStrElem = (id, text) => {
		const el = mem.heapAlloc(24, true);
		mem.writeU32(el, id);
		mem.writeU32(el + 4, VAULT_ELEMENT_TYPE_STRING);
		mem.writeU32(el + 8, allocW(text));
		return el;
	};
	const resEl = makeStrElem(1, 'https://example.com');
	const idEl = makeStrElem(2, 'alice');
	const authEl = makeStrElem(3, 'vault-secret-token');

	const item = mem.heapAlloc(56, true);
	mem.writeBytes(item, schemaGuid);
	mem.writeU32(item + 16, allocW('Example Login'));
	mem.writeU32(item + 20, resEl);
	mem.writeU32(item + 24, idEl);
	mem.writeU32(item + 28, authEl);

	// Add
	assert.equal(callStdcall('vaultcli.dll', 'VaultAddItem', [hVault, item, 0]), ERROR_SUCCESS);

	// Get
	const outItemPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('vaultcli.dll', 'VaultGetItem', [hVault, schemaPtr, resEl, idEl, 0, 0, 0, outItemPtr]),
		ERROR_SUCCESS,
	);
	const fetched = mem.readU32(outItemPtr);
	assert.ok(fetched !== 0);
	assert.equal(mem.readWString(mem.readU32(fetched + 16)), 'Example Login');
	const fetchedAuth = mem.readU32(fetched + 28);
	assert.equal(mem.readWString(mem.readU32(fetchedAuth + 8)), 'vault-secret-token');
	callStdcall('vaultcli.dll', 'VaultFree', [fetched]);

	// Enumerate items
	const itemCountOut = mem.heapAlloc(4, true);
	const itemsPtrOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('vaultcli.dll', 'VaultEnumerateItems', [hVault, 0, itemCountOut, itemsPtrOut]), ERROR_SUCCESS);
	assert.equal(mem.readU32(itemCountOut), 1);
	callStdcall('vaultcli.dll', 'VaultFree', [mem.readU32(itemsPtrOut)]);

	// Remove and confirm NOT_FOUND
	assert.equal(callStdcall('vaultcli.dll', 'VaultRemoveItem', [hVault, schemaPtr, resEl, idEl, 0, 0]), ERROR_SUCCESS);
	assert.equal(
		callStdcall('vaultcli.dll', 'VaultGetItem', [hVault, schemaPtr, resEl, idEl, 0, 0, 0, outItemPtr]),
		ERROR_NOT_FOUND,
	);

	// Close
	assert.equal(callStdcall('vaultcli.dll', 'VaultCloseVault', [hVaultOut]), ERROR_SUCCESS);
	assert.equal(mem.readU32(hVaultOut), 0);
});

test('bcrypt.dll SHA-256, SHA-1, MD5, BCryptDuplicateHash, and HMAC-SHA256', () => {
	const { mem, callStdcall, allocW } = createHarness();
	const abcBytes = new TextEncoder().encode('abc');
	const abcPtr = mem.heapAlloc(abcBytes.length, false);
	mem.writeBytes(abcPtr, abcBytes);

	const runHash = (algName, expectedHex) => {
		const hAlgOut = mem.heapAlloc(4, true);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptOpenAlgorithmProvider', [hAlgOut, allocW(algName), 0, 0]), STATUS_SUCCESS);
		const hAlg = mem.readU32(hAlgOut);

		const digestLenBuf = mem.heapAlloc(4, true);
		const resLen = mem.heapAlloc(4, true);
		assert.equal(
			callStdcall('bcrypt.dll', 'BCryptGetProperty', [hAlg, allocW('HashDigestLength'), digestLenBuf, 4, resLen, 0]),
			STATUS_SUCCESS,
		);
		const digestLen = mem.readU32(digestLenBuf);

		const hHashOut = mem.heapAlloc(4, true);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptCreateHash', [hAlg, hHashOut, 0, 0, 0, 0, 0]), STATUS_SUCCESS);
		const hHash = mem.readU32(hHashOut);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptHashData', [hHash, abcPtr, 1, 0]), STATUS_SUCCESS);

		// Duplicate mid-stream to verify clone
		const hDupOut = mem.heapAlloc(4, true);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptDuplicateHash', [hHash, hDupOut, 0, 0, 0]), STATUS_SUCCESS);
		const hDup = mem.readU32(hDupOut);

		assert.equal(callStdcall('bcrypt.dll', 'BCryptHashData', [hHash, abcPtr + 1, 2, 0]), STATUS_SUCCESS);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptHashData', [hDup, abcPtr + 1, 2, 0]), STATUS_SUCCESS);

		const out1 = mem.heapAlloc(digestLen, true);
		const out2 = mem.heapAlloc(digestLen, true);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptFinishHash', [hHash, out1, digestLen, 0]), STATUS_SUCCESS);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptFinishHash', [hDup, out2, digestLen, 0]), STATUS_SUCCESS);

		assert.equal(toHex(mem.readBytes(out1, digestLen)), expectedHex);
		assert.equal(toHex(mem.readBytes(out2, digestLen)), expectedHex);

		assert.equal(callStdcall('bcrypt.dll', 'BCryptDestroyHash', [hHash]), STATUS_SUCCESS);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptDestroyHash', [hDup]), STATUS_SUCCESS);
		assert.equal(callStdcall('bcrypt.dll', 'BCryptCloseAlgorithmProvider', [hAlg, 0]), STATUS_SUCCESS);
	};

	runHash('SHA256', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	runHash('SHA1', 'a9993e364706816aba3e25717850c26c9cd0d89d');
	runHash('MD5', '900150983cd24fb0d6963f7d28e17f72');

	// HMAC-SHA256 RFC 4231 Test Case 2: key="Jefe", data="what do ya want for nothing?"
	const hHmacAlgOut = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptOpenAlgorithmProvider', [hHmacAlgOut, allocW('SHA256'), 0, BCRYPT_ALG_HANDLE_HMAC_FLAG]),
		STATUS_SUCCESS,
	);
	const hHmacAlg = mem.readU32(hHmacAlgOut);
	const keyBytes = new TextEncoder().encode('Jefe');
	const keyPtr = mem.heapAlloc(keyBytes.length, false);
	mem.writeBytes(keyPtr, keyBytes);
	const msgBytes = new TextEncoder().encode('what do ya want for nothing?');
	const msgPtr = mem.heapAlloc(msgBytes.length, false);
	mem.writeBytes(msgPtr, msgBytes);

	const hHmacOut = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptCreateHash', [hHmacAlg, hHmacOut, 0, 0, keyPtr, keyBytes.length, 0]),
		STATUS_SUCCESS,
	);
	const hHmac = mem.readU32(hHmacOut);
	assert.equal(callStdcall('bcrypt.dll', 'BCryptHashData', [hHmac, msgPtr, msgBytes.length, 0]), STATUS_SUCCESS);
	const macOut = mem.heapAlloc(32, true);
	assert.equal(callStdcall('bcrypt.dll', 'BCryptFinishHash', [hHmac, macOut, 32, 0]), STATUS_SUCCESS);
	assert.equal(
		toHex(mem.readBytes(macOut, 32)),
		'5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
	);
	callStdcall('bcrypt.dll', 'BCryptDestroyHash', [hHmac]);
	callStdcall('bcrypt.dll', 'BCryptCloseAlgorithmProvider', [hHmacAlg, 0]);
});

test('bcrypt.dll AES-128 CBC, AES-128 GCM (with tag verification), and BCryptDeriveKeyPBKDF2', () => {
	const { mem, callStdcall, allocW } = createHarness();

	// --- AES-128 CBC round-trip ---
	const hAesOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('bcrypt.dll', 'BCryptOpenAlgorithmProvider', [hAesOut, allocW('AES'), 0, 0]), STATUS_SUCCESS);
	const hAes = mem.readU32(hAesOut);

	const aesKey = new Uint8Array([0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6, 0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c]);
	const keyPtr = mem.heapAlloc(16, false);
	mem.writeBytes(keyPtr, aesKey);
	const hKeyOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('bcrypt.dll', 'BCryptGenerateSymmetricKey', [hAes, hKeyOut, 0, 0, keyPtr, 16, 0]), STATUS_SUCCESS);
	const hKey = mem.readU32(hKeyOut);

	const plain = new TextEncoder().encode('Hello from vibeOS CNG AES-128 CBC!');
	const ptPtr = mem.heapAlloc(plain.length, false);
	mem.writeBytes(ptPtr, plain);
	const ivBytes = new Uint8Array(16).fill(0x42);
	const ivEncPtr = mem.heapAlloc(16, false);
	mem.writeBytes(ivEncPtr, ivBytes);
	const ctPtr = mem.heapAlloc(64, true);
	const cbResPtr = mem.heapAlloc(4, true);

	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptEncrypt', [hKey, ptPtr, plain.length, 0, ivEncPtr, 16, ctPtr, 64, cbResPtr, BCRYPT_BLOCK_PADDING]),
		STATUS_SUCCESS,
	);
	const ctLen = mem.readU32(cbResPtr);
	assert.equal(ctLen, 48);

	const ivDecPtr = mem.heapAlloc(16, false);
	mem.writeBytes(ivDecPtr, ivBytes);
	const decPtr = mem.heapAlloc(64, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptDecrypt', [hKey, ctPtr, ctLen, 0, ivDecPtr, 16, decPtr, 64, cbResPtr, BCRYPT_BLOCK_PADDING]),
		STATUS_SUCCESS,
	);
	const decLen = mem.readU32(cbResPtr);
	assert.equal(decLen, plain.length);
	assert.deepEqual(new Uint8Array(mem.readBytes(decPtr, decLen)), plain);

	// --- AES-128 GCM round-trip + tamper detection ---
	const gcmMode = allocW('ChainingModeGCM');
	assert.equal(callStdcall('bcrypt.dll', 'BCryptSetProperty', [hKey, allocW('ChainingMode'), gcmMode, 32, 0]), STATUS_SUCCESS);

	const noncePtr = mem.heapAlloc(12, false);
	mem.writeBytes(noncePtr, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
	const aadBytes = new TextEncoder().encode('header-aad');
	const aadPtr = mem.heapAlloc(aadBytes.length, false);
	mem.writeBytes(aadPtr, aadBytes);
	const tagPtr = mem.heapAlloc(16, true);
	const authInfo = mem.heapAlloc(64, true);
	mem.writeU32(authInfo, 64);
	mem.writeU32(authInfo + 4, 1);
	mem.writeU32(authInfo + 8, noncePtr);
	mem.writeU32(authInfo + 12, 12);
	mem.writeU32(authInfo + 16, aadPtr);
	mem.writeU32(authInfo + 20, aadBytes.length);
	mem.writeU32(authInfo + 24, tagPtr);
	mem.writeU32(authInfo + 28, 16);

	const gcmCtPtr = mem.heapAlloc(plain.length, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptEncrypt', [hKey, ptPtr, plain.length, authInfo, 0, 0, gcmCtPtr, plain.length, cbResPtr, 0]),
		STATUS_SUCCESS,
	);
	assert.equal(mem.readU32(cbResPtr), plain.length);

	const gcmDecPtr = mem.heapAlloc(plain.length, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptDecrypt', [hKey, gcmCtPtr, plain.length, authInfo, 0, 0, gcmDecPtr, plain.length, cbResPtr, 0]),
		STATUS_SUCCESS,
	);
	assert.deepEqual(new Uint8Array(mem.readBytes(gcmDecPtr, plain.length)), plain);

	// Flip 1 bit in tag -> STATUS_AUTH_TAG_MISMATCH
	mem.writeU8(tagPtr, mem.readU8(tagPtr) ^ 0x01);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptDecrypt', [hKey, gcmCtPtr, plain.length, authInfo, 0, 0, gcmDecPtr, plain.length, cbResPtr, 0]),
		STATUS_AUTH_TAG_MISMATCH,
	);

	// --- BCryptImportKey (KeyDataBlob) + BCryptGenRandom ---
	const blobBuf = mem.heapAlloc(12 + 16, true);
	mem.writeU32(blobBuf, BCRYPT_KEY_DATA_BLOB_MAGIC);
	mem.writeU32(blobBuf + 4, 1);
	mem.writeU32(blobBuf + 8, 16);
	mem.writeBytes(blobBuf + 12, aesKey);
	const hImpOut = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptImportKey', [hAes, 0, allocW('KeyDataBlob'), hImpOut, 0, 0, blobBuf, 28, 0]),
		STATUS_SUCCESS,
	);
	callStdcall('bcrypt.dll', 'BCryptDestroyKey', [mem.readU32(hImpOut)]);
	callStdcall('bcrypt.dll', 'BCryptDestroyKey', [hKey]);
	callStdcall('bcrypt.dll', 'BCryptCloseAlgorithmProvider', [hAes, 0]);

	const rngBuf = mem.heapAlloc(16, true);
	assert.equal(callStdcall('bcrypt.dll', 'BCryptGenRandom', [0, rngBuf, 16, BCRYPT_USE_SYSTEM_PREFERRED_RNG]), STATUS_SUCCESS);
	assert.ok(Array.from(mem.readBytes(rngBuf, 16)).some((b) => b !== 0));

	// --- BCryptDeriveKeyPBKDF2 (HMAC-SHA256, password="password", salt="salt", c=1, dkLen=32) ---
	const hPrfOut = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptOpenAlgorithmProvider', [hPrfOut, allocW('SHA256'), 0, BCRYPT_ALG_HANDLE_HMAC_FLAG]),
		STATUS_SUCCESS,
	);
	const hPrf = mem.readU32(hPrfOut);
	const passBytes = new TextEncoder().encode('password');
	const saltBytes = new TextEncoder().encode('salt');
	const passPtr = mem.heapAlloc(passBytes.length, false);
	const saltPtr = mem.heapAlloc(saltBytes.length, false);
	mem.writeBytes(passPtr, passBytes);
	mem.writeBytes(saltPtr, saltBytes);
	const dkPtr = mem.heapAlloc(32, true);
	assert.equal(
		callStdcall('bcrypt.dll', 'BCryptDeriveKeyPBKDF2', [
			hPrf, passPtr, passBytes.length, saltPtr, saltBytes.length, 1, 0, dkPtr, 32, 0,
		]),
		STATUS_SUCCESS,
	);
	assert.equal(
		toHex(mem.readBytes(dkPtr, 32)),
		'120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
	);
	callStdcall('bcrypt.dll', 'BCryptCloseAlgorithmProvider', [hPrf, 0]);
});

test('advapi32.dll SID/SDDL/Token helpers (AllocateAndInitializeSid, ConvertSidToStringSidW, tokens)', () => {
	const { mem, callStdcall, allocW } = createHarness();

	// SECURITY_NT_AUTHORITY = {0, 0, 0, 0, 0, 5}
	const authPtr = mem.heapAlloc(6, true);
	mem.writeU8(authPtr + 5, 5);
	const pSidOut = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('advapi32.dll', 'AllocateAndInitializeSid', [
			authPtr, 5, 21, 3623811015, 3361044348, 30300820, 1001, 0, 0, 0, pSidOut,
		]),
		1,
	);
	const pSid = mem.readU32(pSidOut);
	assert.equal(callStdcall('advapi32.dll', 'IsValidSid', [pSid]), 1);
	assert.equal(callStdcall('advapi32.dll', 'GetLengthSid', [pSid]), 8 + 5 * 4);

	const strOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'ConvertSidToStringSidW', [pSid, strOut]), 1);
	const sidStr = mem.readWString(mem.readU32(strOut));
	assert.equal(sidStr, 'S-1-5-21-3623811015-3361044348-30300820-1001');

	// Round-trip back from string and verify EqualSid
	const parsedSidOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'ConvertStringSidToSidW', [allocW(sidStr), parsedSidOut]), 1);
	const parsedSid = mem.readU32(parsedSidOut);
	assert.equal(callStdcall('advapi32.dll', 'EqualSid', [pSid, parsedSid]), 1);

	// CopySid
	const copyBuf = mem.heapAlloc(32, true);
	assert.equal(callStdcall('advapi32.dll', 'CopySid', [32, copyBuf, pSid]), 1);
	assert.equal(callStdcall('advapi32.dll', 'EqualSid', [pSid, copyBuf]), 1);

	// CheckTokenMembership + CreateRestrictedToken + GetTokenInformation
	const isMemberOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CheckTokenMembership', [0, pSid, isMemberOut]), 1);
	assert.equal(mem.readU32(isMemberOut), 1);

	const hRestrOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CreateRestrictedToken', [0, 0, 0, 0, 0, 0, 0, 0, hRestrOut]), 1);
	const hRestr = mem.readU32(hRestrOut);
	assert.ok(hRestr >= 0x6400_0004);

	const elevBuf = mem.heapAlloc(4, true);
	const retLen = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'GetTokenInformation', [hRestr, 20, elevBuf, 4, retLen]), 1);
	assert.equal(mem.readU32(elevBuf), 0);

	assert.equal(callStdcall('advapi32.dll', 'ImpersonateLoggedOnUser', [hRestr]), 1);
	assert.equal(callStdcall('advapi32.dll', 'RevertToSelf', []), 1);
	assert.equal(callStdcall('advapi32.dll', 'FreeSid', [pSid]), 0);
	assert.equal(callStdcall('advapi32.dll', 'FreeSid', [parsedSid]), 0);
});

test('wintrust.dll WinVerifyTrust, WTHelper* chain, and CryptCATAdmin* hash', () => {
	const { mem, callStdcall, allocW } = createHarness({
		readFileBytes: () => new TextEncoder().encode('abc'),
	});

	// WinVerifyTrust with WTD_STATEACTION_VERIFY (1)
	const wvtData = mem.heapAlloc(52, true);
	mem.writeU32(wvtData, 52);
	mem.writeU32(wvtData + 36, 1);
	assert.equal(callStdcall('wintrust.dll', 'WinVerifyTrust', [0, 0, wvtData]), ERROR_SUCCESS);
	const stateHandle = mem.readU32(wvtData + 40);
	assert.ok(stateHandle >= 0x6400_0004);

	const provData = callStdcall('wintrust.dll', 'WTHelperProvDataFromStateData', [stateHandle]);
	assert.ok(provData !== 0);
	const signer = callStdcall('wintrust.dll', 'WTHelperGetProvSignerFromChain', [provData, 0, 0, 0]);
	assert.ok(signer !== 0);
	const cert = callStdcall('wintrust.dll', 'WTHelperGetProvCertFromChain', [signer, 0]);
	assert.ok(cert !== 0);

	// Close state
	mem.writeU32(wvtData + 36, 2);
	assert.equal(callStdcall('wintrust.dll', 'WinVerifyTrustEx', [0, 0, wvtData]), ERROR_SUCCESS);
	assert.equal(mem.readU32(wvtData + 40), 0);

	// Catalog admin SHA-256 file hash
	const hCatOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('wintrust.dll', 'CryptCATAdminAcquireContext2', [hCatOut, 0, allocW('SHA256'), 0, 0]), 1);
	const hCat = mem.readU32(hCatOut);
	const cbHashPtr = mem.heapAlloc(4, true);
	mem.writeU32(cbHashPtr, 32);
	const hashOut = mem.heapAlloc(32, true);
	assert.equal(callStdcall('wintrust.dll', 'CryptCATAdminCalcHashFromFileHandle2', [hCat, 0x100, cbHashPtr, hashOut, 0]), 1);
	assert.equal(toHex(mem.readBytes(hashOut, 32)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	assert.equal(callStdcall('wintrust.dll', 'CryptCATAdminReleaseContext', [hCat, 0]), 1);
});

test('advapi32.dll Classic CryptoAPI hash/derive/encrypt/decrypt/export/import + cryptnet + netapi32', () => {
	const { mem, callStdcall, allocW } = createHarness();

	// Classic CryptoAPI SHA-256 + DeriveKey + Encrypt/Decrypt
	const hHashOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CryptCreateHash', [0, CALG_SHA_256, 0, 0, hHashOut]), 1);
	const hHash = mem.readU32(hHashOut);
	const abc = new TextEncoder().encode('abc');
	const abcPtr = mem.heapAlloc(abc.length, false);
	mem.writeBytes(abcPtr, abc);
	assert.equal(callStdcall('advapi32.dll', 'CryptHashData', [hHash, abcPtr, abc.length, 0]), 1);

	const szOut = mem.heapAlloc(4, true);
	const cbLen = mem.heapAlloc(4, true);
	mem.writeU32(cbLen, 4);
	assert.equal(callStdcall('advapi32.dll', 'CryptGetHashParam', [hHash, HP_HASHSIZE, szOut, cbLen, 0]), 1);
	assert.equal(mem.readU32(szOut), 32);

	const digestBuf = mem.heapAlloc(32, true);
	mem.writeU32(cbLen, 32);
	assert.equal(callStdcall('advapi32.dll', 'CryptGetHashParam', [hHash, HP_HASHVAL, digestBuf, cbLen, 0]), 1);
	assert.equal(toHex(mem.readBytes(digestBuf, 32)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

	const hKeyOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CryptDeriveKey', [0, CALG_AES_128, hHash, 0, hKeyOut]), 1);
	const hKey = mem.readU32(hKeyOut);

	const msg = new TextEncoder().encode('classic capi payload');
	const ioBuf = mem.heapAlloc(64, true);
	mem.writeBytes(ioBuf, msg);
	const ioLen = mem.heapAlloc(4, true);
	mem.writeU32(ioLen, msg.length);
	assert.equal(callStdcall('advapi32.dll', 'CryptEncrypt', [hKey, 0, 1, 0, ioBuf, ioLen, 64]), 1);
	assert.equal(mem.readU32(ioLen), 32);
	assert.equal(callStdcall('advapi32.dll', 'CryptDecrypt', [hKey, 0, 1, 0, ioBuf, ioLen]), 1);
	assert.equal(mem.readU32(ioLen), msg.length);
	assert.deepEqual(new Uint8Array(mem.readBytes(ioBuf, msg.length)), msg);

	// Export and re-import key
	const expLen = mem.heapAlloc(4, true);
	mem.writeU32(expLen, 64);
	const expBuf = mem.heapAlloc(64, true);
	assert.equal(callStdcall('advapi32.dll', 'CryptExportKey', [hKey, 0, PLAINTEXTKEYBLOB, 0, expBuf, expLen]), 1);
	const hImpOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('advapi32.dll', 'CryptImportKey', [0, expBuf, mem.readU32(expLen), 0, 0, hImpOut]), 1);
	assert.equal(callStdcall('advapi32.dll', 'CryptDestroyKey', [mem.readU32(hImpOut)]), 1);
	assert.equal(callStdcall('advapi32.dll', 'CryptDestroyKey', [hKey]), 1);
	assert.equal(callStdcall('advapi32.dll', 'CryptDestroyHash', [hHash]), 1);

	// cryptnet.dll
	assert.equal(callStdcall('cryptnet.dll', 'CryptInstallCancelRetrieval', [0, 0, 0, 0]), 1);
	assert.equal(callStdcall('cryptnet.dll', 'CryptUninstallCancelRetrieval', [0, 0]), 1);
	assert.equal(callStdcall('cryptnet.dll', 'CryptRetrieveObjectByUrlW', [allocW('http://example.invalid/crl'), 0, 0, 0, 0, 0, 0, 0, 0]), 0);

	// netapi32.dll
	const wkstaOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('netapi32.dll', 'NetWkstaGetInfo', [0, 100, wkstaOut]), NERR_Success);
	const wkstaPtr = mem.readU32(wkstaOut);
	assert.equal(mem.readU32(wkstaPtr), 500);
	assert.equal(mem.readWString(mem.readU32(wkstaPtr + 4)), 'VIBEOS');
	assert.equal(callStdcall('netapi32.dll', 'NetApiBufferFree', [wkstaPtr]), NERR_Success);

	const grpBufOut = mem.heapAlloc(4, true);
	const grpReadOut = mem.heapAlloc(4, true);
	const grpTotalOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('netapi32.dll', 'NetLocalGroupEnum', [0, 0, grpBufOut, 0xffff, grpReadOut, grpTotalOut, 0]), NERR_Success);
	assert.equal(mem.readU32(grpReadOut), 2);
	assert.equal(callStdcall('netapi32.dll', 'NetApiBufferFree', [mem.readU32(grpBufOut)]), NERR_Success);

	const dcOut = mem.heapAlloc(4, true);
	assert.equal(callStdcall('netapi32.dll', 'DsGetDcNameW', [0, 0, 0, 0, 0, dcOut]), ERROR_NO_SUCH_DOMAIN);
});
