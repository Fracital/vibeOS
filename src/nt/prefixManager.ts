// Wine/vibeDOS prefix manager and catalog-backed shadow filesystem.
// Provisions /home/user/.vibedos/prefixes/<osId>/ with authentic directory layouts,
// real Windows NT binary registry hives, modular software catalog packages,
// and lazy on-demand Brotli blob materialization with a read-write VFS overlay.

import {
	getMountedVmDisk,
	onVmDiskWrite,
	readVmPresetFile,
	type MountedVmDisk,
	type VmDiskWriteEvent,
} from '../dom/vmDiskMount';
import { waitBundledCatalogBinary } from './appBundles';
import { CREG_MOUNT_PREFIX, isCregHive, mountAnyHiveLazy } from './cregParser';
import { isRegfHive, resolveStandardHiveMountPoint } from './regfParser';
import { NtRegistry } from './registry';
import type { NtFsLike, NtFsStat, WindowsVersionKey } from './types';
import {
	CatalogMetadataIndex,
	encodeBytesBase64,
	extractCatalogPackageFiles,
	fetchCatalogBlob,
	fetchCatalogPack,
	fetchOsCatalog,
	fetchOsFsTree,
	fetchOsHiveBytes,
	hasLocalOsCatalog,
	identifyCatalogSoftware,
	identifyCatalogSoftwareInCatalog,
	inferOsFamily,
	normalizeCatalogRelPath,
	resolveCatalogAppForOs,
	type CatalogClientOptions,
	type CatalogDirEntry,
	type CatalogFileEntry,
	type CatalogHiveEntry,
	type CatalogOsId,
	type CatalogPackage,
	type CatalogPeEntry,
	type CatalogSoftwareIdentity,
	type OsCatalog,
	type OsFsTree,
	type ResolvedCatalogApp,
	type ResolveCatalogAppOptions,
	type SerializedCatalogMetadataIndex,
} from './windowsCatalog';

export const VIBEDOS_PREFIXES_ROOT = '/home/user/.vibedos/prefixes';
export const OVERLAY_JOURNAL_FILENAME = 'overlay-journal.json';
export const CATALOG_META_FILENAME = 'catalog-meta.json';
export const SHARED_CATALOG_ROOT = '/usr/share/vibedos/catalogs';

export interface OverlayBytePatch {
	offset: number;
	length: number;
	dataBase64: string;
}

export interface OverlayJournalEntry {
	op: 'write' | 'patch' | 'delete';
	path: string;
	vfsPath: string;
	size: number;
	mtime: number;
	baseSha256?: string;
	sha256?: string;
	patchedSha256?: string;
	patches?: OverlayBytePatch[];
	timestamp: string;
}

export interface OverlayJournal {
	schemaVersion: number;
	osId: string;
	updatedAt: string;
	entries: Record<string, OverlayJournalEntry>;
}

export interface ShadowFsFileChangeEvent {
	op: 'write' | 'patch' | 'delete' | 'revert' | 'vm-sync';
	path: string;
	vfsPath: string;
	size?: number;
	mtime?: number;
	source: 'overlay' | 'vm';
}

export interface VmPrefixSyncOptions {
	mount?: MountedVmDisk;
	shadowFs?: CatalogShadowFs;
	initialSync?: boolean;
}

export interface VmPrefixSyncHandle {
	readonly osId: string;
	readonly vmId: string;
	syncOverlayToVm(): Promise<{ pushed: number; deleted: number }>;
	syncVmWriteToPrefix(relPath?: string): Promise<{ synced: number; invalidated: number }>;
	detach(): void;
}

export interface InstalledHiveMetadata {
	name: string;
	mountPoint: string;
	vfsPath: string;
	keysMounted: number;
	valuesMounted: number;
	byteLength: number;
}

export interface CachedBinaryMetadata {
	vfsPath: string;
	sha256: string;
	sourceOsId: string;
	arch: string;
	fileVersion?: string;
	packageId?: string;
}

export interface WindowsPrefixMetadata {
	schemaVersion: number;
	osId: string;
	displayName: string;
	family: string;
	ntVersion?: string;
	buildNumber?: string;
	catalogVersion?: number;
	prefixPath: string;
	installedPackages: string[];
	installedHives: InstalledHiveMetadata[];
	directoryCount: number;
	cachedBinaries: Record<string, CachedBinaryMetadata>;
	provisionedAt: string;
	offlineFallback?: boolean;
}

export interface PrefixProvisionProgress {
	stage: 'skeleton' | 'fs-tree' | 'hives' | 'packages' | 'done';
	detail: string;
	completed: number;
	total: number;
}

export interface ProvisionPrefixResult {
	osId: string;
	prefixPath: string;
	metadata: WindowsPrefixMetadata;
	registry: NtRegistry;
	shadowFs: CatalogShadowFs;
	catalog: OsCatalog | null;
}

export interface MaterializedCatalogBinary {
	bytes: Uint8Array;
	vfsPath: string;
	winPath: string;
	resolved: ResolvedCatalogApp;
	fromCache: boolean;
}

function sanitizeOsId(osId: string): string {
	const cleaned = osId.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
	return cleaned || 'win11';
}

export function getPrefixPath(osId: CatalogOsId): string {
	return `${VIBEDOS_PREFIXES_ROOT}/${sanitizeOsId(osId)}`;
}

function mapOsIdToRegistryVersionKey(osId: string): WindowsVersionKey {
	const id = osId.toLowerCase();
	if (id === 'win11') return 'win11';
	if (id === 'win10' || id === 'win81') return 'win10';
	if (id === 'win7') return 'win7';
	return 'winxp';
}

function getBaseSkeletonDirectories(osId: string): string[] {
	const family = inferOsFamily(osId);
	if (family === 'dos') {
		return [
			'drive_c',
			'drive_c/DOS',
			'drive_c/FDOS',
			'drive_c/FDOS/BIN',
			'drive_c/TEMP',
			'drive_c/GAMES',
			'drive_c/UTILS',
			'hives',
			'dosdevices',
		];
	}
	if (family === 'win16') {
		return [
			'drive_c',
			'drive_c/WINDOWS',
			'drive_c/WINDOWS/SYSTEM',
			'drive_c/DOS',
			'drive_c/TEMP',
			'hives',
			'dosdevices',
		];
	}
	return [
		'drive_c',
		'drive_c/Windows',
		'drive_c/Windows/System32',
		'drive_c/Windows/SysWOW64',
		'drive_c/Windows/Fonts',
		'drive_c/Windows/Temp',
		'drive_c/Program Files',
		'drive_c/Program Files (x86)',
		'drive_c/ProgramData',
		'drive_c/Users',
		'drive_c/Users/vibeOS',
		'drive_c/Users/vibeOS/Desktop',
		'drive_c/Users/vibeOS/Documents',
		'drive_c/Users/vibeOS/Downloads',
		'drive_c/Users/vibeOS/AppData',
		'drive_c/Users/vibeOS/AppData/Local',
		'drive_c/Users/vibeOS/AppData/Local/Temp',
		'drive_c/Users/vibeOS/AppData/Roaming',
		'hives',
		'dosdevices',
	];
}

async function ensureDir(fs: NtFsLike, dirPath: string): Promise<void> {
	if (await fs.exists(dirPath)) return;
	await fs.mkdir(dirPath, { recursive: true });
}

// creates every directory in DIRS with one recursive mkdir per leaf, all in
// flight at once. On the OPFS guest fs each call waits behind the desktop's own
// file traffic (30 to 70 ms each while the session boots), so the serial
// exists-then-mkdir walk over the skeleton cost 2 to 3 s of every Windows
// desktop launch.
export async function ensureDirs(fs: NtFsLike, dirs: Iterable<string>): Promise<void> {
	const all = new Set([...dirs].map((d) => d.replace(/\/+$/, '')).filter(Boolean));
	const ancestors = new Set<string>();
	for (const d of all) {
		for (let i = d.lastIndexOf('/'); i > 0; i = d.lastIndexOf('/', i - 1)) ancestors.add(d.slice(0, i));
	}
	const leaves = [...all].filter((d) => !ancestors.has(d));
	await Promise.all(
		leaves.map((d) =>
			fs.mkdir(d, { recursive: true }).catch(async (err: unknown) => {
				// an fs whose recursive mkdir rejects an existing directory
				if (!(await fs.exists(d))) throw err;
			}),
		),
	);
}

function parentDirOf(posixPath: string): string {
	const idx = posixPath.lastIndexOf('/');
	return idx > 0 ? posixPath.slice(0, idx) : '/';
}

function normalizePosix(path: string): string {
	const parts = path.replace(/\\/g, '/').split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') out.pop();
		else out.push(part);
	}
	return '/' + out.join('/');
}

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

export function sha256Hex(data: Uint8Array): string {
	const len = data.byteLength;
	const bitLenHi = Math.floor((len * 8) / 0x100000000);
	const bitLenLo = (len * 8) >>> 0;
	const paddedLen = ((len + 9 + 63) & ~63);
	const padded = new Uint8Array(paddedLen);
	padded.set(data, 0);
	padded[len] = 0x80;
	const dv = new DataView(padded.buffer);
	dv.setUint32(paddedLen - 8, bitLenHi, false);
	dv.setUint32(paddedLen - 4, bitLenLo, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;
	const w = new Uint32Array(64);

	for (let offset = 0; offset < paddedLen; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = dv.getUint32(offset + i * 4, false);
		}
		for (let i = 16; i < 64; i++) {
			const x0 = w[i - 15];
			const s0 = ((x0 >>> 7) | (x0 << 25)) ^ ((x0 >>> 18) | (x0 << 14)) ^ (x0 >>> 3);
			const x1 = w[i - 2];
			const s1 = ((x1 >>> 17) | (x1 << 15)) ^ ((x1 >>> 19) | (x1 << 13)) ^ (x1 >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;
		for (let i = 0; i < 64; i++) {
			const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (S0 + maj) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	const words = [h0, h1, h2, h3, h4, h5, h6, h7];
	return words.map((n) => n.toString(16).padStart(8, '0')).join('');
}

interface ShadowCatalogFileRecord {
	relPath: string;
	entry: CatalogPeEntry;
	packageId: string;
	packageName: string;
	packageCategory: string;
}

interface OverlayFileDelta {
	relPath: string;
	name: string;
	vfsPath: string;
	size: number;
	mtime: number;
	sha256?: string;
}

/**
 * Catalog-backed shadow filesystem for a provisioned Windows/DOS prefix.
 * Exposes all files and directories from installed catalog packages under
 * `<prefix>/drive_c` via an O(1) CatalogMetadataIndex without eagerly
 * downloading binaries. User writes and binary patches go to the read-write
 * VFS overlay (`backingFs`) and are tracked in `overlay-journal.json`.
 */
// files of one catalog package written to the backing fs together; the guest fs group commit
// takes at most 256 mutations per lock grant
const MATERIALIZE_WRITE_SLICE = 128;

export class CatalogShadowFs implements NtFsLike {
	readonly osId: string;
	readonly prefixPath: string;
	readonly driveCRoot: string;
	readonly overlayJournalPath: string;
	private readonly backingFs: NtFsLike;
	private readonly catalogOptions: CatalogClientOptions;
	private catalog: OsCatalog | null;
	private fsTree: OsFsTree | null;
	private installedPackages: Set<string>;
	private metadataIndex: CatalogMetadataIndex;

	// Lowercased relative path (under drive_c/) -> catalog package record for blob materialization
	private readonly virtualFiles = new Map<string, ShadowCatalogFileRecord>();
	// Overlay delta maps so readdir() and stat() run in O(1) without scanning the catalog array
	private readonly overlayFiles = new Map<string, OverlayFileDelta>();
	private readonly overlayDirs = new Map<string, Map<string, { name: string; isDirectory: boolean; path: string }>>();
	// Tombstones for virtual files deleted via rm() / deleteFile() in the read-write overlay
	private readonly deletedVirtualPaths = new Set<string>();
	// Tracks per-package solid .vpack.br archives already materialized into backingFs
	private readonly materializedPackages = new Set<string>();
	// Persistent Overlay Journal keyed by lowercased relPath
	private readonly journalEntries = new Map<string, OverlayJournalEntry>();
	private journalUpdatedAt = new Date().toISOString();
	private readonly changeListeners = new Set<(event: ShadowFsFileChangeEvent) => void>();

	constructor(params: {
		osId: string;
		prefixPath: string;
		backingFs: NtFsLike;
		catalog: OsCatalog | null;
		fsTree?: OsFsTree | null;
		installedPackages?: Iterable<string>;
		catalogOptions?: CatalogClientOptions;
		metadataIndex?: CatalogMetadataIndex | null;
	}) {
		this.osId = sanitizeOsId(params.osId);
		this.prefixPath = normalizePosix(params.prefixPath);
		this.driveCRoot = `${this.prefixPath}/drive_c`;
		this.overlayJournalPath = `${this.prefixPath}/${OVERLAY_JOURNAL_FILENAME}`;
		this.backingFs = params.backingFs;
		this.catalog = params.catalog;
		this.fsTree = params.fsTree ?? null;
		this.catalogOptions = params.catalogOptions ?? {};
		this.installedPackages = new Set(
			params.installedPackages
				? [...params.installedPackages]
				: (params.catalog?.packages ?? []).filter((p) => p.defaultInstalled !== false).map((p) => p.id),
		);
		this.metadataIndex =
			params.metadataIndex ??
			new CatalogMetadataIndex(this.catalog, this.fsTree, {
				installedPackages: this.installedPackages,
			});
		this.rebuildVirtualRecords();
	}

	getMetadataIndex(): CatalogMetadataIndex {
		return this.metadataIndex;
	}

	updateCatalogState(
		catalog: OsCatalog | null,
		fsTree: OsFsTree | null,
		installedPackages: Iterable<string>,
		preloadedIndex?: CatalogMetadataIndex | null,
	): void {
		this.catalog = catalog;
		this.fsTree = fsTree;
		this.installedPackages = new Set(installedPackages);
		this.metadataIndex =
			preloadedIndex ??
			new CatalogMetadataIndex(this.catalog, this.fsTree, {
				installedPackages: this.installedPackages,
			});
		this.rebuildVirtualRecords();
	}

	private rebuildVirtualRecords(): void {
		this.virtualFiles.clear();
		if (this.catalog) {
			for (const pkg of this.catalog.packages) {
				if (this.installedPackages.size > 0 && !this.installedPackages.has(pkg.id)) {
					continue;
				}
				for (const entry of pkg.files) {
					const norm = normalizeCatalogRelPath(entry.path);
					if (!norm) continue;
					this.virtualFiles.set(norm.toLowerCase(), {
						relPath: norm,
						entry,
						packageId: pkg.id,
						packageName: pkg.name,
						packageCategory: pkg.category,
					});
				}
			}
		}
	}

	private emitChange(event: ShadowFsFileChangeEvent): void {
		for (const listener of this.changeListeners) {
			try {
				listener(event);
			} catch {
				// Isolate listener errors.
			}
		}
	}

	onFileChange(listener: (event: ShadowFsFileChangeEvent) => void): () => void {
		this.changeListeners.add(listener);
		return () => {
			this.changeListeners.delete(listener);
		};
	}

	private resolveTargetPath(path: string): { vfsPath: string; relPath: string | null } {
		const trimmed = path.trim();
		// Windows drive path (e.g. C:\Windows\System32\notepad.exe) or relative path under drive_c
		if (/^[A-Za-z]:[\\/]/.test(trimmed) || !trimmed.startsWith('/')) {
			const rel = normalizeCatalogRelPath(trimmed);
			return {
				vfsPath: rel ? `${this.driveCRoot}/${rel}` : this.driveCRoot,
				relPath: rel,
			};
		}
		const norm = normalizePosix(trimmed);
		if (norm === this.driveCRoot) {
			return { vfsPath: norm, relPath: '' };
		}
		if (norm.startsWith(this.driveCRoot + '/')) {
			return { vfsPath: norm, relPath: norm.slice(this.driveCRoot.length + 1) };
		}
		return { vfsPath: norm, relPath: null };
	}

	private toDriveCRelPath(posixPath: string): string | null {
		return this.resolveTargetPath(posixPath).relPath;
	}

	private registerOverlayDir(relDir: string): void {
		const norm = normalizeCatalogRelPath(relDir);
		if (!this.overlayDirs.has('')) {
			this.overlayDirs.set('', new Map());
		}
		if (!norm) return;
		const parts = norm.split('/');
		let parentKey = '';
		let parentPath = '';
		for (const part of parts) {
			let children = this.overlayDirs.get(parentKey);
			if (!children) {
				children = new Map();
				this.overlayDirs.set(parentKey, children);
			}
			const partLower = part.toLowerCase();
			const nextPath = parentPath ? `${parentPath}/${part}` : part;
			const nextKey = parentKey ? `${parentKey}/${partLower}` : partLower;
			children.set(partLower, { name: part, isDirectory: true, path: nextPath });
			if (!this.overlayDirs.has(nextKey)) {
				this.overlayDirs.set(nextKey, new Map());
			}
			parentKey = nextKey;
			parentPath = nextPath;
		}
	}

	private registerOverlayFile(relPath: string, vfsPath: string, size: number, mtime: number, sha256?: string): void {
		const norm = normalizeCatalogRelPath(relPath);
		if (!norm) return;
		const lower = norm.toLowerCase();
		const slash = norm.lastIndexOf('/');
		const dirRel = slash >= 0 ? norm.slice(0, slash) : '';
		const fileName = slash >= 0 ? norm.slice(slash + 1) : norm;

		this.deletedVirtualPaths.delete(lower);
		this.overlayFiles.set(lower, {
			relPath: norm,
			name: fileName,
			vfsPath,
			size,
			mtime,
			sha256,
		});
		this.registerOverlayDir(dirRel);
		const dirKey = dirRel.toLowerCase();
		const children = this.overlayDirs.get(dirKey);
		if (children) {
			children.set(fileName.toLowerCase(), { name: fileName, isDirectory: false, path: norm });
		}
	}

	private unregisterOverlayFile(relPath: string): void {
		const norm = normalizeCatalogRelPath(relPath);
		if (!norm) return;
		const lower = norm.toLowerCase();
		this.overlayFiles.delete(lower);
		const slash = norm.lastIndexOf('/');
		const dirKey = slash >= 0 ? norm.slice(0, slash).toLowerCase() : '';
		const fileKey = (slash >= 0 ? norm.slice(slash + 1) : norm).toLowerCase();
		this.overlayDirs.get(dirKey)?.delete(fileKey);
	}

	private getVirtualFile(posixPath: string): ShadowCatalogFileRecord | null {
		const rel = this.toDriveCRelPath(posixPath);
		if (rel === null || rel === '') return null;
		const lower = rel.toLowerCase();
		if (this.deletedVirtualPaths.has(lower)) return null;
		return this.virtualFiles.get(lower) ?? null;
	}

	private isVirtualDir(posixPath: string): boolean {
		const rel = this.toDriveCRelPath(posixPath);
		if (rel === null) return false;
		const lower = rel.toLowerCase();
		if (this.deletedVirtualPaths.has(lower)) return false;
		return this.metadataIndex.hasDir(lower) || this.overlayDirs.has(lower);
	}

	private async persistOverlayJournal(): Promise<void> {
		const journal = this.getOverlayJournal();
		const parent = parentDirOf(this.overlayJournalPath);
		if (parent !== '/' && !(await this.backingFs.exists(parent))) {
			await this.backingFs.mkdir(parent, { recursive: true });
		}
		await this.backingFs.writeFile(this.overlayJournalPath, JSON.stringify(journal, null, 2));
	}

	async loadOverlayJournal(): Promise<OverlayJournal> {
		if (!(await this.backingFs.exists(this.overlayJournalPath))) {
			return this.getOverlayJournal();
		}
		try {
			const parsed = JSON.parse(await this.backingFs.readFile(this.overlayJournalPath)) as Partial<OverlayJournal>;
			this.journalEntries.clear();
			this.overlayFiles.clear();
			this.overlayDirs.clear();
			this.deletedVirtualPaths.clear();
			if (parsed.updatedAt) {
				this.journalUpdatedAt = parsed.updatedAt;
			}
			const entries = parsed.entries ?? {};
			for (const [key, entry] of Object.entries(entries)) {
				if (!entry || !entry.path) continue;
				const norm = normalizeCatalogRelPath(entry.path);
				const lower = key.toLowerCase() || norm.toLowerCase();
				this.journalEntries.set(lower, { ...entry, path: norm });
				if (entry.op === 'delete') {
					this.deletedVirtualPaths.add(lower);
				} else {
					this.registerOverlayFile(
						norm,
						entry.vfsPath || `${this.driveCRoot}/${norm}`,
						entry.size,
						entry.mtime,
						entry.patchedSha256 ?? entry.sha256,
					);
				}
			}
		} catch {
			// Ignore corrupted overlay journal and start clean.
		}
		return this.getOverlayJournal();
	}

	getOverlayJournal(): OverlayJournal {
		const entries: Record<string, OverlayJournalEntry> = {};
		for (const [k, v] of this.journalEntries.entries()) {
			entries[k] = {
				...v,
				...(v.patches ? { patches: v.patches.map((p) => ({ ...p })) } : {}),
			};
		}
		return {
			schemaVersion: 1,
			osId: this.osId,
			updatedAt: this.journalUpdatedAt,
			entries,
		};
	}

	listModifiedFiles(): OverlayJournalEntry[] {
		return [...this.journalEntries.values()]
			.map((v) => ({
				...v,
				...(v.patches ? { patches: v.patches.map((p) => ({ ...p })) } : {}),
			}))
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	getFileInfo(path: string): CatalogFileEntry | null {
		const rel = this.toDriveCRelPath(path);
		if (rel === null || rel === '') return null;
		const lower = rel.toLowerCase();
		if (this.deletedVirtualPaths.has(lower)) return null;

		const baseInfo = this.metadataIndex.getFileInfo(lower);
		const overlay = this.overlayFiles.get(lower);
		if (overlay) {
			if (baseInfo) {
				return {
					...baseInfo,
					size: overlay.size,
					mtime: overlay.mtime,
					sha256: overlay.sha256 ?? baseInfo.sha256,
				};
			}
			return {
				name: overlay.name,
				path: overlay.relPath,
				size: overlay.size,
				mtime: overlay.mtime,
				sha256: overlay.sha256 ?? '',
				arch: 'unknown',
				isDll: overlay.name.toLowerCase().endsWith('.dll'),
			};
		}
		return baseInfo;
	}

	listDirectoryWithMetadata(dirPath: string): CatalogDirEntry[] {
		const rel = this.toDriveCRelPath(dirPath);
		if (rel === null) return [];
		const dirKey = rel.toLowerCase();
		if (this.deletedVirtualPaths.has(dirKey)) return [];

		const baseEntries = this.metadataIndex.listDirectoryWithMetadata(dirKey);
		const ovChildren = this.overlayDirs.get(dirKey);

		// Fast path: no overlay edits or tombstones in this prefix -> return O(1) pre-sorted slice.
		if (!ovChildren && this.deletedVirtualPaths.size === 0 && this.overlayFiles.size === 0) {
			return baseEntries;
		}

		const byLower = new Map<string, CatalogDirEntry>();
		for (const item of baseEntries) {
			const childRelLower = dirKey ? `${dirKey}/${item.name.toLowerCase()}` : item.name.toLowerCase();
			if (this.deletedVirtualPaths.has(childRelLower)) continue;
			const ovFile = this.overlayFiles.get(childRelLower);
			if (ovFile) {
				byLower.set(item.name.toLowerCase(), {
					...item,
					size: ovFile.size,
					mtime: ovFile.mtime,
					file: item.file
						? {
								...item.file,
								size: ovFile.size,
								mtime: ovFile.mtime,
								sha256: ovFile.sha256 ?? item.file.sha256,
							}
						: undefined,
				});
			} else {
				byLower.set(item.name.toLowerCase(), item);
			}
		}

		if (ovChildren) {
			for (const [childLower, child] of ovChildren.entries()) {
				const childRelLower = dirKey ? `${dirKey}/${childLower}` : childLower;
				if (this.deletedVirtualPaths.has(childRelLower)) continue;
				if (child.isDirectory) {
					if (!byLower.has(childLower)) {
						byLower.set(childLower, {
							name: child.name,
							path: child.path,
							isDirectory: true,
							size: 0,
							mtime: Date.now(),
						});
					}
					continue;
				}
				const ovFile = this.overlayFiles.get(childRelLower);
				if (ovFile && !byLower.has(childLower)) {
					byLower.set(childLower, {
						name: ovFile.name,
						path: ovFile.relPath,
						isDirectory: false,
						size: ovFile.size,
						mtime: ovFile.mtime,
						file: {
							name: ovFile.name,
							path: ovFile.relPath,
							size: ovFile.size,
							mtime: ovFile.mtime,
							sha256: ovFile.sha256 ?? '',
							arch: 'unknown',
							isDll: ovFile.name.toLowerCase().endsWith('.dll'),
						},
					});
				}
			}
		}

		return [...byLower.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	// a directory's entries with sizes and times in one call (the Win32 HLE direct VFS
	// path): catalog and overlay entries come from the in-memory index, and only names
	// that exist in the backing fs alone are stat'ed there, all at once
	async listDirWithStats(path: string): Promise<Array<{ name: string; isDirectory: boolean; size: number; mtimeMs: number }>> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		const out = new Map<string, { name: string; isDirectory: boolean; size: number; mtimeMs: number }>();
		if (relPath !== null) {
			// catalog mtimes are Unix seconds
			for (const e of this.listDirectoryWithMetadata(vfsPath)) {
				const mtimeMs = e.mtime > 0 && e.mtime < 1e11 ? e.mtime * 1000 : e.mtime;
				out.set(e.name.toLowerCase(), { name: e.name, isDirectory: e.isDirectory, size: e.size, mtimeMs });
			}
		}
		let backingNames: string[] = [];
		try {
			backingNames = await this.backingFs.readdir(vfsPath);
		} catch (err) {
			if (out.size === 0 && !(relPath !== null && this.metadataIndex.stat(relPath.toLowerCase())?.isDirectory)) throw err;
		}
		const dirKey = relPath?.toLowerCase() ?? null;
		const extra = backingNames.filter((name) => {
			const lower = name.toLowerCase();
			if (out.has(lower)) return false;
			return dirKey === null || !this.deletedVirtualPaths.has(dirKey ? `${dirKey}/${lower}` : lower);
		});
		const stats = await Promise.all(
			extra.map(async (name) => {
				try {
					const st = await this.backingFs.stat(vfsPath === '/' ? `/${name}` : `${vfsPath}/${name}`);
					return { name, isDirectory: st.isDirectory, size: st.size, mtimeMs: st.mtimeMs ?? 0 };
				} catch {
					return { name, isDirectory: false, size: 0, mtimeMs: 0 };
				}
			}),
		);
		for (const e of stats) out.set(e.name.toLowerCase(), e);
		return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	identify(path: string): CatalogSoftwareIdentity | null {
		const rel = this.toDriveCRelPath(path);
		if (rel !== null) {
			const rec = this.virtualFiles.get(rel.toLowerCase());
			if (rec) {
				return {
					osId: this.catalog?.osId ?? this.osId,
					osDisplayName: this.catalog?.displayName ?? this.osId,
					packageId: rec.packageId,
					packageName: rec.packageName,
					packageCategory: rec.packageCategory,
					path: rec.entry.path,
					entry: rec.entry,
					fileVersion: rec.entry.fileVersion,
					productVersion: rec.entry.productVersion,
					arch: rec.entry.arch,
					sha256: rec.entry.sha256,
				};
			}
		}
		if (this.catalog) {
			return identifyCatalogSoftwareInCatalog(this.catalog, path);
		}
		return null;
	}

	async exists(path: string): Promise<boolean> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath !== null) {
			const lower = relPath.toLowerCase();
			if (this.overlayFiles.has(lower) || this.overlayDirs.has(lower)) return true;
			if (this.deletedVirtualPaths.has(lower)) return false;
			if (this.metadataIndex.exists(lower)) return true;
		}
		return this.backingFs.exists(vfsPath);
	}

	async stat(path: string): Promise<NtFsStat> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath !== null) {
			const lower = relPath.toLowerCase();
			const ovFile = this.overlayFiles.get(lower);
			if (ovFile) {
				return {
					isFile: true,
					isDirectory: false,
					size: ovFile.size,
					mtimeMs: ovFile.mtime,
				};
			}
			if (this.deletedVirtualPaths.has(lower)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${vfsPath}'`), {
					code: 'ENOENT',
				});
			}
			if (await this.backingFs.exists(vfsPath)) {
				return this.backingFs.stat(vfsPath);
			}
			const metaStat = this.metadataIndex.stat(lower);
			if (metaStat) {
				return metaStat;
			}
			if (this.overlayDirs.has(lower)) {
				return {
					isFile: false,
					isDirectory: true,
					size: 0,
					mtimeMs: Date.now(),
				};
			}
		}
		return this.backingFs.stat(vfsPath);
	}

	async readdir(path: string): Promise<string[]> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath === null) {
			return this.backingFs.readdir(vfsPath);
		}

		const dirKey = relPath.toLowerCase();
		if (this.deletedVirtualPaths.has(dirKey)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${vfsPath}'`), {
				code: 'ENOENT',
			});
		}

		const indexNames = this.metadataIndex.readdir(dirKey);
		const ovChildren = this.overlayDirs.get(dirKey);
		const backingExists = await this.backingFs.exists(vfsPath);

		// Fast path: directory is in metadataIndex, no overlay or backing entries to merge.
		if (indexNames && !ovChildren && !backingExists && this.deletedVirtualPaths.size === 0) {
			return indexNames;
		}

		const merged = new Map<string, string>();
		if (backingExists) {
			const entries = await this.backingFs.readdir(vfsPath);
			for (const name of entries) {
				const childRelLower = dirKey ? `${dirKey}/${name.toLowerCase()}` : name.toLowerCase();
				if (this.deletedVirtualPaths.has(childRelLower)) continue;
				merged.set(name.toLowerCase(), name);
			}
		}

		if (indexNames) {
			for (const name of indexNames) {
				const lowerChild = name.toLowerCase();
				const childRelLower = dirKey ? `${dirKey}/${lowerChild}` : lowerChild;
				if (this.deletedVirtualPaths.has(childRelLower)) continue;
				if (!merged.has(lowerChild)) {
					merged.set(lowerChild, name);
				}
			}
		}

		if (ovChildren) {
			for (const [lowerChild, child] of ovChildren.entries()) {
				const childRelLower = dirKey ? `${dirKey}/${lowerChild}` : lowerChild;
				if (this.deletedVirtualPaths.has(childRelLower)) continue;
				if (!merged.has(lowerChild)) {
					merged.set(lowerChild, child.name);
				}
			}
		}

		if (indexNames || ovChildren || backingExists) {
			return [...merged.values()].sort((a, b) => a.localeCompare(b));
		}
		return this.backingFs.readdir(vfsPath);
	}

	async materializePackage(pkg: CatalogPackage): Promise<number> {
		if (!pkg.packUrl || this.materializedPackages.has(pkg.id)) return 0;
		const extracted = await extractCatalogPackageFiles(pkg, this.catalogOptions);
		// The files go to the backing fs a slice at a time with every write of the slice in
		// flight together: the OPFS guest fs commits writes that queue together under one lock
		// grant and one journal publish. Awaiting each file in turn paid a grant, a journal
		// publish and two exists() round trips per file, and a package holds hundreds. One
		// readdir per directory answers which files the overlay already holds.
		const parents = new Map<string, Promise<Set<string>>>();
		const presentIn = (parent: string): Promise<Set<string>> => {
			let names = parents.get(parent);
			if (!names) {
				names = (async () => {
					try {
						return new Set(await this.backingFs.readdir(parent));
					} catch {
						if (parent !== '/') await this.backingFs.mkdir(parent, { recursive: true });
						return new Set<string>();
					}
				})();
				parents.set(parent, names);
			}
			return names;
		};
		const writeOne = async ([relPath, bytes]: [string, Uint8Array]): Promise<number> => {
			const fullPath = normalizePosix(`${this.driveCRoot}/${relPath}`);
			if (this.deletedVirtualPaths.has(relPath.toLowerCase())) return 0;
			const parent = parentDirOf(fullPath);
			if ((await presentIn(parent)).has(fullPath.slice(fullPath.lastIndexOf('/') + 1))) return 0;
			await this.backingFs.writeFileBytes(fullPath, bytes);
			return 1;
		};
		const files = [...extracted.entries()];
		let written = 0;
		for (let i = 0; i < files.length; i += MATERIALIZE_WRITE_SLICE) {
			const counts = await Promise.all(files.slice(i, i + MATERIALIZE_WRITE_SLICE).map(writeOne));
			for (const n of counts) written += n;
		}
		this.materializedPackages.add(pkg.id);
		return written;
	}

	async readFileRange(path: string, offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) {
			throw new RangeError('negative read offset or length');
		}
		if (length === 0) return new Uint8Array(0);

		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath !== null) {
			const lower = relPath.toLowerCase();
			if (this.deletedVirtualPaths.has(lower) && !this.overlayFiles.has(lower)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, open '${vfsPath}'`), {
					code: 'ENOENT',
				});
			}

			// If already materialized or overwritten in backingFs, read from backingFs directly.
			if (this.overlayFiles.has(lower) || (await this.backingFs.exists(vfsPath))) {
				const bytes = await this.backingFs.readFileBytes(vfsPath);
				const start = Math.min(offset, bytes.byteLength);
				const end = Math.min(bytes.byteLength, offset + length);
				return bytes.slice(start, end);
			}

			// Fast path: serve PE header prefix directly from cached catalog metadata with zero network fetch.
			const headerBytes = this.metadataIndex.getPeHeaderBytes(lower);
			if (headerBytes && offset + length <= headerBytes.byteLength) {
				return headerBytes.slice(offset, offset + length);
			}
		}

		// Any read touching bytes past the cached header prefix lazily fetches the 100% byte-identical file.
		const fullBytes = await this.readFileBytes(vfsPath);
		const start = Math.min(offset, fullBytes.byteLength);
		const end = Math.min(fullBytes.byteLength, offset + length);
		return fullBytes.slice(start, end);
	}

	async readFileBytes(path: string): Promise<Uint8Array> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath !== null) {
			const lower = relPath.toLowerCase();
			if (this.deletedVirtualPaths.has(lower) && !this.overlayFiles.has(lower)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, open '${vfsPath}'`), {
					code: 'ENOENT',
				});
			}
		}

		// Real read-write VFS overlay always shadows the read-only catalog layer.
		if (await this.backingFs.exists(vfsPath)) {
			return this.backingFs.readFileBytes(vfsPath);
		}
		const vFile = this.getVirtualFile(vfsPath);
		if (!vFile) {
			return this.backingFs.readFileBytes(vfsPath);
		}

		// If this file belongs to a solid per-package .vpack.br archive, unpack the entire
		// package in one fetch so all sibling files hit VFS with zero extra network requests.
		const pkg = this.catalog?.packages.find((p) => p.id === vFile.packageId);
		if (pkg?.packUrl && !this.materializedPackages.has(pkg.id)) {
			await this.materializePackage(pkg);
			if (await this.backingFs.exists(vfsPath)) {
				return this.backingFs.readFileBytes(vfsPath);
			}
		}

		// Lazily fetch from either a cross-version program pack (programs/<app>.vpack.br)
		// or an individual content-addressed blob and materialize it into the VFS overlay.
		const bytes = await fetchCatalogBlob(vFile.entry, this.catalogOptions, this.osId);
		const parent = parentDirOf(normalizePosix(vfsPath));
		if (parent !== '/' && !(await this.backingFs.exists(parent))) {
			await this.backingFs.mkdir(parent, { recursive: true });
		}
		await this.backingFs.writeFileBytes(vfsPath, bytes);
		return bytes;
	}

	async readFile(path: string): Promise<string> {
		const { vfsPath } = this.resolveTargetPath(path);
		const bytes = await this.readFileBytes(vfsPath);
		return new TextDecoder().decode(bytes);
	}

	private async writeOverlayInternal(
		path: string,
		bytes: Uint8Array,
		source: 'overlay' | 'vm',
	): Promise<void> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		const parent = parentDirOf(normalizePosix(vfsPath));
		if (parent !== '/' && !(await this.backingFs.exists(parent))) {
			await this.backingFs.mkdir(parent, { recursive: true });
		}
		await this.backingFs.writeFileBytes(vfsPath, bytes);

		if (relPath) {
			const lower = relPath.toLowerCase();
			const now = Date.now();
			const digest = sha256Hex(bytes);
			const baseInfo = this.metadataIndex.getFileInfo(lower);
			this.registerOverlayFile(relPath, vfsPath, bytes.byteLength, now, digest);
			this.journalUpdatedAt = new Date(now).toISOString();
			this.journalEntries.set(lower, {
				op: 'write',
				path: relPath,
				vfsPath,
				size: bytes.byteLength,
				mtime: now,
				...(baseInfo?.sha256 ? { baseSha256: baseInfo.sha256 } : {}),
				sha256: digest,
				timestamp: this.journalUpdatedAt,
			});
			await this.persistOverlayJournal();
			this.emitChange({
				op: source === 'vm' ? 'vm-sync' : 'write',
				path: relPath,
				vfsPath,
				size: bytes.byteLength,
				mtime: now,
				source,
			});
		}
	}

	async writeFile(path: string, data: string | Uint8Array): Promise<void> {
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
		await this.writeOverlayInternal(path, bytes, 'overlay');
	}

	async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
		await this.writeOverlayInternal(path, new Uint8Array(data), 'overlay');
	}

	async patchFile(
		path: string,
		offset: number,
		patchBytes: Uint8Array,
	): Promise<OverlayJournalEntry> {
		if (offset < 0 || !Number.isFinite(offset)) {
			throw new RangeError(`Invalid patch offset: ${offset}`);
		}
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (!relPath) {
			throw new Error(`patchFile target must be inside drive_c: ${path}`);
		}
		const lower = relPath.toLowerCase();

		let baseBytes: Uint8Array;
		try {
			baseBytes = await this.readFileBytes(vfsPath);
		} catch {
			baseBytes = new Uint8Array(0);
		}

		const existingJournal = this.journalEntries.get(lower);
		const catalogEntry = this.metadataIndex.getFileInfo(lower);
		const baseSha256 =
			existingJournal?.baseSha256 ??
			catalogEntry?.sha256 ??
			sha256Hex(baseBytes);

		const nextLen = Math.max(baseBytes.byteLength, offset + patchBytes.byteLength);
		const patched = new Uint8Array(nextLen);
		patched.set(baseBytes, 0);
		patched.set(patchBytes, offset);

		const parent = parentDirOf(normalizePosix(vfsPath));
		if (parent !== '/' && !(await this.backingFs.exists(parent))) {
			await this.backingFs.mkdir(parent, { recursive: true });
		}
		await this.backingFs.writeFileBytes(vfsPath, patched);

		const now = Date.now();
		const patchedSha256 = sha256Hex(patched);
		const patchRecord: OverlayBytePatch = {
			offset,
			length: patchBytes.byteLength,
			dataBase64: encodeBytesBase64(patchBytes),
		};
		const patches = existingJournal?.op === 'patch' && existingJournal.patches
			? [...existingJournal.patches, patchRecord]
			: [patchRecord];

		this.registerOverlayFile(relPath, vfsPath, patched.byteLength, now, patchedSha256);
		this.journalUpdatedAt = new Date(now).toISOString();
		const entry: OverlayJournalEntry = {
			op: 'patch',
			path: relPath,
			vfsPath,
			baseSha256,
			patchedSha256,
			sha256: patchedSha256,
			patches,
			size: patched.byteLength,
			mtime: now,
			timestamp: this.journalUpdatedAt,
		};
		this.journalEntries.set(lower, entry);
		await this.persistOverlayJournal();
		this.emitChange({
			op: 'patch',
			path: relPath,
			vfsPath,
			size: patched.byteLength,
			mtime: now,
			source: 'overlay',
		});
		return entry;
	}

	async deleteFile(path: string): Promise<void> {
		await this.deleteOverlayInternal(path, false, 'overlay');
	}

	private async deleteOverlayInternal(
		path: string,
		recursive: boolean,
		source: 'overlay' | 'vm',
	): Promise<void> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath) {
			const lower = relPath.toLowerCase();
			const now = Date.now();
			const baseInfo = this.metadataIndex.getFileInfo(lower);
			this.deletedVirtualPaths.add(lower);
			this.unregisterOverlayFile(relPath);
			if (recursive) {
				const prefix = `${lower}/`;
				for (const key of this.metadataIndex.byPath.keys()) {
					if (key.startsWith(prefix)) this.deletedVirtualPaths.add(key);
				}
				for (const key of this.metadataIndex.dirChildren.keys()) {
					if (key.startsWith(prefix)) this.deletedVirtualPaths.add(key);
				}
				for (const key of [...this.overlayFiles.keys()]) {
					if (key.startsWith(prefix)) this.overlayFiles.delete(key);
				}
			}
			this.journalUpdatedAt = new Date(now).toISOString();
			this.journalEntries.set(lower, {
				op: 'delete',
				path: relPath,
				vfsPath,
				size: 0,
				mtime: now,
				...(baseInfo?.sha256 ? { baseSha256: baseInfo.sha256 } : {}),
				timestamp: this.journalUpdatedAt,
			});
			await this.persistOverlayJournal();
			this.emitChange({
				op: source === 'vm' ? 'vm-sync' : 'delete',
				path: relPath,
				vfsPath,
				source,
			});
		}
		if (await this.backingFs.exists(vfsPath)) {
			await this.backingFs.rm(vfsPath, { recursive });
		}
	}

	async revertFile(path: string): Promise<boolean> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (!relPath) return false;
		const lower = relPath.toLowerCase();
		const hadChange =
			this.journalEntries.has(lower) ||
			this.overlayFiles.has(lower) ||
			this.deletedVirtualPaths.has(lower) ||
			(await this.backingFs.exists(vfsPath));

		this.deletedVirtualPaths.delete(lower);
		this.unregisterOverlayFile(relPath);
		this.journalEntries.delete(lower);
		if (await this.backingFs.exists(vfsPath)) {
			await this.backingFs.rm(vfsPath, { recursive: false });
		}
		if (hadChange) {
			this.journalUpdatedAt = new Date().toISOString();
			await this.persistOverlayJournal();
			this.emitChange({
				op: 'revert',
				path: relPath,
				vfsPath,
				source: 'overlay',
			});
		}
		return hadChange;
	}

	async applyVmSyncWrite(relPath: string, bytes: Uint8Array): Promise<void> {
		const cleanRel = normalizeCatalogRelPath(relPath);
		if (!cleanRel) return;
		await this.writeOverlayInternal(`${this.driveCRoot}/${cleanRel}`, bytes, 'vm');
	}

	async applyVmSyncDelete(relPath: string): Promise<void> {
		const cleanRel = normalizeCatalogRelPath(relPath);
		if (!cleanRel) return;
		await this.deleteOverlayInternal(`${this.driveCRoot}/${cleanRel}`, false, 'vm');
	}

	async mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
		const { vfsPath, relPath } = this.resolveTargetPath(path);
		if (relPath) {
			this.deletedVirtualPaths.delete(relPath.toLowerCase());
			this.registerOverlayDir(relPath);
		}
		await this.backingFs.mkdir(vfsPath, opts);
	}

	async rm(path: string, opts?: { recursive?: boolean }): Promise<void> {
		await this.deleteOverlayInternal(path, Boolean(opts?.recursive), 'overlay');
	}

	async rename(from: string, to: string): Promise<void> {
		const fromRes = this.resolveTargetPath(from);
		const toRes = this.resolveTargetPath(to);
		if (!(await this.backingFs.exists(fromRes.vfsPath)) && this.getVirtualFile(fromRes.vfsPath)) {
			// Materialize virtual file before renaming inside overlay.
			await this.readFileBytes(fromRes.vfsPath);
		}
		const bytes = await this.backingFs.readFileBytes(fromRes.vfsPath).catch(() => null);
		await this.backingFs.rename(fromRes.vfsPath, toRes.vfsPath);
		if (fromRes.relPath) {
			await this.deleteOverlayInternal(fromRes.vfsPath, false, 'overlay');
		}
		if (toRes.relPath && bytes) {
			await this.writeOverlayInternal(toRes.vfsPath, bytes, 'overlay');
		}
	}
}

export class WindowsPrefixManager {
	private readonly catalogOptions: CatalogClientOptions;
	private readonly provisioned = new Map<string, ProvisionPrefixResult>();
	private readonly inFlight = new Map<string, Promise<ProvisionPrefixResult>>();
	private readonly memoryHives = new Map<string, Array<{ mountPoint: string; bytes: Uint8Array }>>();

	constructor(catalogOptions: CatalogClientOptions = {}) {
		this.catalogOptions = catalogOptions;
	}

	getPrefixPath(osId: CatalogOsId): string {
		return getPrefixPath(osId);
	}

	getProvisioned(osId: CatalogOsId): ProvisionPrefixResult | undefined {
		return this.provisioned.get(sanitizeOsId(osId));
	}

	// hive blobs loadPrefixHivesIntoRegistry mounted for a profile, so a Win32 session
	// in a worker (src/nt/x86hle/hleSessionWorker.ts) can mount the same registry
	getMemoryHives(osId: CatalogOsId): ReadonlyArray<{ mountPoint: string; bytes: Uint8Array }> {
		return this.memoryHives.get(sanitizeOsId(osId)) ?? [];
	}

	clearCache(): void {
		this.provisioned.clear();
		this.inFlight.clear();
		this.memoryHives.clear();
	}

	async provisionWindowsPrefix(
		osId: CatalogOsId,
		fs: NtFsLike,
		onProgress?: (progress: PrefixProvisionProgress) => void,
	): Promise<ProvisionPrefixResult> {
		const id = sanitizeOsId(osId);
		const existing = this.provisioned.get(id);
		if (existing) return existing;

		const running = this.inFlight.get(id);
		if (running) return running;

		const task = this.doProvision(id, fs, onProgress)
			.then((res) => {
				this.provisioned.set(id, res);
				this.inFlight.delete(id);
				return res;
			})
			.catch((err) => {
				this.inFlight.delete(id);
				throw err;
			});

		this.inFlight.set(id, task);
		return task;
	}

	private async doProvision(
		id: string,
		fs: NtFsLike,
		onProgress?: (progress: PrefixProvisionProgress) => void,
	): Promise<ProvisionPrefixResult> {
		const prefixPath = getPrefixPath(id);
		const registry = new NtRegistry(prefixPath);
		registry.setWindowsVersion(mapOsIdToRegistryVersionKey(id));

		onProgress?.({ stage: 'skeleton', detail: `Creating ${id} prefix skeleton`, completed: 0, total: 4 });
		const skeletonDirs = getBaseSkeletonDirectories(id);
		// the skeleton, the metadata read and the catalog fetches below do not depend
		// on each other, so they overlap instead of queueing one fs call at a time
		const skeletonReady = ensureDirs(fs, [prefixPath, ...skeletonDirs.map((relDir) => `${prefixPath}/${relDir}`)]);
		skeletonReady.catch(() => {});
		let directoryCount = skeletonDirs.length;

		// Preserve any existing prefix.json metadata (e.g., previously cached binaries or installed packages).
		const metaPath = `${prefixPath}/prefix.json`;
		const existingMetaRead = fs
			.readFile(metaPath)
			.then((text) => JSON.parse(text) as Partial<WindowsPrefixMetadata>)
			.catch(() => null);

		let catalog: OsCatalog | null = null;
		let fsTree: OsFsTree | null = null;
		let preloadedMetadataIndex: CatalogMetadataIndex | null = null;
		let offlineFallback = false;
		const localAwareOptions: CatalogClientOptions = {
			...this.catalogOptions,
			localRootFs: this.catalogOptions.localRootFs ?? fs,
		};

		const [loadedFromLocalBundle, fetchedCatalog] = await Promise.all([
			hasLocalOsCatalog(id, localAwareOptions),
			fetchOsCatalog(id, localAwareOptions).catch(() => null),
		]);
		catalog = fetchedCatalog;
		if (!catalog) offlineFallback = true;

		onProgress?.({ stage: 'fs-tree', detail: `Downloading ${id} filesystem tree`, completed: 1, total: 4 });
		let treeDirsReady: Promise<void> = Promise.resolve();
		try {
			const shouldFetchFsTree =
				!loadedFromLocalBundle ||
				Boolean(catalog?.fsTreeUrl) ||
				(await fs.exists(`/catalogs/${id}/fs-tree.json`)) ||
				(await fs.exists(`${SHARED_CATALOG_ROOT}/${id}/fs-tree.json`));
			if (shouldFetchFsTree) {
				fsTree = await fetchOsFsTree(id, localAwareOptions);
				const treeDirs: string[] = [];
				for (const relDir of fsTree.directories) {
					const safeRel = normalizeCatalogRelPath(relDir);
					if (!safeRel) continue;
					treeDirs.push(`${prefixPath}/drive_c/${safeRel}`);
				}
				directoryCount += treeDirs.length;
				// nothing below reads these directories back, so they finish in the background
				// and are awaited only before the prefix is handed out
				treeDirsReady = ensureDirs(fs, treeDirs).catch(() => {});
			}
		} catch {
			// fs-tree.json is optional when offline or not yet uploaded.
		}

		if (!catalog) {
			const cachedMetaPaths = [
				`${prefixPath}/${CATALOG_META_FILENAME}`,
				`${SHARED_CATALOG_ROOT}/${id}/${CATALOG_META_FILENAME}`,
			];
			for (const candidate of cachedMetaPaths) {
				if (!(await fs.exists(candidate))) continue;
				try {
					const raw = JSON.parse(await fs.readFile(candidate)) as SerializedCatalogMetadataIndex;
					preloadedMetadataIndex = CatalogMetadataIndex.fromJSON(raw);
					break;
				} catch {
					// Ignore corrupted local metadata bundle.
				}
			}
		}

		onProgress?.({ stage: 'hives', detail: `Loading ${id} registry hives`, completed: 2, total: 4 });
		const installedHives: InstalledHiveMetadata[] = [];
		const mountedHiveBlobs: Array<{ mountPoint: string; bytes: Uint8Array }> = [];

		if (catalog && catalog.hives.length > 0) {
			const hivesDir = `${prefixPath}/hives`;
			await skeletonReady;
			// read (or fetch and cache) every hive at once, then mount them in catalog order
			const loaded = await Promise.all(
				catalog.hives.map(async (hiveEntry) => {
					const safeHiveFile = hiveEntry.name.replace(/[^A-Za-z0-9._-]/g, '_');
					const vfsHivePath = `${hivesDir}/${safeHiveFile.endsWith('.hive') ? safeHiveFile : `${safeHiveFile}.hive`}`;
					let hiveBytes: Uint8Array | null = await fs.readFileBytes(vfsHivePath).catch(() => null);
					if (!hiveBytes || hiveBytes.byteLength === 0) {
						try {
							hiveBytes = await fetchOsHiveBytes(id, hiveEntry, this.catalogOptions);
							await fs.writeFileBytes(vfsHivePath, hiveBytes);
						} catch {
							hiveBytes = null;
						}
					}
					return { hiveEntry, vfsHivePath, hiveBytes };
				}),
			);
			for (const { hiveEntry, vfsHivePath, hiveBytes } of loaded) {
				const creg = hiveBytes !== null && isCregHive(hiveBytes);
				const mountPoint = creg ? `${CREG_MOUNT_PREFIX}${hiveEntry.name}` : hiveEntry.mountPoint || resolveStandardHiveMountPoint(hiveEntry.name);
				if (hiveBytes && (creg || isRegfHive(hiveBytes))) {
					try {
						const mountRes = mountAnyHiveLazy(registry, mountPoint, hiveBytes);
						mountedHiveBlobs.push({ mountPoint, bytes: hiveBytes });
						installedHives.push({
							name: hiveEntry.name,
							mountPoint: mountRes.mountPoint,
							vfsPath: vfsHivePath,
							keysMounted: mountRes.keysMounted,
							valuesMounted: mountRes.valuesMounted,
							byteLength: hiveBytes.byteLength,
						});
					} catch {
						// Ignore malformed hive files so prefix provisioning remains resilient.
					}
				}
			}
		}

		if (mountedHiveBlobs.length > 0) {
			this.memoryHives.set(id, mountedHiveBlobs);
		}

		// the era's own win.ini, system.ini and control.ini (catalog kind ini-config, shipped in
		// the registry pack on Windows 9x): GetPrivateProfileString reads them from the Windows
		// directory, and Windows 9x keeps its MCI devices, drivers and shell settings there
		if (catalog) {
			const iniFiles = (catalog.binaries as Array<CatalogPeEntry & { kind?: string }>).filter(
				(b) => b.kind === 'ini-config' && /^(windows|winnt\d*)\/[^/]+\.ini$/i.test(b.path ?? ''),
			);
			await Promise.all(
				iniFiles.map(async (b) => {
					const target = `${prefixPath}/drive_c/Windows/${b.name.toLowerCase()}`;
					if (await fs.exists(target)) return;
					try {
						await skeletonReady;
						await fs.writeFileBytes(target, await fetchOsHiveBytes(id, b as CatalogHiveEntry, this.catalogOptions));
					} catch {
						// a missing ini reads as empty, as on a machine that never wrote one
					}
				}),
			);
		}

		onProgress?.({ stage: 'packages', detail: `Composing ${id} catalog packages`, completed: 3, total: 4 });
		const existingMeta = await existingMetaRead;
		const installedPackages = new Set<string>(existingMeta?.installedPackages ?? []);
		if (catalog) {
			for (const pkg of catalog.packages) {
				if (pkg.defaultInstalled !== false || installedPackages.size === 0) {
					installedPackages.add(pkg.id);
				}
			}
		} else if (installedPackages.size === 0) {
			installedPackages.add('fs-layout');
			if (inferOsFamily(id) === 'winnt' || inferOsFamily(id) === 'win9x') {
				installedPackages.add('registry-hives');
			}
		}

		const metadata: WindowsPrefixMetadata = {
			schemaVersion: 1,
			osId: id,
			displayName: catalog?.displayName ?? id,
			family: catalog?.family ?? inferOsFamily(id),
			ntVersion: catalog?.ntVersion,
			buildNumber: catalog?.buildNumber,
			catalogVersion: catalog?.schemaVersion,
			prefixPath,
			installedPackages: [...installedPackages],
			installedHives,
			directoryCount,
			cachedBinaries: existingMeta?.cachedBinaries ?? {},
			provisionedAt: new Date().toISOString(),
			...(offlineFallback ? { offlineFallback: true } : {}),
		};

		const shadowFs = new CatalogShadowFs({
			osId: id,
			prefixPath,
			backingFs: fs,
			catalog,
			fsTree,
			installedPackages,
			catalogOptions: localAwareOptions,
			metadataIndex: preloadedMetadataIndex,
		});
		await skeletonReady;
		await Promise.all([
			registry.save(fs, true),
			fs.writeFile(metaPath, JSON.stringify(metadata, null, 2)),
			shadowFs.loadOverlayJournal(),
		]);

		// Persist compact catalog metadata index into the prefix and shared catalog store
		// so VMs and Explorer never have to re-fetch metadata over the network. A cache
		// for later sessions, so this one does not wait for it.
		const serializedMeta = JSON.stringify(shadowFs.getMetadataIndex().toJSON());
		void fs.writeFile(`${prefixPath}/${CATALOG_META_FILENAME}`, serializedMeta).catch(() => {});
		void (async () => {
			const sharedDir = `${SHARED_CATALOG_ROOT}/${id}`;
			await fs.mkdir(sharedDir, { recursive: true });
			await fs.writeFile(`${sharedDir}/${CATALOG_META_FILENAME}`, serializedMeta);
		})().catch(() => {
			// Shared rootfs catalog directory may be read-only in some environments.
		});
		await treeDirsReady;

		onProgress?.({ stage: 'done', detail: `${id} prefix ready`, completed: 4, total: 4 });
		return {
			osId: id,
			prefixPath,
			metadata,
			registry,
			shadowFs,
			catalog,
		};
	}

	async listInstalledPackages(osId: CatalogOsId, fs?: NtFsLike): Promise<CatalogPackage[]> {
		const id = sanitizeOsId(osId);
		const provisioned = this.provisioned.get(id);
		if (provisioned?.catalog) {
			const installedSet = new Set(provisioned.metadata.installedPackages);
			return provisioned.catalog.packages.filter((pkg) => installedSet.has(pkg.id));
		}

		let installedIds: Set<string> | null = null;
		if (fs) {
			const metaPath = `${getPrefixPath(id)}/prefix.json`;
			if (await fs.exists(metaPath)) {
				try {
					const meta = JSON.parse(await fs.readFile(metaPath)) as Partial<WindowsPrefixMetadata>;
					if (Array.isArray(meta.installedPackages)) {
						installedIds = new Set(meta.installedPackages);
					}
				} catch {
					// Fall back to catalog defaults.
				}
			}
		}

		try {
			const catalog = await fetchOsCatalog(id, this.catalogOptions);
			if (!installedIds) {
				return catalog.packages.filter((pkg) => pkg.defaultInstalled !== false);
			}
			return catalog.packages.filter((pkg) => installedIds!.has(pkg.id));
		} catch {
			return [];
		}
	}

	async installCatalogPackage(
		osId: CatalogOsId,
		pkgId: string,
		fs: NtFsLike,
	): Promise<CatalogPackage | null> {
		const id = sanitizeOsId(osId);
		const prov = await this.provisionWindowsPrefix(id, fs);
		const catalog = prov.catalog ?? (await fetchOsCatalog(id, this.catalogOptions).catch(() => null));
		if (!catalog) return null;

		const pkg = catalog.packages.find((p) => p.id.toLowerCase() === pkgId.toLowerCase());
		if (!pkg) return null;

		// Ensure parent directories for all files in the package exist in drive_c/.
		for (const file of pkg.files) {
			const norm = normalizeCatalogRelPath(file.path);
			const slash = norm.lastIndexOf('/');
			if (slash > 0) {
				await ensureDir(fs, `${prov.prefixPath}/drive_c/${norm.slice(0, slash)}`);
			}
		}

		if (!prov.metadata.installedPackages.includes(pkg.id)) {
			prov.metadata.installedPackages.push(pkg.id);
			await fs.writeFile(`${prov.prefixPath}/prefix.json`, JSON.stringify(prov.metadata, null, 2));
		}
		prov.shadowFs.updateCatalogState(catalog, null, prov.metadata.installedPackages);
		if (pkg.packUrl) {
			await prov.shadowFs.materializePackage(pkg).catch(() => {});
		}
		return pkg;
	}

	async identifyCatalogSoftware(osId: CatalogOsId, path: string): Promise<CatalogSoftwareIdentity | null> {
		const id = sanitizeOsId(osId);
		const prov = this.provisioned.get(id);
		if (prov) {
			const fromShadow = prov.shadowFs.identify(path);
			if (fromShadow) return fromShadow;
		}
		return identifyCatalogSoftware(id, path, this.catalogOptions);
	}

	async loadPrefixHivesIntoRegistry(
		osId: CatalogOsId,
		registry: NtRegistry,
		fs?: NtFsLike,
	): Promise<{ hivesLoaded: number; keysMounted: number; valuesMounted: number }> {
		const id = sanitizeOsId(osId);
		let hivesLoaded = 0;
		let keysMounted = 0;
		let valuesMounted = 0;

		const memHives = this.memoryHives.get(id);
		if (memHives && memHives.length > 0) {
			for (const h of memHives) {
				const res = mountAnyHiveLazy(registry, h.mountPoint, h.bytes);
				hivesLoaded++;
				keysMounted += res.keysMounted;
				valuesMounted += res.valuesMounted;
			}
			return { hivesLoaded, keysMounted, valuesMounted };
		}

		if (!fs) return { hivesLoaded, keysMounted, valuesMounted };
		const hivesDir = `${getPrefixPath(id)}/hives`;
		if (!(await fs.exists(hivesDir))) {
			return { hivesLoaded, keysMounted, valuesMounted };
		}

		const entries = await fs.readdir(hivesDir);
		const loadedBlobs: Array<{ mountPoint: string; bytes: Uint8Array }> = [];
		for (const name of entries) {
			if (!name.toLowerCase().endsWith('.hive') && !name.toLowerCase().endsWith('.dat')) continue;
			const fullPath = `${hivesDir}/${name}`;
			try {
				const bytes = await fs.readFileBytes(fullPath);
				const creg = isCregHive(bytes);
				if (!creg && !isRegfHive(bytes)) continue;
				// the account's NTUSER is HKCU; a default profile copy is only a template
				if (/^ntuser/i.test(name) && /default/i.test(name)) continue;
				const mountPoint = creg
					? `${CREG_MOUNT_PREFIX}${name.replace(/\.hive$/i, '')}`
					: /^ntuser/i.test(name) ? 'HKCU' : resolveStandardHiveMountPoint(name);
				const res = mountAnyHiveLazy(registry, mountPoint, bytes);
				loadedBlobs.push({ mountPoint, bytes });
				hivesLoaded++;
				keysMounted += res.keysMounted;
				valuesMounted += res.valuesMounted;
			} catch {
				// Skip unreadable or non-regf files.
			}
		}
		if (loadedBlobs.length > 0) {
			this.memoryHives.set(id, loadedBlobs);
		}
		return { hivesLoaded, keysMounted, valuesMounted };
	}

	async ensureCatalogBinary(
		osId: CatalogOsId,
		appName: string,
		fs: NtFsLike,
		options: ResolveCatalogAppOptions = {},
	): Promise<MaterializedCatalogBinary | null> {
		const id = sanitizeOsId(osId);
		const mergedOpts: ResolveCatalogAppOptions = { ...this.catalogOptions, ...options };
		// an app launch bundle (appBundles.ts) carries the binary and its catalog entry, so the
		// launch skips the release catalog.json and the whole cross-release program pack
		const bundled = await waitBundledCatalogBinary(id, appName, mergedOpts.preferArch);
		if (bundled) {
			const b = bundled.entry;
			const relPath = normalizeCatalogRelPath(b.path || `Windows/System32/${b.name}`);
			const vfsPath = `${getPrefixPath(id)}/drive_c/${relPath}`;
			const entry: CatalogPeEntry = { name: b.name, path: relPath, arch: b.arch as CatalogPeEntry['arch'], sha256: b.sha256, size: b.rawSize };
			const resolved: ResolvedCatalogApp = { requestedOsId: id, sourceOsId: b.sourceOsId, appName, entry, blobUrl: '', isFallback: b.sourceOsId !== id };
			const winPath = `C:\\${relPath.replace(/\//g, '\\')}`;
			// a copy already in the prefix wins, as below: it may carry the user's patches
			if (await fs.exists(vfsPath)) {
				const bytes = await fs.readFileBytes(vfsPath);
				if (bytes.byteLength >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
					return { bytes, vfsPath, winPath, resolved, fromCache: true };
				}
			}
			await ensureDir(fs, parentDirOf(vfsPath));
			await fs.writeFileBytes(vfsPath, bundled.bytes);
			return { bytes: bundled.bytes, vfsPath, winPath, resolved, fromCache: false };
		}
		// Speculatively warm the individual program .vpack.br (e.g. programs/explorer.vpack.br)
		// in parallel with catalog resolution so metadata + binary arrive in 1 HTTP/2 round-trip.
		const stem = appName
			.trim()
			.replace(/^.*[/\\]/, '')
			.replace(/\.(exe|com|dll|cpl|msc|scr)$/i, '')
			.toLowerCase();
		const baseUrl = (mergedOpts.baseUrl ?? 'https://pages.eli.gift/vibedos/catalogs').replace(/\/+$/, '');
		const speculativePackUrl =
			stem && /^[a-z0-9._-]+$/.test(stem) ? `${baseUrl}/programs/${stem}.vpack.br` : null;
		const speculativeWarm = speculativePackUrl
			? fetchCatalogPack(id, speculativePackUrl, mergedOpts).catch(() => null)
			: null;

		const fromCatalog = await resolveCatalogAppForOs(id, appName, mergedOpts);
		const fromImage = fromCatalog ? null : await resolveFromVmImage(id, appName, mergedOpts.preferArch ?? 'x86');
		const resolved = fromCatalog ?? fromImage?.resolved;
		if (!resolved) return null;
		if (speculativeWarm && resolved.entry.packUrl === speculativePackUrl) {
			await speculativeWarm;
		}

		const prefixPath = getPrefixPath(id);
		const relPath = normalizeCatalogRelPath(resolved.entry.path || `Windows/System32/${resolved.entry.name}`);
		const vfsPath = `${prefixPath}/drive_c/${relPath}`;
		const winPath = `C:\\${relPath.replace(/\//g, '\\')}`;

		if (await fs.exists(vfsPath)) {
			const bytes = await fs.readFileBytes(vfsPath);
			if (bytes.byteLength >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
				return { bytes, vfsPath, winPath, resolved, fromCache: true };
			}
		}

		let bytes: Uint8Array;
		try {
			bytes = fromImage ? fromImage.bytes : await fetchCatalogBlob(resolved.entry, mergedOpts, resolved.sourceOsId);
		} catch (err) {
			// the catalogs list every file of a release but serve bytes only for packaged
			// ones; the rest (atl.dll, mfc42.dll, usp10.dll, aero.msstyles) come from the
			// disk image of the same release's VM preset
			const vmId = ERA_VM_PRESETS[resolved.sourceOsId];
			const fromImage = vmId ? await readVmPresetFile(vmId, `/${normalizeCatalogRelPath(resolved.entry.path)}`) : null;
			if (!fromImage || fromImage.byteLength !== resolved.entry.size) throw err;
			bytes = fromImage;
		}
		const parent = parentDirOf(vfsPath);
		await ensureDir(fs, parent);
		await fs.writeFileBytes(vfsPath, bytes);

		const prov = this.provisioned.get(id);
		if (prov) {
			prov.metadata.cachedBinaries[resolved.entry.name.toLowerCase()] = {
				vfsPath,
				sha256: resolved.entry.sha256,
				sourceOsId: resolved.sourceOsId,
				arch: resolved.entry.arch,
				fileVersion: resolved.entry.fileVersion,
				packageId: resolved.packageId,
			};
			await fs.writeFile(`${prefixPath}/prefix.json`, JSON.stringify(prov.metadata, null, 2)).catch(() => {});
		}

		return { bytes, vfsPath, winPath, resolved, fromCache: false };
	}

	async syncPrefixOverlayToVm(
		osId: CatalogOsId,
		vmId: string,
		options: VmPrefixSyncOptions = {},
	): Promise<{ pushed: number; deleted: number }> {
		const id = sanitizeOsId(osId);
		const shadowFs = options.shadowFs ?? this.provisioned.get(id)?.shadowFs;
		const mount = options.mount ?? getMountedVmDisk(vmId);
		if (!shadowFs || !mount) {
			return { pushed: 0, deleted: 0 };
		}

		let pushed = 0;
		let deleted = 0;
		for (const entry of shadowFs.listModifiedFiles()) {
			const vmRelPath = `/${normalizeCatalogRelPath(entry.path)}`;
			if (entry.op === 'delete') {
				if (mount.rm) {
					await mount.rm(vmRelPath, false);
					deleted++;
				}
				continue;
			}
			if (mount.writeFile) {
				try {
					const bytes = await shadowFs.readFileBytes(entry.vfsPath);
					await mount.writeFile(vmRelPath, bytes);
					pushed++;
				} catch {
					// Skip files that disappeared between journal read and sync.
				}
			}
		}
		return { pushed, deleted };
	}

	attachVmPrefixSync(
		osId: CatalogOsId,
		vmId: string,
		options: VmPrefixSyncOptions = {},
	): VmPrefixSyncHandle {
		const id = sanitizeOsId(osId);
		const resolveShadow = (): CatalogShadowFs | undefined =>
			options.shadowFs ?? this.provisioned.get(id)?.shadowFs;
		const resolveMount = (): MountedVmDisk | undefined =>
			options.mount ?? getMountedVmDisk(vmId);

		let detached = false;
		const inFlightFromVm = new Set<string>();

		const syncOverlayToVm = async (): Promise<{ pushed: number; deleted: number }> => {
			if (detached) return { pushed: 0, deleted: 0 };
			return this.syncPrefixOverlayToVm(id, vmId, {
				mount: resolveMount(),
				shadowFs: resolveShadow(),
			});
		};

		const syncVmWriteToPrefix = async (
			relPath?: string,
		): Promise<{ synced: number; invalidated: number }> => {
			if (detached) return { synced: 0, invalidated: 0 };
			const shadowFs = resolveShadow();
			const mount = resolveMount();
			if (!shadowFs || !mount) return { synced: 0, invalidated: 0 };

			let synced = 0;
			let invalidated = 0;

			if (relPath && relPath !== '/') {
				const cleanRel = normalizeCatalogRelPath(relPath);
				if (!cleanRel) return { synced: 0, invalidated: 0 };
				const vmPath = `/${cleanRel}`;
				const lower = cleanRel.toLowerCase();
				inFlightFromVm.add(lower);
				try {
					if (await mount.exists(vmPath)) {
						const st = await mount.stat(vmPath);
						if (st.isFile) {
							const bytes = await mount.readFile(vmPath);
							await shadowFs.applyVmSyncWrite(cleanRel, bytes);
							synced++;
						}
					} else {
						await shadowFs.applyVmSyncDelete(cleanRel);
						invalidated++;
					}
				} finally {
					inFlightFromVm.delete(lower);
				}
				return { synced, invalidated };
			}

			// Whole-disk write notification: re-check modified overlay files against the live VM disk.
			for (const entry of shadowFs.listModifiedFiles()) {
				if (entry.op === 'delete') continue;
				const cleanRel = normalizeCatalogRelPath(entry.path);
				const vmPath = `/${cleanRel}`;
				const lower = cleanRel.toLowerCase();
				inFlightFromVm.add(lower);
				try {
					if (await mount.exists(vmPath)) {
						const st = await mount.stat(vmPath);
						if (st.isFile) {
							const bytes = await mount.readFile(vmPath);
							const digest = sha256Hex(bytes);
							const currentDigest = entry.patchedSha256 ?? entry.sha256;
							if (digest !== currentDigest) {
								await shadowFs.applyVmSyncWrite(cleanRel, bytes);
								synced++;
							}
						}
					} else {
						await shadowFs.applyVmSyncDelete(cleanRel);
						invalidated++;
					}
				} catch {
					// Ignore transient read errors while the guest is mid-write.
				} finally {
					inFlightFromVm.delete(lower);
				}
			}
			return { synced, invalidated };
		};

		const shadowFs = resolveShadow();
		const unsubShadow = shadowFs
			? shadowFs.onFileChange((event) => {
					if (detached || event.source === 'vm') return;
					const lower = event.path.toLowerCase();
					if (inFlightFromVm.has(lower)) return;
					const mount = resolveMount();
					if (!mount) return;
					const vmRelPath = `/${normalizeCatalogRelPath(event.path)}`;

					void (async () => {
						try {
							if (event.op === 'delete') {
								await mount.rm?.(vmRelPath, false);
								return;
							}
							if (event.op === 'revert') {
								const cleanExists = await shadowFs.exists(event.vfsPath);
								if (cleanExists && mount.writeFile) {
									const cleanBytes = await shadowFs.readFileBytes(event.vfsPath);
									await mount.writeFile(vmRelPath, cleanBytes);
								} else {
									await mount.rm?.(vmRelPath, false);
								}
								return;
							}
							if ((event.op === 'write' || event.op === 'patch') && mount.writeFile) {
								const bytes = await shadowFs.readFileBytes(event.vfsPath);
								await mount.writeFile(vmRelPath, bytes);
							}
						} catch {
							// Isolate async push errors to keep overlay operations resilient.
						}
					})();
				})
			: () => {};

		const unsubVm = onVmDiskWrite(vmId, (event: VmDiskWriteEvent) => {
			if (detached || event.source !== 'vm') return;
			void syncVmWriteToPrefix(event.relPath);
		});

		if (options.initialSync) {
			void syncOverlayToVm();
		}

		return {
			osId: id,
			vmId,
			syncOverlayToVm,
			syncVmWriteToPrefix,
			detach(): void {
				detached = true;
				unsubShadow();
				unsubVm();
			},
		};
	}
}

const PE_MACHINE: Partial<Record<string, number>> = { x86: 0x14c, x64: 0x8664 };

// A file the release's catalog does not list as fetchable, read from the disk image of
// its VM preset: the name in the system directories (SysWOW64 first for x86 on a 64-bit
// image, SYSTEM on 9x), or a path relative to C:\. PE images must match the wanted
// architecture.
async function resolveFromVmImage(
	osId: string,
	appName: string,
	preferArch: string,
): Promise<{ resolved: ResolvedCatalogApp; bytes: Uint8Array } | null> {
	if (!ERA_VM_PRESETS[osId]) return null;
	const clean = appName.trim().replace(/^[A-Za-z]:/, '').replace(/\\/g, '/').replace(/^\/+/, '');
	if (!clean) return null;
	const name = clean.slice(clean.lastIndexOf('/') + 1);
	const candidates = clean.includes('/')
		? [clean]
		: [
				...(preferArch === 'x86' ? [`Windows/SysWOW64/${name}`] : []),
				`Windows/System32/${name}`,
				`WINNT/system32/${name}`,
				`Windows/System/${name}`,
				`Windows/${name}`,
				`WINNT/${name}`,
			];
	// the Tiny 8.1/10/11 images keep most system DLLs Compact OS compressed, which this
	// reader cannot expand; their x86 redistributables (atl, mfc42, usp10, riched32)
	// come from the Windows 7 image instead
	const sources = WOF_COMPRESSED_ERAS.has(osId) && clean.includes('/') === false ? [osId, 'win7'] : [osId];
	for (const source of sources) {
		const found = await readFromVmImage(ERA_VM_PRESETS[source], name, candidates, preferArch);
		if (found) {
			const resolved: ResolvedCatalogApp = {
				requestedOsId: osId,
				sourceOsId: source,
				appName: name,
				entry: found.entry,
				blobUrl: '',
				isFallback: source !== osId,
			};
			return { resolved, bytes: found.bytes };
		}
	}
	return null;
}

const WOF_COMPRESSED_ERAS = new Set(['win81', 'win10', 'win11']);

async function readFromVmImage(
	vmId: string,
	name: string,
	candidates: string[],
	preferArch: string,
): Promise<{ entry: CatalogPeEntry; bytes: Uint8Array } | null> {
	for (const rel of candidates) {
		const bytes = await readVmPresetFile(vmId, `/${rel}`);
		if (!bytes || bytes.byteLength < 64) continue;
		let arch = 'data';
		const isPe = bytes[0] === 0x4d && bytes[1] === 0x5a;
		// a Compact OS (WOF) file on the Tiny10/11 images reads back as its stub, not the image
		if (!isPe && /\.(dll|exe|cpl|ocx|drv|sys|msstyles|mui)$/i.test(name)) continue;
		if (isPe) {
			const pe = bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24);
			const machine = pe > 0 && pe + 6 <= bytes.byteLength ? bytes[pe + 4] | (bytes[pe + 5] << 8) : 0;
			arch = machine === 0x14c ? 'x86' : machine === 0x8664 ? 'x64' : 'unknown';
			if (PE_MACHINE[preferArch] !== undefined && arch !== preferArch) continue;
		}
		const entry: CatalogPeEntry = { name, path: rel, arch: arch as CatalogPeEntry['arch'], sha256: '', size: bytes.byteLength };
		return { entry, bytes };
	}
	return null;
}

// the VM preset (src/dom/vibebox/model.ts) whose disk image holds each catalog release
const ERA_VM_PRESETS: Record<string, string> = {
	win95: 'vibedos-win95',
	win98: 'vibedos-win98',
	winme: 'vibedos-winme',
	winnt4: 'vibedos-winnt4',
	win2k: 'vibedos-win2k',
	winxp: 'vibedos-winxp',
	win7: 'vibedos-tiny7',
	win81: 'vibedos-tiny81',
	win10: 'vibedos-tiny10',
	win11: 'vibedos-tiny11',
};

const defaultPrefixManager = new WindowsPrefixManager();

export function getDefaultPrefixManager(): WindowsPrefixManager {
	return defaultPrefixManager;
}

export function provisionWindowsPrefix(
	osId: CatalogOsId,
	fs: NtFsLike,
	onProgress?: (progress: PrefixProvisionProgress) => void,
): Promise<ProvisionPrefixResult> {
	return defaultPrefixManager.provisionWindowsPrefix(osId, fs, onProgress);
}

export function listInstalledPackages(osId: CatalogOsId, fs?: NtFsLike): Promise<CatalogPackage[]> {
	return defaultPrefixManager.listInstalledPackages(osId, fs);
}

export function installCatalogPackage(
	osId: CatalogOsId,
	pkgId: string,
	fs: NtFsLike,
): Promise<CatalogPackage | null> {
	return defaultPrefixManager.installCatalogPackage(osId, pkgId, fs);
}

export function loadPrefixHivesIntoRegistry(
	osId: CatalogOsId,
	registry: NtRegistry,
	fs?: NtFsLike,
): Promise<{ hivesLoaded: number; keysMounted: number; valuesMounted: number }> {
	return defaultPrefixManager.loadPrefixHivesIntoRegistry(osId, registry, fs);
}

export function ensureCatalogBinary(
	osId: CatalogOsId,
	appName: string,
	fs: NtFsLike,
	options?: ResolveCatalogAppOptions,
): Promise<MaterializedCatalogBinary | null> {
	return defaultPrefixManager.ensureCatalogBinary(osId, appName, fs, options);
}

export function syncPrefixOverlayToVm(
	osId: CatalogOsId,
	vmId: string,
	options?: VmPrefixSyncOptions,
): Promise<{ pushed: number; deleted: number }> {
	return defaultPrefixManager.syncPrefixOverlayToVm(osId, vmId, options);
}

export function attachVmPrefixSync(
	osId: CatalogOsId,
	vmId: string,
	options?: VmPrefixSyncOptions,
): VmPrefixSyncHandle {
	return defaultPrefixManager.attachVmPrefixSync(osId, vmId, options);
}
