// advapi32 and crypt32 exports that no other handler takes: service configuration, security descriptors, certificate stores and messages.
//
// The service calls work on the service control manager's database and mirror
// each change into HKLM\SYSTEM\CurrentControlSet\Services. The crypt32 calls
// parse DER themselves (names, public keys, certificates, PKCS #7 signed data)
// and verify RSA PKCS #1 v1.5 signatures with BigInt arithmetic.

import { CoverageCall, def } from './apiCoverageCore';
import { readSd, sidBytes, SID_USER, SE_SELF_RELATIVE } from './coverageUserGdiExt';
import { Md5State, Sha1State, Sha256State } from './winSecurityDlls';
import type { StreamingHash } from './winSecurityDlls';
import { RegValueType } from '../types';

const ADV = 'advapi32.dll';
const C32 = 'crypt32.dll';
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_INVALID_NAME = 123;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_MORE_DATA = 234;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

// ---------------------------------------------------------------------------
// DER

export interface Der {
	tag: number;
	// content start and end, and the start of the header
	start: number;
	end: number;
	hdr: number;
}

export class DerError extends Error {
	readonly code: number;
	constructor(code: number) {
		super(`DER ${code.toString(16)}`);
		this.code = code;
	}
}
const CRYPT_E_ASN1_CORRUPT = 0x8009_3100;
const CRYPT_E_ASN1_EOD = 0x8009_3102;
const CRYPT_E_ASN1_LARGE = 0x8009_3103;
const CRYPT_E_ASN1_BADTAG = 0x8009_310b;

export function derAt(b: Uint8Array, off: number, limit = b.length): Der {
	if (off + 2 > limit) throw new DerError(CRYPT_E_ASN1_EOD);
	const tag = b[off];
	let len = b[off + 1];
	let p = off + 2;
	if (len & 0x80) {
		const n = len & 0x7f;
		if (n === 0 || n > 4) throw new DerError(CRYPT_E_ASN1_CORRUPT);
		if (p + n > limit) throw new DerError(CRYPT_E_ASN1_EOD);
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + b[p + i];
		p += n;
	}
	if (p + len > limit) throw new DerError(CRYPT_E_ASN1_EOD);
	return { tag, start: p, end: p + len, hdr: off };
}

export function derKids(b: Uint8Array, n: Der): Der[] {
	const out: Der[] = [];
	for (let p = n.start; p < n.end; ) {
		const k = derAt(b, p, n.end);
		out.push(k);
		p = k.end;
	}
	return out;
}

export function derExpect(b: Uint8Array, n: Der | undefined, tag: number): Der {
	if (!n || n.tag !== tag) throw new DerError(CRYPT_E_ASN1_BADTAG);
	return n;
}

export const derBytes = (b: Uint8Array, n: Der): Uint8Array => b.subarray(n.start, n.end);
export const derWhole = (b: Uint8Array, n: Der): Uint8Array => b.subarray(n.hdr, n.end);

export function derOid(b: Uint8Array, n: Der): string {
	const v = derBytes(b, n);
	if (v.length === 0) throw new DerError(CRYPT_E_ASN1_CORRUPT);
	const parts: number[] = [];
	let acc = 0;
	for (let i = 0; i < v.length; i++) {
		acc = acc * 128 + (v[i] & 0x7f);
		if (!(v[i] & 0x80)) {
			if (parts.length === 0) {
				const first = acc < 40 ? 0 : acc < 80 ? 1 : 2;
				parts.push(first, acc - first * 40);
			} else parts.push(acc);
			acc = 0;
		}
	}
	return parts.join('.');
}

function derLen(n: number): number[] {
	if (n < 0x80) return [n];
	const out: number[] = [];
	for (let v = n; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
	return [0x80 | out.length, ...out];
}
export const derEncode = (tag: number, body: Uint8Array): Uint8Array => {
	const h = [tag, ...derLen(body.length)];
	const out = new Uint8Array(h.length + body.length);
	out.set(h);
	out.set(body, h.length);
	return out;
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------------------
// hashes and RSA PKCS #1 v1.5

const HASH_OIDS: Record<string, [string, () => StreamingHash]> = {
	'1.2.840.113549.2.5': ['MD5', () => new Md5State()],
	'1.3.14.3.2.26': ['SHA1', () => new Sha1State()],
	'2.16.840.1.101.3.4.2.1': ['SHA256', () => new Sha256State()],
};
// signature algorithm OIDs to their digest OIDs
const SIG_HASH: Record<string, string> = {
	'1.2.840.113549.1.1.4': '1.2.840.113549.2.5',
	'1.2.840.113549.1.1.5': '1.3.14.3.2.26',
	'1.3.14.3.2.29': '1.3.14.3.2.26',
	'1.2.840.113549.1.1.11': '2.16.840.1.101.3.4.2.1',
	'1.2.840.113549.1.1.1': '',
};
const DIGEST_INFO_PREFIX: Record<string, number[][]> = {
	'1.2.840.113549.2.5': [[0x30, 0x20, 0x30, 0x0c, 0x06, 0x08, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x05, 0x05, 0x00, 0x04, 0x10]],
	'1.3.14.3.2.26': [
		[0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14],
		[0x30, 0x1f, 0x30, 0x07, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x04, 0x14],
	],
	'2.16.840.1.101.3.4.2.1': [
		[0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20],
	],
};
const CALG_TO_OID: Record<number, string> = {
	0x8003: '1.2.840.113549.2.5',
	0x8004: '1.3.14.3.2.26',
	0x800c: '2.16.840.1.101.3.4.2.1',
};

export function hashWith(oid: string, data: Uint8Array): Uint8Array | null {
	const h = HASH_OIDS[oid];
	if (!h) return null;
	const s = h[1]();
	s.update(data);
	return s.digest();
}

const toBig = (b: Uint8Array): bigint => {
	let v = 0n;
	for (const x of b) v = (v << 8n) | BigInt(x);
	return v;
};

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
	let r = 1n;
	let b = base % mod;
	let e = exp;
	while (e > 0n) {
		if (e & 1n) r = (r * b) % mod;
		b = (b * b) % mod;
		e >>= 1n;
	}
	return r;
}

export interface RsaKey {
	n: Uint8Array; // big-endian modulus without leading zeros
	e: bigint;
}

// RSA PKCS #1 v1.5 verification: sig and the modulus big-endian; with no
// digest OID the block holds the bare hash (CRYPT_NOHASHOID)
export function rsaVerify(key: RsaKey, sig: Uint8Array, digest: Uint8Array, digestOid: string | null): boolean {
	const k = key.n.length;
	if (sig.length > k || k < 11) return false;
	const s = toBig(sig);
	const n = toBig(key.n);
	if (s >= n) return false;
	let m = modPow(s, key.e, n);
	const em = new Uint8Array(k);
	for (let i = k - 1; i >= 0; i--) {
		em[i] = Number(m & 0xffn);
		m >>= 8n;
	}
	if (em[0] !== 0 || em[1] !== 1) return false;
	let i = 2;
	while (i < k && em[i] === 0xff) i++;
	if (i < 10 || em[i] !== 0) return false;
	const t = em.subarray(i + 1);
	const prefixes = digestOid ? (DIGEST_INFO_PREFIX[digestOid] ?? []) : [[]];
	return prefixes.some((p) => t.length === p.length + digest.length && p.every((x, j) => t[j] === x) && bytesEqual(t.subarray(p.length), digest));
}

// RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
export function rsaFromDer(b: Uint8Array): RsaKey {
	const seq = derExpect(b, derAt(b, 0), 0x30);
	const [n, e] = derKids(b, seq);
	let mod = derBytes(b, derExpect(b, n, 0x02));
	while (mod.length > 1 && mod[0] === 0) mod = mod.subarray(1);
	return { n: mod, e: toBig(derBytes(b, derExpect(b, e, 0x02))) };
}

// PUBLICKEYBLOB: BLOBHEADER { bType 6, bVersion 2, reserved, aiKeyAlg },
// RSAPUBKEY { 'RSA1', bitlen, pubexp }, then the little-endian modulus
export function rsaToBlob(key: RsaKey, algId = 0xa400): Uint8Array {
	const k = key.n.length;
	const out = new Uint8Array(20 + k);
	const dv = new DataView(out.buffer);
	out[0] = 6;
	out[1] = 2;
	dv.setUint32(4, algId, true);
	dv.setUint32(8, 0x3141_5352, true);
	dv.setUint32(12, k * 8, true);
	dv.setUint32(16, Number(key.e & 0xffff_ffffn), true);
	for (let i = 0; i < k; i++) out[20 + i] = key.n[k - 1 - i];
	return out;
}

export function rsaFromBlob(b: Uint8Array): RsaKey | null {
	if (b.length < 20 || b[0] !== 6 && b[0] !== 7) return null;
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const magic = dv.getUint32(8, true);
	if (magic !== 0x3141_5352 && magic !== 0x3241_5352) return null;
	const k = dv.getUint32(12, true) >>> 3;
	if (b.length < 20 + k) return null;
	const n = new Uint8Array(k);
	for (let i = 0; i < k; i++) n[i] = b[20 + k - 1 - i];
	let m = n;
	while (m.length > 1 && m[0] === 0) m = m.subarray(1);
	return { n: m, e: BigInt(dv.getUint32(16, true)) };
}

// ---------------------------------------------------------------------------
// advapi32 CryptVerifySignature(hHash, pbSignature, dwSigLen, hPubKey,
// szDescription, dwFlags): the signature is little-endian, as CryptSignHash
// writes it; CRYPT_NOHASHOID (1) leaves the DigestInfo out

const NTE_BAD_SIGNATURE = 0x8009_0006;
const NTE_BAD_HASH = 0x8009_0002;
const NTE_BAD_KEY = 0x8009_0003;
const NTE_BAD_FLAGS = 0x8009_0009;

def(ADV, ['CryptVerifySignatureA', 'CryptVerifySignatureW'], 6, async (c) => {
	const [hHash, pSig, cbSig, hKey, , flags] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (flags & ~(1 | 2 | 8)) return c.fail(NTE_BAD_FLAGS);
	if (pSig === 0 || cbSig === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const buf = c.scratch(4096);
	const len = c.scratch(4);
	try {
		c.mem.writeU32(len, 4);
		if (!(await c.callHle(ADV, 'CryptGetHashParam', [hHash, 1, buf, len, 0]))) return c.fail(NTE_BAD_HASH); // HP_ALGID
		const alg = c.mem.readU32(buf);
		c.mem.writeU32(len, 64);
		if (!(await c.callHle(ADV, 'CryptGetHashParam', [hHash, 2, buf, len, 0]))) return c.fail(NTE_BAD_HASH); // HP_HASHVAL
		const digest = new Uint8Array(c.mem.readBytes(buf, c.mem.readU32(len)));
		c.mem.writeU32(len, 4096);
		if (!(await c.callHle(ADV, 'CryptExportKey', [hKey, 0, 6, 0, buf, len]))) return c.fail(NTE_BAD_KEY); // PUBLICKEYBLOB
		const key = rsaFromBlob(new Uint8Array(c.mem.readBytes(buf, c.mem.readU32(len))));
		if (!key) return c.fail(NTE_BAD_KEY);
		const le = c.mem.readBytes(pSig, cbSig);
		const sig = new Uint8Array(cbSig);
		for (let i = 0; i < cbSig; i++) sig[i] = le[cbSig - 1 - i];
		const oid = flags & 1 ? null : (CALG_TO_OID[alg] ?? null);
		if (!(flags & 1) && oid === null) return c.fail(NTE_BAD_HASH);
		if (!rsaVerify(key, sig, digest, oid)) return c.fail(NTE_BAD_SIGNATURE);
		c.ok();
	} finally {
		free(c, buf, len);
	}
});

// ---------------------------------------------------------------------------
// service configuration over the service control manager

interface ScmConfig {
	serviceName: string;
	displayName: string;
	serviceType: number;
	startType: number;
	errorControl: number;
	binaryPathName: string;
	loadOrderGroup?: string;
	dependencies?: string[];
	serviceStartName?: string;
}
interface ScmView {
	createService(scm: number, cfg: ScmConfig): { ok: boolean; error: number; value?: number };
	deleteService(h: number): { ok: boolean; error: number };
	getServiceHandle(h: number): { entry: { desiredAccess: number }; record: { config: ScmConfig; markedForDelete: boolean } } | null;
	getScmHandle(h: number): { desiredAccess: number } | null;
}
const scmOf = (c: CoverageCall): ScmView => (c.host as unknown as { scm: ScmView }).scm;
// the Win32 handle is the manager's handle plus 0x7000_0000
const fromWin32 = (h: number): number => (h >= 0x7000_0000 ? (h - 0x7000_0000) >>> 0 : h);
const toWin32 = (h: number): number => (0x7000_0000 + h) >>> 0;

const SERVICE_QUERY_CONFIG = 0x0001;
const SERVICE_CHANGE_CONFIG = 0x0002;
const SERVICE_NO_CHANGE = 0xffff_ffff;
const ERROR_SERVICE_MARKED_FOR_DELETE = 1072;
const ERROR_INVALID_SERVICE_ACCOUNT = 1057;

function writeServiceKey(c: CoverageCall, cfg: ScmConfig): void {
	const reg = c.host.kernel.registry;
	const key = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${cfg.serviceName}`;
	reg.createKey(key);
	reg.setValue(key, 'DisplayName', { type: RegValueType.REG_SZ, data: cfg.displayName });
	reg.setValue(key, 'ImagePath', { type: RegValueType.REG_EXPAND_SZ, data: cfg.binaryPathName });
	reg.setValue(key, 'Type', { type: RegValueType.REG_DWORD, data: cfg.serviceType });
	reg.setValue(key, 'Start', { type: RegValueType.REG_DWORD, data: cfg.startType });
	reg.setValue(key, 'ErrorControl', { type: RegValueType.REG_DWORD, data: cfg.errorControl });
	if (cfg.loadOrderGroup) reg.setValue(key, 'Group', { type: RegValueType.REG_SZ, data: cfg.loadOrderGroup });
	else reg.deleteValue(key, 'Group');
	if (cfg.serviceStartName) reg.setValue(key, 'ObjectName', { type: RegValueType.REG_SZ, data: cfg.serviceStartName });
	const deps = cfg.dependencies ?? [];
	const svcDeps = deps.filter((d) => !d.startsWith('+'));
	const grpDeps = deps.filter((d) => d.startsWith('+')).map((d) => d.slice(1));
	if (svcDeps.length) reg.setValue(key, 'DependOnService', { type: RegValueType.REG_MULTI_SZ, data: svcDeps });
	else reg.deleteValue(key, 'DependOnService');
	if (grpDeps.length) reg.setValue(key, 'DependOnGroup', { type: RegValueType.REG_MULTI_SZ, data: grpDeps });
	else reg.deleteValue(key, 'DependOnGroup');
}

// a double-NUL-terminated list
function readMultiSz(c: CoverageCall, p: number, wide: boolean): string[] {
	const out: string[] = [];
	if (p === 0) return out;
	for (let q = p, guard = 0; guard < 256; guard++) {
		const s = c.str(q, wide, 1024);
		if (s === '') break;
		out.push(s);
		q += (s.length + 1) * (wide ? 2 : 1);
	}
	return out;
}

const isDriver = (type: number): boolean => (type & 0x0b) !== 0 && (type & 0x30) === 0;

function validConfig(type: number, start: number, err: number): boolean {
	const t = type & ~0x100; // SERVICE_INTERACTIVE_PROCESS
	if (![0x1, 0x2, 0x4, 0x8, 0x10, 0x20].includes(t)) return false;
	if (type & 0x100 && !(t & 0x30)) return false;
	if (start > 4 || (start < 2 && !isDriver(t))) return false;
	return err <= 3;
}

// CreateService(hSCManager, lpServiceName, lpDisplayName, dwDesiredAccess,
// dwServiceType, dwStartType, dwErrorControl, lpBinaryPathName,
// lpLoadOrderGroup, lpdwTagId, lpDependencies, lpServiceStartName, lpPassword)
def(ADV, ['CreateServiceA', 'CreateServiceW'], 13, (c) => {
	const a = (i: number): number => c.arg(i);
	const scm = scmOf(c);
	const hScm = fromWin32(a(0));
	if (!scm.getScmHandle(hScm)) return c.fail(ERROR_INVALID_HANDLE);
	if (a(1) === 0 || a(7) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const name = c.argStr(1);
	if (name === '' || name.length > 256 || /[\\/]/.test(name)) return c.fail(ERROR_INVALID_NAME);
	const [type, start, err] = [a(4), a(5), a(6)];
	if (!validConfig(type, start, err)) return c.fail(ERROR_INVALID_PARAMETER);
	if (a(9) !== 0 && !isDriver(type)) return c.fail(ERROR_INVALID_PARAMETER); // tags belong to drivers
	let account = a(11) !== 0 ? c.argStr(11) : '';
	if (type & 0x30 && account === '') account = 'LocalSystem';
	if (type & 0x100 && account.toLowerCase() !== 'localsystem') return c.fail(ERROR_INVALID_SERVICE_ACCOUNT);
	const cfg: ScmConfig = {
		serviceName: name,
		displayName: a(2) !== 0 && c.argStr(2) !== '' ? c.argStr(2) : name,
		serviceType: type,
		startType: start,
		errorControl: err,
		binaryPathName: c.argStr(7),
		loadOrderGroup: a(8) !== 0 ? c.argStr(8) || undefined : undefined,
		dependencies: readMultiSz(c, a(10), c.wide),
		serviceStartName: account || undefined,
	};
	const res = scm.createService(hScm, cfg);
	if (!res.ok || res.value === undefined) return c.fail(res.error);
	if (a(9) !== 0) c.mem.writeU32(a(9), 0);
	writeServiceKey(c, cfg);
	c.mem.setLastError(0);
	c.ret(toWin32(res.value));
});

def(ADV, 'DeleteService', 1, (c) => {
	const scm = scmOf(c);
	const h = fromWin32(c.arg(0));
	const svc = scm.getServiceHandle(h);
	const res = scm.deleteService(h);
	if (!res.ok) return c.fail(res.error);
	if (svc) {
		// the key stays, flagged, until the last handle closes and the manager drops the service
		const key = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${svc.record.config.serviceName}`;
		c.host.kernel.registry.setValue(key, 'DeleteFlag', { type: RegValueType.REG_DWORD, data: 1 });
	}
	c.ok();
});

// ChangeServiceConfig(hService, dwServiceType, dwStartType, dwErrorControl,
// lpBinaryPathName, lpLoadOrderGroup, lpdwTagId, lpDependencies,
// lpServiceStartName, lpPassword, lpDisplayName)
def(ADV, ['ChangeServiceConfigA', 'ChangeServiceConfigW'], 11, (c) => {
	const a = (i: number): number => c.arg(i);
	const svc = scmOf(c).getServiceHandle(fromWin32(a(0)));
	if (!svc) return c.fail(ERROR_INVALID_HANDLE);
	if (!(svc.entry.desiredAccess & SERVICE_CHANGE_CONFIG)) return c.fail(ERROR_ACCESS_DENIED);
	if (svc.record.markedForDelete) return c.fail(ERROR_SERVICE_MARKED_FOR_DELETE);
	const cfg = svc.record.config;
	const type = a(1) === SERVICE_NO_CHANGE ? cfg.serviceType : a(1);
	const start = a(2) === SERVICE_NO_CHANGE ? cfg.startType : a(2);
	const err = a(3) === SERVICE_NO_CHANGE ? cfg.errorControl : a(3);
	if (!validConfig(type, start, err)) return c.fail(ERROR_INVALID_PARAMETER);
	if (a(6) !== 0 && !isDriver(type)) return c.fail(ERROR_INVALID_PARAMETER);
	cfg.serviceType = type;
	cfg.startType = start;
	cfg.errorControl = err;
	if (a(4) !== 0) cfg.binaryPathName = c.argStr(4);
	if (a(5) !== 0) cfg.loadOrderGroup = c.argStr(5) || undefined;
	if (a(7) !== 0) cfg.dependencies = readMultiSz(c, a(7), c.wide);
	if (a(8) !== 0) cfg.serviceStartName = c.argStr(8) || undefined;
	if (a(10) !== 0) cfg.displayName = c.argStr(10) || cfg.serviceName;
	if (a(6) !== 0) c.mem.writeU32(a(6), 0);
	writeServiceKey(c, cfg);
	c.ok();
});

// QueryServiceConfig(hService, lpServiceConfig, cbBufSize, pcbBytesNeeded):
// QUERY_SERVICE_CONFIG { dwServiceType, dwStartType, dwErrorControl,
// lpBinaryPathName, lpLoadOrderGroup, lpDependencies, lpServiceStartName,
// lpDisplayName, dwTagId } with the strings after it
def(ADV, ['QueryServiceConfigA', 'QueryServiceConfigW'], 4, (c) => {
	const [h, p, cb, pNeeded] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const svc = scmOf(c).getServiceHandle(fromWin32(h));
	if (!svc) return c.fail(ERROR_INVALID_HANDLE);
	if (!(svc.entry.desiredAccess & SERVICE_QUERY_CONFIG)) return c.fail(ERROR_ACCESS_DENIED);
	if (pNeeded === 0) return c.fail(1784); // ERROR_INVALID_USER_BUFFER
	const cfg = svc.record.config;
	const cw = c.wide ? 2 : 1;
	const deps = (cfg.dependencies ?? []).join('\0');
	const strs = [cfg.binaryPathName, cfg.loadOrderGroup ?? '', deps, cfg.serviceStartName ?? '', cfg.displayName];
	// each string with its NUL, the dependency list with its second one
	const sizes = strs.map((s, i) => (s.length + 1 + (i === 2 ? 1 : 0)) * cw);
	const need = 36 + sizes.reduce((x, y) => x + y, 0);
	c.mem.writeU32(pNeeded, need);
	if (p === 0 || cb < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeU32(p, cfg.serviceType);
	c.mem.writeU32(p + 4, cfg.startType);
	c.mem.writeU32(p + 8, cfg.errorControl);
	c.mem.writeU32(p + 32, 0);
	let q = p + 36;
	const slots = [12, 16, 20, 24, 28];
	strs.forEach((s, i) => {
		c.mem.writeU32(p + slots[i], q);
		for (let k = 0; k < s.length; k++) {
			if (c.wide) c.mem.writeU16(q + k * cw, s.charCodeAt(k));
			else c.mem.writeU8(q + k, s.charCodeAt(k) & 0xff);
		}
		for (let k = s.length; k < sizes[i] / cw; k++) {
			if (c.wide) c.mem.writeU16(q + k * 2, 0);
			else c.mem.writeU8(q + k, 0);
		}
		q += sizes[i];
	});
	c.ok();
});

// ---------------------------------------------------------------------------
// account names for SIDs: the well-known ones, the built-in aliases and the
// machine's own accounts

interface SidName {
	name: string;
	domain: string;
	domainSid: Uint8Array | null;
	use: number; // SID_NAME_USE
}

const sidString = (s: Uint8Array): string => {
	const dv = new DataView(s.buffer, s.byteOffset, s.byteLength);
	let auth = 0;
	for (let i = 2; i < 8; i++) auth = auth * 256 + s[i];
	const subs: number[] = [];
	for (let i = 0; i < s[1]; i++) subs.push(dv.getUint32(8 + i * 4, true));
	return `S-${s[0]}-${auth}${subs.map((x) => `-${x}`).join('')}`;
};

async function machineNames(c: CoverageCall): Promise<{ computer: string; user: string }> {
	const buf = c.scratch(520);
	const len = c.scratch(4);
	c.mem.writeU32(len, 256);
	await c.callHle('kernel32.dll', 'GetComputerNameW', [buf, len]);
	const computer = c.mem.readWString(buf, 256) || 'VIBEOS';
	const sec = (c.host as unknown as { securityDlls?: { userName?: string } }).securityDlls;
	let user = sec?.userName ?? '';
	if (!user) {
		c.mem.writeU32(len, 256);
		await c.callHle(ADV, 'GetUserNameW', [buf, len]);
		user = c.mem.readWString(buf, 256) || 'User';
	}
	free(c, buf, len);
	return { computer, user };
}

function nameOfSid(s: Uint8Array, m: { computer: string; user: string }): SidName | null {
	const str = sidString(s);
	const NT = sidBytes(5, []);
	const BUILTIN = sidBytes(5, [32]);
	const wellKnown: Record<string, [string, string, Uint8Array | null, number]> = {
		'S-1-0-0': ['NULL SID', '', null, 5],
		'S-1-1-0': ['Everyone', '', sidBytes(1, []), 5],
		'S-1-2-0': ['LOCAL', '', sidBytes(2, []), 5],
		'S-1-3-0': ['CREATOR OWNER', '', sidBytes(3, []), 5],
		'S-1-3-1': ['CREATOR GROUP', '', sidBytes(3, []), 5],
		'S-1-5-1': ['DIALUP', 'NT AUTHORITY', NT, 5],
		'S-1-5-2': ['NETWORK', 'NT AUTHORITY', NT, 5],
		'S-1-5-3': ['BATCH', 'NT AUTHORITY', NT, 5],
		'S-1-5-4': ['INTERACTIVE', 'NT AUTHORITY', NT, 5],
		'S-1-5-6': ['SERVICE', 'NT AUTHORITY', NT, 5],
		'S-1-5-7': ['ANONYMOUS LOGON', 'NT AUTHORITY', NT, 5],
		'S-1-5-11': ['Authenticated Users', 'NT AUTHORITY', NT, 5],
		'S-1-5-13': ['TERMINAL SERVER USER', 'NT AUTHORITY', NT, 5],
		'S-1-5-18': ['SYSTEM', 'NT AUTHORITY', NT, 5],
		'S-1-5-19': ['LOCAL SERVICE', 'NT AUTHORITY', NT, 5],
		'S-1-5-20': ['NETWORK SERVICE', 'NT AUTHORITY', NT, 5],
		'S-1-5-32': ['BUILTIN', 'BUILTIN', BUILTIN, 3],
		'S-1-5-32-544': ['Administrators', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-545': ['Users', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-546': ['Guests', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-547': ['Power Users', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-551': ['Backup Operators', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-552': ['Replicator', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-555': ['Remote Desktop Users', 'BUILTIN', BUILTIN, 4],
		'S-1-5-32-556': ['Network Configuration Operators', 'BUILTIN', BUILTIN, 4],
	};
	const w = wellKnown[str];
	if (w) return { name: w[0], domain: w[1], domainSid: w[2], use: w[3] };
	// the machine domain S-1-5-21-a-b-c and its accounts
	const machine = SID_USER.subarray(0, 8 + 4 * 4);
	const domainSid = new Uint8Array(machine);
	domainSid[1] = 4;
	if (s[1] === 4 && bytesEqual(s, domainSid)) return { name: m.computer, domain: m.computer, domainSid, use: 3 };
	if (s[1] === 5 && bytesEqual(s.subarray(2, 24), domainSid.subarray(2, 24))) {
		const rid = new DataView(s.buffer, s.byteOffset).getUint32(24, true);
		const local: Record<number, [string, number]> = {
			500: ['Administrator', 1],
			501: ['Guest', 1],
			513: ['None', 2],
			1001: [m.user, 1],
		};
		const l = local[rid];
		if (l) return { name: l[0], domain: m.computer, domainSid, use: l[1] };
	}
	return null;
}

// LsaLookupSids(PolicyHandle, Count, Sids, ReferencedDomains, Names): both
// output arrays are single LocalAlloc blocks (strings inside), as LsaFreeMemory frees them
const STATUS_SOME_NOT_MAPPED = 0x0000_0107;
const STATUS_NONE_MAPPED = 0xc000_0073;
const STATUS_INVALID_HANDLE = 0xc000_0008;
const STATUS_INVALID_PARAMETER = 0xc000_000d;

def(ADV, 'LsaLookupSids', 5, async (c) => {
	const [policy, count, pSids, ppDomains, ppNames] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (policy === 0) return c.ret(STATUS_INVALID_HANDLE);
	if (pSids === 0 || ppDomains === 0 || ppNames === 0 || count === 0 || count > 20480) return c.ret(STATUS_INVALID_PARAMETER);
	c.mem.writeU32(ppDomains, 0);
	c.mem.writeU32(ppNames, 0);
	const m = await machineNames(c);
	const domains: Array<{ name: string; sid: Uint8Array | null }> = [];
	const results: Array<{ use: number; name: string; dom: number }> = [];
	let mapped = 0;
	for (let i = 0; i < count; i++) {
		const p = c.mem.readU32(pSids + i * 4);
		const sid = p !== 0 && c.mem.readU8(p) === 1 && c.mem.readU8(p + 1) <= 15 ? new Uint8Array(c.mem.readBytes(p, 8 + 4 * c.mem.readU8(p + 1))) : null;
		if (!sid) return c.ret(STATUS_INVALID_PARAMETER);
		const n = nameOfSid(sid, m);
		if (!n) {
			results.push({ use: 8, name: sidString(sid), dom: -1 }); // SidTypeUnknown
			continue;
		}
		mapped++;
		let dom = -1;
		if (n.domainSid) {
			dom = domains.findIndex((d) => d.name === n.domain);
			if (dom < 0) {
				domains.push({ name: n.domain, sid: n.domainSid });
				dom = domains.length - 1;
			}
		}
		results.push({ use: n.use, name: n.name, dom });
	}
	// LSA_REFERENCED_DOMAIN_LIST { Entries, Domains } + LSA_TRUST_INFORMATION { UNICODE_STRING Name, PSID Sid }
	const dSize = 8 + domains.length * 12 + domains.reduce((s, d) => s + (d.name.length + 1) * 2 + (d.sid?.length ?? 0), 0);
	const dl = c.mem.heapAlloc(dSize, true);
	c.mem.writeU32(dl, domains.length);
	c.mem.writeU32(dl + 4, domains.length ? dl + 8 : 0);
	let q = dl + 8 + domains.length * 12;
	domains.forEach((d, i) => {
		const e = dl + 8 + i * 12;
		c.mem.writeU16(e, d.name.length * 2);
		c.mem.writeU16(e + 2, (d.name.length + 1) * 2);
		c.mem.writeU32(e + 4, q);
		c.mem.writeWString(q, d.name, d.name.length + 1);
		q += (d.name.length + 1) * 2;
		if (d.sid) {
			c.mem.writeBytes(q, d.sid);
			c.mem.writeU32(e + 8, q);
			q += d.sid.length;
		}
	});
	// LSA_TRANSLATED_NAME { Use, UNICODE_STRING Name, DomainIndex }
	const nSize = count * 16 + results.reduce((s, r) => s + (r.name.length + 1) * 2, 0);
	const nl = c.mem.heapAlloc(nSize, true);
	q = nl + count * 16;
	results.forEach((r, i) => {
		const e = nl + i * 16;
		c.mem.writeU32(e, r.use);
		c.mem.writeU16(e + 4, r.name.length * 2);
		c.mem.writeU16(e + 6, (r.name.length + 1) * 2);
		c.mem.writeU32(e + 8, q);
		c.mem.writeU32(e + 12, r.dom >>> 0);
		c.mem.writeWString(q, r.name, r.name.length + 1);
		q += (r.name.length + 1) * 2;
	});
	c.mem.writeU32(ppDomains, dl);
	c.mem.writeU32(ppNames, nl);
	c.ret(mapped === count ? 0 : mapped === 0 ? STATUS_NONE_MAPPED : STATUS_SOME_NOT_MAPPED);
});

// MakeAbsoluteSD(pSelfRelativeSD, pAbsoluteSD, lpdwAbsoluteSDSize, pDacl,
// lpdwDaclSize, pSacl, lpdwSaclSize, pOwner, lpdwOwnerSize, pPrimaryGroup,
// lpdwPrimaryGroupSize): every size is written back when one is too small
def(ADV, 'MakeAbsoluteSD', 11, (c) => {
	const a = (i: number): number => c.arg(i);
	const sdp = a(0);
	if (sdp === 0 || c.mem.readU8(sdp) !== 1) return c.fail(1338); // ERROR_INVALID_SECURITY_DESCR
	const control = c.mem.readU16(sdp + 2);
	if (!(control & SE_SELF_RELATIVE)) return c.fail(1361); // ERROR_BAD_DESCRIPTOR_FORMAT
	const parts = readSd(c, sdp);
	if (!parts) return c.fail(1338);
	const sizePtrs = [a(2), a(4), a(6), a(8), a(10)];
	if (sizePtrs.some((p) => p === 0)) return c.fail(ERROR_INVALID_PARAMETER);
	const blobs = [null, parts.dacl, parts.sacl, parts.owner, parts.group];
	const need = [20, ...blobs.slice(1).map((b) => b?.length ?? 0)];
	const have = sizePtrs.map((p) => c.mem.readU32(p));
	const bufs = [a(1), a(3), a(5), a(7), a(9)];
	let short = false;
	need.forEach((n, i) => {
		if (have[i] < n || (n > 0 && bufs[i] === 0)) short = true;
	});
	need.forEach((n, i) => c.mem.writeU32(sizePtrs[i], n));
	if (short) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	const abs = bufs[0];
	c.mem.writeU8(abs, 1);
	c.mem.writeU8(abs + 1, 0);
	c.mem.writeU16(abs + 2, control & ~SE_SELF_RELATIVE);
	// absolute layout: Owner, Group, Sacl, Dacl pointers
	const place = (blob: Uint8Array | null, buf: number, slot: number): void => {
		if (blob) c.mem.writeBytes(buf, blob);
		c.mem.writeU32(abs + slot, blob ? buf : 0);
	};
	place(parts.owner, bufs[3], 4);
	place(parts.group, bufs[4], 8);
	place(parts.sacl, bufs[2], 12);
	place(parts.dacl, bufs[1], 16);
	c.ok();
});

// RegRenameKey(hKey, lpSubKeyName, lpNewKeyName): the key and everything under
// it move to the new name beside it
def(ADV, 'RegRenameKey', 3, (c) => {
	const [hKey, pSub, pNew] = [c.arg(0), c.arg(1), c.arg(2)];
	const host = c.host as unknown as {
		resolveHkeyPrefix(h: number): string | null;
		regHandles?: Map<number, { keyPath: string }>;
	};
	const base = host.resolveHkeyPrefix(hKey);
	if (!base) return c.ret(ERROR_INVALID_HANDLE);
	if (pNew === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const newName = c.str(pNew, true);
	if (newName === '' || newName.includes('\\')) return c.ret(ERROR_INVALID_PARAMETER);
	const sub = pSub !== 0 ? c.str(pSub, true) : '';
	const from = sub ? `${base}\\${sub}` : base;
	if (!from.includes('\\')) return c.ret(ERROR_ACCESS_DENIED); // a predefined root
	const to = `${from.slice(0, from.lastIndexOf('\\'))}\\${newName}`;
	const reg = c.host.kernel.registry;
	if (!reg.hasKey(from)) return c.ret(ERROR_FILE_NOT_FOUND);
	if (from.toLowerCase() === to.toLowerCase()) return c.ret(0);
	if (reg.hasKey(to)) return c.ret(ERROR_ALREADY_EXISTS);
	const copy = (src: string, dst: string): void => {
		reg.createKey(dst);
		for (const v of reg.enumValues(src) ?? []) reg.setValue(dst, v.name, v.value);
		for (const k of reg.enumSubKeys(src) ?? []) copy(`${src}\\${k}`, `${dst}\\${k}`);
	};
	copy(from, to);
	reg.deleteKey(from);
	// open handles follow the key to its new name
	const lower = from.toLowerCase();
	for (const e of host.regHandles?.values() ?? []) {
		const kp = e.keyPath.toLowerCase();
		if (kp === lower || kp.startsWith(`${lower}\\`)) e.keyPath = to + e.keyPath.slice(from.length);
	}
	c.ret(0);
});

// DuplicateEncryptionInfoFile(SrcFileName, DstFileName, dwCreationDistribution,
// dwAttributes, lpSecurityAttributes): the volume has no EFS, as
// FileEncryptionStatus reports
def(ADV, 'DuplicateEncryptionInfoFile', 5, async (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	if (!(await c.exists(c.fullPath(c.argStr(0, true))))) return c.ret(ERROR_FILE_NOT_FOUND);
	c.ret(ERROR_NOT_SUPPORTED);
});

// GetSecurityInfoExW(hObject, ObjectType, SecurityInfo, lpProvider, lpProperty,
// ppAccessList, ppAuditList, lppOwner, lppGroup): the Windows NT access
// provider's view of the object's descriptor (owner Administrators, group
// SYSTEM, full access for SYSTEM, Administrators and the user) as ACTRL lists
const ALL_ACCESS_BY_TYPE: Record<number, number> = { 1: 0x001f_01ff, 2: 0x000f_01ff, 3: 0x000f_000c, 4: 0x000f_003f, 6: 0x001f_0fff };

// NT standard rights move to the provider-independent ACTRL_* bits; the
// object-specific low word keeps its meaning
const toActrl = (mask: number): number =>
	((mask & 0xffff) |
		(mask & 0x0001_0000 ? 0x0800_0000 : 0) |
		(mask & 0x0002_0000 ? 0x1000_0000 : 0) |
		(mask & 0x0004_0000 ? 0x2000_0000 : 0) |
		(mask & 0x0008_0000 ? 0x4000_0000 : 0) |
		(mask & 0x0010_0000 ? 0x8000_0000 : 0)) >>>
	0;

def(ADV, 'GetSecurityInfoExW', 9, async (c) => {
	const a = (i: number): number => c.arg(i);
	const [hObject, type, si] = [a(0), a(1), a(2)];
	if (hObject === 0) return c.ret(ERROR_INVALID_HANDLE);
	if ((si & 4 && a(5) === 0) || (si & 8 && a(6) === 0) || (si & 2 && a(8) === 0) || (si & 1 && a(7) === 0))
		return c.ret(ERROR_INVALID_PARAMETER);
	if (si & 8) return c.ret(1314); // ERROR_PRIVILEGE_NOT_HELD: SACLs need SeSecurityPrivilege
	const all = ALL_ACCESS_BY_TYPE[type];
	if (all === undefined) return c.ret(ERROR_INVALID_PARAMETER);
	const m = await machineNames(c);
	const userName = `${m.computer}\\${m.user}`;
	const put = (s: string): number => {
		const p = c.mem.heapAlloc((s.length + 1) * 2, true);
		c.mem.writeWString(p, s, s.length + 1);
		return p;
	};
	if (si & 1) c.mem.writeU32(a(7), put('BUILTIN\\Administrators'));
	if (si & 2) c.mem.writeU32(a(8), put('NT AUTHORITY\\SYSTEM'));
	if (si & 4) {
		// ACTRL_ACCESSW { cEntries, pPropertyAccessList } -> ACTRL_PROPERTY_ENTRYW
		// { lpProperty, pAccessEntryList, fListFlags } -> ACTRL_ACCESS_ENTRY_LISTW
		// { cEntries, pAccessList } -> ACTRL_ACCESS_ENTRYW[] { TRUSTEE_W (20 bytes),
		// fAccessFlags, Access, ProvSpecificAccess, Inheritance, lpInheritProperty }
		const trustees: Array<[string, number]> = [
			['NT AUTHORITY\\SYSTEM', 5],
			['BUILTIN\\Administrators', 4],
			[userName, 1],
		];
		const strBytes = trustees.reduce((s, [n]) => s + (n.length + 1) * 2, 0);
		const size = 8 + 12 + 8 + trustees.length * 40 + strBytes;
		const blk = c.mem.heapAlloc(size, true);
		const prop = blk + 8;
		const list = prop + 12;
		const entries = list + 8;
		let q = entries + trustees.length * 40;
		c.mem.writeU32(blk, 1);
		c.mem.writeU32(blk + 4, prop);
		c.mem.writeU32(prop + 4, list);
		c.mem.writeU32(list, trustees.length);
		c.mem.writeU32(list + 4, entries);
		const inherit = type === 1 || type === 4 ? 0x3 : 0; // SUB_CONTAINERS_AND_OBJECTS_INHERIT
		trustees.forEach(([name, ttype], i) => {
			const e = entries + i * 40;
			c.mem.writeU32(e + 8, 1); // TRUSTEE_IS_NAME
			c.mem.writeU32(e + 12, ttype === 1 ? 1 : ttype === 4 ? 6 : 5); // TRUSTEE_IS_USER / ALIAS / WELL_KNOWN_GROUP
			c.mem.writeU32(e + 16, q);
			c.mem.writeWString(q, name, name.length + 1);
			q += (name.length + 1) * 2;
			c.mem.writeU32(e + 20, 1); // ACTRL_ACCESS_ALLOWED
			c.mem.writeU32(e + 24, toActrl(all));
			c.mem.writeU32(e + 32, inherit);
		});
		c.mem.writeU32(a(5), blk);
	}
	if (a(6) !== 0) c.mem.writeU32(a(6), 0);
	c.ret(0);
});

// CommandLineFromMsiDescriptor(Descriptor, CommandLine, CommandLineLength): a
// Darwin descriptor names a product, a feature and a component, each GUID in
// the installer's 20-character base-85 form; the command line is the installed
// component's key path
const MSI_B85 = "!$%&'()*+,-.0123456789=?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{}~";
const ERROR_UNKNOWN_PRODUCT = 1605;
const ERROR_UNKNOWN_COMPONENT = 1607;

function decodeMsiGuid(s: string): Uint8Array | null {
	if (s.length < 20) return null;
	const out = new Uint8Array(16);
	for (let g = 0; g < 4; g++) {
		let v = 0;
		for (let i = 4; i >= 0; i--) {
			const d = MSI_B85.indexOf(s[g * 5 + i]);
			if (d < 0) return null;
			v = v * 85 + d;
		}
		if (v > 0xffff_ffff) return null;
		new DataView(out.buffer).setUint32(g * 4, v >>> 0, true);
	}
	return out;
}

// the installer's packed GUID: every hex group reversed (the last eight bytes pairwise)
function packedGuid(g: Uint8Array): string {
	const h = (b: number): string => b.toString(16).toUpperCase().padStart(2, '0');
	const dv = new DataView(g.buffer, g.byteOffset);
	const rev = (s: string): string => [...s].reverse().join('');
	let out = rev(dv.getUint32(0, true).toString(16).toUpperCase().padStart(8, '0'));
	out += rev(dv.getUint16(4, true).toString(16).toUpperCase().padStart(4, '0'));
	out += rev(dv.getUint16(6, true).toString(16).toUpperCase().padStart(4, '0'));
	for (let i = 8; i < 16; i++) out += rev(h(g[i]));
	return out;
}

def(ADV, 'CommandLineFromMsiDescriptor', 3, (c) => {
	const [pDesc, pOut, pLen] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pDesc === 0 || pLen === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const desc = c.str(pDesc, true);
	const product = decodeMsiGuid(desc);
	if (!product) return c.ret(ERROR_INVALID_PARAMETER);
	const rest = desc.slice(20);
	const gt = rest.indexOf('>');
	const lt = rest.indexOf('<');
	const reg = c.host.kernel.registry;
	const prod = packedGuid(product);
	const roots = ['HKLM\\SOFTWARE\\Classes\\Installer\\Products', 'HKCU\\Software\\Microsoft\\Installer\\Products'];
	if (!roots.some((r) => reg.hasKey(`${r}\\${prod}`))) return c.ret(ERROR_UNKNOWN_PRODUCT);
	const feature = gt >= 0 ? rest.slice(0, gt) : lt >= 0 ? rest.slice(0, lt) : rest;
	let comp: Uint8Array | null = null;
	if (gt >= 0) comp = decodeMsiGuid(rest.slice(gt + 1));
	else {
		// a feature with one component names none: it is the feature's only component
		const fc = reg.queryString(`HKLM\\SOFTWARE\\Classes\\Installer\\Features\\${prod}`, feature, '');
		comp = fc.length >= 20 ? decodeMsiGuid(fc) : null;
	}
	if (!comp) return c.ret(ERROR_UNKNOWN_COMPONENT);
	const cpk = packedGuid(comp);
	let path = '';
	for (const user of ['S-1-5-18', ...(reg.enumSubKeys('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\UserData') ?? [])]) {
		path = reg.queryString(`HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer\\UserData\\${user}\\Components\\${cpk}`, prod, '');
		if (path) break;
	}
	if (!path) return c.ret(ERROR_UNKNOWN_COMPONENT);
	const cap = c.mem.readU32(pLen);
	c.mem.writeU32(pLen, path.length);
	if (pOut === 0 || cap <= path.length) return c.ret(ERROR_MORE_DATA);
	c.putStr(pOut, path, cap, true);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// crypt32: a structure plus the data its pointers reach, laid out in one buffer
// (the two-call size protocol of CryptDecodeObject and CryptMsgGetParam)

class Layout {
	private bytes: number[] = [];
	private readonly ptrs: Array<[number, number]> = [];
	get size(): number {
		return this.bytes.length;
	}
	alloc(n: number, align = 4): number {
		while (this.bytes.length % align) this.bytes.push(0);
		const off = this.bytes.length;
		for (let i = 0; i < n; i++) this.bytes.push(0);
		return off;
	}
	u32(off: number, v: number): void {
		for (let i = 0; i < 4; i++) this.bytes[off + i] = (v >>> (8 * i)) & 0xff;
	}
	// a pointer at off to the layout offset target
	ptr(off: number, target: number): void {
		this.ptrs.push([off, target]);
	}
	data(b: Uint8Array | number[], align = 1): number {
		const off = this.alloc(b.length, align);
		for (let i = 0; i < b.length; i++) this.bytes[off + i] = b[i];
		return off;
	}
	cstr(s: string): number {
		return this.data([...[...s].map((ch) => ch.charCodeAt(0) & 0xff), 0]);
	}
	wstr(s: string): number {
		const off = this.alloc((s.length + 1) * 2, 2);
		for (let i = 0; i < s.length; i++) {
			this.bytes[off + i * 2] = s.charCodeAt(i) & 0xff;
			this.bytes[off + i * 2 + 1] = s.charCodeAt(i) >> 8;
		}
		return off;
	}
	// a { cbData, pbData } blob at off
	blob(off: number, b: Uint8Array): void {
		this.u32(off, b.length);
		if (b.length) this.ptr(off + 4, this.data(b));
	}
	write(c: CoverageCall, base: number): void {
		const out = new Uint8Array(this.bytes);
		const dv = new DataView(out.buffer);
		for (const [off, t] of this.ptrs) dv.setUint32(off, (base + t) >>> 0, true);
		c.mem.writeBytes(base, out);
	}
}

// the caller's buffer, or the size it needs: TRUE with the size when pv is NULL,
// ERROR_MORE_DATA when it is too small
function retLayout(c: CoverageCall, lay: Layout, pv: number, pcb: number): void {
	const cap = c.mem.readU32(pcb);
	c.mem.writeU32(pcb, lay.size);
	if (pv === 0) return c.ok();
	if (cap < lay.size) return c.fail(ERROR_MORE_DATA);
	lay.write(c, pv);
	c.ok();
}

// ---------------------------------------------------------------------------
// X.500 names

interface RdnAttr {
	oid: string;
	tag: number;
	value: Uint8Array;
}

function parseName(b: Uint8Array): RdnAttr[][] {
	const seq = derExpect(b, derAt(b, 0), 0x30);
	return derKids(b, seq).map((set) => {
		derExpect(b, set, 0x31);
		return derKids(b, set).map((atv) => {
			const [oid, val] = derKids(b, derExpect(b, atv, 0x30));
			const v = val ?? derAt(b, oid.end);
			return { oid: derOid(b, derExpect(b, oid, 0x06)), tag: v.tag, value: derBytes(b, v) };
		});
	});
}

// CERT_RDN_* value types by DER tag
const RDN_TYPE: Record<number, number> = { 0x12: 3, 0x13: 4, 0x14: 5, 0x15: 6, 0x16: 7, 0x1a: 9, 0x1b: 10, 0x1c: 11, 0x1e: 12, 0x0c: 13, 0x04: 2 };

function rdnText(a: RdnAttr): string | null {
	const v = a.value;
	switch (a.tag) {
		case 0x0c:
			return new TextDecoder().decode(v);
		case 0x1e: {
			let s = '';
			for (let i = 0; i + 1 < v.length; i += 2) s += String.fromCharCode((v[i] << 8) | v[i + 1]);
			return s;
		}
		case 0x1c: {
			let s = '';
			for (let i = 0; i + 3 < v.length; i += 4) s += String.fromCodePoint(((v[i] << 24) | (v[i + 1] << 16) | (v[i + 2] << 8) | v[i + 3]) >>> 0);
			return s;
		}
		case 0x12:
		case 0x13:
		case 0x14:
		case 0x15:
		case 0x16:
		case 0x1a:
		case 0x1b:
			return String.fromCharCode(...v);
		default:
			return null;
	}
}

const X500_KEYS: Record<string, string> = {
	'2.5.4.3': 'CN',
	'2.5.4.4': 'SN',
	'2.5.4.5': 'SERIALNUMBER',
	'2.5.4.6': 'C',
	'2.5.4.7': 'L',
	'2.5.4.8': 'S',
	'2.5.4.9': 'STREET',
	'2.5.4.10': 'O',
	'2.5.4.11': 'OU',
	'2.5.4.12': 'T',
	'2.5.4.13': 'Description',
	'2.5.4.17': 'PostalCode',
	'2.5.4.20': 'Phone',
	'2.5.4.24': 'X21Address',
	'2.5.4.42': 'G',
	'2.5.4.43': 'I',
	'2.5.4.46': 'dnQualifier',
	'1.2.840.113549.1.9.1': 'E',
	'0.9.2342.19200300.100.1.25': 'DC',
	'0.9.2342.19200300.100.1.1': 'UID',
};

const CERT_SIMPLE_NAME_STR = 1;
const CERT_OID_NAME_STR = 2;
const CERT_X500_NAME_STR = 3;

export function nameToStr(b: Uint8Array, strType: number): string {
	const rdns = parseName(b);
	const kind = strType & 0xffff;
	const sep = strType & 0x4000_0000 ? '; ' : strType & 0x0800_0000 ? '\r\n' : ', ';
	const plus = strType & 0x2000_0000 ? ' ' : ' + ';
	const noQuote = (strType & 0x1000_0000) !== 0;
	const ordered = strType & 0x0200_0000 ? rdns.slice().reverse() : rdns;
	const fmtValue = (a: RdnAttr): string => {
		const t = rdnText(a);
		if (t === null) return `#${[...a.value].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
		if (noQuote || kind === CERT_SIMPLE_NAME_STR) return t;
		if (t === '' || /[,+="\n<>#;]/.test(t) || /^\s|\s$/.test(t)) return `"${t.replace(/"/g, '""')}"`;
		return t;
	};
	return ordered
		.map((rdn) =>
			rdn
				.map((a) => {
					const v = fmtValue(a);
					if (kind === CERT_SIMPLE_NAME_STR) return v;
					if (kind === CERT_OID_NAME_STR) return `${a.oid}=${v}`;
					return `${X500_KEYS[a.oid] ?? `OID.${a.oid}`}=${v}`;
				})
				.join(plus)
		)
		.join(sep);
}

// CertNameToStrA/W(dwCertEncodingType, pName, dwStrType, psz, csz): the count
// of characters with the NUL, written or needed
def(C32, ['CertNameToStrA', 'CertNameToStrW'], 5, (c) => {
	const [, pName, strType, psz, csz] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	let text = '';
	if (pName !== 0) {
		const cb = c.mem.readU32(pName);
		const pb = c.mem.readU32(pName + 4);
		try {
			if (cb > 0) text = nameToStr(new Uint8Array(c.mem.readBytes(pb, cb)), strType);
		} catch {
			text = '';
		}
	}
	if (psz === 0 || csz === 0) return c.ret(text.length + 1);
	c.putStr(psz, text, csz);
	c.ret(Math.min(text.length, csz - 1) + 1);
});

// ---------------------------------------------------------------------------
// certificates

export interface CertParts {
	tbs: Uint8Array;
	serial: Uint8Array; // big-endian content
	sigAlg: string;
	sigAlgParams: Uint8Array;
	issuer: Uint8Array; // the whole Name encoding
	subject: Uint8Array;
	notBefore: number;
	notAfter: number;
	spki: Uint8Array; // the whole SubjectPublicKeyInfo
	spkiAlg: string;
	spkiParams: Uint8Array;
	pubKey: Uint8Array;
	pubKeyUnused: number;
	signature: Uint8Array;
	extensions: Array<{ oid: string; critical: boolean; value: Uint8Array }>;
	version: number;
}

function derTime(b: Uint8Array, n: Der): number {
	const s = String.fromCharCode(...derBytes(b, n));
	const m = n.tag === 0x17 ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/.exec(s) : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?/.exec(s);
	if (!m) throw new DerError(CRYPT_E_ASN1_CORRUPT);
	let y = +m[1];
	if (n.tag === 0x17) y += y < 50 ? 2000 : 1900;
	return Date.UTC(y, +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
}

function algId(b: Uint8Array, n: Der): [string, Uint8Array] {
	const [oid, params] = derKids(b, derExpect(b, n, 0x30));
	return [derOid(b, derExpect(b, oid, 0x06)), params ? derWhole(b, params) : new Uint8Array(0)];
}

export function parseCert(b: Uint8Array): CertParts {
	const cert = derExpect(b, derAt(b, 0), 0x30);
	const [tbsN, sigAlgN, sigN] = derKids(b, cert);
	const tbsKids = derKids(b, derExpect(b, tbsN, 0x30));
	let i = 0;
	let version = 0;
	if (tbsKids[0]?.tag === 0xa0) {
		version = derBytes(b, derKids(b, tbsKids[0])[0])[0] ?? 0;
		i = 1;
	}
	const serial = derBytes(b, derExpect(b, tbsKids[i], 0x02));
	const [sigAlg, sigAlgParams] = algId(b, tbsKids[i + 1]);
	const issuer = derWhole(b, derExpect(b, tbsKids[i + 2], 0x30));
	const [nb, na] = derKids(b, derExpect(b, tbsKids[i + 3], 0x30));
	const subject = derWhole(b, derExpect(b, tbsKids[i + 4], 0x30));
	const spkiN = derExpect(b, tbsKids[i + 5], 0x30);
	const [spkiAlgN, keyN] = derKids(b, spkiN);
	const [spkiAlg, spkiParams] = algId(b, spkiAlgN);
	const key = derBytes(b, derExpect(b, keyN, 0x03));
	const extensions: CertParts['extensions'] = [];
	for (const k of tbsKids.slice(i + 6)) {
		if (k.tag !== 0xa3) continue;
		for (const e of derKids(b, derExpect(b, derKids(b, k)[0], 0x30))) {
			const parts = derKids(b, e);
			const critical = parts.length === 3 && parts[1].tag === 0x01 && b[parts[1].start] !== 0;
			const val = parts[parts.length - 1];
			extensions.push({ oid: derOid(b, parts[0]), critical, value: derBytes(b, derExpect(b, val, 0x04)) });
		}
	}
	const sig = derBytes(b, derExpect(b, sigN, 0x03));
	void sigAlgN;
	return {
		tbs: derWhole(b, tbsN),
		serial,
		sigAlg,
		sigAlgParams,
		issuer,
		subject,
		notBefore: derTime(b, nb),
		notAfter: derTime(b, na),
		spki: derWhole(b, spkiN),
		spkiAlg,
		spkiParams,
		pubKey: key.subarray(1),
		pubKeyUnused: key[0] ?? 0,
		signature: sig.subarray(1),
		extensions,
		version,
	};
}

// the subject's signature checked with the issuer's RSA key
function certSignedBy(subject: CertParts, issuer: CertParts): boolean {
	const hashOid = SIG_HASH[subject.sigAlg];
	if (!hashOid) return false;
	const digest = hashWith(hashOid, subject.tbs);
	if (!digest) return false;
	try {
		return rsaVerify(rsaFromDer(issuer.pubKey), subject.signature, digest, hashOid);
	} catch {
		return false;
	}
}

// the certificate stores and contexts kept by the crypt32 handlers
interface CertCtx {
	addr: number;
	encodedAddr: number;
	encodedLen: number;
	certInfoAddr: number;
	refCount: number;
}
interface CertsView {
	certStores: Map<number, { certs: CertCtx[] }>;
	certContexts: Map<number, CertCtx>;
	createCertContextInternal(mem: unknown, enc: number, bytes: Uint8Array, store: number, subject?: string, issuer?: string): CertCtx;
	freeCertContextInternal(mem: unknown, addr: number): void;
	openCertStoreInternal(mem: unknown, name: string): number;
}
const certsOf = (c: CoverageCall): CertsView => (c.host as unknown as { modernDlls: CertsView }).modernDlls;

// CERT_CONTEXT { dwCertEncodingType, pbCertEncoded, cbCertEncoded, pCertInfo, hCertStore }
function certBytes(c: CoverageCall, ctx: number): Uint8Array | null {
	if (ctx === 0) return null;
	const pb = c.mem.readU32(ctx + 4);
	const cb = c.mem.readU32(ctx + 8);
	if (pb === 0 || cb === 0 || cb > 0x10_0000) return null;
	return new Uint8Array(c.mem.readBytes(pb, cb));
}

function certPartsOf(c: CoverageCall, ctx: number): CertParts | null {
	const b = certBytes(c, ctx);
	if (!b) return null;
	try {
		return parseCert(b);
	} catch {
		return null;
	}
}

const writeFt = (c: CoverageCall, p: number, ms: number): void => c.writeFileTime(p, ms);

// fills the context's CERT_INFO (112 bytes) from the encoding: dwVersion,
// SerialNumber (little-endian), SignatureAlgorithm, Issuer, NotBefore,
// NotAfter, Subject, SubjectPublicKeyInfo, then the extensions
function fillCertInfo(c: CoverageCall, ctx: CertCtx, p: CertParts): void {
	const info = ctx.certInfoAddr;
	const lay = new Layout();
	const serialLe = Uint8Array.from(p.serial).reverse();
	const sOff = lay.data(serialLe);
	const sigOid = lay.cstr(p.sigAlg);
	const sigPar = lay.data(p.sigAlgParams);
	const iss = lay.data(p.issuer);
	const sub = lay.data(p.subject);
	const kOid = lay.cstr(p.spkiAlg);
	const kPar = lay.data(p.spkiParams);
	const key = lay.data(p.pubKey);
	const ext = lay.alloc(p.extensions.length * 20);
	const extData = p.extensions.map((e) => [lay.cstr(e.oid), lay.data(e.value)]);
	p.extensions.forEach((e, i) => {
		const o = ext + i * 20;
		lay.ptr(o, extData[i][0]);
		lay.u32(o + 4, e.critical ? 1 : 0);
		lay.u32(o + 8, e.value.length);
		lay.ptr(o + 12, extData[i][1]);
	});
	const base = c.mem.heapAlloc(Math.max(4, lay.size), true);
	lay.write(c, base);
	const m = c.mem;
	m.writeU32(info, p.version);
	m.writeU32(info + 4, serialLe.length);
	m.writeU32(info + 8, base + sOff);
	m.writeU32(info + 12, base + sigOid);
	m.writeU32(info + 16, p.sigAlgParams.length);
	m.writeU32(info + 20, base + sigPar);
	m.writeU32(info + 24, p.issuer.length);
	m.writeU32(info + 28, base + iss);
	writeFt(c, info + 32, p.notBefore);
	writeFt(c, info + 40, p.notAfter);
	m.writeU32(info + 48, p.subject.length);
	m.writeU32(info + 52, base + sub);
	m.writeU32(info + 56, base + kOid);
	m.writeU32(info + 60, p.spkiParams.length);
	m.writeU32(info + 64, base + kPar);
	m.writeU32(info + 68, p.pubKey.length);
	m.writeU32(info + 72, base + key);
	m.writeU32(info + 76, p.pubKeyUnused);
	m.writeU32(info + 104, p.extensions.length);
	m.writeU32(info + 108, p.extensions.length ? base + ext : 0);
}

// a new context for an encoded certificate, with its CERT_INFO filled
function newCertContext(c: CoverageCall, bytes: Uint8Array, store: number): number {
	const certs = certsOf(c);
	const ctx = certs.createCertContextInternal(c.mem, 1, bytes, store);
	try {
		const p = parseCert(bytes);
		fillCertInfo(c, ctx, p);
	} catch {
		// an unparsable certificate keeps the zeroed CERT_INFO
	}
	return ctx.addr;
}

const CERT_STORE_SIGNATURE_FLAG = 0x1;
const CERT_STORE_TIME_VALIDITY_FLAG = 0x2;
const CERT_STORE_REVOCATION_FLAG = 0x4;
const CERT_STORE_NO_CRL_FLAG = 0x10000;
const CERT_STORE_NO_ISSUER_FLAG = 0x20000;
const CRYPT_E_NOT_FOUND = 0x8009_2004;
const CRYPT_E_SELF_SIGNED = 0x8009_2007;
const E_INVALIDARG = 0x8007_0057;

// the checks dwFlags asks for, each flag cleared when its check passes
function verifyFlags(subject: CertParts, issuer: CertParts | null, flags: number): number {
	let f = flags;
	if (f & CERT_STORE_SIGNATURE_FLAG) {
		if (!issuer) f |= CERT_STORE_NO_ISSUER_FLAG;
		else if (certSignedBy(subject, issuer)) f &= ~CERT_STORE_SIGNATURE_FLAG;
	}
	if (f & CERT_STORE_TIME_VALIDITY_FLAG) {
		const now = Date.now();
		if (now >= subject.notBefore && now <= subject.notAfter) f &= ~CERT_STORE_TIME_VALIDITY_FLAG;
	}
	// no CRL is published for any issuer: revocation stays unchecked
	if (f & CERT_STORE_REVOCATION_FLAG) f |= CERT_STORE_NO_CRL_FLAG;
	return f >>> 0;
}

// CertGetIssuerCertificateFromStore(hCertStore, pSubjectContext, pPrevIssuerContext, pdwFlags)
def(C32, 'CertGetIssuerCertificateFromStore', 4, (c) => {
	const [hStore, pSubj, pPrev, pFlags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const certs = certsOf(c);
	if (pPrev !== 0) certs.freeCertContextInternal(c.mem, pPrev);
	const flags = pFlags !== 0 ? c.mem.readU32(pFlags) : 0;
	if (flags & ~(CERT_STORE_SIGNATURE_FLAG | CERT_STORE_TIME_VALIDITY_FLAG | CERT_STORE_REVOCATION_FLAG))
		return c.fail(E_INVALIDARG);
	const subject = certPartsOf(c, pSubj);
	if (!subject) return c.fail(E_INVALIDARG);
	if (bytesEqual(subject.issuer, subject.subject)) return c.fail(CRYPT_E_SELF_SIGNED);
	const store = certs.certStores.get(hStore);
	if (!store) return c.fail(ERROR_INVALID_HANDLE);
	let start = 0;
	if (pPrev !== 0) start = store.certs.findIndex((x) => x.addr === pPrev) + 1;
	for (let i = Math.max(0, start); i < store.certs.length; i++) {
		const cand = store.certs[i];
		const p = certPartsOf(c, cand.addr);
		if (!p || !bytesEqual(p.subject, subject.issuer)) continue;
		cand.refCount++;
		if (pFlags !== 0) c.mem.writeU32(pFlags, verifyFlags(subject, p, flags));
		return c.ret(cand.addr);
	}
	c.fail(CRYPT_E_NOT_FOUND);
});

// CertGetSubjectCertificateFromStore(hCertStore, dwCertEncodingType, pCertId):
// the certificate with CERT_INFO.Issuer and CERT_INFO.SerialNumber (little-endian)
def(C32, 'CertGetSubjectCertificateFromStore', 3, (c) => {
	const [hStore, , pId] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pId === 0) return c.fail(E_INVALIDARG);
	const store = certsOf(c).certStores.get(hStore);
	if (!store) return c.fail(ERROR_INVALID_HANDLE);
	const blob = (o: number): Uint8Array => {
		const cb = c.mem.readU32(pId + o);
		return cb ? new Uint8Array(c.mem.readBytes(c.mem.readU32(pId + o + 4), cb)) : new Uint8Array(0);
	};
	const serialLe = blob(4);
	const issuer = blob(24);
	const trim = (s: Uint8Array): Uint8Array => {
		let e = s.length;
		while (e > 1 && s[e - 1] === 0) e--;
		return s.subarray(0, e);
	};
	for (const cand of store.certs) {
		const p = certPartsOf(c, cand.addr);
		if (!p || !bytesEqual(p.issuer, issuer)) continue;
		if (!bytesEqual(trim(Uint8Array.from(p.serial).reverse()), trim(serialLe))) continue;
		cand.refCount++;
		return c.ret(cand.addr);
	}
	c.fail(CRYPT_E_NOT_FOUND);
});

// CertVerifySubjectCertificateContext(pSubject, pIssuer, pdwFlags)
def(C32, 'CertVerifySubjectCertificateContext', 3, (c) => {
	const [pSubj, pIss, pFlags] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pFlags === 0) return c.fail(E_INVALIDARG);
	const flags = c.mem.readU32(pFlags);
	if (flags & ~(CERT_STORE_SIGNATURE_FLAG | CERT_STORE_TIME_VALIDITY_FLAG | CERT_STORE_REVOCATION_FLAG))
		return c.fail(E_INVALIDARG);
	const subject = certPartsOf(c, pSubj);
	if (!subject) return c.fail(E_INVALIDARG);
	if (flags & (CERT_STORE_SIGNATURE_FLAG | CERT_STORE_REVOCATION_FLAG) && pIss === 0) return c.fail(E_INVALIDARG);
	const issuer = pIss !== 0 ? certPartsOf(c, pIss) : null;
	if (pIss !== 0 && !issuer) return c.fail(E_INVALIDARG);
	c.mem.writeU32(pFlags, verifyFlags(subject, issuer, flags) & ~CERT_STORE_NO_ISSUER_FLAG);
	c.ok();
});

// CTL_CONTEXT { dwMsgAndCertEncodingType, pbCtlEncoded, cbCtlEncoded,
// pCtlInfo, hCertStore, hCryptMsg, pbCtlContent, cbCtlContent }: freeing
// always succeeds; the hash properties are computed from the encoding
def(C32, 'CertFreeCTLContext', 1, (c) => c.ok());

def(C32, 'CertGetCTLContextProperty', 4, (c) => {
	const [ctx, prop, pv, pcb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ctx === 0 || pcb === 0) return c.fail(E_INVALIDARG);
	let value: Uint8Array | null = null;
	const enc = (): Uint8Array => new Uint8Array(c.mem.readBytes(c.mem.readU32(ctx + 4), c.mem.readU32(ctx + 8)));
	if (prop === 3) value = hashWith('1.3.14.3.2.26', enc()); // CERT_SHA1_HASH_PROP_ID
	else if (prop === 4) value = hashWith('1.2.840.113549.2.5', enc()); // CERT_MD5_HASH_PROP_ID
	else if (prop === 14) value = new Uint8Array(4); // CERT_ACCESS_STATE_PROP_ID: in no store, nothing to persist
	if (!value) return c.fail(CRYPT_E_NOT_FOUND);
	const lay = new Layout();
	lay.data(value);
	retLayout(c, lay, pv, pcb);
});

// ---------------------------------------------------------------------------
// CryptDecodeObject(dwCertEncodingType, lpszStructType, pbEncoded, cbEncoded,
// dwFlags, pvStructInfo, pcbStructInfo)

const X509_NAME = 7;
const X509_PUBLIC_KEY_INFO = 8;
const X509_ALTERNATE_NAME = 12;
const X509_KEY_USAGE = 14;
const X509_BASIC_CONSTRAINTS2 = 15;
const RSA_CSP_PUBLICKEYBLOB = 19;
const X509_OCTET_STRING = 25;
const X509_BITS = 26;
const X509_INTEGER = 27;
const X509_MULTI_BYTE_INTEGER = 28;
const X509_ENHANCED_KEY_USAGE = 36;

const OID_STRUCTS: Record<string, number> = {
	'2.5.29.37': X509_ENHANCED_KEY_USAGE,
	'2.5.29.19': X509_BASIC_CONSTRAINTS2,
	'2.5.29.17': X509_ALTERNATE_NAME,
	'2.5.29.18': X509_ALTERNATE_NAME,
	'2.5.29.7': X509_ALTERNATE_NAME,
	'2.5.29.8': X509_ALTERNATE_NAME,
	'2.5.29.15': X509_KEY_USAGE,
	'2.5.29.14': X509_OCTET_STRING,
	'1.2.840.113549.1.9.4': X509_OCTET_STRING,
};

// CERT_NAME_INFO { cRDN, rgRDN } -> CERT_RDN { cRDNAttr, rgRDNAttr } ->
// CERT_RDN_ATTR { pszObjId, dwValueType, Value { cbData, pbData } }
function layoutName(lay: Layout, b: Uint8Array, at: number): void {
	const rdns = parseName(b);
	lay.u32(at, rdns.length);
	if (!rdns.length) return;
	const arr = lay.alloc(rdns.length * 8);
	lay.ptr(at + 4, arr);
	rdns.forEach((rdn, i) => {
		const attrs = lay.alloc(rdn.length * 16);
		lay.u32(arr + i * 8, rdn.length);
		lay.ptr(arr + i * 8 + 4, attrs);
		rdn.forEach((a, k) => {
			const o = attrs + k * 16;
			lay.ptr(o, lay.cstr(a.oid));
			lay.u32(o + 4, RDN_TYPE[a.tag] ?? 1);
			const v = RDN_TYPE[a.tag] !== undefined ? a.value : derEncode(a.tag, a.value);
			lay.blob(o + 8, v);
		});
	});
}

function decodeStruct(type: number, b: Uint8Array): Layout {
	const lay = new Layout();
	const top = derAt(b, 0);
	if (top.end !== b.length) throw new DerError(CRYPT_E_ASN1_CORRUPT);
	switch (type) {
		case X509_NAME: {
			layoutName(lay, b, lay.alloc(8));
			return lay;
		}
		case X509_PUBLIC_KEY_INFO: {
			const [algN, keyN] = derKids(b, derExpect(b, top, 0x30));
			const [oid, params] = algId(b, algN);
			const key = derBytes(b, derExpect(b, keyN, 0x03));
			const s = lay.alloc(24);
			lay.ptr(s, lay.cstr(oid));
			lay.blob(s + 4, params);
			lay.blob(s + 12, key.subarray(1));
			lay.u32(s + 20, key[0] ?? 0);
			return lay;
		}
		case RSA_CSP_PUBLICKEYBLOB: {
			lay.data(rsaToBlob(rsaFromDer(b)));
			return lay;
		}
		case X509_INTEGER: {
			let v = derBytes(b, derExpect(b, top, 0x02));
			if (v.length === 0) throw new DerError(CRYPT_E_ASN1_CORRUPT);
			while (v.length > 1 && (v[0] === 0 || v[0] === 0xff) && (v[1] & 0x80) === (v[0] & 0x80)) v = v.subarray(1);
			if (v.length > 4) throw new DerError(CRYPT_E_ASN1_LARGE);
			let x = v[0] & 0x80 ? -1 : 0;
			for (const byte of v) x = (x << 8) | byte;
			const s = lay.alloc(4);
			lay.u32(s, x >>> 0);
			return lay;
		}
		case X509_MULTI_BYTE_INTEGER: {
			const v = derBytes(b, derExpect(b, top, 0x02));
			lay.blob(lay.alloc(8), Uint8Array.from(v).reverse());
			return lay;
		}
		case X509_OCTET_STRING: {
			lay.blob(lay.alloc(8), derBytes(b, derExpect(b, top, 0x04)));
			return lay;
		}
		case X509_KEY_USAGE:
		case X509_BITS: {
			const v = derBytes(b, derExpect(b, top, 0x03));
			const s = lay.alloc(12);
			lay.blob(s, v.subarray(1));
			lay.u32(s + 8, v[0] ?? 0);
			return lay;
		}
		case X509_ENHANCED_KEY_USAGE: {
			const oids = derKids(b, derExpect(b, top, 0x30)).map((k) => derOid(b, derExpect(b, k, 0x06)));
			const s = lay.alloc(8);
			lay.u32(s, oids.length);
			if (oids.length) {
				const arr = lay.alloc(oids.length * 4);
				lay.ptr(s + 4, arr);
				oids.forEach((o, i) => lay.ptr(arr + i * 4, lay.cstr(o)));
			}
			return lay;
		}
		case X509_BASIC_CONSTRAINTS2: {
			let ca = 0;
			let hasLen = 0;
			let len = 0;
			for (const k of derKids(b, derExpect(b, top, 0x30))) {
				if (k.tag === 0x01) ca = b[k.start] ? 1 : 0;
				else if (k.tag === 0x02) {
					hasLen = 1;
					for (const byte of derBytes(b, k)) len = len * 256 + byte;
				}
			}
			const s = lay.alloc(12);
			lay.u32(s, ca);
			lay.u32(s + 4, hasLen);
			lay.u32(s + 8, len);
			return lay;
		}
		case X509_ALTERNATE_NAME: {
			// CERT_ALT_NAME_INFO { cAltEntry, rgAltEntry } -> CERT_ALT_NAME_ENTRY { dwAltNameChoice, union }
			const entries = derKids(b, derExpect(b, top, 0x30));
			const s = lay.alloc(8);
			lay.u32(s, entries.length);
			if (!entries.length) return lay;
			const arr = lay.alloc(entries.length * 12);
			lay.ptr(s + 4, arr);
			entries.forEach((e, i) => {
				const o = arr + i * 12;
				const choice = (e.tag & 0x1f) + 1;
				lay.u32(o, choice);
				const v = derBytes(b, e);
				if (choice === 2 || choice === 3 || choice === 7) lay.ptr(o + 4, lay.wstr(String.fromCharCode(...v)));
				else if (choice === 5) lay.blob(o + 4, derWhole(b, derKids(b, e)[0]));
				else if (choice === 8) lay.blob(o + 4, v);
				else if (choice === 9) lay.ptr(o + 4, lay.cstr(derOid(b, { tag: 6, start: e.start, end: e.end, hdr: e.hdr })));
				else if (choice === 1) {
					// CERT_OTHER_NAME { pszObjId, Value }
					const [oid, val] = derKids(b, e);
					const on = lay.alloc(12);
					lay.ptr(on, lay.cstr(derOid(b, oid)));
					lay.blob(on + 4, val ? derWhole(b, derKids(b, val)[0] ?? val) : new Uint8Array(0));
					lay.ptr(o + 4, on);
				} else throw new DerError(CRYPT_E_ASN1_BADTAG); // x400Address and ediPartyName
			});
			return lay;
		}
		default:
			throw new DerError(ERROR_FILE_NOT_FOUND);
	}
}

def(C32, 'CryptDecodeObject', 7, (c) => {
	const [enc, pType, pb, cb, , pv, pcb] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (pcb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if ((enc & 0xffff) !== 1) return c.fail(ERROR_FILE_NOT_FOUND);
	const type = pType <= 0xffff ? pType : (OID_STRUCTS[c.str(pType, false)] ?? -1);
	if (type < 0) return c.fail(ERROR_FILE_NOT_FOUND);
	if (pb === 0 || cb === 0) return c.fail(CRYPT_E_ASN1_EOD);
	try {
		retLayout(c, decodeStruct(type, new Uint8Array(c.mem.readBytes(pb, cb))), pv, pcb);
	} catch (e) {
		c.fail(e instanceof DerError ? e.code : CRYPT_E_ASN1_CORRUPT);
	}
});

// CryptImportPublicKeyInfo(hCryptProv, dwCertEncodingType, pInfo, phKey):
// CERT_PUBLIC_KEY_INFO { Algorithm { pszObjId, Parameters }, PublicKey
// { cbData, pbData, cUnusedBits } } holding an RSA key, imported as a PUBLICKEYBLOB
const NTE_BAD_ALGID = 0x8009_0008;
def(C32, 'CryptImportPublicKeyInfo', 4, async (c) => {
	const [hProv, , pInfo, phKey] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pInfo === 0 || phKey === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const oid = c.str(c.mem.readU32(pInfo), false);
	if (oid !== '1.2.840.113549.1.1.1' && oid !== '1.2.840.113549.1.1.5') return c.fail(NTE_BAD_ALGID);
	const cb = c.mem.readU32(pInfo + 12);
	if (cb === 0) return c.fail(CRYPT_E_ASN1_EOD);
	let blob: Uint8Array;
	try {
		blob = rsaToBlob(rsaFromDer(new Uint8Array(c.mem.readBytes(c.mem.readU32(pInfo + 16), cb))));
	} catch (e) {
		return c.fail(e instanceof DerError ? e.code : CRYPT_E_ASN1_CORRUPT);
	}
	const p = c.scratch(blob.length);
	c.mem.writeBytes(p, blob);
	const r = await c.callHle(ADV, 'CryptImportKey', [hProv, p, blob.length, 0, 0, phKey]);
	free(c, p);
	c.ret(r);
});

// ---------------------------------------------------------------------------
// PKCS #7: ContentInfo { contentType, [0] content } with data or SignedData
// { version, digestAlgorithms, contentInfo, [0] certificates, [1] crls, signerInfos }

interface Signer {
	issuer: Uint8Array;
	serial: Uint8Array;
	version: number;
	hashOid: string;
	hashParams: Uint8Array;
	encOid: string;
	encParams: Uint8Array;
	encrypted: Uint8Array;
	auth: Uint8Array | null; // the [0] attributes, whole
	unauth: Uint8Array | null;
}
interface Pkcs7 {
	type: number; // CMSG_DATA 1, CMSG_SIGNED 2
	innerType: string;
	content: Uint8Array;
	certs: Uint8Array[];
	crls: number;
	signers: Signer[];
}

const OID_DATA = '1.2.840.113549.1.7.1';
const OID_SIGNED = '1.2.840.113549.1.7.2';
const CRYPT_E_UNEXPECTED_MSG_TYPE = 0x8009_200a;
const CRYPT_E_NO_SIGNER = 0x8009_200e;
const CRYPT_E_INVALID_MSG_TYPE = 0x8009_1004;
const CRYPT_E_INVALID_INDEX = 0x8009_1008;
const CRYPT_E_STREAM_MSG_NOT_READY = 0x8009_1010;
const CRYPT_E_HASH_VALUE = 0x8009_1007;

// an OCTET STRING's content, joining the pieces of a constructed one
function octets(b: Uint8Array, n: Der): Uint8Array {
	if (n.tag === 0x04) return derBytes(b, n);
	if (n.tag !== 0x24) return derWhole(b, n);
	const parts = derKids(b, n).map((k) => octets(b, k));
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

export function parsePkcs7(b: Uint8Array): Pkcs7 {
	const [oidN, wrap] = derKids(b, derExpect(b, derAt(b, 0), 0x30));
	const type = derOid(b, derExpect(b, oidN, 0x06));
	if (type === OID_DATA) {
		const inner = wrap ? derKids(b, derExpect(b, wrap, 0xa0))[0] : undefined;
		return { type: 1, innerType: OID_DATA, content: inner ? octets(b, inner) : new Uint8Array(0), certs: [], crls: 0, signers: [] };
	}
	if (type !== OID_SIGNED) throw new DerError(CRYPT_E_INVALID_MSG_TYPE);
	const sd = derKids(b, derExpect(b, derKids(b, derExpect(b, wrap, 0xa0))[0], 0x30));
	const [, , ci, ...rest] = sd;
	const [innerOid, innerWrap] = derKids(b, derExpect(b, ci, 0x30));
	const innerType = derOid(b, innerOid);
	let content = new Uint8Array(0);
	if (innerWrap) {
		const k = derKids(b, derExpect(b, innerWrap, 0xa0))[0];
		if (k) content = new Uint8Array(innerType === OID_DATA ? octets(b, k) : derWhole(b, k));
	}
	const certs: Uint8Array[] = [];
	let crls = 0;
	let signerSet: Der | undefined;
	for (const k of rest) {
		if (k.tag === 0xa0) for (const cert of derKids(b, k)) certs.push(new Uint8Array(derWhole(b, cert)));
		else if (k.tag === 0xa1) crls = derKids(b, k).length;
		else if (k.tag === 0x31) signerSet = k;
	}
	const signers = (signerSet ? derKids(b, signerSet) : []).map((si) => {
		const f = derKids(b, derExpect(b, si, 0x30));
		const [isn, ...more] = f.slice(1);
		const [iss, ser] = derKids(b, derExpect(b, isn, 0x30));
		let i = 0;
		const [hashOid, hashParams] = algId(b, more[i++]);
		let auth: Uint8Array | null = null;
		if (more[i]?.tag === 0xa0) auth = new Uint8Array(derWhole(b, more[i++]));
		const [encOid, encParams] = algId(b, more[i++]);
		const encrypted = new Uint8Array(derBytes(b, derExpect(b, more[i++], 0x04)));
		const unauth = more[i]?.tag === 0xa1 ? new Uint8Array(derWhole(b, more[i])) : null;
		return {
			issuer: new Uint8Array(derWhole(b, iss)),
			serial: new Uint8Array(derBytes(b, ser)),
			version: derBytes(b, f[0])[0] ?? 1,
			hashOid,
			hashParams: new Uint8Array(hashParams),
			encOid,
			encParams: new Uint8Array(encParams),
			encrypted,
			auth,
			unauth,
		};
	});
	return { type: 2, innerType, content: new Uint8Array(content), certs, crls, signers };
}

// the attribute list as signed: the [0] tag replaced by SET OF
function authAttrs(s: Signer): Array<{ oid: string; values: Uint8Array[] }> {
	if (!s.auth) return [];
	const b = s.auth;
	return derKids(b, derAt(b, 0)).map((a) => {
		const [oid, set] = derKids(b, a);
		return { oid: derOid(b, oid), values: derKids(b, set).map((v) => new Uint8Array(derWhole(b, v))) };
	});
}

function verifySigner(msg: Pkcs7, s: Signer, cert: CertParts): number {
	const digest = hashWith(s.hashOid, msg.content);
	if (!digest) return NTE_BAD_ALGID;
	let signed = digest;
	if (s.auth) {
		const md = authAttrs(s).find((a) => a.oid === '1.2.840.113549.1.9.4');
		const v = md?.values[0];
		if (!v) return CRYPT_E_HASH_VALUE;
		const mdb = derBytes(v, derAt(v, 0));
		if (!bytesEqual(mdb, digest)) return CRYPT_E_HASH_VALUE;
		const set = Uint8Array.from(s.auth);
		set[0] = 0x31;
		const d2 = hashWith(s.hashOid, set);
		if (!d2) return NTE_BAD_ALGID;
		signed = d2;
	}
	try {
		return rsaVerify(rsaFromDer(cert.pubKey), s.encrypted, signed, s.hashOid) ? 0 : NTE_BAD_SIGNATURE;
	} catch {
		return NTE_BAD_KEY;
	}
}

// CERT_INFO (112 bytes) carrying only Issuer and SerialNumber, the signer id
function layoutSignerId(lay: Layout, s: Signer): void {
	const o = lay.alloc(112);
	lay.blob(o + 4, Uint8Array.from(s.serial).reverse());
	lay.blob(o + 24, s.issuer);
}

function layoutSignerInfo(lay: Layout, s: Signer): void {
	// CMSG_SIGNER_INFO { dwVersion, Issuer, SerialNumber, HashAlgorithm,
	// HashEncryptionAlgorithm, EncryptedHash, AuthAttrs, UnauthAttrs }
	const o = lay.alloc(68);
	lay.u32(o, s.version);
	lay.blob(o + 4, s.issuer);
	lay.blob(o + 12, Uint8Array.from(s.serial).reverse());
	lay.ptr(o + 20, lay.cstr(s.hashOid));
	lay.blob(o + 24, s.hashParams);
	lay.ptr(o + 32, lay.cstr(s.encOid));
	lay.blob(o + 36, s.encParams);
	lay.blob(o + 44, Uint8Array.from(s.encrypted).reverse());
	const attrs = (at: number, list: Array<{ oid: string; values: Uint8Array[] }>): void => {
		lay.u32(at, list.length);
		if (!list.length) return;
		const arr = lay.alloc(list.length * 12);
		lay.ptr(at + 4, arr);
		list.forEach((a, i) => {
			lay.ptr(arr + i * 12, lay.cstr(a.oid));
			lay.u32(arr + i * 12 + 4, a.values.length);
			const vals = lay.alloc(a.values.length * 8);
			lay.ptr(arr + i * 12 + 8, vals);
			a.values.forEach((v, k) => lay.blob(vals + k * 8, v));
		});
	};
	attrs(o + 52, authAttrs(s));
	attrs(o + 60, s.unauth ? authAttrs({ ...s, auth: s.unauth }) : []);
}

// message handles from CryptMsgOpenToDecode
interface MsgState {
	data: number[];
	final: boolean;
	msg: Pkcs7 | null;
	type: number;
}
const messages = new Map<number, MsgState>();
let nextMsg = 0x00c7_0004;

def(C32, 'CryptMsgOpenToDecode', 6, (c) => {
	const [enc, , type, , , stream] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (!(enc & 0x1_0000)) return c.fail(E_INVALIDARG);
	if (stream !== 0) return c.fail(ERROR_NOT_SUPPORTED);
	const h = nextMsg;
	nextMsg += 4;
	messages.set(h, { data: [], final: false, msg: null, type });
	c.ret(h);
});

def(C32, 'CryptMsgUpdate', 4, (c) => {
	const [h, pb, cb, fFinal] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const m = messages.get(h);
	if (!m) return c.fail(E_INVALIDARG);
	if (m.final) return c.fail(CRYPT_E_STREAM_MSG_NOT_READY);
	if (cb) m.data.push(...c.mem.readBytes(pb, cb));
	if (!fFinal) return c.ok();
	m.final = true;
	try {
		const msg = parsePkcs7(Uint8Array.from(m.data));
		if (m.type !== 0 && m.type !== msg.type) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
		m.msg = msg;
	} catch (e) {
		return c.fail(e instanceof DerError ? e.code : CRYPT_E_ASN1_CORRUPT);
	}
	c.ok();
});

def(C32, 'CryptMsgClose', 1, (c) => {
	messages.delete(c.arg(0));
	c.ok();
});

// CryptMsgGetParam(hCryptMsg, dwParamType, dwIndex, pvData, pcbData)
def(C32, 'CryptMsgGetParam', 5, (c) => {
	const [h, param, index, pv, pcb] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	const m = messages.get(h);
	if (!m || pcb === 0) return c.fail(E_INVALIDARG);
	const msg = m.msg;
	if (!msg) return c.fail(CRYPT_E_STREAM_MSG_NOT_READY);
	const lay = new Layout();
	const dword = (v: number): void => lay.u32(lay.alloc(4), v);
	const signed = msg.type === 2;
	const signer = (): Signer | null => msg.signers[index] ?? null;
	switch (param) {
		case 1: // CMSG_TYPE_PARAM
			dword(msg.type);
			break;
		case 2: // CMSG_CONTENT_PARAM
			lay.data(msg.content);
			break;
		case 4: // CMSG_INNER_CONTENT_TYPE_PARAM
			lay.cstr(msg.innerType);
			break;
		case 5: // CMSG_SIGNER_COUNT_PARAM
			if (!signed) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
			dword(msg.signers.length);
			break;
		case 6: // CMSG_SIGNER_INFO_PARAM
		case 7: // CMSG_SIGNER_CERT_INFO_PARAM
		case 8: {
			// CMSG_SIGNER_HASH_ALGORITHM_PARAM
			if (!signed) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
			const s = signer();
			if (!s) return c.fail(CRYPT_E_INVALID_INDEX);
			if (param === 6) layoutSignerInfo(lay, s);
			else if (param === 7) layoutSignerId(lay, s);
			else {
				const o = lay.alloc(12);
				lay.ptr(o, lay.cstr(s.hashOid));
				lay.blob(o + 4, s.hashParams);
			}
			break;
		}
		case 11: // CMSG_CERT_COUNT_PARAM
			if (!signed) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
			dword(msg.certs.length);
			break;
		case 12: // CMSG_CERT_PARAM
			if (!signed) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
			if (index >= msg.certs.length) return c.fail(CRYPT_E_INVALID_INDEX);
			lay.data(msg.certs[index]);
			break;
		case 13: // CMSG_CRL_COUNT_PARAM
			if (!signed) return c.fail(CRYPT_E_INVALID_MSG_TYPE);
			dword(msg.crls);
			break;
		default:
			return c.fail(CRYPT_E_INVALID_MSG_TYPE);
	}
	retLayout(c, lay, pv, pcb);
});

// a memory store holding the message's certificates
function storeWithCerts(c: CoverageCall, certs: Uint8Array[]): number {
	const view = certsOf(c);
	const h = view.openCertStoreInternal(c.mem, 'MEMORY');
	const store = view.certStores.get(h);
	for (const der of certs) {
		const addr = newCertContext(c, der, h);
		const ctx = view.certContexts.get(addr);
		if (store && ctx) store.certs.push(ctx);
	}
	return h;
}

// CryptGetMessageCertificates(dwMsgAndCertEncodingType, hCryptProv, dwFlags, pbSignedBlob, cbSignedBlob)
def(C32, 'CryptGetMessageCertificates', 5, (c) => {
	const [enc, , , pb, cb] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (!(enc & 0x1_0000) || pb === 0 || cb === 0) return c.fail(E_INVALIDARG);
	try {
		const msg = parsePkcs7(new Uint8Array(c.mem.readBytes(pb, cb)));
		if (msg.type !== 2) return c.fail(CRYPT_E_UNEXPECTED_MSG_TYPE);
		c.ret(storeWithCerts(c, msg.certs));
	} catch (e) {
		c.fail(e instanceof DerError ? e.code : CRYPT_E_ASN1_CORRUPT);
	}
});

// CryptVerifyMessageSignature(pVerifyPara, dwSignerIndex, pbSignedBlob,
// cbSignedBlob, pbDecoded, pcbDecoded, ppSignerCert): CRYPT_VERIFY_MESSAGE_PARA
// { cbSize, dwMsgAndCertEncodingType, hCryptProv, pfnGetSignerCertificate, pvGetArg }
def(C32, 'CryptVerifyMessageSignature', 7, async (c) => {
	const [para, idx, pb, cb, pOut, pcbOut, ppCert] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (ppCert !== 0) c.mem.writeU32(ppCert, 0);
	const capOut = pcbOut !== 0 ? c.mem.readU32(pcbOut) : 0;
	if (pcbOut !== 0) c.mem.writeU32(pcbOut, 0);
	if (para === 0 || c.mem.readU32(para) !== 20 || !(c.mem.readU32(para + 4) & 0x1_0000)) return c.fail(E_INVALIDARG);
	if (pb === 0 || cb === 0) return c.fail(E_INVALIDARG);
	let msg: Pkcs7;
	try {
		msg = parsePkcs7(new Uint8Array(c.mem.readBytes(pb, cb)));
	} catch (e) {
		return c.fail(e instanceof DerError ? e.code : CRYPT_E_ASN1_CORRUPT);
	}
	if (msg.type !== 2) return c.fail(CRYPT_E_UNEXPECTED_MSG_TYPE);
	const s = msg.signers[idx];
	if (!s) return c.fail(CRYPT_E_NO_SIGNER);
	let certAddr = 0;
	const getter = c.mem.readU32(para + 12);
	if (getter !== 0) {
		const store = storeWithCerts(c, msg.certs);
		const lay = new Layout();
		layoutSignerId(lay, s);
		const id = c.scratch(lay.size);
		lay.write(c, id);
		certAddr = await c.callGuest(getter, [c.mem.readU32(para + 16), c.mem.readU32(para + 4), id, store]);
		free(c, id);
		if (certAddr === 0) return c.ret(0);
	} else {
		const der = msg.certs.find((d) => {
			try {
				const p = parseCert(d);
				return bytesEqual(p.issuer, s.issuer) && bytesEqual(p.serial, s.serial);
			} catch {
				return false;
			}
		});
		if (!der) return c.fail(CRYPT_E_NOT_FOUND);
		certAddr = newCertContext(c, der, 0);
	}
	const cert = certPartsOf(c, certAddr);
	const err = cert ? verifySigner(msg, s, cert) : NTE_BAD_KEY;
	if (err !== 0) {
		certsOf(c).freeCertContextInternal(c.mem, certAddr);
		return c.fail(err);
	}
	if (pcbOut !== 0) {
		c.mem.writeU32(pcbOut, msg.content.length);
		if (pOut !== 0) {
			if (capOut < msg.content.length) {
				certsOf(c).freeCertContextInternal(c.mem, certAddr);
				return c.fail(ERROR_MORE_DATA);
			}
			c.mem.writeBytes(pOut, msg.content);
		}
	}
	if (ppCert !== 0) c.mem.writeU32(ppCert, certAddr);
	else certsOf(c).freeCertContextInternal(c.mem, certAddr);
	c.ok();
});

// ---------------------------------------------------------------------------
// advapi32 CryptoAPI: CryptEnumProviders, CryptGetProvParam, CryptGetUserKey,
// CryptSetHashParam, CryptSignHash (wired into securityDlls capiHashes/capiKeys)

const ERROR_NO_MORE_ITEMS = 259;
const NTE_BAD_TYPE = 0x8009_000a;
const NTE_NO_KEY = 0x8009_000d;
const CALG_RSA_SIGN = 0x2400;
const CALG_RSA_KEYX = 0xa400;
const CALG_MD5 = 0x8003;
const CALG_SHA1 = 0x8004;
const CALG_SHA_256 = 0x800c;
const CALG_HMAC = 0x8009;
const HP_HASHVAL = 2;
const HP_HMAC_INFO = 5;
const CRYPT_FIRST = 1;
const CRYPT_NEXT = 2;
const CRYPT_NOHASHOID = 1;

interface CapiHashEntryView {
	algId: number;
	hashAlg: 'MD5' | 'SHA1' | 'SHA256';
	state: StreamingHash;
	finishedDigest: Uint8Array | null;
}
interface CapiKeyEntryView {
	algId: number;
	keyBytes: Uint8Array;
}
interface SecurityDllsCapiView {
	capiHashes: Map<number, CapiHashEntryView>;
	capiKeys: Map<number, CapiKeyEntryView>;
	allocHandle(): number;
}
const capiOf = (c: CoverageCall): SecurityDllsCapiView | null => {
	const sec = (c.host as unknown as { securityDlls?: SecurityDllsCapiView }).securityDlls;
	return sec && sec.capiHashes && sec.capiKeys ? sec : null;
};

// Real 1024-bit RSA keypair for CryptGetUserKey / CryptSignHashW so exported
// PUBLICKEYBLOBs and signatures round-trip through CryptVerifySignatureW.
const RSA_USER_N_HEX =
	'b3b293e308f14b3e4a3c45f5e6478b35942c792e6d2e706752646b6e8c8a3576' +
	'244402eb7053ae279fe3cfbc6b93fe9f57b80742511b88a33aadd78b2ae736ea' +
	'2e7831e1261d92024c4c4bf064d29d82032f900c3b323bbe0f5e493a1601df4a' +
	'01eb4fecc89e3c91db37eb6d530bb86a0db7c28605656372267f94bffe75aa35';
const RSA_USER_D_HEX =
	'ab2a2995b359eb9afca926d6902f8b995077804249bb5754037625a2da79776c' +
	'fe244e47a6e9fe543e07884368914292d2c2371fe313fff5c319fddad0d60646' +
	'37723f4dbddc9d6f3b09c9a89f624d025a2335e8c0fea57abbee032e251ed6ff' +
	'2760483ac51f103dea6122a80db4238448a58f5d765330b7182651c78a2e36c1';
const RSA_USER_E = 65537n;

function hexToBytes(hex: string): Uint8Array {
	const out = new Uint8Array(hex.length >>> 1);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

const RSA_USER_N_BYTES = hexToBytes(RSA_USER_N_HEX);
const RSA_USER_N_BIG = BigInt(`0x${RSA_USER_N_HEX}`);
const RSA_USER_D_BIG = BigInt(`0x${RSA_USER_D_HEX}`);
const RSA_USER_KEY: RsaKey = { n: RSA_USER_N_BYTES, e: RSA_USER_E };

function rsaSignPkcs1v15(digest: Uint8Array, digestOid: string | null): Uint8Array | null {
	if (digest.length === 0) return null;
	const prefix = digestOid ? DIGEST_INFO_PREFIX[digestOid]?.[0] : [];
	if (!prefix) return null;
	if (digestOid && prefix.length > 0 && digest.length !== prefix[prefix.length - 1]) return null;
	const k = RSA_USER_N_BYTES.length;
	const tLen = prefix.length + digest.length;
	if (k < tLen + 11) return null;
	const em = new Uint8Array(k);
	em[0] = 0x00;
	em[1] = 0x01;
	const psLen = k - tLen - 3;
	em.fill(0xff, 2, 2 + psLen);
	em[2 + psLen] = 0x00;
	for (let i = 0; i < prefix.length; i++) em[3 + psLen + i] = prefix[i];
	em.set(digest, 3 + psLen + prefix.length);
	let s = modPow(toBig(em), RSA_USER_D_BIG, RSA_USER_N_BIG);
	// CryptoAPI CryptSignHash writes signatures in little-endian byte order
	const sigLe = new Uint8Array(k);
	for (let i = 0; i < k; i++) {
		sigLe[i] = Number(s & 0xffn);
		s >>= 8n;
	}
	return sigLe;
}

const CAPI_PROVIDERS: ReadonlyArray<{ type: number; name: string }> = [
	{ type: 1, name: 'Microsoft Enhanced Cryptographic Provider v1.0' }, // PROV_RSA_FULL
	{ type: 24, name: 'Microsoft Enhanced RSA and AES Cryptographic Provider' }, // PROV_RSA_AES
	{ type: 1, name: 'Microsoft Base Cryptographic Provider v1.0' },
	{ type: 1, name: 'Microsoft Strong Cryptographic Provider' },
];

// CryptEnumProvidersA/W(dwIndex, pdwReserved, dwFlags, pdwProvType, pszProvName, pcbProvName)
def(ADV, ['CryptEnumProvidersA', 'CryptEnumProvidersW'], 6, (c) => {
	const [dwIndex, pdwReserved, dwFlags, pdwProvType, pszProvName, pcbProvName] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (pdwReserved !== 0 || dwFlags !== 0 || pdwProvType === 0 || pcbProvName === 0) {
		return c.fail(ERROR_INVALID_PARAMETER);
	}
	if (dwIndex >= CAPI_PROVIDERS.length) return c.fail(ERROR_NO_MORE_ITEMS);
	const prov = CAPI_PROVIDERS[dwIndex];
	c.mem.writeU32(pdwProvType, prov.type);
	const cw = c.wide ? 2 : 1;
	const needBytes = (prov.name.length + 1) * cw;
	const haveBytes = c.mem.readU32(pcbProvName);
	c.mem.writeU32(pcbProvName, needBytes);
	if (pszProvName === 0) return c.ok();
	if (haveBytes < needBytes) return c.fail(ERROR_MORE_DATA);
	if (c.wide) c.mem.writeWString(pszProvName, prov.name, prov.name.length + 1);
	else c.mem.writeCString(pszProvName, prov.name, prov.name.length + 1);
	c.ok();
});

const CAPI_PROV_ALGS: ReadonlyArray<{ algId: number; bits: number; minBits: number; maxBits: number; name: string; longName: string }> = [
	{ algId: CALG_MD5, bits: 128, minBits: 128, maxBits: 128, name: 'MD5', longName: 'Message Digest 5 (MD5)' },
	{ algId: CALG_SHA1, bits: 160, minBits: 160, maxBits: 160, name: 'SHA-1', longName: 'Secure Hash Algorithm (SHA-1)' },
	{ algId: CALG_SHA_256, bits: 256, minBits: 256, maxBits: 256, name: 'SHA-256', longName: 'Secure Hash Algorithm (SHA-256)' },
	{ algId: 0x660e, bits: 128, minBits: 128, maxBits: 128, name: 'AES-128', longName: 'Advanced Encryption Standard (AES-128)' },
	{ algId: 0x6610, bits: 256, minBits: 256, maxBits: 256, name: 'AES-256', longName: 'Advanced Encryption Standard (AES-256)' },
	{ algId: CALG_RSA_SIGN, bits: 1024, minBits: 384, maxBits: 16384, name: 'RSA_SIGN', longName: 'RSA Signature' },
	{ algId: CALG_RSA_KEYX, bits: 1024, minBits: 384, maxBits: 16384, name: 'RSA_KEYX', longName: 'RSA Key Exchange' },
];

const provEnumAlgIdxByHost = new WeakMap<object, Map<number, number>>();
const provEnumContIdxByHost = new WeakMap<object, Map<number, number>>();
function hostEnumMap(wm: WeakMap<object, Map<number, number>>, host: object): Map<number, number> {
	let m = wm.get(host);
	if (!m) {
		m = new Map();
		wm.set(host, m);
	}
	return m;
}

function writeAsciiParam(c: CoverageCall, pbData: number, pdwDataLen: number, text: string): void {
	const need = text.length + 1;
	const have = c.mem.readU32(pdwDataLen);
	c.mem.writeU32(pdwDataLen, need);
	if (pbData === 0) return c.ok();
	if (have < need) return c.fail(ERROR_MORE_DATA);
	c.mem.writeCString(pbData, text, need);
	c.ok();
}

function writeDwordParam(c: CoverageCall, pbData: number, pdwDataLen: number, val: number): void {
	const have = c.mem.readU32(pdwDataLen);
	c.mem.writeU32(pdwDataLen, 4);
	if (pbData === 0) return c.ok();
	if (have < 4) return c.fail(ERROR_MORE_DATA);
	c.mem.writeU32(pbData, val >>> 0);
	c.ok();
}

// CryptGetProvParam(hProv, dwParam, pbData, pdwDataLen, dwFlags)
def(ADV, 'CryptGetProvParam', 5, (c) => {
	const [hProv, dwParam, pbData, pdwDataLen, dwFlags] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (hProv === 0) return c.fail(ERROR_INVALID_HANDLE);
	if (pdwDataLen === 0) return c.fail(ERROR_INVALID_PARAMETER);
	switch (dwParam) {
		case 1: // PP_ENUMALGS (PROV_ENUMALGS: aiAlgid, dwBitLen, dwNameLen, szName[20] = 32 bytes)
		case 22: { // PP_ENUMALGS_EX (PROV_ENUMALGS_EX: 88 bytes)
			const isEx = dwParam === 22;
			const structSize = isEx ? 88 : 32;
			const provEnumAlgIdx = hostEnumMap(provEnumAlgIdxByHost, c.host);
			const idx = dwFlags & CRYPT_FIRST ? 0 : (provEnumAlgIdx.get(hProv) ?? 0);
			if (idx >= CAPI_PROV_ALGS.length) return c.fail(ERROR_NO_MORE_ITEMS);
			const have = c.mem.readU32(pdwDataLen);
			c.mem.writeU32(pdwDataLen, structSize);
			if (pbData === 0) {
				if (dwFlags & CRYPT_FIRST) provEnumAlgIdx.set(hProv, 0);
				return c.ok();
			}
			if (have < structSize) return c.fail(ERROR_MORE_DATA);
			const alg = CAPI_PROV_ALGS[idx];
			c.mem.zero(pbData, structSize);
			c.mem.writeU32(pbData, alg.algId);
			c.mem.writeU32(pbData + 4, alg.bits);
			if (isEx) {
				c.mem.writeU32(pbData + 8, alg.minBits);
				c.mem.writeU32(pbData + 12, alg.maxBits);
				c.mem.writeU32(pbData + 16, 0); // dwProtocols
				c.mem.writeU32(pbData + 20, alg.name.length + 1);
				c.mem.writeCString(pbData + 24, alg.name, 20);
				c.mem.writeU32(pbData + 44, alg.longName.length + 1);
				c.mem.writeCString(pbData + 48, alg.longName, 40);
			} else {
				c.mem.writeU32(pbData + 8, alg.name.length + 1);
				c.mem.writeCString(pbData + 12, alg.name, 20);
			}
			provEnumAlgIdx.set(hProv, idx + 1);
			return c.ok();
		}
		case 2: { // PP_ENUMCONTAINERS
			const provEnumContIdx = hostEnumMap(provEnumContIdxByHost, c.host);
			const idx = dwFlags & CRYPT_FIRST ? 0 : (provEnumContIdx.get(hProv) ?? 0);
			if (idx > 0) return c.fail(ERROR_NO_MORE_ITEMS);
			const name = 'vibeOS-default-container';
			const need = name.length + 1;
			const have = c.mem.readU32(pdwDataLen);
			c.mem.writeU32(pdwDataLen, need);
			if (pbData === 0) {
				if (dwFlags & CRYPT_FIRST) provEnumContIdx.set(hProv, 0);
				return c.ok();
			}
			if (have < need) return c.fail(ERROR_MORE_DATA);
			c.mem.writeCString(pbData, name, need);
			provEnumContIdx.set(hProv, idx + 1);
			return c.ok();
		}
		case 3: // PP_IMPTYPE
			return writeDwordParam(c, pbData, pdwDataLen, 2); // CRYPT_IMPL_SOFTWARE
		case 4: // PP_NAME
			return writeAsciiParam(c, pbData, pdwDataLen, CAPI_PROVIDERS[1].name);
		case 5: // PP_VERSION
			return writeDwordParam(c, pbData, pdwDataLen, 0x0000_0200);
		case 6: // PP_CONTAINER
		case 36: // PP_UNIQUE_CONTAINER
			return writeAsciiParam(c, pbData, pdwDataLen, 'vibeOS-default-container');
		case 16: // PP_PROVTYPE
			return writeDwordParam(c, pbData, pdwDataLen, 24); // PROV_RSA_AES
		case 34: // PP_SIG_KEYSIZE_INC
		case 35: // PP_KEYX_KEYSIZE_INC
			return writeDwordParam(c, pbData, pdwDataLen, 8);
		case 39: // PP_KEYSPEC
			return writeDwordParam(c, pbData, pdwDataLen, 3); // AT_KEYEXCHANGE | AT_SIGNATURE
		default:
			if (dwFlags & ~(CRYPT_FIRST | CRYPT_NEXT)) return c.fail(NTE_BAD_FLAGS);
			return c.fail(NTE_BAD_TYPE);
	}
});

// CryptGetUserKey(hProv, dwKeySpec, phUserKey): returns a real key handle in
// securityDlls.capiKeys whose PUBLICKEYBLOB matches the RSA-1024 user keypair.
def(ADV, 'CryptGetUserKey', 3, (c) => {
	const [hProv, dwKeySpec, phUserKey] = [c.arg(0), c.arg(1), c.arg(2)];
	if (hProv === 0) return c.fail(ERROR_INVALID_HANDLE);
	if (phUserKey === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (dwKeySpec !== 1 && dwKeySpec !== 2) return c.fail(NTE_NO_KEY); // AT_KEYEXCHANGE=1, AT_SIGNATURE=2
	const sec = capiOf(c);
	if (!sec) return c.fail(NTE_NO_KEY);
	const algId = dwKeySpec === 2 ? CALG_RSA_SIGN : CALG_RSA_KEYX;
	const hKey = sec.allocHandle();
	sec.capiKeys.set(hKey, { algId, keyBytes: rsaToBlob(RSA_USER_KEY, algId) });
	c.mem.writeU32(phUserKey, hKey);
	c.ok();
});

// CryptSetHashParam(hHash, dwParam, pbData, dwFlags)
def(ADV, 'CryptSetHashParam', 4, (c) => {
	const [hHash, dwParam, pbData, dwFlags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (dwFlags !== 0) return c.fail(NTE_BAD_FLAGS);
	const sec = capiOf(c);
	const entry = sec?.capiHashes.get(hHash);
	if (!entry) return c.fail(NTE_BAD_HASH);
	if (pbData === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (dwParam === HP_HASHVAL) {
		const size = entry.state.digestSize;
		entry.finishedDigest = new Uint8Array(c.mem.readBytes(pbData, size));
		return c.ok();
	}
	if (dwParam === HP_HMAC_INFO) {
		const hashAlgId = c.mem.readU32(pbData);
		if (hashAlgId === CALG_MD5) {
			entry.hashAlg = 'MD5';
			entry.state = new Md5State();
		} else if (hashAlgId === CALG_SHA1) {
			entry.hashAlg = 'SHA1';
			entry.state = new Sha1State();
		} else if (hashAlgId === CALG_SHA_256) {
			entry.hashAlg = 'SHA256';
			entry.state = new Sha256State();
		} else if (entry.algId !== CALG_HMAC) {
			return c.fail(NTE_BAD_TYPE);
		}
		entry.finishedDigest = null;
		return c.ok();
	}
	c.fail(NTE_BAD_TYPE);
});

// CryptSignHashA/W(hHash, dwKeySpec, sDescription, dwFlags, pbSignature, pdwSigLen)
def(ADV, ['CryptSignHashA', 'CryptSignHashW'], 6, (c) => {
	const [hHash, dwKeySpec, , dwFlags, pbSignature, pdwSigLen] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (pdwSigLen === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (dwFlags & ~(CRYPT_NOHASHOID | 2 | 8)) return c.fail(NTE_BAD_FLAGS);
	if (dwKeySpec !== 0 && dwKeySpec !== 1 && dwKeySpec !== 2) return c.fail(NTE_NO_KEY);
	const sec = capiOf(c);
	const entry = sec?.capiHashes.get(hHash);
	if (!entry) return c.fail(NTE_BAD_HASH);
	const digest = entry.finishedDigest ?? (entry.finishedDigest = entry.state.digest());
	const oid = dwFlags & CRYPT_NOHASHOID ? null : (CALG_TO_OID[entry.algId] ?? null);
	if (!(dwFlags & CRYPT_NOHASHOID) && oid === null) return c.fail(NTE_BAD_HASH);
	const sigLe = rsaSignPkcs1v15(digest, oid);
	if (!sigLe) return c.fail(NTE_BAD_HASH);
	const have = c.mem.readU32(pdwSigLen);
	c.mem.writeU32(pdwSigLen, sigLe.length);
	if (pbSignature === 0) return c.ok();
	if (have < sigLe.length) return c.fail(ERROR_MORE_DATA);
	c.mem.writeBytes(pbSignature, sigLe);
	c.ok();
});
