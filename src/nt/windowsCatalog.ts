// Client for vibeOS Windows & DOS software catalogs, modular packages,
// solid per-package Brotli archives (.vpack.br), filesystem trees,
// binary registry hives, and content-addressed blobs.

import { brotliDecode } from '../dos/brotliDecode';
import { waitBundledUrl } from './appBundles';

export const WINDOWS_CATALOG_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs';

export type KnownCatalogOsId =
	| 'freedos'
	| 'msdos'
	| 'win1'
	| 'win2'
	| 'win30'
	| 'win31'
	| 'winnt31'
	| 'winnt351'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'winnt4'
	| 'win2k'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export const ALL_WINDOWS_CATALOG_OS_IDS: readonly KnownCatalogOsId[] = [
	'win1',
	'win2',
	'win30',
	'win31',
	'winnt31',
	'winnt351',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

export type CatalogOsId = KnownCatalogOsId | (string & {});

export type CatalogOsFamily = 'dos' | 'win16' | 'win9x' | 'winnt';

export type CatalogPackageCategory =
	| 'fs-layout'
	| 'registry-hives'
	| 'system-files'
	| 'shell'
	| 'accessories'
	| 'games'
	| 'system-tools';

export const STANDARD_CATALOG_PACKAGE_IDS: readonly CatalogPackageCategory[] = [
	'fs-layout',
	'registry-hives',
	'system-files',
	'shell',
	'accessories',
	'games',
	'system-tools',
];

export type CatalogArch = 'dos16' | 'win16' | 'x86' | 'x64' | 'arm64' | 'wasm' | 'data' | 'unknown';

export interface CatalogIconSlice {
	dataUri?: string;
	packUrl?: string;
	packOffset?: number;
	size?: number;
	mimeType?: string;
}

export type CatalogIconTable = Record<string, string | CatalogIconSlice>;

export interface CatalogLocalFsLike {
	exists(path: string): Promise<boolean>;
	readFile(path: string): Promise<string>;
	readFileBytes(path: string): Promise<Uint8Array>;
}

export interface CatalogPeEntry {
	name: string;
	path: string;
	arch: CatalogArch;
	machine?: number;
	subsystem?: string | number;
	fileVersion?: string;
	productVersion?: string;
	companyName?: string;
	fileDescription?: string;
	sha256: string;
	size: number;
	mtime?: number;
	compressedSize?: number;
	encoding?: 'br' | 'gzip' | 'identity';
	blobUrl?: string;
	packUrl?: string;
	packOffset?: number;
	imports?: string[];
	isDll?: boolean;
	iconId?: string;
	iconDataUri?: string;
	peHeaderBase64?: string;
	compatWith?: string[];
	category?: CatalogPackageCategory | string;
	packageId?: string;
}

export interface CatalogFileEntry {
	name: string;
	path: string;
	size: number;
	mtime: number;
	sha256: string;
	arch: CatalogArch;
	subsystem?: string | number;
	fileVersion?: string;
	productVersion?: string;
	fileDescription?: string;
	companyName?: string;
	imports?: string[];
	iconId?: string;
	iconDataUri?: string;
	peHeaderBase64?: string;
	packageId?: string;
	isDll?: boolean;
	entry?: CatalogPeEntry;
}

export interface CatalogDirEntry {
	name: string;
	path: string;
	isDirectory: boolean;
	size: number;
	mtime: number;
	file?: CatalogFileEntry;
}

export interface SerializedCatalogMetadataIndex {
	schemaVersion: number;
	osId: string;
	displayName: string;
	generatedAt?: string;
	icons?: CatalogIconTable;
	directories: string[];
	files: Omit<CatalogFileEntry, 'entry'>[];
}

export interface CatalogHiveEntry {
	name: string;
	mountPoint?: string;
	path: string;
	url?: string;
	packUrl?: string;
	packOffset?: number;
	sha256?: string;
	size?: number;
	compressedSize?: number;
	encoding?: 'br' | 'gzip' | 'identity';
}

export interface CatalogPackage {
	id: string;
	name: string;
	category: CatalogPackageCategory | string;
	osId: string;
	files: CatalogPeEntry[];
	compressedBytes: number;
	uncompressedBytes: number;
	packUrl?: string;
	packSha256?: string;
	description?: string;
	defaultInstalled?: boolean;
}

export interface OsCatalog {
	schemaVersion: number;
	osId: string;
	displayName: string;
	family?: CatalogOsFamily;
	ntVersion?: string;
	buildNumber?: string;
	arch?: CatalogArch;
	generatedAt?: string;
	hives: CatalogHiveEntry[];
	fsTreeUrl?: string;
	icons?: CatalogIconTable;
	binaries: CatalogPeEntry[];
	packages: CatalogPackage[];
}

export interface OsFsTreeFileEntry {
	path: string;
	size?: number;
	sha256?: string;
	packageId?: string;
	arch?: CatalogArch;
	fileVersion?: string;
}

export interface OsFsTree {
	schemaVersion?: number;
	osId: string;
	directories: string[];
	files?: OsFsTreeFileEntry[];
}

export interface WindowsCatalogIndexOs {
	osId: string;
	displayName: string;
	family?: CatalogOsFamily;
	ntVersion?: string;
	buildNumber?: string;
	arch?: CatalogArch;
	catalogUrl: string;
	fsTreeUrl?: string;
	binaryCount?: number;
	hiveCount?: number;
	packageCount?: number;
	hives?: string[];
	packages?: string[];
}

export interface WindowsCatalogIndex {
	schemaVersion: number;
	generatedAt?: string;
	baseUrl?: string;
	editions: Record<string, WindowsCatalogIndexOs>;
	compatibilityMatrix?: Record<string, Record<string, string>>;
}

export interface ResolvedCatalogApp {
	requestedOsId: string;
	sourceOsId: string;
	appName: string;
	entry: CatalogPeEntry;
	packageId?: string;
	blobUrl: string;
	isFallback: boolean;
	fallbackReason?: string;
}

export interface CatalogSoftwareIdentity {
	osId: string;
	osDisplayName: string;
	packageId: string;
	packageName: string;
	packageCategory: string;
	path: string;
	entry: CatalogPeEntry;
	fileVersion?: string;
	productVersion?: string;
	arch: CatalogArch;
	sha256: string;
}

export interface CatalogClientOptions {
	baseUrl?: string;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	decompressBrotli?: (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;
	bypassCache?: boolean;
	localRootFs?: CatalogLocalFsLike;
	localCatalogRoot?: string;
}

export interface ResolveCatalogAppOptions extends CatalogClientOptions {
	preferArch?: CatalogArch;
	allowFallback?: boolean;
}

export const OS_FALLBACK_CHAINS: Readonly<Record<string, readonly string[]>> = {
	freedos: ['msdos', 'drdos9'],
	msdos: ['freedos', 'drdos9'],
	drdos9: ['msdos', 'freedos'],
	win1: ['win2', 'win30', 'win31', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	win101: ['win1', 'win2', 'win30', 'win31', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	win2: ['win30', 'win31', 'win1', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	win20: ['win2', 'win30', 'win31', 'win1', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	win30: ['win31', 'win2', 'win1', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	win31: ['win30', 'win2', 'win1', 'winnt31', 'winnt351', 'win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'],
	winnt31: ['winnt351', 'winnt4', 'win31', 'win30', 'win2k', 'win95', 'win98', 'winme', 'winxp', 'win7', 'win81', 'win10', 'win11', 'win2', 'win1'],
	winnt351: ['winnt4', 'winnt31', 'win2k', 'win31', 'win30', 'win95', 'win98', 'winme', 'winxp', 'win7', 'win81', 'win10', 'win11', 'win2', 'win1'],
	win95: ['win98', 'winme', 'win31', 'win30', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11', 'winnt351', 'winnt31', 'win2', 'win1'],
	win98: ['win95', 'winme', 'win2k', 'winxp', 'winnt4', 'win31', 'win30', 'win7', 'win81', 'win10', 'win11', 'winnt351', 'winnt31', 'win2', 'win1'],
	winme: ['win98', 'win95', 'win2k', 'winxp', 'winnt4', 'win7', 'win81', 'win10', 'win11', 'win31', 'win30', 'winnt351', 'winnt31', 'win2', 'win1'],
	winnt4: ['win2k', 'winnt351', 'winxp', 'win98', 'win95', 'winme', 'win7', 'win81', 'win10', 'win11', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	win2k: ['winxp', 'winnt4', 'win7', 'winme', 'win98', 'win95', 'win81', 'win10', 'win11', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	winxp: ['win2k', 'win7', 'win81', 'win10', 'win11', 'winme', 'win98', 'win95', 'winnt4', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	win7: ['win81', 'win10', 'win11', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	win81: ['win7', 'win10', 'win11', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	win10: ['win11', 'win81', 'win7', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
	win11: ['win10', 'win81', 'win7', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95', 'winnt351', 'winnt31', 'win31', 'win30', 'win2', 'win1'],
};

export function getOsFallbackChain(osId: CatalogOsId): readonly string[] {
	const normalized = osId.trim().toLowerCase();
	const explicit = OS_FALLBACK_CHAINS[normalized];
	if (explicit) return explicit;
	return ALL_WINDOWS_CATALOG_OS_IDS.filter((id) => id !== normalized);
}

const PACKAGE_DISPLAY_NAMES: Readonly<Record<CatalogPackageCategory, string>> = {
	'fs-layout': 'Filesystem Layout',
	'registry-hives': 'Registry Hives',
	'system-files': 'System Files',
	shell: 'Desktop Shell',
	accessories: 'Accessories',
	games: 'Games',
	'system-tools': 'System Tools',
};

const GAME_EXE_NAMES = new Set([
	'sol.exe',
	'freecell.exe',
	'winmine.exe',
	'spider.exe',
	'mshearts.exe',
	'pinball.exe',
	'minesweeper.exe',
	'purbleplace.exe',
	'chess.exe',
	'mahjong.exe',
	'reversi.exe',
]);

const ACCESSORY_EXE_NAMES = new Set([
	'notepad.exe',
	'calc.exe',
	'mspaint.exe',
	'pbrush.exe',
	'wordpad.exe',
	'write.exe',
	'charmap.exe',
	'sndvol32.exe',
	'sndvol.exe',
	'mplay32.exe',
	'wmplayer.exe',
	'osk.exe',
	'clipbrd.exe',
	'edit.com',
	'cardfile.exe',
	'calendar.exe',
	'clock.exe',
]);

const SHELL_EXE_NAMES = new Set([
	'explorer.exe',
	'progman.exe',
	'msdos.exe',
	'command.com',
	'cmd.exe',
	'dwm.exe',
	'taskbar.exe',
]);

const SYSTEM_TOOL_EXE_NAMES = new Set([
	'regedit.exe',
	'regedt32.exe',
	'taskmgr.exe',
	'winver.exe',
	'dxdiag.exe',
	'msconfig.exe',
	'mmc.exe',
	'control.exe',
	'sysedit.exe',
	'chkdsk.exe',
	'format.com',
	'fdisk.exe',
	'mem.exe',
	'debug.exe',
]);

const indexCache = new Map<string, Promise<WindowsCatalogIndex>>();
const osCatalogCache = new Map<string, Promise<OsCatalog>>();
const fsTreeCache = new Map<string, Promise<OsFsTree>>();
const hiveBytesCache = new Map<string, Promise<Uint8Array>>();
const packCache = new Map<string, Promise<Uint8Array>>();
const blobCache = new Map<string, Promise<Uint8Array>>();

export function clearWindowsCatalogCache(): void {
	indexCache.clear();
	osCatalogCache.clear();
	fsTreeCache.clear();
	hiveBytesCache.clear();
	packCache.clear();
	blobCache.clear();
}

export function inferOsFamily(osId: string): CatalogOsFamily {
	const id = osId.toLowerCase();
	if (id === 'freedos' || id === 'msdos' || id === 'drdos9') return 'dos';
	if (id === 'win1' || id === 'win101' || id === 'win2' || id === 'win20' || id === 'win30' || id === 'win31') return 'win16';
	if (id === 'win95' || id === 'win98' || id === 'winme') return 'win9x';
	return 'winnt';
}

export function normalizeCatalogRelPath(rawPath: string): string {
	const cleaned = rawPath
		.trim()
		.replace(/\\/g, '/')
		.replace(/^[A-Za-z]:\//, '')
		.replace(/^\/+/, '');
	const parts = cleaned.split('/').filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
	return parts.join('/');
}

function joinUrl(baseUrl: string, relOrAbs: string): string {
	if (/^https?:\/\//i.test(relOrAbs) || relOrAbs.startsWith('/')) {
		return relOrAbs;
	}
	return `${baseUrl.replace(/\/+$/, '')}/${relOrAbs.replace(/^\/+/, '')}`;
}

function looksAlreadyDecompressed(bytes: Uint8Array, url: string): boolean {
	if (bytes.byteLength === 0) return true;
	const lower = url.toLowerCase();
	if (lower.endsWith('.json.br') || lower.endsWith('.json.gz')) {
		let i = 0;
		while (i < bytes.byteLength && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
			i++;
		}
		if (i < bytes.byteLength && (bytes[i] === 0x7b || bytes[i] === 0x5b)) {
			return true;
		}
	}
	if (bytes.byteLength >= 4) {
		// 'regf' binary hive signature
		if (bytes[0] === 0x72 && bytes[1] === 0x65 && bytes[2] === 0x67 && bytes[3] === 0x66) {
			return true;
		}
	}
	if (bytes.byteLength >= 2) {
		// 'MZ' DOS/PE executable signature
		if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
			return true;
		}
	}
	return false;
}

async function decompressWithStream(bytes: Uint8Array, format: string): Promise<Uint8Array | null> {
	if (typeof DecompressionStream === 'undefined') return null;
	try {
		const stream = new DecompressionStream(format as CompressionFormat);
		const writer = stream.writable.getWriter();
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		const writePromise = writer.write(copy).then(() => writer.close());
		const responsePromise = new Response(stream.readable).arrayBuffer();
		const [, buf] = await Promise.all([writePromise, responsePromise]);
		return new Uint8Array(buf);
	} catch {
		return null;
	}
}

async function decompressNodeZlib(bytes: Uint8Array, kind: 'br' | 'gzip'): Promise<Uint8Array | null> {
	const proc = (globalThis as unknown as { process?: { versions?: { node?: string } } }).process;
	if (!proc?.versions?.node) return null;
	try {
		const zlibMod = 'node:zlib';
		const zlib = (await import(/* @vite-ignore */ zlibMod)) as {
			brotliDecompressSync?: (buf: Uint8Array) => Uint8Array;
			gunzipSync?: (buf: Uint8Array) => Uint8Array;
		};
		if (kind === 'br' && typeof zlib.brotliDecompressSync === 'function') {
			return new Uint8Array(zlib.brotliDecompressSync(bytes));
		}
		if (kind === 'gzip' && typeof zlib.gunzipSync === 'function') {
			return new Uint8Array(zlib.gunzipSync(bytes));
		}
	} catch {
		return null;
	}
	return null;
}

export async function decompressCatalogPayload(
	bytes: Uint8Array,
	url: string,
	contentEncodingHeader: string | null,
	options: CatalogClientOptions = {},
): Promise<Uint8Array> {
	const lowerUrl = url.toLowerCase();
	const encoding = (contentEncodingHeader ?? '').toLowerCase();

	if (lowerUrl.endsWith('.br')) {
		// Browsers auto-decode when Content-Encoding: br is set; CORS may also hide the header.
		if (encoding.includes('br') || looksAlreadyDecompressed(bytes, url)) {
			return bytes;
		}
		if (options.decompressBrotli) {
			return new Uint8Array(await options.decompressBrotli(bytes));
		}
		const viaStream =
			(await decompressWithStream(bytes, 'brotli')) ?? (await decompressWithStream(bytes, 'br'));
		if (viaStream) return viaStream;
		// in a page the worker pool decodes it: programs/explorer.vpack.br alone is 6.5 MB
		// to 22.7 MB, 356 ms of main thread time that the Windows desktop launch spent
		// beside prefix provisioning on the same thread (Chromium 159, winxp-hle-desktop);
		// without Worker (node) the pool decodes inline
		if (typeof Worker !== 'undefined') {
			try {
				const { decodeBrotliOffThread } = await import('../dom/vibebox/brotliWorkerPool');
				return await decodeBrotliOffThread(bytes);
			} catch {
				// decode inline below
			}
		}
		try {
			return brotliDecode(bytes);
		} catch {
			// Fall through to Node zlib if pure-JS decoder fails on an unexpected stream.
		}
		const viaNode = await decompressNodeZlib(bytes, 'br');
		if (viaNode) return viaNode;
		throw new Error(`Unable to decompress Brotli catalog asset: ${url}`);
	}

	if (lowerUrl.endsWith('.gz')) {
		if (encoding.includes('gzip') || looksAlreadyDecompressed(bytes, url)) {
			return bytes;
		}
		const viaStream = await decompressWithStream(bytes, 'gzip');
		if (viaStream) return viaStream;
		const viaNode = await decompressNodeZlib(bytes, 'gzip');
		if (viaNode) return viaNode;
		throw new Error(`Unable to decompress gzip catalog asset: ${url}`);
	}

	return bytes;
}

export async function fetchCatalogAssetBytes(
	url: string,
	options: CatalogClientOptions = {},
): Promise<Uint8Array> {
	const fetchFn = options.fetchImpl ?? globalThis.fetch;
	if (typeof fetchFn !== 'function') {
		throw new Error('fetch is not available in this environment');
	}

	const tryUrl = async (targetUrl: string): Promise<Uint8Array | null> => {
		// an app launch bundle (appBundles.ts) may already hold this body as served
		const bundled = await waitBundledUrl(targetUrl);
		if (bundled) return decompressCatalogPayload(bundled, targetUrl, null, options);
		const res = await fetchFn(targetUrl, options.signal ? { signal: options.signal } : undefined);
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${targetUrl}`.trim());
		}
		const raw = new Uint8Array(await res.arrayBuffer());
		const contentEncoding = typeof res.headers?.get === 'function' ? res.headers.get('content-encoding') : null;
		return decompressCatalogPayload(raw, targetUrl, contentEncoding, options);
	};

	const primary = await tryUrl(url);
	if (primary !== null) return primary;

	// Program packs (.vpack.br) are hosted on vibedos-catalog.pages.dev while pages.eli.gift returns 404.
	if (url.startsWith('https://pages.eli.gift/vibedos/catalogs/')) {
		const mirrorUrl = url.replace('https://pages.eli.gift/', 'https://vibedos-catalog.pages.dev/');
		const mirrored = await tryUrl(mirrorUrl);
		if (mirrored !== null) return mirrored;
	}

	// If a .br asset returned 404, fall back to the uncompressed URL; if plain returned 404, try .br.
	const alternateUrl = url.endsWith('.br') ? url.slice(0, -3) : `${url}.br`;
	const fallback = await tryUrl(alternateUrl);
	if (fallback !== null) return fallback;

	throw new Error(`HTTP 404 fetching catalog asset ${url}`);
}

async function fetchCatalogJson<T>(url: string, options: CatalogClientOptions = {}): Promise<T> {
	const bytes = await fetchCatalogAssetBytes(url, options);
	const text = new TextDecoder().decode(bytes);
	return JSON.parse(text) as T;
}

function classifyBinaryPackage(entry: CatalogPeEntry): CatalogPackageCategory {
	if (entry.packageId && STANDARD_CATALOG_PACKAGE_IDS.includes(entry.packageId as CatalogPackageCategory)) {
		return entry.packageId as CatalogPackageCategory;
	}
	if (entry.category && STANDARD_CATALOG_PACKAGE_IDS.includes(entry.category as CatalogPackageCategory)) {
		return entry.category as CatalogPackageCategory;
	}
	const lowerName = entry.name.toLowerCase();
	if (GAME_EXE_NAMES.has(lowerName)) return 'games';
	if (ACCESSORY_EXE_NAMES.has(lowerName)) return 'accessories';
	if (SHELL_EXE_NAMES.has(lowerName)) return 'shell';
	if (SYSTEM_TOOL_EXE_NAMES.has(lowerName)) return 'system-tools';
	return 'system-files';
}

// The per-OS catalogs list their registry hives as binaries of kind nt-hive and nt-user-hive
// (Windows/System32/config/SOFTWARE and friends) and leave `hives` empty, so no prefix ever
// mounted a real registry and every CLSID, file type and service lookup missed. The NTUSER of
// the installed account is HKCU; the default profile's copy is only a template for new users.
// Windows 9x SYSTEM.DAT, USER.DAT and CLASSES.DAT (kind win9x-hive) are CREG files, mounted by
// cregParser.ts where Windows 9x shows them.
function hivesFromBinaries(binaries: unknown): CatalogHiveEntry[] {
	if (!Array.isArray(binaries)) return [];
	const out: CatalogHiveEntry[] = [];
	for (const b of binaries as Array<CatalogPeEntry & { kind?: string }>) {
		if (b?.kind !== 'nt-hive' && b?.kind !== 'nt-user-hive' && b?.kind !== 'win9x-hive') continue;
		let mountPoint: string | undefined;
		if (b.kind === 'nt-user-hive') {
			if (/default/i.test(b.name)) continue;
			mountPoint = 'HKCU';
		}
		out.push({
			name: b.name,
			mountPoint,
			path: b.path,
			packUrl: b.packUrl,
			packOffset: b.packOffset,
			sha256: b.sha256,
			size: b.size,
			compressedSize: b.compressedSize,
			encoding: b.encoding,
		});
	}
	return out;
}

function normalizePackagesForCatalog(raw: Partial<OsCatalog>, osId: string): {
	binaries: CatalogPeEntry[];
	packages: CatalogPackage[];
} {
	const flatBinaries: CatalogPeEntry[] = [];
	const seenKey = new Set<string>();

	const pushBinary = (entry: CatalogPeEntry, pkgId?: string): CatalogPeEntry => {
		const normalized: CatalogPeEntry = {
			...entry,
			path: normalizeCatalogRelPath(entry.path || entry.name),
			arch: entry.arch ?? 'unknown',
			...(pkgId && !entry.packageId ? { packageId: pkgId } : {}),
		};
		const dedupKey = `${normalized.path.toLowerCase()}|${normalized.arch}|${normalized.sha256}`;
		if (!seenKey.has(dedupKey)) {
			seenKey.add(dedupKey);
			flatBinaries.push(normalized);
		}
		return normalized;
	};

	if (Array.isArray(raw.binaries)) {
		for (const bin of raw.binaries) {
			pushBinary(bin);
		}
	}

	const rawPackageList: CatalogPackage[] = Array.isArray(raw.packages)
		? raw.packages
		: raw.packages && typeof raw.packages === 'object'
			? Object.entries(raw.packages as Record<string, Partial<CatalogPackage>>).map(([key, pkg]) => ({
					...(pkg as CatalogPackage),
					id: pkg?.id || key,
					category: pkg?.category || key,
				}))
			: [];

	if (rawPackageList.length > 0) {
		const packages: CatalogPackage[] = rawPackageList.map((pkg) => {
			const normalizedFiles = (pkg.files ?? []).map((f) =>
				pushBinary(
					pkg.packUrl && typeof f.packOffset === 'number' && !f.packUrl
						? { ...f, packUrl: pkg.packUrl }
						: f,
					pkg.id,
				),
			);
			const uncompressedBytes =
				typeof pkg.uncompressedBytes === 'number'
					? pkg.uncompressedBytes
					: normalizedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
			const compressedBytes =
				typeof pkg.compressedBytes === 'number'
					? pkg.compressedBytes
					: normalizedFiles.reduce((acc, f) => acc + (f.compressedSize ?? f.size ?? 0), 0);
			return {
				id: pkg.id,
				name: pkg.name || PACKAGE_DISPLAY_NAMES[pkg.id as CatalogPackageCategory] || pkg.id,
				category: pkg.category || pkg.id,
				osId: pkg.osId || osId,
				files: normalizedFiles,
				compressedBytes,
				uncompressedBytes,
				packUrl: pkg.packUrl,
				packSha256: pkg.packSha256,
				description: pkg.description,
				defaultInstalled: pkg.defaultInstalled ?? true,
			};
		});
		return { binaries: flatBinaries, packages };
	}

	// Synthesize standard modular packages from flat binaries and hives so every OS edition
	// is uniformly represented as a collection of software catalog packages.
	const buckets = new Map<CatalogPackageCategory, CatalogPeEntry[]>();
	for (const id of STANDARD_CATALOG_PACKAGE_IDS) {
		buckets.set(id, []);
	}
	for (const bin of flatBinaries) {
		const cat = classifyBinaryPackage(bin);
		bin.packageId = cat;
		buckets.get(cat)?.push(bin);
	}

	const hives = Array.isArray(raw.hives) ? raw.hives : [];
	const packages: CatalogPackage[] = [];
	for (const id of STANDARD_CATALOG_PACKAGE_IDS) {
		const files = buckets.get(id) ?? [];
		if (id === 'registry-hives') {
			const uncompressedBytes = hives.reduce((acc, h) => acc + (h.size ?? 0), 0);
			const compressedBytes = hives.reduce((acc, h) => acc + (h.compressedSize ?? h.size ?? 0), 0);
			packages.push({
				id,
				name: PACKAGE_DISPLAY_NAMES[id],
				category: id,
				osId,
				files: [],
				compressedBytes,
				uncompressedBytes,
				defaultInstalled: true,
			});
			continue;
		}
		if (id === 'fs-layout' || files.length > 0) {
			const uncompressedBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);
			const compressedBytes = files.reduce((acc, f) => acc + (f.compressedSize ?? f.size ?? 0), 0);
			packages.push({
				id,
				name: PACKAGE_DISPLAY_NAMES[id],
				category: id,
				osId,
				files,
				compressedBytes,
				uncompressedBytes,
				defaultInstalled: true,
			});
		}
	}

	return { binaries: flatBinaries, packages };
}

function normalizeIndex(raw: unknown): WindowsCatalogIndex {
	const obj = (raw ?? {}) as Record<string, unknown>;
	const editions: Record<string, WindowsCatalogIndexOs> = {};
	const rawEditions = obj.editions;

	if (Array.isArray(rawEditions)) {
		for (const item of rawEditions) {
			if (item && typeof item === 'object' && typeof (item as { osId?: unknown }).osId === 'string') {
				const ed = item as WindowsCatalogIndexOs;
				editions[ed.osId.toLowerCase()] = ed;
			}
		}
	} else if (rawEditions && typeof rawEditions === 'object') {
		for (const [key, value] of Object.entries(rawEditions as Record<string, WindowsCatalogIndexOs>)) {
			if (value && typeof value === 'object') {
				const osId = value.osId || key;
				editions[osId.toLowerCase()] = { ...value, osId };
			}
		}
	}

	return {
		schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 1,
		generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : undefined,
		baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl : undefined,
		editions,
		compatibilityMatrix:
			obj.compatibilityMatrix && typeof obj.compatibilityMatrix === 'object'
				? (obj.compatibilityMatrix as Record<string, Record<string, string>>)
				: undefined,
	};
}

const DEFAULT_LOCAL_CATALOG_ROOTS = ['/catalogs', '/usr/share/vibedos/catalogs'] as const;

export function encodeBytesBase64(bytes: Uint8Array): string {
	if (bytes.byteLength === 0) return '';
	let binary = '';
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.byteLength; i += chunkSize) {
		const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

export function decodeBase64Bytes(base64: string): Uint8Array {
	const cleaned = base64.trim();
	if (!cleaned) return new Uint8Array(0);
	const binary = atob(cleaned);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

async function tryReadLocalCatalogJson<T>(
	relPath: string,
	options: CatalogClientOptions,
): Promise<T | null> {
	const localFs = options.localRootFs;
	if (!localFs) return null;
	const roots: string[] = [];
	if (options.localCatalogRoot) {
		roots.push(options.localCatalogRoot.replace(/\/+$/, ''));
	}
	for (const r of DEFAULT_LOCAL_CATALOG_ROOTS) {
		if (!roots.includes(r)) roots.push(r);
	}
	const cleanRel = relPath.replace(/^\/+/, '');
	for (const root of roots) {
		const plainPath = `${root}/${cleanRel}`;
		const brPath = plainPath.endsWith('.br') ? plainPath : `${plainPath}.br`;
		const candidates = plainPath.endsWith('.br') ? [plainPath, plainPath.slice(0, -3)] : [plainPath, brPath];
		for (const candidate of candidates) {
			try {
				if (!(await localFs.exists(candidate))) continue;
				if (candidate.endsWith('.br')) {
					const raw = await localFs.readFileBytes(candidate);
					const decoded = await decompressCatalogPayload(raw, candidate, null, options);
					return JSON.parse(new TextDecoder().decode(decoded)) as T;
				}
				const text = await localFs.readFile(candidate);
				return JSON.parse(text) as T;
			} catch {
				// Try next local candidate or fall back to network.
			}
		}
	}
	return null;
}

export function fetchWindowsCatalogIndex(options: CatalogClientOptions = {}): Promise<WindowsCatalogIndex> {
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	const cacheKey = `${options.localRootFs ? `local:${options.localCatalogRoot ?? ''}|` : ''}${baseUrl}/index.json`;
	if (!options.bypassCache) {
		const cached = indexCache.get(cacheKey);
		if (cached) return cached;
	}

	const promise = (async () => {
		const localRaw = await tryReadLocalCatalogJson<unknown>('index.json', options);
		if (localRaw !== null) {
			return normalizeIndex(localRaw);
		}
		const remoteRaw = await fetchCatalogJson<unknown>(`${baseUrl}/index.json`, options);
		return normalizeIndex(remoteRaw);
	})().catch((err) => {
		indexCache.delete(cacheKey);
		throw err;
	});

	if (!options.bypassCache) {
		indexCache.set(cacheKey, promise);
	}
	return promise;
}

export function fetchOsCatalog(osId: CatalogOsId, options: CatalogClientOptions = {}): Promise<OsCatalog> {
	const normalizedId = osId.trim().toLowerCase();
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	const cacheKey = `${options.localRootFs ? `local:${options.localCatalogRoot ?? ''}|` : ''}${baseUrl}/${normalizedId}/catalog.json`;
	if (!options.bypassCache) {
		const cached = osCatalogCache.get(cacheKey);
		if (cached) return cached;
	}

	const promise = (async () => {
		let raw = await tryReadLocalCatalogJson<Partial<OsCatalog>>(`${normalizedId}/catalog.json`, options);
		if (raw === null) {
			const directUrl = `${baseUrl}/${normalizedId}/catalog.json.br`;
			try {
				raw = await fetchCatalogJson<Partial<OsCatalog>>(directUrl, options);
			} catch {
				let catalogUrl = `${baseUrl}/${normalizedId}/catalog.json`;
				try {
					const idx = await fetchWindowsCatalogIndex(options);
					const ed = idx.editions[normalizedId];
					if (ed?.catalogUrl) {
						catalogUrl = joinUrl(baseUrl, ed.catalogUrl);
					}
				} catch {
					// Fall back to conventional per-OS URL if index is unavailable.
				}
				raw = await fetchCatalogJson<Partial<OsCatalog>>(catalogUrl, options);
			}
		}

		const { binaries, packages } = normalizePackagesForCatalog(raw, normalizedId);
		return {
			schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
			osId: raw.osId || normalizedId,
			displayName: raw.displayName || normalizedId,
			family: raw.family ?? inferOsFamily(normalizedId),
			ntVersion: raw.ntVersion,
			buildNumber: raw.buildNumber,
			arch: raw.arch,
			generatedAt: raw.generatedAt,
			hives: Array.isArray(raw.hives) && raw.hives.length > 0 ? raw.hives : hivesFromBinaries(binaries),
			fsTreeUrl: raw.fsTreeUrl,
			icons: raw.icons && typeof raw.icons === 'object' ? raw.icons : undefined,
			binaries,
			packages,
		};
	})().catch((err) => {
		osCatalogCache.delete(cacheKey);
		throw err;
	});

	if (!options.bypassCache) {
		osCatalogCache.set(cacheKey, promise);
	}
	return promise;
}

export async function hasLocalOsCatalog(
	osId: CatalogOsId,
	options: CatalogClientOptions = {},
): Promise<boolean> {
	const localFs = options.localRootFs;
	if (!localFs) return false;
	const normalizedId = osId.trim().toLowerCase();
	const roots: string[] = [];
	if (options.localCatalogRoot) {
		roots.push(options.localCatalogRoot.replace(/\/+$/, ''));
	}
	for (const r of DEFAULT_LOCAL_CATALOG_ROOTS) {
		if (!roots.includes(r)) roots.push(r);
	}
	for (const root of roots) {
		const plain = `${root}/${normalizedId}/catalog.json`;
		if ((await localFs.exists(plain)) || (await localFs.exists(`${plain}.br`))) {
			return true;
		}
	}
	return false;
}

export function fetchOsFsTree(osId: CatalogOsId, options: CatalogClientOptions = {}): Promise<OsFsTree> {
	const normalizedId = osId.trim().toLowerCase();
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	const cacheKey = `${options.localRootFs ? `local:${options.localCatalogRoot ?? ''}|` : ''}${baseUrl}/${normalizedId}/fs-tree.json`;
	if (!options.bypassCache) {
		const cached = fsTreeCache.get(cacheKey);
		if (cached) return cached;
	}

	const promise = (async () => {
		let raw = await tryReadLocalCatalogJson<Partial<OsFsTree>>(`${normalizedId}/fs-tree.json`, options);
		if (raw === null) {
			let treeUrl = `${baseUrl}/${normalizedId}/fs-tree.json`;
			try {
				const cat = await fetchOsCatalog(normalizedId, options);
				if (cat.fsTreeUrl) {
					treeUrl = joinUrl(`${baseUrl}/${normalizedId}`, cat.fsTreeUrl);
				}
			} catch {
				// Fall back to conventional URL.
			}
			raw = await fetchCatalogJson<Partial<OsFsTree>>(treeUrl, options);
		}

		return {
			schemaVersion: raw.schemaVersion ?? 1,
			osId: raw.osId || normalizedId,
			directories: Array.isArray(raw.directories)
				? raw.directories.map(normalizeCatalogRelPath).filter(Boolean)
				: [],
			files: Array.isArray(raw.files)
				? raw.files.map((f) => ({ ...f, path: normalizeCatalogRelPath(f.path) }))
				: [],
		};
	})().catch((err) => {
		fsTreeCache.delete(cacheKey);
		throw err;
	});

	if (!options.bypassCache) {
		fsTreeCache.set(cacheKey, promise);
	}
	return promise;
}

export function resolveCatalogPackUrl(
	osId: CatalogOsId,
	packUrl: string,
	options: CatalogClientOptions = {},
): string {
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	const normalizedId = osId.trim().toLowerCase();
	if (/^https?:\/\//i.test(packUrl) || packUrl.startsWith('/')) {
		return packUrl;
	}
	const clean = packUrl.replace(/^\/+/, '');
	// Cross-version per-program packs (programs/<app>.vpack.br) and explicit <osId>/... paths
	// resolve relative to the catalog root so all OS editions share one packCache entry.
	if (clean.startsWith('programs/') || clean.startsWith('blobs/') || (normalizedId && clean.startsWith(`${normalizedId}/`))) {
		return joinUrl(baseUrl, clean);
	}
	if (!normalizedId) {
		return joinUrl(baseUrl, clean);
	}
	return joinUrl(`${baseUrl}/${normalizedId}`, clean);
}

export function fetchCatalogPack(
	osId: CatalogOsId,
	packUrl: string,
	options: CatalogClientOptions = {},
): Promise<Uint8Array> {
	const resolvedUrl = resolveCatalogPackUrl(osId, packUrl, options);
	if (!options.bypassCache) {
		const cached = packCache.get(resolvedUrl);
		if (cached) return cached;
	}

	const promise = fetchCatalogAssetBytes(resolvedUrl, options).catch((err) => {
		packCache.delete(resolvedUrl);
		throw err;
	});

	if (!options.bypassCache) {
		packCache.set(resolvedUrl, promise);
	}
	return promise;
}

export async function extractCatalogPackageFiles(
	pkg: CatalogPackage,
	options: CatalogClientOptions = {},
): Promise<Map<string, Uint8Array>> {
	const out = new Map<string, Uint8Array>();
	if (!pkg.packUrl) return out;

	const packBytes = await fetchCatalogPack(pkg.osId, pkg.packUrl, options);
	const resolvedPkgPackUrl = resolveCatalogPackUrl(pkg.osId, pkg.packUrl, options);
	const baseUrl = options.baseUrl ?? WINDOWS_CATALOG_BASE_URL;
	for (const entry of pkg.files) {
		if (typeof entry.packOffset !== 'number' || entry.packOffset < 0) continue;
		// Skip entries that point to a different pack (e.g. a cross-version programs/<app>.vpack.br).
		if (entry.packUrl && resolveCatalogPackUrl(pkg.osId, entry.packUrl, options) !== resolvedPkgPackUrl) {
			continue;
		}
		const end = Math.min(packBytes.byteLength, entry.packOffset + Math.max(0, entry.size));
		const sliced = packBytes.slice(entry.packOffset, end);
		const normPath = normalizeCatalogRelPath(entry.path);
		out.set(normPath, sliced);
		if (entry.sha256 && !options.bypassCache) {
			blobCache.set(`${baseUrl}|${entry.sha256}`, Promise.resolve(sliced));
		}
	}
	return out;
}

export function resolveCatalogBlobUrl(
	entryOrSha256: CatalogPeEntry | string,
	options: CatalogClientOptions = {},
): string {
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	if (typeof entryOrSha256 === 'string') {
		return `${baseUrl}/blobs/${entryOrSha256}`;
	}
	if (entryOrSha256.blobUrl) {
		return joinUrl(baseUrl, entryOrSha256.blobUrl);
	}
	const ext = entryOrSha256.encoding === 'br' ? '.br' : '';
	return `${baseUrl}/blobs/${entryOrSha256.sha256}${ext}`;
}

export function fetchCatalogBlob(
	entryOrSha256: CatalogPeEntry | string,
	options: CatalogClientOptions = {},
	osIdHint?: CatalogOsId,
): Promise<Uint8Array> {
	const url = resolveCatalogBlobUrl(entryOrSha256, options);
	const shaKey = typeof entryOrSha256 === 'string' ? entryOrSha256 : entryOrSha256.sha256 || url;
	const cacheKey = `${options.baseUrl ?? WINDOWS_CATALOG_BASE_URL}|${shaKey}`;
	if (!options.bypassCache) {
		const cached = blobCache.get(cacheKey);
		if (cached) return cached;
	}

	const promise = (async () => {
		if (
			typeof entryOrSha256 !== 'string' &&
			entryOrSha256.packUrl &&
			typeof entryOrSha256.packOffset === 'number'
		) {
			const packBytes = await fetchCatalogPack(osIdHint ?? '', entryOrSha256.packUrl, options);
			const end = Math.min(packBytes.byteLength, entryOrSha256.packOffset + Math.max(0, entryOrSha256.size));
			return packBytes.slice(entryOrSha256.packOffset, end);
		}
		return fetchCatalogAssetBytes(url, options);
	})().catch((err) => {
		blobCache.delete(cacheKey);
		throw err;
	});

	if (!options.bypassCache) {
		blobCache.set(cacheKey, promise);
	}
	return promise;
}

export function fetchOsHiveBytes(
	osId: CatalogOsId,
	hive: CatalogHiveEntry,
	options: CatalogClientOptions = {},
): Promise<Uint8Array> {
	const normalizedId = osId.trim().toLowerCase();
	const baseUrl = (options.baseUrl ?? WINDOWS_CATALOG_BASE_URL).replace(/\/+$/, '');
	if (hive.packUrl && typeof hive.packOffset === 'number' && typeof hive.size === 'number') {
		const resolvedPack = resolveCatalogPackUrl(normalizedId, hive.packUrl, options);
		const cacheKey = `${normalizedId}|${hive.name.toUpperCase()}|${resolvedPack}#${hive.packOffset}:${hive.size}`;
		if (!options.bypassCache) {
			const cached = hiveBytesCache.get(cacheKey);
			if (cached) return cached;
		}
		const promise = fetchCatalogPack(normalizedId, hive.packUrl, options)
			.then((packBytes) => {
				const end = Math.min(packBytes.byteLength, hive.packOffset! + Math.max(0, hive.size!));
				return packBytes.slice(hive.packOffset!, end);
			})
			.catch((err) => {
				hiveBytesCache.delete(cacheKey);
				throw err;
			});
		if (!options.bypassCache) {
			hiveBytesCache.set(cacheKey, promise);
		}
		return promise;
	}

	const hiveUrl = hive.url
		? joinUrl(baseUrl, hive.url)
		: joinUrl(`${baseUrl}/${normalizedId}`, hive.path || `hives/${hive.name}.hive`);
	const cacheKey = `${normalizedId}|${hive.name.toUpperCase()}|${hiveUrl}`;

	if (!options.bypassCache) {
		const cached = hiveBytesCache.get(cacheKey);
		if (cached) return cached;
	}

	const promise = fetchCatalogAssetBytes(hiveUrl, options).catch((err) => {
		hiveBytesCache.delete(cacheKey);
		throw err;
	});

	if (!options.bypassCache) {
		hiveBytesCache.set(cacheKey, promise);
	}
	return promise;
}

function normalizeAppQuery(appName: string): { exactLower: string; baseNameLower: string; withExeLower: string } {
	const clean = appName.trim().replace(/\\/g, '/');
	const slash = clean.lastIndexOf('/');
	const base = (slash >= 0 ? clean.slice(slash + 1) : clean).toLowerCase();
	const withExe = base.includes('.') ? base : `${base}.exe`;
	return {
		exactLower: normalizeCatalogRelPath(clean).toLowerCase(),
		baseNameLower: base,
		withExeLower: withExe,
	};
}

function scoreBinaryMatch(
	entry: CatalogPeEntry,
	query: ReturnType<typeof normalizeAppQuery>,
	preferArch: CatalogArch,
): number {
	const entryName = entry.name.toLowerCase();
	const entryPath = normalizeCatalogRelPath(entry.path).toLowerCase();
	const nameMatches =
		entryPath === query.exactLower ||
		entryName === query.baseNameLower ||
		entryName === query.withExeLower ||
		entryPath.endsWith(`/${query.withExeLower}`) ||
		entryPath.endsWith(`/${query.baseNameLower}`);

	if (!nameMatches) return -1;

	let score = 10;
	if (entryPath === query.exactLower) score += 20;
	if (entry.arch === preferArch) score += 100;
	// On 64-bit Windows editions, SysWOW64 holds the authentic 32-bit x86 binaries.
	if (entry.arch === 'x86' && entryPath.includes('syswow64/')) score += 15;
	if (entry.arch === 'x86' && preferArch !== 'x86') score += 5;
	return score;
}

function findBestEntryInCatalog(
	catalog: OsCatalog,
	query: ReturnType<typeof normalizeAppQuery>,
	preferArch: CatalogArch,
): CatalogPeEntry | null {
	let best: CatalogPeEntry | null = null;
	let bestScore = -1;
	for (const entry of catalog.binaries) {
		const score = scoreBinaryMatch(entry, query, preferArch);
		if (score > bestScore) {
			bestScore = score;
			best = entry;
		}
	}
	return best;
}

function defaultArchForOs(osId: string): CatalogArch {
	const family = inferOsFamily(osId);
	if (family === 'dos') return 'dos16';
	if (family === 'win16') return 'win16';
	return 'x86';
}

export async function resolveCatalogAppForOs(
	osId: CatalogOsId,
	appName: string,
	options: ResolveCatalogAppOptions = {},
): Promise<ResolvedCatalogApp | null> {
	const requestedOsId = osId.trim().toLowerCase();
	const preferArch = options.preferArch ?? defaultArchForOs(requestedOsId);
	const allowFallback = options.allowFallback ?? true;
	const query = normalizeAppQuery(appName);

	let primaryEntry: CatalogPeEntry | null = null;
	try {
		const primaryCatalog = await fetchOsCatalog(requestedOsId, options);
		primaryEntry = findBestEntryInCatalog(primaryCatalog, query, preferArch);
		if (primaryEntry && primaryEntry.arch === preferArch) {
			return {
				requestedOsId,
				sourceOsId: requestedOsId,
				appName: primaryEntry.name,
				entry: primaryEntry,
				packageId: primaryEntry.packageId,
				blobUrl: resolveCatalogBlobUrl(primaryEntry, options),
				isFallback: false,
			};
		}
	} catch {
		// Primary catalog unavailable; try fallback editions below if allowed.
	}

	if (!allowFallback) {
		if (!primaryEntry) return null;
		return {
			requestedOsId,
			sourceOsId: requestedOsId,
			appName: primaryEntry.name,
			entry: primaryEntry,
			packageId: primaryEntry.packageId,
			blobUrl: resolveCatalogBlobUrl(primaryEntry, options),
			isFallback: false,
		};
	}

	const fallbackEditions = new Set<string>(getOsFallbackChain(requestedOsId));
	let availableEditions: Set<string> | null = null;
	try {
		const idx = await fetchWindowsCatalogIndex(options);
		const editionKeys = Object.keys(idx.editions).map((k) => k.toLowerCase());
		if (editionKeys.length > 0) {
			availableEditions = new Set(editionKeys);
		}
		const matrixRow =
			idx.compatibilityMatrix?.[query.withExeLower] ?? idx.compatibilityMatrix?.[query.baseNameLower];
		if (matrixRow) {
			for (const candidateOs of Object.keys(matrixRow)) {
				const lower = candidateOs.toLowerCase();
				if (lower !== requestedOsId) {
					fallbackEditions.add(lower);
				}
			}
		}
		const requestedIsDos = inferOsFamily(requestedOsId) === 'dos';
		for (const edKey of editionKeys) {
			if (edKey === requestedOsId) continue;
			if ((inferOsFamily(edKey) === 'dos') === requestedIsDos) {
				fallbackEditions.add(edKey);
			}
		}
	} catch {
		// Index lookup is optional for fallback ordering.
	}

	let bestAnyArchFallback: { sourceOsId: string; entry: CatalogPeEntry } | null = null;
	for (const candidateOs of fallbackEditions) {
		if (candidateOs === requestedOsId) continue;
		if (availableEditions && !availableEditions.has(candidateOs)) continue;
		try {
			const candidateCatalog = await fetchOsCatalog(candidateOs, options);
			const match = findBestEntryInCatalog(candidateCatalog, query, preferArch);
			if (match && match.arch === preferArch) {
				const reason = primaryEntry
					? `${requestedOsId} ships ${primaryEntry.name} as ${primaryEntry.arch}; falling back to ${candidateOs} (${preferArch})`
					: `${requestedOsId} catalog does not ship ${query.withExeLower}; falling back to ${candidateOs} (${preferArch})`;
				return {
					requestedOsId,
					sourceOsId: candidateOs,
					appName: match.name,
					entry: match,
					packageId: match.packageId,
					blobUrl: resolveCatalogBlobUrl(match, options),
					isFallback: true,
					fallbackReason: reason,
				};
			}
			if (match && !bestAnyArchFallback) {
				bestAnyArchFallback = { sourceOsId: candidateOs, entry: match };
			}
		} catch {
			// Skip editions that are not present on the catalog server.
		}
	}

	if (primaryEntry) {
		return {
			requestedOsId,
			sourceOsId: requestedOsId,
			appName: primaryEntry.name,
			entry: primaryEntry,
			packageId: primaryEntry.packageId,
			blobUrl: resolveCatalogBlobUrl(primaryEntry, options),
			isFallback: false,
		};
	}

	if (bestAnyArchFallback) {
		const { sourceOsId, entry } = bestAnyArchFallback;
		return {
			requestedOsId,
			sourceOsId,
			appName: entry.name,
			entry,
			packageId: entry.packageId,
			blobUrl: resolveCatalogBlobUrl(entry, options),
			isFallback: true,
			fallbackReason: `${requestedOsId} catalog does not ship ${query.withExeLower}; falling back to ${sourceOsId} (${entry.arch})`,
		};
	}

	return null;
}

function isCatalogExecutableEntry(entry: CatalogPeEntry): boolean {
	if (entry.isDll) return false;
	const lower = (entry.name || entry.path).toLowerCase();
	return lower.endsWith('.exe') || lower.endsWith('.com');
}

export async function listCatalogAppsForOs(
	osId: CatalogOsId,
	options: ResolveCatalogAppOptions = {},
): Promise<ResolvedCatalogApp[]> {
	const requestedOsId = osId.trim().toLowerCase();
	const preferArch = options.preferArch ?? defaultArchForOs(requestedOsId);
	const allowFallback = options.allowFallback ?? true;

	const orderedEditions = new Set<string>([requestedOsId]);
	let availableEditions: Set<string> | null = null;
	if (allowFallback) {
		for (const candidate of getOsFallbackChain(requestedOsId)) {
			orderedEditions.add(candidate);
		}
		try {
			const idx = await fetchWindowsCatalogIndex(options);
			const editionKeys = Object.keys(idx.editions).map((k) => k.toLowerCase());
			if (editionKeys.length > 0) {
				availableEditions = new Set(editionKeys);
			}
			const requestedIsDos = inferOsFamily(requestedOsId) === 'dos';
			for (const edKey of editionKeys) {
				if ((inferOsFamily(edKey) === 'dos') === requestedIsDos) {
					orderedEditions.add(edKey);
				}
			}
		} catch {
			// Index lookup is optional; fall back to probing orderedEditions directly.
		}
	}

	interface AppCandidate {
		sourceOsId: string;
		entry: CatalogPeEntry;
		tier: number;
		orderIdx: number;
		score: number;
	}

	const bestByApp = new Map<string, AppCandidate>();
	let orderIdx = 0;

	for (const candidateOs of orderedEditions) {
		const isNative = candidateOs === requestedOsId;
		if (!isNative && availableEditions && !availableEditions.has(candidateOs)) {
			continue;
		}
		let catalog: OsCatalog;
		try {
			catalog = await fetchOsCatalog(candidateOs, options);
		} catch {
			continue;
		}
		const currentOrder = orderIdx++;
		for (const entry of catalog.binaries) {
			if (!isCatalogExecutableEntry(entry)) continue;
			const key = entry.name.toLowerCase();
			const query = normalizeAppQuery(entry.name);
			const score = scoreBinaryMatch(entry, query, preferArch);
			const exactArch = entry.arch === preferArch;
			// Tier 0: native OS + preferred arch
			// Tier 1: fallback OS + preferred arch
			// Tier 2: native OS + any arch
			// Tier 3: fallback OS + any arch
			const tier = isNative ? (exactArch ? 0 : 2) : exactArch ? 1 : 3;
			const prev = bestByApp.get(key);
			const isBetter =
				!prev ||
				tier < prev.tier ||
				(tier === prev.tier &&
					(currentOrder < prev.orderIdx || (currentOrder === prev.orderIdx && score > prev.score)));
			if (isBetter) {
				bestByApp.set(key, {
					sourceOsId: candidateOs,
					entry,
					tier,
					orderIdx: currentOrder,
					score,
				});
			}
		}
	}

	const resolved: ResolvedCatalogApp[] = [];
	for (const candidate of bestByApp.values()) {
		const isFallback = candidate.sourceOsId !== requestedOsId;
		resolved.push({
			requestedOsId,
			sourceOsId: candidate.sourceOsId,
			appName: candidate.entry.name,
			entry: candidate.entry,
			packageId: candidate.entry.packageId,
			blobUrl: resolveCatalogBlobUrl(candidate.entry, options),
			isFallback,
			...(isFallback
				? {
						fallbackReason: `${requestedOsId} catalog does not ship ${candidate.entry.name.toLowerCase()}; falling back to ${candidate.sourceOsId} (${candidate.entry.arch})`,
					}
				: {}),
		});
	}
	resolved.sort((a, b) => a.appName.toLowerCase().localeCompare(b.appName.toLowerCase()));
	return resolved;
}

export function identifyCatalogSoftwareInCatalog(
	catalog: OsCatalog,
	filePath: string,
): CatalogSoftwareIdentity | null {
	const cleaned = normalizeCatalogRelPath(filePath).toLowerCase();
	if (!cleaned) return null;
	// Strip optional prefix/drive_c/ segment if a full VFS path was passed.
	const driveCIdx = cleaned.indexOf('drive_c/');
	const relPath = driveCIdx >= 0 ? cleaned.slice(driveCIdx + 'drive_c/'.length) : cleaned;

	for (const pkg of catalog.packages) {
		for (const entry of pkg.files) {
			const entryPath = normalizeCatalogRelPath(entry.path).toLowerCase();
			if (entryPath === relPath) {
				return {
					osId: catalog.osId,
					osDisplayName: catalog.displayName,
					packageId: pkg.id,
					packageName: pkg.name,
					packageCategory: pkg.category,
					path: entry.path,
					entry,
					fileVersion: entry.fileVersion,
					productVersion: entry.productVersion,
					arch: entry.arch,
					sha256: entry.sha256,
				};
			}
		}
	}

	// Fallback match by basename if path differs only by directory casing or alias.
	const base = relPath.slice(relPath.lastIndexOf('/') + 1);
	for (const pkg of catalog.packages) {
		for (const entry of pkg.files) {
			if (entry.name.toLowerCase() === base) {
				return {
					osId: catalog.osId,
					osDisplayName: catalog.displayName,
					packageId: pkg.id,
					packageName: pkg.name,
					packageCategory: pkg.category,
					path: entry.path,
					entry,
					fileVersion: entry.fileVersion,
					productVersion: entry.productVersion,
					arch: entry.arch,
					sha256: entry.sha256,
				};
			}
		}
	}

	return null;
}

export async function identifyCatalogSoftware(
	osId: CatalogOsId,
	filePath: string,
	options: CatalogClientOptions = {},
): Promise<CatalogSoftwareIdentity | null> {
	try {
		const catalog = await fetchOsCatalog(osId, options);
		return identifyCatalogSoftwareInCatalog(catalog, filePath);
	} catch {
		return null;
	}
}

export interface CatalogMetadataIndexOptions {
	installedPackages?: Iterable<string>;
	defaultMtime?: number;
}

export interface CatalogMetadataStat {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

function normalizeMetadataLookupPath(rawPath: string): string {
	const norm = normalizeCatalogRelPath(rawPath);
	if (!norm) return '';
	const lower = norm.toLowerCase();
	const driveCIdx = lower.indexOf('drive_c/');
	if (driveCIdx >= 0) {
		return lower.slice(driveCIdx + 'drive_c/'.length);
	}
	if (lower === 'drive_c' || lower.endsWith('/drive_c')) {
		return '';
	}
	return lower;
}

/**
 * O(1) in-memory metadata index for every EXE, DLL, CPL, and system file in an OS catalog.
 * Pre-builds dirChildren and byPath maps on load so folder opens, stat, icon lookup,
 * DLL metadata queries, and PE header-only reads run in sub-millisecond time with zero
 * disk or network I/O.
 */
export class CatalogMetadataIndex {
	readonly osId: string;
	readonly displayName: string;
	readonly generatedAt?: string;
	readonly dirChildren = new Map<string, CatalogDirEntry[]>();
	readonly byPath = new Map<string, CatalogFileEntry>();
	readonly icons = new Map<string, string | CatalogIconSlice>();

	private readonly dirNameCache = new Map<string, string[]>();
	private readonly dirCanonical = new Map<string, string>();
	private readonly peHeaderCache = new Map<string, Uint8Array>();
	private readonly defaultMtime: number;

	constructor(
		catalog: OsCatalog | null,
		fsTree?: OsFsTree | null,
		options: CatalogMetadataIndexOptions = {},
	) {
		this.osId = catalog?.osId ?? fsTree?.osId ?? 'win11';
		this.displayName = catalog?.displayName ?? this.osId;
		this.generatedAt = catalog?.generatedAt;
		this.defaultMtime = options.defaultMtime ?? (catalog?.generatedAt ? Date.parse(catalog.generatedAt) || Date.now() : Date.now());

		if (catalog?.icons) {
			for (const [iconId, iconVal] of Object.entries(catalog.icons)) {
				this.icons.set(iconId, iconVal);
			}
		}

		const installed = options.installedPackages ? new Set(options.installedPackages) : null;
		const stagedDirs = new Map<string, Map<string, CatalogDirEntry>>();
		stagedDirs.set('', new Map());
		this.dirCanonical.set('', '');

		const ensureDir = (relDir: string): void => {
			const norm = normalizeCatalogRelPath(relDir);
			if (!norm) return;
			const parts = norm.split('/');
			let parentKey = '';
			let parentCanonical = '';
			for (const part of parts) {
				let children = stagedDirs.get(parentKey);
				if (!children) {
					children = new Map();
					stagedDirs.set(parentKey, children);
				}
				const partLower = part.toLowerCase();
				const nextKey = parentKey ? `${parentKey}/${partLower}` : partLower;
				const nextCanonical = parentCanonical ? `${parentCanonical}/${part}` : part;
				if (!children.has(partLower)) {
					children.set(partLower, {
						name: part,
						path: nextCanonical,
						isDirectory: true,
						size: 0,
						mtime: this.defaultMtime,
					});
				}
				if (!stagedDirs.has(nextKey)) {
					stagedDirs.set(nextKey, new Map());
				}
				if (!this.dirCanonical.has(nextKey)) {
					this.dirCanonical.set(nextKey, nextCanonical);
				}
				parentKey = nextKey;
				parentCanonical = nextCanonical;
			}
		};

		const addFile = (file: CatalogFileEntry): void => {
			const norm = normalizeCatalogRelPath(file.path);
			if (!norm) return;
			const lower = norm.toLowerCase();
			const slash = norm.lastIndexOf('/');
			const dirRel = slash >= 0 ? norm.slice(0, slash) : '';
			const fileName = slash >= 0 ? norm.slice(slash + 1) : norm;

			const resolvedIcon =
				file.iconDataUri ?? (file.iconId ? this.resolveSyncIconUri(file.iconId) ?? undefined : undefined);
			const indexedFile: CatalogFileEntry = {
				...file,
				name: file.name || fileName,
				path: norm,
				mtime: file.mtime || this.defaultMtime,
				isDll: file.isDll ?? fileName.toLowerCase().endsWith('.dll'),
				...(resolvedIcon ? { iconDataUri: resolvedIcon } : {}),
			};

			this.byPath.set(lower, indexedFile);
			ensureDir(dirRel);
			const dirKey = dirRel.toLowerCase();
			const children = stagedDirs.get(dirKey);
			if (children) {
				children.set(fileName.toLowerCase(), {
					name: fileName,
					path: norm,
					isDirectory: false,
					size: indexedFile.size,
					mtime: indexedFile.mtime,
					file: indexedFile,
				});
			}
		};

		if (fsTree) {
			for (const dir of fsTree.directories) {
				ensureDir(dir);
			}
		}

		if (catalog) {
			if (Array.isArray(catalog.packages) && catalog.packages.length > 0) {
				for (const pkg of catalog.packages) {
					if (installed && installed.size > 0 && !installed.has(pkg.id)) {
						continue;
					}
					for (const entry of pkg.files) {
						addFile(this.peEntryToFileEntry(entry, pkg.id));
					}
				}
			} else if (Array.isArray(catalog.binaries)) {
				for (const entry of catalog.binaries) {
					if (installed && installed.size > 0 && entry.packageId && !installed.has(entry.packageId)) {
						continue;
					}
					addFile(this.peEntryToFileEntry(entry, entry.packageId));
				}
			}
		}

		if (fsTree?.files) {
			for (const f of fsTree.files) {
				const norm = normalizeCatalogRelPath(f.path);
				if (!norm) continue;
				if (this.byPath.has(norm.toLowerCase())) continue;
				const slash = norm.lastIndexOf('/');
				const name = slash >= 0 ? norm.slice(slash + 1) : norm;
				addFile({
					name,
					path: norm,
					size: f.size ?? 0,
					mtime: this.defaultMtime,
					sha256: f.sha256 ?? '',
					arch: f.arch ?? 'data',
					fileVersion: f.fileVersion,
					packageId: f.packageId,
					isDll: name.toLowerCase().endsWith('.dll'),
				});
			}
		}

		// Finalize pre-sorted child lists so every folder open is a single O(1) Map lookup.
		for (const [dirKey, childMap] of stagedDirs.entries()) {
			const sorted = [...childMap.values()].sort((a, b) => a.name.localeCompare(b.name));
			this.dirChildren.set(dirKey, sorted);
			this.dirNameCache.set(
				dirKey,
				sorted.map((c) => c.name),
			);
		}
	}

	private peEntryToFileEntry(entry: CatalogPeEntry, packageId?: string): CatalogFileEntry {
		const norm = normalizeCatalogRelPath(entry.path || entry.name);
		const slash = norm.lastIndexOf('/');
		const name = entry.name || (slash >= 0 ? norm.slice(slash + 1) : norm);
		return {
			name,
			path: norm,
			size: entry.size || 0,
			mtime: entry.mtime ?? this.defaultMtime,
			sha256: entry.sha256 || '',
			arch: entry.arch ?? 'unknown',
			subsystem: entry.subsystem,
			fileVersion: entry.fileVersion,
			productVersion: entry.productVersion,
			fileDescription: entry.fileDescription,
			companyName: entry.companyName,
			imports: entry.imports,
			iconId: entry.iconId,
			iconDataUri: entry.iconDataUri,
			peHeaderBase64: entry.peHeaderBase64,
			packageId: entry.packageId ?? packageId,
			isDll: entry.isDll ?? name.toLowerCase().endsWith('.dll'),
			entry,
		};
	}

	private resolveSyncIconUri(iconId: string): string | null {
		const entry = this.icons.get(iconId);
		if (!entry) return null;
		if (typeof entry === 'string') return entry;
		return entry.dataUri ?? null;
	}

	get fileCount(): number {
		return this.byPath.size;
	}

	get dirCount(): number {
		return this.dirChildren.size;
	}

	get iconCount(): number {
		return this.icons.size;
	}

	normalizePath(rawPath: string): string {
		return normalizeMetadataLookupPath(rawPath);
	}

	hasDir(dirPath: string): boolean {
		return this.dirChildren.has(normalizeMetadataLookupPath(dirPath));
	}

	hasFile(filePath: string): boolean {
		return this.byPath.has(normalizeMetadataLookupPath(filePath));
	}

	exists(path: string): boolean {
		const key = normalizeMetadataLookupPath(path);
		return this.byPath.has(key) || this.dirChildren.has(key);
	}

	readdir(dirPath: string): string[] | null {
		const key = normalizeMetadataLookupPath(dirPath);
		const names = this.dirNameCache.get(key);
		return names ? names.slice() : null;
	}

	listDirectoryWithMetadata(dirPath: string): CatalogDirEntry[] {
		const key = normalizeMetadataLookupPath(dirPath);
		const entries = this.dirChildren.get(key);
		return entries ? entries.slice() : [];
	}

	stat(path: string): CatalogMetadataStat | null {
		const key = normalizeMetadataLookupPath(path);
		const file = this.byPath.get(key);
		if (file) {
			return {
				isFile: true,
				isDirectory: false,
				size: file.size,
				mtimeMs: file.mtime,
			};
		}
		if (this.dirChildren.has(key)) {
			return {
				isFile: false,
				isDirectory: true,
				size: 0,
				mtimeMs: this.defaultMtime,
			};
		}
		return null;
	}

	getFileInfo(path: string): CatalogFileEntry | null {
		const key = normalizeMetadataLookupPath(path);
		const file = this.byPath.get(key);
		if (!file) return null;
		if (!file.iconDataUri && file.iconId) {
			const uri = this.resolveSyncIconUri(file.iconId);
			if (uri) file.iconDataUri = uri;
		}
		return file;
	}

	getIconDataUri(iconIdOrPath: string): string | null {
		const direct = this.resolveSyncIconUri(iconIdOrPath);
		if (direct) return direct;
		const file = this.getFileInfo(iconIdOrPath);
		if (!file) return null;
		if (file.iconDataUri) return file.iconDataUri;
		if (file.iconId) return this.resolveSyncIconUri(file.iconId);
		return null;
	}

	async resolveIconDataUriAsync(
		iconIdOrPath: string,
		options: CatalogClientOptions = {},
	): Promise<string | null> {
		const syncUri = this.getIconDataUri(iconIdOrPath);
		if (syncUri) return syncUri;

		let iconId = iconIdOrPath;
		let iconEntry = this.icons.get(iconId);
		if (!iconEntry) {
			const file = this.getFileInfo(iconIdOrPath);
			if (file?.iconId) {
				iconId = file.iconId;
				iconEntry = this.icons.get(iconId);
			}
		}
		if (!iconEntry || typeof iconEntry === 'string') return null;
		if (iconEntry.dataUri) return iconEntry.dataUri;
		if (!iconEntry.packUrl || typeof iconEntry.packOffset !== 'number' || typeof iconEntry.size !== 'number') {
			return null;
		}

		const packBytes = await fetchCatalogPack(this.osId, iconEntry.packUrl, options);
		const end = Math.min(packBytes.byteLength, iconEntry.packOffset + Math.max(0, iconEntry.size));
		const slice = packBytes.subarray(iconEntry.packOffset, end);
		const mime = iconEntry.mimeType || 'image/png';
		const dataUri = `data:${mime};base64,${encodeBytesBase64(slice)}`;
		iconEntry.dataUri = dataUri;
		return dataUri;
	}

	getPeHeaderBytes(path: string): Uint8Array | null {
		const key = normalizeMetadataLookupPath(path);
		const cached = this.peHeaderCache.get(key);
		if (cached) return cached;
		const file = this.byPath.get(key);
		if (!file?.peHeaderBase64) return null;
		try {
			const bytes = decodeBase64Bytes(file.peHeaderBase64);
			this.peHeaderCache.set(key, bytes);
			return bytes;
		} catch {
			return null;
		}
	}

	toJSON(): SerializedCatalogMetadataIndex {
		const iconsObj: CatalogIconTable = {};
		for (const [k, v] of this.icons.entries()) {
			iconsObj[k] = v;
		}
		const directories: string[] = [];
		for (const [k, canonical] of this.dirCanonical.entries()) {
			if (k && canonical) directories.push(canonical);
		}
		directories.sort((a, b) => a.localeCompare(b));
		const files: Omit<CatalogFileEntry, 'entry'>[] = [];
		for (const f of this.byPath.values()) {
			const { entry: _unused, ...rest } = f;
			files.push(rest);
		}
		return {
			schemaVersion: 1,
			osId: this.osId,
			displayName: this.displayName,
			generatedAt: this.generatedAt,
			...(this.icons.size > 0 ? { icons: iconsObj } : {}),
			directories,
			files,
		};
	}

	static fromJSON(raw: SerializedCatalogMetadataIndex): CatalogMetadataIndex {
		const synthCatalog: OsCatalog = {
			schemaVersion: raw.schemaVersion ?? 1,
			osId: raw.osId,
			displayName: raw.displayName || raw.osId,
			generatedAt: raw.generatedAt,
			hives: [],
			icons: raw.icons,
			binaries: (raw.files ?? []).map((f) => ({
				name: f.name,
				path: f.path,
				arch: f.arch,
				subsystem: f.subsystem,
				fileVersion: f.fileVersion,
				productVersion: f.productVersion,
				companyName: f.companyName,
				fileDescription: f.fileDescription,
				sha256: f.sha256,
				size: f.size,
				mtime: f.mtime,
				imports: f.imports,
				isDll: f.isDll,
				iconId: f.iconId,
				iconDataUri: f.iconDataUri,
				peHeaderBase64: f.peHeaderBase64,
				packageId: f.packageId,
			})),
			packages: [],
		};
		const synthTree: OsFsTree = {
			schemaVersion: 1,
			osId: raw.osId,
			directories: Array.isArray(raw.directories) ? raw.directories : [],
			files: [],
		};
		return new CatalogMetadataIndex(synthCatalog, synthTree);
	}
}

export function buildCatalogMetadataIndex(
	catalog: OsCatalog | null,
	fsTree?: OsFsTree | null,
	options?: CatalogMetadataIndexOptions,
): CatalogMetadataIndex {
	return new CatalogMetadataIndex(catalog, fsTree, options);
}
