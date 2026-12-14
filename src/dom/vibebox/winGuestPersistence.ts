// IndexedDB/localStorage/memory persistence for native Windows guest files and preferences,
// plus safe host navigator.clipboard text sync for guest Ctrl+C and Ctrl+V.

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
	updatedAt?: number;
	[key: string]: unknown;
}

export interface WinGuestStorageOptions {
	dbName?: string;
	storagePrefix?: string;
}

interface StoredFileRecord {
	key: string;
	edition: string;
	path: string;
	bytes: Uint8Array;
	updatedAt: number;
}

interface StoredPrefsRecord {
	edition: string;
	prefs: WinGuestPrefs;
	updatedAt: number;
}

interface LocalStorageFilePayload {
	path: string;
	data: string;
	updatedAt: number;
}

const DEFAULT_DB_NAME = 'vibebox-win-guest-persistence';
const DEFAULT_STORAGE_PREFIX = 'vibebox:winguest:v1';
const DB_VERSION = 1;
const FILES_STORE = 'files';
const PREFS_STORE = 'prefs';
const EDITION_INDEX = 'byEdition';
const BASE64_CHUNK_SIZE = 0x8000;

function normalizeEditionId(editionId: WinGuestEditionId): string {
	return String(editionId).trim().toLowerCase() || 'default';
}

function normalizeGuestPath(path: string): string {
	const replaced = path.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
	return replaced.replace(/^\/+/, '');
}

function makeFileKey(edition: string, normalizedPath: string): string {
	return `${edition}::${normalizedPath}`;
}

function toUint8Array(input: Uint8Array | ArrayBuffer | string): Uint8Array {
	if (input instanceof Uint8Array) {
		return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
	}
	if (input instanceof ArrayBuffer) {
		return new Uint8Array(input.slice(0));
	}
	return new TextEncoder().encode(input);
}

function cloneBytes(bytes: Uint8Array): Uint8Array {
	return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function clonePrefs(prefs: WinGuestPrefs): WinGuestPrefs {
	try {
		return JSON.parse(JSON.stringify(prefs)) as WinGuestPrefs;
	} catch {
		return { ...prefs };
	}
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

export class WinGuestStorage {
	private readonly dbName: string;
	private readonly storagePrefix: string;
	private dbPromise: Promise<IDBDatabase | null> | null = null;
	private idbDisabled = false;
	private localStorageDisabled = false;
	private activeBackend: WinGuestStorageBackend = 'memory';
	private readonly memoryFiles = new Map<string, StoredFileRecord>();
	private readonly memoryPrefs = new Map<string, WinGuestPrefs>();

	constructor(options: WinGuestStorageOptions = {}) {
		this.dbName = options.dbName ?? DEFAULT_DB_NAME;
		this.storagePrefix = options.storagePrefix ?? DEFAULT_STORAGE_PREFIX;
	}

	getBackend(): WinGuestStorageBackend {
		return this.activeBackend;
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
		const updatedAt = Date.now();
		const key = makeFileKey(edition, normalizedPath);
		const record: StoredFileRecord = {
			key,
			edition,
			path: normalizedPath,
			bytes: data,
			updatedAt,
		};

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(FILES_STORE, 'readwrite');
				tx.objectStore(FILES_STORE).put(record);
				await idbTransactionDone(tx);
				this.activeBackend = 'indexeddb';
				return;
			} catch {
				this.disableIdb();
			}
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const payload: LocalStorageFilePayload = {
					path: normalizedPath,
					data: encodeBase64(data),
					updatedAt,
				};
				storage.setItem(this.lsFileKey(edition, normalizedPath), JSON.stringify(payload));
				// Remove stale in-memory shadow if localStorage succeeded again.
				this.memoryFiles.delete(key);
				this.activeBackend = 'localstorage';
				return;
			} catch {
				// QuotaExceededError on large files falls back to in-memory storage.
			}
		}

		this.memoryFiles.set(key, {
			...record,
			bytes: cloneBytes(data),
		});
		this.activeBackend = 'memory';
	}

	async loadFile(editionId: WinGuestEditionId, path: string): Promise<Uint8Array | null> {
		const edition = normalizeEditionId(editionId);
		const normalizedPath = normalizeGuestPath(path);
		if (!normalizedPath) return null;

		const key = makeFileKey(edition, normalizedPath);

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(FILES_STORE, 'readonly');
				const record = await idbRequest(tx.objectStore(FILES_STORE).get(key));
				this.activeBackend = 'indexeddb';
				if (record && record.bytes instanceof Uint8Array) {
					return cloneBytes(record.bytes);
				}
				if (record && record.bytes instanceof ArrayBuffer) {
					return new Uint8Array(record.bytes.slice(0));
				}
				return null;
			} catch {
				this.disableIdb();
			}
		}

		// Check in-memory map first in case a large save overflowed localStorage quota.
		const memRecord = this.memoryFiles.get(key);
		if (memRecord) {
			return cloneBytes(memRecord.bytes);
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const raw = storage.getItem(this.lsFileKey(edition, normalizedPath));
				this.activeBackend = 'localstorage';
				if (raw == null) return null;
				const parsed = JSON.parse(raw) as Partial<LocalStorageFilePayload>;
				if (typeof parsed.data !== 'string') return null;
				return decodeBase64(parsed.data);
			} catch {
				this.localStorageDisabled = true;
			}
		}

		this.activeBackend = 'memory';
		return null;
	}

	async listFiles(editionId: WinGuestEditionId): Promise<string[]> {
		const edition = normalizeEditionId(editionId);

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(FILES_STORE, 'readonly');
				const index = tx.objectStore(FILES_STORE).index(EDITION_INDEX);
				const records = (await idbRequest(index.getAll(edition))) as StoredFileRecord[];
				this.activeBackend = 'indexeddb';
				return records
					.map((r) => r.path)
					.filter((p): p is string => typeof p === 'string' && p.length > 0)
					.sort();
			} catch {
				this.disableIdb();
			}
		}

		const paths = new Set<string>();
		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const prefix = this.lsFilePrefix(edition);
				for (let i = 0; i < storage.length; i++) {
					const k = storage.key(i);
					if (!k || !k.startsWith(prefix)) continue;
					const path = k.slice(prefix.length);
					if (path) paths.add(path);
				}
				this.activeBackend = 'localstorage';
			} catch {
				this.localStorageDisabled = true;
			}
		}

		for (const record of this.memoryFiles.values()) {
			if (record.edition === edition) {
				paths.add(record.path);
			}
		}

		if (this.localStorageDisabled || !storage) {
			this.activeBackend = 'memory';
		}

		return Array.from(paths).sort();
	}

	async deleteFile(editionId: WinGuestEditionId, path: string): Promise<void> {
		const edition = normalizeEditionId(editionId);
		const normalizedPath = normalizeGuestPath(path);
		if (!normalizedPath) return;

		const key = makeFileKey(edition, normalizedPath);
		this.memoryFiles.delete(key);

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(FILES_STORE, 'readwrite');
				tx.objectStore(FILES_STORE).delete(key);
				await idbTransactionDone(tx);
				this.activeBackend = 'indexeddb';
				return;
			} catch {
				this.disableIdb();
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
		const nextPrefs: WinGuestPrefs = {
			...clonePrefs(prefs),
			updatedAt,
		};

		const db = await this.openDb();
		if (db) {
			try {
				const record: StoredPrefsRecord = {
					edition,
					prefs: nextPrefs,
					updatedAt,
				};
				const tx = db.transaction(PREFS_STORE, 'readwrite');
				tx.objectStore(PREFS_STORE).put(record);
				await idbTransactionDone(tx);
				this.activeBackend = 'indexeddb';
				return;
			} catch {
				this.disableIdb();
			}
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				storage.setItem(this.lsPrefsKey(edition), JSON.stringify(nextPrefs));
				this.memoryPrefs.delete(edition);
				this.activeBackend = 'localstorage';
				return;
			} catch {
				// Fall through to in-memory map on quota or security errors.
			}
		}

		this.memoryPrefs.set(edition, nextPrefs);
		this.activeBackend = 'memory';
	}

	async loadPrefs(editionId: WinGuestEditionId): Promise<WinGuestPrefs> {
		const edition = normalizeEditionId(editionId);

		const db = await this.openDb();
		if (db) {
			try {
				const tx = db.transaction(PREFS_STORE, 'readonly');
				const record = (await idbRequest(tx.objectStore(PREFS_STORE).get(edition))) as
					| StoredPrefsRecord
					| undefined;
				this.activeBackend = 'indexeddb';
				if (record && record.prefs && typeof record.prefs === 'object') {
					return clonePrefs(record.prefs);
				}
				return {};
			} catch {
				this.disableIdb();
			}
		}

		const memPrefs = this.memoryPrefs.get(edition);
		if (memPrefs) {
			return clonePrefs(memPrefs);
		}

		const storage = this.getLocalStorage();
		if (storage) {
			try {
				const raw = storage.getItem(this.lsPrefsKey(edition));
				this.activeBackend = 'localstorage';
				if (raw == null) return {};
				const parsed = JSON.parse(raw) as unknown;
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					return clonePrefs(parsed as WinGuestPrefs);
				}
				return {};
			} catch {
				this.localStorageDisabled = true;
			}
		}

		this.activeBackend = 'memory';
		return {};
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

	private getLocalStorage(): Storage | null {
		if (this.localStorageDisabled) return null;
		const storage = probeLocalStorage();
		if (!storage) {
			this.localStorageDisabled = true;
		}
		return storage;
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
				req.onupgradeneeded = () => {
					const db = req.result;
					if (!db.objectStoreNames.contains(FILES_STORE)) {
						const files = db.createObjectStore(FILES_STORE, { keyPath: 'key' });
						files.createIndex(EDITION_INDEX, 'edition', { unique: false });
					}
					if (!db.objectStoreNames.contains(PREFS_STORE)) {
						db.createObjectStore(PREFS_STORE, { keyPath: 'edition' });
					}
				};
				req.onsuccess = () => {
					const db = req.result;
					db.onversionchange = () => {
						db.close();
						this.dbPromise = null;
					};
					resolve(db);
				};
				req.onerror = () => {
					this.disableIdb();
					resolve(null);
				};
				req.onblocked = () => {
					this.disableIdb();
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
