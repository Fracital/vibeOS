// TypeScript port of gvfsd-metadata: persistent per-URI key-value store backed
// by localStorage for synchronous reads and an async OPFS JSON mirror.
import type {
	GVfsMetadataChangeEvent,
	GVfsMetadataMap,
	GVfsMetadataValue,
	StandardGVfsMetadataKey,
} from './types';

export const GVFS_META_HIGHLIGHT_BG: StandardGVfsMetadataKey = 'metadata::highlight-color-background';
export const GVFS_META_HIGHLIGHT_FG: StandardGVfsMetadataKey = 'metadata::highlight-color-foreground';
export const GVFS_META_EMBLEMS: StandardGVfsMetadataKey = 'metadata::emblems';
export const GVFS_META_CUSTOM_ICON: StandardGVfsMetadataKey = 'metadata::custom-icon';
export const GVFS_META_ANNOTATION: StandardGVfsMetadataKey = 'metadata::annotation';
export const GVFS_META_TRUSTED: StandardGVfsMetadataKey = 'metadata::trusted';

export const GVFS_METADATA_STORAGE_KEY = 'vibeos.gvfs.metadata.v1';
export const GVFS_METADATA_OPFS_FILE = '.vibeos-gvfs-metadata.json';

export interface MetadataStorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem?(key: string): void;
}

export interface GVfsMetadataStoreOptions {
	storage?: MetadataStorageLike | null;
	storageKey?: string;
	opfsFilename?: string;
	opfsDebounceMs?: number;
}

interface PersistedMetadataPayload {
	version: 1;
	updatedAt: number;
	entries: Record<string, GVfsMetadataMap>;
}

const cloneValue = (value: GVfsMetadataValue): GVfsMetadataValue =>
	Array.isArray(value) ? [...value] : value;

const cloneMap = (map: GVfsMetadataMap): GVfsMetadataMap => {
	const out: GVfsMetadataMap = {};
	for (const [key, value] of Object.entries(map)) {
		out[key] = cloneValue(value);
	}
	return out;
};

const isValidValue = (value: unknown): value is GVfsMetadataValue =>
	typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'));

// Normalize POSIX paths and file:// URIs to a canonical URI string so callers
// passing '/home/user/a b.txt' and 'file:///home/user/a%20b.txt' hit one key.
export const normalizeMetadataUri = (uriOrPath: string): string => {
	const trimmed = uriOrPath.trim();
	if (!trimmed) return '';
	if (trimmed.startsWith('/')) {
		const collapsed = trimmed.replace(/\/+/g, '/');
		const stripped = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
		if (stripped === '/') return 'file:///';
		const encoded = stripped
			.split('/')
			.map((segment, index) => (index === 0 ? '' : encodeURIComponent(segment)))
			.join('/');
		return 'file://' + encoded;
	}
	if (trimmed.startsWith('file:///')) {
		const body = trimmed.slice('file://'.length).replace(/\/+/g, '/');
		if (body === '/') return 'file:///';
		const stripped = body.replace(/\/+$/, '');
		const normalized = stripped
			.split('/')
			.map((segment, index) => {
				if (index === 0) return '';
				try {
					return encodeURIComponent(decodeURIComponent(segment));
				} catch {
					return encodeURIComponent(segment);
				}
			})
			.join('/');
		return 'file://' + normalized;
	}
	const schemeEnd = trimmed.indexOf('://');
	if (schemeEnd > 0) {
		const prefix = trimmed.slice(0, schemeEnd + 3);
		const rest = trimmed.slice(schemeEnd + 3);
		if (rest === '/' || rest === '') return prefix + '/';
		return prefix + rest.replace(/\/+$/, '');
	}
	return trimmed;
};

const defaultStorage = (): MetadataStorageLike | null => {
	try {
		if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
			return globalThis.localStorage;
		}
	} catch {
		// localStorage is unavailable in restricted contexts or workers
	}
	return null;
};

export class GVfsMetadataStore {
	private readonly storage: MetadataStorageLike | null;
	private readonly storageKey: string;
	private readonly opfsFilename: string;
	private readonly opfsDebounceMs: number;
	private readonly entries = new Map<string, GVfsMetadataMap>();
	private readonly listeners = new Set<(event: GVfsMetadataChangeEvent) => void>();
	private updatedAt = 0;
	private opfsTimer: ReturnType<typeof setTimeout> | null = null;
	private opfsFlushPromise: Promise<void> | null = null;
	private opfsUnavailable = false;

	constructor(options: GVfsMetadataStoreOptions = {}) {
		this.storage = options.storage !== undefined ? options.storage : defaultStorage();
		this.storageKey = options.storageKey ?? GVFS_METADATA_STORAGE_KEY;
		this.opfsFilename = options.opfsFilename ?? GVFS_METADATA_OPFS_FILE;
		this.opfsDebounceMs = options.opfsDebounceMs ?? 250;
		this.loadFromStorage();
		this.attachCrossTabListener();
	}

	private attachCrossTabListener(): void {
		if (typeof globalThis === 'undefined' || typeof globalThis.addEventListener !== 'function') return;
		if (this.storage !== defaultStorage()) return;
		try {
			globalThis.addEventListener('storage', (event: Event) => {
				const storageEvent = event as StorageEvent;
				if (storageEvent.key !== this.storageKey) return;
				this.loadFromStorage();
				this.emit({ uri: '*', action: 'reload' });
			});
		} catch {
			// non-window contexts do not emit storage events
		}
	}

	private parsePayload(raw: string | null): PersistedMetadataPayload | null {
		if (!raw) return null;
		try {
			const parsed = JSON.parse(raw) as Partial<PersistedMetadataPayload>;
			if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') {
				return null;
			}
			const clean: Record<string, GVfsMetadataMap> = {};
			for (const [uri, map] of Object.entries(parsed.entries)) {
				if (!map || typeof map !== 'object') continue;
				const normUri = normalizeMetadataUri(uri);
				if (!normUri) continue;
				const cleanMap: GVfsMetadataMap = {};
				let count = 0;
				for (const [key, value] of Object.entries(map)) {
					if (!isValidValue(value)) continue;
					cleanMap[key] = cloneValue(value);
					count++;
				}
				if (count > 0) clean[normUri] = cleanMap;
			}
			return {
				version: 1,
				updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
				entries: clean,
			};
		} catch {
			return null;
		}
	}

	private serializePayload(): string {
		const entries: Record<string, GVfsMetadataMap> = {};
		for (const [uri, map] of this.entries) {
			entries[uri] = cloneMap(map);
		}
		const payload: PersistedMetadataPayload = {
			version: 1,
			updatedAt: this.updatedAt,
			entries,
		};
		return JSON.stringify(payload);
	}

	private loadFromStorage(): void {
		if (!this.storage) return;
		let raw: string | null = null;
		try {
			raw = this.storage.getItem(this.storageKey);
		} catch {
			return;
		}
		const parsed = this.parsePayload(raw);
		if (!parsed) return;
		this.entries.clear();
		for (const [uri, map] of Object.entries(parsed.entries)) {
			this.entries.set(uri, map);
		}
		this.updatedAt = parsed.updatedAt;
	}

	private persist(): void {
		this.updatedAt = Date.now();
		const serialized = this.serializePayload();
		if (this.storage) {
			try {
				this.storage.setItem(this.storageKey, serialized);
			} catch {
				// ignore quota errors in private browsing modes
			}
		}
		this.scheduleOpfsMirror();
	}

	private scheduleOpfsMirror(): void {
		if (this.opfsUnavailable || typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
			return;
		}
		if (this.opfsTimer !== null) clearTimeout(this.opfsTimer);
		this.opfsTimer = setTimeout(() => {
			this.opfsTimer = null;
			void this.flushToOpfs();
		}, this.opfsDebounceMs);
	}

	async flushToOpfs(): Promise<void> {
		if (this.opfsUnavailable || typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
			return;
		}
		const run = async (): Promise<void> => {
			let root: FileSystemDirectoryHandle;
			try {
				root = await navigator.storage.getDirectory();
			} catch {
				// OPFS blocked (e.g. Firefox Private Browsing / ETP): disable further mirror writes
				this.opfsUnavailable = true;
				return;
			}
			try {
				const handle = await root.getFileHandle(this.opfsFilename, { create: true });
				const writable = await handle.createWritable();
				await writable.write(this.serializePayload());
				await writable.close();
			} catch {
				// OPFS mirror is best-effort; localStorage holds the synchronous copy
			}
		};
		const next = (this.opfsFlushPromise ?? Promise.resolve()).then(run);
		this.opfsFlushPromise = next;
		await next;
		if (this.opfsFlushPromise === next) this.opfsFlushPromise = null;
	}

	async hydrateFromOpfs(): Promise<void> {
		if (this.opfsUnavailable || typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
			return;
		}
		let root: FileSystemDirectoryHandle;
		try {
			root = await navigator.storage.getDirectory();
		} catch {
			// OPFS blocked (e.g. Firefox Private Browsing / ETP): stay on localStorage/in-memory state
			this.opfsUnavailable = true;
			return;
		}
		try {
			const handle = await root.getFileHandle(this.opfsFilename);
			const file = await handle.getFile();
			const text = await file.text();
			const parsed = this.parsePayload(text);
			if (!parsed) return;
			// Prefer whichever mirror has the newer timestamp; merge missing URIs
			// so offline edits in OPFS are never lost when localStorage is cleared.
			let changed = false;
			if (this.entries.size === 0 || parsed.updatedAt > this.updatedAt) {
				this.entries.clear();
				for (const [uri, map] of Object.entries(parsed.entries)) {
					this.entries.set(uri, map);
				}
				this.updatedAt = parsed.updatedAt;
				changed = true;
			} else {
				for (const [uri, map] of Object.entries(parsed.entries)) {
					if (!this.entries.has(uri)) {
						this.entries.set(uri, map);
						changed = true;
					}
				}
			}
			if (changed) {
				if (this.storage) {
					try {
						this.storage.setItem(this.storageKey, this.serializePayload());
					} catch {
						// ignore storage write failures
					}
				}
				this.emit({ uri: '*', action: 'reload' });
			}
		} catch {
			// OPFS mirror does not exist yet
		}
	}

	private emit(event: GVfsMetadataChangeEvent): void {
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				// isolate subscriber errors
			}
		}
	}

	getMetadata(uri: string, key: string): GVfsMetadataValue | undefined {
		const norm = normalizeMetadataUri(uri);
		if (!norm) return undefined;
		const map = this.entries.get(norm);
		if (!map || !(key in map)) return undefined;
		return cloneValue(map[key]);
	}

	setMetadata(uri: string, key: string, value: GVfsMetadataValue): void {
		const norm = normalizeMetadataUri(uri);
		if (!norm || !key) return;
		const normalizedValue = cloneValue(value);
		if (Array.isArray(normalizedValue) && normalizedValue.length === 0) {
			this.unsetMetadata(norm, key);
			return;
		}
		let map = this.entries.get(norm);
		if (!map) {
			map = {};
			this.entries.set(norm, map);
		}
		map[key] = normalizedValue;
		this.persist();
		this.emit({ uri: norm, key, value: cloneValue(normalizedValue), action: 'set' });
	}

	unsetMetadata(uri: string, key: string): boolean {
		const norm = normalizeMetadataUri(uri);
		if (!norm || !key) return false;
		const map = this.entries.get(norm);
		if (!map || !(key in map)) return false;
		delete map[key];
		if (Object.keys(map).length === 0) {
			this.entries.delete(norm);
		}
		this.persist();
		this.emit({ uri: norm, key, action: 'unset' });
		return true;
	}

	getAllMetadata(uri: string): GVfsMetadataMap {
		const norm = normalizeMetadataUri(uri);
		if (!norm) return {};
		const map = this.entries.get(norm);
		return map ? cloneMap(map) : {};
	}

	moveMetadata(fromUri: string, toUri: string): boolean {
		const from = normalizeMetadataUri(fromUri);
		const to = normalizeMetadataUri(toUri);
		if (!from || !to || from === to) return false;
		const existing = this.entries.get(from);
		if (!existing) return false;
		this.entries.delete(from);
		this.entries.set(to, existing);
		this.persist();
		this.emit({ uri: from, toUri: to, action: 'move' });
		return true;
	}

	deleteMetadata(uri: string): boolean {
		const norm = normalizeMetadataUri(uri);
		if (!norm) return false;
		if (!this.entries.delete(norm)) return false;
		this.persist();
		this.emit({ uri: norm, action: 'delete' });
		return true;
	}

	subscribeMetadata(listener: (event: GVfsMetadataChangeEvent) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	clear(): void {
		this.entries.clear();
		this.persist();
		this.emit({ uri: '*', action: 'reload' });
	}
}

export const gvfsMetadata = new GVfsMetadataStore();

export const getMetadata = (uri: string, key: string): GVfsMetadataValue | undefined =>
	gvfsMetadata.getMetadata(uri, key);

export const setMetadata = (uri: string, key: string, value: GVfsMetadataValue): void =>
	gvfsMetadata.setMetadata(uri, key, value);

export const unsetMetadata = (uri: string, key: string): boolean =>
	gvfsMetadata.unsetMetadata(uri, key);

export const getAllMetadata = (uri: string): GVfsMetadataMap =>
	gvfsMetadata.getAllMetadata(uri);

export const moveMetadata = (fromUri: string, toUri: string): boolean =>
	gvfsMetadata.moveMetadata(fromUri, toUri);

export const deleteMetadata = (uri: string): boolean =>
	gvfsMetadata.deleteMetadata(uri);

export const subscribeMetadata = (listener: (event: GVfsMetadataChangeEvent) => void): () => void =>
	gvfsMetadata.subscribeMetadata(listener);
