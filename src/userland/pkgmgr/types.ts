export type PackageFormat = 'deb' | 'rpm';

export type VersionOperator = '<<' | '<=' | '=' | '>=' | '>>' | '<' | '>';

export interface VersionConstraint {
	op: VersionOperator;
	version: string;
}

export interface DependencyRef {
	name: string;
	arch?: string;
	constraint?: VersionConstraint;
}

export type DependencyClause = DependencyRef[];

export interface PackageEntry {
	name: string;
	version: string;
	arch: string;
	format: PackageFormat;
	repo?: string;
	filename: string;
	size?: number;
	installedSize?: number;
	sha256?: string;
	sha1?: string;
	md5?: string;
	summary?: string;
	description?: string;
	section?: string;
	priority?: string;
	depends: DependencyClause[];
	preDepends: DependencyClause[];
	provides: DependencyRef[];
	conflicts: DependencyRef[];
	replaces: DependencyRef[];
	breaks: DependencyRef[];
}

export interface ReleaseChecksum {
	hash: string;
	size: number;
	path: string;
}

export interface ReleaseInfo {
	origin?: string;
	label?: string;
	suite?: string;
	codename?: string;
	version?: string;
	date?: string;
	architectures: string[];
	components: string[];
	sha256: ReleaseChecksum[];
	sha1: ReleaseChecksum[];
	md5sum: ReleaseChecksum[];
	rawFields: Record<string, string>;
}

export interface RepomdDataEntry {
	type: string;
	location: string;
	checksumType?: string;
	checksum?: string;
	openChecksumType?: string;
	openChecksum?: string;
	size?: number;
	openSize?: number;
	timestamp?: number;
}

export interface RepomdInfo {
	revision?: string;
	data: Record<string, RepomdDataEntry>;
}

export interface SessionFs {
	mkdir(path: string, options?: {recursive?: boolean; mode?: number}): void | Promise<void>;
	writeFile(path: string, data: Uint8Array, options?: {mode?: number}): void | Promise<void>;
	symlink?(target: string, path: string): void | Promise<void>;
	readFile?(path: string): Uint8Array | undefined | Promise<Uint8Array | undefined>;
	unlink?(path: string): void | Promise<void>;
	exists?(path: string): boolean | Promise<boolean>;
}

export interface InstalledPackage {
	name: string;
	version: string;
	arch: string;
	format: PackageFormat;
	repo?: string;
	files: string[];
	provides: DependencyRef[];
	depends: DependencyClause[];
	preDepends: DependencyClause[];
	conflicts: DependencyRef[];
	installedAt: string;
}

export interface ArchiveEntry {
	path: string;
	type: 'file' | 'dir' | 'symlink';
	mode: number;
	size: number;
	data?: Uint8Array;
	linkname?: string;
}

export interface UnpackResult {
	format: PackageFormat;
	entries: ArchiveEntry[];
	control?: string;
	headerTags?: Record<string, string>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

export function decodeUtf8(bytes: Uint8Array): string {
	return textDecoder.decode(bytes);
}

export function encodeUtf8(text: string): Uint8Array {
	return textEncoder.encode(text);
}

export function isGzip(bytes: Uint8Array): boolean {
	return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export async function decompressGzip(bytes: Uint8Array): Promise<Uint8Array> {
	if (!isGzip(bytes)) {
		return bytes;
	}
	if (typeof globalThis.DecompressionStream === 'function') {
		const ds = new globalThis.DecompressionStream('gzip');
		const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
		const buffer = await new Response(stream).arrayBuffer();
		return new Uint8Array(buffer);
	}
	const mod = 'node:zlib';
	const zlib = (await import(mod)) as {gunzipSync(data: Uint8Array): Uint8Array};
	return new Uint8Array(zlib.gunzipSync(bytes));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	if (globalThis.crypto && globalThis.crypto.subtle) {
		const digest = await globalThis.crypto.subtle.digest(
			'SHA-256',
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
		);
		const view = new Uint8Array(digest);
		let out = '';
		for (let i = 0; i < view.length; i++) {
			out += view[i].toString(16).padStart(2, '0');
		}
		return out;
	}
	const mod = 'node:crypto';
	const crypto = (await import(mod)) as {
		createHash(alg: string): {update(data: Uint8Array): {digest(enc: string): string}};
	};
	return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function normalizeInstallPath(rawPath: string): string | null {
	let cleaned = rawPath.replaceAll('\\', '/');
	while (cleaned.startsWith('./')) {
		cleaned = cleaned.slice(2);
	}
	cleaned = cleaned.replace(/^\/+/, '').replace(/\/+$/, '');
	if (cleaned === '' || cleaned === '.') {
		return null;
	}
	const parts = cleaned.split('/').filter(part => part !== '' && part !== '.');
	if (parts.length === 0) {
		return null;
	}
	for (const part of parts) {
		if (part === '..') {
			throw new Error(`Unsafe archive path containing parent traversal: ${rawPath}`);
		}
	}
	return `/${parts.join('/')}`;
}

export function joinRepoUrl(baseUrl: string, relativePath: string): string {
	const base = baseUrl.replace(/\/+$/, '');
	const rel = relativePath.replace(/^\/+/, '');
	return `${base}/${rel}`;
}

export function parentDir(path: string): string {
	const idx = path.lastIndexOf('/');
	if (idx <= 0) {
		return '/';
	}
	return path.slice(0, idx);
}
