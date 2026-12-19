// Runtime client and installer for vibeOS cross-version solid Brotli
// portable app packages (.vapp.br + .manifest.json.br).

import { brotliDecode } from '../dos/brotliDecode';
import type { NtRegistry } from './registry';
import { RegValueType, type NtFsLike, type RegValue } from './types';

export const PORTABLE_APP_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/apps';
export const LOCAL_PORTABLE_APP_INDEX_URL = '/catalogs/apps-index.json.br';
export const ROOTFS_PORTABLE_APP_INDEX_PATH = '/usr/share/vibeos/catalogs/apps-index.json';

export type PortableAppFileRole = 'exe' | 'dll' | 'config' | 'data' | 'help' | 'shortcut';
export type PortableAppKind = 'installed' | 'builtin' | 'subsystem';

export interface PortableAppFileEntry {
	relPath: string;
	targetPath?: string;
	size: number;
	sha256: string;
	vappOffset: number;
	role: PortableAppFileRole;
	arch?: string;
	fileVersion?: string;
	productVersion?: string;
}

export interface PortableAppRegValueJson {
	type: number;
	data: string | number | string[];
}

export interface PortableAppRegistryOverlayEntry {
	hive: 'HKLM' | 'HKCU' | 'HKCR';
	keyPath: string;
	values: Record<string, PortableAppRegValueJson>;
}

export interface PortableAppVersion {
	versionId: string;
	osId: string;
	osName: string;
	versionLabel: string;
	installDir: string;
	entrypoint: string;
	arch: string;
	startMenuPath?: string[];
	fileVersion?: string | null;
	productVersion?: string | null;
	fileCount: number;
	rawBytes: number;
	files: PortableAppFileEntry[];
	configs: string[];
	registryOverlay: PortableAppRegistryOverlayEntry[];
}

export interface PortableAppManifest {
	schemaVersion: number;
	appId: string;
	displayName: string;
	category: string;
	kind: PortableAppKind;
	startMenuPath?: string[];
	vappUrl: string;
	vappSha256: string;
	vappRawBytes: number;
	vappBrBytes: number;
	compressionRatio: number;
	uniqueFileCount: number;
	versions: PortableAppVersion[];
}

export interface PortableAppIndexVersionSummary {
	versionId: string;
	osId: string;
	osName: string;
	versionLabel: string;
	installDir: string;
	entrypoint: string;
	arch: string;
	startMenuPath?: string[];
	fileCount: number;
	rawBytes: number;
	registryKeyCount: number;
}

export interface PortableAppIndexEntry {
	appId: string;
	displayName: string;
	category: string;
	kind: PortableAppKind;
	startMenuPath?: string[];
	versions: PortableAppIndexVersionSummary[];
	versionCount: number;
	osIds: string[];
	vappBrBytes: number;
	vappRawBytes: number;
	compressionRatio: number;
	manifestUrl: string;
	vappUrl: string;
	registryKeyCount: number;
	fileCount: number;
	uniqueFileCount: number;
}

export interface PortableAppIndexSummary {
	appCount: number;
	subsystemCount: number;
	totalVersions: number;
	totalFileRefs: number;
	totalUniqueFiles: number;
	totalRegistryKeys: number;
	totalVappRawBytes: number;
	totalVappBrBytes: number;
	compressionRatio: number;
}

export interface PortableAppIndex {
	schemaVersion: number;
	generatedAt: string;
	baseUrl: string;
	summary: PortableAppIndexSummary;
	apps: Record<string, PortableAppIndexEntry>;
}

export interface PortableAppClientOptions {
	baseUrl?: string;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	decompressBrotli?: (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;
	bypassCache?: boolean;
}

export interface InstallPortableAppOptions extends PortableAppClientOptions {
	prefixPath?: string;
	versionId?: string;
	overwrite?: boolean;
	applyRegistryOverlay?: boolean;
}

export interface InstallPortableAppResult {
	appId: string;
	osId: string;
	versionId: string;
	version: string;
	installDirVfsPath: string;
	installDirWinPath: string;
	entrypointVfsPath: string;
	entrypointWinPath: string;
	filesWritten: string[];
	registryKeysApplied: number;
	configs: string[];
}

const OS_FALLBACK_CHAINS: Readonly<Record<string, readonly string[]>> = {
	msdos: ['drdos9', 'freedos', 'win31', 'win30', 'win95', 'win98', 'winme'],
	drdos9: ['msdos', 'freedos', 'win31', 'win30', 'win95', 'win98', 'winme'],
	freedos: ['msdos', 'drdos9', 'win31', 'win30', 'win95', 'win98', 'winme'],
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

const utf8Decoder = new TextDecoder();
const indexCache = new Map<string, PortableAppIndex>();
const manifestCache = new Map<string, PortableAppManifest>();

export function clearPortableAppCache(): void {
	indexCache.clear();
	manifestCache.clear();
}

function trimTrailingSlash(url: string): string {
	return url.replace(/\/+$/, '');
}

function looksLikeJson(bytes: Uint8Array): boolean {
	for (let i = 0; i < Math.min(bytes.length, 16); i++) {
		const b = bytes[i];
		if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
		return b === 0x7b || b === 0x5b; // '{' or '['
	}
	return false;
}

async function decodeBrotliBytes(
	bytes: Uint8Array,
	options?: PortableAppClientOptions,
): Promise<Uint8Array> {
	if (options?.decompressBrotli) {
		return await options.decompressBrotli(bytes);
	}
	if (typeof DecompressionStream !== 'undefined' || typeof Worker !== 'undefined') {
		try {
			const { decodeBrotliOffThread } = await import('../dom/vibebox/brotliWorkerPool');
			return await decodeBrotliOffThread(bytes);
		} catch {
			// Fall back to inline decode when native streaming and workers are unavailable.
		}
	}
	return brotliDecode(bytes);
}

async function fetchJsonBr<T>(url: string, options?: PortableAppClientOptions): Promise<T> {
	const fetchFn = options?.fetchImpl ?? globalThis.fetch;
	if (!fetchFn) {
		throw new Error('No fetch implementation available');
	}
	const res = await fetchFn(url, { signal: options?.signal });
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} fetching ${url}`);
	}
	const raw = new Uint8Array(await res.arrayBuffer());
	if (looksLikeJson(raw)) {
		try {
			return JSON.parse(utf8Decoder.decode(raw)) as T;
		} catch {
			// Brotli streams can start with 0x5b ('[') or 0x7b ('{'); fall through to brotli decode.
		}
	}
	const plain = await decodeBrotliBytes(raw, options);
	return JSON.parse(utf8Decoder.decode(plain)) as T;
}

export async function fetchPortableAppIndex(
	options?: PortableAppClientOptions,
): Promise<PortableAppIndex> {
	const base = trimTrailingSlash(options?.baseUrl ?? PORTABLE_APP_BASE_URL);
	if (!options?.bypassCache) {
		const cached = indexCache.get(base);
		if (cached) return cached;
	}
	// Prefer the locally bundled /catalogs/apps-index.json.br when using the default
	// baseUrl in a browser context so all 103 apps and Start Menu trees load with zero latency.
	if (!options?.baseUrl && typeof globalThis.location !== 'undefined' && globalThis.location?.origin) {
		try {
			const localIndex = await fetchJsonBr<PortableAppIndex>(LOCAL_PORTABLE_APP_INDEX_URL, options);
			if (localIndex && localIndex.apps && Object.keys(localIndex.apps).length > 0) {
				indexCache.set(base, localIndex);
				return localIndex;
			}
		} catch {
			// Fall back to remote catalog index.
		}
	}
	const index = await fetchJsonBr<PortableAppIndex>(`${base}/index.json.br`, options);
	indexCache.set(base, index);
	return index;
}

const utf8Encoder = new TextEncoder();

export async function seedPortableAppIndexToRootfs(
	fs: NtFsLike,
	options?: PortableAppClientOptions & { targetPath?: string },
): Promise<PortableAppIndex> {
	const index = await fetchPortableAppIndex(options);
	const targetPath = options?.targetPath ?? ROOTFS_PORTABLE_APP_INDEX_PATH;
	const slash = targetPath.lastIndexOf('/');
	const parentDir = slash > 0 ? targetPath.slice(0, slash) : '/';
	if (parentDir !== '/') {
		await fs.mkdir(parentDir, { recursive: true });
	}
	await fs.writeFileBytes(targetPath, utf8Encoder.encode(JSON.stringify(index)));
	return index;
}

export async function fetchPortableAppManifest(
	appId: string,
	options?: PortableAppClientOptions,
): Promise<PortableAppManifest> {
	const cleanId = appId.trim().toLowerCase();
	const base = trimTrailingSlash(options?.baseUrl ?? PORTABLE_APP_BASE_URL);
	const cacheKey = `${base}/${cleanId}`;
	if (!options?.bypassCache) {
		const cached = manifestCache.get(cacheKey);
		if (cached) return cached;
	}
	const manifest = await fetchJsonBr<PortableAppManifest>(
		`${base}/${encodeURIComponent(cleanId)}.manifest.json.br`,
		options,
	);
	manifestCache.set(cacheKey, manifest);
	return manifest;
}

// an MSIX bundle lists its resource packs (split.scale-100 and friends, entrypoint
// AppxSignature.p7x) under the same versionId as the package with the program in it
const isRunnableEntrypoint = (v: PortableAppVersion): boolean => /\.(exe|com|scr)$/i.test(v.entrypoint ?? '');

// the last of several matches, preferring one whose entrypoint is a program
function lastRunnable(matches: PortableAppVersion[]): PortableAppVersion {
	for (let i = matches.length - 1; i >= 0; i--) if (isRunnableEntrypoint(matches[i])) return matches[i];
	return matches[matches.length - 1];
}

export function selectPortableAppVersion(
	manifest: PortableAppManifest,
	osId: string,
	preferredVersionId?: string,
): PortableAppVersion {
	if (!manifest.versions || manifest.versions.length === 0) {
		throw new Error(`Portable app manifest "${manifest.appId}" contains no versions`);
	}
	if (preferredVersionId) {
		const target = preferredVersionId.toLowerCase();
		const exact = manifest.versions.filter(
			(v) => v.versionId.toLowerCase() === target || v.versionLabel.toLowerCase() === target,
		);
		if (exact.length > 0) return exact.find(isRunnableEntrypoint) ?? exact[0];
	}
	const targetOs = osId.toLowerCase();
	// If multiple versions exist for the same OS (e.g. Blender 1.60 + 2.04 on win2k), pick the newest one.
	const sameOs = manifest.versions.filter((v) => v.osId.toLowerCase() === targetOs);
	if (sameOs.length > 0) {
		return lastRunnable(sameOs);
	}
	const chain = OS_FALLBACK_CHAINS[targetOs] ?? [];
	for (const fallbackOs of chain) {
		const matches = manifest.versions.filter((v) => v.osId.toLowerCase() === fallbackOs);
		if (matches.length > 0) {
			return lastRunnable(matches);
		}
	}
	return lastRunnable(manifest.versions);
}

function hexStringToBytes(hex: string): Uint8Array {
	const cleaned = hex.replace(/[^0-9a-fA-F]/g, '');
	const len = Math.floor(cleaned.length / 2);
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16) & 0xff;
	}
	return out;
}

function jsonToRegValue(entry: PortableAppRegValueJson): RegValue {
	switch (entry.type) {
		case RegValueType.REG_SZ:
			return { type: RegValueType.REG_SZ, data: String(entry.data ?? '') };
		case RegValueType.REG_EXPAND_SZ:
			return { type: RegValueType.REG_EXPAND_SZ, data: String(entry.data ?? '') };
		case RegValueType.REG_DWORD:
			return { type: RegValueType.REG_DWORD, data: Number(entry.data ?? 0) >>> 0 };
		case RegValueType.REG_MULTI_SZ:
			return {
				type: RegValueType.REG_MULTI_SZ,
				data: Array.isArray(entry.data) ? entry.data.map(String) : [String(entry.data ?? '')],
			};
		case RegValueType.REG_QWORD:
			return {
				type: RegValueType.REG_QWORD,
				data: typeof entry.data === 'number'
					? BigInt(Math.trunc(entry.data))
					: BigInt(String(entry.data ?? '0')),
			};
		case RegValueType.REG_NONE:
			return {
				type: RegValueType.REG_NONE,
				data: typeof entry.data === 'string' ? hexStringToBytes(entry.data) : new Uint8Array(0),
			};
		case RegValueType.REG_BINARY:
		default:
			return {
				type: RegValueType.REG_BINARY,
				data: typeof entry.data === 'string' ? hexStringToBytes(entry.data) : new Uint8Array(0),
			};
	}
}

export function applyPortableAppRegistryOverlay(
	registry: NtRegistry,
	overlay: readonly PortableAppRegistryOverlayEntry[] | null | undefined,
): number {
	if (!Array.isArray(overlay) || overlay.length === 0) return 0;
	let keysApplied = 0;
	for (const entry of overlay as readonly PortableAppRegistryOverlayEntry[]) {
		const cleanKeyPath = entry.keyPath.replace(/^\\+/, '').replace(/\\+$/, '');
		const fullPath = cleanKeyPath ? `${entry.hive}\\${cleanKeyPath}` : entry.hive;
		registry.createKey(fullPath);
		for (const [valName, valJson] of Object.entries(entry.values ?? {})) {
			registry.setValue(fullPath, valName, jsonToRegValue(valJson));
		}
		keysApplied++;
	}
	return keysApplied;
}

function joinPosix(...parts: string[]): string {
	const cleaned: string[] = [];
	for (const part of parts) {
		if (!part) continue;
		const segs = part.replace(/\\/g, '/').split('/').filter(Boolean);
		for (const seg of segs) {
			cleaned.push(seg);
		}
	}
	return '/' + cleaned.join('/');
}

function dirnamePosix(p: string): string {
	const idx = p.lastIndexOf('/');
	return idx <= 0 ? '/' : p.slice(0, idx);
}

function toDriveCRelative(installDir: string, file: PortableAppFileEntry): string {
	if (file.targetPath) {
		return file.targetPath.replace(/\\/g, '/').replace(/^\/+/, '');
	}
	const rel = file.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
	const base = installDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	return base ? `${base}/${rel}` : rel;
}

export async function installPortableAppPackage(
	appId: string,
	osId: string,
	fs: NtFsLike,
	registry: NtRegistry,
	options?: InstallPortableAppOptions,
): Promise<InstallPortableAppResult> {
	const cleanId = appId.trim().toLowerCase();
	const base = trimTrailingSlash(options?.baseUrl ?? PORTABLE_APP_BASE_URL);
	const fetchFn = options?.fetchImpl ?? globalThis.fetch;
	if (!fetchFn) {
		throw new Error('No fetch implementation available');
	}

	const manifestUrl = `${base}/${encodeURIComponent(cleanId)}.manifest.json.br`;
	const vappUrl = `${base}/${encodeURIComponent(cleanId)}.vapp.br`;

	// Fetch manifest and solid .vapp.br archive in parallel (1 HTTP/2 round-trip).
	const [manifest, vappResponse] = await Promise.all([
		options?.bypassCache
			? fetchJsonBr<PortableAppManifest>(manifestUrl, options)
			: manifestCache.has(`${base}/${cleanId}`)
				? Promise.resolve(manifestCache.get(`${base}/${cleanId}`)!)
				: fetchJsonBr<PortableAppManifest>(manifestUrl, options).then((m) => {
						manifestCache.set(`${base}/${cleanId}`, m);
						return m;
					}),
		fetchFn(vappUrl, { signal: options?.signal }),
	]);

	if (!vappResponse.ok) {
		throw new Error(`HTTP ${vappResponse.status} fetching ${vappUrl}`);
	}

	const vappCompressed = new Uint8Array(await vappResponse.arrayBuffer());
	const contentEnc = vappResponse.headers?.get?.('content-encoding')?.toLowerCase() ?? '';
	const alreadyDecoded = contentEnc === 'br' && vappCompressed.byteLength === manifest.vappRawBytes;
	const vappBytes = alreadyDecoded
		? vappCompressed
		: await decodeBrotliBytes(vappCompressed, options);

	const selected = selectPortableAppVersion(manifest, osId, options?.versionId);
	const prefixPath = (options?.prefixPath ?? '/home/user/.wine').replace(/\/+$/, '');
	const driveCRoot = `${prefixPath}/drive_c`;
	const overwrite = options?.overwrite ?? true;

	const ensuredDirs = new Set<string>();
	const filesWritten: string[] = [];
	const configsWritten: string[] = [];

	for (const file of selected.files) {
		const driveCRel = toDriveCRelative(selected.installDir, file);
		const vfsPath = joinPosix(driveCRoot, driveCRel);
		const parentDir = dirnamePosix(vfsPath);

		if (!ensuredDirs.has(parentDir)) {
			await fs.mkdir(parentDir, { recursive: true });
			ensuredDirs.add(parentDir);
		}

		if (!overwrite && (await fs.exists(vfsPath))) {
			continue;
		}

		const start = file.vappOffset;
		const end = start + file.size;
		if (start < 0 || end > vappBytes.byteLength) {
			throw new Error(
				`Out-of-bounds slice [${start}, ${end}) for ${file.relPath} in ${manifest.appId}.vapp.br (${vappBytes.byteLength} bytes)`,
			);
		}

		const slice = vappBytes.subarray(start, end);
		await fs.writeFileBytes(vfsPath, slice);
		filesWritten.push(vfsPath);
		if (file.role === 'config') {
			configsWritten.push(vfsPath);
		}
	}

	const applyOverlay = options?.applyRegistryOverlay ?? true;
	const registryKeysApplied = applyOverlay
		? applyPortableAppRegistryOverlay(registry, selected.registryOverlay)
		: 0;

	const installDirRel = selected.installDir
		? selected.installDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
		: '';
	const epRel = installDirRel
		? `${installDirRel}/${selected.entrypoint.replace(/\\/g, '/').replace(/^\/+/, '')}`
		: selected.entrypoint.replace(/\\/g, '/').replace(/^\/+/, '');
	const entrypointVfsPath = joinPosix(driveCRoot, epRel);
	const entrypointWinPath = 'C:\\' + epRel.replace(/\//g, '\\');
	const epDirVfs = dirnamePosix(entrypointVfsPath);
	const installDirVfsPath = installDirRel ? joinPosix(driveCRoot, installDirRel) : epDirVfs;
	const installDirWinPath = installDirRel
		? 'C:\\' + installDirRel.replace(/\//g, '\\')
		: entrypointWinPath.slice(0, Math.max(3, entrypointWinPath.lastIndexOf('\\')));

	// Generic portable app config materialization:
	// 1. Expand *.model.<ext> templates (e.g. Notepad++ config.model.xml, stylers.model.xml,
	//    langs.model.xml) into active <base>.<ext> files in both the install dir and AppData.
	// 2. Drop doLocalConf.xml when model XML files are present so portable apps use local config
	//    without failing on first-launch CopyFileW / AppData creation.
	// 3. Mirror root-level config files (*.xml, *.ini, *.cfg, *.conf) into AppData folders for
	//    both Win2k/XP and Vista/7+ CSIDL_APPDATA paths.
	const appFolderName =
		installDirRel.split('/').filter(Boolean).pop() ||
		manifest.displayName.replace(/[<>:"/\\|?*]+/g, '').trim() ||
		manifest.appId;
	const appDataDirs = [
		joinPosix(driveCRoot, 'Documents and Settings', 'User', 'Application Data', appFolderName),
		joinPosix(driveCRoot, 'Users', 'User', 'AppData', 'Roaming', appFolderName),
		joinPosix(driveCRoot, 'Users', 'user', 'AppData', 'Roaming', appFolderName),
	];

	const rootConfigsToMirror = new Map<string, Uint8Array>();
	let hasModelXml = false;
	let hasPluginsDir = false;

	for (const file of selected.files) {
		const relNorm = file.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
		if (relNorm.toLowerCase().startsWith('plugins/')) {
			hasPluginsDir = true;
		}
		if (relNorm.includes('/')) continue;
		const modelMatch = /^(.+)\.model\.([a-z0-9]+)$/i.exec(relNorm);
		const isRootCfg = /\.(xml|ini|cfg|conf)$/i.test(relNorm);
		if (!modelMatch && !isRootCfg) continue;

		const start = file.vappOffset;
		const end = start + file.size;
		if (start < 0 || end > vappBytes.byteLength) continue;
		const slice = vappBytes.subarray(start, end);

		if (modelMatch) {
			const targetName = `${modelMatch[1]}.${modelMatch[2]}`;
			if (modelMatch[2].toLowerCase() === 'xml') {
				hasModelXml = true;
			}
			const localDest = joinPosix(installDirVfsPath, targetName);
			if (overwrite || !(await fs.exists(localDest))) {
				await fs.writeFileBytes(localDest, slice);
				filesWritten.push(localDest);
				configsWritten.push(localDest);
			}
			rootConfigsToMirror.set(targetName, slice);
		} else if (isRootCfg) {
			rootConfigsToMirror.set(relNorm, slice);
		}
	}

	if (hasModelXml) {
		const doLocalPath = joinPosix(installDirVfsPath, 'doLocalConf.xml');
		if (!(await fs.exists(doLocalPath))) {
			await fs.writeFileBytes(doLocalPath, new Uint8Array(0));
			filesWritten.push(doLocalPath);
			configsWritten.push(doLocalPath);
		}
		// Seed minimal optional XML configs that Notepad++ tries to copy or open on first launch.
		const optionalXmlSeeds: ReadonlyArray<readonly [string, string]> = [
			['contextMenu.xml', '<NotepadPlus><ScintillaContextMenu></ScintillaContextMenu></NotepadPlus>\n'],
			['session.xml', '<NotepadPlus><Session activeView="0"><mainView activeIndex="0"/><subView activeIndex="0"/></Session></NotepadPlus>\n'],
		];
		for (const [name, xml] of optionalXmlSeeds) {
			const dest = joinPosix(installDirVfsPath, name);
			if (!(await fs.exists(dest))) {
				const bytes = utf8Encoder.encode(xml);
				await fs.writeFileBytes(dest, bytes);
				filesWritten.push(dest);
				configsWritten.push(dest);
				rootConfigsToMirror.set(name, bytes);
			}
		}
	}

	if (hasPluginsDir) {
		await fs.mkdir(joinPosix(installDirVfsPath, 'plugins', 'Config'), { recursive: true });
	}

	if (rootConfigsToMirror.size > 0) {
		for (const appDataDir of appDataDirs) {
			await fs.mkdir(appDataDir, { recursive: true });
			for (const [cfgName, cfgBytes] of rootConfigsToMirror) {
				const dest = joinPosix(appDataDir, cfgName);
				if (overwrite || !(await fs.exists(dest))) {
					await fs.writeFileBytes(dest, cfgBytes);
				}
			}
		}
	}

	return {
		appId: manifest.appId,
		osId: selected.osId,
		versionId: selected.versionId,
		version: selected.versionLabel,
		installDirVfsPath,
		installDirWinPath,
		entrypointVfsPath,
		entrypointWinPath,
		filesWritten,
		registryKeysApplied,
		configs: configsWritten,
	};
}
