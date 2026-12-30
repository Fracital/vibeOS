// Modern Win32 & Supermium DLL HRT pack.
// Implements:
//   - resolveApiSetDll() for Windows API-Set forwarder DLL resolution
//   - rpcrt4.dll (UUID generation, formatting, parsing, comparison)
//   - secur32.dll / sspicli.dll (SSPI credentials, contexts, packages, GetUserNameEx)
//   - crypt32.dll (certificate stores, chains, DPAPI protect/unprotect, Base64/Hex)
//   - ncrypt.dll (CNG key storage provider, persisted keys, signing, properties)
//   - userenv.dll (user/system profile directories, environment blocks)
//   - cfgmgr32.dll (device interface lists, devnodes, device properties)
//   - propsys.dll (property keys, PROPVARIANT conversions, IPropertyStore)
//   - urlmon.dll (IInternetSecurityManager, MIME sniffing, monikers, User-Agent)
//   - oleacc.dll (IAccessible, LresultFromObject, accessibility helpers)
//   - uiautomationcore.dll (UI Automation provider, events, UiaClientsAreListening)
//   - hid.dll (HID GUID, device attributes, preparsed data, capabilities, strings)
//   - vcruntime140.dll / vcruntime140_1.dll / msvcp140.dll (SEH/C++ EH, RTTI, std::thread/mutex/cond)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';
import { haltWithCxxFault } from './guestException';
import {
	CANONICAL_USER_NAME,
	resolveCanonicalLocalAppData,
} from './knownFolders';

// Common HRESULT / Win32 / RPC / SSPI / CNG / CFG / HID status constants
export const S_OK = 0x0000_0000;
export const S_FALSE = 0x0000_0001;
export const E_FAIL = 0x8000_4005;
export const E_NOINTERFACE = 0x8000_4002;
export const E_OUTOFMEMORY = 0x8007_000e;
export const E_INVALIDARG = 0x8007_0057;
export const STRSAFE_E_INSUFFICIENT_BUFFER = 0x8007_007a;
export const DISP_E_TYPEMISMATCH = 0x8002_0005;
export const INET_E_DOWNLOAD_FAILURE = 0x800c_0008;

export const ERROR_SUCCESS = 0;
export const ERROR_INVALID_PARAMETER = 87;
export const ERROR_INSUFFICIENT_BUFFER = 122;
export const ERROR_MORE_DATA = 234;
export const ERROR_INVALID_DATA = 13;

export const RPC_S_OK = 0;
export const RPC_S_OUT_OF_MEMORY = 14;
export const RPC_S_INVALID_ARG = 87;
export const RPC_S_INVALID_STRING_UUID = 1705;

export const SEC_E_OK = 0x0000_0000;
export const SEC_E_INSUFFICIENT_MEMORY = 0x8009_0300;
export const SEC_E_INVALID_HANDLE = 0x8009_0301;
export const SEC_E_UNSUPPORTED_FUNCTION = 0x8009_0302;
export const SEC_E_SECPKG_NOT_FOUND = 0x8009_0305;

export const CRYPT_E_NOT_FOUND = 0x8009_2004;
export const X509_ASN_ENCODING = 0x0000_0001;
export const PKCS_7_ASN_ENCODING = 0x0001_0000;

export const CRYPT_STRING_BASE64HEADER = 0x0000_0000;
export const CRYPT_STRING_BASE64 = 0x0000_0001;
export const CRYPT_STRING_BINARY = 0x0000_0002;
export const CRYPT_STRING_BASE64REQUESTHEADER = 0x0000_0003;
export const CRYPT_STRING_HEX = 0x0000_0004;
export const CRYPT_STRING_HEXASCII = 0x0000_0005;
export const CRYPT_STRING_BASE64_ANY = 0x0000_0006;
export const CRYPT_STRING_ANY = 0x0000_0007;
export const CRYPT_STRING_HEX_ANY = 0x0000_0008;
export const CRYPT_STRING_HEXRAW = 0x0000_000c;
export const CRYPT_STRING_NOCRLF = 0x4000_0000;
export const CRYPT_STRING_NOCR = 0x8000_0000;

export const NTE_INVALID_HANDLE = 0x8009_0026;
export const NTE_INVALID_PARAMETER = 0x8009_0027;
export const NTE_BUFFER_TOO_SMALL = 0x8009_0028;
export const NTE_NOT_FOUND = 0x8009_0011;

export const CR_SUCCESS = 0x0000_0000;
export const CR_INVALID_POINTER = 0x0000_0003;
export const CR_NO_SUCH_DEVNODE = 0x0000_000d;
export const CR_BUFFER_SMALL = 0x0000_001a;
export const DEVPROP_TYPE_STRING = 0x0000_0012;

export const HIDP_STATUS_SUCCESS = 0x0011_0000;

// Variant types used by propsys.dll / oleacc.dll
const VT_EMPTY = 0;
const VT_I2 = 2;
const VT_I4 = 3;
const VT_BOOL = 11;
const VT_UI2 = 18;
const VT_UI4 = 19;
const VT_LPSTR = 30;
const VT_LPWSTR = 31;

// Standard HID interface GUID: {4D1E55B2-F16F-11CF-88CB-001111000030}
const HID_GUID_BYTES = new Uint8Array([
	0xb2, 0x55, 0x1e, 0x4d,
	0x6f, 0xf1,
	0xcf, 0x11,
	0x88, 0xcb, 0x00, 0x11, 0x11, 0x00, 0x00, 0x30,
]);

// DPAPI envelope magic: "DPAPI\x01\x00\x00"
const DPAPI_MAGIC = new Uint8Array([0x44, 0x50, 0x41, 0x50, 0x49, 0x01, 0x00, 0x00]);
const DPAPI_MASTER_SEED = 0x9e37_79b9;

// Synthetic self-signed root certificate DER-like placeholder bytes
const DEFAULT_ROOT_CERT_BYTES = new Uint8Array([
	0x30, 0x44, 0x30, 0x31, 0x02, 0x01, 0x01, 0x30,
	0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7,
	0x0d, 0x01, 0x01, 0x0b, 0x05, 0x00, 0x30, 0x1d,
	0x31, 0x1b, 0x30, 0x19, 0x06, 0x03, 0x55, 0x04,
	0x03, 0x0c, 0x12, 0x76, 0x69, 0x62, 0x65, 0x4f,
	0x53, 0x20, 0x52, 0x6f, 0x6f, 0x74, 0x20, 0x43,
	0x41, 0x20, 0x47, 0x31, 0x00,
]);

// Base64 lookup tables (pure JS, synchronous, zero external dependencies)
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_DECODE = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) {
	BASE64_DECODE[BASE64_CHARS.charCodeAt(i)] = i;
}

const SUPERMIUM_PROGWRP_DLL_MAP: Readonly<Record<string, string>> = {
	'pwrp_k32.dll': 'kernel32.dll',
	'p_ntd.dll': 'ntdll.dll',
	'p_cry32.dll': 'crypt32.dll',
	'p_cryptp.dll': 'cryptsp.dll',
	'p_s232.dll': 'ws2_32.dll',
	'p_user.dll': 'user32.dll',
	'p_advp32.dll': 'advapi32.dll',
	'p_dwma.dll': 'dwmapi.dll',
	'p_dnsa.dll': 'dnsapi.dll',
	'p_evapi.dll': 'wevtapi.dll',
	'p_iphlpa.dll': 'iphlpapi.dll',
	'p_ole.dll': 'ole32.dll',
	'p_powrpf.dll': 'powrprof.dll',
	'p_setapi.dll': 'setupapi.dll',
	'p_usren.dll': 'userenv.dll',
	'p_vcrt.dll': 'vcruntime140.dll',
	'p_whttp.dll': 'winhttp.dll',
	'pdxg.dll': 'dxgi.dll',
	'pwp_shd.dll': 'shlwapi.dll',
	'pwp_shl.dll': 'shell32.dll',
};

const apiSetDllCache = new Map<string, string>();

/**
 * Resolves Windows API-Set forwarder DLL names and Supermium v150 split progwrp
 * wrapper DLLs to their canonical Win32 HRT DLL.
 * Non-aliased DLL names are returned unchanged.
 */
export function resolveApiSetDll(dllName: string): string {
	const cached = apiSetDllCache.get(dllName);
	if (cached !== undefined) return cached;
	const resolved = resolveApiSetDllUncached(dllName);
	if (apiSetDllCache.size < 2048) apiSetDllCache.set(dllName, resolved);
	return resolved;
}

function resolveApiSetDllUncached(dllName: string): string {
	const slashIdx = Math.max(dllName.lastIndexOf('\\'), dllName.lastIndexOf('/'));
	const base = slashIdx >= 0 ? dllName.slice(slashIdx + 1) : dllName;
	const lower = base.toLowerCase();

	const progwrpTarget = SUPERMIUM_PROGWRP_DLL_MAP[lower];
	if (progwrpTarget) {
		return progwrpTarget;
	}
	if (
		lower.startsWith('api-ms-win-core-winrt-') ||
		lower.startsWith('api-ms-win-ro-') ||
		lower.startsWith('api-ms-win-appmodel-runtime-')
	) {
		return dllName;
	}
	if (lower.startsWith('api-ms-win-crt-')) {
		return 'msvcrt.dll';
	}
	if (lower.startsWith('api-ms-win-power-')) {
		return 'powrprof.dll';
	}
	if (lower.startsWith('api-ms-win-shcore-')) {
		return 'shcore.dll';
	}
	if (
		lower.startsWith('api-ms-win-downlevel-shell32-') ||
		lower.startsWith('api-ms-win-shell-') ||
		lower.startsWith('api-ms-win-storage-') ||
		lower.startsWith('api-ms-win-core-commandlinetoargv-') ||
		lower.startsWith('ext-ms-win-shell-') ||
		lower.startsWith('ext-ms-win-shell32-') ||
		lower.startsWith('ext-ms-win-storage-') ||
		lower.startsWith('ext-ms-win-appmodel-shellexecute-') ||
		lower === 'windows.storage.dll'
	) {
		return 'shell32.dll';
	}
	if (lower.startsWith('ext-ms-win-branding-winbrand-') || lower.startsWith('api-ms-win-branding-')) {
		return 'winbrand.dll';
	}
	if (
		lower.startsWith('api-ms-win-downlevel-user32-') ||
		lower.startsWith('api-ms-win-ntuser-') ||
		lower.startsWith('api-ms-win-rtcore-ntuser-') ||
		lower.startsWith('ext-ms-win-ntuser-') ||
		lower.startsWith('ext-ms-win-rtcore-ntuser-')
	) {
		return 'user32.dll';
	}
	if (lower.startsWith('ext-ms-win-gdi-') || lower.startsWith('api-ms-win-dx-d3dkmt-')) {
		return 'gdi32.dll';
	}
	if (lower.startsWith('ext-ms-win-imm-')) {
		return 'imm32.dll';
	}
	if (
		lower.startsWith('api-ms-win-composition-redirection-') ||
		lower.startsWith('ext-ms-win-composition-')
	) {
		return 'dwmredir.dll';
	}
	if (lower.startsWith('api-ms-win-composition-windowmanager-')) {
		return 'udwm.dll';
	}
	if (lower.startsWith('api-ms-win-eventlog-')) {
		return 'advapi32.dll';
	}
	if (lower.startsWith('ext-ms-win-uxtheme-')) {
		return 'uxtheme.dll';
	}
	if (lower.startsWith('ext-ms-win-dwmapi-')) {
		return 'dwmapi.dll';
	}
	if (lower.startsWith('ext-ms-win-session-winsta-')) {
		return 'winsta.dll';
	}
	if (lower.startsWith('ext-ms-win-session-usertoken-')) {
		return 'wtsapi32.dll';
	}
	if (lower.startsWith('api-ms-win-downlevel-oleaut32-')) {
		return 'oleaut32.dll';
	}
	if (
		lower.startsWith('api-ms-win-core-shlwapi-') ||
		lower.startsWith('api-ms-win-core-path-') ||
		lower.startsWith('api-ms-win-core-url-') ||
		lower.startsWith('api-ms-win-shlwapi-') ||
		lower.startsWith('api-ms-win-downlevel-shlwapi-')
	) {
		return 'shlwapi.dll';
	}
	if (
		lower.startsWith('api-ms-win-core-registry') ||
		lower.startsWith('api-ms-win-core-localregistry') ||
		lower.startsWith('api-ms-win-security-') ||
		lower.startsWith('api-ms-win-eventing-') ||
		lower.startsWith('api-ms-win-service-') ||
		lower.startsWith('api-ms-win-downlevel-advapi32-')
	) {
		return 'advapi32.dll';
	}
	if (
		lower.startsWith('api-ms-win-core-com-') ||
		lower.startsWith('api-ms-win-downlevel-ole32-') ||
		lower.startsWith('ext-ms-win-com-')
	) {
		return 'ole32.dll';
	}
	if (lower.startsWith('api-ms-win-core-version-') || lower.startsWith('api-ms-win-downlevel-version-')) {
		return 'version.dll';
	}
	if (lower.startsWith('api-ms-win-core-psapi-')) {
		return 'psapi.dll';
	}
	if (
		lower.startsWith('api-ms-win-core-') ||
		lower.startsWith('api-ms-win-downlevel-') ||
		lower.startsWith('ext-ms-win-')
	) {
		return 'kernel32.dll';
	}
	return dllName;
}

export interface ModernWin32DllPackOptions {
	imports?: HleImportRegistry | null;
	userName?: string;
	computerName?: string;
	userProfileDir?: string;
	profilesDir?: string;
	allUsersProfileDir?: string;
	defaultUserProfileDir?: string;
	// the process environment: USERPROFILE and ALLUSERSPROFILE, when set (the ReactOS session
	// sets C:\Documents and Settings\Administrator), name the profile directories userenv
	// reports, so shell32 finds the desktop and start menu of the installed profile
	getEnv?: (name: string) => string | undefined;
	userAgent?: string;
	hardwareConcurrency?: number;
	setLastError?: (err: number) => void;
	getCurrentProcessId?: () => number;
	getCurrentThreadId?: () => number;
	getVirtualTimeOffsetMs?: () => number;
	advanceVirtualTimeMs?: (ms: number) => void;
	onYieldThread?: () => void;
	onCondWait?: (timeoutMs?: number) => Promise<void> | void;
	onCondSignal?: () => void;
	onThrowCxxException?: (cpu: X86Cpu, typeNames: string[], message: string, source: string) => boolean;
}

interface SecPackageDef {
	name: string;
	comment: string;
	capabilities: number;
	rpcId: number;
	maxToken: number;
}

const SECURITY_PACKAGES: readonly SecPackageDef[] = [
	{
		name: 'Negotiate',
		comment: 'Microsoft Package Negotiator',
		capabilities: 0x0008_3bb3,
		rpcId: 9,
		maxToken: 12288,
	},
	{
		name: 'NTLM',
		comment: 'NTLM Security Package',
		capabilities: 0x0008_2b37,
		rpcId: 10,
		maxToken: 2888,
	},
	{
		name: 'Schannel',
		comment: 'Schannel Security Package',
		capabilities: 0x0001_07b3,
		rpcId: 14,
		maxToken: 24576,
	},
	{
		name: 'Microsoft Unified Security Protocol Provider',
		comment: 'Schannel Security Package',
		capabilities: 0x0001_07b3,
		rpcId: 14,
		maxToken: 24576,
	},
];

interface CertContextEntry {
	addr: number;
	encodingType: number;
	encodedAddr: number;
	encodedLen: number;
	certInfoAddr: number;
	storeHandle: number;
	subjectName: string;
	issuerName: string;
	refCount: number;
}

interface CertStoreEntry {
	handle: number;
	name: string;
	certs: CertContextEntry[];
}

interface NCryptProviderEntry {
	handle: number;
	name: string;
	properties: Map<string, Uint8Array>;
}

interface NCryptKeyEntry {
	handle: number;
	providerHandle: number;
	algId: string;
	name: string;
	finalized: boolean;
	properties: Map<string, Uint8Array>;
}

interface ComObjectState {
	refCount: number;
	hwnd?: number;
	url?: string;
	props?: Map<string, { fmtid: Uint8Array; pid: number; rawPropVar: Uint8Array }>;
}

function normalizeDllKey(dllName: string): string {
	const resolved = resolveApiSetDll(dllName);
	const slashIdx = Math.max(resolved.lastIndexOf('\\'), resolved.lastIndexOf('/'));
	const base = (slashIdx >= 0 ? resolved.slice(slashIdx + 1) : resolved).toLowerCase();
	return base.endsWith('.dll') ? base.slice(0, -4) : base;
}

function fnv1a32(data: Uint8Array, seed = 0x811c_9dc5): number {
	let h = seed >>> 0;
	for (let i = 0; i < data.length; i++) {
		h ^= data[i];
		h = Math.imul(h, 0x0100_0193) >>> 0;
	}
	return h >>> 0;
}

function fnv1aString(text: string, seed = 0x811c_9dc5): number {
	let h = seed >>> 0;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i) & 0xff;
		h = Math.imul(h, 0x0100_0193) >>> 0;
	}
	return h >>> 0;
}

function xorKeystream(data: Uint8Array, seed: number): Uint8Array {
	const out = new Uint8Array(data.length);
	let s = (seed >>> 0) || 0x1234_5678;
	for (let i = 0; i < data.length; i++) {
		// xorshift32
		s ^= (s << 13) >>> 0;
		s ^= s >>> 17;
		s ^= (s << 5) >>> 0;
		out[i] = data[i] ^ (s & 0xff);
	}
	return out;
}

function encodeBase64(bytes: Uint8Array): string {
	const len = bytes.length;
	let out = '';
	let i = 0;
	for (; i + 2 < len; i += 3) {
		const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
		out +=
			BASE64_CHARS[(n >>> 18) & 63] +
			BASE64_CHARS[(n >>> 12) & 63] +
			BASE64_CHARS[(n >>> 6) & 63] +
			BASE64_CHARS[n & 63];
	}
	if (i < len) {
		const b0 = bytes[i];
		const b1 = i + 1 < len ? bytes[i + 1] : 0;
		const n = (b0 << 16) | (b1 << 8);
		out += BASE64_CHARS[(n >>> 18) & 63] + BASE64_CHARS[(n >>> 12) & 63];
		if (i + 1 < len) {
			out += BASE64_CHARS[(n >>> 6) & 63] + '=';
		} else {
			out += '==';
		}
	}
	return out;
}

function decodeBase64(input: string): Uint8Array | null {
	let cleaned = input.trim();
	// Strip PEM headers/footers if present
	if (cleaned.startsWith('-----BEGIN ')) {
		const lines = cleaned.split(/\r?\n/);
		cleaned = lines.filter((l) => !l.startsWith('-----BEGIN ') && !l.startsWith('-----END ')).join('');
	}
	// Remove whitespace
	cleaned = cleaned.replace(/\s+/g, '');
	if (cleaned.length === 0) return new Uint8Array(0);
	if (cleaned.length % 4 !== 0) return null;

	let pad = 0;
	if (cleaned.endsWith('==')) pad = 2;
	else if (cleaned.endsWith('=')) pad = 1;

	const outLen = (cleaned.length / 4) * 3 - pad;
	const out = new Uint8Array(outLen);
	let o = 0;
	for (let i = 0; i < cleaned.length; i += 4) {
		const c0 = cleaned.charCodeAt(i);
		const c1 = cleaned.charCodeAt(i + 1);
		const c2 = cleaned.charCodeAt(i + 2);
		const c3 = cleaned.charCodeAt(i + 3);
		const v0 = c0 < 128 ? BASE64_DECODE[c0] : -1;
		const v1 = c1 < 128 ? BASE64_DECODE[c1] : -1;
		const v2 = c2 === 61 ? 0 : (c2 < 128 ? BASE64_DECODE[c2] : -1);
		const v3 = c3 === 61 ? 0 : (c3 < 128 ? BASE64_DECODE[c3] : -1);
		if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
		const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
		if (o < outLen) out[o++] = (n >>> 16) & 0xff;
		if (o < outLen) out[o++] = (n >>> 8) & 0xff;
		if (o < outLen) out[o++] = n & 0xff;
	}
	return out;
}

function encodeHex(bytes: Uint8Array, raw: boolean, lineBreak: string): string {
	if (raw) {
		let out = '';
		for (let i = 0; i < bytes.length; i++) {
			out += bytes[i].toString(16).padStart(2, '0');
		}
		return out;
	}
	const lines: string[] = [];
	for (let i = 0; i < bytes.length; i += 16) {
		const parts: string[] = [];
		const end = Math.min(bytes.length, i + 16);
		for (let j = i; j < end; j++) {
			parts.push(bytes[j].toString(16).padStart(2, '0'));
		}
		lines.push(parts.join(' '));
	}
	return lines.join(lineBreak) + (lineBreak.length > 0 && lines.length > 0 ? lineBreak : '');
}

function decodeHex(input: string): Uint8Array | null {
	const cleaned = input.replace(/[\s:-]+/g, '');
	if (cleaned.length % 2 !== 0) return null;
	const out = new Uint8Array(cleaned.length / 2);
	for (let i = 0; i < out.length; i++) {
		const byte = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
		if (Number.isNaN(byte)) return null;
		out[i] = byte;
	}
	return out;
}

function formatUuidBytes(bytes: Uint8Array): string {
	const d1 = (
		(bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0
	).toString(16).padStart(8, '0');
	const d2 = (bytes[4] | (bytes[5] << 8)).toString(16).padStart(4, '0');
	const d3 = (bytes[6] | (bytes[7] << 8)).toString(16).padStart(4, '0');
	let d4a = '';
	for (let i = 8; i < 10; i++) d4a += bytes[i].toString(16).padStart(2, '0');
	let d4b = '';
	for (let i = 10; i < 16; i++) d4b += bytes[i].toString(16).padStart(2, '0');
	return `${d1}-${d2}-${d3}-${d4a}-${d4b}`;
}

function parseUuidString(str: string): Uint8Array | null {
	let s = str.trim();
	if (s.startsWith('{') && s.endsWith('}')) {
		s = s.slice(1, -1);
	}
	const m = /^([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})$/.exec(s);
	if (!m) return null;
	const out = new Uint8Array(16);
	const d1 = parseInt(m[1], 16) >>> 0;
	const d2 = parseInt(m[2], 16) & 0xffff;
	const d3 = parseInt(m[3], 16) & 0xffff;
	out[0] = d1 & 0xff;
	out[1] = (d1 >>> 8) & 0xff;
	out[2] = (d1 >>> 16) & 0xff;
	out[3] = (d1 >>> 24) & 0xff;
	out[4] = d2 & 0xff;
	out[5] = (d2 >>> 8) & 0xff;
	out[6] = d3 & 0xff;
	out[7] = (d3 >>> 8) & 0xff;
	const rest = m[4] + m[5];
	for (let i = 0; i < 8; i++) {
		out[8 + i] = parseInt(rest.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function sniffMimeType(url: string, data: Uint8Array | null, proposed: string): string {
	if (data && data.length >= 4) {
		if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
		if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
		if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'image/gif';
		if (data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46) return 'application/pdf';
		if (data[0] === 0x00 && data[1] === 0x61 && data[2] === 0x73 && data[3] === 0x6d) return 'application/wasm';
		if (data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) return 'application/zip';
		const headLen = Math.min(data.length, 64);
		let head = '';
		for (let i = 0; i < headLen; i++) head += String.fromCharCode(data[i]);
		const trimmed = head.trimStart().toLowerCase();
		if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html') || trimmed.startsWith('<head') || trimmed.startsWith('<body')) {
			return 'text/html';
		}
		if (trimmed.startsWith('<?xml')) return 'application/xml';
	}
	const lowerUrl = url.toLowerCase();
	if (lowerUrl.endsWith('.html') || lowerUrl.endsWith('.htm')) return 'text/html';
	if (lowerUrl.endsWith('.css')) return 'text/css';
	if (lowerUrl.endsWith('.js') || lowerUrl.endsWith('.mjs')) return 'application/javascript';
	if (lowerUrl.endsWith('.json')) return 'application/json';
	if (lowerUrl.endsWith('.png')) return 'image/png';
	if (lowerUrl.endsWith('.jpg') || lowerUrl.endsWith('.jpeg')) return 'image/jpeg';
	if (lowerUrl.endsWith('.svg')) return 'image/svg+xml';
	if (lowerUrl.endsWith('.wasm')) return 'application/wasm';
	if (lowerUrl.endsWith('.txt')) return 'text/plain';
	if (proposed.length > 0) return proposed;
	return 'application/octet-stream';
}

export class ModernWin32DllPack {
	private readonly imports: HleImportRegistry;
	private readonly userName: string;
	private readonly computerName: string;
	private readonly fallbackUserProfileDir: string;
	private readonly fallbackProfilesDir: string;
	private readonly fallbackAllUsersProfileDir: string;
	private readonly fallbackDefaultUserProfileDir: string;
	private readonly getEnv?: (name: string) => string | undefined;
	private readonly userAgent: string;
	private readonly hardwareConcurrency: number;
	private readonly setLastErrorCb?: (err: number) => void;
	private readonly getCurrentProcessIdCb?: () => number;
	private readonly getCurrentThreadIdCb?: () => number;
	private readonly getVirtualTimeOffsetMsCb?: () => number;
	private readonly advanceVirtualTimeMsCb?: (ms: number) => void;
	private readonly onYieldThreadCb?: () => void;
	private readonly onCondWaitCb?: (timeoutMs?: number) => Promise<void> | void;
	private readonly onCondSignalCb?: () => void;
	private readonly onThrowCxxExceptionCb?: (cpu: X86Cpu, typeNames: string[], message: string, source: string) => boolean;

	lastError = ERROR_SUCCESS;

	// Disjoint handle range from win32Hle / win3d / winNet / winPipes / liberntDlls
	private nextHandle = 0x6200_0004;
	private uuidPrngState = 0x5a17_c3b1;
	private uuidSeqCounter = 1;
	private dpapiNonceCounter = 1;
	private lastPerfCounter = 0n;

	private readonly comVtables = new Map<string, number>();
	private readonly comObjects = new Map<number, ComObjectState>();

	// SSPI state
	private readonly sspiCreds = new Set<number>();
	private readonly sspiContexts = new Set<number>();
	private secFuncTableA = 0;
	private secFuncTableW = 0;

	// crypt32 state
	private readonly certStores = new Map<number, CertStoreEntry>();
	private readonly certContexts = new Map<number, CertContextEntry>();
	private readonly certChains = new Set<number>();

	// ncrypt state
	private readonly ncryptProviders = new Map<number, NCryptProviderEntry>();
	private readonly ncryptKeys = new Map<number, NCryptKeyEntry>();

	// oleacc / uia state
	private readonly lresultTokens = new Map<number, number>();
	private readonly uiaIds = new Map<string, number>();
	private nextUiaId = 50000;

	// vcruntime / msvcp140 state
	private currentExceptionSlot = 0;
	private currentExceptionContextSlot = 0;
	private lastThrownException = 0;
	private readonly mutexLocks = new Map<number, number>();
	private readonly mutexThreadLocks = new Map<number, Map<number, number>>();
	private readonly mutexTypes = new Map<number, number>();
	private readonly condVars = new Set<number>();
	private nextLocaleId = 1;
	private readonly localeIds = new Map<number, number>();
	private defaultLocimp = 0;
	private locimpVtbl = 0;
	private falseStrPtr = 0;
	private trueStrPtr = 0;
	private emptyStrPtr = 0;
	private alignedDefaultResourceAddr = 0;

	constructor(options: ModernWin32DllPackOptions = {}) {
		this.imports = options.imports ?? new HleImportRegistry();
		this.userName = options.userName ?? CANONICAL_USER_NAME;
		this.computerName = options.computerName ?? 'VIBEOS';
		this.fallbackUserProfileDir = options.userProfileDir ?? `C:\\Users\\${this.userName}`;
		this.fallbackProfilesDir = options.profilesDir ?? 'C:\\Users';
		this.fallbackAllUsersProfileDir = options.allUsersProfileDir ?? 'C:\\ProgramData';
		this.fallbackDefaultUserProfileDir = options.defaultUserProfileDir ?? 'C:\\Users\\Default';
		this.getEnv = options.getEnv;
		this.userAgent =
			options.userAgent ??
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
		this.hardwareConcurrency = Math.max(1, options.hardwareConcurrency ?? 4);
		this.setLastErrorCb = options.setLastError;
		this.getCurrentProcessIdCb = options.getCurrentProcessId;
		this.getCurrentThreadIdCb = options.getCurrentThreadId;
		this.getVirtualTimeOffsetMsCb = options.getVirtualTimeOffsetMs;
		this.advanceVirtualTimeMsCb = options.advanceVirtualTimeMs;
		this.onYieldThreadCb = options.onYieldThread;
		this.onCondWaitCb = options.onCondWait;
		this.onCondSignalCb = options.onCondSignal;
		this.onThrowCxxExceptionCb = options.onThrowCxxException;
	}

	needsAsyncDispatch(dllName: string, funcName: string): boolean {
		if (funcName !== '_Cnd_wait' && funcName !== '_Cnd_timedwait') return false;
		if (!this.onCondWaitCb) return false;
		const dll = resolveApiSetDll(dllName).toLowerCase();
		return dll === 'msvcp140.dll' || dll === 'msvcp140_1.dll';
	}

	async dispatchAsync(cpu: X86Cpu, dllName: string, funcName: string): Promise<boolean> {
		if (!this.needsAsyncDispatch(dllName, funcName)) {
			return this.dispatch(cpu, dllName, funcName);
		}
		const mem = cpu.mem;
		const mtx = this.readArg(cpu, 1) >>> 0;
		const curTid = this.getCurrentTid();
		const savedDepth = mtx !== 0 ? this.releaseMutexForWait(mem, mtx, curTid) : 0;
		let timeoutMs: number | undefined;
		if (funcName === '_Cnd_timedwait') {
			const xt = this.readArg(cpu, 2);
			if (xt !== 0) {
				const sec = mem.readI64(xt);
				const nsec = mem.readI32(xt + 8);
				const targetMs = Number(sec) * 1000 + Math.floor(nsec / 1_000_000);
				const nowMs = Date.now() + (this.getVirtualTimeOffsetMsCb?.() ?? 0);
				const delta = targetMs - nowMs;
				if (Number.isFinite(delta)) {
					timeoutMs = Math.max(0, delta);
				}
			}
		}
		this.returnCdecl(cpu, 0);
		try {
			await this.onCondWaitCb?.(timeoutMs);
		} finally {
			if (mtx !== 0) {
				this.reacquireMutexAfterWait(mem, mtx, curTid, savedDepth);
			}
		}
		return true;
	}

	private getCurrentTid(): number {
		return (this.getCurrentThreadIdCb?.() ?? 0) >>> 0;
	}

	private syncMutexTotalDepth(mem: GuestMemory, mtx: number): number {
		const perTid = this.mutexThreadLocks.get(mtx);
		let total = 0;
		if (perTid) {
			for (const d of perTid.values()) {
				if (d > 0) total += d;
			}
		}
		this.mutexLocks.set(mtx, total);
		mem.writeU32(mtx, total >>> 0);
		return total;
	}

	private lockMutexForTid(mem: GuestMemory, mtx: number, tid: number): void {
		let perTid = this.mutexThreadLocks.get(mtx);
		if (!perTid) {
			perTid = new Map<number, number>();
			this.mutexThreadLocks.set(mtx, perTid);
		}
		perTid.set(tid, (perTid.get(tid) ?? 0) + 1);
		this.syncMutexTotalDepth(mem, mtx);
	}

	private ensureMutexOwnedByTid(mem: GuestMemory, mtx: number, tid: number): void {
		let perTid = this.mutexThreadLocks.get(mtx);
		if (!perTid) {
			perTid = new Map<number, number>();
			this.mutexThreadLocks.set(mtx, perTid);
		}
		if ((perTid.get(tid) ?? 0) <= 0) {
			perTid.set(tid, 1);
			this.syncMutexTotalDepth(mem, mtx);
		}
	}

	private releaseMutexForWait(mem: GuestMemory, mtx: number, tid: number): number {
		let perTid = this.mutexThreadLocks.get(mtx);
		const prevDepth = perTid?.get(tid) ?? 0;
		if (perTid && prevDepth > 0) {
			perTid.set(tid, 0);
			this.syncMutexTotalDepth(mem, mtx);
			return prevDepth;
		}
		if (!perTid) {
			perTid = new Map<number, number>();
			this.mutexThreadLocks.set(mtx, perTid);
		}
		// Fallback for locks acquired before an HLE1 snapshot restore (no per-tid entry yet).
		if (perTid.size === 0) {
			const fallbackDepth = this.mutexLocks.get(mtx) ?? mem.readU32(mtx);
			if (fallbackDepth > 0) {
				this.mutexLocks.set(mtx, 0);
				mem.writeU32(mtx, 0);
				return fallbackDepth;
			}
		}
		return 1;
	}

	private reacquireMutexAfterWait(mem: GuestMemory, mtx: number, tid: number, depth: number): void {
		let perTid = this.mutexThreadLocks.get(mtx);
		if (!perTid) {
			perTid = new Map<number, number>();
			this.mutexThreadLocks.set(mtx, perTid);
		}
		perTid.set(tid, Math.max(1, depth));
		this.syncMutexTotalDepth(mem, mtx);
	}

	private unlockMutexForTid(mem: GuestMemory, mtx: number, tid: number): void {
		const perTid = this.mutexThreadLocks.get(mtx);
		if (perTid && perTid.has(tid)) {
			const next = Math.max(0, (perTid.get(tid) ?? 0) - 1);
			perTid.set(tid, next);
			this.syncMutexTotalDepth(mem, mtx);
			return;
		}
		// Fallback for locks acquired before an HLE1 snapshot restore (no per-tid entry yet).
		if (!perTid || perTid.size === 0) {
			const depth = Math.max(0, (this.mutexLocks.get(mtx) ?? 1) - 1);
			this.mutexLocks.set(mtx, depth);
			mem.writeU32(mtx, depth >>> 0);
		}
	}

	private isMutexOwnedByTid(mem: GuestMemory, mtx: number, tid: number): boolean {
		const perTid = this.mutexThreadLocks.get(mtx);
		if (perTid && perTid.has(tid)) {
			return (perTid.get(tid) ?? 0) > 0;
		}
		return (this.mutexLocks.get(mtx) ?? mem.readU32(mtx)) > 0;
	}

	private get userProfileDir(): string {
		return this.getEnv?.('USERPROFILE') || this.fallbackUserProfileDir;
	}

	// the directory holding the user profiles is the parent of USERPROFILE when that is set
	private get profilesDir(): string {
		const env = this.getEnv?.('USERPROFILE');
		const cut = env ? env.lastIndexOf('\\') : -1;
		return cut > 2 ? env!.slice(0, cut) : this.fallbackProfilesDir;
	}

	private get allUsersProfileDir(): string {
		return this.getEnv?.('ALLUSERSPROFILE') || this.fallbackAllUsersProfileDir;
	}

	private get defaultUserProfileDir(): string {
		return this.getEnv?.('USERPROFILE') ? `${this.profilesDir}\\Default User` : this.fallbackDefaultUserProfileDir;
	}

	getImportRegistry(): HleImportRegistry {
		return this.imports;
	}

	recordThrownException(mem: GuestMemory, pObj: number): void {
		this.lastThrownException = pObj >>> 0;
		if (this.currentExceptionSlot !== 0) {
			mem.writeU32(this.currentExceptionSlot, this.lastThrownException);
		}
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

	private returnCdecl(cpu: X86Cpu, retVal: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = cpu.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private returnCdecl64(cpu: X86Cpu, retVal: bigint): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: bigint) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(BigInt.asUintN(64, retVal));
			return;
		}
		const retAddr = cpu.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		const u = BigInt.asUintN(64, retVal);
		cpu.eax = Number(u & 0xffff_ffffn) >>> 0;
		cpu.edx = Number((u >> 32n) & 0xffff_ffffn) >>> 0;
		cpu.eip = retAddr;
	}

	private initBasicStreambuf(mem: GuestMemory, self: number): void {
		mem.writeU32((self + 0x04) >>> 0, 0); // _Gfirst
		mem.writeU32((self + 0x08) >>> 0, 0); // _Pfirst
		mem.writeU32((self + 0x0c) >>> 0, (self + 0x04) >>> 0); // _IGfirst
		mem.writeU32((self + 0x10) >>> 0, (self + 0x08) >>> 0); // _IPfirst
		mem.writeU32((self + 0x14) >>> 0, 0); // _Gnext
		mem.writeU32((self + 0x18) >>> 0, 0); // _Pnext
		mem.writeU32((self + 0x1c) >>> 0, (self + 0x14) >>> 0); // _IGnext
		mem.writeU32((self + 0x20) >>> 0, (self + 0x18) >>> 0); // _IPnext
		mem.writeU32((self + 0x24) >>> 0, 0); // _Gcount
		mem.writeU32((self + 0x28) >>> 0, 0); // _Pcount
		mem.writeU32((self + 0x2c) >>> 0, (self + 0x24) >>> 0); // _IGcount
		mem.writeU32((self + 0x30) >>> 0, (self + 0x28) >>> 0); // _IPcount
	}

	private classicLocaleAddr = 0;
	private smanipNoopThunk = 0;
	private streambufXsputnStubAddr = 0;

	private ensureStreambufXsputnStub(mem: GuestMemory): number {
		if (this.streambufXsputnStubAddr === 0) {
			// __thiscall int64 xsputn(this=ecx, const char* ptr, int64 count):
			// writes inline while put area has room and calls vtable[+0x0c] (overflow)
			// when full/empty.
			const code = new Uint8Array([
				0x53, 0x56, 0x57, 0x55, 0x89, 0xcb, 0x8b, 0x74, 0x24, 0x14, 0x8b, 0x7c, 0x24, 0x18, 0x31, 0xed,
				0x85, 0xf6, 0x74, 0x3e, 0x85, 0xff, 0x7e, 0x3a, 0x8b, 0x43, 0x20, 0x85, 0xc0, 0x74, 0x1e, 0x8b,
				0x53, 0x30, 0x85, 0xd2, 0x74, 0x17, 0x8b, 0x08, 0x85, 0xc9, 0x74, 0x11, 0x83, 0x3a, 0x00, 0x7e,
				0x0c, 0x50, 0x8a, 0x06, 0x88, 0x01, 0x58, 0xff, 0x00, 0xff, 0x0a, 0xeb, 0x10, 0x0f, 0xb6, 0x06,
				0x50, 0x89, 0xd9, 0x8b, 0x03, 0xff, 0x50, 0x0c, 0x83, 0xf8, 0xff, 0x74, 0x05, 0x46, 0x4f, 0x45,
				0xeb, 0xc2, 0x89, 0xe8, 0x31, 0xd2, 0x5d, 0x5f, 0x5e, 0x5b, 0xc2, 0x0c, 0x00,
			]);
			const stubAddr = mem.virtualAlloc(
				0,
				0x1000,
				0x3000 /* MEM_COMMIT | MEM_RESERVE */,
				0x04 /* PAGE_READWRITE */,
			);
			if (stubAddr !== 0) {
				mem.writeBytes(stubAddr, code);
				mem.virtualProtect(stubAddr, 0x1000, 0x20 /* PAGE_EXECUTE_READ */);
				this.streambufXsputnStubAddr = stubAddr;
			} else {
				this.streambufXsputnStubAddr = mem.heapAlloc(code.length, false);
				mem.writeBytes(this.streambufXsputnStubAddr, code);
			}
		}
		return this.streambufXsputnStubAddr;
	}

	private ensureClassicLocale(mem: GuestMemory): number {
		if (this.classicLocaleAddr === 0) {
			if (this.defaultLocimp === 0) {
				this.defaultLocimp = this.allocLocimp(mem);
			}
			this.classicLocaleAddr = mem.heapAlloc(16, true);
			mem.writeU32(this.classicLocaleAddr + 0, this.defaultLocimp);
			mem.writeU32(this.classicLocaleAddr + 4, this.defaultLocimp);
		}
		return this.classicLocaleAddr;
	}

	private registerComVtable(
		mem: GuestMemory,
		dllName: string,
		ifaceName: string,
		methods: readonly string[],
	): number {
		const key = `${dllName}!${ifaceName}`;
		const cached = this.comVtables.get(key);
		if (cached !== undefined) return cached;
		const vtableAddr = mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register(dllName, `${ifaceName}::${methods[i]}`);
			mem.writeU32(vtableAddr + i * 4, entry.thunkAddr);
		}
		this.comVtables.set(key, vtableAddr);
		return vtableAddr;
	}

	private allocComObject(mem: GuestMemory, vtableAddr: number, extra: Partial<ComObjectState> = {}): number {
		const obj = mem.heapAlloc(16, true);
		mem.writeU32(obj, vtableAddr);
		mem.writeU32(obj + 4, 1);
		this.comObjects.set(obj, { refCount: 1, ...extra });
		return obj;
	}

	private nextRandomByte(): number {
		let s = this.uuidPrngState >>> 0;
		s ^= (s << 13) >>> 0;
		s ^= s >>> 17;
		s ^= (s << 5) >>> 0;
		this.uuidPrngState = s >>> 0;
		return s & 0xff;
	}

	private writeStringWithLen(
		mem: GuestMemory,
		bufPtr: number,
		lenPtr: number,
		text: string,
		wide: boolean,
		includeNulOnSuccess: boolean,
		tooSmallErr: number,
	): boolean {
		if (lenPtr === 0) {
			this.setLastError(ERROR_INVALID_PARAMETER);
			return false;
		}
		const needed = text.length + 1;
		const avail = mem.readU32(lenPtr);
		if (bufPtr === 0 || avail < needed) {
			mem.writeU32(lenPtr, needed);
			this.setLastError(tooSmallErr);
			return false;
		}
		if (wide) {
			mem.writeWString(bufPtr, text, avail);
		} else {
			mem.writeCString(bufPtr, text, avail);
		}
		mem.writeU32(lenPtr, includeNulOnSuccess ? needed : text.length);
		this.setLastError(ERROR_SUCCESS);
		return true;
	}

	/**
	 * Synchronous HRT dispatcher for Modern Win32 & Supermium DLLs.
	 * Returns true if the call was handled, false otherwise.
	 */
	dispatch(cpu: X86Cpu, dllName: string, fnName: string): boolean {
		const dll = normalizeDllKey(dllName);
		switch (dll) {
			case 'rpcrt4':
				return this.dispatchRpcrt4(cpu, fnName);
			case 'secur32':
			case 'sspicli':
				return this.dispatchSecur32(cpu, fnName);
			case 'crypt32':
				return this.dispatchCrypt32(cpu, fnName);
			case 'ncrypt':
				return this.dispatchNCrypt(cpu, fnName);
			case 'userenv':
				return this.dispatchUserenv(cpu, fnName);
			case 'cfgmgr32':
				return this.dispatchCfgmgr32(cpu, fnName);
			case 'propsys':
				return this.dispatchPropsys(cpu, fnName);
			case 'urlmon':
				return this.dispatchUrlmon(cpu, fnName);
			case 'oleacc':
				return this.dispatchOleacc(cpu, fnName);
			case 'uiautomationcore':
				return this.dispatchUiautomationcore(cpu, fnName);
			case 'hid':
				return this.dispatchHid(cpu, fnName);
			case 'vcruntime140':
			case 'vcruntime140_1':
			case 'msvcp140':
			case 'msvcp140_1':
				return this.dispatchVcruntime(cpu, fnName);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. rpcrt4.dll
	// =========================================================================
	private dispatchRpcrt4(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'UuidCreate': {
				const uuidPtr = this.readArg(cpu, 0);
				if (uuidPtr === 0) {
					this.returnStdcall(cpu, RPC_S_INVALID_ARG, 1);
					return true;
				}
				const bytes = new Uint8Array(16);
				for (let i = 0; i < 16; i++) bytes[i] = this.nextRandomByte();
				// Version 4 (random) and RFC 4122 variant 10xxxxxx
				bytes[7] = (bytes[7] & 0x0f) | 0x40;
				bytes[8] = (bytes[8] & 0x3f) | 0x80;
				mem.writeBytes(uuidPtr, bytes);
				this.returnStdcall(cpu, RPC_S_OK, 1);
				return true;
			}
			case 'UuidCreateSequential': {
				const uuidPtr = this.readArg(cpu, 0);
				if (uuidPtr === 0) {
					this.returnStdcall(cpu, RPC_S_INVALID_ARG, 1);
					return true;
				}
				const seq = this.uuidSeqCounter++;
				const now = Date.now();
				const bytes = new Uint8Array(16);
				const timeLow = ((now * 10000 + seq) >>> 0);
				bytes[0] = timeLow & 0xff;
				bytes[1] = (timeLow >>> 8) & 0xff;
				bytes[2] = (timeLow >>> 16) & 0xff;
				bytes[3] = (timeLow >>> 24) & 0xff;
				bytes[4] = seq & 0xff;
				bytes[5] = (seq >>> 8) & 0xff;
				bytes[6] = (seq >>> 16) & 0xff;
				bytes[7] = 0x10 | ((seq >>> 24) & 0x0f); // Version 1
				bytes[8] = 0x80 | (seq & 0x3f);
				bytes[9] = 0x01;
				// Deterministic virtual node ID
				bytes[10] = 0x56;
				bytes[11] = 0x49;
				bytes[12] = 0x42;
				bytes[13] = 0x45;
				bytes[14] = 0x4f;
				bytes[15] = 0x53;
				mem.writeBytes(uuidPtr, bytes);
				this.returnStdcall(cpu, RPC_S_OK, 1);
				return true;
			}
			case 'UuidToStringA':
			case 'UuidToStringW': {
				const uuidPtr = this.readArg(cpu, 0);
				const outPtr = this.readArg(cpu, 1);
				if (outPtr === 0) {
					this.returnStdcall(cpu, RPC_S_INVALID_ARG, 2);
					return true;
				}
				const bytes = uuidPtr !== 0 ? mem.readBytes(uuidPtr, 16) : new Uint8Array(16);
				const str = formatUuidBytes(bytes);
				const wide = fn === 'UuidToStringW';
				const buf = mem.heapAlloc(wide ? (str.length + 1) * 2 : str.length + 1, true);
				if (buf === 0) {
					this.returnStdcall(cpu, RPC_S_OUT_OF_MEMORY, 2);
					return true;
				}
				if (wide) mem.writeWString(buf, str);
				else mem.writeCString(buf, str);
				mem.writeU32(outPtr, buf);
				this.returnStdcall(cpu, RPC_S_OK, 2);
				return true;
			}
			case 'RpcStringFreeA':
			case 'RpcStringFreeW': {
				const strPtrPtr = this.readArg(cpu, 0);
				if (strPtrPtr !== 0) {
					const ptr = mem.readU32(strPtrPtr);
					if (ptr !== 0) {
						mem.heapFree(ptr);
						mem.writeU32(strPtrPtr, 0);
					}
				}
				this.returnStdcall(cpu, RPC_S_OK, 1);
				return true;
			}
			case 'UuidFromStringA':
			case 'UuidFromStringW': {
				const strPtr = this.readArg(cpu, 0);
				const uuidPtr = this.readArg(cpu, 1);
				if (uuidPtr === 0) {
					this.returnStdcall(cpu, RPC_S_INVALID_ARG, 2);
					return true;
				}
				if (strPtr === 0) {
					mem.zero(uuidPtr, 16);
					this.returnStdcall(cpu, RPC_S_OK, 2);
					return true;
				}
				const text = fn === 'UuidFromStringW' ? mem.readWString(strPtr, 128) : mem.readCString(strPtr, 128);
				const parsed = parseUuidString(text);
				if (!parsed) {
					this.returnStdcall(cpu, RPC_S_INVALID_STRING_UUID, 2);
					return true;
				}
				mem.writeBytes(uuidPtr, parsed);
				this.returnStdcall(cpu, RPC_S_OK, 2);
				return true;
			}
			case 'UuidEqual': {
				const u1 = this.readArg(cpu, 0);
				const u2 = this.readArg(cpu, 1);
				const statusPtr = this.readArg(cpu, 2);
				if (statusPtr !== 0) mem.writeU32(statusPtr, RPC_S_OK);
				const b1 = u1 !== 0 ? mem.readBytes(u1, 16) : new Uint8Array(16);
				const b2 = u2 !== 0 ? mem.readBytes(u2, 16) : new Uint8Array(16);
				let equal = 1;
				for (let i = 0; i < 16; i++) {
					if (b1[i] !== b2[i]) {
						equal = 0;
						break;
					}
				}
				this.returnStdcall(cpu, equal, 3);
				return true;
			}
			case 'UuidIsNil': {
				const u = this.readArg(cpu, 0);
				const statusPtr = this.readArg(cpu, 1);
				if (statusPtr !== 0) mem.writeU32(statusPtr, RPC_S_OK);
				if (u === 0) {
					this.returnStdcall(cpu, 1, 2);
					return true;
				}
				const bytes = mem.readBytes(u, 16);
				let isNil = 1;
				for (let i = 0; i < 16; i++) {
					if (bytes[i] !== 0) {
						isNil = 0;
						break;
					}
				}
				this.returnStdcall(cpu, isNil, 2);
				return true;
			}
			case 'UuidCompare': {
				const u1 = this.readArg(cpu, 0);
				const u2 = this.readArg(cpu, 1);
				const statusPtr = this.readArg(cpu, 2);
				if (statusPtr !== 0) mem.writeU32(statusPtr, RPC_S_OK);
				const b1 = u1 !== 0 ? mem.readBytes(u1, 16) : new Uint8Array(16);
				const b2 = u2 !== 0 ? mem.readBytes(u2, 16) : new Uint8Array(16);
				const cmp32 = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
				const d1a = (b1[0] | (b1[1] << 8) | (b1[2] << 16) | (b1[3] << 24)) >>> 0;
				const d1b = (b2[0] | (b2[1] << 8) | (b2[2] << 16) | (b2[3] << 24)) >>> 0;
				let res = cmp32(d1a, d1b);
				if (res === 0) res = cmp32(b1[4] | (b1[5] << 8), b2[4] | (b2[5] << 8));
				if (res === 0) res = cmp32(b1[6] | (b1[7] << 8), b2[6] | (b2[7] << 8));
				for (let i = 8; i < 16 && res === 0; i++) {
					res = cmp32(b1[i], b2[i]);
				}
				this.returnStdcall(cpu, res >>> 0, 3);
				return true;
			}
			case 'RpcBindingSetOption': {
				// RPC_STATUS RpcBindingSetOption(RPC_BINDING_HANDLE hBinding, unsigned long option, ULONG_PTR optionValue)
				this.returnStdcall(cpu, RPC_S_OK, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2. secur32.dll / sspicli.dll
	// =========================================================================
	private writeSecPkgInfo(mem: GuestMemory, addr: number, pkg: SecPackageDef, wide: boolean): void {
		const nameAddr = wide ? mem.allocStaticStringW(pkg.name) : mem.allocStaticStringA(pkg.name);
		const commentAddr = wide ? mem.allocStaticStringW(pkg.comment) : mem.allocStaticStringA(pkg.comment);
		mem.writeU32(addr + 0x00, pkg.capabilities);
		mem.writeU16(addr + 0x04, 1); // wVersion
		mem.writeU16(addr + 0x06, pkg.rpcId);
		mem.writeU32(addr + 0x08, pkg.maxToken);
		mem.writeU32(addr + 0x0c, nameAddr);
		mem.writeU32(addr + 0x10, commentAddr);
	}

	private buildSecurityFunctionTable(mem: GuestMemory, wide: boolean): number {
		if (wide && this.secFuncTableW !== 0) return this.secFuncTableW;
		if (!wide && this.secFuncTableA !== 0) return this.secFuncTableA;
		const suffix = wide ? 'W' : 'A';
		const tableAddr = mem.heapAlloc(28 * 4, true);
		mem.writeU32(tableAddr + 0x00, 1); // SECURITY_SUPPORT_PROVIDER_INTERFACE_VERSION
		const slotNames: Array<[number, string]> = [
			[1, `EnumerateSecurityPackages${suffix}`],
			[3, `AcquireCredentialsHandle${suffix}`],
			[4, 'FreeCredentialsHandle'],
			[6, `InitializeSecurityContext${suffix}`],
			[9, 'DeleteSecurityContext'],
			[16, 'FreeContextBuffer'],
			[17, `QuerySecurityPackageInfo${suffix}`],
		];
		for (const [slot, name] of slotNames) {
			const entry = this.imports.register('secur32.dll', name);
			mem.writeU32(tableAddr + slot * 4, entry.thunkAddr);
		}
		if (wide) this.secFuncTableW = tableAddr;
		else this.secFuncTableA = tableAddr;
		return tableAddr;
	}

	private dispatchSecur32(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'AcquireCredentialsHandleA':
			case 'AcquireCredentialsHandleW': {
				const phCredential = this.readArg(cpu, 7);
				const ptsExpiry = this.readArg(cpu, 8);
				if (phCredential === 0) {
					this.returnStdcall(cpu, SEC_E_INVALID_HANDLE, 9);
					return true;
				}
				const handle = this.allocHandle();
				this.sspiCreds.add(handle);
				mem.writeU32(phCredential, handle);
				mem.writeU32(phCredential + 4, 0x0001_0000);
				if (ptsExpiry !== 0) {
					mem.writeU64(ptsExpiry, 0x7fff_ffff_ffff_ffffn);
				}
				this.returnStdcall(cpu, SEC_E_OK, 9);
				return true;
			}
			case 'InitializeSecurityContextA':
			case 'InitializeSecurityContextW': {
				const fContextReq = this.readArg(cpu, 3);
				const phNewContext = this.readArg(cpu, 8);
				const pfContextAttr = this.readArg(cpu, 10);
				const ptsExpiry = this.readArg(cpu, 11);
				if (phNewContext !== 0) {
					const ctx = this.allocHandle();
					this.sspiContexts.add(ctx);
					mem.writeU32(phNewContext, ctx);
					mem.writeU32(phNewContext + 4, 0x0002_0000);
				}
				if (pfContextAttr !== 0) mem.writeU32(pfContextAttr, fContextReq);
				if (ptsExpiry !== 0) mem.writeU64(ptsExpiry, 0x7fff_ffff_ffff_ffffn);
				this.returnStdcall(cpu, SEC_E_OK, 12);
				return true;
			}
			case 'DeleteSecurityContext': {
				const phContext = this.readArg(cpu, 0);
				if (phContext !== 0) {
					this.sspiContexts.delete(mem.readU32(phContext));
				}
				this.returnStdcall(cpu, SEC_E_OK, 1);
				return true;
			}
			case 'FreeCredentialsHandle': {
				const phCredential = this.readArg(cpu, 0);
				if (phCredential !== 0) {
					this.sspiCreds.delete(mem.readU32(phCredential));
				}
				this.returnStdcall(cpu, SEC_E_OK, 1);
				return true;
			}
			case 'FreeContextBuffer': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				this.returnStdcall(cpu, SEC_E_OK, 1);
				return true;
			}
			case 'QuerySecurityPackageInfoA':
			case 'QuerySecurityPackageInfoW': {
				const namePtr = this.readArg(cpu, 0);
				const ppInfo = this.readArg(cpu, 1);
				if (namePtr === 0 || ppInfo === 0) {
					this.returnStdcall(cpu, SEC_E_SECPKG_NOT_FOUND, 2);
					return true;
				}
				const wide = fn === 'QuerySecurityPackageInfoW';
				const name = wide ? mem.readWString(namePtr, 256) : mem.readCString(namePtr, 256);
				const lower = name.toLowerCase();
				const pkg = SECURITY_PACKAGES.find((p) => p.name.toLowerCase() === lower);
				if (!pkg) {
					this.returnStdcall(cpu, SEC_E_SECPKG_NOT_FOUND, 2);
					return true;
				}
				const buf = mem.heapAlloc(20, true);
				if (buf === 0) {
					this.returnStdcall(cpu, SEC_E_INSUFFICIENT_MEMORY, 2);
					return true;
				}
				this.writeSecPkgInfo(mem, buf, pkg, wide);
				mem.writeU32(ppInfo, buf);
				this.returnStdcall(cpu, SEC_E_OK, 2);
				return true;
			}
			case 'EnumerateSecurityPackagesA':
			case 'EnumerateSecurityPackagesW': {
				const pcPackages = this.readArg(cpu, 0);
				const ppPackageInfo = this.readArg(cpu, 1);
				const wide = fn === 'EnumerateSecurityPackagesW';
				const count = SECURITY_PACKAGES.length;
				const buf = mem.heapAlloc(count * 20, true);
				if (buf === 0) {
					this.returnStdcall(cpu, SEC_E_INSUFFICIENT_MEMORY, 2);
					return true;
				}
				for (let i = 0; i < count; i++) {
					this.writeSecPkgInfo(mem, buf + i * 20, SECURITY_PACKAGES[i], wide);
				}
				if (pcPackages !== 0) mem.writeU32(pcPackages, count);
				if (ppPackageInfo !== 0) mem.writeU32(ppPackageInfo, buf);
				this.returnStdcall(cpu, SEC_E_OK, 2);
				return true;
			}
			case 'GetUserNameExA':
			case 'GetUserNameExW': {
				const nameFormat = this.readArg(cpu, 0);
				const bufPtr = this.readArg(cpu, 1);
				const sizePtr = this.readArg(cpu, 2);
				const wide = fn === 'GetUserNameExW';
				let formatted: string;
				switch (nameFormat) {
					case 3: // NameDisplay
						formatted = this.userName;
						break;
					case 8: // NameUserPrincipal
						formatted = `${this.userName.toLowerCase()}@${this.computerName.toLowerCase()}.local`;
						break;
					default: // NameSamCompatible (2) and others
						formatted = `${this.computerName}\\${this.userName}`;
						break;
				}
				const ok = this.writeStringWithLen(mem, bufPtr, sizePtr, formatted, wide, false, ERROR_MORE_DATA);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}
			case 'CompleteAuthToken': {
				const phContext = this.readArg(cpu, 0);
				if (phContext === 0) {
					this.returnStdcall(cpu, SEC_E_INVALID_HANDLE, 2);
					return true;
				}
				this.returnStdcall(cpu, SEC_E_OK, 2);
				return true;
			}
			case 'InitSecurityInterfaceA':
			case 'InitSecurityInterfaceW': {
				const wide = fn === 'InitSecurityInterfaceW';
				const table = this.buildSecurityFunctionTable(mem, wide);
				this.returnStdcall(cpu, table, 0);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 3. crypt32.dll
	// =========================================================================
	private createCertContextInternal(
		mem: GuestMemory,
		encodingType: number,
		encodedBytes: Uint8Array,
		storeHandle: number,
		subjectName = 'vibeOS Root CA G1',
		issuerName = 'vibeOS Root CA G1',
	): CertContextEntry {
		const encodedAddr = mem.heapAlloc(Math.max(1, encodedBytes.length), true);
		mem.writeBytes(encodedAddr, encodedBytes);
		// Minimal CERT_INFO (112 bytes zeroed with dwVersion = 2)
		const certInfoAddr = mem.heapAlloc(112, true);
		mem.writeU32(certInfoAddr, 2);
		// CERT_CONTEXT (20 bytes)
		const addr = mem.heapAlloc(20, true);
		mem.writeU32(addr + 0x00, encodingType || X509_ASN_ENCODING);
		mem.writeU32(addr + 0x04, encodedAddr);
		mem.writeU32(addr + 0x08, encodedBytes.length);
		mem.writeU32(addr + 0x0c, certInfoAddr);
		mem.writeU32(addr + 0x10, storeHandle);
		const entry: CertContextEntry = {
			addr,
			encodingType: encodingType || X509_ASN_ENCODING,
			encodedAddr,
			encodedLen: encodedBytes.length,
			certInfoAddr,
			storeHandle,
			subjectName,
			issuerName,
			refCount: 1,
		};
		this.certContexts.set(addr, entry);
		return entry;
	}

	private freeCertContextInternal(mem: GuestMemory, addr: number): void {
		const entry = this.certContexts.get(addr);
		if (!entry) return;
		entry.refCount--;
		if (entry.refCount <= 0) {
			this.certContexts.delete(addr);
			mem.heapFree(entry.encodedAddr);
			mem.heapFree(entry.certInfoAddr);
			mem.heapFree(entry.addr);
		}
	}

	private openCertStoreInternal(mem: GuestMemory, name: string): number {
		const handle = this.allocHandle();
		const certs: CertContextEntry[] = [];
		const upper = name.toUpperCase();
		if (upper === 'ROOT' || upper === 'CA' || upper === 'TRUST') {
			certs.push(this.createCertContextInternal(mem, X509_ASN_ENCODING, DEFAULT_ROOT_CERT_BYTES, handle));
		}
		this.certStores.set(handle, { handle, name, certs });
		return handle;
	}

	private dispatchCrypt32(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'CertOpenSystemStoreA':
			case 'CertOpenSystemStoreW': {
				const namePtr = this.readArg(cpu, 1);
				const name = namePtr !== 0
					? (fn === 'CertOpenSystemStoreW' ? mem.readWString(namePtr, 256) : mem.readCString(namePtr, 256))
					: 'MY';
				const handle = this.openCertStoreInternal(mem, name);
				this.returnStdcall(cpu, handle, 2);
				return true;
			}
			case 'CertOpenStore': {
				const pvPara = this.readArg(cpu, 4);
				const name = pvPara >= 0x10000 ? mem.readWString(pvPara, 128) : 'MEMORY';
				const handle = this.openCertStoreInternal(mem, name || 'MEMORY');
				this.returnStdcall(cpu, handle, 5);
				return true;
			}
			case 'CertCloseStore': {
				const handle = this.readArg(cpu, 0);
				const store = this.certStores.get(handle);
				if (store) {
					for (const cert of store.certs) {
						this.freeCertContextInternal(mem, cert.addr);
					}
					this.certStores.delete(handle);
				}
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'CertEnumCertificatesInStore': {
				const handle = this.readArg(cpu, 0);
				const prevPtr = this.readArg(cpu, 1);
				const store = this.certStores.get(handle);
				if (!store || store.certs.length === 0) {
					if (prevPtr !== 0) this.freeCertContextInternal(mem, prevPtr);
					this.setLastError(CRYPT_E_NOT_FOUND);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				let nextIdx = 0;
				if (prevPtr !== 0) {
					const prevIdx = store.certs.findIndex((c) => c.addr === prevPtr);
					this.freeCertContextInternal(mem, prevPtr);
					nextIdx = prevIdx >= 0 ? prevIdx + 1 : store.certs.length;
				}
				if (nextIdx >= store.certs.length) {
					this.setLastError(CRYPT_E_NOT_FOUND);
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const next = store.certs[nextIdx];
				next.refCount++;
				this.returnStdcall(cpu, next.addr, 2);
				return true;
			}
			case 'CertFindCertificateInStore': {
				const handle = this.readArg(cpu, 0);
				const findType = this.readArg(cpu, 3);
				const prevPtr = this.readArg(cpu, 5);
				const store = this.certStores.get(handle);
				if (prevPtr !== 0) this.freeCertContextInternal(mem, prevPtr);
				if (!store || store.certs.length === 0) {
					this.setLastError(CRYPT_E_NOT_FOUND);
					this.returnStdcall(cpu, 0, 6);
					return true;
				}
				// CERT_FIND_ANY (0) returns first/next certificate; other find types return not found if no prev match
				if (findType === 0) {
					const idx = prevPtr !== 0 ? store.certs.findIndex((c) => c.addr === prevPtr) + 1 : 0;
					if (idx >= 0 && idx < store.certs.length) {
						const cert = store.certs[idx];
						cert.refCount++;
						this.returnStdcall(cpu, cert.addr, 6);
						return true;
					}
				}
				this.setLastError(CRYPT_E_NOT_FOUND);
				this.returnStdcall(cpu, 0, 6);
				return true;
			}
			case 'CertGetCertificateChain': {
				const ppChainContext = this.readArg(cpu, 7);
				if (ppChainContext === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 8);
					return true;
				}
				const chainAddr = mem.heapAlloc(40, true);
				mem.writeU32(chainAddr + 0x00, 40); // cbSize
				mem.writeU32(chainAddr + 0x04, 0); // TrustStatus.dwErrorStatus = CERT_TRUST_NO_ERROR
				mem.writeU32(chainAddr + 0x08, 0); // TrustStatus.dwInfoStatus
				this.certChains.add(chainAddr);
				mem.writeU32(ppChainContext, chainAddr);
				this.returnStdcall(cpu, 1, 8);
				return true;
			}
			case 'CertVerifyCertificateChainPolicy': {
				const pPolicyStatus = this.readArg(cpu, 3);
				if (pPolicyStatus !== 0) {
					mem.writeU32(pPolicyStatus + 0x04, 0); // dwError = 0
					mem.writeU32(pPolicyStatus + 0x08, 0xffff_ffff); // lChainIndex = -1
					mem.writeU32(pPolicyStatus + 0x0c, 0xffff_ffff); // lElementIndex = -1
				}
				this.returnStdcall(cpu, 1, 4);
				return true;
			}
			case 'CertFreeCertificateChain': {
				const chainAddr = this.readArg(cpu, 0);
				if (chainAddr !== 0 && this.certChains.delete(chainAddr)) {
					mem.heapFree(chainAddr);
				}
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'CertCreateCertificateContext': {
				const encodingType = this.readArg(cpu, 0);
				const pbCertEncoded = this.readArg(cpu, 1);
				const cbCertEncoded = this.readArg(cpu, 2);
				if (pbCertEncoded === 0 || cbCertEncoded === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const bytes = mem.readBytes(pbCertEncoded, cbCertEncoded);
				const entry = this.createCertContextInternal(mem, encodingType, bytes, 0);
				this.returnStdcall(cpu, entry.addr, 3);
				return true;
			}
			case 'CertFreeCertificateContext': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.freeCertContextInternal(mem, ptr);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'CertDuplicateCertificateContext': {
				const ptr = this.readArg(cpu, 0);
				const entry = this.certContexts.get(ptr);
				if (entry) entry.refCount++;
				this.returnStdcall(cpu, ptr, 1);
				return true;
			}
			case 'CertGetNameStringA':
			case 'CertGetNameStringW': {
				const pCertContext = this.readArg(cpu, 0);
				const dwFlags = this.readArg(cpu, 2);
				const pszNameString = this.readArg(cpu, 4);
				const cchNameString = this.readArg(cpu, 5);
				const wide = fn === 'CertGetNameStringW';
				const entry = this.certContexts.get(pCertContext);
				const isIssuer = (dwFlags & 1) !== 0;
				const name = entry ? (isIssuer ? entry.issuerName : entry.subjectName) : 'vibeOS Certificate';
				const needed = name.length + 1;
				if (pszNameString === 0 || cchNameString === 0) {
					this.returnStdcall(cpu, needed, 6);
					return true;
				}
				const written = wide
					? mem.writeWString(pszNameString, name, cchNameString)
					: mem.writeCString(pszNameString, name, cchNameString);
				this.returnStdcall(cpu, written + 1, 6);
				return true;
			}
			case 'CryptProtectData': {
				const pDataIn = this.readArg(cpu, 0);
				const szDataDescr = this.readArg(cpu, 1);
				const pOptionalEntropy = this.readArg(cpu, 2);
				const pDataOut = this.readArg(cpu, 6);
				if (pDataIn === 0 || pDataOut === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const inLen = mem.readU32(pDataIn);
				const inPtr = mem.readU32(pDataIn + 4);
				const plain = inLen > 0 && inPtr !== 0 ? mem.readBytes(inPtr, inLen) : new Uint8Array(0);
				const descr = szDataDescr !== 0 ? mem.readWString(szDataDescr, 1024) : '';
				const entropy = this.readBlob(mem, pOptionalEntropy);

				// Envelope: [8 magic][4 nonce][4 descrByteLen][descr UTF-16LE][4 plainLen][cipher][4 mac]
				const nonce = (this.dpapiNonceCounter++ * 0x45d9f3b) >>> 0;
				const keySeed = (DPAPI_MASTER_SEED ^ nonce ^ fnv1a32(entropy)) >>> 0;
				const cipher = xorKeystream(plain, keySeed);
				const descrByteLen = descr.length * 2;
				const totalLen = 8 + 4 + 4 + descrByteLen + 4 + cipher.length + 4;
				const blob = new Uint8Array(totalLen);
				const dv = new DataView(blob.buffer);
				blob.set(DPAPI_MAGIC, 0);
				dv.setUint32(8, nonce, true);
				dv.setUint32(12, descrByteLen, true);
				for (let i = 0; i < descr.length; i++) {
					dv.setUint16(16 + i * 2, descr.charCodeAt(i), true);
				}
				const payloadOffset = 16 + descrByteLen;
				dv.setUint32(payloadOffset, plain.length, true);
				blob.set(cipher, payloadOffset + 4);
				const mac = fnv1a32(blob.subarray(0, totalLen - 4), keySeed);
				dv.setUint32(totalLen - 4, mac, true);

				const outBuf = mem.heapAlloc(totalLen, false);
				if (outBuf === 0) {
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				mem.writeBytes(outBuf, blob);
				mem.writeU32(pDataOut, totalLen);
				mem.writeU32(pDataOut + 4, outBuf);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'CryptUnprotectData': {
				const pDataIn = this.readArg(cpu, 0);
				const ppszDataDescr = this.readArg(cpu, 1);
				const pOptionalEntropy = this.readArg(cpu, 2);
				const pDataOut = this.readArg(cpu, 6);
				if (pDataIn === 0 || pDataOut === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const blob = this.readBlob(mem, pDataIn);
				if (blob.length < 24) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				for (let i = 0; i < DPAPI_MAGIC.length; i++) {
					if (blob[i] !== DPAPI_MAGIC[i]) {
						this.setLastError(ERROR_INVALID_DATA);
						this.returnStdcall(cpu, 0, 7);
						return true;
					}
				}
				const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
				const nonce = dv.getUint32(8, true);
				const descrByteLen = dv.getUint32(12, true);
				if (16 + descrByteLen + 8 > blob.length) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const entropy = this.readBlob(mem, pOptionalEntropy);
				const keySeed = (DPAPI_MASTER_SEED ^ nonce ^ fnv1a32(entropy)) >>> 0;
				const expectedMac = fnv1a32(blob.subarray(0, blob.length - 4), keySeed);
				const storedMac = dv.getUint32(blob.length - 4, true);
				if (expectedMac !== storedMac) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const payloadOffset = 16 + descrByteLen;
				const plainLen = dv.getUint32(payloadOffset, true);
				if (payloadOffset + 4 + plainLen + 4 !== blob.length) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const cipher = blob.subarray(payloadOffset + 4, payloadOffset + 4 + plainLen);
				const plain = xorKeystream(cipher, keySeed);

				const outBuf = mem.heapAlloc(Math.max(1, plain.length), false);
				if (plain.length > 0) mem.writeBytes(outBuf, plain);
				mem.writeU32(pDataOut, plain.length);
				mem.writeU32(pDataOut + 4, outBuf);

				if (ppszDataDescr !== 0) {
					let descr = '';
					const charCount = descrByteLen >>> 1;
					for (let i = 0; i < charCount; i++) {
						descr += String.fromCharCode(dv.getUint16(16 + i * 2, true));
					}
					const descrAddr = mem.heapAlloc((descr.length + 1) * 2, true);
					mem.writeWString(descrAddr, descr);
					mem.writeU32(ppszDataDescr, descrAddr);
				}
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'CryptStringToBinaryA':
			case 'CryptStringToBinaryW': {
				const pszString = this.readArg(cpu, 0);
				const cchString = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2);
				const pbBinary = this.readArg(cpu, 3);
				const pcbBinary = this.readArg(cpu, 4);
				const pdwSkip = this.readArg(cpu, 5);
				const pdwFlags = this.readArg(cpu, 6);
				if (pszString === 0 || pcbBinary === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				const wide = fn === 'CryptStringToBinaryW';
				const rawText = wide
					? mem.readWString(pszString, cchString > 0 ? cchString : 65536)
					: mem.readCString(pszString, cchString > 0 ? cchString : 65536);
				const text = cchString > 0 ? rawText.slice(0, cchString) : rawText;

				const baseFlag = dwFlags & 0x0fff_ffff;
				let decoded: Uint8Array | null = null;
				let resolvedFlag = CRYPT_STRING_BASE64;
				if (
					baseFlag === CRYPT_STRING_HEX ||
					baseFlag === CRYPT_STRING_HEXRAW ||
					baseFlag === CRYPT_STRING_HEX_ANY ||
					baseFlag === CRYPT_STRING_HEXASCII
				) {
					decoded = decodeHex(text);
					resolvedFlag = CRYPT_STRING_HEX;
				} else if (baseFlag === CRYPT_STRING_ANY) {
					decoded = decodeBase64(text);
					if (decoded === null) {
						decoded = decodeHex(text);
						resolvedFlag = CRYPT_STRING_HEX;
					}
				} else {
					decoded = decodeBase64(text);
				}

				if (decoded === null) {
					this.setLastError(ERROR_INVALID_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}

				const avail = mem.readU32(pcbBinary);
				if (pbBinary === 0) {
					mem.writeU32(pcbBinary, decoded.length);
					if (pdwSkip !== 0) mem.writeU32(pdwSkip, 0);
					if (pdwFlags !== 0) mem.writeU32(pdwFlags, resolvedFlag);
					this.returnStdcall(cpu, 1, 7);
					return true;
				}
				if (avail < decoded.length) {
					mem.writeU32(pcbBinary, decoded.length);
					this.setLastError(ERROR_MORE_DATA);
					this.returnStdcall(cpu, 0, 7);
					return true;
				}
				if (decoded.length > 0) mem.writeBytes(pbBinary, decoded);
				mem.writeU32(pcbBinary, decoded.length);
				if (pdwSkip !== 0) mem.writeU32(pdwSkip, 0);
				if (pdwFlags !== 0) mem.writeU32(pdwFlags, resolvedFlag);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 7);
				return true;
			}
			case 'CertGetCertificateContextProperty': {
				const pCertContext = this.readArg(cpu, 0);
				const pcbData = this.readArg(cpu, 3);
				if (pCertContext === 0 || pcbData === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				this.setLastError(CRYPT_E_NOT_FOUND);
				this.returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'CryptBinaryToStringA':
			case 'CryptBinaryToStringW': {
				const pbBinary = this.readArg(cpu, 0);
				const cbBinary = this.readArg(cpu, 1);
				const dwFlags = this.readArg(cpu, 2);
				const pszString = this.readArg(cpu, 3);
				const pcchString = this.readArg(cpu, 4);
				if (pcchString === 0 || (cbBinary > 0 && pbBinary === 0)) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				const data = cbBinary > 0 ? mem.readBytes(pbBinary, cbBinary) : new Uint8Array(0);
				const wide = fn === 'CryptBinaryToStringW';
				const noCrlf = (dwFlags & CRYPT_STRING_NOCRLF) !== 0;
				const noCr = (dwFlags & CRYPT_STRING_NOCR) !== 0;
				const lineBreak = noCrlf ? '' : (noCr ? '\n' : '\r\n');
				const baseFlag = dwFlags & 0x0fff_ffff;

				let encoded: string;
				if (baseFlag === CRYPT_STRING_HEXRAW) {
					encoded = encodeHex(data, true, '');
				} else if (baseFlag === CRYPT_STRING_HEX || baseFlag === CRYPT_STRING_HEXASCII) {
					encoded = encodeHex(data, false, lineBreak);
				} else if (baseFlag === CRYPT_STRING_BASE64HEADER) {
					const b64 = encodeBase64(data);
					encoded = `-----BEGIN CERTIFICATE-----${lineBreak}${b64}${lineBreak}-----END CERTIFICATE-----${lineBreak}`;
				} else {
					const b64 = encodeBase64(data);
					if (noCrlf || b64.length === 0) {
						encoded = b64;
					} else {
						const chunks: string[] = [];
						for (let i = 0; i < b64.length; i += 64) {
							chunks.push(b64.slice(i, i + 64));
						}
						encoded = chunks.join(lineBreak) + lineBreak;
					}
				}

				const neededWithNul = encoded.length + 1;
				if (pszString === 0) {
					mem.writeU32(pcchString, neededWithNul);
					this.returnStdcall(cpu, 1, 5);
					return true;
				}
				const avail = mem.readU32(pcchString);
				if (avail < neededWithNul) {
					mem.writeU32(pcchString, neededWithNul);
					this.setLastError(ERROR_MORE_DATA);
					this.returnStdcall(cpu, 0, 5);
					return true;
				}
				if (wide) mem.writeWString(pszString, encoded, avail);
				else mem.writeCString(pszString, encoded, avail);
				mem.writeU32(pcchString, encoded.length);
				this.setLastError(ERROR_SUCCESS);
				this.returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'CryptQueryObject': {
				const pdwEncoding = this.readArg(cpu, 5);
				const pdwContentType = this.readArg(cpu, 6);
				const pdwFormatType = this.readArg(cpu, 7);
				const phCertStore = this.readArg(cpu, 8);
				const phMsg = this.readArg(cpu, 9);
				const ppvContext = this.readArg(cpu, 10);
				if (pdwEncoding !== 0) mem.writeU32(pdwEncoding, X509_ASN_ENCODING | PKCS_7_ASN_ENCODING);
				if (pdwContentType !== 0) mem.writeU32(pdwContentType, 1); // CERT_QUERY_CONTENT_CERT
				if (pdwFormatType !== 0) mem.writeU32(pdwFormatType, 1); // CERT_QUERY_FORMAT_BINARY
				if (phCertStore !== 0) mem.writeU32(phCertStore, this.openCertStoreInternal(mem, 'QUERY'));
				if (phMsg !== 0) mem.writeU32(phMsg, 0);
				if (ppvContext !== 0) mem.writeU32(ppvContext, 0);
				this.returnStdcall(cpu, 1, 11);
				return true;
			}
			case 'CryptDecodeObjectEx': {
				const dwFlags = this.readArg(cpu, 4);
				const pvStructInfo = this.readArg(cpu, 6);
				const pcbStructInfo = this.readArg(cpu, 7);
				if (pcbStructInfo === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 8);
					return true;
				}
				const decodedSize = 32;
				const allocFlag = (dwFlags & 0x0000_8000) !== 0; // CRYPT_DECODE_ALLOC_FLAG
				if (allocFlag) {
					const buf = mem.heapAlloc(decodedSize, true);
					if (pvStructInfo !== 0) mem.writeU32(pvStructInfo, buf);
					mem.writeU32(pcbStructInfo, decodedSize);
					this.returnStdcall(cpu, 1, 8);
					return true;
				}
				const avail = mem.readU32(pcbStructInfo);
				if (pvStructInfo === 0) {
					mem.writeU32(pcbStructInfo, decodedSize);
					this.returnStdcall(cpu, 1, 8);
					return true;
				}
				if (avail < decodedSize) {
					mem.writeU32(pcbStructInfo, decodedSize);
					this.setLastError(ERROR_MORE_DATA);
					this.returnStdcall(cpu, 0, 8);
					return true;
				}
				mem.zero(pvStructInfo, decodedSize);
				mem.writeU32(pcbStructInfo, decodedSize);
				this.returnStdcall(cpu, 1, 8);
				return true;
			}
			default:
				return false;
		}
	}

	private readBlob(mem: GuestMemory, blobPtr: number): Uint8Array {
		if (blobPtr === 0) return new Uint8Array(0);
		const len = mem.readU32(blobPtr);
		const ptr = mem.readU32(blobPtr + 4);
		if (len === 0 || ptr === 0) return new Uint8Array(0);
		return mem.readBytes(ptr, len);
	}

	// =========================================================================
	// 4. ncrypt.dll
	// =========================================================================
	private dispatchNCrypt(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'NCryptOpenStorageProvider': {
				const phProvider = this.readArg(cpu, 0);
				const pszProviderName = this.readArg(cpu, 1);
				if (phProvider === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 3);
					return true;
				}
				const name = pszProviderName !== 0
					? mem.readWString(pszProviderName, 256)
					: 'Microsoft Software Key Storage Provider';
				const handle = this.allocHandle();
				this.ncryptProviders.set(handle, { handle, name, properties: new Map() });
				mem.writeU32(phProvider, handle);
				this.returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}
			case 'NCryptOpenKey': {
				const hProvider = this.readArg(cpu, 0);
				const phKey = this.readArg(cpu, 1);
				const pszKeyName = this.readArg(cpu, 2);
				if (phKey === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 5);
					return true;
				}
				const name = pszKeyName !== 0 ? mem.readWString(pszKeyName, 256) : 'default';
				for (const existing of this.ncryptKeys.values()) {
					if (existing.providerHandle === hProvider && existing.name === name) {
						mem.writeU32(phKey, existing.handle);
						this.returnStdcall(cpu, ERROR_SUCCESS, 5);
						return true;
					}
				}
				const handle = this.allocHandle();
				this.ncryptKeys.set(handle, {
					handle,
					providerHandle: hProvider,
					algId: 'RSA',
					name,
					finalized: true,
					properties: new Map(),
				});
				mem.writeU32(phKey, handle);
				this.returnStdcall(cpu, ERROR_SUCCESS, 5);
				return true;
			}
			case 'NCryptCreatePersistedKey': {
				const hProvider = this.readArg(cpu, 0);
				const phKey = this.readArg(cpu, 1);
				const pszAlgId = this.readArg(cpu, 2);
				const pszKeyName = this.readArg(cpu, 3);
				if (phKey === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 6);
					return true;
				}
				const algId = pszAlgId !== 0 ? mem.readWString(pszAlgId, 128) : 'RSA';
				const name = pszKeyName !== 0 ? mem.readWString(pszKeyName, 256) : `key_${this.nextHandle}`;
				const handle = this.allocHandle();
				this.ncryptKeys.set(handle, {
					handle,
					providerHandle: hProvider,
					algId,
					name,
					finalized: false,
					properties: new Map(),
				});
				mem.writeU32(phKey, handle);
				this.returnStdcall(cpu, ERROR_SUCCESS, 6);
				return true;
			}
			case 'NCryptSignHash': {
				const hKey = this.readArg(cpu, 0);
				const pbHashValue = this.readArg(cpu, 2);
				const cbHashValue = this.readArg(cpu, 3);
				const pbSignature = this.readArg(cpu, 4);
				const cbSignature = this.readArg(cpu, 5);
				const pcbResult = this.readArg(cpu, 6);
				if (pcbResult === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 8);
					return true;
				}
				const key = this.ncryptKeys.get(hKey);
				const sigLen = key && key.algId.toUpperCase().startsWith('ECDSA') ? 64 : 256;
				if (pbSignature === 0) {
					mem.writeU32(pcbResult, sigLen);
					this.returnStdcall(cpu, ERROR_SUCCESS, 8);
					return true;
				}
				if (cbSignature < sigLen) {
					mem.writeU32(pcbResult, sigLen);
					this.returnStdcall(cpu, NTE_BUFFER_TOO_SMALL, 8);
					return true;
				}
				const hashBytes = pbHashValue !== 0 && cbHashValue > 0 ? mem.readBytes(pbHashValue, cbHashValue) : new Uint8Array(0);
				const seed = (fnv1a32(hashBytes, hKey ^ 0x51a7_beef) || 1) >>> 0;
				const sig = xorKeystream(new Uint8Array(sigLen), seed);
				mem.writeBytes(pbSignature, sig);
				mem.writeU32(pcbResult, sigLen);
				this.returnStdcall(cpu, ERROR_SUCCESS, 8);
				return true;
			}
			case 'NCryptFreeObject': {
				const hObject = this.readArg(cpu, 0);
				this.ncryptKeys.delete(hObject);
				this.ncryptProviders.delete(hObject);
				this.returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}
			case 'NCryptGetProperty': {
				const hObject = this.readArg(cpu, 0);
				const pszProperty = this.readArg(cpu, 1);
				const pbOutput = this.readArg(cpu, 2);
				const cbOutput = this.readArg(cpu, 3);
				const pcbResult = this.readArg(cpu, 4);
				if (pszProperty === 0 || pcbResult === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 6);
					return true;
				}
				const propName = mem.readWString(pszProperty, 128);
				const key = this.ncryptKeys.get(hObject);
				const prov = this.ncryptProviders.get(hObject);
				const store = key?.properties ?? prov?.properties;
				if (!store) {
					this.returnStdcall(cpu, NTE_INVALID_HANDLE, 6);
					return true;
				}
				let data = store.get(propName);
				if (!data) {
					if (propName === 'Length') {
						data = new Uint8Array(4);
						new DataView(data.buffer).setUint32(0, key && key.algId.toUpperCase().startsWith('ECDSA') ? 256 : 2048, true);
					} else if (propName === 'Block Length') {
						data = new Uint8Array(4);
						new DataView(data.buffer).setUint32(0, 256, true);
					} else if (propName === 'Algorithm Name' && key) {
						data = encodeUtf16LeWithNul(key.algId);
					} else if (propName === 'Name') {
						data = encodeUtf16LeWithNul(key ? key.name : prov!.name);
					} else if (propName === 'Export Policy') {
						data = new Uint8Array(4);
					} else {
						this.returnStdcall(cpu, NTE_NOT_FOUND, 6);
						return true;
					}
				}
				if (pbOutput === 0) {
					mem.writeU32(pcbResult, data.length);
					this.returnStdcall(cpu, ERROR_SUCCESS, 6);
					return true;
				}
				if (cbOutput < data.length) {
					mem.writeU32(pcbResult, data.length);
					this.returnStdcall(cpu, NTE_BUFFER_TOO_SMALL, 6);
					return true;
				}
				mem.writeBytes(pbOutput, data);
				mem.writeU32(pcbResult, data.length);
				this.returnStdcall(cpu, ERROR_SUCCESS, 6);
				return true;
			}
			case 'NCryptSetProperty': {
				const hObject = this.readArg(cpu, 0);
				const pszProperty = this.readArg(cpu, 1);
				const pbInput = this.readArg(cpu, 2);
				const cbInput = this.readArg(cpu, 3);
				if (pszProperty === 0) {
					this.returnStdcall(cpu, NTE_INVALID_PARAMETER, 5);
					return true;
				}
				const key = this.ncryptKeys.get(hObject);
				const prov = this.ncryptProviders.get(hObject);
				const store = key?.properties ?? prov?.properties;
				if (!store) {
					this.returnStdcall(cpu, NTE_INVALID_HANDLE, 5);
					return true;
				}
				const propName = mem.readWString(pszProperty, 128);
				const val = pbInput !== 0 && cbInput > 0 ? mem.readBytes(pbInput, cbInput) : new Uint8Array(0);
				store.set(propName, val);
				this.returnStdcall(cpu, ERROR_SUCCESS, 5);
				return true;
			}
			case 'NCryptFinalizeKey': {
				const hKey = this.readArg(cpu, 0);
				const key = this.ncryptKeys.get(hKey);
				if (!key) {
					this.returnStdcall(cpu, NTE_INVALID_HANDLE, 2);
					return true;
				}
				key.finalized = true;
				this.returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 5. userenv.dll
	// =========================================================================
	private dispatchUserenv(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'GetProfileType': {
				// BOOL GetProfileType(DWORD *dwFlags) -> 0 = local profile, returns TRUE
				const pFlags = this.readArg(cpu, 0);
				if (pFlags !== 0) {
					mem.writeU32(pFlags, 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'GetUserProfileDirectoryA':
			case 'GetUserProfileDirectoryW': {
				const bufPtr = this.readArg(cpu, 1);
				const sizePtr = this.readArg(cpu, 2);
				const ok = this.writeStringWithLen(
					mem,
					bufPtr,
					sizePtr,
					this.userProfileDir,
					fn === 'GetUserProfileDirectoryW',
					true,
					ERROR_INSUFFICIENT_BUFFER,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}
			case 'GetProfilesDirectoryA':
			case 'GetProfilesDirectoryW': {
				const bufPtr = this.readArg(cpu, 0);
				const sizePtr = this.readArg(cpu, 1);
				const ok = this.writeStringWithLen(
					mem,
					bufPtr,
					sizePtr,
					this.profilesDir,
					fn === 'GetProfilesDirectoryW',
					true,
					ERROR_INSUFFICIENT_BUFFER,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}
			case 'GetAllUsersProfileDirectoryA':
			case 'GetAllUsersProfileDirectoryW': {
				const bufPtr = this.readArg(cpu, 0);
				const sizePtr = this.readArg(cpu, 1);
				const ok = this.writeStringWithLen(
					mem,
					bufPtr,
					sizePtr,
					this.allUsersProfileDir,
					fn === 'GetAllUsersProfileDirectoryW',
					true,
					ERROR_INSUFFICIENT_BUFFER,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}
			case 'GetDefaultUserProfileDirectoryA':
			case 'GetDefaultUserProfileDirectoryW': {
				const bufPtr = this.readArg(cpu, 0);
				const sizePtr = this.readArg(cpu, 1);
				const ok = this.writeStringWithLen(
					mem,
					bufPtr,
					sizePtr,
					this.defaultUserProfileDir,
					fn === 'GetDefaultUserProfileDirectoryW',
					true,
					ERROR_INSUFFICIENT_BUFFER,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}
			case 'CreateEnvironmentBlock': {
				const lpEnvironment = this.readArg(cpu, 0);
				if (lpEnvironment === 0) {
					this.setLastError(ERROR_INVALID_PARAMETER);
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const entries = [
					`ALLUSERSPROFILE=${this.allUsersProfileDir}`,
					`APPDATA=${this.userProfileDir}\\AppData\\Roaming`,
					`COMPUTERNAME=${this.computerName}`,
					'HOMEDRIVE=C:',
					`HOMEPATH=\\Users\\${this.userName}`,
					`LOCALAPPDATA=${resolveCanonicalLocalAppData((k) => (k === 'USERPROFILE' ? this.userProfileDir : this.getEnv?.(k)))}`,
					'PATH=C:\\Windows\\System32;C:\\Windows',
					'SYSTEMDRIVE=C:',
					'SYSTEMROOT=C:\\Windows',
					`TEMP=${this.userProfileDir}\\AppData\\Local\\Temp`,
					`TMP=${this.userProfileDir}\\AppData\\Local\\Temp`,
					`USERNAME=${this.userName}`,
					`USERPROFILE=${this.userProfileDir}`,
					'WINDIR=C:\\Windows',
				];
				let totalChars = 1; // final trailing NUL
				for (const e of entries) totalChars += e.length + 1;
				const block = mem.heapAlloc(totalChars * 2, true);
				let cursor = block;
				for (const e of entries) {
					mem.writeWString(cursor, e);
					cursor += (e.length + 1) * 2;
				}
				mem.writeU16(cursor, 0);
				mem.writeU32(lpEnvironment, block);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			case 'DestroyEnvironmentBlock': {
				const lpEnvironment = this.readArg(cpu, 0);
				if (lpEnvironment !== 0) mem.heapFree(lpEnvironment);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 6. cfgmgr32.dll
	// =========================================================================
	private dispatchCfgmgr32(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'CM_Get_Device_Interface_List_SizeA':
			case 'CM_Get_Device_Interface_List_SizeW': {
				const pulLen = this.readArg(cpu, 0);
				if (pulLen === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 4);
					return true;
				}
				// Empty multi-sz list requires 1 char (single NUL)
				mem.writeU32(pulLen, 1);
				this.returnStdcall(cpu, CR_SUCCESS, 4);
				return true;
			}
			case 'CM_Get_Device_Interface_ListA':
			case 'CM_Get_Device_Interface_ListW': {
				const bufPtr = this.readArg(cpu, 2);
				const bufLen = this.readArg(cpu, 3);
				if (bufPtr === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 5);
					return true;
				}
				if (bufLen < 1) {
					this.returnStdcall(cpu, CR_BUFFER_SMALL, 5);
					return true;
				}
				if (fn === 'CM_Get_Device_Interface_ListW') mem.writeU16(bufPtr, 0);
				else mem.writeU8(bufPtr, 0);
				this.returnStdcall(cpu, CR_SUCCESS, 5);
				return true;
			}
			case 'CM_Locate_DevNodeA':
			case 'CM_Locate_DevNodeW': {
				const pdnDevInst = this.readArg(cpu, 0);
				const pDeviceID = this.readArg(cpu, 1);
				if (pdnDevInst === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 3);
					return true;
				}
				mem.writeU32(pdnDevInst, pDeviceID === 0 ? 1 : 2);
				this.returnStdcall(cpu, CR_SUCCESS, 3);
				return true;
			}
			case 'CM_Get_DevNode_PropertyW': {
				const propertyTypePtr = this.readArg(cpu, 2);
				const bufPtr = this.readArg(cpu, 3);
				const bufSizePtr = this.readArg(cpu, 4);
				if (bufSizePtr === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 6);
					return true;
				}
				if (propertyTypePtr !== 0) mem.writeU32(propertyTypePtr, DEVPROP_TYPE_STRING);
				const text = 'vibeOS Virtual Device';
				const neededBytes = (text.length + 1) * 2;
				const availBytes = mem.readU32(bufSizePtr);
				mem.writeU32(bufSizePtr, neededBytes);
				if (bufPtr === 0 || availBytes < neededBytes) {
					this.returnStdcall(cpu, CR_BUFFER_SMALL, 6);
					return true;
				}
				mem.writeWString(bufPtr, text);
				this.returnStdcall(cpu, CR_SUCCESS, 6);
				return true;
			}
			case 'CM_Get_Device_IDW': {
				const dnDevInst = this.readArg(cpu, 0);
				const bufPtr = this.readArg(cpu, 1);
				const bufLen = this.readArg(cpu, 2);
				if (bufPtr === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 4);
					return true;
				}
				const id = dnDevInst <= 1 ? 'HTREE\\ROOT\\0' : 'ROOT\\VIBEOS\\0000';
				if (bufLen < id.length + 1) {
					this.returnStdcall(cpu, CR_BUFFER_SMALL, 4);
					return true;
				}
				mem.writeWString(bufPtr, id, bufLen);
				this.returnStdcall(cpu, CR_SUCCESS, 4);
				return true;
			}
			case 'CM_Get_Parent': {
				const pdnDevInst = this.readArg(cpu, 0);
				const dnDevInst = this.readArg(cpu, 1);
				if (pdnDevInst === 0) {
					this.returnStdcall(cpu, CR_INVALID_POINTER, 3);
					return true;
				}
				if (dnDevInst <= 1) {
					this.returnStdcall(cpu, CR_NO_SUCH_DEVNODE, 3);
					return true;
				}
				mem.writeU32(pdnDevInst, 1);
				this.returnStdcall(cpu, CR_SUCCESS, 3);
				return true;
			}
			case 'CM_Get_Child':
			case 'CM_Get_Sibling': {
				this.returnStdcall(cpu, CR_NO_SUCH_DEVNODE, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 7. propsys.dll
	// =========================================================================
	private propVariantToStringInternal(mem: GuestMemory, propvarPtr: number): string {
		if (propvarPtr === 0) return '';
		const vt = mem.readU16(propvarPtr);
		switch (vt) {
			case VT_EMPTY:
				return '';
			case VT_LPWSTR: {
				const ptr = mem.readU32(propvarPtr + 8);
				return ptr !== 0 ? mem.readWString(ptr, 4096) : '';
			}
			case VT_LPSTR: {
				const ptr = mem.readU32(propvarPtr + 8);
				return ptr !== 0 ? mem.readCString(ptr, 4096) : '';
			}
			case VT_UI4:
				return String(mem.readU32(propvarPtr + 8) >>> 0);
			case VT_I4:
				return String(mem.readI32(propvarPtr + 8));
			case VT_UI2:
				return String(mem.readU16(propvarPtr + 8));
			case VT_I2:
				return String((mem.readU16(propvarPtr + 8) << 16) >> 16);
			case VT_BOOL:
				return mem.readU16(propvarPtr + 8) !== 0 ? 'true' : 'false';
			default:
				return '';
		}
	}

	private propertyKeyToMapKey(mem: GuestMemory, pkeyPtr: number): { key: string; fmtid: Uint8Array; pid: number } {
		const fmtid = mem.readBytes(pkeyPtr, 16);
		const pid = mem.readU32(pkeyPtr + 16);
		return { key: `${formatUuidBytes(fmtid)}:${pid}`, fmtid, pid };
	}

	private dispatchPropsys(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		if (fn.startsWith('IPropertyStore::')) {
			return this.dispatchIPropertyStore(cpu, fn.slice('IPropertyStore::'.length));
		}
		switch (fn) {
			case 'PSGetPropertyKeyFromName': {
				const namePtr = this.readArg(cpu, 0);
				const pkeyPtr = this.readArg(cpu, 1);
				if (namePtr === 0 || pkeyPtr === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const name = mem.readWString(namePtr, 256);
				const h1 = fnv1aString(name, 0x811c_9dc5);
				const h2 = fnv1aString(name, 0x1234_5678);
				const h3 = fnv1aString(name, 0x9e37_79b9);
				const h4 = fnv1aString(name, 0xdead_beef);
				mem.writeU32(pkeyPtr + 0x00, h1);
				mem.writeU32(pkeyPtr + 0x04, h2);
				mem.writeU32(pkeyPtr + 0x08, h3);
				mem.writeU32(pkeyPtr + 0x0c, h4);
				mem.writeU32(pkeyPtr + 0x10, (h1 % 1000) + 2);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PropVariantToStringAlloc': {
				const propvarPtr = this.readArg(cpu, 0);
				const ppszOut = this.readArg(cpu, 1);
				if (propvarPtr === 0 || ppszOut === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const str = this.propVariantToStringInternal(mem, propvarPtr);
				const buf = mem.heapAlloc((str.length + 1) * 2, true);
				mem.writeWString(buf, str);
				mem.writeU32(ppszOut, buf);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'InitPropVariantFromString': {
				const psz = this.readArg(cpu, 0);
				const propvarPtr = this.readArg(cpu, 1);
				if (propvarPtr === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const text = psz !== 0 ? mem.readWString(psz, 4096) : '';
				const copy = mem.heapAlloc((text.length + 1) * 2, true);
				mem.writeWString(copy, text);
				mem.zero(propvarPtr, 16);
				mem.writeU16(propvarPtr, VT_LPWSTR);
				mem.writeU32(propvarPtr + 8, copy);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PSCreateMemoryPropertyStore': {
				const ppv = this.readArg(cpu, 1);
				if (ppv === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const vtable = this.registerComVtable(mem, 'propsys.dll', 'IPropertyStore', [
					'QueryInterface',
					'AddRef',
					'Release',
					'GetCount',
					'GetAt',
					'GetValue',
					'SetValue',
					'Commit',
				]);
				const obj = this.allocComObject(mem, vtable, { props: new Map() });
				mem.writeU32(ppv, obj);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PropVariantToUInt32': {
				const propvarPtr = this.readArg(cpu, 0);
				const pulRet = this.readArg(cpu, 1);
				if (propvarPtr === 0 || pulRet === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const vt = mem.readU16(propvarPtr);
				if (vt === VT_UI4 || vt === VT_I4) {
					mem.writeU32(pulRet, mem.readU32(propvarPtr + 8));
					this.returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (vt === VT_UI2 || vt === VT_I2) {
					mem.writeU32(pulRet, mem.readU16(propvarPtr + 8));
					this.returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (vt === VT_LPWSTR || vt === VT_LPSTR) {
					const s = this.propVariantToStringInternal(mem, propvarPtr).trim();
					const n = Number(s);
					if (s.length > 0 && Number.isFinite(n) && n >= 0) {
						mem.writeU32(pulRet, n >>> 0);
						this.returnStdcall(cpu, S_OK, 2);
						return true;
					}
				}
				mem.writeU32(pulRet, 0);
				this.returnStdcall(cpu, DISP_E_TYPEMISMATCH, 2);
				return true;
			}
			case 'PropVariantToBoolean': {
				const propvarPtr = this.readArg(cpu, 0);
				const pfRet = this.readArg(cpu, 1);
				if (propvarPtr === 0 || pfRet === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const vt = mem.readU16(propvarPtr);
				if (vt === VT_BOOL) {
					mem.writeU32(pfRet, mem.readU16(propvarPtr + 8) !== 0 ? 1 : 0);
					this.returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (vt === VT_UI4 || vt === VT_I4) {
					mem.writeU32(pfRet, mem.readU32(propvarPtr + 8) !== 0 ? 1 : 0);
					this.returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (vt === VT_LPWSTR || vt === VT_LPSTR) {
					const lower = this.propVariantToStringInternal(mem, propvarPtr).trim().toLowerCase();
					if (lower === 'true' || lower === '1' || lower === 'yes') {
						mem.writeU32(pfRet, 1);
						this.returnStdcall(cpu, S_OK, 2);
						return true;
					}
					if (lower === 'false' || lower === '0' || lower === 'no') {
						mem.writeU32(pfRet, 0);
						this.returnStdcall(cpu, S_OK, 2);
						return true;
					}
				}
				mem.writeU32(pfRet, 0);
				this.returnStdcall(cpu, DISP_E_TYPEMISMATCH, 2);
				return true;
			}
			case 'PropVariantToString': {
				const propvarPtr = this.readArg(cpu, 0);
				const psz = this.readArg(cpu, 1);
				const cch = this.readArg(cpu, 2);
				if (propvarPtr === 0 || psz === 0 || cch === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const str = this.propVariantToStringInternal(mem, propvarPtr);
				mem.writeWString(psz, str, cch);
				const hr = str.length + 1 > cch ? STRSAFE_E_INSUFFICIENT_BUFFER : S_OK;
				this.returnStdcall(cpu, hr, 3);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchIPropertyStore(cpu: X86Cpu, method: string): boolean {
		const mem = cpu.mem;
		const self = this.readArg(cpu, 0);
		const state = this.comObjects.get(self);
		switch (method) {
			case 'QueryInterface': {
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) {
					if (state) state.refCount++;
					mem.writeU32(ppv, self);
				}
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'AddRef': {
				const rc = state ? ++state.refCount : 1;
				this.returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'Release': {
				const rc = state ? Math.max(0, --state.refCount) : 0;
				if (rc === 0) {
					this.comObjects.delete(self);
					mem.heapFree(self);
				}
				this.returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'GetCount': {
				const cPropsPtr = this.readArg(cpu, 1);
				if (cPropsPtr !== 0) mem.writeU32(cPropsPtr, state?.props?.size ?? 0);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetAt': {
				const iProp = this.readArg(cpu, 1);
				const pkeyPtr = this.readArg(cpu, 2);
				const values = state?.props ? Array.from(state.props.values()) : [];
				if (pkeyPtr === 0 || iProp >= values.length) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				mem.writeBytes(pkeyPtr, values[iProp].fmtid);
				mem.writeU32(pkeyPtr + 16, values[iProp].pid);
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'GetValue': {
				const pkeyPtr = this.readArg(cpu, 1);
				const pvPtr = this.readArg(cpu, 2);
				if (pkeyPtr === 0 || pvPtr === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const { key } = this.propertyKeyToMapKey(mem, pkeyPtr);
				const entry = state?.props?.get(key);
				if (!entry) {
					mem.zero(pvPtr, 16);
				} else {
					mem.writeBytes(pvPtr, entry.rawPropVar);
				}
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'SetValue': {
				const pkeyPtr = this.readArg(cpu, 1);
				const pvPtr = this.readArg(cpu, 2);
				if (pkeyPtr === 0 || pvPtr === 0 || !state?.props) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const { key, fmtid, pid } = this.propertyKeyToMapKey(mem, pkeyPtr);
				const rawPropVar = mem.readBytes(pvPtr, 16);
				state.props.set(key, { fmtid, pid, rawPropVar });
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'Commit': {
				this.returnStdcall(cpu, S_OK, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 8. urlmon.dll
	// =========================================================================
	private dispatchUrlmon(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		if (fn.startsWith('IInternetSecurityManager::')) {
			return this.dispatchIInternetSecurityManager(cpu, fn.slice('IInternetSecurityManager::'.length));
		}
		if (fn.startsWith('IMoniker::')) {
			return this.dispatchGenericCom(cpu, fn.slice('IMoniker::'.length));
		}
		if (fn.startsWith('IInternetSession::')) {
			return this.dispatchGenericCom(cpu, fn.slice('IInternetSession::'.length));
		}
		switch (fn) {
			case 'CoInternetCreateSecurityManager': {
				const ppSM = this.readArg(cpu, 1);
				if (ppSM === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const vtable = this.registerComVtable(mem, 'urlmon.dll', 'IInternetSecurityManager', [
					'QueryInterface',
					'AddRef',
					'Release',
					'SetSecuritySite',
					'GetSecuritySite',
					'MapUrlToZone',
					'GetSecurityId',
					'ProcessUrlAction',
					'QueryCustomPolicy',
					'SetZoneMapping',
					'GetZoneMappings',
				]);
				const obj = this.allocComObject(mem, vtable);
				mem.writeU32(ppSM, obj);
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'FindMimeFromData': {
				const pwzUrl = this.readArg(cpu, 1);
				const pBuffer = this.readArg(cpu, 2);
				const cbSize = this.readArg(cpu, 3);
				const pwzMimeProposed = this.readArg(cpu, 4);
				const ppwzMimeOut = this.readArg(cpu, 6);
				if (ppwzMimeOut === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 8);
					return true;
				}
				const url = pwzUrl !== 0 ? mem.readWString(pwzUrl, 2048) : '';
				const proposed = pwzMimeProposed !== 0 ? mem.readWString(pwzMimeProposed, 256) : '';
				const data = pBuffer !== 0 && cbSize > 0 ? mem.readBytes(pBuffer, Math.min(cbSize, 512)) : null;
				const mime = sniffMimeType(url, data, proposed);
				const outAddr = mem.heapAlloc((mime.length + 1) * 2, true);
				mem.writeWString(outAddr, mime);
				mem.writeU32(ppwzMimeOut, outAddr);
				this.returnStdcall(cpu, S_OK, 8);
				return true;
			}
			case 'URLDownloadToFileA':
			case 'URLDownloadToFileW': {
				this.returnStdcall(cpu, INET_E_DOWNLOAD_FAILURE, 5);
				return true;
			}
			case 'CreateURLMonikerEx': {
				const szURL = this.readArg(cpu, 1);
				const ppmk = this.readArg(cpu, 2);
				if (ppmk === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const url = szURL !== 0 ? mem.readWString(szURL, 2048) : '';
				const vtable = this.registerComVtable(mem, 'urlmon.dll', 'IMoniker', [
					'QueryInterface',
					'AddRef',
					'Release',
				]);
				const obj = this.allocComObject(mem, vtable, { url });
				mem.writeU32(ppmk, obj);
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'CoInternetGetSession': {
				const ppSession = this.readArg(cpu, 1);
				if (ppSession === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const vtable = this.registerComVtable(mem, 'urlmon.dll', 'IInternetSession', [
					'QueryInterface',
					'AddRef',
					'Release',
				]);
				const obj = this.allocComObject(mem, vtable);
				mem.writeU32(ppSession, obj);
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ObtainUserAgentString': {
				const pszUAOut = this.readArg(cpu, 1);
				const cbSizePtr = this.readArg(cpu, 2);
				if (cbSizePtr === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const needed = this.userAgent.length + 1;
				const avail = mem.readU32(cbSizePtr);
				mem.writeU32(cbSizePtr, needed);
				if (pszUAOut === 0 || avail < needed) {
					this.returnStdcall(cpu, E_OUTOFMEMORY, 3);
					return true;
				}
				mem.writeCString(pszUAOut, this.userAgent, avail);
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IsValidURL': {
				const szURL = this.readArg(cpu, 1);
				if (szURL === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const url = mem.readWString(szURL, 2048).trim();
				const valid = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url);
				this.returnStdcall(cpu, valid ? S_OK : S_FALSE, 3);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchIInternetSecurityManager(cpu: X86Cpu, method: string): boolean {
		const mem = cpu.mem;
		switch (method) {
			case 'QueryInterface':
			case 'AddRef':
			case 'Release':
				return this.dispatchGenericCom(cpu, method);
			case 'MapUrlToZone': {
				const pwszUrl = this.readArg(cpu, 1);
				const pdwZone = this.readArg(cpu, 2);
				if (pdwZone !== 0) {
					const url = pwszUrl !== 0 ? mem.readWString(pwszUrl, 2048).toLowerCase() : '';
					const zone = url.startsWith('file:') ? 0 : 3; // URLZONE_LOCAL_MACHINE : URLZONE_INTERNET
					mem.writeU32(pdwZone, zone);
				}
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ProcessUrlAction': {
				const pPolicy = this.readArg(cpu, 3);
				const cbPolicy = this.readArg(cpu, 4);
				if (pPolicy !== 0 && cbPolicy >= 4) {
					mem.writeU32(pPolicy, 0); // URLPOLICY_ALLOW
				}
				this.returnStdcall(cpu, S_OK, 8);
				return true;
			}
			case 'SetSecuritySite':
			case 'GetSecuritySite':
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			case 'GetSecurityId':
				this.returnStdcall(cpu, E_FAIL, 5);
				return true;
			case 'QueryCustomPolicy':
				this.returnStdcall(cpu, E_FAIL, 7);
				return true;
			case 'SetZoneMapping':
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			case 'GetZoneMappings':
				this.returnStdcall(cpu, E_FAIL, 4);
				return true;
			default:
				return false;
		}
	}

	// =========================================================================
	// 9. oleacc.dll
	// =========================================================================
	private createAccessibleObject(mem: GuestMemory, hwnd: number): number {
		const vtable = this.registerComVtable(mem, 'oleacc.dll', 'IAccessible', [
			'QueryInterface',
			'AddRef',
			'Release',
		]);
		return this.allocComObject(mem, vtable, { hwnd });
	}

	private dispatchOleacc(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		if (fn.startsWith('IAccessible::')) {
			return this.dispatchGenericCom(cpu, fn.slice('IAccessible::'.length));
		}
		switch (fn) {
			case 'AccessibleObjectFromWindow': {
				const hwnd = this.readArg(cpu, 0);
				const ppvObject = this.readArg(cpu, 3);
				if (ppvObject === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const obj = this.createAccessibleObject(mem, hwnd);
				mem.writeU32(ppvObject, obj);
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'LresultFromObject': {
				const punk = this.readArg(cpu, 2);
				if (punk === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const token = this.allocHandle() & 0x7fff_ffff;
				this.lresultTokens.set(token, punk);
				this.returnStdcall(cpu, token, 3);
				return true;
			}
			case 'CreateStdAccessibleObject': {
				const hwnd = this.readArg(cpu, 0);
				const ppvObject = this.readArg(cpu, 3);
				if (ppvObject === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const obj = this.createAccessibleObject(mem, hwnd);
				mem.writeU32(ppvObject, obj);
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'GetProcessHandleFromHwnd': {
				const hwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, hwnd !== 0 ? 0xffff_ffff : 0, 1);
				return true;
			}
			case 'GetRoleTextW':
			case 'GetRoleTextA': {
				const lRole = this.readArg(cpu, 0) >>> 0;
				const lpszRole = this.readArg(cpu, 1) >>> 0;
				const cchRoleMax = this.readArg(cpu, 2) >>> 0;
				const isWide = fn === 'GetRoleTextW';
				const roleNames: Record<number, string> = {
					1: 'title bar',
					2: 'menu bar',
					3: 'scroll bar',
					4: 'grip',
					5: 'sound',
					6: 'cursor',
					7: 'caret',
					8: 'alert',
					9: 'window',
					10: 'client',
					11: 'popup menu',
					12: 'menu item',
					13: 'tool tip',
					14: 'application',
					15: 'document',
					16: 'pane',
					17: 'chart',
					18: 'dialog',
					19: 'border',
					20: 'grouping',
					21: 'separator',
					22: 'tool bar',
					23: 'status bar',
					24: 'table',
					25: 'column header',
					26: 'row header',
					27: 'column',
					28: 'row',
					29: 'cell',
					30: 'link',
					31: 'help balloon',
					32: 'character',
					33: 'list',
					34: 'list item',
					35: 'outline',
					36: 'outline item',
					37: 'page tab',
					38: 'property page',
					39: 'indicator',
					40: 'graphic',
					41: 'text',
					42: 'editable text',
					43: 'push button',
					44: 'check box',
					45: 'radio button',
					46: 'combo box',
					47: 'drop list',
					48: 'progress bar',
					49: 'dial',
					50: 'hot key field',
					51: 'slider',
					52: 'spin box',
					53: 'diagram',
					54: 'animation',
					55: 'equation',
					56: 'drop down button',
					57: 'menu button',
					58: 'grid drop down button',
					59: 'white space',
					60: 'page tab list',
					61: 'clock',
					62: 'split button',
					63: 'IP address',
					64: 'outline button',
				};
				const text = roleNames[lRole] ?? 'window';
				if (lpszRole === 0 || cchRoleMax === 0) {
					this.returnStdcall(cpu, text.length >>> 0, 3);
					return true;
				}
				const written = Math.min(text.length, Math.max(0, cchRoleMax - 1));
				if (isWide) {
					mem.writeWString(lpszRole, text, cchRoleMax);
				} else {
					mem.writeCString(lpszRole, text, cchRoleMax);
				}
				this.returnStdcall(cpu, written >>> 0, 3);
				return true;
			}
			case 'AccessibleChildren': {
				const pcObtained = this.readArg(cpu, 4);
				if (pcObtained !== 0) mem.writeU32(pcObtained, 0);
				this.returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'AccessibleObjectFromEvent': {
				const hwnd = this.readArg(cpu, 0);
				const dwChildId = this.readArg(cpu, 2);
				const ppacc = this.readArg(cpu, 3);
				const pvarChild = this.readArg(cpu, 4);
				if (ppacc === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 5);
					return true;
				}
				const obj = this.createAccessibleObject(mem, hwnd);
				mem.writeU32(ppacc, obj);
				if (pvarChild !== 0) {
					mem.zero(pvarChild, 16);
					mem.writeU16(pvarChild, VT_I4);
					mem.writeU32(pvarChild + 8, dwChildId);
				}
				this.returnStdcall(cpu, S_OK, 5);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 10. uiautomationcore.dll
	// =========================================================================
	private dispatchUiautomationcore(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		if (fn.startsWith('IRawElementProviderSimple::')) {
			return this.dispatchGenericCom(cpu, fn.slice('IRawElementProviderSimple::'.length));
		}
		switch (fn) {
			case 'UiaHostProviderFromHwnd': {
				const hwnd = this.readArg(cpu, 0);
				const ppProvider = this.readArg(cpu, 1);
				if (ppProvider === 0) {
					this.returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const vtable = this.registerComVtable(mem, 'uiautomationcore.dll', 'IRawElementProviderSimple', [
					'QueryInterface',
					'AddRef',
					'Release',
				]);
				const obj = this.allocComObject(mem, vtable, { hwnd });
				mem.writeU32(ppProvider, obj);
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'UiaReturnRawElementProvider': {
				const el = this.readArg(cpu, 3);
				if (el === 0) {
					this.returnStdcall(cpu, 0, 4);
					return true;
				}
				const token = this.allocHandle() & 0x7fff_ffff;
				this.lresultTokens.set(token, el);
				this.returnStdcall(cpu, token, 4);
				return true;
			}
			case 'UiaRaiseAutomationEvent': {
				this.returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'UiaClientsAreListening': {
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'UiaLookupId': {
				const type = this.readArg(cpu, 0);
				const pGuid = this.readArg(cpu, 1);
				if (pGuid === 0) {
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const key = `${type}:${formatUuidBytes(mem.readBytes(pGuid, 16))}`;
				let id = this.uiaIds.get(key);
				if (id === undefined) {
					id = this.nextUiaId++;
					this.uiaIds.set(key, id);
				}
				this.returnStdcall(cpu, id, 2);
				return true;
			}
			case 'UiaRaiseStructureChangedEvent': {
				this.returnStdcall(cpu, S_OK, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 11. hid.dll
	// =========================================================================
	private dispatchHid(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case 'HidD_GetHidGuid': {
				const guidPtr = this.readArg(cpu, 0);
				if (guidPtr !== 0) {
					mem.writeBytes(guidPtr, HID_GUID_BYTES);
				}
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'HidD_GetAttributes': {
				const attrPtr = this.readArg(cpu, 1);
				if (attrPtr === 0) {
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				mem.writeU32(attrPtr + 0x00, 12); // Size
				mem.writeU16(attrPtr + 0x04, 0x1234); // VendorID
				mem.writeU16(attrPtr + 0x06, 0x5678); // ProductID
				mem.writeU16(attrPtr + 0x08, 0x0100); // VersionNumber
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'HidD_GetPreparsedData': {
				const ppData = this.readArg(cpu, 1);
				if (ppData === 0) {
					this.returnStdcall(cpu, 0, 2);
					return true;
				}
				const buf = mem.heapAlloc(64, true);
				mem.writeU32(buf, 0x5044_4948); // 'HIDP' marker
				mem.writeU32(ppData, buf);
				this.returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'HidD_FreePreparsedData': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				this.returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'HidP_GetCaps': {
				const capsPtr = this.readArg(cpu, 1);
				if (capsPtr === 0) {
					this.returnStdcall(cpu, 0xc011_0001, 2); // HIDP_STATUS_INVALID_PREPARSED_DATA
					return true;
				}
				mem.zero(capsPtr, 64);
				mem.writeU16(capsPtr + 0x00, 0x0002); // Usage: Mouse
				mem.writeU16(capsPtr + 0x02, 0x0001); // UsagePage: Generic Desktop
				mem.writeU16(capsPtr + 0x04, 8); // InputReportByteLength
				mem.writeU16(capsPtr + 0x2c, 1); // NumberLinkCollectionNodes
				this.returnStdcall(cpu, HIDP_STATUS_SUCCESS, 2);
				return true;
			}
			case 'HidD_GetProductString':
			case 'HidD_GetManufacturerString':
			case 'HidD_GetSerialNumberString': {
				const bufPtr = this.readArg(cpu, 1);
				const bufBytes = this.readArg(cpu, 2);
				if (bufPtr === 0 || bufBytes < 2) {
					this.returnStdcall(cpu, 0, 3);
					return true;
				}
				const text =
					fn === 'HidD_GetProductString'
						? 'vibeOS Virtual HID Device'
						: fn === 'HidD_GetManufacturerString'
							? 'vibeOS'
							: 'VIBEOS-HID-0001';
				mem.writeWString(bufPtr, text, bufBytes >>> 1);
				this.returnStdcall(cpu, 1, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 12. vcruntime140.dll / vcruntime140_1.dll / msvcp140.dll
	// =========================================================================
	private dispatchVcruntime(cpu: X86Cpu, fn: string): boolean {
		const mem = cpu.mem;
		switch (fn) {
			case '__CxxFrameHandler3':
			case '__CxxFrameHandler4':
			case '_except_handler4_common': {
				// ExceptionContinueSearch = 1
				this.returnCdecl(cpu, 1);
				return true;
			}
			case '_CxxThrowException': {
				// __stdcall void _CxxThrowException(void *pExceptionObject, _ThrowInfo *pThrowInfo)
				const pObj = this.readArg(cpu, 0) >>> 0;
				const pThrowInfo = this.readArg(cpu, 1) >>> 0;
				const throwSite = cpu.esp >= 0x1000 && cpu.esp + 4 <= mem.byteLength ? mem.readU32(cpu.esp) : cpu.eip;
				this.recordThrownException(mem, pObj);
				haltWithCxxFault(cpu, mem, pObj, pThrowInfo, throwSite, '_CxxThrowException');
			}
			case '__std_exception_copy': {
				const fromPtr = this.readArg(cpu, 0);
				const toPtr = this.readArg(cpu, 1);
				if (fromPtr !== 0 && toPtr !== 0) {
					const whatPtr = mem.readU32(fromPtr);
					const doFree = mem.readU8(fromPtr + 4);
					if (doFree !== 0 && whatPtr !== 0) {
						const msg = mem.readCString(whatPtr, 4096);
						const copy = mem.heapAlloc(msg.length + 1, true);
						mem.writeCString(copy, msg);
						mem.writeU32(toPtr, copy);
						mem.writeU8(toPtr + 4, 1);
					} else {
						mem.writeU32(toPtr, whatPtr);
						mem.writeU8(toPtr + 4, 0);
					}
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '__std_exception_destroy': {
				const dataPtr = this.readArg(cpu, 0);
				if (dataPtr !== 0) {
					const whatPtr = mem.readU32(dataPtr);
					const doFree = mem.readU8(dataPtr + 4);
					if (doFree !== 0 && whatPtr !== 0) {
						mem.heapFree(whatPtr);
					}
					mem.writeU32(dataPtr, 0);
					mem.writeU8(dataPtr + 4, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '__std_type_info_compare': {
				const lhsPtr = this.readArg(cpu, 0);
				const rhsPtr = this.readArg(cpu, 1);
				if (lhsPtr === rhsPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				let lhsName = lhsPtr !== 0 ? mem.readCString(lhsPtr + 4, 512) : '';
				let rhsName = rhsPtr !== 0 ? mem.readCString(rhsPtr + 4, 512) : '';
				if (lhsName.startsWith('.')) lhsName = lhsName.slice(1);
				if (rhsName.startsWith('.')) rhsName = rhsName.slice(1);
				const cmp = lhsName < rhsName ? -1 : lhsName > rhsName ? 1 : 0;
				this.returnCdecl(cpu, cmp >>> 0);
				return true;
			}
			case '__std_type_info_name': {
				const dataPtr = this.readArg(cpu, 0);
				if (dataPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const undecorated = mem.readU32(dataPtr);
				if (undecorated !== 0) {
					this.returnCdecl(cpu, undecorated);
					return true;
				}
				// Skip leading '.' if present in _DecoratedName
				const firstByte = mem.readU8(dataPtr + 4);
				this.returnCdecl(cpu, firstByte === 0x2e ? dataPtr + 5 : dataPtr + 4);
				return true;
			}
			case '__std_type_info_hash': {
				const dataPtr = this.readArg(cpu, 0);
				if (dataPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				let name = mem.readCString(dataPtr + 4, 512);
				if (name.startsWith('.')) name = name.slice(1);
				let hash = 2166136261 >>> 0;
				for (let i = 0; i < name.length; i++) {
					hash = Math.imul((hash ^ (name.charCodeAt(i) & 0xff)) >>> 0, 16777619) >>> 0;
				}
				this.returnCdecl(cpu, hash >>> 0);
				return true;
			}
			case '_Thrd_id': {
				const tid = this.getCurrentThreadIdCb ? this.getCurrentThreadIdCb() : 1204;
				this.returnCdecl(cpu, tid >>> 0);
				return true;
			}
			case '_Thrd_hardware_concurrency': {
				this.returnCdecl(cpu, this.hardwareConcurrency >>> 0);
				return true;
			}
			case '_Xtime_get_ticks': {
				// 100-ns intervals since 1970-01-01, synchronized with Win32 virtual time
				const offsetMs = Math.floor(this.getVirtualTimeOffsetMsCb?.() ?? 0);
				const ticks = BigInt(Date.now() + offsetMs) * 10000n;
				this.returnCdecl64(cpu, ticks);
				return true;
			}
			case '_Query_perf_counter': {
				// Monotonic 10 MHz counter, synchronized with Win32 virtual time
				const offsetMs = this.getVirtualTimeOffsetMsCb?.() ?? 0;
				const nowTicks = BigInt(Math.floor((performance.now() + offsetMs) * 10000));
				const val = nowTicks > this.lastPerfCounter ? nowTicks : this.lastPerfCounter + 1n;
				this.lastPerfCounter = val;
				this.returnCdecl64(cpu, val);
				return true;
			}
			case '_Query_perf_frequency': {
				this.returnCdecl64(cpu, 10_000_000n);
				return true;
			}
			case '__current_exception': {
				if (this.currentExceptionSlot === 0) {
					this.currentExceptionSlot = mem.heapAlloc(4, true);
					mem.writeU32(this.currentExceptionSlot, this.lastThrownException);
				}
				this.returnCdecl(cpu, this.currentExceptionSlot);
				return true;
			}
			case '__current_exception_context': {
				if (this.currentExceptionContextSlot === 0) {
					this.currentExceptionContextSlot = mem.heapAlloc(4, true);
				}
				this.returnCdecl(cpu, this.currentExceptionContextSlot);
				return true;
			}
			case '?__ExceptionPtrCreate@@YAXPAX@Z':
			case '?__ExceptionPtrDestroy@@YAXPAX@Z': {
				const ptr = this.readArg(cpu, 0) >>> 0;
				if (ptr !== 0) {
					mem.writeU32(ptr, 0);
					mem.writeU32((ptr + 4) >>> 0, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '?__ExceptionPtrToBool@@YA_NPBX@Z': {
				const ptr = this.readArg(cpu, 0) >>> 0;
				const nonNull = ptr !== 0 && mem.readU32(ptr) !== 0;
				this.returnCdecl(cpu, nonNull ? 1 : 0);
				return true;
			}
			case '__uncaught_exceptions': {
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Mtx_init_in_situ': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				const mtxType = this.readArg(cpu, 1) >>> 0;
				if (mtx !== 0) {
					this.mutexLocks.set(mtx, 0);
					this.mutexThreadLocks.delete(mtx);
					this.mutexTypes.set(mtx, mtxType);
					mem.writeU32(mtx, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Mtx_lock': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				if (mtx !== 0) {
					this.lockMutexForTid(mem, mtx, this.getCurrentTid());
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Mtx_trylock': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				if (mtx !== 0) {
					const curTid = this.getCurrentTid();
					const perTid = this.mutexThreadLocks.get(mtx);
					const mtxType = this.mutexTypes.get(mtx) ?? 1;
					const isRecursive = (mtxType & 0x100) !== 0;
					let heldByOther = false;
					let heldBySelf = false;
					if (perTid) {
						for (const [tid, depth] of perTid.entries()) {
							if (depth > 0) {
								if (tid === curTid) heldBySelf = true;
								else heldByOther = true;
							}
						}
					}
					if (heldByOther || (heldBySelf && !isRecursive)) {
						this.setLastError(258); // WAIT_TIMEOUT
						this.returnCdecl(cpu, 2); // _Thrd_busy
						return true;
					}
					this.lockMutexForTid(mem, mtx, curTid);
				}
				this.returnCdecl(cpu, 0); // _Thrd_success
				return true;
			}
			case '_Mtx_unlock': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				if (mtx !== 0) {
					this.unlockMutexForTid(mem, mtx, this.getCurrentTid());
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Mtx_destroy_in_situ': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				if (mtx !== 0) {
					this.mutexLocks.delete(mtx);
					this.mutexThreadLocks.delete(mtx);
					this.mutexTypes.delete(mtx);
					mem.writeU32(mtx, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Mtx_current_owns': {
				const mtx = this.readArg(cpu, 0) >>> 0;
				const owned = mtx !== 0 && this.isMutexOwnedByTid(mem, mtx, this.getCurrentTid()) ? 1 : 0;
				this.returnCdecl(cpu, owned);
				return true;
			}
			case '_Thrd_detach': {
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Thrd_sleep': {
				const xt = this.readArg(cpu, 0);
				if (xt !== 0) {
					const sec = mem.readI64(xt);
					const nsec = mem.readI32(xt + 8);
					const targetMs = Number(sec) * 1000 + Math.floor(nsec / 1_000_000);
					const nowMs = Date.now() + (this.getVirtualTimeOffsetMsCb?.() ?? 0);
					const delta = targetMs - nowMs;
					if (delta > 0 && Number.isFinite(delta)) {
						this.advanceVirtualTimeMsCb?.(Math.min(delta, 500));
					}
				}
				this.returnCdecl(cpu, 0);
				this.onYieldThreadCb?.();
				return true;
			}
			case '_Thrd_yield': {
				this.returnCdecl(cpu, 0);
				this.onYieldThreadCb?.();
				return true;
			}
			case '?_Throw_Cpp_error@std@@YAXH@Z': {
				// [[noreturn]]: unwind to a matching guest SEH/C++ catch handler if present,
				// otherwise halt cleanly rather than returning into post-call 0xCC padding.
				const errCode = this.readArg(cpu, 0) | 0;
				const source = `?_Throw_Cpp_error@std@@YAXH@Z(${errCode})`;
				const typeNames = ['.?AVsystem_error@std@@', '.?AVruntime_error@std@@', '.?AVexception@std@@'];
				if (this.onThrowCxxExceptionCb?.(cpu, typeNames, `std::_Throw_Cpp_error(${errCode})`, source)) {
					return true;
				}
				const throwSite = cpu.esp >= 0x1000 && cpu.esp + 4 <= mem.byteLength ? mem.readU32(cpu.esp) : cpu.eip;
				haltWithCxxFault(cpu, mem, 0, 0, throwSite, source);
			}
			case '_Cnd_init_in_situ': {
				const cond = this.readArg(cpu, 0);
				if (cond !== 0) {
					this.condVars.add(cond);
					mem.writeU32(cond, 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Cnd_broadcast':
			case '_Cnd_signal': {
				const cond = this.readArg(cpu, 0) >>> 0;
				if (cond !== 0) {
					this.condVars.add(cond);
					mem.writeU32(cond, (mem.readU32(cond) + 1) >>> 0);
				}
				this.onCondSignalCb?.();
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Cnd_wait':
			case '_Cnd_timedwait': {
				const mtx = this.readArg(cpu, 1) >>> 0;
				if (mtx !== 0) {
					this.ensureMutexOwnedByTid(mem, mtx, this.getCurrentTid());
				}
				this.returnCdecl(cpu, 0);
				this.onYieldThreadCb?.();
				return true;
			}
			case '?sputc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QAEHD@Z': {
				// __thiscall int basic_streambuf<char>::sputc(char ch) (1 stack arg)
				const self = cpu.ecx >>> 0;
				const ch = this.readArg(cpu, 0) & 0xff;
				if (self !== 0 && self < mem.byteLength - 0x34) {
					const ipnext = mem.readU32((self + 0x20) >>> 0);
					const ipcount = mem.readU32((self + 0x30) >>> 0);
					if (ipnext !== 0 && ipcount !== 0) {
						const pnext = mem.readU32(ipnext);
						const pcount = mem.readU32(ipcount) | 0;
						if (pnext !== 0 && pcount > 0) {
							mem.writeU8(pnext, ch);
							mem.writeU32(ipnext, (pnext + 1) >>> 0);
							mem.writeU32(ipcount, (pcount - 1) >>> 0);
							this.returnStdcall(cpu, ch, 1);
							return true;
						}
					}
					// Fast path missed: tail-call virtual overflow(int _Meta) at vtable[+0x0c]
					// (same __thiscall 1-arg ABI, so [esp] and [esp+4] stay intact).
					const vtbl = mem.readU32(self) >>> 0;
					if (vtbl >= 0x10000 && vtbl < mem.byteLength - 0x10) {
						const overflowFn = mem.readU32((vtbl + 0x0c) >>> 0) >>> 0;
						if (overflowFn >= 0x10000 && overflowFn < mem.byteLength) {
							mem.writeU32((cpu.esp + 4) >>> 0, ch);
							cpu.ecx = self;
							cpu.eip = overflowFn;
							return true;
						}
					}
				}
				this.returnStdcall(cpu, 0xffff_ffff, 1); // EOF
				return true;
			}
			case '?sputn@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QAE_JPBD_J@Z': {
				// __thiscall streamsize sputn(const char* ptr, streamsize count) -> 3 stack dwords, returns int64
				const self = cpu.ecx >>> 0;
				const ptr = this.readArg(cpu, 0) >>> 0;
				const count = this.readArg(cpu, 1) | 0;
				let written = 0;
				if (self !== 0 && self < mem.byteLength - 0x34 && ptr !== 0 && count > 0) {
					const ipnext = mem.readU32((self + 0x20) >>> 0);
					const ipcount = mem.readU32((self + 0x30) >>> 0);
					if (ipnext !== 0 && ipcount !== 0) {
						const pnext = mem.readU32(ipnext);
						const pcount = mem.readU32(ipcount) | 0;
						if (pnext !== 0 && pcount >= count) {
							mem.writeBytes(pnext, mem.readBytes(ptr, count));
							mem.writeU32(ipnext, (pnext + count) >>> 0);
							mem.writeU32(ipcount, (pcount - count) >>> 0);
							written = count;
						} else {
							const vtbl = mem.readU32(self) >>> 0;
							if (vtbl >= 0x10000 && vtbl < mem.byteLength - 0x28) {
								const xsputnFn = mem.readU32((vtbl + 0x24) >>> 0) >>> 0;
								if (xsputnFn >= 0x10000 && xsputnFn < mem.byteLength) {
									cpu.ecx = self;
									cpu.eip = xsputnFn;
									return true;
								}
							}
							cpu.ecx = self;
							cpu.eip = this.ensureStreambufXsputnStub(mem);
							return true;
						}
					}
				}
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4 + 3 * 4) >>> 0;
				cpu.eax = written >>> 0;
				cpu.edx = 0;
				cpu.eip = retAddr;
				return true;
			}
			case '?xsputn@?$basic_streambuf@DU?$char_traits@D@std@@@std@@MAE_JPBD_J@Z': {
				// __thiscall streamsize xsputn(const char* ptr, streamsize count) -> 3 stack dwords, returns int64
				const self = cpu.ecx >>> 0;
				const ptr = this.readArg(cpu, 0) >>> 0;
				const count = this.readArg(cpu, 1) | 0;
				if (self !== 0 && self < mem.byteLength - 0x34 && ptr !== 0 && count > 0) {
					const ipnext = mem.readU32((self + 0x20) >>> 0);
					const ipcount = mem.readU32((self + 0x30) >>> 0);
					if (ipnext !== 0 && ipcount !== 0) {
						const pnext = mem.readU32(ipnext);
						const pcount = mem.readU32(ipcount) | 0;
						if (pnext !== 0 && pcount >= count) {
							mem.writeBytes(pnext, mem.readBytes(ptr, count));
							mem.writeU32(ipnext, (pnext + count) >>> 0);
							mem.writeU32(ipcount, (pcount - count) >>> 0);
							const retAddr = mem.readU32(cpu.esp);
							cpu.esp = (cpu.esp + 4 + 3 * 4) >>> 0;
							cpu.eax = count >>> 0;
							cpu.edx = 0;
							cpu.eip = retAddr;
							return true;
						}
					}
					cpu.ecx = self;
					cpu.eip = this.ensureStreambufXsputnStub(mem);
					return true;
				}
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4 + 3 * 4) >>> 0;
				cpu.eax = 0;
				cpu.edx = 0;
				cpu.eip = retAddr;
				return true;
			}
			case '?_Pninc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEPADXZ': {
				// __thiscall char* basic_streambuf<char>::_Pninc() (0 stack args)
				const self = cpu.ecx >>> 0;
				let prev = 0;
				if (self !== 0 && self < mem.byteLength - 0x34) {
					const ipnext = mem.readU32((self + 0x20) >>> 0);
					const ipcount = mem.readU32((self + 0x30) >>> 0);
					if (ipcount !== 0) {
						mem.writeU32(ipcount, (mem.readU32(ipcount) - 1) >>> 0);
					}
					if (ipnext !== 0) {
						prev = mem.readU32(ipnext) >>> 0;
						mem.writeU32(ipnext, (prev + 1) >>> 0);
					}
				}
				this.returnStdcall(cpu, prev, 0);
				return true;
			}
			case '?eback@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ip = self !== 0 ? mem.readU32((self + 0x0c) >>> 0) : 0;
				this.returnStdcall(cpu, ip !== 0 ? mem.readU32(ip) : 0, 0);
				return true;
			}
			case '?pbase@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ip = self !== 0 ? mem.readU32((self + 0x10) >>> 0) : 0;
				this.returnStdcall(cpu, ip !== 0 ? mem.readU32(ip) : 0, 0);
				return true;
			}
			case '?gptr@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ip = self !== 0 ? mem.readU32((self + 0x1c) >>> 0) : 0;
				this.returnStdcall(cpu, ip !== 0 ? mem.readU32(ip) : 0, 0);
				return true;
			}
			case '?pptr@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ip = self !== 0 ? mem.readU32((self + 0x20) >>> 0) : 0;
				this.returnStdcall(cpu, ip !== 0 ? mem.readU32(ip) : 0, 0);
				return true;
			}
			case '?egptr@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ig = self !== 0 ? mem.readU32((self + 0x1c) >>> 0) : 0;
				const ic = self !== 0 ? mem.readU32((self + 0x2c) >>> 0) : 0;
				const v = ig !== 0 && ic !== 0 ? (mem.readU32(ig) + (mem.readU32(ic) | 0)) >>> 0 : 0;
				this.returnStdcall(cpu, v, 0);
				return true;
			}
			case '?epptr@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IBEPADXZ': {
				const self = cpu.ecx >>> 0;
				const ip = self !== 0 ? mem.readU32((self + 0x20) >>> 0) : 0;
				const ic = self !== 0 ? mem.readU32((self + 0x30) >>> 0) : 0;
				const v = ip !== 0 && ic !== 0 ? (mem.readU32(ip) + (mem.readU32(ic) | 0)) >>> 0 : 0;
				this.returnStdcall(cpu, v, 0);
				return true;
			}
			case '?setstate@?$basic_ios@DU?$char_traits@D@std@@@std@@QAEXH_N@Z': {
				// __thiscall void basic_ios::setstate(int state, bool reraise)
				// MSVC x86 ios_base::_Mystate is at this + 0x0c.
				const self = cpu.ecx >>> 0;
				const state = this.readArg(cpu, 0) & 0x7;
				if (self !== 0 && state !== 0) {
					const cur = mem.readU32((self + 0x0c) >>> 0);
					mem.writeU32((self + 0x0c) >>> 0, (cur | state) >>> 0);
				}
				this.returnStdcall(cpu, 0, 2);
				return true;
			}
			case '?clear@?$basic_ios@DU?$char_traits@D@std@@@std@@QAEXH_N@Z': {
				// __thiscall void basic_ios::clear(int state, bool reraise)
				const self = cpu.ecx >>> 0;
				const state = this.readArg(cpu, 0) & 0x7;
				if (self !== 0) {
					mem.writeU32((self + 0x0c) >>> 0, state >>> 0);
				}
				this.returnStdcall(cpu, 0, 2);
				return true;
			}
			case '?exceptions@ios_base@std@@QAEXH@Z': {
				// __thiscall void ios_base::exceptions(iostate mask) (1 stack arg)
				// MSVC x86 ios_base::_Except is at this + 0x10.
				const self = cpu.ecx >>> 0;
				const mask = this.readArg(cpu, 0) & 0x7;
				if (self !== 0 && self < mem.byteLength - 0x14) {
					mem.writeU32((self + 0x10) >>> 0, mask >>> 0);
				}
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case '?sgetc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QAEHXZ': {
				// __thiscall int basic_streambuf<char>::sgetc() (0 stack args)
				const self = cpu.ecx >>> 0;
				let ret = 0xffffffff; // traits_type::eof()
				if (self !== 0 && self < mem.byteLength - 0x34) {
					const ignext = mem.readU32((self + 0x1c) >>> 0);
					const igcount = mem.readU32((self + 0x2c) >>> 0);
					if (ignext !== 0 && igcount !== 0) {
						const cnt = mem.readU32(igcount) | 0;
						const ptr = mem.readU32(ignext) >>> 0;
						if (cnt > 0 && ptr !== 0 && ptr < mem.byteLength) {
							ret = mem.readU8(ptr);
						}
					}
				}
				this.returnStdcall(cpu, ret, 0);
				return true;
			}
			case '?sbumpc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QAEHXZ': {
				// __thiscall int basic_streambuf<char>::sbumpc() (0 stack args)
				const self = cpu.ecx >>> 0;
				let ret = 0xffffffff; // traits_type::eof()
				if (self !== 0 && self < mem.byteLength - 0x34) {
					const ignext = mem.readU32((self + 0x1c) >>> 0);
					const igcount = mem.readU32((self + 0x2c) >>> 0);
					if (ignext !== 0 && igcount !== 0) {
						const cnt = mem.readU32(igcount) | 0;
						const ptr = mem.readU32(ignext) >>> 0;
						if (cnt > 0 && ptr !== 0 && ptr < mem.byteLength) {
							ret = mem.readU8(ptr);
							mem.writeU32(ignext, (ptr + 1) >>> 0);
							mem.writeU32(igcount, (cnt - 1) >>> 0);
						}
					}
				}
				this.returnStdcall(cpu, ret, 0);
				return true;
			}
			case '?snextc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QAEHXZ': {
				// __thiscall int basic_streambuf<char>::snextc() (0 stack args):
				// advance get pointer by 1 and return next char or EOF (-1).
				const self = cpu.ecx >>> 0;
				let ret = 0xffffffff; // traits_type::eof()
				if (self !== 0 && self < mem.byteLength - 0x34) {
					const ignext = mem.readU32((self + 0x1c) >>> 0);
					const igcount = mem.readU32((self + 0x2c) >>> 0);
					if (ignext !== 0 && igcount !== 0) {
						const cnt = mem.readU32(igcount) | 0;
						const ptr = mem.readU32(ignext) >>> 0;
						if (cnt > 0 && ptr !== 0 && ptr < mem.byteLength) {
							const nextPtr = (ptr + 1) >>> 0;
							const nextCnt = cnt - 1;
							mem.writeU32(ignext, nextPtr);
							mem.writeU32(igcount, nextCnt >>> 0);
							if (nextCnt > 0 && nextPtr < mem.byteLength) {
								ret = mem.readU8(nextPtr);
							}
						}
					}
				}
				this.returnStdcall(cpu, ret, 0);
				return true;
			}
			case '?_Init@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEXPAPAD0PAH001@Z': {
				// __thiscall void basic_streambuf::_Init(gbeg, gnext, gcnt, pbeg, pnext, pcnt)
				const self = cpu.ecx >>> 0;
				if (self !== 0) {
					mem.writeU32((self + 0x0c) >>> 0, this.readArg(cpu, 0) >>> 0); // _IGfirst
					mem.writeU32((self + 0x1c) >>> 0, this.readArg(cpu, 1) >>> 0); // _IGnext
					mem.writeU32((self + 0x2c) >>> 0, this.readArg(cpu, 2) >>> 0); // _IGcount
					mem.writeU32((self + 0x10) >>> 0, this.readArg(cpu, 3) >>> 0); // _IPfirst
					mem.writeU32((self + 0x20) >>> 0, this.readArg(cpu, 4) >>> 0); // _IPnext
					mem.writeU32((self + 0x30) >>> 0, this.readArg(cpu, 5) >>> 0); // _IPcount
				}
				this.returnStdcall(cpu, 0, 6);
				return true;
			}
			case '?always_noconv@codecvt_base@std@@QBE_NXZ': {
				this.returnStdcall(cpu, 1, 0);
				return true;
			}
			case '?write@?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV12@PBD_J@Z': {
				// __thiscall basic_ostream& write(const char* ptr, streamsize count)
				const self = cpu.ecx >>> 0;
				const ptr = this.readArg(cpu, 0) >>> 0;
				const count = this.readArg(cpu, 1) | 0; // low 32 bits of __int64
				if (self !== 0 && ptr !== 0 && count > 0) {
					const vtbl = mem.readU32(self);
					// Try writing through rdbuf at *(self + 4) if it's a valid streambuf with _IPnext/_IPcount
					const rdbuf = vtbl !== 0 ? mem.readU32((self + (mem.readI32(vtbl + 4) || 0) + 0x38) >>> 0) : 0;
					if (rdbuf >= 0x10000 && rdbuf < 0xf0000000) {
						const ipnext = mem.readU32((rdbuf + 0x20) >>> 0);
						const ipcount = mem.readU32((rdbuf + 0x30) >>> 0);
						if (ipnext !== 0 && ipcount !== 0) {
							let pnext = mem.readU32(ipnext);
							let pcount = mem.readU32(ipcount) | 0;
							if (pnext !== 0 && pcount >= count) {
								const bytes = mem.readBytes(ptr, count);
								mem.writeBytes(pnext, bytes);
								mem.writeU32(ipnext, (pnext + count) >>> 0);
								mem.writeU32(ipcount, (pcount - count) >>> 0);
							}
						}
					}
				}
				this.returnStdcall(cpu, self, 3);
				return true;
			}
			case '??1?$basic_streambuf@DU?$char_traits@D@std@@@std@@UAE@XZ':
			case '??1?$basic_istream@DU?$char_traits@D@std@@@std@@UAE@XZ':
			case '??1?$basic_ostream@DU?$char_traits@D@std@@@std@@UAE@XZ':
			case '??1?$basic_iostream@DU?$char_traits@D@std@@@std@@UAE@XZ':
			case '??1?$basic_ios@DU?$char_traits@D@std@@@std@@UAE@XZ':
			case '?_Osfx@?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEXXZ':
			case '?_Lock@?$basic_streambuf@DU?$char_traits@D@std@@@std@@UAEXXZ':
			case '?_Unlock@?$basic_streambuf@DU?$char_traits@D@std@@@std@@UAEXXZ': {
				// __thiscall (0 stack args)
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case '??0?$basic_ios@DU?$char_traits@D@std@@@std@@IAE@XZ': {
				// __thiscall (0 stack args): initialize MSVC x86 ios_base / basic_ios fields
				// so stack-allocated ostringstream/istringstream objects do not read uninitialized
				// _Wide (int64 at +0x20), _Tiestr (+0x3c), or _Fillch (+0x40) in operator<<.
				const self = cpu.ecx >>> 0;
				if (self !== 0 && self < mem.byteLength - 0x44) {
					mem.writeU32((self + 0x0c) >>> 0, 0); // ios_base::_Mystate = goodbit
					mem.writeU32((self + 0x10) >>> 0, 0); // ios_base::_Except = goodbit
					mem.writeU32((self + 0x14) >>> 0, 0x0201); // ios_base::_Fmtfl = skipws | dec
					mem.writeU32((self + 0x18) >>> 0, 6); // ios_base::_Prec lo = 6
					mem.writeU32((self + 0x1c) >>> 0, 0); // ios_base::_Prec hi = 0
					mem.writeU32((self + 0x20) >>> 0, 0); // ios_base::_Wide lo = 0
					mem.writeU32((self + 0x24) >>> 0, 0); // ios_base::_Wide hi = 0
					mem.writeU32((self + 0x28) >>> 0, 0); // ios_base::_Arr = null
					mem.writeU32((self + 0x2c) >>> 0, 0); // ios_base::_Calls = null
					mem.writeU32((self + 0x30) >>> 0, 0); // ios_base::_Ploc = null
					mem.writeU32((self + 0x38) >>> 0, 0); // basic_ios::_Mystrbuf = null
					mem.writeU32((self + 0x3c) >>> 0, 0); // basic_ios::_Tiestr = null
					mem.writeU8((self + 0x40) >>> 0, 0x20); // basic_ios::_Fillch = ' '
				}
				this.returnStdcall(cpu, self, 0);
				return true;
			}
			case '??0?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAE@XZ': {
				// __thiscall (0 stack args): initialize MSVC x86 basic_streambuf indirect pointers
				// so _Tidy() writes zero into this object instead of uninitialized stack garbage.
				const self = cpu.ecx >>> 0;
				if (self !== 0) {
					this.initBasicStreambuf(mem, self);
					mem.writeU32((self + 0x34) >>> 0, 0); // _Plocale
				}
				this.returnStdcall(cpu, self, 0);
				return true;
			}
			case '?_Init@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEXXZ': {
				// __thiscall (0 stack args)
				const self = cpu.ecx >>> 0;
				if (self !== 0) {
					this.initBasicStreambuf(mem, self);
				}
				this.returnStdcall(cpu, self, 0);
				return true;
			}
			case '??0?$basic_ostream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@_N@Z':
			case '??0?$basic_istream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@_N@Z': {
				// __thiscall MSVC vbbase ctor: (streambuf*, bool _Isstd, int _Init_vbbase) -> 3 stack args
				const self = cpu.ecx >>> 0;
				const strbuf = this.readArg(cpu, 0) >>> 0;
				if (self !== 0 && strbuf !== 0 && self < mem.byteLength - 8) {
					const vbptr = mem.readU32(self) >>> 0;
					const vbOff = vbptr >= 0x1000 && vbptr < mem.byteLength - 8 ? mem.readI32((vbptr + 4) >>> 0) : 0;
					const iosBase = (self + vbOff) >>> 0;
					if (vbOff !== 0 && iosBase >= 0x1000 && iosBase < mem.byteLength - 0x44) {
						mem.writeU32((iosBase + 0x20) >>> 0, 0); // _Wide lo
						mem.writeU32((iosBase + 0x24) >>> 0, 0); // _Wide hi
						mem.writeU32((iosBase + 0x38) >>> 0, strbuf);
						mem.writeU32((iosBase + 0x3c) >>> 0, 0); // _Tiestr
						mem.writeU8((iosBase + 0x40) >>> 0, 0x20); // _Fillch = ' '
					}
				}
				this.returnStdcall(cpu, self, 3);
				return true;
			}
			case '??0?$basic_iostream@DU?$char_traits@D@std@@@std@@QAE@PAV?$basic_streambuf@DU?$char_traits@D@std@@@1@@Z': {
				// __thiscall MSVC vbbase ctor: (streambuf*, int _Init_vbbase) -> 2 stack args
				const self = cpu.ecx >>> 0;
				const strbuf = this.readArg(cpu, 0) >>> 0;
				if (self !== 0 && strbuf !== 0 && self < mem.byteLength - 8) {
					const vbptr = mem.readU32(self) >>> 0;
					const vbOff = vbptr >= 0x1000 && vbptr < mem.byteLength - 8 ? mem.readI32((vbptr + 4) >>> 0) : 0;
					const iosBase = (self + vbOff) >>> 0;
					if (vbOff !== 0 && iosBase >= 0x1000 && iosBase < mem.byteLength - 0x44) {
						mem.writeU32((iosBase + 0x20) >>> 0, 0); // _Wide lo
						mem.writeU32((iosBase + 0x24) >>> 0, 0); // _Wide hi
						mem.writeU32((iosBase + 0x38) >>> 0, strbuf);
						mem.writeU32((iosBase + 0x3c) >>> 0, 0); // _Tiestr
						mem.writeU8((iosBase + 0x40) >>> 0, 0x20); // _Fillch = ' '
					}
				}
				this.returnStdcall(cpu, self, 2);
				return true;
			}
			case '?swap@?$basic_iostream@DU?$char_traits@D@std@@@std@@IAEXAAV12@@Z': {
				// __thiscall (1 stack arg)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
				return true;
			}
			case '?swap@?$basic_streambuf@DU?$char_traits@D@std@@@std@@IAEXAAV12@@Z': {
				// __thiscall (1 stack arg): swap buffer fields without changing indirect pointers
				const self = cpu.ecx >>> 0;
				const other = this.readArg(cpu, 0) >>> 0;
				if (self !== 0 && other !== 0 && self !== other) {
					const offsets = [0x04, 0x08, 0x14, 0x18, 0x24, 0x28, 0x34];
					for (const off of offsets) {
						const a = mem.readU32((self + off) >>> 0);
						const b = mem.readU32((other + off) >>> 0);
						mem.writeU32((self + off) >>> 0, b);
						mem.writeU32((other + off) >>> 0, a);
					}
				}
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '?seekg@?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV12@_JH@Z':
			case '?read@?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV12@PAD_J@Z': {
				// __thiscall (int64 + int32 = 3 stack dwords)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 3);
				return true;
			}
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@P6AAAVios_base@1@AAV21@@Z@Z': {
				// __thiscall basic_istream<char>& operator>>(ios_base& (__cdecl *)(ios_base&)) (1 stack arg)
				// Used by std::istringstream >> std::boolalpha when parsing Roblox FastFlags.
				// Do not write to iosBase + 0x14 (empirically holds an internal pointer on MSVC x86).
				const self = cpu.ecx >>> 0;
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AA_N@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAF@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAG@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAH@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAI@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAJ@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAK@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AA_J@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AA_K@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAM@Z':
			case '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AAN@Z': {
				// __thiscall basic_istream<char>& operator>>(T& _Val) (1 stack arg)
				const self = cpu.ecx >>> 0;
				const outPtr = this.readArg(cpu, 0) >>> 0;
				let iosBase = 0;
				let rdbuf = 0;
				if (self >= 0x1000 && self + 8 <= mem.byteLength) {
					const vbptr = mem.readU32(self) >>> 0;
					const vbOff = vbptr >= 0x1000 && vbptr + 8 <= mem.byteLength ? mem.readI32((vbptr + 4) >>> 0) : 0;
					iosBase = (self + vbOff) >>> 0;
					if (vbOff !== 0 && iosBase >= 0x1000 && iosBase + 0x3c <= mem.byteLength) {
						rdbuf = mem.readU32((iosBase + 0x38) >>> 0) >>> 0;
					}
				}
				let token = '';
				let sawEof = false;
				let reachedEof = false;
				if (rdbuf >= 0x1000 && rdbuf + 0x34 <= mem.byteLength) {
					const ignext = mem.readU32((rdbuf + 0x1c) >>> 0) >>> 0;
					const igcount = mem.readU32((rdbuf + 0x2c) >>> 0) >>> 0;
					if (
						ignext >= 0x1000 &&
						ignext + 4 <= mem.byteLength &&
						igcount >= 0x1000 &&
						igcount + 4 <= mem.byteLength
					) {
						let gnext = mem.readU32(ignext) >>> 0;
						let gcount = mem.readI32(igcount);
						while (gcount > 0 && gnext >= 0x1000 && gnext < mem.byteLength) {
							const b = mem.readU8(gnext);
							if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0b || b === 0x0c) {
								gnext = (gnext + 1) >>> 0;
								gcount--;
							} else {
								break;
							}
						}
						while (gcount > 0 && token.length < 64 && gnext >= 0x1000 && gnext < mem.byteLength) {
							const b = mem.readU8(gnext);
							if (b === 0 || b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0b || b === 0x0c) {
								break;
							}
							token += String.fromCharCode(b);
							gnext = (gnext + 1) >>> 0;
							gcount--;
						}
						mem.writeU32(ignext, gnext);
						mem.writeU32(igcount, Math.max(0, gcount) >>> 0);
						if (gcount <= 0) reachedEof = true;
						if (token.length === 0) sawEof = true;
					}
				}
				let ok = false;
				if (token.length > 0 && outPtr >= 0x1000 && outPtr + 8 <= mem.byteLength) {
					if (fn.endsWith('@AA_N@Z')) {
						const lower = token.toLowerCase();
						if (lower === 'true' || lower === '1') {
							mem.writeU8(outPtr, 1);
							ok = true;
						} else if (lower === 'false' || lower === '0') {
							mem.writeU8(outPtr, 0);
							ok = true;
						}
					} else if (fn.endsWith('@AAF@Z') || fn.endsWith('@AAG@Z')) {
						const n = Number.parseInt(token, 10);
						if (Number.isFinite(n)) {
							mem.writeU16(outPtr, n & 0xffff);
							ok = true;
						}
					} else if (fn.endsWith('@AAH@Z') || fn.endsWith('@AAI@Z') || fn.endsWith('@AAJ@Z') || fn.endsWith('@AAK@Z')) {
						const n = Number.parseInt(token, 10);
						if (Number.isFinite(n)) {
							mem.writeU32(outPtr, n >>> 0);
							ok = true;
						}
					} else if (fn.endsWith('@AA_J@Z') || fn.endsWith('@AA_K@Z')) {
						try {
							const bn = BigInt(token);
							mem.writeU32(outPtr, Number(bn & 0xffff_ffffn));
							mem.writeU32((outPtr + 4) >>> 0, Number((bn >> 32n) & 0xffff_ffffn));
							ok = true;
						} catch {}
					} else if (fn.endsWith('@AAM@Z')) {
						const f = Number.parseFloat(token);
						if (Number.isFinite(f)) {
							const buf = new ArrayBuffer(4);
							new DataView(buf).setFloat32(0, f, true);
							mem.writeU32(outPtr, new DataView(buf).getUint32(0, true));
							ok = true;
						}
					} else if (fn.endsWith('@AAN@Z')) {
						const d = Number.parseFloat(token);
						if (Number.isFinite(d)) {
							const buf = new ArrayBuffer(8);
							new DataView(buf).setFloat64(0, d, true);
							mem.writeU32(outPtr, new DataView(buf).getUint32(0, true));
							mem.writeU32((outPtr + 4) >>> 0, new DataView(buf).getUint32(4, true));
							ok = true;
						}
					}
				}
				if (ok) {
					if (reachedEof && iosBase >= 0x1000 && iosBase + 0x10 <= mem.byteLength) {
						const curState = mem.readU32((iosBase + 0x0c) >>> 0);
						mem.writeU32((iosBase + 0x0c) >>> 0, (curState | 0x01) >>> 0);
					}
				} else if (iosBase >= 0x1000 && iosBase + 0x10 <= mem.byteLength) {
					const curState = mem.readU32((iosBase + 0x0c) >>> 0);
					mem.writeU32((iosBase + 0x0c) >>> 0, (curState | 0x02 | (sawEof ? 0x01 : 0)) >>> 0);
				}
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '?seekg@?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV12@V?$fpos@U_Mbstatet@@@2@@Z': {
				// __thiscall basic_istream::seekg(fpos<_Mbstatet>): 24-byte struct passed by value (6 stack dwords)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 6);
				return true;
			}
			case '?tellg@?$basic_istream@DU?$char_traits@D@std@@@std@@QAE?AV?$fpos@U_Mbstatet@@@2@XZ': {
				// __thiscall returning hidden sret fpos* (1 stack arg)
				const sret = this.readArg(cpu, 0);
				if (sret !== 0) mem.zero(sret, 24);
				this.returnStdcall(cpu, sret, 1);
				return true;
			}
			case '?classic@locale@std@@SAABV12@XZ': {
				// static __cdecl const std::locale& locale::classic()
				const loc = this.ensureClassicLocale(mem);
				this.returnCdecl(cpu, loc);
				return true;
			}
			case '?flush@?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV12@XZ': {
				// __thiscall basic_ostream& basic_ostream::flush() (0 stack args)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 0);
				return true;
			}
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@H@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@I@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@J@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@K@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@M@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@_N@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@PBX@Z': {
				// __thiscall basic_ostream& operator<<(32-bit scalar/ptr) (1 stack arg)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
				return true;
			}
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@_J@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@_K@Z':
			case '??6?$basic_ostream@DU?$char_traits@D@std@@@std@@QAEAAV01@N@Z': {
				// __thiscall basic_ostream& operator<<(64-bit int64/uint64/double) (2 stack args)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 2);
				return true;
			}
			case '__vibe_smanip_noop': {
				// __cdecl void (*_Pfun)(ios_base&, __int64)
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '?setw@std@@YA?AU?$_Smanip@_J@1@_J@Z':
			case '?setprecision@std@@YA?AU?$_Smanip@_J@1@_J@Z': {
				// __cdecl _Smanip<__int64> setw/setprecision(__int64) -> hidden sret + int64 (3 stack args)
				const sret = this.readArg(cpu, 0);
				const lo = this.readArg(cpu, 1);
				const hi = this.readArg(cpu, 2);
				if (this.smanipNoopThunk === 0) {
					this.smanipNoopThunk = this.imports.register('msvcp140.dll', '__vibe_smanip_noop').thunkAddr;
				}
				if (sret !== 0) {
					mem.writeU32(sret, this.smanipNoopThunk);
					mem.writeU32((sret + 4) >>> 0, 0);
					mem.writeU32((sret + 8) >>> 0, lo);
					mem.writeU32((sret + 12) >>> 0, hi);
				}
				this.returnCdecl(cpu, sret);
				return true;
			}
			case '?getloc@ios_base@std@@QBE?AVlocale@2@XZ':
			case '?getloc@?$basic_streambuf@DU?$char_traits@D@std@@@std@@QBE?AVlocale@2@XZ': {
				// __thiscall std::locale ios_base/basic_streambuf::getloc() const -> hidden sret (1 stack arg)
				// MSVC x86 std::locale is 8 bytes with _Locimp* _Ptr at +0x04.
				const sret = this.readArg(cpu, 0);
				if (sret !== 0) {
					mem.writeU32(sret, 0);
					mem.writeU32((sret + 4) >>> 0, 0);
				}
				this.returnStdcall(cpu, sret, 1);
				return true;
			}
			case '?imbue@?$basic_ios@DU?$char_traits@D@std@@@std@@QAE?AVlocale@2@ABV32@@Z': {
				// __thiscall std::locale basic_ios::imbue(const std::locale&) -> hidden sret + ref (2 stack args)
				// MSVC x86 std::locale is 8 bytes with _Locimp* _Ptr at +0x04.
				// Zero both dwords so caller's temporary ~locale() skips _Decref on unowned memory.
				const sret = this.readArg(cpu, 0);
				if (sret !== 0) {
					mem.writeU32(sret, 0);
					mem.writeU32((sret + 4) >>> 0, 0);
				}
				this.returnStdcall(cpu, sret, 2);
				return true;
			}
			case '?uncaught_exception@std@@YA_NXZ': {
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_Cnd_destroy_in_situ': {
				const cond = this.readArg(cpu, 0);
				if (cond !== 0) this.condVars.delete(cond);
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_set_purecall_handler': {
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '_purecall': {
				// [[noreturn]]: pure virtual function call must halt cleanly rather than returning into 0xCC padding.
				const throwSite = cpu.esp >= 0x1000 && cpu.esp + 4 <= mem.byteLength ? mem.readU32(cpu.esp) : cpu.eip;
				haltWithCxxFault(cpu, mem, 0, 0, throwSite, '_purecall');
			}
			case '__CxxLongjmpUnwind': {
				this.returnStdcall(cpu, 0, 1);
				return true;
			}
			case '_Aligned_get_default_resource': {
				if (this.alignedDefaultResourceAddr === 0) {
					const vtbl = mem.heapAlloc(16, true);
					const allocThunk = this.imports.register('msvcp140_1.dll', '__vibe_pmr_alloc').thunkAddr;
					const deallocThunk = this.imports.register('msvcp140_1.dll', '__vibe_pmr_dealloc').thunkAddr;
					const eqThunk = this.imports.register('msvcp140_1.dll', '__vibe_pmr_eq').thunkAddr;
					const dtorThunk = this.imports.register('msvcp140_1.dll', '__vibe_pmr_dtor').thunkAddr;
					mem.writeU32(vtbl + 0, dtorThunk);
					mem.writeU32(vtbl + 4, allocThunk);
					mem.writeU32(vtbl + 8, deallocThunk);
					mem.writeU32(vtbl + 12, eqThunk);
					this.alignedDefaultResourceAddr = mem.heapAlloc(8, true);
					mem.writeU32(this.alignedDefaultResourceAddr + 0, vtbl);
				}
				this.returnCdecl(cpu, this.alignedDefaultResourceAddr);
				return true;
			}
			case '__vibe_pmr_alloc': {
				const bytes = Math.max(1, this.readArg(cpu, 0));
				this.returnStdcall(cpu, mem.heapAlloc(bytes, false), 2);
				return true;
			}
			case '__vibe_pmr_dealloc': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				this.returnStdcall(cpu, 0, 3);
				return true;
			}
			case '__vibe_pmr_eq': {
				const other = this.readArg(cpu, 0);
				this.returnStdcall(cpu, other === (cpu.ecx >>> 0) ? 1 : 0, 1);
				return true;
			}
			case '__vibe_pmr_dtor': {
				this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
				return true;
			}
			case '__vibe_locimp_dtor': {
				this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
				return true;
			}
			case '__vibe_locimp_ref':
			case '__vibe_locimp_decref': {
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case '??0facet@locale@std@@IAE@I@Z': {
				// __thiscall facet::facet(size_t refs)
				const self = cpu.ecx >>> 0;
				const refs = this.readArg(cpu, 0);
				if (self !== 0) mem.writeU32(self + 4, refs);
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '??0_Locinfo@std@@QAE@PBD@Z': {
				// __thiscall _Locinfo::_Locinfo(const char *name)
				const self = cpu.ecx >>> 0;
				if (self !== 0) {
					for (let i = 0; i < 64; i += 4) mem.writeU32(self + i, 0);
				}
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '??1_Locinfo@std@@QAE@XZ': {
				// __thiscall _Locinfo::~_Locinfo()
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case '?_Getcvt@_Locinfo@std@@QBE?AU_Cvtvec@@XZ': {
				// __thiscall _Cvtvec _Locinfo::_Getcvt() const (hidden sret arg)
				const outPtr = this.readArg(cpu, 0);
				if (outPtr !== 0) {
					for (let i = 0; i < 44; i += 4) mem.writeU32(outPtr + i, 0);
					mem.writeU32(outPtr + 0, 0); // _Page = CP_ACP
					mem.writeU32(outPtr + 4, 1); // _Mbcurmax = 1
				}
				this.returnStdcall(cpu, outPtr, 1);
				return true;
			}
			case '?_Getcoll@_Locinfo@std@@QBE?AU_Collvec@@XZ': {
				// __thiscall _Collvec _Locinfo::_Getcoll() const (hidden sret arg)
				const outPtr = this.readArg(cpu, 0);
				if (outPtr !== 0) {
					mem.writeU32(outPtr + 0, 0); // _Page = CP_ACP / C locale
					mem.writeU32(outPtr + 4, 0); // _LocaleName = NULL
				}
				this.returnStdcall(cpu, outPtr, 1);
				return true;
			}
			case '?_Getfalse@_Locinfo@std@@QBEPBDXZ': {
				if (this.falseStrPtr === 0) {
					this.falseStrPtr = mem.heapAlloc(6, true);
					mem.writeCString(this.falseStrPtr, 'false');
				}
				this.returnStdcall(cpu, this.falseStrPtr, 0);
				return true;
			}
			case '?_Gettrue@_Locinfo@std@@QBEPBDXZ': {
				if (this.trueStrPtr === 0) {
					this.trueStrPtr = mem.heapAlloc(5, true);
					mem.writeCString(this.trueStrPtr, 'true');
				}
				this.returnStdcall(cpu, this.trueStrPtr, 0);
				return true;
			}
			case '??Bid@locale@std@@QAEIXZ': {
				// __thiscall locale::id::operator size_t()
				const self = cpu.ecx >>> 0;
				const isHleDataThunk = self >= 0xf0000000;
				let id = 0;
				if (self !== 0) {
					id = isHleDataThunk ? (this.localeIds.get(self) ?? 0) : mem.readU32(self);
				}
				if (id === 0) {
					id = this.nextLocaleId++;
					if (self !== 0) {
						if (isHleDataThunk) this.localeIds.set(self, id);
						else mem.writeU32(self, id);
					}
				}
				this.returnStdcall(cpu, id, 0);
				return true;
			}
			case '??4?$_Yarn@D@std@@QAEAAV01@PBD@Z': {
				// __thiscall _Yarn<char>::operator=(const char *)
				const self = cpu.ecx >>> 0;
				const strPtr = this.readArg(cpu, 0);
				if (self !== 0) mem.writeU32(self, strPtr);
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '?c_str@?$_Yarn@D@std@@QBEPBDXZ': {
				// __thiscall const char *_Yarn<char>::c_str() const
				const self = cpu.ecx >>> 0;
				const ptr = self !== 0 ? mem.readU32(self) >>> 0 : 0;
				if (ptr !== 0) {
					this.returnStdcall(cpu, ptr, 0);
				} else {
					if (this.emptyStrPtr === 0) {
						this.emptyStrPtr = mem.heapAlloc(1, true);
						mem.writeU8(this.emptyStrPtr, 0);
					}
					this.returnStdcall(cpu, this.emptyStrPtr, 0);
				}
				return true;
			}
			case '??0?$codecvt@_WDU_Mbstatet@@@std@@QAE@I@Z': {
				// __thiscall codecvt<wchar_t, char, mbstate_t>::codecvt(size_t refs)
				const self = cpu.ecx >>> 0;
				const refs = this.readArg(cpu, 0);
				if (self !== 0) mem.writeU32(self + 4, refs);
				this.returnStdcall(cpu, self, 1);
				return true;
			}
			case '?_Init@locale@std@@CAPAV_Locimp@12@_N@Z':
			case '?_Getgloballocale@locale@std@@CAPAV_Locimp@12@XZ': {
				// __cdecl locale::_Locimp *locale::_Init(bool) / locale::_Getgloballocale()
				if (this.defaultLocimp === 0) {
					this.defaultLocimp = this.allocLocimp(mem);
				}
				this.returnCdecl(cpu, this.defaultLocimp);
				return true;
			}
			case '?_New_Locimp@_Locimp@locale@std@@CAPAV123@ABV123@@Z': {
				// __cdecl _Locimp::_New_Locimp(const _Locimp &)
				const ptr = this.allocLocimp(mem);
				this.returnCdecl(cpu, ptr);
				return true;
			}
			case '?_Locimp_Addfac@_Locimp@locale@std@@CAXPAV123@PAVfacet@23@I@Z': {
				// __cdecl void _Locimp::_Locimp_Addfac(_Locimp *, facet *, size_t)
				this.returnCdecl(cpu, 0);
				return true;
			}
			case '??0_Lockit@std@@QAE@H@Z': {
				// __thiscall _Lockit::_Lockit(int kind)
				this.returnStdcall(cpu, cpu.ecx >>> 0, 1);
				return true;
			}
			case '??1_Lockit@std@@QAE@XZ': {
				// __thiscall _Lockit::~_Lockit()
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case '?_Getcat@?$codecvt@DDU_Mbstatet@@@std@@SAIPAPBVfacet@locale@2@PBV42@@Z':
			case '?_Getcat@?$codecvt@_WDU_Mbstatet@@@std@@SAIPAPBVfacet@locale@2@PBV42@@Z':
			case '?_Getcat@?$ctype@D@std@@SAIPAPBVfacet@locale@2@PBV42@@Z':
			case '?_Getcat@?$ctype@_W@std@@SAIPAPBVfacet@locale@2@PBV42@@Z':
			case '?_Getcat@?$time_put@DV?$ostreambuf_iterator@DU?$char_traits@D@std@@@std@@@std@@SAIPAPBVfacet@locale@2@PBV42@@Z': {
				// __cdecl size_t facet::_Getcat(const facet **ppFacet, const locale *pLoc)
				const ppFacet = this.readArg(cpu, 0);
				if (ppFacet !== 0 && mem.readU32(ppFacet) === 0) {
					const facet = this.allocLocimp(mem);
					if (fn.includes('?$ctype@D@')) {
						// Populate a real 256-entry MSVC ctype<char> mask table at facet+8
						const table = mem.heapAlloc(256 * 2, true);
						for (let ch = 0; ch < 256; ch++) {
							let mask = 0;
							if (ch === 9 || ch === 10 || ch === 11 || ch === 12 || ch === 13 || ch === 32) mask |= 0x48; // _SPACE
							if (ch >= 48 && ch <= 57) mask |= 0x04; // _DIGIT
							if (ch >= 65 && ch <= 90) mask |= 0x01; // _UPPER
							if (ch >= 97 && ch <= 122) mask |= 0x02; // _LOWER
							if ((ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102)) mask |= 0x80; // _HEX
							if (ch < 32 || ch === 127) mask |= 0x20; // _CONTROL
							if (ch >= 33 && ch <= 126 && !(ch >= 48 && ch <= 57) && !(ch >= 65 && ch <= 90) && !(ch >= 97 && ch <= 122)) mask |= 0x10; // _PUNCT
							mem.writeU16(table + ch * 2, mask);
						}
						mem.writeU32(facet + 8, table);
					}
					mem.writeU32(ppFacet, facet);
				}
				this.returnCdecl(cpu, 4);
				return true;
			}
			case '?put@?$time_put@DV?$ostreambuf_iterator@DU?$char_traits@D@std@@@std@@@std@@QBE?AV?$ostreambuf_iterator@DU?$char_traits@D@std@@@2@V32@AAVios_base@2@DPBUtm@@PBD3@Z': {
				// __thiscall ostreambuf_iterator put(sret, iter_lo, iter_hi, ios_base&, char fill, const tm*, const char* first, const char* last)
				const sret = this.readArg(cpu, 0) >>> 0;
				const iterLo = this.readArg(cpu, 1) >>> 0;
				const iterHi = this.readArg(cpu, 2) >>> 0;
				if (sret !== 0) {
					mem.writeU32(sret, iterLo);
					mem.writeU32((sret + 4) >>> 0, iterHi);
				}
				this.returnStdcall(cpu, sret, 8);
				return true;
			}
			case '?flags@ios_base@std@@QAEHH@Z': {
				// __thiscall int ios_base::flags(int fmtfl) -> MSVC x86 _Fmtfl is at this + 0x14
				const self = cpu.ecx >>> 0;
				const next = this.readArg(cpu, 0) >>> 0;
				let old = 0;
				if (self !== 0) {
					old = mem.readU32((self + 0x14) >>> 0);
					mem.writeU32((self + 0x14) >>> 0, next);
				}
				this.returnStdcall(cpu, old, 1);
				return true;
			}
			case '?_Decref@facet@locale@std@@UAEPAV_Facet_base@3@XZ':
			case '?_Incref@facet@locale@std@@UAEXXZ': {
				this.returnStdcall(cpu, 0, 0);
				return true;
			}
			case '?in@?$codecvt@_WDU_Mbstatet@@@std@@QBEHAAU_Mbstatet@@PBD1AAPBDPA_W3AAPA_W@Z': {
				// __thiscall result codecvt::in(state, from, from_end, from_next, to, to_end, to_next)
				let from = this.readArg(cpu, 1);
				const fromEnd = this.readArg(cpu, 2);
				const pFromNext = this.readArg(cpu, 3);
				let to = this.readArg(cpu, 4);
				const toEnd = this.readArg(cpu, 5);
				const pToNext = this.readArg(cpu, 6);
				while (from < fromEnd && to + 2 <= toEnd) {
					const b = mem.readU8(from++);
					mem.writeU16(to, b);
					to += 2;
				}
				if (pFromNext !== 0) mem.writeU32(pFromNext, from);
				if (pToNext !== 0) mem.writeU32(pToNext, to);
				this.returnStdcall(cpu, from < fromEnd ? 1 : 0, 7); // 0=ok, 1=partial
				return true;
			}
			case '?out@?$codecvt@_WDU_Mbstatet@@@std@@QBEHAAU_Mbstatet@@PB_W1AAPB_WPAD3AAPAD@Z': {
				// __thiscall result codecvt::out(state, from, from_end, from_next, to, to_end, to_next)
				let from = this.readArg(cpu, 1);
				const fromEnd = this.readArg(cpu, 2);
				const pFromNext = this.readArg(cpu, 3);
				let to = this.readArg(cpu, 4);
				const toEnd = this.readArg(cpu, 5);
				const pToNext = this.readArg(cpu, 6);
				while (from + 2 <= fromEnd && to < toEnd) {
					const w = mem.readU16(from);
					from += 2;
					mem.writeU8(to++, w & 0xff);
				}
				if (pFromNext !== 0) mem.writeU32(pFromNext, from);
				if (pToNext !== 0) mem.writeU32(pToNext, to);
				this.returnStdcall(cpu, from < fromEnd ? 1 : 0, 7);
				return true;
			}
			case '?_Xlength_error@std@@YAXPBD@Z':
			case '?_Xout_of_range@std@@YAXPBD@Z':
			case '?_Xinvalid_argument@std@@YAXPBD@Z':
			case '?_Xoverflow_error@std@@YAXPBD@Z': {
				// [[noreturn]]: unwind to a matching guest SEH/C++ catch handler if present,
				// otherwise halt cleanly rather than returning into post-call 0xCC padding.
				const msgPtr = this.readArg(cpu, 0) >>> 0;
				const msg = msgPtr >= 0x1000 && msgPtr < mem.byteLength ? mem.readCString(msgPtr, 128) : '';
				const source = `${fn}("${msg}")`;
				const typeNames = fn.includes('_Xout_of_range')
					? ['.?AVout_of_range@std@@', '.?AVlogic_error@std@@', '.?AVexception@std@@']
					: fn.includes('_Xinvalid_argument')
						? ['.?AVinvalid_argument@std@@', '.?AVlogic_error@std@@', '.?AVexception@std@@']
						: fn.includes('_Xoverflow_error')
							? ['.?AVoverflow_error@std@@', '.?AVruntime_error@std@@', '.?AVexception@std@@']
							: ['.?AVlength_error@std@@', '.?AVlogic_error@std@@', '.?AVexception@std@@'];
				if (this.onThrowCxxExceptionCb?.(cpu, typeNames, msg || fn, source)) {
					return true;
				}
				const throwSite = cpu.esp >= 0x1000 && cpu.esp + 4 <= mem.byteLength ? mem.readU32(cpu.esp) : cpu.eip;
				haltWithCxxFault(cpu, mem, 0, 0, throwSite, source);
			}
			case '?_Xbad_alloc@std@@YAXXZ':
			case '?_Xbad_function_call@std@@YAXXZ':
			case '?_Throw_C_error@std@@YAXH@Z':
			case '?_Throw_future_error@std@@YAXABVerror_code@1@@Z':
			case '?_Rethrow_future_exception@std@@YAXVexception_ptr@1@@Z':
			case '?__ExceptionPtrRethrow@@YAXPBX@Z':
			case '?_Xregex_error@std@@YAXW4error_type@regex_constants@1@@Z': {
				// [[noreturn]]: unwind to a matching guest SEH/C++ catch handler if present,
				// otherwise halt cleanly rather than returning into post-call 0xCC padding.
				const codeArg =
					fn.includes('_Throw_C_error') || fn.includes('_Xregex_error')
						? (this.readArg(cpu, 0) | 0)
						: 0;
				const source =
					fn.includes('_Throw_C_error') || fn.includes('_Xregex_error')
						? `${fn}(${codeArg})`
						: fn;
				const typeNames = fn.includes('_Xbad_alloc')
					? ['.?AVbad_alloc@std@@', '.?AVexception@std@@']
					: fn.includes('_Xbad_function_call')
						? ['.?AVbad_function_call@std@@', '.?AVexception@std@@']
						: fn.includes('_Throw_C_error')
							? ['.?AVsystem_error@std@@', '.?AVruntime_error@std@@', '.?AVexception@std@@']
							: fn.includes('_Throw_future_error')
								? ['.?AVfuture_error@std@@', '.?AVlogic_error@std@@', '.?AVexception@std@@']
								: fn.includes('_Xregex_error')
									? ['.?AVregex_error@std@@', '.?AVruntime_error@std@@', '.?AVexception@std@@']
									: ['.?AVexception@std@@'];
				if (this.onThrowCxxExceptionCb?.(cpu, typeNames, source, source)) {
					return true;
				}
				const throwSite = cpu.esp >= 0x1000 && cpu.esp + 4 <= mem.byteLength ? mem.readU32(cpu.esp) : cpu.eip;
				haltWithCxxFault(cpu, mem, 0, 0, throwSite, source);
			}
			case '?toupper@?$ctype@D@std@@QBEDD@Z': {
				const ch = this.readArg(cpu, 0) & 0xff;
				this.returnStdcall(cpu, ch >= 97 && ch <= 122 ? ch - 32 : ch, 1);
				return true;
			}
			case '?tolower@?$ctype@D@std@@QBEDD@Z': {
				const ch = this.readArg(cpu, 0) & 0xff;
				this.returnStdcall(cpu, ch >= 65 && ch <= 90 ? ch + 32 : ch, 1);
				return true;
			}
			case '?toupper@?$ctype@D@std@@QBEPBDPADPBD@Z': {
				let p = this.readArg(cpu, 0);
				const end = this.readArg(cpu, 1);
				while (p < end) {
					const ch = mem.readU8(p);
					if (ch >= 97 && ch <= 122) mem.writeU8(p, ch - 32);
					p = (p + 1) >>> 0;
				}
				this.returnStdcall(cpu, end, 2);
				return true;
			}
			case '?tolower@?$ctype@D@std@@QBEPBDPADPBD@Z': {
				let p = this.readArg(cpu, 0);
				const end = this.readArg(cpu, 1);
				while (p < end) {
					const ch = mem.readU8(p);
					if (ch >= 65 && ch <= 90) mem.writeU8(p, ch + 32);
					p = (p + 1) >>> 0;
				}
				this.returnStdcall(cpu, end, 2);
				return true;
			}
			case '?widen@?$ctype@D@std@@QBEDD@Z': {
				this.returnStdcall(cpu, this.readArg(cpu, 0) & 0xff, 1);
				return true;
			}
			case '?widen@?$ctype@D@std@@QBEPBDPBD0PAD@Z': {
				let first = this.readArg(cpu, 0);
				const last = this.readArg(cpu, 1);
				let dst = this.readArg(cpu, 2);
				while (first < last) {
					mem.writeU8(dst, mem.readU8(first));
					first = (first + 1) >>> 0;
					dst = (dst + 1) >>> 0;
				}
				this.returnStdcall(cpu, last, 3);
				return true;
			}
			case '?narrow@?$ctype@D@std@@QBEDDD@Z': {
				this.returnStdcall(cpu, this.readArg(cpu, 0) & 0xff, 2);
				return true;
			}
			case '?narrow@?$ctype@D@std@@QBEPBDPBD0DPAD@Z': {
				let first = this.readArg(cpu, 0);
				const last = this.readArg(cpu, 1);
				let dst = this.readArg(cpu, 3);
				while (first < last) {
					mem.writeU8(dst, mem.readU8(first));
					first = (first + 1) >>> 0;
					dst = (dst + 1) >>> 0;
				}
				this.returnStdcall(cpu, last, 4);
				return true;
			}
			case '?is@?$ctype@D@std@@QBE_NFD@Z': {
				const mask = this.readArg(cpu, 0) & 0xffff;
				const ch = this.readArg(cpu, 1) & 0xff;
				let m = 0;
				if (ch === 9 || ch === 10 || ch === 11 || ch === 12 || ch === 13 || ch === 32) m |= 0x48;
				if (ch >= 48 && ch <= 57) m |= 0x04;
				if (ch >= 65 && ch <= 90) m |= 0x01;
				if (ch >= 97 && ch <= 122) m |= 0x02;
				if ((ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102)) m |= 0x80;
				if (ch < 32 || ch === 127) m |= 0x20;
				if (ch >= 33 && ch <= 126 && !(ch >= 48 && ch <= 57) && !(ch >= 65 && ch <= 90) && !(ch >= 97 && ch <= 122)) m |= 0x10;
				this.returnStdcall(cpu, (mask & m) !== 0 ? 1 : 0, 2);
				return true;
			}
			case '?toupper@?$ctype@_W@std@@QBE_W_W@Z': {
				const ch = this.readArg(cpu, 0) & 0xffff;
				this.returnStdcall(cpu, ch >= 97 && ch <= 122 ? ch - 32 : ch, 1);
				return true;
			}
			case '?tolower@?$ctype@_W@std@@QBE_W_W@Z': {
				const ch = this.readArg(cpu, 0) & 0xffff;
				this.returnStdcall(cpu, ch >= 65 && ch <= 90 ? ch + 32 : ch, 1);
				return true;
			}
			case '?widen@?$ctype@_W@std@@QBE_WD@Z': {
				this.returnStdcall(cpu, this.readArg(cpu, 0) & 0xff, 1);
				return true;
			}
			case '?narrow@?$ctype@_W@std@@QBED_WD@Z': {
				const ch = this.readArg(cpu, 0) & 0xffff;
				const dflt = this.readArg(cpu, 1) & 0xff;
				this.returnStdcall(cpu, ch < 128 ? ch : dflt, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private allocLocimp(mem: GuestMemory): number {
		if (this.locimpVtbl === 0) {
			const vtbl = mem.heapAlloc(16 * 4, true);
			// [0] scalar deleting dtor (1 arg), [1] _Incref (0 args), [2] _Decref (0 args)
			const dtor = this.imports.register('msvcp140.dll', '__vibe_locimp_dtor').thunkAddr;
			const ref = this.imports.register('msvcp140.dll', '__vibe_locimp_ref').thunkAddr;
			const decref = this.imports.register('msvcp140.dll', '__vibe_locimp_decref').thunkAddr;
			mem.writeU32(vtbl + 0, dtor);
			mem.writeU32(vtbl + 4, ref);
			mem.writeU32(vtbl + 8, decref);
			for (let i = 3; i < 16; i++) mem.writeU32(vtbl + i * 4, ref);
			this.locimpVtbl = vtbl;
		}
		const ptr = mem.heapAlloc(64, true);
		mem.writeU32(ptr + 0, this.locimpVtbl);
		mem.writeU32(ptr + 4, 1); // _Refs = 1
		return ptr;
	}

	private dispatchGenericCom(cpu: X86Cpu, method: string): boolean {
		const mem = cpu.mem;
		const self = this.readArg(cpu, 0);
		const state = this.comObjects.get(self);
		switch (method) {
			case 'QueryInterface': {
				const ppv = this.readArg(cpu, 2);
				if (ppv !== 0) {
					if (state) state.refCount++;
					mem.writeU32(ppv, self);
				}
				this.returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'AddRef': {
				const rc = state ? ++state.refCount : 1;
				this.returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'Release': {
				const rc = state ? Math.max(0, --state.refCount) : 0;
				if (rc === 0) {
					this.comObjects.delete(self);
					mem.heapFree(self);
				}
				this.returnStdcall(cpu, rc, 1);
				return true;
			}
			default:
				return false;
		}
	}
}

function encodeUtf16LeWithNul(text: string): Uint8Array {
	const out = new Uint8Array((text.length + 1) * 2);
	const dv = new DataView(out.buffer);
	for (let i = 0; i < text.length; i++) {
		dv.setUint16(i * 2, text.charCodeAt(i), true);
	}
	return out;
}
