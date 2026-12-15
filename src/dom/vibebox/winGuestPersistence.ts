// IndexedDB/localStorage/memory persistence for native Windows guest files and preferences,
// with per-edition quota hygiene, versioned schema migrations, instant boot hydration,
// and safe host navigator.clipboard text sync for guest Ctrl+C and Ctrl+V.

export type WinGuestEditionId = string | number;

export type WinGuestStorageBackend = 'indexeddb' | 'localstorage' | 'memory';

export type WinGuestWallpaperStyle = 'fill' | 'fit' | 'stretch' | 'tile' | 'center';

export interface WinGuestIconPosition {
	x: number;
	y: number;
}

export interface WinGuestPrefs {
	wallpaperPreset?: number | string | null;
	wallpaperUrl?: string | null;
	wallpaperStyle?: WinGuestWallpaperStyle;
	theme?: string | null;
	accentColor?: string | null;
	darkMode?: boolean;
	iconRenames?: Record<string, string>;
	iconPositions?: Record<string, WinGuestIconPosition>;
	desktopId?: string;
	username?: string;
	displayName?: string;
	updatedAt?: number;
	[key: string]: unknown;
}

export interface WinGuestQuotaPolicy {
	maxEditionBytes?: number;
	maxFileBytes?: number;
	maxEditionFiles?: number;
	maxLocalStorageFileBytes?: number;
	maxPrefsBytes?: number;
	quotaHeadroomRatio?: number;
}

export interface WinGuestStorageOptions {
	dbName?: string;
	storagePrefix?: string;
	quota?: WinGuestQuotaPolicy;
	enableBootCache?: boolean;
}

export interface WinGuestEditionUsage {
	edition: string;
	backend: WinGuestStorageBackend;
	schemaVersion: number;
	fileCount: number;
	totalBytes: number;
	maxEditionBytes: number;
	maxEditionFiles: number;
	quotaRatio: number;
	hydrated: boolean;
}

export interface WinGuestPruneResult {
	edition: string;
	evictedPaths: string[];
	freedBytes: number;
	remainingFiles: number;
	remainingBytes: number;
}

export interface WinGuestHydrateOptions {
	force?: boolean;
	timeoutMs?: number;
	preloadPaths?: string[];
}

export interface WinGuestBootSnapshot {
	edition: string;
	backend: WinGuestStorageBackend;
	schemaVersion: number;
	prefs: WinGuestPrefs;
	files: Record<string, Uint8Array>;
	filePaths: string[];
	totalBytes: number;
	hydratedAt: number;
	durationMs: number;
	fromCache: boolean;
	timedOut: boolean;
}

interface StoredFileRecord {
	key: string;
	edition: string;
	path: string;
	bytes: Uint8Array;
	size: number;
	updatedAt: number;
	lastAccessedAt: number;
	schemaVersion: number;
}

interface StoredPrefsRecord {
	edition: string;
	prefs: WinGuestPrefs;
	updatedAt: number;
	schemaVersion: number;
}

interface StoredEditionMetaRecord {
	edition: string;
	schemaVersion: number;
	totalBytes: number;
	fileCount: number;
	updatedAt: number;
}

interface LocalStorageFilePayload {
	v?: number;
	path: string;
	data: string;
	size?: number;
	updatedAt: number;
	lastAccessedAt?: number;
}

interface LocalStoragePrefsEnvelope {
	__vibeboxSchema: number;
	edition: string;
	updatedAt: number;
	prefs: WinGuestPrefs;
}

interface EditionHydrationCache {
	edition: string;
	prefs: WinGuestPrefs | null;
	prefsLoaded: boolean;
	files: Map<string, StoredFileRecord>;
	fullyHydrated: boolean;
	hydratedAt: number;
	backend: WinGuestStorageBackend;
}

export const WIN_GUEST_SCHEMA_VERSION = 2;
export const WIN_GUEST_DEFAULT_MAX_EDITION_BYTES = 16 * 1024 * 1024;
export const WIN_GUEST_DEFAULT_MAX_FILE_BYTES = 4 * 1024 * 1024;
export const WIN_GUEST_DEFAULT_MAX_EDITION_FILES = 256;
export const WIN_GUEST_DEFAULT_MAX_LS_FILE_BYTES = 128 * 1024;
export const WIN_GUEST_DEFAULT_MAX_PREFS_BYTES = 256 * 1024;

const DEFAULT_DB_NAME = 'vibebox-win-guest-persistence';
const DEFAULT_STORAGE_PREFIX = 'vibebox:winguest:v1';
const DB_VERSION = WIN_GUEST_SCHEMA_VERSION;
const FILES_STORE = 'files';
const PREFS_STORE = 'prefs';
const META_STORE = 'meta';
const EDITION_INDEX = 'byEdition';
const EDITION_ACCESSED_INDEX = 'byEditionAccessed';
const BASE64_CHUNK_SIZE = 0x8000;
const MAX_GUEST_PATH_LENGTH = 512;
const BOOT_MIRROR_MAX_BYTES = 16 * 1024;
const DEFAULT_QUOTA_HEADROOM_RATIO = 0.85;
const STORAGE_ESTIMATE_TTL_MS = 5000;

const VALID_WALLPAPER_STYLES = new Set<WinGuestWallpaperStyle>([
	'fill',
	'fit',
	'stretch',
	'tile',
	'center',
]);

function nowMs(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

function clampPositiveInt(value: number | undefined, fallback: number, min = 1): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.max(min, Math.floor(value));
}

function clampRatio(value: number | undefined, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.min(0.98, Math.max(0.1, value));
}

function resolveQuotaPolicy(policy?: WinGuestQuotaPolicy): Required<WinGuestQuotaPolicy> {
	const maxEditionBytes = clampPositiveInt(policy?.maxEditionBytes, WIN_GUEST_DEFAULT_MAX_EDITION_BYTES, 1024);
	const rawMaxFile = clampPositiveInt(policy?.maxFileBytes, WIN_GUEST_DEFAULT_MAX_FILE_BYTES, 256);
	return {
		maxEditionBytes,
		maxFileBytes: Math.min(rawMaxFile, maxEditionBytes),
		maxEditionFiles: clampPositiveInt(policy?.maxEditionFiles, WIN_GUEST_DEFAULT_MAX_EDITION_FILES, 1),
		maxLocalStorageFileBytes: clampPositiveInt(
			policy?.maxLocalStorageFileBytes,
			WIN_GUEST_DEFAULT_MAX_LS_FILE_BYTES,
			256
		),
		maxPrefsBytes: clampPositiveInt(policy?.maxPrefsBytes, WIN_GUEST_DEFAULT_MAX_PREFS_BYTES, 1024),
		quotaHeadroomRatio: clampRatio(policy?.quotaHeadroomRatio, DEFAULT_QUOTA_HEADROOM_RATIO),
	};
}

function normalizeEditionId(editionId: WinGuestEditionId): string {
	const raw = String(editionId).trim().toLowerCase();
	if (!raw) return 'default';
	const cleaned = raw.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
	return cleaned || 'default';
}

function normalizeGuestPath(path: string): string {
	const cleaned = path.trim().replace(/[\u0000-\u001f\u007f]/g, '').replace(/\\/g, '/');
	if (!cleaned) return '';
	const parts: string[] = [];
	for (const segment of cleaned.split('/')) {
		if (!segment || segment === '.') continue;
		if (segment === '..') {
			parts.pop();
			continue;
		}
		parts.push(segment);
	}
	const joined = parts.join('/');
	if (!joined || joined.length > MAX_GUEST_PATH_LENGTH) return '';
	return joined;
}

function makeFileKey(edition: string, normalizedPath: string): string {
	return `${edition}::${normalizedPath}`;
}

function cloneBytes(bytes: Uint8Array): Uint8Array {
	const out = new Uint8Array(bytes.byteLength);
	out.set(bytes);
	return out;
}

function toUint8Array(input: Uint8Array | ArrayBuffer | string): Uint8Array {
	if (input instanceof Uint8Array) {
		return cloneBytes(input);
	}
	if (input instanceof ArrayBuffer) {
		return cloneBytes(new Uint8Array(input));
	}
	return new TextEncoder().encode(input);
}

function coerceStoredBytes(value: unknown): Uint8Array | null {
	if (value instanceof Uint8Array) {
		return cloneBytes(value);
	}
	if (value instanceof ArrayBuffer) {
		return cloneBytes(new Uint8Array(value));
	}
	if (ArrayBuffer.isView(value)) {
		return cloneBytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
	}
	return null;
}

function clonePrefs(prefs: WinGuestPrefs): WinGuestPrefs {
	try {
		return JSON.parse(JSON.stringify(prefs)) as WinGuestPrefs;
	} catch {
		return { ...prefs };
	}
}

function sanitizePrefs(raw: unknown): WinGuestPrefs {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return {};
	}
	const source = clonePrefs(raw as WinGuestPrefs);
	const out: WinGuestPrefs = {};

	for (const [key, value] of Object.entries(source)) {
		if (value === undefined) continue;
		if (key === 'wallpaperStyle') {
			if (typeof value === 'string' && VALID_WALLPAPER_STYLES.has(value as WinGuestWallpaperStyle)) {
				out.wallpaperStyle = value as WinGuestWallpaperStyle;
			}
			continue;
		}
		if (key === 'iconPositions') {
			if (value && typeof value === 'object' && !Array.isArray(value)) {
				const positions: Record<string, WinGuestIconPosition> = {};
				for (const [iconKey, pos] of Object.entries(value as Record<string, unknown>)) {
					if (!pos || typeof pos !== 'object') continue;
					const candidate = pos as Partial<WinGuestIconPosition>;
					if (
						typeof candidate.x === 'number' &&
						Number.isFinite(candidate.x) &&
						typeof candidate.y === 'number' &&
						Number.isFinite(candidate.y)
					) {
						positions[iconKey] = { x: candidate.x, y: candidate.y };
					}
				}
				out.iconPositions = positions;
			}
			continue;
		}
		if (key === 'iconRenames') {
			if (value && typeof value === 'object' && !Array.isArray(value)) {
				const renames: Record<string, string> = {};
				for (const [iconKey, label] of Object.entries(value as Record<string, unknown>)) {
					if (typeof label === 'string') {
						renames[iconKey] = label;
					}
				}
				out.iconRenames = renames;
			}
			continue;
		}
		if (key === 'updatedAt') {
			if (typeof value === 'number' && Number.isFinite(value)) {
				out.updatedAt = value;
			}
			continue;
		}
		if (key === 'darkMode') {
			if (typeof value === 'boolean') {
				out.darkMode = value;
			}
			continue;
		}
		out[key] = value;
	}

	return out;
}

function normalizeStoredFileRecord(raw: unknown, fallbackEdition?: string): StoredFileRecord | null {
	if (!raw || typeof raw !== 'object') return null;
	const candidate = raw as Partial<StoredFileRecord>;
	const edition = normalizeEditionId(candidate.edition ?? fallbackEdition ?? 'default');
	const path = typeof candidate.path === 'string' ? normalizeGuestPath(candidate.path) : '';
	if (!path) return null;
	const bytes = coerceStoredBytes(candidate.bytes);
	if (!bytes) return null;
	const updatedAt =
		typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
			? candidate.updatedAt
			: Date.now();
	const lastAccessedAt =
		typeof candidate.lastAccessedAt === 'number' && Number.isFinite(candidate.lastAccessedAt)
			? candidate.lastAccessedAt
			: updatedAt;
	return {
		key: typeof candidate.key === 'string' && candidate.key ? candidate.key : makeFileKey(edition, path),
		edition,
		path,
		bytes,
		size: bytes.byteLength,
		updatedAt,
		lastAccessedAt,
		schemaVersion:
			typeof candidate.schemaVersion === 'number' && Number.isFinite(candidate.schemaVersion)
				? candidate.schemaVersion
				: WIN_GUEST_SCHEMA_VERSION,
	};
}

function parsePrefsEnvelope(rawText: string): { prefs: WinGuestPrefs; updatedAt: number; version: number } | null {
	const parsed = JSON.parse(rawText) as unknown;
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return null;
	}
	const maybeEnv = parsed as Partial<LocalStoragePrefsEnvelope>;
	if (
		typeof maybeEnv.__vibeboxSchema === 'number' &&
		maybeEnv.prefs &&
		typeof maybeEnv.prefs === 'object' &&
		!Array.isArray(maybeEnv.prefs)
	) {
		const prefs = sanitizePrefs(maybeEnv.prefs);
		const updatedAt =
			typeof maybeEnv.updatedAt === 'number' && Number.isFinite(maybeEnv.updatedAt)
				? maybeEnv.updatedAt
				: (prefs.updatedAt ?? 0);
		return { prefs, updatedAt, version: maybeEnv.__vibeboxSchema };
	}
	const prefs = sanitizePrefs(parsed);
	return { prefs, updatedAt: prefs.updatedAt ?? 0, version: 1 };
}

function utf8ByteLength(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

function encodeBase64(bytes: Uint8Array): string {
	if (typeof btoa !== 'function') {
		let hex = '';
		for (let i = 0; i < bytes.length; i++) {
			hex += bytes[i].toString(16).padStart(2, '0');
		}
		return `hex:${hex}`;
	}
	let binary = '';
	for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
		const chunk = bytes.subarray(i, Math.min(i + BASE64_CHUNK_SIZE, bytes.length));
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

function decodeBase64(encoded: string): Uint8Array {
	if (encoded.startsWith('hex:')) {
		const hex = encoded.slice(4);
		const out = new Uint8Array(Math.floor(hex.length / 2));
		for (let i = 0; i < out.length; i++) {
			out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
		}
		return out;
	}
	if (typeof atob !== 'function') {
		return new Uint8Array(0);
	}
	const binary = atob(encoded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

function isQuotaError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const candidate = err as { name?: string; code?: number; message?: string };
	if (
		candidate.name === 'QuotaExceededError' ||
		candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
		candidate.code === 22 ||
		candidate.code === 1014
	) {
		return true;
	}
	if (typeof candidate.message === 'string' && /quota/i.test(candidate.message)) {
		return true;
	}
	return false;
}

function isTransientIdbError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const name = (err as { name?: string }).name;
	return name === 'InvalidStateError' || name === 'TransactionInactiveError' || name === 'AbortError';
}

function probeLocalStorage(): Storage | null {
	try {
		if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
			return null;
		}
		const storage = globalThis.localStorage;
		if (!storage) return null;
		const probeKey = '__vibebox_winguest_probe__';
		storage.setItem(probeKey, '1');
		storage.removeItem(probeKey);
		return storage;
	} catch {
		return null;
	}
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
	});
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
		tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
	});
}

function sortRecordsOldestFirst(records: StoredFileRecord[]): StoredFileRecord[] {
	return records.slice().sort((a, b) => {
		const accessDiff = (a.lastAccessedAt || a.updatedAt) - (b.lastAccessedAt || b.updatedAt);
		if (accessDiff !== 0) return accessDiff;
		const updateDiff = a.updatedAt - b.updatedAt;
		if (updateDiff !== 0) return updateDiff;
		return a.path.localeCompare(b.path);
	});
}

export class WinGuestStorage {
	private readonly dbName: string;
	private readonly storagePrefix: string;
	private readonly quota: Required<WinGuestQuotaPolicy>;
	private readonly enableBootCache: boolean;
	private dbPromise: Promise<IDBDatabase | null> | null = null;
	private idbDisabled = false;
	private localStorageDisabled = false;
	private activeBackend: WinGuestStorageBackend = 'memory';
	private readonly memoryFiles = new Map<string, StoredFileRecord>();
	private readonly memoryPrefs = new Map<string, WinGuestPrefs>();
	private readonly editionCaches = new Map<string, EditionHydrationCache>();
	private readonly inflightHydrations = new Map<string, Promise<WinGuestBootSnapshot>>();
	private storageEstimateCache: { headroomBytes: number; fetchedAt: number } | null = null;

	constructor(options: WinGuestStorageOptions = {}) {
		this.dbName = options.dbName ?? DEFAULT_DB_NAME;
		this.storagePrefix = options.storagePrefix ?? DEFAULT_STORAGE_PREFIX;
		this.quota = resolveQuotaPolicy(options.quota);
		this.enableBootCache = options.enableBootCache ?? true;
	}

	getBackend(): WinGuestStorageBackend {
		return this.activeBackend;
	}

	getSchemaVersion(): number {
		return WIN_GUEST_SCHEMA_VERSION;
	}

	getQuotaPolicy(): Required<WinGuestQuotaPolicy> {
		return { ...this.quota };
	}

	// Synchronous boot-time prefs lookup from hot cache or localStorage boot mirror.
	peekBootPrefs(editionId: WinGuestEditionId): WinGuestPrefs | null {
		const edition = normalizeEditionId(editionId);

		const cache = this.editionCaches.get(edition);
		if (cache && cache.prefsLoaded && cache.prefs) {
			return clonePrefs(cache.prefs);
		}

		const memPrefs = this.memoryPrefs.get(edition);
		if (memPrefs) {
			return clonePrefs(memPrefs);
		}

		const storage = this.getLocalStorage();
		if (!storage) return null;

		const keysToTry = [this.lsBootPrefsKey(edition), this.lsPrefsKey(edition)];
		for (const key of keysToTry) {
			try {
				const raw = storage.getItem(key);
				if (raw == null) continue;
				const parsed = parsePrefsEnvelope(raw);
				if (parsed) {
					return clonePrefs(parsed.prefs);
				}
			} catch {
				// Remove corrupted mirror entry so future boots do not keep failing on it.
				try {
					storage.removeItem(key);
				} catch {
					// Ignore storage cleanup errors.
				}
			}
		}

		return null;
	}

	invalidateEditionCache(editionId?: WinGuestEditionId): void {
		if (editionId === undefined) {
			this.editionCaches.clear();
			this.inflightHydrations.clear();
			return;
		}
		const edition = normalizeEditionId(editionId);
		this.editionCaches.delete(edition);
		this.inflightHydrations.delete(edition);
	}

	async hydrateEdition(
		editionId: WinGuestEditionId,
		options: WinGuestHydrateOptions = {}
	): Promise<WinGuestBootSnapshot> {
		const edition = normalizeEditionId(editionId);
		const startedAt = nowMs();

		if (!options.force && this.enableBootCache) {
			const existing = this.editionCaches.get(edition);
			if (existing && existing.fullyHydrated) {
				return this.buildBootSnapshot(existing, startedAt, true, false, options.preloadPaths);
			}
		}

		const inflight = this.inflightHydrations.get(edition);
		if (inflight && !options.force) {
			return inflight;
		}

		const workPromise = this.performEditionHydration(edition, startedAt, options.preloadPaths);
		this.inflightHydrations.set(edition, workPromise);
		workPromise.finally(() => {
			if (this.inflightHydrations.get(edition) === workPromise) {
				this.inflightHydrations.delete(edition);
			}
		});

		const timeoutMs =
			typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
				? options.timeoutMs
				: 0;

		if (timeoutMs <= 0) {
			return workPromise;
		}

		let timer: ReturnType<typeof setTimeout> | null = null;
		const timeoutPromise = new Promise<WinGuestBootSnapshot>((resolve) => {
			timer = setTimeout(() => {
				timer = null;
				resolve(this.buildFallbackBootSnapshot(edition, startedAt, true, options.preloadPaths));
			}, timeoutMs);
		});

		try {
			return await Promise.race([workPromise, timeoutPromise]);
		} finally {
			if (timer !== null) {
				clearTimeout(timer);
			}
		}
	}

	async getEditionUsage(editionId: WinGuestEditionId): Promise<WinGuestEditionUsage> {
		const edition = normalizeEditionId(editionId);
		const cache = this.editionCaches.get(edition);

		if (this.enableBootCache && cache && cache.fullyHydrated) {
			let totalBytes = 0;
			for (const rec of cache.files.values()) {
				totalBytes += rec.size;
			}
			return {
				edition,
				backend: cache.backend,
				schemaVersion: WIN_GUEST_SCHEMA_VERSION,
				fileCount: cache.files.size,
				totalBytes,
				maxEditionBytes: this.quota.maxEditionBytes,
				maxEditionFiles: this.quota.maxEditionFiles,
				quotaRatio: this.quota.maxEditionBytes > 0 ? totalBytes / this.quota.maxEditionBytes : 0,
				hydrated: true,
			};
		}

		const db = await this.openDb();
		if (db) {
			try {
				const records = await this.readIdbEditionFiles(db, edition);
				this.activeBackend = 'indexeddb';
				let totalBytes = 0;
				for (const rec of records) {
					totalBytes += rec.size;
				}
				return {
					edition,
					backend: 'indexeddb',
					schemaVersion: WIN_GUEST_SCHEMA_VERSION,
					fileCount: records.length,
					totalBytes,
					maxEditionBytes: this.quota.maxEditionBytes,
					maxEditionFiles: this.quota.maxEditionFiles,
					quotaRatio: this.quota.maxEditionBytes > 0 ? totalBytes / this.quota.maxEditionBytes : 0,
					hydrated: Boolean(cache?.fullyHydrated),
				};
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const fallbackRecords = this.collectFallbackEditionFiles(edition);
		let totalBytes = 0;
		for (const rec of fallbackRecords.values()) {
			totalBytes += rec.size;
		}
		return {
			edition,
			backend: this.activeBackend,
			schemaVersion: WIN_GUEST_SCHEMA_VERSION,
			fileCount: fallbackRecords.size,
			totalBytes,
			maxEditionBytes: this.quota.maxEditionBytes,
			maxEditionFiles: this.quota.maxEditionFiles,
			quotaRatio: this.quota.maxEditionBytes > 0 ? totalBytes / this.quota.maxEditionBytes : 0,
			hydrated: Boolean(cache?.fullyHydrated),
		};
	}

	async pruneEdition(editionId: WinGuestEditionId, targetBytes?: number): Promise<WinGuestPruneResult> {
		const edition = normalizeEditionId(editionId);
		const budget = clampPositiveInt(targetBytes, this.quota.maxEditionBytes, 0);

		const db = await this.openDb();
		if (db) {
			try {
				const result = await this.evictIdbEditionToBudget(
					db,
					edition,
					budget,
					this.quota.maxEditionFiles,
					null
				);
				this.activeBackend = 'indexeddb';
				return result;
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const evictedPaths: string[] = [];
		let freedBytes = 0;
		const storage = this.getLocalStorage();
		if (storage) {
			const lsResult = this.evictLocalStorageEdition(storage, edition, budget, this.quota.maxEditionFiles, null);
			evictedPaths.push(...lsResult.evictedPaths);
			freedBytes += lsResult.freedBytes;
		}
		const memResult = this.evictMemoryEdition(edition, budget, this.quota.maxEditionFiles, null);
		evictedPaths.push(...memResult.evictedPaths);
		freedBytes += memResult.freedBytes;

		const remaining = this.collectFallbackEditionFiles(edition);
		let remainingBytes = 0;
		for (const rec of remaining.values()) {
			remainingBytes += rec.size;
		}

		return {
			edition,
			evictedPaths,
			freedBytes,
			remainingFiles: remaining.size,
			remainingBytes,
		};
	}

	async clearEdition(editionId: WinGuestEditionId): Promise<void> {
		const edition = normalizeEditionId(editionId);

		for (const [key, rec] of Array.from(this.memoryFiles.entries())) {
			if (rec.edition === edition) {
				this.memoryFiles.delete(key);
			}
		}
		this.memoryPrefs.delete(edition);
		this.editionCaches.delete(edition);
		this.inflightHydrations.delete(edition);

		const db = await this.openDb();
		if (db) {
			try {
				const stores = db.objectStoreNames.contains(META_STORE)
					? [FILES_STORE, PREFS_STORE, META_STORE]
					: [FILES_STORE, PREFS_STORE];
				const tx = db.transaction(stores, 'readwrite');
				const filesStore = tx.objectStore(FILES_STORE);
				const index = filesStore.index(EDITION_INDEX);
				const keys = (await idbRequest(index.getAllKeys(edition))) as IDBValidKey[];
				for (const key of keys) {
					filesStore.delete(key);
				}
				tx.objectStore(PREFS_STORE).delete(edition);
				if (db.objectStoreNames.contains(META_STORE)) {
					tx.objectStore(META_STORE).delete(edition);
				}
				await idbTransactionDone(tx);
				this.activeBackend = 'indexeddb';
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const prefix = this.lsFilePrefix(edition);
				const keysToRemove: string[] = [];
				for (let i = 0; i < storage.length; i++) {
					const k = storage.key(i);
					if (k && k.startsWith(prefix)) {
						keysToRemove.push(k);
					}
				}
				for (const k of keysToRemove) {
					storage.removeItem(k);
				}
				storage.removeItem(this.lsPrefsKey(edition));
				storage.removeItem(this.lsBootPrefsKey(edition));
			} catch {
				// Ignore storage errors during cleanup.
			}
		}
	}

	async saveFile(
		editionId: WinGuestEditionId,
		path: string,
		bytes: Uint8Array | ArrayBuffer | string
	): Promise<void> {
		const edition = normalizeEditionId(editionId);
		const normalizedPath = normalizeGuestPath(path);
		if (!normalizedPath) return;

		const data = toUint8Array(bytes);
		const now = Date.now();
		const key = makeFileKey(edition, normalizedPath);
		const record: StoredFileRecord = {
			key,
			edition,
			path: normalizedPath,
			bytes: data,
			size: data.byteLength,
			updatedAt: now,
			lastAccessedAt: now,
			schemaVersion: WIN_GUEST_SCHEMA_VERSION,
		};

		// Keep oversized single files out of IndexedDB and localStorage so one file
		// cannot exhaust origin quota or starve other editions.
		if (data.byteLength <= this.quota.maxFileBytes) {
			const db = await this.openDb();
			if (db) {
				const savedToIdb = await this.saveFileToIdbWithHygiene(db, record);
				if (savedToIdb) {
					this.memoryFiles.delete(key);
					this.updateCacheFile(edition, record, 'indexeddb');
					this.activeBackend = 'indexeddb';
					return;
				}
			}
		} else {
			// Remove stale persisted copy so subsequent loads read the newer in-memory file.
			await this.deletePersistedFileOnly(edition, normalizedPath, key);
		}

		if (data.byteLength <= this.quota.maxLocalStorageFileBytes) {
			const storage = this.getLocalStorage();
			if (storage) {
				const savedToLs = this.saveFileToLocalStorageWithHygiene(storage, record);
				if (savedToLs) {
					this.memoryFiles.delete(key);
					this.updateCacheFile(edition, record, 'localstorage');
					this.activeBackend = 'localstorage';
					return;
				}
			}
		}

		this.evictMemoryEdition(
			edition,
			Math.max(0, this.quota.maxEditionBytes - data.byteLength),
			Math.max(0, this.quota.maxEditionFiles - 1),
			key
		);
		this.memoryFiles.set(key, {
			...record,
			bytes: cloneBytes(data),
		});
		this.updateCacheFile(edition, record, 'memory');
		this.activeBackend = 'memory';
	}

	async loadFile(editionId: WinGuestEditionId, path: string): Promise<Uint8Array | null> {
		const edition = normalizeEditionId(editionId);
		const normalizedPath = normalizeGuestPath(path);
		if (!normalizedPath) return null;

		const key = makeFileKey(edition, normalizedPath);

		// Check in-memory overflow shadow first (e.g. files larger than maxFileBytes).
		const memShadow = this.memoryFiles.get(key);
		if (memShadow) {
			memShadow.lastAccessedAt = Date.now();
			return cloneBytes(memShadow.bytes);
		}

		if (this.enableBootCache) {
			const cache = this.editionCaches.get(edition);
			if (cache) {
				const cached = cache.files.get(normalizedPath);
				if (cached) {
					cached.lastAccessedAt = Date.now();
					return cloneBytes(cached.bytes);
				}
				if (cache.fullyHydrated) {
					return null;
				}
			}
		}

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(FILES_STORE, 'readonly');
				const raw = await idbRequest(tx.objectStore(FILES_STORE).get(key));
				this.activeBackend = 'indexeddb';
				const record = normalizeStoredFileRecord(raw, edition);
				if (record) {
					record.lastAccessedAt = Date.now();
					this.updateCacheFile(edition, record, 'indexeddb');
					return cloneBytes(record.bytes);
				}
				return null;
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const lsKey = this.lsFileKey(edition, normalizedPath);
				const raw = storage.getItem(lsKey);
				this.activeBackend = 'localstorage';
				if (raw == null) return null;
				const parsed = JSON.parse(raw) as Partial<LocalStorageFilePayload>;
				if (typeof parsed.data !== 'string') {
					storage.removeItem(lsKey);
					return null;
				}
				const decoded = decodeBase64(parsed.data);
				const now = Date.now();
				this.updateCacheFile(
					edition,
					{
						key,
						edition,
						path: normalizedPath,
						bytes: decoded,
						size: decoded.byteLength,
						updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : now,
						lastAccessedAt: now,
						schemaVersion: WIN_GUEST_SCHEMA_VERSION,
					},
					'localstorage'
				);
				return cloneBytes(decoded);
			} catch (err) {
				if (err instanceof SyntaxError) {
					try {
						storage.removeItem(this.lsFileKey(edition, normalizedPath));
					} catch {
						// Ignore cleanup errors.
					}
					return null;
				}
				this.localStorageDisabled = true;
			}
		}

		this.activeBackend = 'memory';
		return null;
	}

	async listFiles(editionId: WinGuestEditionId): Promise<string[]> {
		const edition = normalizeEditionId(editionId);

		if (this.enableBootCache) {
			const cache = this.editionCaches.get(edition);
			if (cache && cache.fullyHydrated) {
				const paths = new Set<string>(cache.files.keys());
				for (const record of this.memoryFiles.values()) {
					if (record.edition === edition) {
						paths.add(record.path);
					}
				}
				return Array.from(paths).sort();
			}
		}

		const paths = new Set<string>();
		let usedIdb = false;

		const db = await this.openDb();
		if (db) {
			try {
				const records = await this.readIdbEditionFiles(db, edition);
				this.activeBackend = 'indexeddb';
				usedIdb = true;
				for (const r of records) {
					paths.add(r.path);
				}
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		if (!usedIdb) {
			const storage = this.getLocalStorage();
			if (storage) {
				try {
					const prefix = this.lsFilePrefix(edition);
					for (let i = 0; i < storage.length; i++) {
						const k = storage.key(i);
						if (!k || !k.startsWith(prefix)) continue;
						const path = normalizeGuestPath(k.slice(prefix.length));
						if (path) paths.add(path);
					}
					this.activeBackend = 'localstorage';
				} catch {
					this.localStorageDisabled = true;
				}
			}
			if (this.localStorageDisabled || !storage) {
				this.activeBackend = 'memory';
			}
		}

		for (const record of this.memoryFiles.values()) {
			if (record.edition === edition) {
				paths.add(record.path);
			}
		}

		return Array.from(paths).sort();
	}

	async deleteFile(editionId: WinGuestEditionId, path: string): Promise<void> {
		const edition = normalizeEditionId(editionId);
		const normalizedPath = normalizeGuestPath(path);
		if (!normalizedPath) return;

		const key = makeFileKey(edition, normalizedPath);
		this.memoryFiles.delete(key);
		this.editionCaches.get(edition)?.files.delete(normalizedPath);

		const db = await this.openDb();
		if (db) {
			try {
				const stores = db.objectStoreNames.contains(META_STORE)
					? [FILES_STORE, META_STORE]
					: [FILES_STORE];
				const tx = db.transaction(stores, 'readwrite');
				const filesStore = tx.objectStore(FILES_STORE);
				const existing = normalizeStoredFileRecord(await idbRequest(filesStore.get(key)), edition);
				filesStore.delete(key);
				if (existing && db.objectStoreNames.contains(META_STORE)) {
					await this.adjustEditionMetaInTx(tx, edition, -existing.size, -1);
				}
				await idbTransactionDone(tx);
				this.activeBackend = 'indexeddb';
				return;
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				storage.removeItem(this.lsFileKey(edition, normalizedPath));
				this.activeBackend = 'localstorage';
				return;
			} catch {
				this.localStorageDisabled = true;
			}
		}

		this.activeBackend = 'memory';
	}

	async savePrefs(editionId: WinGuestEditionId, prefs: WinGuestPrefs): Promise<void> {
		const edition = normalizeEditionId(editionId);
		const updatedAt = Date.now();
		const sanitized = sanitizePrefs(prefs);
		const nextPrefs: WinGuestPrefs = {
			...sanitized,
			updatedAt,
		};

		const serializedCheck = JSON.stringify(nextPrefs);
		const prefsBytes = utf8ByteLength(serializedCheck);

		if (prefsBytes <= this.quota.maxPrefsBytes) {
			const db = await this.openDb();
			if (db) {
				try {
					const record: StoredPrefsRecord = {
						edition,
						prefs: nextPrefs,
						updatedAt,
						schemaVersion: WIN_GUEST_SCHEMA_VERSION,
					};
					const tx = db.transaction(PREFS_STORE, 'readwrite');
					tx.objectStore(PREFS_STORE).put(record);
					await idbTransactionDone(tx);
					this.memoryPrefs.delete(edition);
					this.updateCachePrefs(edition, nextPrefs, 'indexeddb');
					this.writeBootPrefsMirror(edition, nextPrefs, updatedAt);
					this.activeBackend = 'indexeddb';
					return;
				} catch (err) {
					if (isQuotaError(err)) {
						// Evict oldest files in this edition and retry prefs save once.
						try {
							await this.evictIdbEditionToBudget(
								db,
								edition,
								Math.floor(this.quota.maxEditionBytes * 0.5),
								this.quota.maxEditionFiles,
								null
							);
							const tx = db.transaction(PREFS_STORE, 'readwrite');
							tx.objectStore(PREFS_STORE).put({
								edition,
								prefs: nextPrefs,
								updatedAt,
								schemaVersion: WIN_GUEST_SCHEMA_VERSION,
							} satisfies StoredPrefsRecord);
							await idbTransactionDone(tx);
							this.memoryPrefs.delete(edition);
							this.updateCachePrefs(edition, nextPrefs, 'indexeddb');
							this.writeBootPrefsMirror(edition, nextPrefs, updatedAt);
							this.activeBackend = 'indexeddb';
							return;
						} catch {
							// Fall through to localStorage/memory without permanently disabling IDB.
						}
					} else {
						this.handleIdbFailure(err);
					}
				}
			}

			const storage = this.getLocalStorage();
			if (storage) {
				try {
					const envelope: LocalStoragePrefsEnvelope = {
						__vibeboxSchema: WIN_GUEST_SCHEMA_VERSION,
						edition,
						updatedAt,
						prefs: nextPrefs,
					};
					storage.setItem(this.lsPrefsKey(edition), JSON.stringify(envelope));
					this.writeBootPrefsMirror(edition, nextPrefs, updatedAt);
					this.memoryPrefs.delete(edition);
					this.updateCachePrefs(edition, nextPrefs, 'localstorage');
					this.activeBackend = 'localstorage';
					return;
				} catch {
					// Fall through to in-memory map on quota or security errors.
				}
			}
		}

		this.memoryPrefs.set(edition, nextPrefs);
		this.updateCachePrefs(edition, nextPrefs, 'memory');
		this.activeBackend = 'memory';
	}

	async loadPrefs(editionId: WinGuestEditionId): Promise<WinGuestPrefs> {
		const edition = normalizeEditionId(editionId);

		if (this.enableBootCache) {
			const cache = this.editionCaches.get(edition);
			if (cache && cache.prefsLoaded) {
				return cache.prefs ? clonePrefs(cache.prefs) : {};
			}
		}

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(PREFS_STORE, 'readonly');
				const record = (await idbRequest(tx.objectStore(PREFS_STORE).get(edition))) as
					| Partial<StoredPrefsRecord>
					| undefined;
				this.activeBackend = 'indexeddb';
				if (record && record.prefs && typeof record.prefs === 'object') {
					const normalized = sanitizePrefs(record.prefs);
					this.updateCachePrefs(edition, normalized, 'indexeddb');
					this.writeBootPrefsMirror(edition, normalized, normalized.updatedAt ?? record.updatedAt ?? Date.now());
					return clonePrefs(normalized);
				}
				this.updateCachePrefs(edition, {}, 'indexeddb');
				return {};
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const memPrefs = this.memoryPrefs.get(edition);
		if (memPrefs) {
			return clonePrefs(memPrefs);
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const lsKey = this.lsPrefsKey(edition);
				const raw = storage.getItem(lsKey);
				this.activeBackend = 'localstorage';
				if (raw == null) {
					this.updateCachePrefs(edition, {}, 'localstorage');
					return {};
				}
				const parsed = parsePrefsEnvelope(raw);
				if (parsed) {
					this.updateCachePrefs(edition, parsed.prefs, 'localstorage');
					return clonePrefs(parsed.prefs);
				}
				storage.removeItem(lsKey);
				return {};
			} catch (err) {
				if (err instanceof SyntaxError) {
					try {
						storage.removeItem(this.lsPrefsKey(edition));
					} catch {
						// Ignore cleanup errors.
					}
					return {};
				}
				this.localStorageDisabled = true;
			}
		}

		this.activeBackend = 'memory';
		return {};
	}

	private async performEditionHydration(
		edition: string,
		startedAt: number,
		preloadPaths?: string[]
	): Promise<WinGuestBootSnapshot> {
		const cache: EditionHydrationCache = {
			edition,
			prefs: {},
			prefsLoaded: true,
			files: new Map<string, StoredFileRecord>(),
			fullyHydrated: true,
			hydratedAt: Date.now(),
			backend: 'memory',
		};

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction([PREFS_STORE, FILES_STORE], 'readonly');
				const prefsReq = tx.objectStore(PREFS_STORE).get(edition);
				const filesReq = tx.objectStore(FILES_STORE).index(EDITION_INDEX).getAll(edition);
				const [rawPrefs, rawFiles] = await Promise.all([
					idbRequest(prefsReq) as Promise<Partial<StoredPrefsRecord> | undefined>,
					idbRequest(filesReq) as Promise<unknown[]>,
				]);

				const prefs =
					rawPrefs && rawPrefs.prefs && typeof rawPrefs.prefs === 'object'
						? sanitizePrefs(rawPrefs.prefs)
						: {};
				cache.prefs = prefs;
				cache.backend = 'indexeddb';

				for (const item of rawFiles) {
					const rec = normalizeStoredFileRecord(item, edition);
					if (rec) {
						cache.files.set(rec.path, rec);
					}
				}

				// Overlay any in-memory shadow files (e.g. oversized files) for this edition.
				for (const memRec of this.memoryFiles.values()) {
					if (memRec.edition === edition) {
						cache.files.set(memRec.path, { ...memRec, bytes: cloneBytes(memRec.bytes) });
					}
				}

				this.activeBackend = 'indexeddb';
				if (this.enableBootCache) {
					this.editionCaches.set(edition, cache);
				}
				if (Object.keys(prefs).length > 0) {
					this.writeBootPrefsMirror(edition, prefs, prefs.updatedAt ?? rawPrefs?.updatedAt ?? Date.now());
				}
				return this.buildBootSnapshot(cache, startedAt, false, false, preloadPaths);
			} catch (err) {
				this.handleIdbFailure(err);
			}
		}

		const fallback = this.buildFallbackBootSnapshot(edition, startedAt, false, preloadPaths);
		const fallbackCache: EditionHydrationCache = {
			edition,
			prefs: clonePrefs(fallback.prefs),
			prefsLoaded: true,
			files: this.collectFallbackEditionFiles(edition),
			fullyHydrated: true,
			hydratedAt: fallback.hydratedAt,
			backend: fallback.backend,
		};
		if (this.enableBootCache) {
			this.editionCaches.set(edition, fallbackCache);
		}
		return fallback;
	}

	private buildBootSnapshot(
		cache: EditionHydrationCache,
		startedAt: number,
		fromCache: boolean,
		timedOut: boolean,
		preloadPaths?: string[]
	): WinGuestBootSnapshot {
		const pathFilter =
			preloadPaths && preloadPaths.length > 0
				? new Set(preloadPaths.map(normalizeGuestPath).filter((p) => p.length > 0))
				: null;

		const files: Record<string, Uint8Array> = {};
		const filePaths: string[] = [];
		let totalBytes = 0;

		for (const rec of cache.files.values()) {
			filePaths.push(rec.path);
			totalBytes += rec.size;
			if (!pathFilter || pathFilter.has(rec.path)) {
				files[rec.path] = cloneBytes(rec.bytes);
			}
		}
		filePaths.sort();

		return {
			edition: cache.edition,
			backend: cache.backend,
			schemaVersion: WIN_GUEST_SCHEMA_VERSION,
			prefs: cache.prefs ? clonePrefs(cache.prefs) : {},
			files,
			filePaths,
			totalBytes,
			hydratedAt: cache.hydratedAt,
			durationMs: Math.max(0, nowMs() - startedAt),
			fromCache,
			timedOut,
		};
	}

	private buildFallbackBootSnapshot(
		edition: string,
		startedAt: number,
		timedOut: boolean,
		preloadPaths?: string[]
	): WinGuestBootSnapshot {
		const prefs = this.peekBootPrefs(edition) ?? {};
		const fallbackFiles = this.collectFallbackEditionFiles(edition);
		const backend: WinGuestStorageBackend = this.getLocalStorage() ? 'localstorage' : 'memory';
		const tempCache: EditionHydrationCache = {
			edition,
			prefs,
			prefsLoaded: true,
			files: fallbackFiles,
			fullyHydrated: !timedOut,
			hydratedAt: Date.now(),
			backend,
		};
		return this.buildBootSnapshot(tempCache, startedAt, false, timedOut, preloadPaths);
	}

	private collectFallbackEditionFiles(edition: string): Map<string, StoredFileRecord> {
		const out = new Map<string, StoredFileRecord>();
		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const prefix = this.lsFilePrefix(edition);
				for (let i = 0; i < storage.length; i++) {
					const k = storage.key(i);
					if (!k || !k.startsWith(prefix)) continue;
					const path = normalizeGuestPath(k.slice(prefix.length));
					if (!path) continue;
					const raw = storage.getItem(k);
					if (!raw) continue;
					try {
						const parsed = JSON.parse(raw) as Partial<LocalStorageFilePayload>;
						if (typeof parsed.data !== 'string') continue;
						const bytes = decodeBase64(parsed.data);
						const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now();
						out.set(path, {
							key: makeFileKey(edition, path),
							edition,
							path,
							bytes,
							size: bytes.byteLength,
							updatedAt,
							lastAccessedAt:
								typeof parsed.lastAccessedAt === 'number' ? parsed.lastAccessedAt : updatedAt,
							schemaVersion: WIN_GUEST_SCHEMA_VERSION,
						});
					} catch {
						// Ignore corrupted localStorage file entries during scan.
					}
				}
			} catch {
				// Ignore storage enumeration errors.
			}
		}

		for (const memRec of this.memoryFiles.values()) {
			if (memRec.edition === edition) {
				out.set(memRec.path, { ...memRec, bytes: cloneBytes(memRec.bytes) });
			}
		}
		return out;
	}

	private async saveFileToIdbWithHygiene(db: IDBDatabase, record: StoredFileRecord): Promise<boolean> {
		const effectiveMaxBytes = await this.computeEffectiveEditionBudget(db, record.edition);
		const targetPreEvictBytes = Math.max(0, effectiveMaxBytes - record.size);
		const targetPreEvictFiles = Math.max(0, this.quota.maxEditionFiles - 1);

		try {
			await this.evictIdbEditionToBudget(
				db,
				record.edition,
				targetPreEvictBytes,
				targetPreEvictFiles,
				record.key
			);
			await this.putIdbFileRecord(db, record);
			return true;
		} catch (err) {
			if (isQuotaError(err)) {
				// Emergency per-edition LRU eviction to half budget, then retry once.
				try {
					const emergencyBudget = Math.max(0, Math.floor(effectiveMaxBytes * 0.5) - record.size);
					await this.evictIdbEditionToBudget(
						db,
						record.edition,
						emergencyBudget,
						targetPreEvictFiles,
						record.key
					);
					await this.putIdbFileRecord(db, record);
					return true;
				} catch {
					// Quota still tight for this payload; fall back without disabling IDB globally.
					return false;
				}
			}
			this.handleIdbFailure(err);
			return false;
		}
	}

	private async putIdbFileRecord(db: IDBDatabase, record: StoredFileRecord): Promise<void> {
		const hasMeta = db.objectStoreNames.contains(META_STORE);
		const stores = hasMeta ? [FILES_STORE, META_STORE] : [FILES_STORE];
		const tx = db.transaction(stores, 'readwrite');
		const filesStore = tx.objectStore(FILES_STORE);
		const previous = normalizeStoredFileRecord(await idbRequest(filesStore.get(record.key)), record.edition);
		filesStore.put(record);
		if (hasMeta) {
			const sizeDelta = record.size - (previous ? previous.size : 0);
			const countDelta = previous ? 0 : 1;
			await this.adjustEditionMetaInTx(tx, record.edition, sizeDelta, countDelta);
		}
		await idbTransactionDone(tx);
	}

	private async readIdbEditionFiles(db: IDBDatabase, edition: string): Promise<StoredFileRecord[]> {
		const tx = db.transaction(FILES_STORE, 'readonly');
		const index = tx.objectStore(FILES_STORE).index(EDITION_INDEX);
		const rawRecords = (await idbRequest(index.getAll(edition))) as unknown[];
		const out: StoredFileRecord[] = [];
		for (const item of rawRecords) {
			const rec = normalizeStoredFileRecord(item, edition);
			if (rec) out.push(rec);
		}
		return out;
	}

	private async evictIdbEditionToBudget(
		db: IDBDatabase,
		edition: string,
		maxBytes: number,
		maxFiles: number,
		excludeKey: string | null
	): Promise<WinGuestPruneResult> {
		const existing = await this.readIdbEditionFiles(db, edition);
		const candidates = excludeKey ? existing.filter((r) => r.key !== excludeKey) : existing;
		let totalBytes = 0;
		for (const rec of candidates) {
			totalBytes += rec.size;
		}
		let remainingCount = candidates.length;

		if (totalBytes <= maxBytes && remainingCount <= maxFiles) {
			return {
				edition,
				evictedPaths: [],
				freedBytes: 0,
				remainingFiles: existing.length,
				remainingBytes: existing.reduce((sum, r) => sum + r.size, 0),
			};
		}

		const ordered = sortRecordsOldestFirst(candidates);
		const toEvict: StoredFileRecord[] = [];
		for (const rec of ordered) {
			if (totalBytes <= maxBytes && remainingCount <= maxFiles) break;
			toEvict.push(rec);
			totalBytes -= rec.size;
			remainingCount -= 1;
		}

		if (toEvict.length === 0) {
			return {
				edition,
				evictedPaths: [],
				freedBytes: 0,
				remainingFiles: existing.length,
				remainingBytes: existing.reduce((sum, r) => sum + r.size, 0),
			};
		}

		const hasMeta = db.objectStoreNames.contains(META_STORE);
		const stores = hasMeta ? [FILES_STORE, META_STORE] : [FILES_STORE];
		const tx = db.transaction(stores, 'readwrite');
		const filesStore = tx.objectStore(FILES_STORE);
		let freedBytes = 0;
		const evictedPaths: string[] = [];
		const cache = this.editionCaches.get(edition);

		for (const rec of toEvict) {
			filesStore.delete(rec.key);
			freedBytes += rec.size;
			evictedPaths.push(rec.path);
			cache?.files.delete(rec.path);
		}

		if (hasMeta) {
			await this.adjustEditionMetaInTx(tx, edition, -freedBytes, -toEvict.length);
		}
		await idbTransactionDone(tx);

		const remainingBytes = Math.max(
			0,
			existing.reduce((sum, r) => sum + r.size, 0) - freedBytes
		);
		return {
			edition,
			evictedPaths,
			freedBytes,
			remainingFiles: Math.max(0, existing.length - toEvict.length),
			remainingBytes,
		};
	}

	private async adjustEditionMetaInTx(
		tx: IDBTransaction,
		edition: string,
		sizeDelta: number,
		countDelta: number
	): Promise<void> {
		const metaStore = tx.objectStore(META_STORE);
		const current = (await idbRequest(metaStore.get(edition))) as Partial<StoredEditionMetaRecord> | undefined;
		const nextTotal = Math.max(0, (typeof current?.totalBytes === 'number' ? current.totalBytes : 0) + sizeDelta);
		const nextCount = Math.max(0, (typeof current?.fileCount === 'number' ? current.fileCount : 0) + countDelta);
		const updated: StoredEditionMetaRecord = {
			edition,
			schemaVersion: WIN_GUEST_SCHEMA_VERSION,
			totalBytes: nextTotal,
			fileCount: nextCount,
			updatedAt: Date.now(),
		};
		metaStore.put(updated);
	}

	private async computeEffectiveEditionBudget(db: IDBDatabase, edition: string): Promise<number> {
		const headroom = await this.estimateBrowserHeadroomBytes();
		if (headroom === null) {
			return this.quota.maxEditionBytes;
		}
		let currentEditionBytes = 0;
		try {
			if (db.objectStoreNames.contains(META_STORE)) {
				const tx = db.transaction(META_STORE, 'readonly');
				const meta = (await idbRequest(tx.objectStore(META_STORE).get(edition))) as
					| Partial<StoredEditionMetaRecord>
					| undefined;
				if (typeof meta?.totalBytes === 'number' && Number.isFinite(meta.totalBytes)) {
					currentEditionBytes = meta.totalBytes;
				}
			}
		} catch {
			// Ignore meta lookup errors and use configured edition cap.
		}
		return Math.min(this.quota.maxEditionBytes, Math.max(0, headroom + currentEditionBytes));
	}

	private async estimateBrowserHeadroomBytes(): Promise<number | null> {
		const now = Date.now();
		if (this.storageEstimateCache && now - this.storageEstimateCache.fetchedAt < STORAGE_ESTIMATE_TTL_MS) {
			return this.storageEstimateCache.headroomBytes;
		}
		if (
			typeof navigator === 'undefined' ||
			!navigator.storage ||
			typeof navigator.storage.estimate !== 'function'
		) {
			return null;
		}
		try {
			const estimate = await navigator.storage.estimate();
			if (
				typeof estimate.quota !== 'number' ||
				!Number.isFinite(estimate.quota) ||
				estimate.quota <= 0
			) {
				return null;
			}
			const usage = typeof estimate.usage === 'number' && Number.isFinite(estimate.usage) ? estimate.usage : 0;
			const allowed = Math.floor(estimate.quota * this.quota.quotaHeadroomRatio);
			const headroomBytes = Math.max(0, allowed - usage);
			this.storageEstimateCache = { headroomBytes, fetchedAt: now };
			return headroomBytes;
		} catch {
			return null;
		}
	}

	private saveFileToLocalStorageWithHygiene(storage: Storage, record: StoredFileRecord): boolean {
		const payload: LocalStorageFilePayload = {
			v: WIN_GUEST_SCHEMA_VERSION,
			path: record.path,
			data: encodeBase64(record.bytes),
			size: record.size,
			updatedAt: record.updatedAt,
			lastAccessedAt: record.lastAccessedAt,
		};
		const lsKey = this.lsFileKey(record.edition, record.path);
		const serialized = JSON.stringify(payload);

		try {
			storage.setItem(lsKey, serialized);
			return true;
		} catch (err) {
			if (!isQuotaError(err)) {
				this.localStorageDisabled = true;
				return false;
			}
		}

		// QuotaExceededError: evict oldest localStorage files for this edition and retry once.
		this.evictLocalStorageEdition(
			storage,
			record.edition,
			Math.max(0, Math.floor(this.quota.maxLocalStorageFileBytes * 0.5)),
			Math.max(0, this.quota.maxEditionFiles - 1),
			lsKey
		);
		try {
			storage.setItem(lsKey, serialized);
			return true;
		} catch {
			return false;
		}
	}

	private evictLocalStorageEdition(
		storage: Storage,
		edition: string,
		maxBytes: number,
		maxFiles: number,
		excludeLsKey: string | null
	): { evictedPaths: string[]; freedBytes: number } {
		const prefix = this.lsFilePrefix(edition);
		const entries: Array<{ lsKey: string; path: string; size: number; ts: number }> = [];
		let totalBytes = 0;

		try {
			for (let i = 0; i < storage.length; i++) {
				const k = storage.key(i);
				if (!k || !k.startsWith(prefix) || k === excludeLsKey) continue;
				const raw = storage.getItem(k);
				const path = normalizeGuestPath(k.slice(prefix.length));
				if (!raw || !path) continue;
				let ts = 0;
				let size = raw.length;
				try {
					const parsed = JSON.parse(raw) as Partial<LocalStorageFilePayload>;
					ts = parsed.lastAccessedAt ?? parsed.updatedAt ?? 0;
					if (typeof parsed.size === 'number') size = parsed.size;
				} catch {
					ts = 0;
				}
				entries.push({ lsKey: k, path, size, ts });
				totalBytes += size;
			}
		} catch {
			return { evictedPaths: [], freedBytes: 0 };
		}

		entries.sort((a, b) => a.ts - b.ts || a.path.localeCompare(b.path));
		const evictedPaths: string[] = [];
		let freedBytes = 0;
		let remainingCount = entries.length;
		const cache = this.editionCaches.get(edition);

		for (const entry of entries) {
			if (totalBytes <= maxBytes && remainingCount <= maxFiles) break;
			try {
				storage.removeItem(entry.lsKey);
				totalBytes -= entry.size;
				remainingCount -= 1;
				freedBytes += entry.size;
				evictedPaths.push(entry.path);
				cache?.files.delete(entry.path);
			} catch {
				break;
			}
		}

		return { evictedPaths, freedBytes };
	}

	private evictMemoryEdition(
		edition: string,
		maxBytes: number,
		maxFiles: number,
		excludeKey: string | null
	): { evictedPaths: string[]; freedBytes: number } {
		const candidates: StoredFileRecord[] = [];
		let totalBytes = 0;
		for (const rec of this.memoryFiles.values()) {
			if (rec.edition !== edition || rec.key === excludeKey) continue;
			candidates.push(rec);
			totalBytes += rec.size;
		}
		if (totalBytes <= maxBytes && candidates.length <= maxFiles) {
			return { evictedPaths: [], freedBytes: 0 };
		}

		const ordered = sortRecordsOldestFirst(candidates);
		const evictedPaths: string[] = [];
		let freedBytes = 0;
		let remainingCount = candidates.length;
		const cache = this.editionCaches.get(edition);

		for (const rec of ordered) {
			if (totalBytes <= maxBytes && remainingCount <= maxFiles) break;
			this.memoryFiles.delete(rec.key);
			cache?.files.delete(rec.path);
			totalBytes -= rec.size;
			remainingCount -= 1;
			freedBytes += rec.size;
			evictedPaths.push(rec.path);
		}

		return { evictedPaths, freedBytes };
	}

	private async deletePersistedFileOnly(
		edition: string,
		normalizedPath: string,
		key: string
	): Promise<void> {
		const db = await this.openDb();
		if (db) {
			try {
				const stores = db.objectStoreNames.contains(META_STORE)
					? [FILES_STORE, META_STORE]
					: [FILES_STORE];
				const tx = db.transaction(stores, 'readwrite');
				const filesStore = tx.objectStore(FILES_STORE);
				const existing = normalizeStoredFileRecord(await idbRequest(filesStore.get(key)), edition);
				filesStore.delete(key);
				if (existing && db.objectStoreNames.contains(META_STORE)) {
					await this.adjustEditionMetaInTx(tx, edition, -existing.size, -1);
				}
				await idbTransactionDone(tx);
			} catch {
				// Ignore cleanup errors for oversized shadow writes.
			}
		}
		const storage = this.getLocalStorage();
		if (storage) {
			try {
				storage.removeItem(this.lsFileKey(edition, normalizedPath));
			} catch {
				// Ignore cleanup errors.
			}
		}
	}

	private writeBootPrefsMirror(edition: string, prefs: WinGuestPrefs, updatedAt: number): void {
		if (!this.enableBootCache) return;
		const storage = this.getLocalStorage();
		if (!storage) return;
		try {
			const envelope: LocalStoragePrefsEnvelope = {
				__vibeboxSchema: WIN_GUEST_SCHEMA_VERSION,
				edition,
				updatedAt,
				prefs,
			};
			const raw = JSON.stringify(envelope);
			if (utf8ByteLength(raw) > BOOT_MIRROR_MAX_BYTES) {
				storage.removeItem(this.lsBootPrefsKey(edition));
				return;
			}
			storage.setItem(this.lsBootPrefsKey(edition), raw);
		} catch {
			// Boot mirror is best-effort; never fail a prefs save because of it.
		}
	}

	private getOrCreateEditionCache(edition: string, backend: WinGuestStorageBackend): EditionHydrationCache {
		let cache = this.editionCaches.get(edition);
		if (!cache) {
			cache = {
				edition,
				prefs: null,
				prefsLoaded: false,
				files: new Map<string, StoredFileRecord>(),
				fullyHydrated: false,
				hydratedAt: Date.now(),
				backend,
			};
			this.editionCaches.set(edition, cache);
		} else {
			cache.backend = backend;
		}
		return cache;
	}

	private updateCacheFile(
		edition: string,
		record: StoredFileRecord,
		backend: WinGuestStorageBackend
	): void {
		if (!this.enableBootCache) return;
		const cache = this.getOrCreateEditionCache(edition, backend);
		cache.files.set(record.path, {
			...record,
			bytes: cloneBytes(record.bytes),
		});
	}

	private updateCachePrefs(
		edition: string,
		prefs: WinGuestPrefs,
		backend: WinGuestStorageBackend
	): void {
		if (!this.enableBootCache) return;
		const cache = this.getOrCreateEditionCache(edition, backend);
		cache.prefs = clonePrefs(prefs);
		cache.prefsLoaded = true;
	}

	private lsFilePrefix(edition: string): string {
		return `${this.storagePrefix}:file:${edition}:`;
	}

	private lsFileKey(edition: string, normalizedPath: string): string {
		return `${this.lsFilePrefix(edition)}${normalizedPath}`;
	}

	private lsPrefsKey(edition: string): string {
		return `${this.storagePrefix}:prefs:${edition}`;
	}

	private lsBootPrefsKey(edition: string): string {
		return `${this.storagePrefix}:bootprefs:${edition}`;
	}

	private getLocalStorage(): Storage | null {
		if (this.localStorageDisabled) return null;
		const storage = probeLocalStorage();
		if (!storage) {
			this.localStorageDisabled = true;
		}
		return storage;
	}

	private handleIdbFailure(err: unknown): void {
		if (isQuotaError(err)) {
			// Quota errors are per-write and recoverable; do not permanently disable IDB.
			return;
		}
		if (isTransientIdbError(err)) {
			// Connection closed or invalidated; allow the next call to reopen cleanly.
			this.dbPromise = null;
			return;
		}
		this.disableIdb();
	}

	private disableIdb(): void {
		this.idbDisabled = true;
		this.dbPromise = null;
	}

	private openDb(): Promise<IDBDatabase | null> {
		if (this.idbDisabled) return Promise.resolve(null);
		if (this.dbPromise) return this.dbPromise;

		if (typeof indexedDB === 'undefined' || typeof indexedDB.open !== 'function') {
			this.idbDisabled = true;
			return Promise.resolve(null);
		}

		this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
			try {
				const req = indexedDB.open(this.dbName, DB_VERSION);
				req.onupgradeneeded = (event: IDBVersionChangeEvent) => {
					const db = req.result;
					const tx = req.transaction;
					const oldVersion = event.oldVersion;

					let filesStore: IDBObjectStore;
					if (!db.objectStoreNames.contains(FILES_STORE)) {
						filesStore = db.createObjectStore(FILES_STORE, { keyPath: 'key' });
					} else if (tx) {
						filesStore = tx.objectStore(FILES_STORE);
					} else {
						return;
					}

					if (!filesStore.indexNames.contains(EDITION_INDEX)) {
						filesStore.createIndex(EDITION_INDEX, 'edition', { unique: false });
					}
					if (!filesStore.indexNames.contains(EDITION_ACCESSED_INDEX)) {
						filesStore.createIndex(EDITION_ACCESSED_INDEX, ['edition', 'lastAccessedAt'], {
							unique: false,
						});
					}

					let prefsStore: IDBObjectStore;
					if (!db.objectStoreNames.contains(PREFS_STORE)) {
						prefsStore = db.createObjectStore(PREFS_STORE, { keyPath: 'edition' });
					} else if (tx) {
						prefsStore = tx.objectStore(PREFS_STORE);
					} else {
						return;
					}

					let metaStore: IDBObjectStore;
					if (!db.objectStoreNames.contains(META_STORE)) {
						metaStore = db.createObjectStore(META_STORE, { keyPath: 'edition' });
					} else if (tx) {
						metaStore = tx.objectStore(META_STORE);
					} else {
						return;
					}

					// Migrate v1 records in place so quota accounting and LRU timestamps are populated.
					if (oldVersion > 0 && oldVersion < WIN_GUEST_SCHEMA_VERSION) {
						const editionTotals = new Map<string, { totalBytes: number; fileCount: number }>();
						const fileCursorReq = filesStore.openCursor();
						fileCursorReq.onsuccess = () => {
							const cursor = fileCursorReq.result;
							if (!cursor) {
								const now = Date.now();
								for (const [edition, totals] of editionTotals.entries()) {
									metaStore.put({
										edition,
										schemaVersion: WIN_GUEST_SCHEMA_VERSION,
										totalBytes: totals.totalBytes,
										fileCount: totals.fileCount,
										updatedAt: now,
									} satisfies StoredEditionMetaRecord);
								}
								return;
							}
							try {
								const normalized = normalizeStoredFileRecord(cursor.value);
								if (normalized) {
									normalized.schemaVersion = WIN_GUEST_SCHEMA_VERSION;
									cursor.update(normalized);
									const prev = editionTotals.get(normalized.edition) ?? {
										totalBytes: 0,
										fileCount: 0,
									};
									prev.totalBytes += normalized.size;
									prev.fileCount += 1;
									editionTotals.set(normalized.edition, prev);
								}
							} catch {
								// Skip malformed v1 records rather than aborting the schema upgrade.
							}
							cursor.continue();
						};

						const prefsCursorReq = prefsStore.openCursor();
						prefsCursorReq.onsuccess = () => {
							const cursor = prefsCursorReq.result;
							if (!cursor) return;
							try {
								const val = cursor.value as Partial<StoredPrefsRecord>;
								if (val && typeof val.edition === 'string') {
									cursor.update({
										edition: normalizeEditionId(val.edition),
										prefs: sanitizePrefs(val.prefs),
										updatedAt:
											typeof val.updatedAt === 'number' && Number.isFinite(val.updatedAt)
												? val.updatedAt
												: Date.now(),
										schemaVersion: WIN_GUEST_SCHEMA_VERSION,
									} satisfies StoredPrefsRecord);
								}
							} catch {
								// Skip malformed prefs records during upgrade.
							}
							cursor.continue();
						};
					}
				};
				req.onsuccess = () => {
					const db = req.result;
					db.onversionchange = () => {
						db.close();
						this.dbPromise = null;
						this.editionCaches.clear();
					};
					db.onclose = () => {
						this.dbPromise = null;
					};
					resolve(db);
				};
				req.onerror = () => {
					this.disableIdb();
					resolve(null);
				};
				req.onblocked = () => {
					this.dbPromise = null;
					resolve(null);
				};
			} catch {
				this.disableIdb();
				resolve(null);
			}
		});

		return this.dbPromise;
	}
}

export const winGuestStorage = new WinGuestStorage();

// In-memory clipboard shadow so Ctrl+C -> Ctrl+V inside the guest still works
// when host clipboard permissions are denied or unavailable.
let fallbackClipboardText = '';
let hasFallbackClipboardText = false;

function tryExecCommandCopy(text: string): boolean {
	if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
		return false;
	}
	const textarea = document.createElement('textarea');
	textarea.value = text;
	textarea.setAttribute('readonly', '');
	textarea.style.position = 'fixed';
	textarea.style.left = '-9999px';
	textarea.style.top = '0';
	textarea.style.opacity = '0';

	const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	document.body.appendChild(textarea);
	try {
		textarea.focus();
		textarea.select();
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		document.body.removeChild(textarea);
		if (active && typeof active.focus === 'function') {
			try {
				active.focus();
			} catch {
				// Ignore focus restoration errors on detached elements.
			}
		}
	}
}

export async function readHostClipboardText(): Promise<string | null> {
	if (
		typeof navigator !== 'undefined' &&
		navigator.clipboard &&
		typeof navigator.clipboard.readText === 'function'
	) {
		try {
			const text = await navigator.clipboard.readText();
			fallbackClipboardText = text;
			hasFallbackClipboardText = true;
			return text;
		} catch {
			// Permission denied, insecure context, or unfocused document.
		}
	}

	return hasFallbackClipboardText ? fallbackClipboardText : null;
}

export async function writeHostClipboardText(text: string): Promise<boolean> {
	fallbackClipboardText = text;
	hasFallbackClipboardText = true;

	if (
		typeof navigator !== 'undefined' &&
		navigator.clipboard &&
		typeof navigator.clipboard.writeText === 'function'
	) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			// Fall through to execCommand fallback on permission or focus errors.
		}
	}

	return tryExecCommandCopy(text);
}

const WINDOWS_OOBE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function randomWindowsOobeChars(length: number): string {
	const bytes = new Uint8Array(length);
	if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
		crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < length; i++) {
			bytes[i] = Math.floor(Math.random() * 256);
		}
	}
	let out = '';
	for (let i = 0; i < length; i++) {
		out += WINDOWS_OOBE_ALPHABET[bytes[i] % WINDOWS_OOBE_ALPHABET.length];
	}
	return out;
}

/**
 * Generates an authentic per-edition Windows OOBE Computer Name (NetBIOS <= 15 chars):
 * - Win 10 / 11: `DESKTOP-XXXXXXX` (7 random uppercase alphanumeric chars)
 * - Win 7 / 8.1: `WIN-XXXXXXXXXXX` (11 random uppercase alphanumeric chars)
 * - Win XP / 2000: `USER-XXXXXXXX` (8 random uppercase alphanumeric chars)
 * - Win 9x / NT 4 / 3.1: `PC-XXXXXX` (6 random uppercase alphanumeric chars)
 */
export function generateWindowsDesktopId(edition: WinGuestEditionId): string {
	const raw = String(edition).toLowerCase();
	if (raw.includes('11') || raw.includes('10') || raw === '10' || raw === '11') {
		return `DESKTOP-${randomWindowsOobeChars(7)}`;
	}
	if (raw.includes('81') || raw.includes('8.1') || raw.includes('7') || raw === '8' || raw === '9') {
		return `WIN-${randomWindowsOobeChars(11)}`;
	}
	if (raw.includes('xp') || raw.includes('2k') || raw.includes('2000') || raw === '5' || raw === '6') {
		return `USER-${randomWindowsOobeChars(8)}`;
	}
	return `PC-${randomWindowsOobeChars(6)}`;
}

export const DEFAULT_USER_AVATAR_URL = '/electron-apps/claude/avatar.png';
export const DEFAULT_USER_AVATAR_GUEST_PATH = 'C:\\ProgramData\\Microsoft\\User Account Pictures\\user.png';

export interface VmWindowsIdentity {
	desktopId: string;
	username: string;
	displayName: string;
	userProfilePath: string;
	avatarUrl: string;
	avatarGuestPath: string;
}

const VM_IDENTITY_MEM = new Map<string, VmWindowsIdentity>();

function syncGlobalVmIdentity(identity: VmWindowsIdentity): void {
	const g = globalThis as unknown as {
		__vibeosVmDesktopId?: string;
		__vibeosVmUsername?: string;
		__vibeosVmDisplayName?: string;
		__vibeosVmAvatarUrl?: string;
		__vibeosVmAvatarGuestPath?: string;
	};
	g.__vibeosVmDesktopId = identity.desktopId;
	g.__vibeosVmAvatarUrl = identity.avatarUrl;
	g.__vibeosVmAvatarGuestPath = identity.avatarGuestPath;
	g.__vibeosVmUsername = identity.username;
	g.__vibeosVmDisplayName = identity.displayName;
}

/**
 * Returns the persisted per-VM Windows identity (random OOBE `desktopId`,
 * filesystem `username` defaulting to `user`, and account `displayName`
 * defaulting to `Darcy Reed`), dynamically configurable per VM instance.
 */
export async function getOrCreateVmIdentity(
	vmKey: string,
	edition: WinGuestEditionId,
	storage: WinGuestStorage = winGuestStorage,
): Promise<VmWindowsIdentity> {
	const normKey = String(vmKey || edition).trim().toLowerCase() || 'default';
	const cached = VM_IDENTITY_MEM.get(normKey);
	if (cached) {
		syncGlobalVmIdentity(cached);
		return cached;
	}
	const prefs = await storage.loadPrefs(normKey).catch(() => ({} as WinGuestPrefs));
	let desktopId = typeof prefs.desktopId === 'string' && /^[A-Z0-9-]{6,15}$/.test(prefs.desktopId)
		? prefs.desktopId
		: '';
	let dirty = false;
	if (!desktopId) {
		desktopId = generateWindowsDesktopId(edition);
		dirty = true;
	}
	const username = typeof prefs.username === 'string' && prefs.username.trim().length > 0
		? prefs.username.trim()
		: 'user';
	const displayName = typeof prefs.displayName === 'string' && prefs.displayName.trim().length > 0
		? prefs.displayName.trim()
		: 'Darcy Reed';
	if (dirty) {
		await storage.savePrefs(normKey, { ...prefs, desktopId, username, displayName }).catch(() => {});
	}
	const identity: VmWindowsIdentity = {
		desktopId,
		username,
		displayName,
		userProfilePath: `C:\\Users\\${username}`,
		avatarUrl: DEFAULT_USER_AVATAR_URL,
		avatarGuestPath: DEFAULT_USER_AVATAR_GUEST_PATH,
	};
	VM_IDENTITY_MEM.set(normKey, identity);
	syncGlobalVmIdentity(identity);
	return identity;
}

/**
 * Dynamically updates the username, display name, or desktop ID for a VM instance
 * and persists it cleanly.
 */
export async function updateVmIdentity(
	vmKey: string,
	edition: WinGuestEditionId,
	patch: Partial<Pick<VmWindowsIdentity, 'username' | 'displayName' | 'desktopId'>>,
	storage: WinGuestStorage = winGuestStorage,
): Promise<VmWindowsIdentity> {
	const current = await getOrCreateVmIdentity(vmKey, edition, storage);
	const normKey = String(vmKey || edition).trim().toLowerCase() || 'default';
	const username = patch.username?.trim() || current.username;
	const displayName = patch.displayName?.trim() || current.displayName;
	const desktopId = patch.desktopId?.trim().toUpperCase() || current.desktopId;
	const next: VmWindowsIdentity = {
		desktopId,
		username,
		displayName,
		userProfilePath: `C:\\Users\\${username}`,
		avatarUrl: current.avatarUrl || DEFAULT_USER_AVATAR_URL,
		avatarGuestPath: current.avatarGuestPath || DEFAULT_USER_AVATAR_GUEST_PATH,
	};
	const prefs = await storage.loadPrefs(normKey).catch(() => ({} as WinGuestPrefs));
	await storage.savePrefs(normKey, { ...prefs, desktopId, username, displayName }).catch(() => {});
	VM_IDENTITY_MEM.set(normKey, next);
	syncGlobalVmIdentity(next);
	return next;
}

/**
 * Returns the persisted per-VM Windows Desktop ID (`DESKTOP-XXXXXXX`, etc.),
 * generating and saving a new random one on first boot for that VM.
 */
export async function getOrCreateVmDesktopId(
	vmKey: string,
	edition: WinGuestEditionId,
	storage: WinGuestStorage = winGuestStorage,
): Promise<string> {
	const identity = await getOrCreateVmIdentity(vmKey, edition, storage);
	return identity.desktopId;
}
