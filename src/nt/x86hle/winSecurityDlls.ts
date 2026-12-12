// Windows Security, DPAPI, Credential Manager, Vault, CNG (bcrypt), WinTrust & NetAPI DLL HLE pack.
// Synchronous, zero-Promise implementation with disjoint handle range 0x6400_0004+.
// Covers:
//   - dpapi.dll / crypt32.dll (CryptProtectMemory, CryptUnprotectMemory, CryptProtectDataNoUI, CryptUnprotectDataNoUI)
//   - advapi32.dll / credui.dll (Credential Manager: CredWrite/Read/Delete/Enumerate/Free, Marshal/Unmarshal, TargetInfo)
//   - vaultcli.dll (Windows Credential Vault: VaultOpen/Close/Enumerate/Get/Add/Remove/Free)
//   - bcrypt.dll (CNG: SHA-256, SHA-1, MD5, HMAC, AES-128/192/256 CBC/ECB/GCM, PBKDF2, RNG, key/sig APIs)
//   - wintrust.dll (WinVerifyTrust/Ex, WTHelper*, CryptCATAdmin*)
//   - advapi32.dll (Classic CryptoAPI hash/key, SID/SDDL/ACL, token helpers)
//   - cryptnet.dll (CryptRetrieveObjectByUrl, CryptGetObjectUrl, cancel retrieval)
//   - netapi32.dll (NetApiBuffer*, NetUserGetInfo, NetWkstaGetInfo, NetLocalGroupEnum, NetShareEnum, DsGetDcName)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

// Win32 / NetAPI / Vault error codes
export const ERROR_SUCCESS = 0;
export const ERROR_FILE_NOT_FOUND = 2;
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_INVALID_HANDLE = 6;
export const ERROR_NOT_ENOUGH_MEMORY = 8;
export const ERROR_INVALID_DATA = 13;
export const ERROR_INVALID_PARAMETER = 87;
export const ERROR_INSUFFICIENT_BUFFER = 122;
export const ERROR_INVALID_LEVEL = 124;
export const ERROR_MORE_DATA = 234;
export const ERROR_NOT_FOUND = 1168;
export const ERROR_NONE_MAPPED = 1332;
export const ERROR_INVALID_SID = 1337;
export const ERROR_NO_SUCH_DOMAIN = 1355;
export const ERROR_INVALID_USER_BUFFER = 1784;
export const NERR_Success = 0;
export const NERR_UserNotFound = 2221;

// CNG NTSTATUS codes
export const STATUS_SUCCESS = 0x0000_0000;
export const STATUS_INVALID_HANDLE = 0xc000_0008;
export const STATUS_INVALID_PARAMETER = 0xc000_000d;
export const STATUS_NO_MEMORY = 0xc000_0017;
export const STATUS_BUFFER_TOO_SMALL = 0xc000_0023;
export const STATUS_NOT_SUPPORTED = 0xc000_00bb;
export const STATUS_NOT_FOUND = 0xc000_0225;
export const STATUS_INVALID_SIGNATURE = 0xc000_a000;
export const STATUS_AUTH_TAG_MISMATCH = 0xc000_a002;

// CryptoAPI / DPAPI / CryptNet constants
export const CRYPT_E_NOT_FOUND = 0x8009_2004;
export const NTE_BAD_UID = 0x8009_0001;
export const NTE_BAD_HASH = 0x8009_0002;
export const NTE_BAD_KEY = 0x8009_0003;
export const NTE_BAD_LEN = 0x8009_0004;
export const NTE_BAD_DATA = 0x8009_0005;
export const NTE_BAD_ALGID = 0x8009_0008;
export const NTE_BAD_TYPE = 0x8009_000a;

export const CRYPTPROTECTMEMORY_BLOCK_SIZE = 16;
export const CRYPTPROTECTMEMORY_SAME_PROCESS = 0x0000_0000;
export const CRYPTPROTECTMEMORY_CROSS_PROCESS = 0x0000_0001;
export const CRYPTPROTECTMEMORY_SAME_LOGON = 0x0000_0002;

export const BCRYPT_ALG_HANDLE_HMAC_FLAG = 0x0000_0008;
export const BCRYPT_BLOCK_PADDING = 0x0000_0001;
export const BCRYPT_USE_SYSTEM_PREFERRED_RNG = 0x0000_0002;
export const BCRYPT_KEY_DATA_BLOB_MAGIC = 0x4d42_444b;

// Classic CryptoAPI algorithm and parameter IDs
export const CALG_MD5 = 0x0000_8003;
export const CALG_SHA1 = 0x0000_8004;
export const CALG_SHA_256 = 0x0000_800c;
export const CALG_HMAC = 0x0000_8009;
export const CALG_AES_128 = 0x0000_660e;
export const CALG_AES_192 = 0x0000_660f;
export const CALG_AES_256 = 0x0000_6610;
export const CALG_RC4 = 0x0000_6801;
export const HP_ALGID = 0x0000_0001;
export const HP_HASHVAL = 0x0000_0002;
export const HP_HASHSIZE = 0x0000_0004;
export const PLAINTEXTKEYBLOB = 0x08;

// Credential Manager constants
export const CRED_TYPE_GENERIC = 1;
export const CRED_TYPE_DOMAIN_PASSWORD = 2;
export const CRED_TYPE_DOMAIN_CERTIFICATE = 3;
export const CRED_TYPE_DOMAIN_VISIBLE_PASSWORD = 4;
export const CRED_PERSIST_SESSION = 1;
export const CRED_PERSIST_LOCAL_MACHINE = 2;
export const CRED_PERSIST_ENTERPRISE = 3;

// Vault element types
export const VAULT_ELEMENT_TYPE_BOOL = 0;
export const VAULT_ELEMENT_TYPE_SHORT = 1;
export const VAULT_ELEMENT_TYPE_USHORT = 2;
export const VAULT_ELEMENT_TYPE_INT = 3;
export const VAULT_ELEMENT_TYPE_UINT = 4;
export const VAULT_ELEMENT_TYPE_DOUBLE = 5;
export const VAULT_ELEMENT_TYPE_GUID = 6;
export const VAULT_ELEMENT_TYPE_STRING = 7;
export const VAULT_ELEMENT_TYPE_BYTEARRAY = 8;
export const VAULT_ELEMENT_TYPE_TIMESTAMP = 9;
export const VAULT_ELEMENT_TYPE_PROTECTEDARRAY = 10;
export const VAULT_ELEMENT_TYPE_ATTRIBUTE = 11;
export const VAULT_ELEMENT_TYPE_SID = 12;

// Default Web Credentials Vault GUID: {4BF4C442-9B8A-41A0-B380-DD4A704DDB28}
const DEFAULT_VAULT_GUID = new Uint8Array([
	0x42, 0xc4, 0xf4, 0x4b,
	0x8a, 0x9b,
	0xa0, 0x41,
	0xb3, 0x80, 0xdd, 0x4a, 0x70, 0x4d, 0xdb, 0x28,
]);

// DPAPI NoUI envelope magic: "DPNOUI01"
const DPAPI_NOUI_MAGIC = new Uint8Array([0x44, 0x50, 0x4e, 0x4f, 0x55, 0x49, 0x30, 0x31]);

// Pure TS/JS synchronous cryptographic primitives (SHA-256, SHA-1, MD5, HMAC, PBKDF2, AES-128/192/256, GCM)

const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export interface StreamingHash {
	readonly digestSize: number;
	readonly blockSize: number;
	update(data: Uint8Array): void;
	clone(): StreamingHash;
	digest(): Uint8Array;
}

function rotr32(v: number, n: number): number {
	return ((v >>> n) | (v << (32 - n))) >>> 0;
}

function rotl32(v: number, n: number): number {
	return ((v << n) | (v >>> (32 - n))) >>> 0;
}

export class Sha256State implements StreamingHash {
	readonly digestSize = 32;
	readonly blockSize = 64;
	private h = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
		0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
	]);
	private buf = new Uint8Array(64);
	private bufLen = 0;
	private totalBytes = 0;

	update(data: Uint8Array): void {
		let offset = 0;
		const len = data.length;
		this.totalBytes += len;
		if (this.bufLen > 0) {
			const take = Math.min(64 - this.bufLen, len);
			this.buf.set(data.subarray(0, take), this.bufLen);
			this.bufLen += take;
			offset += take;
			if (this.bufLen === 64) {
				this.compress(this.buf, 0);
				this.bufLen = 0;
			}
		}
		while (offset + 64 <= len) {
			this.compress(data, offset);
			offset += 64;
		}
		if (offset < len) {
			this.buf.set(data.subarray(offset), 0);
			this.bufLen = len - offset;
		}
	}

	clone(): Sha256State {
		const c = new Sha256State();
		c.h.set(this.h);
		c.buf.set(this.buf);
		c.bufLen = this.bufLen;
		c.totalBytes = this.totalBytes;
		return c;
	}

	digest(): Uint8Array {
		const copy = this.clone();
		const bitLenHi = Math.floor((copy.totalBytes * 8) / 0x1_0000_0000) >>> 0;
		const bitLenLo = (copy.totalBytes * 8) >>> 0;
		const padLen = copy.bufLen < 56 ? 56 - copy.bufLen : 120 - copy.bufLen;
		const pad = new Uint8Array(padLen + 8);
		pad[0] = 0x80;
		pad[padLen] = (bitLenHi >>> 24) & 0xff;
		pad[padLen + 1] = (bitLenHi >>> 16) & 0xff;
		pad[padLen + 2] = (bitLenHi >>> 8) & 0xff;
		pad[padLen + 3] = bitLenHi & 0xff;
		pad[padLen + 4] = (bitLenLo >>> 24) & 0xff;
		pad[padLen + 5] = (bitLenLo >>> 16) & 0xff;
		pad[padLen + 6] = (bitLenLo >>> 8) & 0xff;
		pad[padLen + 7] = bitLenLo & 0xff;
		copy.update(pad);
		const out = new Uint8Array(32);
		for (let i = 0; i < 8; i++) {
			const w = copy.h[i];
			out[i * 4] = (w >>> 24) & 0xff;
			out[i * 4 + 1] = (w >>> 16) & 0xff;
			out[i * 4 + 2] = (w >>> 8) & 0xff;
			out[i * 4 + 3] = w & 0xff;
		}
		return out;
	}

	private compress(block: Uint8Array, off: number): void {
		const w = new Uint32Array(64);
		for (let i = 0; i < 16; i++) {
			const j = off + i * 4;
			w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
		}
		for (let i = 16; i < 64; i++) {
			const s0 = (rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
			const s1 = (rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let a = this.h[0];
		let b = this.h[1];
		let c = this.h[2];
		let d = this.h[3];
		let e = this.h[4];
		let f = this.h[5];
		let g = this.h[6];
		let hh = this.h[7];
		for (let i = 0; i < 64; i++) {
			const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
			const ch = ((e & f) ^ (~e & g)) >>> 0;
			const temp1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
			const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
			const temp2 = (s0 + maj) >>> 0;
			hh = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		this.h[0] = (this.h[0] + a) >>> 0;
		this.h[1] = (this.h[1] + b) >>> 0;
		this.h[2] = (this.h[2] + c) >>> 0;
		this.h[3] = (this.h[3] + d) >>> 0;
		this.h[4] = (this.h[4] + e) >>> 0;
		this.h[5] = (this.h[5] + f) >>> 0;
		this.h[6] = (this.h[6] + g) >>> 0;
		this.h[7] = (this.h[7] + hh) >>> 0;
	}
}

export class Sha1State implements StreamingHash {
	readonly digestSize = 20;
	readonly blockSize = 64;
	private h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
	private buf = new Uint8Array(64);
	private bufLen = 0;
	private totalBytes = 0;

	update(data: Uint8Array): void {
		let offset = 0;
		const len = data.length;
		this.totalBytes += len;
		if (this.bufLen > 0) {
			const take = Math.min(64 - this.bufLen, len);
			this.buf.set(data.subarray(0, take), this.bufLen);
			this.bufLen += take;
			offset += take;
			if (this.bufLen === 64) {
				this.compress(this.buf, 0);
				this.bufLen = 0;
			}
		}
		while (offset + 64 <= len) {
			this.compress(data, offset);
			offset += 64;
		}
		if (offset < len) {
			this.buf.set(data.subarray(offset), 0);
			this.bufLen = len - offset;
		}
	}

	clone(): Sha1State {
		const c = new Sha1State();
		c.h.set(this.h);
		c.buf.set(this.buf);
		c.bufLen = this.bufLen;
		c.totalBytes = this.totalBytes;
		return c;
	}

	digest(): Uint8Array {
		const copy = this.clone();
		const bitLenHi = Math.floor((copy.totalBytes * 8) / 0x1_0000_0000) >>> 0;
		const bitLenLo = (copy.totalBytes * 8) >>> 0;
		const padLen = copy.bufLen < 56 ? 56 - copy.bufLen : 120 - copy.bufLen;
		const pad = new Uint8Array(padLen + 8);
		pad[0] = 0x80;
		pad[padLen] = (bitLenHi >>> 24) & 0xff;
		pad[padLen + 1] = (bitLenHi >>> 16) & 0xff;
		pad[padLen + 2] = (bitLenHi >>> 8) & 0xff;
		pad[padLen + 3] = bitLenHi & 0xff;
		pad[padLen + 4] = (bitLenLo >>> 24) & 0xff;
		pad[padLen + 5] = (bitLenLo >>> 16) & 0xff;
		pad[padLen + 6] = (bitLenLo >>> 8) & 0xff;
		pad[padLen + 7] = bitLenLo & 0xff;
		copy.update(pad);
		const out = new Uint8Array(20);
		for (let i = 0; i < 5; i++) {
			const w = copy.h[i];
			out[i * 4] = (w >>> 24) & 0xff;
			out[i * 4 + 1] = (w >>> 16) & 0xff;
			out[i * 4 + 2] = (w >>> 8) & 0xff;
			out[i * 4 + 3] = w & 0xff;
		}
		return out;
	}

	private compress(block: Uint8Array, off: number): void {
		const w = new Uint32Array(80);
		for (let i = 0; i < 16; i++) {
			const j = off + i * 4;
			w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
		}
		for (let i = 16; i < 80; i++) {
			w[i] = rotl32((w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]) >>> 0, 1);
		}
		let a = this.h[0];
		let b = this.h[1];
		let c = this.h[2];
		let d = this.h[3];
		let e = this.h[4];
		for (let i = 0; i < 80; i++) {
			let f: number;
			let k: number;
			if (i < 20) {
				f = ((b & c) | (~b & d)) >>> 0;
				k = 0x5a827999;
			} else if (i < 40) {
				f = (b ^ c ^ d) >>> 0;
				k = 0x6ed9eba1;
			} else if (i < 60) {
				f = ((b & c) | (b & d) | (c & d)) >>> 0;
				k = 0x8f1bbcdc;
			} else {
				f = (b ^ c ^ d) >>> 0;
				k = 0xca62c1d6;
			}
			const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
			e = d;
			d = c;
			c = rotl32(b, 30);
			b = a;
			a = temp;
		}
		this.h[0] = (this.h[0] + a) >>> 0;
		this.h[1] = (this.h[1] + b) >>> 0;
		this.h[2] = (this.h[2] + c) >>> 0;
		this.h[3] = (this.h[3] + d) >>> 0;
		this.h[4] = (this.h[4] + e) >>> 0;
	}
}

const MD5_S = new Uint8Array([
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
	5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
	6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
	MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_0000_0000) >>> 0;
}

export class Md5State implements StreamingHash {
	readonly digestSize = 16;
	readonly blockSize = 64;
	private h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
	private buf = new Uint8Array(64);
	private bufLen = 0;
	private totalBytes = 0;

	update(data: Uint8Array): void {
		let offset = 0;
		const len = data.length;
		this.totalBytes += len;
		if (this.bufLen > 0) {
			const take = Math.min(64 - this.bufLen, len);
			this.buf.set(data.subarray(0, take), this.bufLen);
			this.bufLen += take;
			offset += take;
			if (this.bufLen === 64) {
				this.compress(this.buf, 0);
				this.bufLen = 0;
			}
		}
		while (offset + 64 <= len) {
			this.compress(data, offset);
			offset += 64;
		}
		if (offset < len) {
			this.buf.set(data.subarray(offset), 0);
			this.bufLen = len - offset;
		}
	}

	clone(): Md5State {
		const c = new Md5State();
		c.h.set(this.h);
		c.buf.set(this.buf);
		c.bufLen = this.bufLen;
		c.totalBytes = this.totalBytes;
		return c;
	}

	digest(): Uint8Array {
		const copy = this.clone();
		const bitLenHi = Math.floor((copy.totalBytes * 8) / 0x1_0000_0000) >>> 0;
		const bitLenLo = (copy.totalBytes * 8) >>> 0;
		const padLen = copy.bufLen < 56 ? 56 - copy.bufLen : 120 - copy.bufLen;
		const pad = new Uint8Array(padLen + 8);
		pad[0] = 0x80;
		pad[padLen] = bitLenLo & 0xff;
		pad[padLen + 1] = (bitLenLo >>> 8) & 0xff;
		pad[padLen + 2] = (bitLenLo >>> 16) & 0xff;
		pad[padLen + 3] = (bitLenLo >>> 24) & 0xff;
		pad[padLen + 4] = bitLenHi & 0xff;
		pad[padLen + 5] = (bitLenHi >>> 8) & 0xff;
		pad[padLen + 6] = (bitLenHi >>> 16) & 0xff;
		pad[padLen + 7] = (bitLenHi >>> 24) & 0xff;
		copy.update(pad);
		const out = new Uint8Array(16);
		for (let i = 0; i < 4; i++) {
			const w = copy.h[i];
			out[i * 4] = w & 0xff;
			out[i * 4 + 1] = (w >>> 8) & 0xff;
			out[i * 4 + 2] = (w >>> 16) & 0xff;
			out[i * 4 + 3] = (w >>> 24) & 0xff;
		}
		return out;
	}

	private compress(block: Uint8Array, off: number): void {
		const m = new Uint32Array(16);
		for (let i = 0; i < 16; i++) {
			const j = off + i * 4;
			m[i] = (block[j] | (block[j + 1] << 8) | (block[j + 2] << 16) | (block[j + 3] << 24)) >>> 0;
		}
		let a = this.h[0];
		let b = this.h[1];
		let c = this.h[2];
		let d = this.h[3];
		for (let i = 0; i < 64; i++) {
			let f: number;
			let g: number;
			if (i < 16) {
				f = ((b & c) | (~b & d)) >>> 0;
				g = i;
			} else if (i < 32) {
				f = ((d & b) | (~d & c)) >>> 0;
				g = (5 * i + 1) & 15;
			} else if (i < 48) {
				f = (b ^ c ^ d) >>> 0;
				g = (3 * i + 5) & 15;
			} else {
				f = (c ^ (b | ~d)) >>> 0;
				g = (7 * i) & 15;
			}
			const temp = d;
			d = c;
			c = b;
			b = (b + rotl32((a + f + MD5_K[i] + m[g]) >>> 0, MD5_S[i])) >>> 0;
			a = temp;
		}
		this.h[0] = (this.h[0] + a) >>> 0;
		this.h[1] = (this.h[1] + b) >>> 0;
		this.h[2] = (this.h[2] + c) >>> 0;
		this.h[3] = (this.h[3] + d) >>> 0;
	}
}

type HashAlgName = 'SHA256' | 'SHA1' | 'MD5';

function createBaseHash(alg: HashAlgName): StreamingHash {
	if (alg === 'SHA1') return new Sha1State();
	if (alg === 'MD5') return new Md5State();
	return new Sha256State();
}

function hashBytes(alg: HashAlgName, data: Uint8Array): Uint8Array {
	const h = createBaseHash(alg);
	h.update(data);
	return h.digest();
}

class HmacState implements StreamingHash {
	readonly digestSize: number;
	readonly blockSize = 64;
	private readonly alg: HashAlgName;
	private readonly opad: Uint8Array;
	private inner: StreamingHash;

	constructor(alg: HashAlgName, key: Uint8Array, existingInner?: StreamingHash, existingOpad?: Uint8Array) {
		this.alg = alg;
		if (existingInner && existingOpad) {
			this.inner = existingInner;
			this.opad = existingOpad;
			this.digestSize = existingInner.digestSize;
			return;
		}
		const k = key.length > 64 ? hashBytes(alg, key) : key;
		const ipad = new Uint8Array(64);
		this.opad = new Uint8Array(64);
		for (let i = 0; i < 64; i++) {
			const kb = i < k.length ? k[i] : 0;
			ipad[i] = kb ^ 0x36;
			this.opad[i] = kb ^ 0x5c;
		}
		this.inner = createBaseHash(alg);
		this.digestSize = this.inner.digestSize;
		this.inner.update(ipad);
	}

	update(data: Uint8Array): void {
		this.inner.update(data);
	}

	clone(): HmacState {
		return new HmacState(this.alg, new Uint8Array(0), this.inner.clone(), new Uint8Array(this.opad));
	}

	digest(): Uint8Array {
		const innerDigest = this.inner.digest();
		const outer = createBaseHash(this.alg);
		outer.update(this.opad);
		outer.update(innerDigest);
		return outer.digest();
	}
}

function hmacBytes(alg: HashAlgName, key: Uint8Array, data: Uint8Array): Uint8Array {
	const h = new HmacState(alg, key);
	h.update(data);
	return h.digest();
}

function pbkdf2Sync(
	alg: HashAlgName,
	password: Uint8Array,
	salt: Uint8Array,
	iterations: number,
	dkLen: number,
): Uint8Array {
	const hLen = alg === 'SHA256' ? 32 : alg === 'SHA1' ? 20 : 16;
	const l = Math.ceil(dkLen / hLen);
	const out = new Uint8Array(dkLen);
	const saltBlock = new Uint8Array(salt.length + 4);
	saltBlock.set(salt, 0);
	let outPos = 0;
	for (let blockIdx = 1; blockIdx <= l; blockIdx++) {
		saltBlock[salt.length] = (blockIdx >>> 24) & 0xff;
		saltBlock[salt.length + 1] = (blockIdx >>> 16) & 0xff;
		saltBlock[salt.length + 2] = (blockIdx >>> 8) & 0xff;
		saltBlock[salt.length + 3] = blockIdx & 0xff;
		let u = hmacBytes(alg, password, saltBlock);
		const t = new Uint8Array(u);
		for (let iter = 1; iter < iterations; iter++) {
			u = hmacBytes(alg, password, u);
			for (let j = 0; j < hLen; j++) {
				t[j] ^= u[j];
			}
		}
		const take = Math.min(hLen, dkLen - outPos);
		out.set(t.subarray(0, take), outPos);
		outPos += take;
	}
	return out;
}

// AES-128 / AES-192 / AES-256 (FIPS 197)

const AES_SBOX = new Uint8Array([
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	AES_INV_SBOX[AES_SBOX[i]] = i;
}

const AES_RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function xtime(a: number): number {
	return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff;
}

function gfMul(a: number, b: number): number {
	let p = 0;
	let aa = a;
	let bb = b;
	for (let i = 0; i < 8; i++) {
		if (bb & 1) p ^= aa;
		aa = xtime(aa);
		bb >>>= 1;
	}
	return p & 0xff;
}

interface AesSchedule {
	readonly nr: number;
	readonly rk: Uint8Array;
}

function aesExpandKey(key: Uint8Array): AesSchedule {
	let effectiveKey = key;
	if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
		effectiveKey = hashBytes('SHA256', key).subarray(0, 16);
	}
	const nk = effectiveKey.length / 4;
	const nr = nk + 6;
	const rk = new Uint8Array(16 * (nr + 1));
	rk.set(effectiveKey, 0);
	const temp = new Uint8Array(4);
	let i = nk;
	while (i < 4 * (nr + 1)) {
		const prev = (i - 1) * 4;
		temp[0] = rk[prev];
		temp[1] = rk[prev + 1];
		temp[2] = rk[prev + 2];
		temp[3] = rk[prev + 3];
		if (i % nk === 0) {
			const t0 = temp[0];
			temp[0] = AES_SBOX[temp[1]] ^ AES_RCON[i / nk];
			temp[1] = AES_SBOX[temp[2]];
			temp[2] = AES_SBOX[temp[3]];
			temp[3] = AES_SBOX[t0];
		} else if (nk > 6 && i % nk === 4) {
			temp[0] = AES_SBOX[temp[0]];
			temp[1] = AES_SBOX[temp[1]];
			temp[2] = AES_SBOX[temp[2]];
			temp[3] = AES_SBOX[temp[3]];
		}
		const prevNk = (i - nk) * 4;
		const dst = i * 4;
		rk[dst] = rk[prevNk] ^ temp[0];
		rk[dst + 1] = rk[prevNk + 1] ^ temp[1];
		rk[dst + 2] = rk[prevNk + 2] ^ temp[2];
		rk[dst + 3] = rk[prevNk + 3] ^ temp[3];
		i++;
	}
	return { nr, rk };
}

function aesEncryptBlock(input: Uint8Array, inOff: number, out: Uint8Array, outOff: number, sched: AesSchedule): void {
	const s = new Uint8Array(16);
	const rk = sched.rk;
	for (let i = 0; i < 16; i++) s[i] = input[inOff + i] ^ rk[i];

	for (let round = 1; round <= sched.nr; round++) {
		// SubBytes
		for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
		// ShiftRows
		let t = s[1];
		s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
		t = s[2]; s[2] = s[10]; s[10] = t;
		t = s[6]; s[6] = s[14]; s[14] = t;
		t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
		// MixColumns (skip on final round)
		if (round < sched.nr) {
			for (let c = 0; c < 4; c++) {
				const idx = c * 4;
				const a0 = s[idx], a1 = s[idx + 1], a2 = s[idx + 2], a3 = s[idx + 3];
				const xorAll = a0 ^ a1 ^ a2 ^ a3;
				s[idx] = a0 ^ xorAll ^ xtime(a0 ^ a1);
				s[idx + 1] = a1 ^ xorAll ^ xtime(a1 ^ a2);
				s[idx + 2] = a2 ^ xorAll ^ xtime(a2 ^ a3);
				s[idx + 3] = a3 ^ xorAll ^ xtime(a3 ^ a0);
			}
		}
		// AddRoundKey
		const rOff = round * 16;
		for (let i = 0; i < 16; i++) s[i] ^= rk[rOff + i];
	}
	out.set(s, outOff);
}

function aesDecryptBlock(input: Uint8Array, inOff: number, out: Uint8Array, outOff: number, sched: AesSchedule): void {
	const s = new Uint8Array(16);
	const rk = sched.rk;
	const lastOff = sched.nr * 16;
	for (let i = 0; i < 16; i++) s[i] = input[inOff + i] ^ rk[lastOff + i];

	for (let round = sched.nr - 1; round >= 0; round--) {
		// InvShiftRows
		let t = s[13];
		s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
		t = s[2]; s[2] = s[10]; s[10] = t;
		t = s[6]; s[6] = s[14]; s[14] = t;
		t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
		// InvSubBytes
		for (let i = 0; i < 16; i++) s[i] = AES_INV_SBOX[s[i]];
		// AddRoundKey
		const rOff = round * 16;
		for (let i = 0; i < 16; i++) s[i] ^= rk[rOff + i];
		// InvMixColumns (skip on round 0)
		if (round > 0) {
			for (let c = 0; c < 4; c++) {
				const idx = c * 4;
				const a0 = s[idx], a1 = s[idx + 1], a2 = s[idx + 2], a3 = s[idx + 3];
				s[idx] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
				s[idx + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
				s[idx + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
				s[idx + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
			}
		}
	}
	out.set(s, outOff);
}

function pkcs7Pad(data: Uint8Array): Uint8Array {
	const padLen = 16 - (data.length % 16);
	const out = new Uint8Array(data.length + padLen);
	out.set(data, 0);
	out.fill(padLen, data.length);
	return out;
}

function pkcs7Unpad(data: Uint8Array): Uint8Array | null {
	if (data.length === 0 || data.length % 16 !== 0) return null;
	const padLen = data[data.length - 1];
	if (padLen < 1 || padLen > 16) return null;
	for (let i = data.length - padLen; i < data.length; i++) {
		if (data[i] !== padLen) return null;
	}
	return data.subarray(0, data.length - padLen);
}

function aesCbcEncrypt(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, pad: boolean): { out: Uint8Array; nextIv: Uint8Array } {
	const sched = aesExpandKey(key);
	const input = pad ? pkcs7Pad(plaintext) : plaintext;
	const out = new Uint8Array(input.length);
	const prev = new Uint8Array(16);
	prev.set(iv.subarray(0, Math.min(16, iv.length)), 0);
	const xored = new Uint8Array(16);
	for (let off = 0; off < input.length; off += 16) {
		for (let i = 0; i < 16; i++) xored[i] = input[off + i] ^ prev[i];
		aesEncryptBlock(xored, 0, out, off, sched);
		prev.set(out.subarray(off, off + 16), 0);
	}
	return { out, nextIv: prev };
}

function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array, unpad: boolean): { out: Uint8Array; nextIv: Uint8Array } | null {
	if (ciphertext.length % 16 !== 0) return null;
	const sched = aesExpandKey(key);
	const raw = new Uint8Array(ciphertext.length);
	const prev = new Uint8Array(16);
	prev.set(iv.subarray(0, Math.min(16, iv.length)), 0);
	const dec = new Uint8Array(16);
	for (let off = 0; off < ciphertext.length; off += 16) {
		aesDecryptBlock(ciphertext, off, dec, 0, sched);
		for (let i = 0; i < 16; i++) raw[off + i] = dec[i] ^ prev[i];
		prev.set(ciphertext.subarray(off, off + 16), 0);
	}
	if (unpad) {
		const unpadded = pkcs7Unpad(raw);
		if (!unpadded) return null;
		return { out: unpadded, nextIv: prev };
	}
	return { out: raw, nextIv: prev };
}

function aesEcbEncrypt(key: Uint8Array, plaintext: Uint8Array, pad: boolean): Uint8Array {
	const sched = aesExpandKey(key);
	const input = pad ? pkcs7Pad(plaintext) : plaintext;
	const out = new Uint8Array(input.length);
	for (let off = 0; off < input.length; off += 16) {
		aesEncryptBlock(input, off, out, off, sched);
	}
	return out;
}

function aesEcbDecrypt(key: Uint8Array, ciphertext: Uint8Array, unpad: boolean): Uint8Array | null {
	if (ciphertext.length % 16 !== 0) return null;
	const sched = aesExpandKey(key);
	const raw = new Uint8Array(ciphertext.length);
	for (let off = 0; off < ciphertext.length; off += 16) {
		aesDecryptBlock(ciphertext, off, raw, off, sched);
	}
	return unpad ? pkcs7Unpad(raw) : raw;
}

// AES-GCM (NIST SP 800-38D)

function ghashMul(x: Uint8Array, y: Uint8Array): Uint8Array {
	const z = new Uint8Array(16);
	const v = new Uint8Array(y);
	for (let i = 0; i < 16; i++) {
		const xi = x[i];
		for (let bit = 7; bit >= 0; bit--) {
			if ((xi >>> bit) & 1) {
				for (let k = 0; k < 16; k++) z[k] ^= v[k];
			}
			const lsb = v[15] & 1;
			for (let k = 15; k > 0; k--) {
				v[k] = ((v[k] >>> 1) | ((v[k - 1] & 1) << 7)) & 0xff;
			}
			v[0] = (v[0] >>> 1) & 0xff;
			if (lsb) v[0] ^= 0xe1;
		}
	}
	return z;
}

function ghashUpdate(h: Uint8Array, state: Uint8Array, data: Uint8Array): Uint8Array {
	let y: Uint8Array = new Uint8Array(state);
	for (let off = 0; off < data.length; off += 16) {
		const take = Math.min(16, data.length - off);
		for (let i = 0; i < take; i++) y[i] ^= data[off + i];
		y = ghashMul(y, h);
	}
	return y;
}

function gcmInc32(counter: Uint8Array): void {
	let c = ((counter[12] << 24) | (counter[13] << 16) | (counter[14] << 8) | counter[15]) >>> 0;
	c = (c + 1) >>> 0;
	counter[12] = (c >>> 24) & 0xff;
	counter[13] = (c >>> 16) & 0xff;
	counter[14] = (c >>> 8) & 0xff;
	counter[15] = c & 0xff;
}

function gcmDeriveJ0(h: Uint8Array, nonce: Uint8Array): Uint8Array {
	if (nonce.length === 12) {
		const j0 = new Uint8Array(16);
		j0.set(nonce, 0);
		j0[15] = 1;
		return j0;
	}
	let y = ghashUpdate(h, new Uint8Array(16), nonce);
	const lenBlock = new Uint8Array(16);
	const bitLenHi = Math.floor((nonce.length * 8) / 0x1_0000_0000) >>> 0;
	const bitLenLo = (nonce.length * 8) >>> 0;
	lenBlock[8] = (bitLenHi >>> 24) & 0xff;
	lenBlock[9] = (bitLenHi >>> 16) & 0xff;
	lenBlock[10] = (bitLenHi >>> 8) & 0xff;
	lenBlock[11] = bitLenHi & 0xff;
	lenBlock[12] = (bitLenLo >>> 24) & 0xff;
	lenBlock[13] = (bitLenLo >>> 16) & 0xff;
	lenBlock[14] = (bitLenLo >>> 8) & 0xff;
	lenBlock[15] = bitLenLo & 0xff;
	y = ghashUpdate(h, y, lenBlock);
	return y;
}

function gcmComputeTag(sched: AesSchedule, h: Uint8Array, j0: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array, tagLen: number): Uint8Array {
	let s: Uint8Array = new Uint8Array(16);
	if (aad.length > 0) s = ghashUpdate(h, s, aad);
	if (ciphertext.length > 0) s = ghashUpdate(h, s, ciphertext);
	const lenBlock = new Uint8Array(16);
	const aadBitsHi = Math.floor((aad.length * 8) / 0x1_0000_0000) >>> 0;
	const aadBitsLo = (aad.length * 8) >>> 0;
	const ctBitsHi = Math.floor((ciphertext.length * 8) / 0x1_0000_0000) >>> 0;
	const ctBitsLo = (ciphertext.length * 8) >>> 0;
	lenBlock[0] = (aadBitsHi >>> 24) & 0xff;
	lenBlock[1] = (aadBitsHi >>> 16) & 0xff;
	lenBlock[2] = (aadBitsHi >>> 8) & 0xff;
	lenBlock[3] = aadBitsHi & 0xff;
	lenBlock[4] = (aadBitsLo >>> 24) & 0xff;
	lenBlock[5] = (aadBitsLo >>> 16) & 0xff;
	lenBlock[6] = (aadBitsLo >>> 8) & 0xff;
	lenBlock[7] = aadBitsLo & 0xff;
	lenBlock[8] = (ctBitsHi >>> 24) & 0xff;
	lenBlock[9] = (ctBitsHi >>> 16) & 0xff;
	lenBlock[10] = (ctBitsHi >>> 8) & 0xff;
	lenBlock[11] = ctBitsHi & 0xff;
	lenBlock[12] = (ctBitsLo >>> 24) & 0xff;
	lenBlock[13] = (ctBitsLo >>> 16) & 0xff;
	lenBlock[14] = (ctBitsLo >>> 8) & 0xff;
	lenBlock[15] = ctBitsLo & 0xff;
	s = ghashUpdate(h, s, lenBlock);
	const eJ0 = new Uint8Array(16);
	aesEncryptBlock(j0, 0, eJ0, 0, sched);
	const fullTag = new Uint8Array(16);
	for (let i = 0; i < 16; i++) fullTag[i] = s[i] ^ eJ0[i];
	return fullTag.subarray(0, Math.min(16, tagLen));
}

function aesGcmEncrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	aad: Uint8Array,
	plaintext: Uint8Array,
	tagLen: number,
): { ciphertext: Uint8Array; tag: Uint8Array } {
	const sched = aesExpandKey(key);
	const h = new Uint8Array(16);
	aesEncryptBlock(new Uint8Array(16), 0, h, 0, sched);
	const j0 = gcmDeriveJ0(h, nonce);
	const ctr = new Uint8Array(j0);
	const ciphertext = new Uint8Array(plaintext.length);
	const ks = new Uint8Array(16);
	for (let off = 0; off < plaintext.length; off += 16) {
		gcmInc32(ctr);
		aesEncryptBlock(ctr, 0, ks, 0, sched);
		const take = Math.min(16, plaintext.length - off);
		for (let i = 0; i < take; i++) ciphertext[off + i] = plaintext[off + i] ^ ks[i];
	}
	const tag = gcmComputeTag(sched, h, j0, aad, ciphertext, tagLen);
	return { ciphertext, tag };
}

function aesGcmDecrypt(
	key: Uint8Array,
	nonce: Uint8Array,
	aad: Uint8Array,
	ciphertext: Uint8Array,
	expectedTag: Uint8Array,
): Uint8Array | null {
	const sched = aesExpandKey(key);
	const h = new Uint8Array(16);
	aesEncryptBlock(new Uint8Array(16), 0, h, 0, sched);
	const j0 = gcmDeriveJ0(h, nonce);
	const computedTag = gcmComputeTag(sched, h, j0, aad, ciphertext, expectedTag.length);
	let diff = 0;
	for (let i = 0; i < expectedTag.length; i++) {
		diff |= computedTag[i] ^ expectedTag[i];
	}
	if (diff !== 0) return null;
	const ctr = new Uint8Array(j0);
	const plaintext = new Uint8Array(ciphertext.length);
	const ks = new Uint8Array(16);
	for (let off = 0; off < ciphertext.length; off += 16) {
		gcmInc32(ctr);
		aesEncryptBlock(ctr, 0, ks, 0, sched);
		const take = Math.min(16, ciphertext.length - off);
		for (let i = 0; i < take; i++) plaintext[off + i] = ciphertext[off + i] ^ ks[i];
	}
	return plaintext;
}

// Helper utilities

function normalizeSecurityDllKey(dllName: string): string {
	const slashIdx = Math.max(dllName.lastIndexOf('\\'), dllName.lastIndexOf('/'));
	const base = (slashIdx >= 0 ? dllName.slice(slashIdx + 1) : dllName).toLowerCase();
	const stripped = base.endsWith('.dll') ? base.slice(0, -4) : base;
	if (stripped.startsWith('api-ms-win-security-credentials-')) return 'advapi32';
	if (stripped.startsWith('api-ms-win-security-sddl-')) return 'advapi32';
	if (stripped.startsWith('api-ms-win-security-base-')) return 'advapi32';
	if (stripped.startsWith('api-ms-win-security-lsalookup-')) return 'advapi32';
	if (stripped.startsWith('api-ms-win-core-dpapi-') || stripped === 'cryptbase') return 'dpapi';
	if (stripped === 'bcryptprimitives') return 'bcrypt';
	if (stripped === 'netutils' || stripped === 'wkssvc' || stripped === 'samcli' || stripped === 'srvcli' || stripped === 'logoncli') return 'netapi32';
	return stripped;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function guidToKey(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < 16; i++) {
		out += bytes[i].toString(16).padStart(2, '0');
	}
	return out;
}

function encodeUtf16LeBytes(text: string): Uint8Array {
	const out = new Uint8Array(text.length * 2);
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		out[i * 2] = c & 0xff;
		out[i * 2 + 1] = (c >>> 8) & 0xff;
	}
	return out;
}

function decodeUtf16LeBytes(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i + 1 < bytes.length; i += 2) {
		const c = bytes[i] | (bytes[i + 1] << 8);
		out += String.fromCharCode(c);
	}
	return out;
}

function wildcardMatch(pattern: string, text: string): boolean {
	const p = pattern.toLowerCase();
	const t = text.toLowerCase();
	let pi = 0;
	let ti = 0;
	let starIdx = -1;
	let matchIdx = 0;
	while (ti < t.length) {
		if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
			pi++;
			ti++;
		} else if (pi < p.length && p[pi] === '*') {
			starIdx = pi++;
			matchIdx = ti;
		} else if (starIdx !== -1) {
			pi = starIdx + 1;
			ti = ++matchIdx;
		} else {
			return false;
		}
	}
	while (pi < p.length && p[pi] === '*') pi++;
	return pi === p.length;
}

function nowFiletime(): bigint {
	const EPOCH_DIFF = 116444736000000000n;
	return BigInt(Date.now()) * 10000n + EPOCH_DIFF;
}

// SID binary encoding / decoding helpers

function encodeSidBytes(authority: number, subAuthorities: readonly number[]): Uint8Array {
	const out = new Uint8Array(8 + subAuthorities.length * 4);
	out[0] = 1; // Revision
	out[1] = subAuthorities.length & 0xff;
	const hi = Math.floor(authority / 0x1_0000_0000);
	const lo = authority >>> 0;
	out[2] = (hi >>> 8) & 0xff;
	out[3] = hi & 0xff;
	out[4] = (lo >>> 24) & 0xff;
	out[5] = (lo >>> 16) & 0xff;
	out[6] = (lo >>> 8) & 0xff;
	out[7] = lo & 0xff;
	for (let i = 0; i < subAuthorities.length; i++) {
		const sa = subAuthorities[i] >>> 0;
		const off = 8 + i * 4;
		out[off] = sa & 0xff;
		out[off + 1] = (sa >>> 8) & 0xff;
		out[off + 2] = (sa >>> 16) & 0xff;
		out[off + 3] = (sa >>> 24) & 0xff;
	}
	return out;
}

function formatSidBytes(bytes: Uint8Array): string | null {
	if (bytes.length < 8) return null;
	const rev = bytes[0];
	const count = bytes[1];
	if (rev !== 1 || count > 15 || bytes.length < 8 + count * 4) return null;
	const hi = ((bytes[2] << 8) | bytes[3]) >>> 0;
	const lo = ((bytes[4] << 24) | (bytes[5] << 16) | (bytes[6] << 8) | bytes[7]) >>> 0;
	const auth = hi * 0x1_0000_0000 + lo;
	let out = `S-${rev}-${auth}`;
	for (let i = 0; i < count; i++) {
		const off = 8 + i * 4;
		const sa = (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
		out += `-${sa}`;
	}
	return out;
}

const SDDL_SID_ALIASES: Record<string, string> = {
	WD: 'S-1-1-0',
	SY: 'S-1-5-18',
	LS: 'S-1-5-19',
	NS: 'S-1-5-20',
	BA: 'S-1-5-32-544',
	BU: 'S-1-5-32-545',
	AU: 'S-1-5-11',
	IU: 'S-1-5-4',
	PS: 'S-1-5-10',
	OW: 'S-1-3-4',
};

function parseSidString(sidStr: string): Uint8Array | null {
	const trimmed = sidStr.trim();
	const expanded = SDDL_SID_ALIASES[trimmed.toUpperCase()] ?? trimmed;
	const parts = expanded.split('-');
	if (parts.length < 3 || parts[0].toUpperCase() !== 'S') return null;
	const rev = Number(parts[1]);
	if (!Number.isInteger(rev) || rev !== 1) return null;
	const auth = parts[2].startsWith('0x') || parts[2].startsWith('0X')
		? parseInt(parts[2], 16)
		: Number(parts[2]);
	if (!Number.isFinite(auth) || auth < 0) return null;
	const subs: number[] = [];
	for (let i = 3; i < parts.length; i++) {
		const n = Number(parts[i]);
		if (!Number.isInteger(n) || n < 0 || n > 0xffff_ffff) return null;
		subs.push(n >>> 0);
	}
	if (subs.length > 15) return null;
	return encodeSidBytes(auth, subs);
}

// Well-known SIDs
const SID_EVERYONE = encodeSidBytes(1, [0]);
const SID_AUTHENTICATED_USERS = encodeSidBytes(5, [11]);
const SID_SYSTEM = encodeSidBytes(5, [18]);
const SID_ADMINS = encodeSidBytes(5, [32, 544]);
const SID_USERS = encodeSidBytes(5, [32, 545]);
const SID_DEFAULT_USER = encodeSidBytes(5, [21, 3623811015, 3361044348, 30300820, 1001]);
const SID_MEDIUM_INTEGRITY = encodeSidBytes(16, [8192]);

// Internal state record types

export interface CredentialAttributeRecord {
	keyword: string;
	flags: number;
	value: Uint8Array;
}

export interface CredentialRecord {
	flags: number;
	type: number;
	targetName: string;
	comment: string;
	lastWritten: bigint;
	blob: Uint8Array;
	persist: number;
	attributes: CredentialAttributeRecord[];
	targetAlias: string;
	userName: string;
}

interface VaultElementValue {
	schemaElementId: number;
	type: number;
	strVal?: string;
	bytesVal?: Uint8Array;
	guidVal?: Uint8Array;
	numVal?: number;
}

interface VaultItemRecord {
	schemaId: Uint8Array;
	friendlyName: string;
	resource: VaultElementValue | null;
	identity: VaultElementValue | null;
	authenticator: VaultElementValue | null;
	lastModified: bigint;
	flags: number;
}

interface VaultStore {
	guid: Uint8Array;
	items: Map<string, VaultItemRecord>;
}

interface BCryptAlgEntry {
	algId: string;
	isHmac: boolean;
	chainingMode: string;
}

interface BCryptHashEntry {
	algId: HashAlgName;
	isHmac: boolean;
	state: StreamingHash;
}

interface BCryptKeyEntry {
	algId: string;
	chainingMode: string;
	keyBytes: Uint8Array;
	isAsymmetric: boolean;
}

interface CapiHashEntry {
	algId: number;
	hashAlg: HashAlgName;
	state: StreamingHash;
	finishedDigest: Uint8Array | null;
}

interface CapiKeyEntry {
	algId: number;
	keyBytes: Uint8Array;
}

interface CatAdminEntry {
	hashAlg: HashAlgName;
}

interface WinTrustStateEntry {
	provDataAddr: number;
	signerAddr: number;
	certAddr: number;
}

interface TokenEntry {
	isRestricted: boolean;
	tokenType: number;
	impersonationLevel: number;
}

export interface WinSecurityDllPackOptions {
	userName?: string;
	domainName?: string;
	computerName?: string;
	setLastError?: (err: number) => void;
	readFileBytes?: (hFile: number) => Uint8Array | null;
}

export class WinSecurityDllPack {
	private readonly userName: string;
	private readonly domainName: string;
	private readonly computerName: string;
	private readonly setLastErrorCb?: (err: number) => void;
	private readonly readFileBytesCb?: (hFile: number) => Uint8Array | null;

	lastError = ERROR_SUCCESS;

	// Disjoint handle range 0x6400_0004+
	private nextHandle = 0x6400_0004;
	private prngState = 0x73c1_9a4d;
	private dpapiNonceCounter = 1;
	private readonly sessionMasterKey: Uint8Array;

	// Credential Manager store (persistent per session)
	readonly credentials = new Map<string, CredentialRecord>();

	// Vault stores (keyed by hex GUID) and open vault handles
	private readonly vaults = new Map<string, VaultStore>();
	private readonly vaultHandles = new Map<number, string>();

	// CNG (bcrypt.dll) tables
	private readonly bcryptAlgs = new Map<number, BCryptAlgEntry>();
	private readonly bcryptHashes = new Map<number, BCryptHashEntry>();
	private readonly bcryptKeys = new Map<number, BCryptKeyEntry>();

	// Classic CryptoAPI tables
	private readonly capiHashes = new Map<number, CapiHashEntry>();
	private readonly capiKeys = new Map<number, CapiKeyEntry>();

	// WinTrust / Catalog tables
	private readonly catAdmins = new Map<number, CatAdminEntry>();
	private readonly winTrustStates = new Map<number, WinTrustStateEntry>();

	// Token table
	private readonly tokens = new Map<number, TokenEntry>();

	constructor(options: WinSecurityDllPackOptions = {}) {
		this.userName = options.userName ?? 'User';
		this.domainName = options.domainName ?? 'VIBEOS';
		this.computerName = options.computerName ?? 'VIBEOS';
		this.setLastErrorCb = options.setLastError;
		this.readFileBytesCb = options.readFileBytes;

		// Deterministic per-session 32-byte master key for DPAPI
		const seedStr = `vibeOS-dpapi-session-${this.computerName}-${this.userName}`;
		const seedBytes = new Uint8Array(seedStr.length);
		for (let i = 0; i < seedStr.length; i++) seedBytes[i] = seedStr.charCodeAt(i) & 0xff;
		this.sessionMasterKey = hashBytes('SHA256', seedBytes);

		// Pre-register the default Web Credentials Vault
		const defKey = guidToKey(DEFAULT_VAULT_GUID);
		this.vaults.set(defKey, { guid: new Uint8Array(DEFAULT_VAULT_GUID), items: new Map() });
	}

	private setLastError(err: number): void {
		this.lastError = err >>> 0;
		this.setLastErrorCb?.(this.lastError);
	}

	private allocHandle(): number {
		const h = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + 4) >>> 0;
		return h;
	}

	private readArg(cpu: X86Cpu, index: number): number {
		const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
		if (x64.isX64 && x64.readArg) return x64.readArg(index);
		return cpu.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = cpu.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private nextRandomByte(): number {
		let s = this.prngState >>> 0;
		s ^= (s << 13) >>> 0;
		s ^= s >>> 17;
		s ^= (s << 5) >>> 0;
		this.prngState = s >>> 0;
		return s & 0xff;
	}

	private fillRandom(out: Uint8Array): void {
		for (let i = 0; i < out.length; i++) {
			out[i] = this.nextRandomByte();
		}
	}

	private readGuestString(mem: GuestMemory, ptr: number, wide: boolean): string {
		if (ptr === 0) return '';
		return wide ? mem.readWString(ptr) : mem.readCString(ptr);
	}

	private allocGuestString(mem: GuestMemory, text: string, wide: boolean): number {
		if (wide) {
			const buf = mem.heapAlloc((text.length + 1) * 2, true);
			if (buf !== 0) mem.writeWString(buf, text);
			return buf;
		}
		const buf = mem.heapAlloc(text.length + 1, true);
		if (buf !== 0) mem.writeCString(buf, text);
		return buf;
	}

	private writeStringToBuffer(
		mem: GuestMemory,
		bufPtr: number,
		cchPtr: number,
		text: string,
		wide: boolean,
	): boolean {
		if (cchPtr === 0) return false;
		const avail = mem.readU32(cchPtr);
		const needed = text.length + 1;
		if (bufPtr === 0 || avail < needed) {
			mem.writeU32(cchPtr, needed);
			return false;
		}
		if (wide) {
			mem.writeWString(bufPtr, text, avail);
		} else {
			mem.writeCString(bufPtr, text, avail);
		}
		mem.writeU32(cchPtr, text.length);
		return true;
	}

	/**
	 * Synchronous HLE dispatcher for Windows security, credential, crypto, trust and NetAPI DLLs.
	 * Returns true if the call was handled, false otherwise.
	 */
	dispatch(cpu: X86Cpu, dllName: string, fnName: string): boolean {
		const dll = normalizeSecurityDllKey(dllName);
		switch (dll) {
			case 'dpapi':
				return this.dispatchDpapi(cpu, fnName);
			case 'crypt32':
				return this.dispatchDpapi(cpu, fnName);
			case 'advapi32':
				return this.dispatchAdvapi32(cpu, fnName);
			case 'credui':
				return this.dispatchCredMan(cpu, fnName);
			case 'vaultcli':
				return this.dispatchVaultCli(cpu, fnName);
			case 'bcrypt':
				return this.dispatchBCrypt(cpu, fnName);
			case 'wintrust':
				return this.dispatchWinTrust(cpu, fnName);
			case 'cryptnet':
				return this.dispatchCryptNet(cpu, fnName);
			case 'netapi32':
				return this.dispatchNetApi32(cpu, fnName);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. dpapi.dll & crypt32.dll memory protection + DataNoUI
	// =========================================================================

	private deriveDpapiMemoryKeyIv(dwFlags: number): { key: Uint8Array; iv: Uint8Array } {
		const scope = dwFlags & 0x3;
		const material = new Uint8Array(this.sessionMasterKey.length + 5);
		material.set(this.sessionMasterKey, 0);
		material[32] = 0x4d; // 'M'
		material[33] = scope & 0xff;
		material[34] = (dwFlags >>> 8) & 0xff;
		material[35] = (dwFlags >>> 16) & 0xff;
		material[36] = (dwFlags >>> 24) & 0xff;
		const derived = hashBytes('SHA256', material);
		return {
			key: derived.subarray(0, 16),
			iv: derived.subarray(16, 32),
		};
	}

	private deriveDpapiNoUiKeys(
		entropy: Uint8Array | null,
		password: Uint8Array | null,
		dwFlags: number,
	): { encKey: Uint8Array; macKey: Uint8Array } {
		const h = new Sha256State();
		h.update(this.sessionMasterKey);
		const flagBuf = new Uint8Array([dwFlags & 0xff, (dwFlags >>> 8) & 0xff, (dwFlags >>> 16) & 0xff, (dwFlags >>> 24) & 0xff]);
		h.update(flagBuf);
		if (entropy && entropy.length > 0) {
			h.update(new Uint8Array([0x45]));
			h.update(entropy);
		}
		if (password && password.length > 0) {
			h.update(new Uint8Array([0x50]));
			h.update(password);
		}
		const base = h.digest();
		const encKey = hashBytes('SHA256', new Uint8Array([...base, 0x01])).subarray(0, 16);
		const macKey = hashBytes('SHA256', new Uint8Array([...base, 0x02]));
		return { encKey, macKey };
	}

	private dispatchDpapi(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'CryptProtectMemory': {
				const pDataIn = this.readArg(cpu, 0);
				const cbDataIn = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2);
				if (pDataIn === 0 || cbDataIn === 0 || (cbDataIn % CRYPTPROTECTMEMORY_BLOCK_SIZE) !== 0) {
					this.setLastError(ERROR_INVALID_USER_BUFFER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const plain = mem.readBytes(pDataIn, cbDataIn);
				const { key, iv } = this.deriveDpapiMemoryKeyIv(dwFlags);
				const { out } = aesCbcEncrypt(key, iv, plain, false);
				mem.writeBytes(pDataIn, out);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CryptUnprotectMemory': {
				const pDataIn = this.readArg(cpu, 0);
				const cbDataIn = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2);
				if (pDataIn === 0 || cbDataIn === 0 || (cbDataIn % CRYPTPROTECTMEMORY_BLOCK_SIZE) !== 0) {
					this.setLastError(ERROR_INVALID_USER_BUFFER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const cipher = mem.readBytes(pDataIn, cbDataIn);
				const { key, iv } = this.deriveDpapiMemoryKeyIv(dwFlags);
				const res = aesCbcDecrypt(key, iv, cipher, false);
				if (!res) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				mem.writeBytes(pDataIn, res.out);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CryptProtectDataNoUI': {
				// BOOL CryptProtectDataNoUI(pDataIn, szDataDescr, pOptionalEntropy, pvReserved, pPromptStruct, dwFlags, pbOptionalPassword, cbOptionalPassword, pDataOut)
				const pDataIn = this.readArg(cpu, 0);
				const szDataDescr = this.readArg(cpu, 1);
				const pEntropy = this.readArg(cpu, 2);
				const dwFlags = this.readArg(cpu, 5);
				const pbPassword = this.readArg(cpu, 6);
				const cbPassword = this.readArg(cpu, 7);
				const pDataOut = this.readArg(cpu, 8);
				if (pDataIn === 0 || pDataOut === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const cbIn = mem.readU32(pDataIn);
				const pbIn = mem.readU32(pDataIn + 4);
				const plain = cbIn > 0 && pbIn !== 0 ? mem.readBytes(pbIn, cbIn) : new Uint8Array(0);
				const descr = szDataDescr !== 0 ? mem.readWString(szDataDescr) : '';
				const descrBytes = encodeUtf16LeBytes(descr);
				let entropy: Uint8Array | null = null;
				if (pEntropy !== 0) {
					const cbEnt = mem.readU32(pEntropy);
					const pbEnt = mem.readU32(pEntropy + 4);
					if (cbEnt > 0 && pbEnt !== 0) entropy = mem.readBytes(pbEnt, cbEnt);
				}
				const password = pbPassword !== 0 && cbPassword > 0 ? mem.readBytes(pbPassword, cbPassword) : null;
				const { encKey, macKey } = this.deriveDpapiNoUiKeys(entropy, password, dwFlags);

				const iv = new Uint8Array(16);
				const nonce = this.dpapiNonceCounter++;
				iv[0] = nonce & 0xff;
				iv[1] = (nonce >>> 8) & 0xff;
				iv[2] = (nonce >>> 16) & 0xff;
				iv[3] = (nonce >>> 24) & 0xff;
				for (let i = 4; i < 16; i++) iv[i] = this.nextRandomByte();

				// Payload = [4-byte descrByteLen][descrBytes][plain]
				const payload = new Uint8Array(4 + descrBytes.length + plain.length);
				payload[0] = descrBytes.length & 0xff;
				payload[1] = (descrBytes.length >>> 8) & 0xff;
				payload[2] = (descrBytes.length >>> 16) & 0xff;
				payload[3] = (descrBytes.length >>> 24) & 0xff;
				payload.set(descrBytes, 4);
				payload.set(plain, 4 + descrBytes.length);

				const { out: ct } = aesCbcEncrypt(encKey, iv, payload, true);
				// Envelope = [8-byte magic][16-byte iv][32-byte hmac][ct]
				const envelope = new Uint8Array(8 + 16 + 32 + ct.length);
				envelope.set(DPAPI_NOUI_MAGIC, 0);
				envelope.set(iv, 8);
				const macInput = new Uint8Array(16 + ct.length);
				macInput.set(iv, 0);
				macInput.set(ct, 16);
				const tag = hmacBytes('SHA256', macKey, macInput);
				envelope.set(tag, 24);
				envelope.set(ct, 56);

				const outBuf = mem.heapAlloc(envelope.length, false);
				mem.writeBytes(outBuf, envelope);
				mem.writeU32(pDataOut, envelope.length);
				mem.writeU32(pDataOut + 4, outBuf);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 9);
				return true;
			}
			case 'CryptUnprotectDataNoUI': {
				// BOOL CryptUnprotectDataNoUI(pDataIn, ppszDataDescr, pOptionalEntropy, pvReserved, pPromptStruct, dwFlags, pbOptionalPassword, cbOptionalPassword, pDataOut)
				const pDataIn = this.readArg(cpu, 0);
				const ppszDataDescr = this.readArg(cpu, 1);
				const pEntropy = this.readArg(cpu, 2);
				const dwFlags = this.readArg(cpu, 5);
				const pbPassword = this.readArg(cpu, 6);
				const cbPassword = this.readArg(cpu, 7);
				const pDataOut = this.readArg(cpu, 8);
				if (pDataIn === 0 || pDataOut === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const cbIn = mem.readU32(pDataIn);
				const pbIn = mem.readU32(pDataIn + 4);
				if (cbIn < 56 || pbIn === 0) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const env = mem.readBytes(pbIn, cbIn);
				if (!bytesEqual(env.subarray(0, 8), DPAPI_NOUI_MAGIC)) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				let entropy: Uint8Array | null = null;
				if (pEntropy !== 0) {
					const cbEnt = mem.readU32(pEntropy);
					const pbEnt = mem.readU32(pEntropy + 4);
					if (cbEnt > 0 && pbEnt !== 0) entropy = mem.readBytes(pbEnt, cbEnt);
				}
				const password = pbPassword !== 0 && cbPassword > 0 ? mem.readBytes(pbPassword, cbPassword) : null;
				const { encKey, macKey } = this.deriveDpapiNoUiKeys(entropy, password, dwFlags);

				const iv = env.subarray(8, 24);
				const expectedTag = env.subarray(24, 56);
				const ct = env.subarray(56);
				const macInput = new Uint8Array(16 + ct.length);
				macInput.set(iv, 0);
				macInput.set(ct, 16);
				const actualTag = hmacBytes('SHA256', macKey, macInput);
				if (!bytesEqual(expectedTag, actualTag)) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const dec = aesCbcDecrypt(encKey, iv, ct, true);
				if (!dec || dec.out.length < 4) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const descrByteLen = (dec.out[0] | (dec.out[1] << 8) | (dec.out[2] << 16) | (dec.out[3] << 24)) >>> 0;
				if (4 + descrByteLen > dec.out.length) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const descr = decodeUtf16LeBytes(dec.out.subarray(4, 4 + descrByteLen));
				const plain = dec.out.subarray(4 + descrByteLen);
				const outBuf = mem.heapAlloc(Math.max(1, plain.length), true);
				if (plain.length > 0) mem.writeBytes(outBuf, plain);
				mem.writeU32(pDataOut, plain.length);
				mem.writeU32(pDataOut + 4, outBuf);
				if (ppszDataDescr !== 0) {
					const descrPtr = this.allocGuestString(mem, descr, true);
					mem.writeU32(ppszDataDescr, descrPtr);
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 9);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2. Windows Credential Manager (advapi32.dll / credui.dll)
	// =========================================================================

	private credKey(type: number, targetName: string): string {
		return `${type}:${targetName.toLowerCase()}`;
	}

	private readCredentialFromGuest(mem: GuestMemory, ptr: number, wide: boolean): CredentialRecord {
		const flags = mem.readU32(ptr);
		const type = mem.readU32(ptr + 4);
		const targetName = this.readGuestString(mem, mem.readU32(ptr + 8), wide);
		const comment = this.readGuestString(mem, mem.readU32(ptr + 12), wide);
		const blobSize = mem.readU32(ptr + 24);
		const blobPtr = mem.readU32(ptr + 28);
		const blob = blobSize > 0 && blobPtr !== 0 ? new Uint8Array(mem.readBytes(blobPtr, blobSize)) : new Uint8Array(0);
		const persist = mem.readU32(ptr + 32) || CRED_PERSIST_SESSION;
		const attrCount = mem.readU32(ptr + 36);
		const attrPtr = mem.readU32(ptr + 40);
		const attributes: CredentialAttributeRecord[] = [];
		if (attrPtr !== 0 && attrCount > 0 && attrCount <= 64) {
			for (let i = 0; i < attrCount; i++) {
				const a = attrPtr + i * 16;
				const keyword = this.readGuestString(mem, mem.readU32(a), wide);
				const aFlags = mem.readU32(a + 4);
				const valSize = mem.readU32(a + 8);
				const valPtr = mem.readU32(a + 12);
				const value = valSize > 0 && valPtr !== 0 ? new Uint8Array(mem.readBytes(valPtr, valSize)) : new Uint8Array(0);
				attributes.push({ keyword, flags: aFlags, value });
			}
		}
		const targetAlias = this.readGuestString(mem, mem.readU32(ptr + 44), wide);
		const userName = this.readGuestString(mem, mem.readU32(ptr + 48), wide);
		return {
			flags,
			type,
			targetName,
			comment,
			lastWritten: nowFiletime(),
			blob,
			persist,
			attributes,
			targetAlias,
			userName,
		};
	}

	private calcCredDataSize(rec: CredentialRecord, wide: boolean): number {
		const charSize = wide ? 2 : 1;
		const strBytes = (s: string): number => (s.length > 0 ? (s.length + 1) * charSize : 0);
		let size = 52;
		size += strBytes(rec.targetName);
		size += strBytes(rec.comment);
		size += strBytes(rec.targetAlias);
		size += strBytes(rec.userName);
		size = (size + 3) & ~3;
		size += rec.blob.length;
		size = (size + 3) & ~3;
		size += rec.attributes.length * 16;
		for (const attr of rec.attributes) {
			size += strBytes(attr.keyword);
			size = (size + 3) & ~3;
			size += attr.value.length;
			size = (size + 3) & ~3;
		}
		return (size + 3) & ~3;
	}

	private writeCredentialIntoBlock(mem: GuestMemory, structAddr: number, dataCursor: number, rec: CredentialRecord, wide: boolean): number {
		const charSize = wide ? 2 : 1;
		let cur = dataCursor;
		const writeOptStr = (s: string): number => {
			if (s.length === 0) return 0;
			const p = cur;
			if (wide) {
				mem.writeWString(p, s);
			} else {
				mem.writeCString(p, s);
			}
			cur += (s.length + 1) * charSize;
			return p;
		};

		const targetPtr = writeOptStr(rec.targetName);
		const commentPtr = writeOptStr(rec.comment);
		const aliasPtr = writeOptStr(rec.targetAlias);
		const userPtr = writeOptStr(rec.userName);
		cur = (cur + 3) & ~3;

		let blobPtr = 0;
		if (rec.blob.length > 0) {
			blobPtr = cur;
			mem.writeBytes(blobPtr, rec.blob);
			cur = (cur + rec.blob.length + 3) & ~3;
		}

		let attrsPtr = 0;
		if (rec.attributes.length > 0) {
			attrsPtr = cur;
			cur += rec.attributes.length * 16;
			for (let i = 0; i < rec.attributes.length; i++) {
				const attr = rec.attributes[i];
				const aAddr = attrsPtr + i * 16;
				const kwPtr = writeOptStr(attr.keyword);
				cur = (cur + 3) & ~3;
				let valPtr = 0;
				if (attr.value.length > 0) {
					valPtr = cur;
					mem.writeBytes(valPtr, attr.value);
					cur = (cur + attr.value.length + 3) & ~3;
				}
				mem.writeU32(aAddr, kwPtr);
				mem.writeU32(aAddr + 4, attr.flags);
				mem.writeU32(aAddr + 8, attr.value.length);
				mem.writeU32(aAddr + 12, valPtr);
			}
		}

		mem.writeU32(structAddr, rec.flags);
		mem.writeU32(structAddr + 4, rec.type);
		mem.writeU32(structAddr + 8, targetPtr);
		mem.writeU32(structAddr + 12, commentPtr);
		mem.writeU32(structAddr + 16, Number(rec.lastWritten & 0xffff_ffffn) >>> 0);
		mem.writeU32(structAddr + 20, Number((rec.lastWritten >> 32n) & 0xffff_ffffn) >>> 0);
		mem.writeU32(structAddr + 24, rec.blob.length);
		mem.writeU32(structAddr + 28, blobPtr);
		mem.writeU32(structAddr + 32, rec.persist);
		mem.writeU32(structAddr + 36, rec.attributes.length);
		mem.writeU32(structAddr + 40, attrsPtr);
		mem.writeU32(structAddr + 44, aliasPtr);
		mem.writeU32(structAddr + 48, userPtr);
		return cur;
	}

	private allocCredentialSingle(mem: GuestMemory, rec: CredentialRecord, wide: boolean): number {
		const totalSize = this.calcCredDataSize(rec, wide);
		const block = mem.heapAlloc(totalSize, true);
		this.writeCredentialIntoBlock(mem, block, block + 52, rec, wide);
		return block;
	}

	private allocCredentialArray(mem: GuestMemory, records: CredentialRecord[], wide: boolean): number {
		const ptrTableSize = records.length * 4;
		let totalSize = ptrTableSize;
		for (const rec of records) totalSize += this.calcCredDataSize(rec, wide);
		const block = mem.heapAlloc(totalSize, true);
		let cur = block + ptrTableSize;
		for (let i = 0; i < records.length; i++) {
			const structAddr = cur;
			mem.writeU32(block + i * 4, structAddr);
			cur = this.writeCredentialIntoBlock(mem, structAddr, structAddr + 52, records[i], wide);
		}
		return block;
	}

	private dispatchCredMan(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'CredWriteA':
			case 'CredWriteW': {
				const wide = fnName.endsWith('W');
				const credPtr = this.readArg(cpu, 0);
				if (credPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const rec = this.readCredentialFromGuest(mem, credPtr, wide);
				if (rec.targetName.length === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				this.credentials.set(this.credKey(rec.type, rec.targetName), rec);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'CredReadA':
			case 'CredReadW': {
				const wide = fnName.endsWith('W');
				const targetPtr = this.readArg(cpu, 0);
				const type = this.readArg(cpu, 1);
				const outPtr = this.readArg(cpu, 3);
				if (targetPtr === 0 || outPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const targetName = this.readGuestString(mem, targetPtr, wide);
				const rec = this.credentials.get(this.credKey(type, targetName));
				if (!rec) {
					mem.writeU32(outPtr, 0);
					this.setLastError(ERROR_NOT_FOUND);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const block = this.allocCredentialSingle(mem, rec, wide);
				mem.writeU32(outPtr, block);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CredDeleteA':
			case 'CredDeleteW': {
				const wide = fnName.endsWith('W');
				const targetPtr = this.readArg(cpu, 0);
				const type = this.readArg(cpu, 1);
				if (targetPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const targetName = this.readGuestString(mem, targetPtr, wide);
				const deleted = this.credentials.delete(this.credKey(type, targetName));
				if (!deleted) {
					this.setLastError(ERROR_NOT_FOUND);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CredEnumerateA':
			case 'CredEnumerateW': {
				const wide = fnName.endsWith('W');
				const filterPtr = this.readArg(cpu, 0);
				const countPtr = this.readArg(cpu, 2);
				const credsOutPtr = this.readArg(cpu, 3);
				if (countPtr === 0 || credsOutPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const filter = filterPtr !== 0 ? this.readGuestString(mem, filterPtr, wide) : '';
				const matched: CredentialRecord[] = [];
				for (const rec of this.credentials.values()) {
					if (filter.length === 0 || wildcardMatch(filter, rec.targetName)) {
						matched.push(rec);
					}
				}
				if (matched.length === 0) {
					mem.writeU32(countPtr, 0);
					mem.writeU32(credsOutPtr, 0);
					this.setLastError(ERROR_NOT_FOUND);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const arrPtr = this.allocCredentialArray(mem, matched, wide);
				mem.writeU32(countPtr, matched.length);
				mem.writeU32(credsOutPtr, arrPtr);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CredFree': {
				const buf = this.readArg(cpu, 0);
				if (buf !== 0) mem.heapFree(buf);
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'CredReadDomainCredentialsA':
			case 'CredReadDomainCredentialsW': {
				const wide = fnName.endsWith('W');
				const targetInfoPtr = this.readArg(cpu, 0);
				const countPtr = this.readArg(cpu, 2);
				const credsOutPtr = this.readArg(cpu, 3);
				if (targetInfoPtr === 0 || countPtr === 0 || credsOutPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const targetName = this.readGuestString(mem, mem.readU32(targetInfoPtr), wide);
				const matched: CredentialRecord[] = [];
				for (const rec of this.credentials.values()) {
					if (targetName.length === 0 || rec.targetName.toLowerCase() === targetName.toLowerCase()) {
						matched.push(rec);
					}
				}
				if (matched.length === 0) {
					mem.writeU32(countPtr, 0);
					mem.writeU32(credsOutPtr, 0);
					this.setLastError(ERROR_NOT_FOUND);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const arrPtr = this.allocCredentialArray(mem, matched, wide);
				mem.writeU32(countPtr, matched.length);
				mem.writeU32(credsOutPtr, arrPtr);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CredGetTargetInfoA':
			case 'CredGetTargetInfoW': {
				const wide = fnName.endsWith('W');
				const targetPtr = this.readArg(cpu, 0);
				const outPtr = this.readArg(cpu, 2);
				if (targetPtr === 0 || outPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const target = this.readGuestString(mem, targetPtr, wide);
				const charSize = wide ? 2 : 1;
				const s1 = (target.length + 1) * charSize;
				const s2 = (this.computerName.length + 1) * charSize;
				const s3 = (this.domainName.length + 1) * charSize;
				const block = mem.heapAlloc(44 + 8 + s1 + s2 + s3 + 16, true);
				const credTypesPtr = block + 44;
				mem.writeU32(credTypesPtr, CRED_TYPE_GENERIC);
				mem.writeU32(credTypesPtr + 4, CRED_TYPE_DOMAIN_PASSWORD);
				let cur = block + 52;
				const writeS = (str: string): number => {
					const p = cur;
					if (wide) mem.writeWString(p, str);
					else mem.writeCString(p, str);
					cur += (str.length + 1) * charSize;
					return p;
				};
				const pTarget = writeS(target);
				const pComp = writeS(this.computerName);
				const pDom = writeS(this.domainName);
				mem.writeU32(block, pTarget);
				mem.writeU32(block + 4, pComp);
				mem.writeU32(block + 8, pComp);
				mem.writeU32(block + 12, pDom);
				mem.writeU32(block + 16, pDom);
				mem.writeU32(block + 20, pDom);
				mem.writeU32(block + 24, 0);
				mem.writeU32(block + 28, 0);
				mem.writeU32(block + 32, 2);
				mem.writeU32(block + 36, credTypesPtr);
				mem.writeU32(outPtr, block);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CredMarshalCredentialW': {
				const credType = this.readArg(cpu, 0);
				const credPtr = this.readArg(cpu, 1);
				const outPtr = this.readArg(cpu, 2);
				if (credPtr === 0 || outPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				let marshaled = '';
				if (credType === 1) {
					// CertCredential: { ULONG cbSize; UCHAR rgbHashOfCert[20] }
					const hash = mem.readBytes(credPtr + 4, 20);
					let hex = '';
					for (let i = 0; i < 20; i++) hex += hash[i].toString(16).padStart(2, '0');
					marshaled = `@@B${hex}`;
				} else if (credType === 3) {
					// UsernameTargetCredential: { LPWSTR UserName }
					const name = this.readGuestString(mem, mem.readU32(credPtr), true);
					marshaled = `@@C${name}`;
				} else {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const strAddr = this.allocGuestString(mem, marshaled, true);
				mem.writeU32(outPtr, strAddr);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CredUnmarshalCredentialW': {
				const strPtr = this.readArg(cpu, 0);
				const typeOutPtr = this.readArg(cpu, 1);
				const credOutPtr = this.readArg(cpu, 2);
				if (strPtr === 0 || typeOutPtr === 0 || credOutPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const s = mem.readWString(strPtr);
				if (s.startsWith('@@B') && s.length === 43) {
					const block = mem.heapAlloc(24, true);
					mem.writeU32(block, 24);
					for (let i = 0; i < 20; i++) {
						mem.writeU8(block + 4 + i, parseInt(s.slice(3 + i * 2, 5 + i * 2), 16) & 0xff);
					}
					mem.writeU32(typeOutPtr, 1);
					mem.writeU32(credOutPtr, block);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 3);
					return true;
				}
				if (s.startsWith('@@C')) {
					const user = s.slice(3);
					const block = mem.heapAlloc(4 + (user.length + 1) * 2, true);
					mem.writeU32(block, block + 4);
					mem.writeWString(block + 4, user);
					mem.writeU32(typeOutPtr, 3);
					mem.writeU32(credOutPtr, block);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 3);
					return true;
				}
				this.setLastError(ERROR_INVALID_PARAMETER);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 3. Windows Credential Vault (vaultcli.dll)
	// =========================================================================

	private readVaultElement(mem: GuestMemory, ptr: number): VaultElementValue | null {
		if (ptr === 0) return null;
		const schemaElementId = mem.readU32(ptr);
		const type = mem.readU32(ptr + 4);
		if (type === VAULT_ELEMENT_TYPE_STRING) {
			const sPtr = mem.readU32(ptr + 8);
			return { schemaElementId, type, strVal: sPtr !== 0 ? mem.readWString(sPtr) : '' };
		}
		if (type === VAULT_ELEMENT_TYPE_BYTEARRAY || type === VAULT_ELEMENT_TYPE_PROTECTEDARRAY) {
			const len = mem.readU32(ptr + 8);
			const bPtr = mem.readU32(ptr + 12);
			const bytesVal = len > 0 && bPtr !== 0 ? new Uint8Array(mem.readBytes(bPtr, len)) : new Uint8Array(0);
			return { schemaElementId, type, bytesVal };
		}
		if (type === VAULT_ELEMENT_TYPE_GUID) {
			return { schemaElementId, type, guidVal: new Uint8Array(mem.readBytes(ptr + 8, 16)) };
		}
		return { schemaElementId, type, numVal: mem.readU32(ptr + 8) };
	}

	private vaultElementKey(el: VaultElementValue | null): string {
		if (!el) return '';
		if (el.type === VAULT_ELEMENT_TYPE_STRING) return `S:${(el.strVal ?? '').toLowerCase()}`;
		if (el.bytesVal) {
			let h = '';
			for (let i = 0; i < el.bytesVal.length; i++) h += el.bytesVal[i].toString(16).padStart(2, '0');
			return `B:${h}`;
		}
		if (el.guidVal) return `G:${guidToKey(el.guidVal)}`;
		return `N:${el.numVal ?? 0}`;
	}

	private vaultItemCompositeKey(schemaId: Uint8Array, resource: VaultElementValue | null, identity: VaultElementValue | null): string {
		return `${guidToKey(schemaId)}|${this.vaultElementKey(resource)}|${this.vaultElementKey(identity)}`;
	}

	private calcVaultElementSize(el: VaultElementValue | null): number {
		if (!el) return 0;
		let sz = 24;
		if (el.type === VAULT_ELEMENT_TYPE_STRING) {
			sz += ((el.strVal ?? '').length + 1) * 2;
		} else if (el.bytesVal) {
			sz += el.bytesVal.length;
		}
		return (sz + 3) & ~3;
	}

	private writeVaultElement(mem: GuestMemory, cursor: number, el: VaultElementValue | null): { addr: number; next: number } {
		if (!el) return { addr: 0, next: cursor };
		const addr = cursor;
		let cur = cursor + 24;
		mem.writeU32(addr, el.schemaElementId);
		mem.writeU32(addr + 4, el.type);
		if (el.type === VAULT_ELEMENT_TYPE_STRING) {
			const s = el.strVal ?? '';
			mem.writeU32(addr + 8, cur);
			mem.writeWString(cur, s);
			cur = (cur + (s.length + 1) * 2 + 3) & ~3;
		} else if (el.type === VAULT_ELEMENT_TYPE_BYTEARRAY || el.type === VAULT_ELEMENT_TYPE_PROTECTEDARRAY) {
			const b = el.bytesVal ?? new Uint8Array(0);
			mem.writeU32(addr + 8, b.length);
			if (b.length > 0) {
				mem.writeU32(addr + 12, cur);
				mem.writeBytes(cur, b);
				cur = (cur + b.length + 3) & ~3;
			} else {
				mem.writeU32(addr + 12, 0);
			}
		} else if (el.type === VAULT_ELEMENT_TYPE_GUID && el.guidVal) {
			mem.writeBytes(addr + 8, el.guidVal);
		} else {
			mem.writeU32(addr + 8, el.numVal ?? 0);
		}
		return { addr, next: cur };
	}

	private allocVaultItems(mem: GuestMemory, items: VaultItemRecord[]): number {
		const structSize = 56;
		let total = items.length * structSize;
		for (const item of items) {
			total += ((item.friendlyName.length + 1) * 2 + 3) & ~3;
			total += this.calcVaultElementSize(item.resource);
			total += this.calcVaultElementSize(item.identity);
			total += this.calcVaultElementSize(item.authenticator);
		}
		const block = mem.heapAlloc(Math.max(4, total), true);
		let cur = block + items.length * structSize;
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			const dst = block + i * structSize;
			mem.writeBytes(dst, item.schemaId);
			let namePtr = 0;
			if (item.friendlyName.length > 0) {
				namePtr = cur;
				mem.writeWString(cur, item.friendlyName);
				cur = (cur + (item.friendlyName.length + 1) * 2 + 3) & ~3;
			}
			const r = this.writeVaultElement(mem, cur, item.resource);
			cur = r.next;
			const id = this.writeVaultElement(mem, cur, item.identity);
			cur = id.next;
			const auth = this.writeVaultElement(mem, cur, item.authenticator);
			cur = auth.next;

			mem.writeU32(dst + 16, namePtr);
			mem.writeU32(dst + 20, r.addr);
			mem.writeU32(dst + 24, id.addr);
			mem.writeU32(dst + 28, auth.addr);
			mem.writeU32(dst + 32, 0);
			mem.writeU32(dst + 36, Number(item.lastModified & 0xffff_ffffn) >>> 0);
			mem.writeU32(dst + 40, Number((item.lastModified >> 32n) & 0xffff_ffffn) >>> 0);
			mem.writeU32(dst + 44, item.flags);
			mem.writeU32(dst + 48, 0);
			mem.writeU32(dst + 52, 0);
		}
		return block;
	}

	private dispatchVaultCli(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'VaultOpenVault': {
				const pVaultId = this.readArg(cpu, 0);
				const phVault = this.readArg(cpu, 2);
				if (phVault === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const guid = pVaultId !== 0 ? new Uint8Array(mem.readBytes(pVaultId, 16)) : new Uint8Array(DEFAULT_VAULT_GUID);
				const key = guidToKey(guid);
				if (!this.vaults.has(key)) {
					this.vaults.set(key, { guid, items: new Map() });
				}
				const h = this.allocHandle();
				this.vaultHandles.set(h, key);
				mem.writeU32(phVault, h);
				this.returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			case 'VaultCloseVault': {
				const arg0 = this.readArg(cpu, 0);
				if (arg0 === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 1);
					return true;
				}
				if (this.vaultHandles.has(arg0)) {
					this.vaultHandles.delete(arg0);
					this.returnStdcall(cpu, ERROR_SUCCESS, 1);
					return true;
				}
				const h = mem.readU32(arg0);
				if (!this.vaultHandles.has(h)) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 1);
					return true;
				}
				this.vaultHandles.delete(h);
				mem.writeU32(arg0, 0);
				this.returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}
			case 'VaultEnumerateVaults': {
				const countPtr = this.readArg(cpu, 1);
				const guidsOutPtr = this.readArg(cpu, 2);
				if (countPtr === 0 || guidsOutPtr === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const all = Array.from(this.vaults.values());
				const buf = mem.heapAlloc(Math.max(16, all.length * 16), true);
				for (let i = 0; i < all.length; i++) {
					mem.writeBytes(buf + i * 16, all[i].guid);
				}
				mem.writeU32(countPtr, all.length);
				mem.writeU32(guidsOutPtr, buf);
				this.returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			case 'VaultEnumerateItems': {
				const hVault = this.readArg(cpu, 0);
				const countPtr = this.readArg(cpu, 2);
				const itemsOutPtr = this.readArg(cpu, 3);
				const key = this.vaultHandles.get(hVault);
				const store = key ? this.vaults.get(key) : undefined;
				if (!store) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 4);
					return true;
				}
				if (countPtr === 0 || itemsOutPtr === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 4);
					return true;
				}
				const list = Array.from(store.items.values());
				mem.writeU32(countPtr, list.length);
				if (list.length === 0) {
					mem.writeU32(itemsOutPtr, 0);
				} else {
					mem.writeU32(itemsOutPtr, this.allocVaultItems(mem, list));
				}
				this.returnStdcall(cpu, ERROR_SUCCESS, 4);
				return true;
			}
			case 'VaultAddItem': {
				// DWORD VaultAddItem(HVAULT hVault, PVAULT_ITEM pItem, DWORD dwFlags)
				const hVault = this.readArg(cpu, 0);
				const pItem = this.readArg(cpu, 1);
				const key = this.vaultHandles.get(hVault);
				const store = key ? this.vaults.get(key) : undefined;
				if (!store) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 3);
					return true;
				}
				if (pItem === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const schemaId = new Uint8Array(mem.readBytes(pItem, 16));
				const friendlyName = this.readGuestString(mem, mem.readU32(pItem + 16), true);
				const resource = this.readVaultElement(mem, mem.readU32(pItem + 20));
				const identity = this.readVaultElement(mem, mem.readU32(pItem + 24));
				const authenticator = this.readVaultElement(mem, mem.readU32(pItem + 28));
				const flags = mem.readU32(pItem + 44);
				const itemKey = this.vaultItemCompositeKey(schemaId, resource, identity);
				store.items.set(itemKey, {
					schemaId,
					friendlyName,
					resource,
					identity,
					authenticator,
					lastModified: nowFiletime(),
					flags,
				});
				this.returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			case 'VaultGetItem': {
				// DWORD VaultGetItem(hVault, pSchemaId, pResource, pIdentity, pPackageSid, hwndOwner, dwFlags, ppItem)
				const hVault = this.readArg(cpu, 0);
				const pSchemaId = this.readArg(cpu, 1);
				const pResource = this.readArg(cpu, 2);
				const pIdentity = this.readArg(cpu, 3);
				const ppItem = this.readArg(cpu, 7);
				const key = this.vaultHandles.get(hVault);
				const store = key ? this.vaults.get(key) : undefined;
				if (!store) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 8);
					return true;
				}
				if (pSchemaId === 0 || ppItem === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 8);
					return true;
				}
				const schemaId = new Uint8Array(mem.readBytes(pSchemaId, 16));
				const resource = this.readVaultElement(mem, pResource);
				const identity = this.readVaultElement(mem, pIdentity);
				const itemKey = this.vaultItemCompositeKey(schemaId, resource, identity);
				const found = store.items.get(itemKey);
				if (!found) {
					mem.writeU32(ppItem, 0);
					this.returnStdcall(cpu, ERROR_NOT_FOUND, 8);
					return true;
				}
				mem.writeU32(ppItem, this.allocVaultItems(mem, [found]));
				this.returnStdcall(cpu, ERROR_SUCCESS, 8);
				return true;
			}
			case 'VaultRemoveItem': {
				// DWORD VaultRemoveItem(hVault, pSchemaId, pResource, pIdentity, pPackageSid, dwFlags)
				const hVault = this.readArg(cpu, 0);
				const pSchemaId = this.readArg(cpu, 1);
				const pResource = this.readArg(cpu, 2);
				const pIdentity = this.readArg(cpu, 3);
				const key = this.vaultHandles.get(hVault);
				const store = key ? this.vaults.get(key) : undefined;
				if (!store) {
					this.returnStdcall(cpu, ERROR_INVALID_HANDLE, 6);
					return true;
				}
				if (pSchemaId === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 6);
					return true;
				}
				const schemaId = new Uint8Array(mem.readBytes(pSchemaId, 16));
				const resource = this.readVaultElement(mem, pResource);
				const identity = this.readVaultElement(mem, pIdentity);
				const itemKey = this.vaultItemCompositeKey(schemaId, resource, identity);
				const removed = store.items.delete(itemKey);
				this.returnStdcall(cpu, removed ? ERROR_SUCCESS : ERROR_NOT_FOUND, 6);
				return true;
			}
			case 'VaultFree': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 4. Full CNG (bcrypt.dll)
	// =========================================================================

	private parseBCryptHashAlg(algId: string): HashAlgName | null {
		const u = algId.toUpperCase();
		if (u === 'SHA256' || u === 'SHA-256') return 'SHA256';
		if (u === 'SHA1' || u === 'SHA-1') return 'SHA1';
		if (u === 'MD5') return 'MD5';
		return null;
	}

	private dispatchBCrypt(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'BCryptOpenAlgorithmProvider': {
				const phAlg = this.readArg(cpu, 0);
				const pszAlgId = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 3);
				if (phAlg === 0 || pszAlgId === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const algId = mem.readWString(pszAlgId).toUpperCase();
				const h = this.allocHandle();
				this.bcryptAlgs.set(h, {
					algId,
					isHmac: (dwFlags & BCRYPT_ALG_HANDLE_HMAC_FLAG) !== 0,
					chainingMode: 'ChainingModeCBC',
				});
				mem.writeU32(phAlg, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}
			case 'BCryptCloseAlgorithmProvider': {
				const hAlg = this.readArg(cpu, 0);
				if (!this.bcryptAlgs.delete(hAlg)) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 2);
					return true;
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 2);
				return true;
			}
			case 'BCryptGenRandom': {
				const pbBuffer = this.readArg(cpu, 1);
				const cbBuffer = this.readArg(cpu, 2);
				if (pbBuffer === 0 && cbBuffer > 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				if (cbBuffer > 0) {
					const out = new Uint8Array(cbBuffer);
					this.fillRandom(out);
					mem.writeBytes(pbBuffer, out);
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}
			case 'BCryptGetProperty': {
				const hObject = this.readArg(cpu, 0);
				const pszProp = this.readArg(cpu, 1);
				const pbOutput = this.readArg(cpu, 2);
				const cbOutput = this.readArg(cpu, 3);
				const pcbResult = this.readArg(cpu, 4);
				if (pszProp === 0 || pcbResult === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 6);
					return true;
				}
				const prop = mem.readWString(pszProp);
				const alg = this.bcryptAlgs.get(hObject);
				const key = this.bcryptKeys.get(hObject);
				const hash = this.bcryptHashes.get(hObject);
				if (!alg && !key && !hash) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 6);
					return true;
				}

				const writeU32Prop = (val: number): number => {
					mem.writeU32(pcbResult, 4);
					if (pbOutput === 0) return STATUS_SUCCESS;
					if (cbOutput < 4) return STATUS_BUFFER_TOO_SMALL;
					mem.writeU32(pbOutput, val >>> 0);
					return STATUS_SUCCESS;
				};

				const writeWStrProp = (val: string): number => {
					const needed = (val.length + 1) * 2;
					mem.writeU32(pcbResult, needed);
					if (pbOutput === 0) return STATUS_SUCCESS;
					if (cbOutput < needed) return STATUS_BUFFER_TOO_SMALL;
					mem.writeWString(pbOutput, val);
					return STATUS_SUCCESS;
				};

				const algName = alg?.algId ?? key?.algId ?? hash?.algId ?? '';
				if (prop === 'HashDigestLength') {
					const hAlg = this.parseBCryptHashAlg(algName);
					const len = hAlg === 'SHA1' ? 20 : hAlg === 'MD5' ? 16 : 32;
					this.returnStdcall(cpu, writeU32Prop(len), 6);
					return true;
				}
				if (prop === 'ObjectLength') {
					this.returnStdcall(cpu, writeU32Prop(256), 6);
					return true;
				}
				if (prop === 'BlockLength') {
					const blockLen = algName === 'AES' ? 16 : 64;
					this.returnStdcall(cpu, writeU32Prop(blockLen), 6);
					return true;
				}
				if (prop === 'KeyLength') {
					const bits = key ? key.keyBytes.length * 8 : 256;
					this.returnStdcall(cpu, writeU32Prop(bits), 6);
					return true;
				}
				if (prop === 'KeyLengths') {
					mem.writeU32(pcbResult, 12);
					if (pbOutput === 0) {
						this.returnStdcall(cpu, STATUS_SUCCESS, 6);
						return true;
					}
					if (cbOutput < 12) {
						this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pbOutput, 128);
					mem.writeU32(pbOutput + 4, 256);
					mem.writeU32(pbOutput + 8, 64);
					this.returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}
				if (prop === 'AuthTagLength') {
					mem.writeU32(pcbResult, 12);
					if (pbOutput === 0) {
						this.returnStdcall(cpu, STATUS_SUCCESS, 6);
						return true;
					}
					if (cbOutput < 12) {
						this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pbOutput, 12);
					mem.writeU32(pbOutput + 4, 16);
					mem.writeU32(pbOutput + 8, 1);
					this.returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}
				if (prop === 'ChainingMode') {
					const mode = key?.chainingMode ?? alg?.chainingMode ?? 'ChainingModeCBC';
					this.returnStdcall(cpu, writeWStrProp(mode), 6);
					return true;
				}
				if (prop === 'AlgorithmName') {
					this.returnStdcall(cpu, writeWStrProp(algName), 6);
					return true;
				}
				this.returnStdcall(cpu, STATUS_NOT_FOUND, 6);
				return true;
			}
			case 'BCryptSetProperty': {
				const hObject = this.readArg(cpu, 0);
				const pszProp = this.readArg(cpu, 1);
				const pbInput = this.readArg(cpu, 2);
				if (pszProp === 0 || pbInput === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 5);
					return true;
				}
				const prop = mem.readWString(pszProp);
				const alg = this.bcryptAlgs.get(hObject);
				const key = this.bcryptKeys.get(hObject);
				if (!alg && !key) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 5);
					return true;
				}
				if (prop === 'ChainingMode') {
					const mode = mem.readWString(pbInput);
					if (alg) alg.chainingMode = mode;
					if (key) key.chainingMode = mode;
					this.returnStdcall(cpu, STATUS_SUCCESS, 5);
					return true;
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 5);
				return true;
			}
			case 'BCryptCreateHash': {
				const hAlg = this.readArg(cpu, 0);
				const phHash = this.readArg(cpu, 1);
				const pbSecret = this.readArg(cpu, 4);
				const cbSecret = this.readArg(cpu, 5);
				const alg = this.bcryptAlgs.get(hAlg);
				if (!alg) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 7);
					return true;
				}
				if (phHash === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				const hashAlg = this.parseBCryptHashAlg(alg.algId);
				if (!hashAlg) {
					this.returnStdcall(cpu, STATUS_NOT_SUPPORTED, 7);
					return true;
				}
				const isHmac = alg.isHmac || (pbSecret !== 0 && cbSecret > 0);
				const secret = pbSecret !== 0 && cbSecret > 0 ? mem.readBytes(pbSecret, cbSecret) : new Uint8Array(0);
				const state: StreamingHash = isHmac ? new HmacState(hashAlg, secret) : createBaseHash(hashAlg);
				const h = this.allocHandle();
				this.bcryptHashes.set(h, { algId: hashAlg, isHmac, state });
				mem.writeU32(phHash, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 7);
				return true;
			}
			case 'BCryptHashData': {
				const hHash = this.readArg(cpu, 0);
				const pbInput = this.readArg(cpu, 1);
				const cbInput = this.readArg(cpu, 2);
				const entry = this.bcryptHashes.get(hHash);
				if (!entry) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 4);
					return true;
				}
				if (cbInput > 0 && pbInput === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				if (cbInput > 0) {
					entry.state.update(mem.readBytes(pbInput, cbInput));
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}
			case 'BCryptFinishHash': {
				const hHash = this.readArg(cpu, 0);
				const pbOutput = this.readArg(cpu, 1);
				const cbOutput = this.readArg(cpu, 2);
				const entry = this.bcryptHashes.get(hHash);
				if (!entry) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 4);
					return true;
				}
				if (pbOutput === 0 || cbOutput < entry.state.digestSize) {
					this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
					return true;
				}
				const digest = entry.state.digest();
				mem.writeBytes(pbOutput, digest);
				this.returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}
			case 'BCryptDestroyHash': {
				const hHash = this.readArg(cpu, 0);
				if (!this.bcryptHashes.delete(hHash)) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 1);
					return true;
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 1);
				return true;
			}
			case 'BCryptDuplicateHash': {
				const hHash = this.readArg(cpu, 0);
				const phNewHash = this.readArg(cpu, 1);
				const entry = this.bcryptHashes.get(hHash);
				if (!entry) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 5);
					return true;
				}
				if (phNewHash === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 5);
					return true;
				}
				const h = this.allocHandle();
				this.bcryptHashes.set(h, {
					algId: entry.algId,
					isHmac: entry.isHmac,
					state: entry.state.clone(),
				});
				mem.writeU32(phNewHash, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 5);
				return true;
			}
			case 'BCryptGenerateSymmetricKey': {
				const hAlg = this.readArg(cpu, 0);
				const phKey = this.readArg(cpu, 1);
				const pbSecret = this.readArg(cpu, 4);
				const cbSecret = this.readArg(cpu, 5);
				const alg = this.bcryptAlgs.get(hAlg);
				if (!alg) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 7);
					return true;
				}
				if (phKey === 0 || pbSecret === 0 || cbSecret === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				const keyBytes = new Uint8Array(mem.readBytes(pbSecret, cbSecret));
				const h = this.allocHandle();
				this.bcryptKeys.set(h, {
					algId: alg.algId,
					chainingMode: alg.chainingMode,
					keyBytes,
					isAsymmetric: false,
				});
				mem.writeU32(phKey, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 7);
				return true;
			}
			case 'BCryptEncrypt': {
				// NTSTATUS BCryptEncrypt(hKey, pbInput, cbInput, pPaddingInfo, pbIV, cbIV, pbOutput, cbOutput, pcbResult, dwFlags)
				const hKey = this.readArg(cpu, 0);
				const pbInput = this.readArg(cpu, 1);
				const cbInput = this.readArg(cpu, 2);
				const pPaddingInfo = this.readArg(cpu, 3);
				const pbIV = this.readArg(cpu, 4);
				const cbIV = this.readArg(cpu, 5);
				const pbOutput = this.readArg(cpu, 6);
				const cbOutput = this.readArg(cpu, 7);
				const pcbResult = this.readArg(cpu, 8);
				const dwFlags = this.readArg(cpu, 9);
				const key = this.bcryptKeys.get(hKey);
				if (!key) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 10);
					return true;
				}
				if (pcbResult === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				const input = cbInput > 0 && pbInput !== 0 ? mem.readBytes(pbInput, cbInput) : new Uint8Array(0);
				const mode = key.chainingMode;

				if (mode === 'ChainingModeGCM') {
					if (pPaddingInfo === 0) {
						this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
						return true;
					}
					mem.writeU32(pcbResult, input.length);
					if (pbOutput === 0) {
						this.returnStdcall(cpu, STATUS_SUCCESS, 10);
						return true;
					}
					if (cbOutput < input.length) {
						this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 10);
						return true;
					}
					const pbNonce = mem.readU32(pPaddingInfo + 8);
					const cbNonce = mem.readU32(pPaddingInfo + 12);
					const pbAuthData = mem.readU32(pPaddingInfo + 16);
					const cbAuthData = mem.readU32(pPaddingInfo + 20);
					const pbTag = mem.readU32(pPaddingInfo + 24);
					const cbTag = mem.readU32(pPaddingInfo + 28);
					const nonce = cbNonce > 0 && pbNonce !== 0 ? mem.readBytes(pbNonce, cbNonce) : new Uint8Array(12);
					const aad = cbAuthData > 0 && pbAuthData !== 0 ? mem.readBytes(pbAuthData, cbAuthData) : new Uint8Array(0);
					const { ciphertext, tag } = aesGcmEncrypt(key.keyBytes, nonce, aad, input, cbTag || 16);
					if (ciphertext.length > 0) mem.writeBytes(pbOutput, ciphertext);
					if (pbTag !== 0 && cbTag > 0) mem.writeBytes(pbTag, tag);
					this.returnStdcall(cpu, STATUS_SUCCESS, 10);
					return true;
				}

				const pad = (dwFlags & BCRYPT_BLOCK_PADDING) !== 0;
				const outLen = pad ? input.length + (16 - (input.length % 16)) : input.length;
				if (!pad && input.length % 16 !== 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				mem.writeU32(pcbResult, outLen);
				if (pbOutput === 0) {
					this.returnStdcall(cpu, STATUS_SUCCESS, 10);
					return true;
				}
				if (cbOutput < outLen) {
					this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 10);
					return true;
				}
				if (mode === 'ChainingModeECB') {
					const out = aesEcbEncrypt(key.keyBytes, input, pad);
					mem.writeBytes(pbOutput, out);
				} else {
					const iv = pbIV !== 0 && cbIV > 0 ? mem.readBytes(pbIV, Math.min(16, cbIV)) : new Uint8Array(16);
					const { out, nextIv } = aesCbcEncrypt(key.keyBytes, iv, input, pad);
					mem.writeBytes(pbOutput, out);
					if (pbIV !== 0 && cbIV >= 16) mem.writeBytes(pbIV, nextIv);
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 10);
				return true;
			}
			case 'BCryptDecrypt': {
				// NTSTATUS BCryptDecrypt(hKey, pbInput, cbInput, pPaddingInfo, pbIV, cbIV, pbOutput, cbOutput, pcbResult, dwFlags)
				const hKey = this.readArg(cpu, 0);
				const pbInput = this.readArg(cpu, 1);
				const cbInput = this.readArg(cpu, 2);
				const pPaddingInfo = this.readArg(cpu, 3);
				const pbIV = this.readArg(cpu, 4);
				const cbIV = this.readArg(cpu, 5);
				const pbOutput = this.readArg(cpu, 6);
				const cbOutput = this.readArg(cpu, 7);
				const pcbResult = this.readArg(cpu, 8);
				const dwFlags = this.readArg(cpu, 9);
				const key = this.bcryptKeys.get(hKey);
				if (!key) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 10);
					return true;
				}
				if (pcbResult === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				const input = cbInput > 0 && pbInput !== 0 ? mem.readBytes(pbInput, cbInput) : new Uint8Array(0);
				const mode = key.chainingMode;

				if (mode === 'ChainingModeGCM') {
					if (pPaddingInfo === 0) {
						this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
						return true;
					}
					mem.writeU32(pcbResult, input.length);
					if (pbOutput === 0) {
						this.returnStdcall(cpu, STATUS_SUCCESS, 10);
						return true;
					}
					if (cbOutput < input.length) {
						this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 10);
						return true;
					}
					const pbNonce = mem.readU32(pPaddingInfo + 8);
					const cbNonce = mem.readU32(pPaddingInfo + 12);
					const pbAuthData = mem.readU32(pPaddingInfo + 16);
					const cbAuthData = mem.readU32(pPaddingInfo + 20);
					const pbTag = mem.readU32(pPaddingInfo + 24);
					const cbTag = mem.readU32(pPaddingInfo + 28);
					const nonce = cbNonce > 0 && pbNonce !== 0 ? mem.readBytes(pbNonce, cbNonce) : new Uint8Array(12);
					const aad = cbAuthData > 0 && pbAuthData !== 0 ? mem.readBytes(pbAuthData, cbAuthData) : new Uint8Array(0);
					const tag = cbTag > 0 && pbTag !== 0 ? mem.readBytes(pbTag, cbTag) : new Uint8Array(16);
					const pt = aesGcmDecrypt(key.keyBytes, nonce, aad, input, tag);
					if (!pt) {
						this.returnStdcall(cpu, STATUS_AUTH_TAG_MISMATCH, 10);
						return true;
					}
					if (pt.length > 0) mem.writeBytes(pbOutput, pt);
					this.returnStdcall(cpu, STATUS_SUCCESS, 10);
					return true;
				}

				if (input.length % 16 !== 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				const unpad = (dwFlags & BCRYPT_BLOCK_PADDING) !== 0;
				if (pbOutput === 0) {
					mem.writeU32(pcbResult, input.length);
					this.returnStdcall(cpu, STATUS_SUCCESS, 10);
					return true;
				}
				let out: Uint8Array | null;
				if (mode === 'ChainingModeECB') {
					out = aesEcbDecrypt(key.keyBytes, input, unpad);
				} else {
					const iv = pbIV !== 0 && cbIV > 0 ? mem.readBytes(pbIV, Math.min(16, cbIV)) : new Uint8Array(16);
					const res = aesCbcDecrypt(key.keyBytes, iv, input, unpad);
					out = res ? res.out : null;
					if (res && pbIV !== 0 && cbIV >= 16) mem.writeBytes(pbIV, res.nextIv);
				}
				if (!out) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				mem.writeU32(pcbResult, out.length);
				if (cbOutput < out.length) {
					this.returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 10);
					return true;
				}
				if (out.length > 0) mem.writeBytes(pbOutput, out);
				this.returnStdcall(cpu, STATUS_SUCCESS, 10);
				return true;
			}
			case 'BCryptDestroyKey': {
				const hKey = this.readArg(cpu, 0);
				if (!this.bcryptKeys.delete(hKey)) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 1);
					return true;
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 1);
				return true;
			}
			case 'BCryptDeriveKeyPBKDF2': {
				// 10 stack dwords on x86 stdcall because ULONGLONG cIterations is 64-bit (args 5 and 6)
				const hPrf = this.readArg(cpu, 0);
				const pbPassword = this.readArg(cpu, 1);
				const cbPassword = this.readArg(cpu, 2);
				const pbSalt = this.readArg(cpu, 3);
				const cbSalt = this.readArg(cpu, 4);
				const cIterLo = this.readArg(cpu, 5);
				const cIterHi = this.readArg(cpu, 6);
				const pbDerivedKey = this.readArg(cpu, 7);
				const cbDerivedKey = this.readArg(cpu, 8);
				const alg = this.bcryptAlgs.get(hPrf);
				if (!alg) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 10);
					return true;
				}
				const iterations = cIterHi * 0x1_0000_0000 + cIterLo;
				if (pbDerivedKey === 0 || cbDerivedKey === 0 || iterations < 1) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 10);
					return true;
				}
				const hashAlg = this.parseBCryptHashAlg(alg.algId) ?? 'SHA256';
				const password = cbPassword > 0 && pbPassword !== 0 ? mem.readBytes(pbPassword, cbPassword) : new Uint8Array(0);
				const salt = cbSalt > 0 && pbSalt !== 0 ? mem.readBytes(pbSalt, cbSalt) : new Uint8Array(0);
				const dk = pbkdf2Sync(hashAlg, password, salt, iterations, cbDerivedKey);
				mem.writeBytes(pbDerivedKey, dk);
				this.returnStdcall(cpu, STATUS_SUCCESS, 10);
				return true;
			}
			case 'BCryptImportKey': {
				const hAlg = this.readArg(cpu, 0);
				const pszBlobType = this.readArg(cpu, 2);
				const phKey = this.readArg(cpu, 3);
				const pbInput = this.readArg(cpu, 6);
				const cbInput = this.readArg(cpu, 7);
				const alg = this.bcryptAlgs.get(hAlg);
				if (!alg) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 9);
					return true;
				}
				if (phKey === 0 || pbInput === 0 || cbInput === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 9);
					return true;
				}
				const blobType = pszBlobType !== 0 ? mem.readWString(pszBlobType) : '';
				let keyBytes: Uint8Array;
				if (blobType === 'KeyDataBlob' && cbInput >= 12) {
					const magic = mem.readU32(pbInput);
					const cbKeyData = mem.readU32(pbInput + 8);
					if (magic === BCRYPT_KEY_DATA_BLOB_MAGIC && 12 + cbKeyData <= cbInput) {
						keyBytes = new Uint8Array(mem.readBytes(pbInput + 12, cbKeyData));
					} else {
						keyBytes = new Uint8Array(mem.readBytes(pbInput, cbInput));
					}
				} else {
					keyBytes = new Uint8Array(mem.readBytes(pbInput, cbInput));
				}
				const h = this.allocHandle();
				this.bcryptKeys.set(h, {
					algId: alg.algId,
					chainingMode: alg.chainingMode,
					keyBytes,
					isAsymmetric: false,
				});
				mem.writeU32(phKey, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 9);
				return true;
			}
			case 'BCryptImportKeyPair': {
				const hAlg = this.readArg(cpu, 0);
				const phKey = this.readArg(cpu, 3);
				const pbInput = this.readArg(cpu, 4);
				const cbInput = this.readArg(cpu, 5);
				const alg = this.bcryptAlgs.get(hAlg);
				if (!alg) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 7);
					return true;
				}
				if (phKey === 0 || pbInput === 0 || cbInput === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				const h = this.allocHandle();
				this.bcryptKeys.set(h, {
					algId: alg.algId,
					chainingMode: alg.chainingMode,
					keyBytes: new Uint8Array(mem.readBytes(pbInput, cbInput)),
					isAsymmetric: true,
				});
				mem.writeU32(phKey, h);
				this.returnStdcall(cpu, STATUS_SUCCESS, 7);
				return true;
			}
			case 'BCryptVerifySignature': {
				const hKey = this.readArg(cpu, 0);
				const pbHash = this.readArg(cpu, 2);
				const cbHash = this.readArg(cpu, 3);
				const pbSignature = this.readArg(cpu, 4);
				const cbSignature = this.readArg(cpu, 5);
				const key = this.bcryptKeys.get(hKey);
				if (!key) {
					this.returnStdcall(cpu, STATUS_INVALID_HANDLE, 7);
					return true;
				}
				if (pbHash === 0 || cbHash === 0 || pbSignature === 0 || cbSignature === 0) {
					this.returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				this.returnStdcall(cpu, STATUS_SUCCESS, 7);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 5. Authenticode & Catalog Trust (wintrust.dll)
	// =========================================================================

	private createWinTrustState(mem: GuestMemory, pWVTData: number): number {
		const certAddr = mem.heapAlloc(32, true);
		mem.writeU32(certAddr, 32); // cbStruct
		mem.writeU32(certAddr + 8, 1); // fCommercial / fTrustedRoot
		const signerAddr = mem.heapAlloc(64, true);
		mem.writeU32(signerAddr, 64); // cbStruct
		mem.writeU32(signerAddr + 24, 1); // csCertChain
		mem.writeU32(signerAddr + 28, certAddr); // pasCertChain
		const provDataAddr = mem.heapAlloc(128, true);
		mem.writeU32(provDataAddr, 128); // cbStruct
		mem.writeU32(provDataAddr + 4, pWVTData); // pWintrustData
		mem.writeU32(provDataAddr + 60, 1); // csSigners
		mem.writeU32(provDataAddr + 64, signerAddr); // pasSigners
		const h = this.allocHandle();
		this.winTrustStates.set(h, { provDataAddr, signerAddr, certAddr });
		return h;
	}

	private dispatchWinTrust(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'WinVerifyTrust':
			case 'WinVerifyTrustEx': {
				const pWVTData = this.readArg(cpu, 2);
				if (pWVTData !== 0) {
					const dwStateAction = mem.readU32(pWVTData + 36);
					if (dwStateAction === 1) {
						// WTD_STATEACTION_VERIFY
						const stateHandle = this.createWinTrustState(mem, pWVTData);
						mem.writeU32(pWVTData + 40, stateHandle);
					} else if (dwStateAction === 2) {
						// WTD_STATEACTION_CLOSE
						const stateHandle = mem.readU32(pWVTData + 40);
						const st = this.winTrustStates.get(stateHandle);
						if (st) {
							mem.heapFree(st.certAddr);
							mem.heapFree(st.signerAddr);
							mem.heapFree(st.provDataAddr);
							this.winTrustStates.delete(stateHandle);
						}
						mem.writeU32(pWVTData + 40, 0);
					}
				}
				this.returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			case 'WTHelperProvDataFromStateData': {
				const hStateData = this.readArg(cpu, 0);
				const st = this.winTrustStates.get(hStateData);
				this.returnStdcall(cpu, st ? st.provDataAddr : 0, 1);
				return true;
			}
			case 'WTHelperGetProvSignerFromChain': {
				const pProvData = this.readArg(cpu, 0);
				const idxSigner = this.readArg(cpu, 1);
				const fCounterSigner = this.readArg(cpu, 2);
				if (pProvData === 0 || idxSigner !== 0 || fCounterSigner !== 0) {
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const pasSigners = mem.readU32(pProvData + 64);
				this.returnStdcall(cpu, pasSigners, 4);
				return true;
			}
			case 'WTHelperGetProvCertFromChain': {
				const pSgnr = this.readArg(cpu, 0);
				const idxCert = this.readArg(cpu, 1);
				if (pSgnr === 0 || idxCert !== 0) {
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const pasCertChain = mem.readU32(pSgnr + 28);
				this.returnStdcall(cpu, pasCertChain, 2);
				return true;
			}
			case 'CryptCATAdminAcquireContext': {
				const phCatAdmin = this.readArg(cpu, 0);
				if (phCatAdmin === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const h = this.allocHandle();
				this.catAdmins.set(h, { hashAlg: 'SHA1' });
				mem.writeU32(phCatAdmin, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CryptCATAdminAcquireContext2': {
				const phCatAdmin = this.readArg(cpu, 0);
				const pwszHashAlg = this.readArg(cpu, 2);
				if (phCatAdmin === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const algStr = pwszHashAlg !== 0 ? mem.readWString(pwszHashAlg) : 'SHA1';
				const hashAlg = this.parseBCryptHashAlg(algStr) ?? 'SHA1';
				const h = this.allocHandle();
				this.catAdmins.set(h, { hashAlg });
				mem.writeU32(phCatAdmin, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'CryptCATAdminReleaseContext': {
				const hCatAdmin = this.readArg(cpu, 0);
				this.catAdmins.delete(hCatAdmin);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'CryptCATAdminCalcHashFromFileHandle': {
				const hFile = this.readArg(cpu, 0);
				const pcbHash = this.readArg(cpu, 1);
				const pbHash = this.readArg(cpu, 2);
				if (pcbHash === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const data = this.readFileBytesCb?.(hFile) ?? new Uint8Array([hFile & 0xff, (hFile >>> 8) & 0xff, (hFile >>> 16) & 0xff, (hFile >>> 24) & 0xff]);
				const digest = hashBytes('SHA1', data);
				const avail = mem.readU32(pcbHash);
				mem.writeU32(pcbHash, digest.length);
				if (pbHash === 0 || avail < digest.length) {
					this.setLastError(ERROR_INSUFFICIENT_BUFFER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				mem.writeBytes(pbHash, digest);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CryptCATAdminCalcHashFromFileHandle2': {
				const hCatAdmin = this.readArg(cpu, 0);
				const hFile = this.readArg(cpu, 1);
				const pcbHash = this.readArg(cpu, 2);
				const pbHash = this.readArg(cpu, 3);
				const admin = this.catAdmins.get(hCatAdmin);
				if (!admin || pcbHash === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const data = this.readFileBytesCb?.(hFile) ?? new Uint8Array([hFile & 0xff, (hFile >>> 8) & 0xff, (hFile >>> 16) & 0xff, (hFile >>> 24) & 0xff]);
				const digest = hashBytes(admin.hashAlg, data);
				const avail = mem.readU32(pcbHash);
				mem.writeU32(pcbHash, digest.length);
				if (pbHash === 0 || avail < digest.length) {
					this.setLastError(ERROR_INSUFFICIENT_BUFFER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				mem.writeBytes(pbHash, digest);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'CryptCATAdminEnumCatalogFromHash': {
				this.setLastError(ERROR_NOT_FOUND);
				this.returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'CryptCATAdminReleaseCatalogContext': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 6. advapi32.dll: Credential Manager + Classic CryptoAPI + SID/ACL/Token
	// =========================================================================

	private readSidFromGuest(mem: GuestMemory, ptr: number): Uint8Array | null {
		if (ptr === 0) return null;
		const rev = mem.readU8(ptr);
		const count = mem.readU8(ptr + 1);
		if (rev !== 1 || count > 15) return null;
		return new Uint8Array(mem.readBytes(ptr, 8 + count * 4));
	}

	private lookupSidByAccountName(name: string): { sid: Uint8Array; domain: string; use: number } | null {
		const lower = name.trim().toLowerCase();
		const base = lower.includes('\\') ? lower.slice(lower.lastIndexOf('\\') + 1) : lower;
		if (base === 'everyone') return { sid: SID_EVERYONE, domain: '', use: 5 };
		if (base === 'system' || base === 'nt authority\\system') return { sid: SID_SYSTEM, domain: 'NT AUTHORITY', use: 5 };
		if (base === 'administrators') return { sid: SID_ADMINS, domain: 'BUILTIN', use: 4 };
		if (base === 'users') return { sid: SID_USERS, domain: 'BUILTIN', use: 4 };
		if (base === 'authenticated users') return { sid: SID_AUTHENTICATED_USERS, domain: 'NT AUTHORITY', use: 5 };
		if (base === this.userName.toLowerCase()) return { sid: SID_DEFAULT_USER, domain: this.domainName, use: 1 };
		return null;
	}

	private lookupAccountNameBySid(sid: Uint8Array): { name: string; domain: string; use: number } | null {
		if (bytesEqual(sid, SID_EVERYONE)) return { name: 'Everyone', domain: '', use: 5 };
		if (bytesEqual(sid, SID_SYSTEM)) return { name: 'SYSTEM', domain: 'NT AUTHORITY', use: 5 };
		if (bytesEqual(sid, SID_ADMINS)) return { name: 'Administrators', domain: 'BUILTIN', use: 4 };
		if (bytesEqual(sid, SID_USERS)) return { name: 'Users', domain: 'BUILTIN', use: 4 };
		if (bytesEqual(sid, SID_AUTHENTICATED_USERS)) return { name: 'Authenticated Users', domain: 'NT AUTHORITY', use: 5 };
		if (bytesEqual(sid, SID_DEFAULT_USER)) return { name: this.userName, domain: this.domainName, use: 1 };
		return null;
	}

	private dispatchAdvapi32(cpu: X86Cpu, fnName: string): boolean {
		if (this.dispatchCredMan(cpu, fnName)) return true;
		const mem = cpu.mem;
		switch (fnName) {
			// --- Classic CryptoAPI ---
			case 'CryptCreateHash': {
				const algId = this.readArg(cpu, 1);
				const hKey = this.readArg(cpu, 2);
				const phHash = this.readArg(cpu, 4);
				if (phHash === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				let hashAlg: HashAlgName;
				let state: StreamingHash;
				if (algId === CALG_MD5) {
					hashAlg = 'MD5';
					state = new Md5State();
				} else if (algId === CALG_SHA1) {
					hashAlg = 'SHA1';
					state = new Sha1State();
				} else if (algId === CALG_SHA_256) {
					hashAlg = 'SHA256';
					state = new Sha256State();
				} else if (algId === CALG_HMAC) {
					hashAlg = 'SHA256';
					const keyEntry = this.capiKeys.get(hKey);
					state = new HmacState('SHA256', keyEntry ? keyEntry.keyBytes : new Uint8Array(0));
				} else {
					this.setLastError(NTE_BAD_ALGID);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const h = this.allocHandle();
				this.capiHashes.set(h, { algId, hashAlg, state, finishedDigest: null });
				mem.writeU32(phHash, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'CryptHashData': {
				const hHash = this.readArg(cpu, 0);
				const pbData = this.readArg(cpu, 1);
				const dwDataLen = this.readArg(cpu, 2);
				const entry = this.capiHashes.get(hHash);
				if (!entry) {
					this.setLastError(NTE_BAD_HASH);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				if (dwDataLen > 0 && pbData !== 0) {
					entry.state.update(mem.readBytes(pbData, dwDataLen));
					entry.finishedDigest = null;
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CryptGetHashParam': {
				const hHash = this.readArg(cpu, 0);
				const dwParam = this.readArg(cpu, 1);
				const pbData = this.readArg(cpu, 2);
				const pdwDataLen = this.readArg(cpu, 3);
				const entry = this.capiHashes.get(hHash);
				if (!entry || pdwDataLen === 0) {
					this.setLastError(NTE_BAD_HASH);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const avail = mem.readU32(pdwDataLen);
				if (dwParam === HP_ALGID) {
					mem.writeU32(pdwDataLen, 4);
					if (pbData !== 0) {
						if (avail < 4) {
							this.setLastError(ERROR_MORE_DATA);
							this.returnStdcall(cpu, 0, 5);
							return true;
						}
						mem.writeU32(pbData, entry.algId);
					}
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				if (dwParam === HP_HASHSIZE) {
					mem.writeU32(pdwDataLen, 4);
					if (pbData !== 0) {
						if (avail < 4) {
							this.setLastError(ERROR_MORE_DATA);
							this.returnStdcall(cpu, 0, 5);
							return true;
						}
						mem.writeU32(pbData, entry.state.digestSize);
					}
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				if (dwParam === HP_HASHVAL) {
					if (!entry.finishedDigest) entry.finishedDigest = entry.state.digest();
					const digest = entry.finishedDigest;
					mem.writeU32(pdwDataLen, digest.length);
					if (pbData !== 0) {
						if (avail < digest.length) {
							this.setLastError(ERROR_MORE_DATA);
							this.returnStdcall(cpu, 0, 5);
							return true;
						}
						mem.writeBytes(pbData, digest);
					}
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				this.setLastError(NTE_BAD_TYPE);
				this.returnStdcall(cpu, 0, 5);
				return true;
			}
			case 'CryptDestroyHash': {
				const hHash = this.readArg(cpu, 0);
				if (!this.capiHashes.delete(hHash)) {
					this.setLastError(NTE_BAD_HASH);
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'CryptDeriveKey': {
				const algId = this.readArg(cpu, 1);
				const hBaseData = this.readArg(cpu, 2);
				const phKey = this.readArg(cpu, 4);
				const hashEntry = this.capiHashes.get(hBaseData);
				if (!hashEntry || phKey === 0) {
					this.setLastError(NTE_BAD_HASH);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const digest = hashEntry.state.digest();
				const keyLen = algId === CALG_AES_256 ? 32 : algId === CALG_AES_192 ? 24 : 16;
				const expanded = hashBytes('SHA256', digest);
				const keyBytes = new Uint8Array(expanded.subarray(0, keyLen));
				const h = this.allocHandle();
				this.capiKeys.set(h, { algId, keyBytes });
				mem.writeU32(phKey, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'CryptEncrypt': {
				const hKey = this.readArg(cpu, 0);
				const hHash = this.readArg(cpu, 1);
				const finalFlag = this.readArg(cpu, 2) !== 0;
				const pbData = this.readArg(cpu, 4);
				const pdwDataLen = this.readArg(cpu, 5);
				const dwBufLen = this.readArg(cpu, 6);
				const keyEntry = this.capiKeys.get(hKey);
				if (!keyEntry || pdwDataLen === 0) {
					this.setLastError(NTE_BAD_KEY);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const dataLen = mem.readU32(pdwDataLen);
				const needed = finalFlag ? dataLen + (16 - (dataLen % 16)) : dataLen;
				if (pbData === 0) {
					mem.writeU32(pdwDataLen, needed);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 7);
					return true;
				}
				if (dwBufLen < needed) {
					mem.writeU32(pdwDataLen, needed);
					this.setLastError(ERROR_MORE_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const plain = dataLen > 0 ? mem.readBytes(pbData, dataLen) : new Uint8Array(0);
				if (hHash !== 0) {
					const he = this.capiHashes.get(hHash);
					if (he) he.state.update(plain);
				}
				const { out } = aesCbcEncrypt(keyEntry.keyBytes, new Uint8Array(16), plain, finalFlag);
				mem.writeBytes(pbData, out);
				mem.writeU32(pdwDataLen, out.length);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'CryptDecrypt': {
				const hKey = this.readArg(cpu, 0);
				const hHash = this.readArg(cpu, 1);
				const finalFlag = this.readArg(cpu, 2) !== 0;
				const pbData = this.readArg(cpu, 4);
				const pdwDataLen = this.readArg(cpu, 5);
				const keyEntry = this.capiKeys.get(hKey);
				if (!keyEntry || pbData === 0 || pdwDataLen === 0) {
					this.setLastError(NTE_BAD_KEY);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				const dataLen = mem.readU32(pdwDataLen);
				const cipher = dataLen > 0 ? mem.readBytes(pbData, dataLen) : new Uint8Array(0);
				const res = aesCbcDecrypt(keyEntry.keyBytes, new Uint8Array(16), cipher, finalFlag);
				if (!res) {
					this.setLastError(NTE_BAD_DATA);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				if (res.out.length > 0) mem.writeBytes(pbData, res.out);
				mem.writeU32(pdwDataLen, res.out.length);
				if (hHash !== 0) {
					const he = this.capiHashes.get(hHash);
					if (he) he.state.update(res.out);
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 6);
				return true;
			}
			case 'CryptDestroyKey': {
				const hKey = this.readArg(cpu, 0);
				if (!this.capiKeys.delete(hKey)) {
					this.setLastError(NTE_BAD_KEY);
					this.returnStdcall(cpu, 0, 1);
					return true;
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'CryptImportKey': {
				const pbData = this.readArg(cpu, 1);
				const dwDataLen = this.readArg(cpu, 2);
				const phKey = this.readArg(cpu, 5);
				if (pbData === 0 || dwDataLen === 0 || phKey === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				let algId = CALG_AES_128;
				let keyBytes: Uint8Array;
				const bType = mem.readU8(pbData);
				if (bType === PLAINTEXTKEYBLOB && dwDataLen >= 12) {
					algId = mem.readU32(pbData + 4);
					const cbKey = mem.readU32(pbData + 8);
					keyBytes = 12 + cbKey <= dwDataLen
						? new Uint8Array(mem.readBytes(pbData + 12, cbKey))
						: new Uint8Array(mem.readBytes(pbData, dwDataLen));
				} else {
					keyBytes = new Uint8Array(mem.readBytes(pbData, dwDataLen));
				}
				const h = this.allocHandle();
				this.capiKeys.set(h, { algId, keyBytes });
				mem.writeU32(phKey, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 6);
				return true;
			}
			case 'CryptExportKey': {
				const hKey = this.readArg(cpu, 0);
				const dwBlobType = this.readArg(cpu, 2);
				const pbData = this.readArg(cpu, 4);
				const pdwDataLen = this.readArg(cpu, 5);
				const keyEntry = this.capiKeys.get(hKey);
				if (!keyEntry || pdwDataLen === 0) {
					this.setLastError(NTE_BAD_KEY);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				const avail = mem.readU32(pdwDataLen);
				if (dwBlobType === PLAINTEXTKEYBLOB) {
					const needed = 12 + keyEntry.keyBytes.length;
					mem.writeU32(pdwDataLen, needed);
					if (pbData === 0) {
						this.setLastError(ERROR_SUCCESS);
						this.returnStdcall(cpu, 1, 6);
						return true;
					}
					if (avail < needed) {
						this.setLastError(ERROR_MORE_DATA);
						this.returnStdcall(cpu, 0, 6);
						return true;
					}
					mem.writeU8(pbData, PLAINTEXTKEYBLOB);
					mem.writeU8(pbData + 1, 2); // CUR_BLOB_VERSION
					mem.writeU16(pbData + 2, 0);
					mem.writeU32(pbData + 4, keyEntry.algId);
					mem.writeU32(pbData + 8, keyEntry.keyBytes.length);
					mem.writeBytes(pbData + 12, keyEntry.keyBytes);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 6);
					return true;
				}
				const needed = keyEntry.keyBytes.length;
				mem.writeU32(pdwDataLen, needed);
				if (pbData !== 0) {
					if (avail < needed) {
						this.setLastError(ERROR_MORE_DATA);
						this.returnStdcall(cpu, 0, 6);
						return true;
					}
					mem.writeBytes(pbData, keyEntry.keyBytes);
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 6);
				return true;
			}

			// --- SID / SDDL / ACL / Token helpers ---
			case 'ConvertSidToStringSidA':
			case 'ConvertSidToStringSidW': {
				const wide = fnName.endsWith('W');
				const pSid = this.readArg(cpu, 0);
				const pStrOut = this.readArg(cpu, 1);
				const sidBytes = this.readSidFromGuest(mem, pSid);
				if (!sidBytes || pStrOut === 0) {
					this.setLastError(ERROR_INVALID_SID);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const str = formatSidBytes(sidBytes);
				if (!str) {
					this.setLastError(ERROR_INVALID_SID);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				mem.writeU32(pStrOut, this.allocGuestString(mem, str, wide));
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'ConvertStringSidToSidA':
			case 'ConvertStringSidToSidW': {
				const wide = fnName.endsWith('W');
				const strPtr = this.readArg(cpu, 0);
				const pSidOut = this.readArg(cpu, 1);
				if (strPtr === 0 || pSidOut === 0) {
					this.setLastError(ERROR_INVALID_SID);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const s = this.readGuestString(mem, strPtr, wide);
				const bytes = parseSidString(s);
				if (!bytes) {
					this.setLastError(ERROR_INVALID_SID);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const buf = mem.heapAlloc(bytes.length, false);
				mem.writeBytes(buf, bytes);
				mem.writeU32(pSidOut, buf);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'ConvertStringSecurityDescriptorToSecurityDescriptorA':
			case 'ConvertStringSecurityDescriptorToSecurityDescriptorW': {
				const strPtr = this.readArg(cpu, 0);
				const pSdOut = this.readArg(cpu, 2);
				const pSdSizeOut = this.readArg(cpu, 3);
				if (strPtr === 0 || pSdOut === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				// Self-relative SECURITY_DESCRIPTOR (20 bytes) + owner SID + empty 8-byte ACL
				const ownerOff = 20;
				const daclOff = ownerOff + SID_DEFAULT_USER.length;
				const totalSize = daclOff + 8;
				const buf = mem.heapAlloc(totalSize, true);
				mem.writeU8(buf, 1); // Revision
				mem.writeU16(buf + 2, 0x8004); // SE_SELF_RELATIVE | SE_DACL_PRESENT
				mem.writeU32(buf + 4, ownerOff); // Owner offset
				mem.writeU32(buf + 16, daclOff); // Dacl offset
				mem.writeBytes(buf + ownerOff, SID_DEFAULT_USER);
				mem.writeU8(buf + daclOff, 2); // ACL_REVISION
				mem.writeU16(buf + daclOff + 2, 8); // AclSize
				mem.writeU32(pSdOut, buf);
				if (pSdSizeOut !== 0) mem.writeU32(pSdSizeOut, totalSize);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'LookupAccountNameA':
			case 'LookupAccountNameW': {
				const wide = fnName.endsWith('W');
				const namePtr = this.readArg(cpu, 1);
				const sidPtr = this.readArg(cpu, 2);
				const cbSidPtr = this.readArg(cpu, 3);
				const domPtr = this.readArg(cpu, 4);
				const cchDomPtr = this.readArg(cpu, 5);
				const peUsePtr = this.readArg(cpu, 6);
				if (namePtr === 0 || cbSidPtr === 0 || cchDomPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const name = this.readGuestString(mem, namePtr, wide);
				const match = this.lookupSidByAccountName(name);
				if (!match) {
					this.setLastError(ERROR_NONE_MAPPED);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const availSid = mem.readU32(cbSidPtr);
				const availDom = mem.readU32(cchDomPtr);
				const needDom = match.domain.length + 1;
				if (sidPtr === 0 || availSid < match.sid.length || domPtr === 0 || availDom < needDom) {
					mem.writeU32(cbSidPtr, match.sid.length);
					mem.writeU32(cchDomPtr, needDom);
					this.setLastError(ERROR_INSUFFICIENT_BUFFER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				mem.writeBytes(sidPtr, match.sid);
				mem.writeU32(cbSidPtr, match.sid.length);
				if (wide) mem.writeWString(domPtr, match.domain, availDom);
				else mem.writeCString(domPtr, match.domain, availDom);
				mem.writeU32(cchDomPtr, match.domain.length);
				if (peUsePtr !== 0) mem.writeU32(peUsePtr, match.use);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'LookupAccountSidA':
			case 'LookupAccountSidW': {
				const wide = fnName.endsWith('W');
				const sidPtr = this.readArg(cpu, 1);
				const namePtr = this.readArg(cpu, 2);
				const cchNamePtr = this.readArg(cpu, 3);
				const domPtr = this.readArg(cpu, 4);
				const cchDomPtr = this.readArg(cpu, 5);
				const peUsePtr = this.readArg(cpu, 6);
				const sidBytes = this.readSidFromGuest(mem, sidPtr);
				if (!sidBytes || cchNamePtr === 0 || cchDomPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const match = this.lookupAccountNameBySid(sidBytes);
				if (!match) {
					this.setLastError(ERROR_NONE_MAPPED);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const okName = this.writeStringToBuffer(mem, namePtr, cchNamePtr, match.name, wide);
				const okDom = this.writeStringToBuffer(mem, domPtr, cchDomPtr, match.domain, wide);
				if (!okName || !okDom) {
					this.setLastError(ERROR_INSUFFICIENT_BUFFER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				if (peUsePtr !== 0) mem.writeU32(peUsePtr, match.use);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'AllocateAndInitializeSid': {
				// 11 args: pIdentifierAuthority, nSubAuthorityCount, sa0..sa7, pSid
				const pAuth = this.readArg(cpu, 0);
				const count = this.readArg(cpu, 1) & 0xff;
				const pSidOut = this.readArg(cpu, 10);
				if (pAuth === 0 || pSidOut === 0 || count > 8) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 11);
					return true;
				}
				const len = 8 + count * 4;
				const buf = mem.heapAlloc(len, true);
				mem.writeU8(buf, 1); // Revision
				mem.writeU8(buf + 1, count);
				mem.writeBytes(buf + 2, mem.readBytes(pAuth, 6));
				for (let i = 0; i < count; i++) {
					mem.writeU32(buf + 8 + i * 4, this.readArg(cpu, 2 + i));
				}
				mem.writeU32(pSidOut, buf);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 11);
				return true;
			}
			case 'FreeSid': {
				const pSid = this.readArg(cpu, 0);
				if (pSid !== 0) mem.heapFree(pSid);
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IsValidSid': {
				const pSid = this.readArg(cpu, 0);
				const valid = this.readSidFromGuest(mem, pSid) !== null;
				this.returnStdcall(cpu, valid ? 1 : 0, 1);
				return true;
			}
			case 'EqualSid': {
				const s1 = this.readSidFromGuest(mem, this.readArg(cpu, 0));
				const s2 = this.readSidFromGuest(mem, this.readArg(cpu, 1));
				const eq = s1 !== null && s2 !== null && bytesEqual(s1, s2);
				this.returnStdcall(cpu, eq ? 1 : 0, 2);
				return true;
			}
			case 'GetLengthSid': {
				const s = this.readSidFromGuest(mem, this.readArg(cpu, 0));
				this.returnStdcall(cpu, s ? s.length : 0, 1);
				return true;
			}
			case 'CopySid': {
				const destLen = this.readArg(cpu, 0);
				const destPtr = this.readArg(cpu, 1);
				const src = this.readSidFromGuest(mem, this.readArg(cpu, 2));
				if (!src || destPtr === 0 || destLen < src.length) {
					this.setLastError(ERROR_INSUFFICIENT_BUFFER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				mem.writeBytes(destPtr, src);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'CheckTokenMembership': {
				const hToken = this.readArg(cpu, 0);
				const sidToCheck = this.readSidFromGuest(mem, this.readArg(cpu, 1));
				const pIsMember = this.readArg(cpu, 2);
				if (!sidToCheck || pIsMember === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const tok = this.tokens.get(hToken);
				const isRestricted = tok?.isRestricted ?? false;
				const isMember =
					bytesEqual(sidToCheck, SID_DEFAULT_USER) ||
					bytesEqual(sidToCheck, SID_EVERYONE) ||
					bytesEqual(sidToCheck, SID_AUTHENTICATED_USERS) ||
					bytesEqual(sidToCheck, SID_USERS) ||
					(!isRestricted && bytesEqual(sidToCheck, SID_ADMINS));
				mem.writeU32(pIsMember, isMember ? 1 : 0);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'GetTokenInformation': {
				const hToken = this.readArg(cpu, 0);
				const infoClass = this.readArg(cpu, 1);
				const infoPtr = this.readArg(cpu, 2);
				const infoLen = this.readArg(cpu, 3);
				const retLenPtr = this.readArg(cpu, 4);
				if (retLenPtr === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const tok = this.tokens.get(hToken);
				const writeU32Info = (val: number): boolean => {
					mem.writeU32(retLenPtr, 4);
					if (infoPtr === 0 || infoLen < 4) {
						this.setLastError(ERROR_INSUFFICIENT_BUFFER);
						return false;
					}
					mem.writeU32(infoPtr, val >>> 0);
					this.setLastError(ERROR_SUCCESS);
					return true;
				};
				if (infoClass === 1 || infoClass === 25) {
					// TokenUser (1) or TokenIntegrityLevel (25): SID_AND_ATTRIBUTES (8 bytes) + SID
					const sid = infoClass === 25 ? SID_MEDIUM_INTEGRITY : SID_DEFAULT_USER;
					const needed = 8 + sid.length;
					mem.writeU32(retLenPtr, needed);
					if (infoPtr === 0 || infoLen < needed) {
						this.setLastError(ERROR_INSUFFICIENT_BUFFER);
						this.returnStdcall(cpu, 0, 5);
						return true;
					}
					mem.writeU32(infoPtr, infoPtr + 8);
					mem.writeU32(infoPtr + 4, infoClass === 25 ? 0x0000_0060 : 0);
					mem.writeBytes(infoPtr + 8, sid);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				if (infoClass === 4 || infoClass === 5) {
					// TokenOwner (4) or TokenPrimaryGroup (5): PSID (4 bytes) + SID
					const sid = infoClass === 4 ? SID_DEFAULT_USER : SID_USERS;
					const needed = 4 + sid.length;
					mem.writeU32(retLenPtr, needed);
					if (infoPtr === 0 || infoLen < needed) {
						this.setLastError(ERROR_INSUFFICIENT_BUFFER);
						this.returnStdcall(cpu, 0, 5);
						return true;
					}
					mem.writeU32(infoPtr, infoPtr + 4);
					mem.writeBytes(infoPtr + 4, sid);
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				if (infoClass === 2) {
					// TokenGroups: DWORD GroupCount + SID_AND_ATTRIBUTES[2] + SIDs
					const sids = [SID_EVERYONE, SID_USERS];
					const headerSize = 4 + sids.length * 8;
					const needed = headerSize + sids[0].length + sids[1].length;
					mem.writeU32(retLenPtr, needed);
					if (infoPtr === 0 || infoLen < needed) {
						this.setLastError(ERROR_INSUFFICIENT_BUFFER);
						this.returnStdcall(cpu, 0, 5);
						return true;
					}
					mem.writeU32(infoPtr, sids.length);
					let cur = infoPtr + headerSize;
					for (let i = 0; i < sids.length; i++) {
						mem.writeU32(infoPtr + 4 + i * 8, cur);
						mem.writeU32(infoPtr + 8 + i * 8, 7); // SE_GROUP_MANDATORY | ENABLED_BY_DEFAULT | ENABLED
						mem.writeBytes(cur, sids[i]);
						cur += sids[i].length;
					}
					this.setLastError(ERROR_SUCCESS);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				if (infoClass === 3) {
					// TokenPrivileges: empty list
					this.returnStdcall(cpu, writeU32Info(0) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 8) {
					// TokenType
					this.returnStdcall(cpu, writeU32Info(tok?.tokenType ?? 1) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 9) {
					// TokenImpersonationLevel
					this.returnStdcall(cpu, writeU32Info(tok?.impersonationLevel ?? 2) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 12) {
					// TokenSessionId
					this.returnStdcall(cpu, writeU32Info(1) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 18) {
					// TokenElevationType: TokenElevationTypeFull (2)
					this.returnStdcall(cpu, writeU32Info(tok?.isRestricted ? 3 : 2) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 20) {
					// TokenElevation
					this.returnStdcall(cpu, writeU32Info(tok?.isRestricted ? 0 : 1) ? 1 : 0, 5);
					return true;
				}
				if (infoClass === 29) {
					// TokenIsAppContainer
					this.returnStdcall(cpu, writeU32Info(0) ? 1 : 0, 5);
					return true;
				}
				this.returnStdcall(cpu, writeU32Info(0) ? 1 : 0, 5);
				return true;
			}
			case 'DuplicateTokenEx': {
				const hExisting = this.readArg(cpu, 0);
				const impLevel = this.readArg(cpu, 3);
				const tokenType = this.readArg(cpu, 4);
				const phNewToken = this.readArg(cpu, 5);
				if (phNewToken === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				const existing = this.tokens.get(hExisting);
				const h = this.allocHandle();
				this.tokens.set(h, {
					isRestricted: existing?.isRestricted ?? false,
					tokenType: tokenType || 1,
					impersonationLevel: impLevel || 2,
				});
				mem.writeU32(phNewToken, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 6);
				return true;
			}
			case 'CreateRestrictedToken': {
				const phNewToken = this.readArg(cpu, 8);
				if (phNewToken === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 9);
					return true;
				}
				const h = this.allocHandle();
				this.tokens.set(h, {
					isRestricted: true,
					tokenType: 1,
					impersonationLevel: 2,
				});
				mem.writeU32(phNewToken, h);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 9);
				return true;
			}
			case 'ImpersonateLoggedOnUser': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'RevertToSelf': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 0);
				return true;
			}
			case 'SetThreadToken': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 7. cryptnet.dll & netapi32.dll
	// =========================================================================

	private dispatchCryptNet(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'CryptRetrieveObjectByUrlA':
			case 'CryptRetrieveObjectByUrlW': {
				const ppvObject = this.readArg(cpu, 4);
				if (ppvObject !== 0) mem.writeU32(ppvObject, 0);
				this.setLastError(CRYPT_E_NOT_FOUND);
				this.returnStdcall(cpu, 0, 9);
				return true;
			}
			case 'CryptGetObjectUrl': {
				const pcbUrlArray = this.readArg(cpu, 4);
				const pcbUrlInfo = this.readArg(cpu, 6);
				if (pcbUrlArray !== 0) mem.writeU32(pcbUrlArray, 0);
				if (pcbUrlInfo !== 0) mem.writeU32(pcbUrlInfo, 0);
				this.setLastError(CRYPT_E_NOT_FOUND);
				this.returnStdcall(cpu, 0, 8);
				return true;
			}
			case 'CryptInstallCancelRetrieval': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CryptUninstallCancelRetrieval': {
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchNetApi32(cpu: X86Cpu, fnName: string): boolean {
		const mem = cpu.mem;
		switch (fnName) {
			case 'NetGetAadJoinInformation': {
				const ppJoinInfo = this.readArg(cpu, 1);
				if (ppJoinInfo !== 0) mem.writeU32(ppJoinInfo, 0);
				this.returnStdcall(cpu, 0 /* S_OK */, 2);
				return true;
			}
			case 'NetFreeAadJoinInformation': {
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'NetApiBufferFree': {
				const buf = this.readArg(cpu, 0);
				if (buf !== 0) mem.heapFree(buf);
				this.returnStdcall(cpu, NERR_Success, 1);
				return true;
			}
			case 'NetApiBufferAllocate': {
				const byteCount = this.readArg(cpu, 0);
				const pBufOut = this.readArg(cpu, 1);
				if (pBufOut === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
					return true;
				}
				const buf = mem.heapAlloc(Math.max(1, byteCount), true);
				mem.writeU32(pBufOut, buf);
				this.returnStdcall(cpu, buf !== 0 ? NERR_Success : ERROR_NOT_ENOUGH_MEMORY, 2);
				return true;
			}
			case 'NetUserGetInfo': {
				const userPtr = this.readArg(cpu, 1);
				const level = this.readArg(cpu, 2);
				const pBufOut = this.readArg(cpu, 3);
				if (pBufOut === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 4);
					return true;
				}
				const reqUser = userPtr !== 0 ? mem.readWString(userPtr) : this.userName;
				const homeDir = `C:\\Users\\${reqUser}`;
				const comment = 'vibeOS Local User';
				const strSpace = (reqUser.length + 1 + homeDir.length + 1 + comment.length + 1) * 2 + 16;

				if (level === 0) {
					const block = mem.heapAlloc(4 + strSpace, true);
					mem.writeU32(block, block + 4);
					mem.writeWString(block + 4, reqUser);
					mem.writeU32(pBufOut, block);
					this.returnStdcall(cpu, NERR_Success, 4);
					return true;
				}
				if (level === 1 || level === 2 || level === 3 || level === 4 || level === 10 || level === 11 || level === 20) {
					const structSize = level === 1 ? 32 : level === 10 ? 16 : 96;
					const block = mem.heapAlloc(structSize + strSpace, true);
					let cur = block + structSize;
					const pName = cur;
					mem.writeWString(cur, reqUser);
					cur += (reqUser.length + 1) * 2;
					const pHome = cur;
					mem.writeWString(cur, homeDir);
					cur += (homeDir.length + 1) * 2;
					const pComment = cur;
					mem.writeWString(cur, comment);

					mem.writeU32(block, pName);
					if (level === 10) {
						mem.writeU32(block + 4, pComment);
						mem.writeU32(block + 8, pComment);
						mem.writeU32(block + 12, pName);
					} else {
						// USER_INFO_1 / 2 / 3 / 4 share leading fields: name (+0), password (+4), password_age (+8), priv (+12), home_dir (+16), comment (+20), flags (+24)
						mem.writeU32(block + 12, 2); // USER_PRIV_ADMIN
						mem.writeU32(block + 16, pHome);
						mem.writeU32(block + 20, pComment);
						mem.writeU32(block + 24, 0x0201); // UF_SCRIPT | UF_NORMAL_ACCOUNT
					}
					mem.writeU32(pBufOut, block);
					this.returnStdcall(cpu, NERR_Success, 4);
					return true;
				}
				mem.writeU32(pBufOut, 0);
				this.returnStdcall(cpu, ERROR_INVALID_LEVEL, 4);
				return true;
			}
			case 'NetWkstaGetInfo': {
				const level = this.readArg(cpu, 1);
				const pBufOut = this.readArg(cpu, 2);
				if (pBufOut === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				if (level !== 100 && level !== 101 && level !== 102) {
					mem.writeU32(pBufOut, 0);
					this.returnStdcall(cpu, ERROR_INVALID_LEVEL, 3);
					return true;
				}
				const structSize = level === 100 ? 20 : level === 101 ? 24 : 28;
				const lanRoot = 'C:\\Windows';
				const strSpace = (this.computerName.length + 1 + this.domainName.length + 1 + lanRoot.length + 1) * 2 + 8;
				const block = mem.heapAlloc(structSize + strSpace, true);
				let cur = block + structSize;
				const pComp = cur;
				mem.writeWString(cur, this.computerName);
				cur += (this.computerName.length + 1) * 2;
				const pDom = cur;
				mem.writeWString(cur, this.domainName);
				cur += (this.domainName.length + 1) * 2;
				const pLan = cur;
				mem.writeWString(cur, lanRoot);

				mem.writeU32(block, 500); // PLATFORM_ID_NT
				mem.writeU32(block + 4, pComp);
				mem.writeU32(block + 8, pDom);
				mem.writeU32(block + 12, 10); // ver_major
				mem.writeU32(block + 16, 0); // ver_minor
				if (level >= 101) mem.writeU32(block + 20, pLan);
				if (level >= 102) mem.writeU32(block + 24, 1); // logged_on_users
				mem.writeU32(pBufOut, block);
				this.returnStdcall(cpu, NERR_Success, 3);
				return true;
			}
			case 'NetLocalGroupEnum': {
				const level = this.readArg(cpu, 1);
				const pBufOut = this.readArg(cpu, 2);
				const pEntriesRead = this.readArg(cpu, 4);
				const pTotalEntries = this.readArg(cpu, 5);
				if (pBufOut === 0 || pEntriesRead === 0 || pTotalEntries === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 7);
					return true;
				}
				if (level !== 0 && level !== 1) {
					this.returnStdcall(cpu, ERROR_INVALID_LEVEL, 7);
					return true;
				}
				const groups = [
					{ name: 'Administrators', comment: 'Administrators have full access to the computer' },
					{ name: 'Users', comment: 'Standard local users' },
				];
				const itemSize = level === 0 ? 4 : 8;
				let strBytes = 0;
				for (const g of groups) {
					strBytes += (g.name.length + 1) * 2;
					if (level === 1) strBytes += (g.comment.length + 1) * 2;
				}
				const block = mem.heapAlloc(groups.length * itemSize + strBytes + 8, true);
				let cur = block + groups.length * itemSize;
				for (let i = 0; i < groups.length; i++) {
					const g = groups[i];
					mem.writeU32(block + i * itemSize, cur);
					mem.writeWString(cur, g.name);
					cur += (g.name.length + 1) * 2;
					if (level === 1) {
						mem.writeU32(block + i * itemSize + 4, cur);
						mem.writeWString(cur, g.comment);
						cur += (g.comment.length + 1) * 2;
					}
				}
				mem.writeU32(pBufOut, block);
				mem.writeU32(pEntriesRead, groups.length);
				mem.writeU32(pTotalEntries, groups.length);
				this.returnStdcall(cpu, NERR_Success, 7);
				return true;
			}
			case 'NetShareEnum': {
				const level = this.readArg(cpu, 1);
				const pBufOut = this.readArg(cpu, 2);
				const pEntriesRead = this.readArg(cpu, 4);
				const pTotalEntries = this.readArg(cpu, 5);
				if (pBufOut === 0 || pEntriesRead === 0 || pTotalEntries === 0) {
					this.returnStdcall(cpu, ERROR_INVALID_PARAMETER, 7);
					return true;
				}
				if (level !== 0 && level !== 1 && level !== 2) {
					this.returnStdcall(cpu, ERROR_INVALID_LEVEL, 7);
					return true;
				}
				const shares = [
					{ name: 'IPC$', type: 0x8000_0003, remark: 'Remote IPC', path: '' },
					{ name: 'C$', type: 0x8000_0000, remark: 'Default share', path: 'C:\\' },
				];
				const itemSize = level === 0 ? 4 : level === 1 ? 12 : 40;
				let strBytes = 0;
				for (const s of shares) {
					strBytes += (s.name.length + 1 + s.remark.length + 1 + s.path.length + 1) * 2;
				}
				const block = mem.heapAlloc(shares.length * itemSize + strBytes + 16, true);
				let cur = block + shares.length * itemSize;
				for (let i = 0; i < shares.length; i++) {
					const s = shares[i];
					const base = block + i * itemSize;
					mem.writeU32(base, cur);
					mem.writeWString(cur, s.name);
					cur += (s.name.length + 1) * 2;
					if (level >= 1) {
						mem.writeU32(base + 4, s.type);
						mem.writeU32(base + 8, cur);
						mem.writeWString(cur, s.remark);
						cur += (s.remark.length + 1) * 2;
					}
					if (level >= 2) {
						mem.writeU32(base + 16, 0xffff_ffff); // max_uses unlimited
						mem.writeU32(base + 24, cur);
						mem.writeWString(cur, s.path);
						cur += (s.path.length + 1) * 2;
					}
				}
				mem.writeU32(pBufOut, block);
				mem.writeU32(pEntriesRead, shares.length);
				mem.writeU32(pTotalEntries, shares.length);
				this.returnStdcall(cpu, NERR_Success, 7);
				return true;
			}
			case 'DsGetDcNameA':
			case 'DsGetDcNameW': {
				const pDcInfoOut = this.readArg(cpu, 5);
				if (pDcInfoOut !== 0) mem.writeU32(pDcInfoOut, 0);
				this.returnStdcall(cpu, ERROR_NO_SUCH_DOMAIN, 6);
				return true;
			}
			default:
				return false;
		}
	}
}
