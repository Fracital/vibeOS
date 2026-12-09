// Authentic gocryptfs v2 cryptographic primitives and format helpers.
// Implements gocryptfs.conf (version 2 with GCMIV128, HKDF, DirIV, EMENames,
// LongNames, Raw64), RFC 7914 scrypt, HKDF-SHA256, AES-256-EME filename
// encryption over WebCrypto AES-CBC, AES-256-GCM 4 KiB block encryption,
// and BitLocker-style 48-digit recovery keyslot wrapping.

export const GOCRYPTFS_CONF_NAME = 'gocryptfs.conf';
export const GOCRYPTFS_DIRIV_NAME = 'gocryptfs.diriv';
export const GOCRYPTFS_LONGNAME_PREFIX = 'gocryptfs.longname.';
export const GOCRYPTFS_LONGNAME_SUFFIX = '.name';
export const GOCRYPTFS_LONGNAME_MAX = 255;

export const GOCRYPTFS_HEADER_VERSION = new Uint8Array([0x00, 0x02]);
export const GOCRYPTFS_HEADER_LEN = 18;
export const GOCRYPTFS_FILE_ID_LEN = 16;
export const GOCRYPTFS_DIRIV_LEN = 16;
export const GOCRYPTFS_MASTER_KEY_LEN = 32;
export const GOCRYPTFS_BLOCK_PLAINTEXT_SIZE = 4096;
export const GOCRYPTFS_BLOCK_IV_LEN = 16;
export const GOCRYPTFS_BLOCK_TAG_LEN = 16;
export const GOCRYPTFS_BLOCK_OVERHEAD = GOCRYPTFS_BLOCK_IV_LEN + GOCRYPTFS_BLOCK_TAG_LEN;
export const GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE = GOCRYPTFS_BLOCK_PLAINTEXT_SIZE + GOCRYPTFS_BLOCK_OVERHEAD;

export const GOCRYPTFS_DEFAULT_FEATURE_FLAGS = [
	'GCMIV128',
	'HKDF',
	'DirIV',
	'EMENames',
	'LongNames',
	'Raw64',
] as const;

export const HKDF_INFO_GCM_CONTENT = 'AES-GCM file content encryption';
export const HKDF_INFO_EME_FILENAME = 'EME filename encryption';
export const HKDF_INFO_KEY_WRAP = 'AES-GCM masterkey encryption';

export interface ScryptObject {
	Salt: string;
	N: number;
	R: number;
	P: number;
	KeyLen: number;
}

export interface GocryptfsConf {
	Creator: string;
	EncryptedKey: string;
	ScryptObject: ScryptObject;
	Version: 2;
	FeatureFlags: string[];
	RecoveryKeyId?: string;
	RecoveryEncryptedKey?: string;
	RecoveryScryptObject?: ScryptObject;
}

export interface DerivedKeys {
	masterKey: Uint8Array;
	contentKey: Uint8Array;
	emeKey: Uint8Array;
}

export interface InitConfOptions {
	creator?: string;
	scryptN?: number;
	scryptR?: number;
	scryptP?: number;
	recoveryKey?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
	bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export const randomBytes = (length: number): Uint8Array => {
	const out = new Uint8Array(length);
	const maxChunk = 65536;
	for (let offset = 0; offset < length; offset += maxChunk) {
		crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + maxChunk)));
	}
	return out;
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
	}
	return btoa(binary);
};

export const base64ToBytes = (b64: string): Uint8Array => {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
};

export const bytesToBase64Url = (bytes: Uint8Array): string =>
	bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

export const base64UrlToBytes = (b64url: string): Uint8Array => {
	const normalized = b64url.replace(/-/g, '+').replace(/_/g, '/');
	const pad = (4 - (normalized.length % 4)) % 4;
	return base64ToBytes(normalized + '='.repeat(pad));
};

// Generate a BitLocker-style 48-digit recovery key (8 groups of 6 digits).
// Each 6-digit group is a 16-bit CSPRNG integer multiplied by 11, matching
// BitLocker's per-group divisibility-by-11 checksum.
export const generateRecoveryKey = (): string => {
	const raw = randomBytes(16);
	const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
	const groups: string[] = [];
	for (let i = 0; i < 8; i++) {
		const word = view.getUint16(i * 2, true);
		const group = word * 11;
		groups.push(String(group).padStart(6, '0'));
	}
	return groups.join('-');
};

export const normalizeRecoveryKey = (input: string): string => {
	const digits = input.replace(/[^0-9]/g, '');
	if (digits.length !== 48) return '';
	const groups: string[] = [];
	for (let i = 0; i < 8; i++) groups.push(digits.slice(i * 6, (i + 1) * 6));
	return groups.join('-');
};

export const isValidRecoveryKey = (input: string): boolean => {
	const normalized = normalizeRecoveryKey(input);
	if (!normalized) return false;
	const groups = normalized.split('-');
	if (groups.length !== 8) return false;
	for (const group of groups) {
		const value = Number(group);
		if (!Number.isInteger(value) || value % 11 !== 0 || value / 11 > 65535) return false;
	}
	return true;
};

export const formatRecoveryKeyTxt = (
	recoveryKey: string,
	keyId: string,
	label = 'vibeos_crypt (/home/user)'
): string => {
	const date = new Date().toISOString();
	return [
		'vibeOS Disk Encryption Recovery Key',
		'===================================',
		'',
		'Keep this recovery key in a safe place outside this device.',
		'You can use it at boot or with `cryptsetup luksOpen --recovery-key` to unlock your volume.',
		'',
		'Volume:          ' + label,
		'Key Identifier:  ' + keyId,
		'Generated (UTC): ' + date,
		'',
		'Recovery Key:',
		recoveryKey,
		'',
	].join('\n');
};

// RFC 7914 scrypt using WebCrypto PBKDF2-HMAC-SHA256 and pure-TS Salsa20/8 ROMix.
const pbkdf2Sha256Single = async (
	password: Uint8Array,
	salt: Uint8Array,
	dkLen: number
): Promise<Uint8Array> => {
	const key = await crypto.subtle.importKey('raw', toArrayBuffer(password), 'PBKDF2', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', hash: 'SHA-256', salt: toArrayBuffer(salt), iterations: 1 },
		key,
		dkLen * 8
	);
	return new Uint8Array(bits);
};

const rotl32 = (v: number, c: number): number => (v << c) | (v >>> (32 - c));

const salsa20_8 = (B: Uint32Array): void => {
	let x0 = B[0];
	let x1 = B[1];
	let x2 = B[2];
	let x3 = B[3];
	let x4 = B[4];
	let x5 = B[5];
	let x6 = B[6];
	let x7 = B[7];
	let x8 = B[8];
	let x9 = B[9];
	let x10 = B[10];
	let x11 = B[11];
	let x12 = B[12];
	let x13 = B[13];
	let x14 = B[14];
	let x15 = B[15];

	for (let i = 0; i < 8; i += 2) {
		x4 ^= rotl32((x0 + x12) | 0, 7);
		x8 ^= rotl32((x4 + x0) | 0, 9);
		x12 ^= rotl32((x8 + x4) | 0, 13);
		x0 ^= rotl32((x12 + x8) | 0, 18);

		x9 ^= rotl32((x5 + x1) | 0, 7);
		x13 ^= rotl32((x9 + x5) | 0, 9);
		x1 ^= rotl32((x13 + x9) | 0, 13);
		x5 ^= rotl32((x1 + x13) | 0, 18);

		x14 ^= rotl32((x10 + x6) | 0, 7);
		x2 ^= rotl32((x14 + x10) | 0, 9);
		x6 ^= rotl32((x2 + x14) | 0, 13);
		x10 ^= rotl32((x6 + x2) | 0, 18);

		x3 ^= rotl32((x15 + x11) | 0, 7);
		x7 ^= rotl32((x3 + x15) | 0, 9);
		x11 ^= rotl32((x7 + x3) | 0, 13);
		x15 ^= rotl32((x11 + x7) | 0, 18);

		x1 ^= rotl32((x0 + x3) | 0, 7);
		x2 ^= rotl32((x1 + x0) | 0, 9);
		x3 ^= rotl32((x2 + x1) | 0, 13);
		x0 ^= rotl32((x3 + x2) | 0, 18);

		x6 ^= rotl32((x5 + x4) | 0, 7);
		x7 ^= rotl32((x6 + x5) | 0, 9);
		x4 ^= rotl32((x7 + x6) | 0, 13);
		x5 ^= rotl32((x4 + x7) | 0, 18);

		x11 ^= rotl32((x10 + x9) | 0, 7);
		x8 ^= rotl32((x11 + x10) | 0, 9);
		x9 ^= rotl32((x8 + x11) | 0, 13);
		x10 ^= rotl32((x9 + x8) | 0, 18);

		x12 ^= rotl32((x15 + x14) | 0, 7);
		x13 ^= rotl32((x12 + x15) | 0, 9);
		x14 ^= rotl32((x13 + x12) | 0, 13);
		x15 ^= rotl32((x14 + x13) | 0, 18);
	}

	B[0] = (B[0] + x0) | 0;
	B[1] = (B[1] + x1) | 0;
	B[2] = (B[2] + x2) | 0;
	B[3] = (B[3] + x3) | 0;
	B[4] = (B[4] + x4) | 0;
	B[5] = (B[5] + x5) | 0;
	B[6] = (B[6] + x6) | 0;
	B[7] = (B[7] + x7) | 0;
	B[8] = (B[8] + x8) | 0;
	B[9] = (B[9] + x9) | 0;
	B[10] = (B[10] + x10) | 0;
	B[11] = (B[11] + x11) | 0;
	B[12] = (B[12] + x12) | 0;
	B[13] = (B[13] + x13) | 0;
	B[14] = (B[14] + x14) | 0;
	B[15] = (B[15] + x15) | 0;
};

const blockMix = (
	src: Uint32Array,
	srcOffset: number,
	dst: Uint32Array,
	dstOffset: number,
	r: number,
	X: Uint32Array
): void => {
	const lastBlock = srcOffset + (2 * r - 1) * 16;
	for (let i = 0; i < 16; i++) X[i] = src[lastBlock + i];
	for (let i = 0; i < 2 * r; i++) {
		const blockOff = srcOffset + i * 16;
		for (let j = 0; j < 16; j++) X[j] ^= src[blockOff + j];
		salsa20_8(X);
		const outOff = dstOffset + ((i & 1) === 0 ? (i >>> 1) : r + (i >>> 1)) * 16;
		for (let j = 0; j < 16; j++) dst[outOff + j] = X[j];
	}
};

const roMix = (B: Uint32Array, blockOffset: number, r: number, N: number): void => {
	const blockWords = 32 * r;
	const V = new Uint32Array(N * blockWords);
	const X = new Uint32Array(blockWords);
	const Y = new Uint32Array(blockWords);
	const scratch = new Uint32Array(16);

	for (let i = 0; i < blockWords; i++) X[i] = B[blockOffset + i];
	for (let i = 0; i < N; i++) {
		V.set(X, i * blockWords);
		blockMix(X, 0, Y, 0, r, scratch);
		X.set(Y);
	}
	const mask = N - 1;
	const integerifyIdx = (2 * r - 1) * 16;
	for (let i = 0; i < N; i++) {
		const j = (X[integerifyIdx] >>> 0) & mask;
		const vOff = j * blockWords;
		for (let k = 0; k < blockWords; k++) X[k] ^= V[vOff + k];
		blockMix(X, 0, Y, 0, r, scratch);
		X.set(Y);
	}
	for (let i = 0; i < blockWords; i++) B[blockOffset + i] = X[i];
};

export const scryptDerive = async (
	password: string | Uint8Array,
	salt: Uint8Array,
	N: number,
	r: number,
	p: number,
	dkLen: number
): Promise<Uint8Array> => {
	if (N < 2 || (N & (N - 1)) !== 0) throw new Error('scrypt N must be a power of 2 >= 2');
	if (r < 1 || p < 1 || dkLen < 1) throw new Error('invalid scrypt parameters');
	const passBytes = typeof password === 'string' ? encoder.encode(password) : password;
	const blockSize = 128 * r;
	const Bbytes = await pbkdf2Sha256Single(passBytes, salt, p * blockSize);
	const Bview = new DataView(Bbytes.buffer, Bbytes.byteOffset, Bbytes.byteLength);
	const Bwords = new Uint32Array(Bbytes.byteLength / 4);
	for (let i = 0; i < Bwords.length; i++) Bwords[i] = Bview.getUint32(i * 4, true);

	const wordsPerBlock = 32 * r;
	for (let i = 0; i < p; i++) {
		roMix(Bwords, i * wordsPerBlock, r, N);
	}

	const mixed = new Uint8Array(Bbytes.byteLength);
	const mixedView = new DataView(mixed.buffer);
	for (let i = 0; i < Bwords.length; i++) mixedView.setUint32(i * 4, Bwords[i], true);
	return pbkdf2Sha256Single(passBytes, mixed, dkLen);
};

export const hkdfSha256 = async (
	ikm: Uint8Array,
	info: string,
	length: number,
	salt: Uint8Array = new Uint8Array(0)
): Promise<Uint8Array> => {
	const baseKey = await crypto.subtle.importKey('raw', toArrayBuffer(ikm), 'HKDF', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: toArrayBuffer(salt),
			info: toArrayBuffer(encoder.encode(info)),
		},
		baseKey,
		length * 8
	);
	return new Uint8Array(bits);
};

export const deriveSubkeys = async (masterKey: Uint8Array): Promise<DerivedKeys> => {
	const [contentKey, emeKey] = await Promise.all([
		hkdfSha256(masterKey, HKDF_INFO_GCM_CONTENT, 32),
		hkdfSha256(masterKey, HKDF_INFO_EME_FILENAME, 32),
	]);
	return { masterKey, contentKey, emeKey };
};

// Key wrapping uses HKDF-derived AES-256-GCM key with a 16-byte IV and 8-byte zero AAD.
const wrapMasterKey = async (masterKey: Uint8Array, scryptKey: Uint8Array): Promise<string> => {
	const wrapKeyBytes = await hkdfSha256(scryptKey, HKDF_INFO_KEY_WRAP, 32);
	const aesKey = await crypto.subtle.importKey('raw', toArrayBuffer(wrapKeyBytes), 'AES-GCM', false, ['encrypt']);
	const iv = randomBytes(GOCRYPTFS_BLOCK_IV_LEN);
	const aad = new Uint8Array(8);
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad), tagLength: 128 },
			aesKey,
			toArrayBuffer(masterKey)
		)
	);
	const blob = new Uint8Array(iv.length + ct.length);
	blob.set(iv, 0);
	blob.set(ct, iv.length);
	return bytesToBase64(blob);
};

const unwrapMasterKey = async (encryptedKeyB64: string, scryptKey: Uint8Array): Promise<Uint8Array> => {
	const blob = base64ToBytes(encryptedKeyB64);
	if (blob.length < GOCRYPTFS_BLOCK_IV_LEN + GOCRYPTFS_BLOCK_TAG_LEN + 1) {
		throw new Error('corrupt EncryptedKey payload');
	}
	const iv = blob.subarray(0, GOCRYPTFS_BLOCK_IV_LEN);
	const ct = blob.subarray(GOCRYPTFS_BLOCK_IV_LEN);
	const wrapKeyBytes = await hkdfSha256(scryptKey, HKDF_INFO_KEY_WRAP, 32);
	const aesKey = await crypto.subtle.importKey('raw', toArrayBuffer(wrapKeyBytes), 'AES-GCM', false, ['decrypt']);
	const aad = new Uint8Array(8);
	const plain = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad), tagLength: 128 },
		aesKey,
		toArrayBuffer(ct)
	);
	return new Uint8Array(plain);
};

export const createGocryptfsConf = async (
	passphrase: string,
	options: InitConfOptions = {}
): Promise<{ conf: GocryptfsConf; keys: DerivedKeys; recoveryKey: string; recoveryKeyId: string }> => {
	const N = options.scryptN ?? 16384;
	const R = options.scryptR ?? 8;
	const P = options.scryptP ?? 1;
	const KeyLen = 32;

	const masterKey = randomBytes(GOCRYPTFS_MASTER_KEY_LEN);
	const passSalt = randomBytes(32);
	const passScryptKey = await scryptDerive(passphrase, passSalt, N, R, P, KeyLen);
	const encryptedKey = await wrapMasterKey(masterKey, passScryptKey);

	const recoveryKey = options.recoveryKey ? normalizeRecoveryKey(options.recoveryKey) : generateRecoveryKey();
	if (!recoveryKey) throw new Error('invalid recovery key format');
	const recoveryKeyId = crypto.randomUUID();
	const recoverySalt = randomBytes(32);
	const recoveryScryptKey = await scryptDerive(recoveryKey, recoverySalt, N, R, P, KeyLen);
	const recoveryEncryptedKey = await wrapMasterKey(masterKey, recoveryScryptKey);

	const conf: GocryptfsConf = {
		Creator: options.creator ?? 'vibeOS gocryptfs v2.4',
		EncryptedKey: encryptedKey,
		ScryptObject: {
			Salt: bytesToBase64(passSalt),
			N,
			R,
			P,
			KeyLen,
		},
		Version: 2,
		FeatureFlags: [...GOCRYPTFS_DEFAULT_FEATURE_FLAGS],
		RecoveryKeyId: recoveryKeyId,
		RecoveryEncryptedKey: recoveryEncryptedKey,
		RecoveryScryptObject: {
			Salt: bytesToBase64(recoverySalt),
			N,
			R,
			P,
			KeyLen,
		},
	};
	const keys = await deriveSubkeys(masterKey);
	return { conf, keys, recoveryKey, recoveryKeyId };
};

export const unlockGocryptfsConf = async (
	conf: GocryptfsConf,
	secret: string
): Promise<{ keys: DerivedKeys; method: 'passphrase' | 'recovery' }> => {
	if (conf.Version !== 2) throw new Error('unsupported gocryptfs version: ' + String(conf.Version));
	// Try passphrase slot first unless the input matches a 48-digit recovery key.
	const normalizedRecovery = isValidRecoveryKey(secret) ? normalizeRecoveryKey(secret) : '';
	if (normalizedRecovery && conf.RecoveryEncryptedKey && conf.RecoveryScryptObject) {
		try {
			const rs = conf.RecoveryScryptObject;
			const scryptKey = await scryptDerive(
				normalizedRecovery,
				base64ToBytes(rs.Salt),
				rs.N,
				rs.R,
				rs.P,
				rs.KeyLen
			);
			const masterKey = await unwrapMasterKey(conf.RecoveryEncryptedKey, scryptKey);
			return { keys: await deriveSubkeys(masterKey), method: 'recovery' };
		} catch {
			// Fall through to passphrase slot in case user literally set a 48-digit passphrase.
		}
	}

	const ps = conf.ScryptObject;
	const passScryptKey = await scryptDerive(secret, base64ToBytes(ps.Salt), ps.N, ps.R, ps.P, ps.KeyLen);
	try {
		const masterKey = await unwrapMasterKey(conf.EncryptedKey, passScryptKey);
		return { keys: await deriveSubkeys(masterKey), method: 'passphrase' };
	} catch {
		throw new Error('wrong passphrase or recovery key');
	}
};

export const rewrapPassphraseSlot = async (
	conf: GocryptfsConf,
	masterKey: Uint8Array,
	newPassphrase: string
): Promise<GocryptfsConf> => {
	const ps = conf.ScryptObject;
	const nextSalt = randomBytes(32);
	const scryptKey = await scryptDerive(newPassphrase, nextSalt, ps.N, ps.R, ps.P, ps.KeyLen);
	const encryptedKey = await wrapMasterKey(masterKey, scryptKey);
	return {
		...conf,
		EncryptedKey: encryptedKey,
		ScryptObject: { ...ps, Salt: bytesToBase64(nextSalt) },
	};
};

export const rewrapRecoverySlot = async (
	conf: GocryptfsConf,
	masterKey: Uint8Array,
	customRecoveryKey?: string
): Promise<{ conf: GocryptfsConf; recoveryKey: string; recoveryKeyId: string }> => {
	const rs = conf.RecoveryScryptObject ?? conf.ScryptObject;
	const recoveryKey = customRecoveryKey ? normalizeRecoveryKey(customRecoveryKey) : generateRecoveryKey();
	if (!recoveryKey) throw new Error('invalid recovery key format');
	const recoveryKeyId = crypto.randomUUID();
	const nextSalt = randomBytes(32);
	const scryptKey = await scryptDerive(recoveryKey, nextSalt, rs.N, rs.R, rs.P, rs.KeyLen);
	const recoveryEncryptedKey = await wrapMasterKey(masterKey, scryptKey);
	return {
		conf: {
			...conf,
			RecoveryKeyId: recoveryKeyId,
			RecoveryEncryptedKey: recoveryEncryptedKey,
			RecoveryScryptObject: { ...rs, Salt: bytesToBase64(nextSalt) },
		},
		recoveryKey,
		recoveryKeyId,
	};
};

// AES-256-EME (Halevi-Rogaway) built on native WebCrypto AES-CBC single-block primitives.
const ZERO_IV = new Uint8Array(16);
const PKCS7_FULL_PAD = new Uint8Array(16).fill(16);

export const importEmeKey = (emeKeyBytes: Uint8Array): Promise<CryptoKey> =>
	crypto.subtle.importKey('raw', toArrayBuffer(emeKeyBytes), 'AES-CBC', false, ['encrypt', 'decrypt']);

export const importContentKey = (contentKeyBytes: Uint8Array): Promise<CryptoKey> =>
	crypto.subtle.importKey('raw', toArrayBuffer(contentKeyBytes), 'AES-GCM', false, ['encrypt', 'decrypt']);

const aesEcbEncryptBlock = async (key: CryptoKey, block: Uint8Array): Promise<Uint8Array> => {
	const out = new Uint8Array(
		await crypto.subtle.encrypt({ name: 'AES-CBC', iv: toArrayBuffer(ZERO_IV) }, key, toArrayBuffer(block))
	);
	return out.subarray(0, 16);
};

// Decrypt a single 16-byte block with WebCrypto AES-CBC by appending a forged
// valid PKCS#7 padding block C2 = E_K(0x10..0x10 ^ C1) so CBC strips it cleanly.
const aesEcbDecryptBlock = async (key: CryptoKey, block: Uint8Array): Promise<Uint8Array> => {
	const forgedPlain = new Uint8Array(16);
	for (let i = 0; i < 16; i++) forgedPlain[i] = PKCS7_FULL_PAD[i] ^ block[i];
	const c2 = await aesEcbEncryptBlock(key, forgedPlain);
	const joined = new Uint8Array(32);
	joined.set(block, 0);
	joined.set(c2, 16);
	const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(ZERO_IV) }, key, toArrayBuffer(joined));
	return new Uint8Array(plain);
};

const xorBlocks = (a: Uint8Array, b: Uint8Array): Uint8Array => {
	const out = new Uint8Array(16);
	for (let i = 0; i < 16; i++) out[i] = a[i] ^ b[i];
	return out;
};

// GF(2^128) multiplication by 2 with polynomial x^128 + x^7 + x^2 + x + 1 (0x87),
// matching gocryptfs internal/eme multByTwo.
const multByTwo = (inp: Uint8Array): Uint8Array => {
	const out = new Uint8Array(16);
	out[0] = (inp[0] << 1) & 0xff;
	if (inp[15] >= 128) out[0] ^= 0x87;
	for (let j = 1; j < 16; j++) {
		out[j] = (inp[j] << 1) & 0xff;
		if (inp[j - 1] >= 128) out[j] += 1;
	}
	return out;
};

const tabulateL = async (key: CryptoKey, m: number): Promise<Uint8Array[]> => {
	const eZero = await aesEcbEncryptBlock(key, ZERO_IV);
	const table: Uint8Array[] = [];
	let li = eZero;
	for (let i = 0; i < m; i++) {
		li = multByTwo(li);
		table.push(li);
	}
	return table;
};

const emeTransform = async (
	key: CryptoKey,
	tweak: Uint8Array,
	input: Uint8Array,
	decrypt: boolean
): Promise<Uint8Array> => {
	if (tweak.length !== 16) throw new Error('EME tweak (diriv) must be 16 bytes');
	if (input.length === 0 || input.length % 16 !== 0) {
		throw new Error('EME input must be a non-empty multiple of 16 bytes');
	}
	const m = input.length / 16;
	if (m > 128) throw new Error('EME input exceeds maximum 128 blocks');
	const aesBlock = decrypt ? aesEcbDecryptBlock : aesEcbEncryptBlock;
	const LTable = await tabulateL(key, m);

	const P: Uint8Array[] = [];
	for (let j = 0; j < m; j++) P.push(input.subarray(j * 16, (j + 1) * 16));

	const PPP = await Promise.all(P.map((pj, j) => aesBlock(key, xorBlocks(pj, LTable[j]))));

	const SP = new Uint8Array(16);
	for (let j = 1; j < m; j++) {
		for (let i = 0; i < 16; i++) SP[i] ^= PPP[j][i];
	}
	const MP = xorBlocks(xorBlocks(PPP[0], SP), tweak);
	const MC = await aesBlock(key, MP);
	const M = xorBlocks(MP, MC);

	const CCC: Uint8Array[] = new Array(m);
	let Mj = M;
	for (let j = 1; j < m; j++) {
		Mj = multByTwo(Mj);
		CCC[j] = xorBlocks(PPP[j], Mj);
	}
	const CCC0 = xorBlocks(MC, tweak);
	for (let j = 1; j < m; j++) {
		for (let i = 0; i < 16; i++) CCC0[i] ^= CCC[j][i];
	}
	CCC[0] = CCC0;

	const outBlocks = await Promise.all(CCC.map((cj, j) => aesBlock(key, cj).then((b) => xorBlocks(b, LTable[j]))));
	const result = new Uint8Array(input.length);
	for (let j = 0; j < m; j++) result.set(outBlocks[j], j * 16);
	return result;
};

const padPkcs7 = (data: Uint8Array): Uint8Array => {
	const padLen = 16 - (data.length % 16);
	const out = new Uint8Array(data.length + padLen);
	out.set(data, 0);
	out.fill(padLen, data.length);
	return out;
};

const unpadPkcs7 = (data: Uint8Array): Uint8Array => {
	if (data.length === 0 || data.length % 16 !== 0) throw new Error('invalid PKCS#7 padded length');
	const padLen = data[data.length - 1];
	if (padLen < 1 || padLen > 16 || padLen > data.length) throw new Error('invalid PKCS#7 padding');
	for (let i = data.length - padLen; i < data.length; i++) {
		if (data[i] !== padLen) throw new Error('corrupt PKCS#7 padding');
	}
	return data.subarray(0, data.length - padLen);
};

export const encryptFilename = async (
	emeKey: CryptoKey,
	dirIv: Uint8Array,
	plainName: string
): Promise<string> => {
	const raw = encoder.encode(plainName);
	const padded = padPkcs7(raw);
	const cipher = await emeTransform(emeKey, dirIv, padded, false);
	return bytesToBase64Url(cipher);
};

export const decryptFilename = async (
	emeKey: CryptoKey,
	dirIv: Uint8Array,
	cipherName: string
): Promise<string> => {
	const cipher = base64UrlToBytes(cipherName);
	const padded = await emeTransform(emeKey, dirIv, cipher, true);
	const plain = unpadPkcs7(padded);
	return decoder.decode(plain);
};

export const isLongCipherName = (cipherName: string): boolean => cipherName.length > GOCRYPTFS_LONGNAME_MAX;

export const hashLongName = async (cipherName: string): Promise<{ hashName: string; sidecarName: string }> => {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(cipherName))));
	const hashName = GOCRYPTFS_LONGNAME_PREFIX + bytesToBase64Url(digest);
	return { hashName, sidecarName: hashName + GOCRYPTFS_LONGNAME_SUFFIX };
};

export const isLongNameSidecar = (name: string): boolean =>
	name.startsWith(GOCRYPTFS_LONGNAME_PREFIX) && name.endsWith(GOCRYPTFS_LONGNAME_SUFFIX);

export const isLongNameHash = (name: string): boolean =>
	name.startsWith(GOCRYPTFS_LONGNAME_PREFIX) && !name.endsWith(GOCRYPTFS_LONGNAME_SUFFIX);

// File content block encryption (AES-256-GCM, 16-byte IV, AAD = uint64be(blockNo) || FileID).
export const makeBlockAad = (blockNo: number, fileId: Uint8Array): Uint8Array => {
	const aad = new Uint8Array(8 + GOCRYPTFS_FILE_ID_LEN);
	const view = new DataView(aad.buffer);
	view.setBigUint64(0, BigInt(blockNo), false);
	aad.set(fileId, 8);
	return aad;
};

export const createFileHeader = (fileId: Uint8Array = randomBytes(GOCRYPTFS_FILE_ID_LEN)): Uint8Array => {
	const header = new Uint8Array(GOCRYPTFS_HEADER_LEN);
	header[0] = GOCRYPTFS_HEADER_VERSION[0];
	header[1] = GOCRYPTFS_HEADER_VERSION[1];
	header.set(fileId, 2);
	return header;
};

export const parseFileHeader = (data: Uint8Array): { version: number; fileId: Uint8Array } => {
	if (data.length < GOCRYPTFS_HEADER_LEN) throw new Error('encrypted file too short for header');
	const version = (data[0] << 8) | data[1];
	if (version !== 2) throw new Error('unsupported gocryptfs file header version: ' + version);
	return { version, fileId: data.subarray(2, GOCRYPTFS_HEADER_LEN) };
};

export const encryptBlock = async (
	contentKey: CryptoKey,
	fileId: Uint8Array,
	blockNo: number,
	plaintextBlock: Uint8Array
): Promise<Uint8Array> => {
	const iv = randomBytes(GOCRYPTFS_BLOCK_IV_LEN);
	const aad = makeBlockAad(blockNo, fileId);
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad), tagLength: 128 },
			contentKey,
			toArrayBuffer(plaintextBlock)
		)
	);
	const out = new Uint8Array(GOCRYPTFS_BLOCK_IV_LEN + ct.length);
	out.set(iv, 0);
	out.set(ct, GOCRYPTFS_BLOCK_IV_LEN);
	return out;
};

export const decryptBlock = async (
	contentKey: CryptoKey,
	fileId: Uint8Array,
	blockNo: number,
	ciphertextBlock: Uint8Array
): Promise<Uint8Array> => {
	if (ciphertextBlock.length < GOCRYPTFS_BLOCK_OVERHEAD) {
		throw new Error('corrupt ciphertext block at index ' + blockNo);
	}
	const iv = ciphertextBlock.subarray(0, GOCRYPTFS_BLOCK_IV_LEN);
	const ct = ciphertextBlock.subarray(GOCRYPTFS_BLOCK_IV_LEN);
	const aad = makeBlockAad(blockNo, fileId);
	const plain = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad), tagLength: 128 },
		contentKey,
		toArrayBuffer(ct)
	);
	return new Uint8Array(plain);
};

export const encryptFileBytes = async (contentKey: CryptoKey, plaintext: Uint8Array): Promise<Uint8Array> => {
	if (plaintext.length === 0) return new Uint8Array(0);
	const fileId = randomBytes(GOCRYPTFS_FILE_ID_LEN);
	const header = createFileHeader(fileId);
	const blockCount = Math.ceil(plaintext.length / GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
	const blocks: Promise<Uint8Array>[] = [];
	for (let blockNo = 0; blockNo < blockCount; blockNo++) {
		const start = blockNo * GOCRYPTFS_BLOCK_PLAINTEXT_SIZE;
		const end = Math.min(plaintext.length, start + GOCRYPTFS_BLOCK_PLAINTEXT_SIZE);
		blocks.push(encryptBlock(contentKey, fileId, blockNo, plaintext.subarray(start, end)));
	}
	const encryptedBlocks = await Promise.all(blocks);
	const totalLen =
		GOCRYPTFS_HEADER_LEN + encryptedBlocks.reduce((acc, b) => acc + b.length, 0);
	const out = new Uint8Array(totalLen);
	out.set(header, 0);
	let offset = GOCRYPTFS_HEADER_LEN;
	for (const block of encryptedBlocks) {
		out.set(block, offset);
		offset += block.length;
	}
	return out;
};

export const decryptFileBytes = async (contentKey: CryptoKey, ciphertext: Uint8Array): Promise<Uint8Array> => {
	if (ciphertext.length === 0) return new Uint8Array(0);
	const { fileId } = parseFileHeader(ciphertext);
	const body = ciphertext.subarray(GOCRYPTFS_HEADER_LEN);
	if (body.length === 0) return new Uint8Array(0);
	const blockCount = Math.ceil(body.length / GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
	const blocks: Promise<Uint8Array>[] = [];
	for (let blockNo = 0; blockNo < blockCount; blockNo++) {
		const start = blockNo * GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE;
		const end = Math.min(body.length, start + GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
		blocks.push(decryptBlock(contentKey, fileId, blockNo, body.subarray(start, end)));
	}
	const decryptedBlocks = await Promise.all(blocks);
	const totalLen = decryptedBlocks.reduce((acc, b) => acc + b.length, 0);
	const out = new Uint8Array(totalLen);
	let offset = 0;
	for (const block of decryptedBlocks) {
		out.set(block, offset);
		offset += block.length;
	}
	return out;
};

export const ciphertextSizeToPlaintextSize = (ciphertextSize: number): number => {
	if (ciphertextSize === 0) return 0;
	if (ciphertextSize <= GOCRYPTFS_HEADER_LEN) return 0;
	const body = ciphertextSize - GOCRYPTFS_HEADER_LEN;
	const fullBlocks = Math.floor(body / GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE);
	const remainder = body % GOCRYPTFS_BLOCK_CIPHERTEXT_SIZE;
	let plainSize = fullBlocks * GOCRYPTFS_BLOCK_PLAINTEXT_SIZE;
	if (remainder > GOCRYPTFS_BLOCK_OVERHEAD) {
		plainSize += remainder - GOCRYPTFS_BLOCK_OVERHEAD;
	}
	return plainSize;
};
