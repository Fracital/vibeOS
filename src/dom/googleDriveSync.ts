// Google Drive DriveFS mount (/mnt/gdrive), Stomp OAuth client, and real-time
// /home/user sync engine (vibeOS/ folder + .vibeos-inodes.json sidecar).
import { fsError, GUEST_GID, GUEST_UID, S_IFDIR, S_IFREG, type GuestFsBackend, type GuestStat } from './guestFs';
import type { GuestStatFs } from './guestVfs';

export const GDRIVE_MOUNT_PATH = '/mnt/gdrive';
export const GDRIVE_STATE_FILE = '.vibeos-gdrive.json';
const STORAGE_KEY = 'vibeos.gdrive.state.v1';
const INODE_SIDECAR_NAME = '.vibeos-inodes.json';
const VIBEOS_ROOT_FOLDER = 'vibeOS';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_OAUTH_CLIENT_ID = '861537093509-ij658eouh18hp88imso1e7d3t3ht528o.apps.googleusercontent.com';
const LEGACY_PLACEHOLDER_CLIENT_ID = 'vibeos-drivefs-public.apps.googleusercontent.com';
const OAUTH_SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';
const FOLDER_CACHE_TTL_MS = 20_000;
const BLOB_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const SYNC_DEBOUNCE_MS = 800;
const CHANGES_POLL_MS = 15_000;

export interface DriveStorageCategory {
	id: 'documents' | 'images' | 'videos' | 'audio' | 'archives' | 'other';
	label: string;
	color: string;
	bytes: number;
	count: number;
}

export interface DriveStorageBreakdown {
	totalUsed: number;
	quotaLimit: number | null;
	categories: DriveStorageCategory[];
}

export interface GoogleDriveStatus {
	connected: boolean;
	mounted: boolean;
	email: string | null;
	displayName: string | null;
	syncEnabled: boolean;
	syncStatus: 'idle' | 'syncing' | 'error';
	lastSyncAt: number | null;
	lastError: string | null;
	clientId: string;
	vibeosFolderId: string | null;
	quotaLimit: number | null;
	quotaUsage: number | null;
}

export interface DriveMountMutation {
	type: 'write' | 'mkdir' | 'rm' | 'rename' | 'refresh';
	path: string;
}

export interface DriveMountProvider {
	isMounted(): boolean;
	stat(relPath: string): Promise<GuestStat>;
	readdir(relPath: string): Promise<string[]>;
	readFileBytes(relPath: string): Promise<Uint8Array>;
	writeFileBytes(relPath: string, bytes: Uint8Array): Promise<void>;
	mkdir(relPath: string, recursive?: boolean): Promise<void>;
	rm(relPath: string, recursive?: boolean): Promise<void>;
	rename(fromRel: string, toRel: string, noReplace?: boolean): Promise<void>;
	statfs(): Promise<GuestStatFs>;
	subscribe(listener: (mutation: DriveMountMutation) => void): () => void;
}

interface PersistedDriveState {
	accessToken: string | null;
	expiresAt: number;
	clientId: string;
	email: string | null;
	displayName: string | null;
	mounted: boolean;
	syncEnabled: boolean;
	vibeosFolderId: string | null;
	startPageToken: string | null;
	lastSyncAt: number | null;
	quotaLimit: number | null;
	quotaUsage: number | null;
}

interface DriveApiFile {
	id: string;
	name: string;
	mimeType: string;
	size?: string;
	modifiedTime?: string;
	createdTime?: string;
	md5Checksum?: string;
	parents?: string[];
	trashed?: boolean;
}

interface DriveEntry {
	id: string;
	name: string;
	mimeType: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
	ctimeMs: number;
	modifiedTime: string;
	parentId: string;
}

interface FolderCacheEntry {
	fetchedAt: number;
	children: DriveEntry[];
}

interface BlobCacheEntry {
	modifiedTime: string;
	bytes: Uint8Array;
	touchedAt: number;
}

interface SidecarInode {
	mode?: number;
	uid?: number;
	gid?: number;
	mtimeMs?: number;
	target?: string;
}

interface SidecarDocument {
	version: 1;
	updatedAt: number;
	inodes: Record<string, SidecarInode>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const hashString = (value: string): number => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0;
	}
	return hash || 1;
};

const normalizeRel = (relPath: string): string => {
	const cleaned = relPath.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
	return cleaned ? '/' + cleaned : '/';
};

const splitRel = (relPath: string): { parent: string; name: string } => {
	const norm = normalizeRel(relPath);
	if (norm === '/') return { parent: '/', name: '' };
	const idx = norm.lastIndexOf('/');
	return { parent: idx <= 0 ? '/' : norm.slice(0, idx), name: norm.slice(idx + 1) };
};

const joinRel = (parent: string, name: string): string =>
	parent === '/' ? '/' + name : parent + '/' + name;

const escapeDriveQuery = (value: string): string =>
	value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const parseTimestamp = (iso: string | undefined): number => {
	if (!iso) return Date.now();
	const parsed = Date.parse(iso);
	return Number.isFinite(parsed) ? parsed : Date.now();
};

const workspaceExportMime = (mimeType: string): string | null => {
	switch (mimeType) {
		case 'application/vnd.google-apps.document':
			return 'text/plain';
		case 'application/vnd.google-apps.spreadsheet':
			return 'text/csv';
		case 'application/vnd.google-apps.presentation':
			return 'text/plain';
		case 'application/vnd.google-apps.drawing':
			return 'image/svg+xml';
		default:
			return mimeType.startsWith('application/vnd.google-apps.') ? 'text/plain' : null;
	}
};

const toDriveEntry = (file: DriveApiFile, fallbackParentId: string): DriveEntry => {
	const isDirectory = file.mimeType === FOLDER_MIME;
	const mtimeMs = parseTimestamp(file.modifiedTime);
	const ctimeMs = parseTimestamp(file.createdTime ?? file.modifiedTime);
	const parsedSize = file.size != null ? Number(file.size) : 0;
	return {
		id: file.id,
		name: file.name,
		mimeType: file.mimeType,
		isDirectory,
		size: isDirectory ? 4096 : Number.isFinite(parsedSize) ? parsedSize : 0,
		mtimeMs,
		ctimeMs,
		modifiedTime: file.modifiedTime ?? new Date(mtimeMs).toISOString(),
		parentId: file.parents?.[0] ?? fallbackParentId,
	};
};

const toGuestStat = (entry: DriveEntry, relPath: string): GuestStat => {
	const mode = entry.isDirectory ? S_IFDIR | 0o755 : S_IFREG | 0o644;
	const size = entry.isDirectory ? 4096 : entry.size;
	return {
		isFile: !entry.isDirectory,
		isDirectory: entry.isDirectory,
		isSymlink: false,
		size,
		mtimeMs: entry.mtimeMs,
		atimeMs: entry.mtimeMs,
		ctimeMs: entry.ctimeMs,
		birthtimeMs: entry.ctimeMs,
		mode,
		uid: GUEST_UID,
		gid: GUEST_GID,
		nlink: entry.isDirectory ? 2 : 1,
		ino: hashString('gdrive:' + entry.id + ':' + relPath),
		dev: 7,
		rdev: 0,
		blksize: 4096,
		blocks: Math.ceil(size / 512),
	};
};

const rootStat = (): GuestStat => {
	const now = Date.now();
	return {
		isFile: false,
		isDirectory: true,
		isSymlink: false,
		size: 4096,
		mtimeMs: now,
		atimeMs: now,
		ctimeMs: now,
		birthtimeMs: now,
		mode: S_IFDIR | 0o755,
		uid: GUEST_UID,
		gid: GUEST_GID,
		nlink: 2,
		ino: hashString('gdrive:root'),
		dev: 7,
		rdev: 0,
		blksize: 4096,
		blocks: 8,
	};
};

const defaultPersisted = (): PersistedDriveState => ({
	accessToken: null,
	expiresAt: 0,
	clientId: DEFAULT_OAUTH_CLIENT_ID,
	email: null,
	displayName: null,
	mounted: false,
	syncEnabled: false,
	vibeosFolderId: null,
	startPageToken: null,
	lastSyncAt: null,
	quotaLimit: null,
	quotaUsage: null,
});

const loadPersistedState = (): PersistedDriveState => {
	const base = defaultPersisted();
	try {
		const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
		if (!raw) return base;
		const parsed = JSON.parse(raw) as Partial<PersistedDriveState>;
		return {
			accessToken: typeof parsed.accessToken === 'string' && parsed.accessToken ? parsed.accessToken : null,
			expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
			clientId:
				typeof parsed.clientId === 'string' && parsed.clientId.trim() && parsed.clientId.trim() !== LEGACY_PLACEHOLDER_CLIENT_ID
					? parsed.clientId.trim()
					: DEFAULT_OAUTH_CLIENT_ID,
			email: typeof parsed.email === 'string' ? parsed.email : null,
			displayName: typeof parsed.displayName === 'string' ? parsed.displayName : null,
			mounted: Boolean(parsed.mounted && parsed.accessToken),
			syncEnabled: Boolean(parsed.syncEnabled),
			vibeosFolderId: typeof parsed.vibeosFolderId === 'string' ? parsed.vibeosFolderId : null,
			startPageToken: typeof parsed.startPageToken === 'string' ? parsed.startPageToken : null,
			lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : null,
			quotaLimit: typeof parsed.quotaLimit === 'number' ? parsed.quotaLimit : null,
			quotaUsage: typeof parsed.quotaUsage === 'number' ? parsed.quotaUsage : null,
		};
	} catch {
		return base;
	}
};

const writeOpfsState = async (json: string): Promise<void> => {
	try {
		if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle(GDRIVE_STATE_FILE, { create: true });
		const writable = await handle.createWritable();
		await writable.write(json);
		await writable.close();
	} catch {
		// OPFS mirror is best-effort; localStorage holds the primary copy.
	}
};

const readOpfsState = async (): Promise<Partial<PersistedDriveState> | null> => {
	try {
		if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle(GDRIVE_STATE_FILE);
		const file = await handle.getFile();
		const text = await file.text();
		return JSON.parse(text) as Partial<PersistedDriveState>;
	} catch {
		return null;
	}
};

const isIgnoredHomePath = (path: string): boolean => {
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (
		name === INODE_SIDECAR_NAME ||
		name === '.vibeos-inodes.gen' ||
		name === '.dusk-metadata.json' ||
		name === GDRIVE_STATE_FILE ||
		name === '.TFS_STORE' ||
		name === '.vibeos-fs-tests'
	) {
		return true;
	}
	return path.startsWith('/.vibeos-fs-tests') || /^\/https?%3A%2F%2F/i.test(path);
};

export function extractOAuthTokenFromUrl(rawUrl: string): { accessToken?: string; expiresIn?: number; code?: string; error?: string } | null {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return null;
	}
	const hashParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
	const queryParams = url.searchParams;
	const error = hashParams.get('error') ?? queryParams.get('error');
	if (error) return { error };
	const accessToken = hashParams.get('access_token') ?? queryParams.get('access_token');
	if (accessToken) {
		const expiresRaw = hashParams.get('expires_in') ?? queryParams.get('expires_in');
		const expiresIn = expiresRaw ? Number(expiresRaw) : undefined;
		return { accessToken, expiresIn: Number.isFinite(expiresIn) ? expiresIn : undefined };
	}
	const code = queryParams.get('code') ?? hashParams.get('code');
	if (code) return { code };
	return null;
}

export function buildGoogleOAuthUrl(clientId: string, redirectUri: string, state: string): string {
	const params = new URLSearchParams({
		client_id: clientId || DEFAULT_OAUTH_CLIENT_ID,
		redirect_uri: redirectUri,
		response_type: 'token',
		scope: OAUTH_SCOPES,
		include_granted_scopes: 'true',
		prompt: 'select_account',
		state,
	});
	return 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
}

export class GoogleDriveManager implements DriveMountProvider {
	private state: PersistedDriveState;
	private syncStatus: 'idle' | 'syncing' | 'error' = 'idle';
	private lastError: string | null = null;
	private quota: { limit: number | null; usage: number | null } = { limit: null, usage: null };
	private readonly statusListeners = new Set<(status: GoogleDriveStatus) => void>();
	private readonly mountListeners = new Set<(mutation: DriveMountMutation) => void>();
	private readonly folderCache = new Map<string, FolderCacheEntry>();
	private readonly pathIndex = new Map<string, DriveEntry>();
	private readonly blobCache = new Map<string, BlobCacheEntry>();
	private blobCacheBytes = 0;
	private fetchOverride: FetchLike | null = null;
	private guestFs: GuestFsBackend | null = null;
	private unsubscribeGuestFs: (() => void) | null = null;
	private readonly dirtyPaths = new Set<string>();
	private syncTimer: ReturnType<typeof setTimeout> | null = null;
	private pollTimer: ReturnType<typeof setInterval> | null = null;
	private syncInFlight = false;
	private readonly suppressLocalPaths = new Map<string, number>();
	private readonly recentUploadMtimes = new Map<string, string>();
	private readonly homeRemoteIds = new Map<string, string>();

	constructor() {
		this.state = loadPersistedState();
		this.quota = { limit: this.state.quotaLimit, usage: this.state.quotaUsage };
		if (this.state.mounted && this.state.accessToken) {
			this.startChangesPoller();
		}
		void this.hydrateFromOpfs();
	}

	private async hydrateFromOpfs(): Promise<void> {
		if (this.state.accessToken) return;
		const opfs = await readOpfsState();
		if (!opfs?.accessToken) return;
		this.state = {
			...this.state,
			accessToken: opfs.accessToken,
			expiresAt: typeof opfs.expiresAt === 'number' ? opfs.expiresAt : 0,
			clientId: typeof opfs.clientId === 'string' && opfs.clientId ? opfs.clientId : this.state.clientId,
			email: typeof opfs.email === 'string' ? opfs.email : null,
			displayName: typeof opfs.displayName === 'string' ? opfs.displayName : null,
			mounted: Boolean(opfs.mounted),
			syncEnabled: Boolean(opfs.syncEnabled),
			vibeosFolderId: typeof opfs.vibeosFolderId === 'string' ? opfs.vibeosFolderId : null,
			startPageToken: typeof opfs.startPageToken === 'string' ? opfs.startPageToken : null,
			lastSyncAt: typeof opfs.lastSyncAt === 'number' ? opfs.lastSyncAt : null,
		};
		this.persist();
		if (this.state.mounted) this.startChangesPoller();
		this.emitStatus();
		this.emitMount({ type: 'refresh', path: '/' });
	}

	setFetchImplementation(fn: FetchLike | null): void {
		this.fetchOverride = fn;
	}

	attachGuestFs(persistent: GuestFsBackend): void {
		if (this.guestFs === persistent) return;
		this.unsubscribeGuestFs?.();
		this.guestFs = persistent;
		this.unsubscribeGuestFs = persistent.subscribe((mutation) => {
			if (!this.state.syncEnabled || !this.state.accessToken) return;
			const path = normalizeRel(mutation.path);
			if (isIgnoredHomePath(path)) return;
			const suppressedUntil = this.suppressLocalPaths.get(path);
			if (suppressedUntil && suppressedUntil > Date.now()) return;
			this.dirtyPaths.add(path);
			const prevPath = (mutation as { oldPath?: string; from?: string }).oldPath ?? (mutation as { from?: string }).from;
			if (prevPath) {
				const fromPath = normalizeRel(prevPath);
				if (!isIgnoredHomePath(fromPath)) this.dirtyPaths.add(fromPath);
			}
			this.scheduleDirtyFlush();
		});
		if (this.state.mounted && this.state.syncEnabled && this.state.accessToken) {
			void this.syncHomeNow().catch(() => {});
		}
	}

	getStatus(): GoogleDriveStatus {
		return {
			connected: Boolean(this.state.accessToken),
			mounted: Boolean(this.state.mounted && this.state.accessToken),
			email: this.state.email,
			displayName: this.state.displayName,
			syncEnabled: this.state.syncEnabled,
			syncStatus: this.syncStatus,
			lastSyncAt: this.state.lastSyncAt,
			lastError: this.lastError,
			clientId: this.state.clientId,
			vibeosFolderId: this.state.vibeosFolderId,
			quotaLimit: this.quota.limit ?? this.state.quotaLimit,
			quotaUsage: this.quota.usage ?? this.state.quotaUsage,
		};
	}

	isMounted(): boolean {
		return Boolean(this.state.mounted && this.state.accessToken);
	}

	subscribeStatus(listener: (status: GoogleDriveStatus) => void): () => void {
		this.statusListeners.add(listener);
		return () => this.statusListeners.delete(listener);
	}

	subscribe(listener: (mutation: DriveMountMutation) => void): () => void {
		this.mountListeners.add(listener);
		return () => this.mountListeners.delete(listener);
	}

	private emitStatus(): void {
		const snapshot = this.getStatus();
		for (const listener of this.statusListeners) {
			try {
				listener(snapshot);
			} catch {
				// isolate listener errors
			}
		}
	}

	private emitMount(mutation: DriveMountMutation): void {
		for (const listener of this.mountListeners) {
			try {
				listener(mutation);
			} catch {
				// isolate listener errors
			}
		}
	}

	private persist(): void {
		const json = JSON.stringify(this.state);
		try {
			if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, json);
		} catch {
			// storage quota or unavailable
		}
		void writeOpfsState(json);
	}

	private clearCaches(): void {
		this.folderCache.clear();
		this.pathIndex.clear();
		this.blobCache.clear();
		this.blobCacheBytes = 0;
	}

	setClientId(clientId: string): void {
		const trimmed = clientId.trim() || DEFAULT_OAUTH_CLIENT_ID;
		if (trimmed === this.state.clientId) return;
		this.state.clientId = trimmed;
		this.persist();
		this.emitStatus();
	}

	async setSyncEnabled(enabled: boolean): Promise<void> {
		this.state.syncEnabled = enabled;
		this.persist();
		this.emitStatus();
		if (enabled && this.state.accessToken) {
			await this.syncHomeNow();
		}
	}

	private async rawFetch(url: string, init: RequestInit): Promise<Response> {
		if (this.fetchOverride) return this.fetchOverride(url, init);
		const proxy = (globalThis as unknown as { __vibeosWispProxyFetch?: FetchLike }).__vibeosWispProxyFetch;
		if (typeof proxy === 'function') {
			try {
				return await proxy(url, init);
			} catch {
				// fall back to direct browser fetch when Stomp transport is unavailable
			}
		}
		return globalThis.fetch(url, init);
	}

	private async driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
		if (!this.state.accessToken) {
			throw new Error('Google Drive is not connected');
		}
		const headers: Record<string, string> = {
			...(init.headers as Record<string, string> | undefined),
			Authorization: 'Bearer ' + this.state.accessToken,
		};
		const res = await this.rawFetch(url, { ...init, headers });
		if (res.status === 401) {
			this.lastError = 'Google Drive session expired. Please sign in again.';
			this.syncStatus = 'error';
			this.emitStatus();
			throw new Error('Google Drive authentication expired (401)');
		}
		return res;
	}

	private async driveJson<T>(url: string, init: RequestInit = {}): Promise<T> {
		const res = await this.driveFetch(url, init);
		if (!res.ok) {
			const detail = await res.text().catch(() => '');
			throw new Error(`Google Drive API error ${res.status}: ${detail.slice(0, 240)}`);
		}
		return (await res.json()) as T;
	}

	async connectWithToken(
		accessToken: string,
		options: { expiresIn?: number; syncEnabled?: boolean; clientId?: string } = {}
	): Promise<GoogleDriveStatus> {
		const token = accessToken.trim();
		if (!token) throw new Error('Access token is required');
		this.state.accessToken = token;
		this.state.expiresAt = options.expiresIn ? Date.now() + options.expiresIn * 1000 : 0;
		if (options.clientId?.trim()) this.state.clientId = options.clientId.trim();
		if (options.syncEnabled !== undefined) this.state.syncEnabled = options.syncEnabled;
		this.lastError = null;
		this.syncStatus = 'idle';
		this.clearCaches();

		// Validate token and load account metadata + storage quota.
		try {
			const about = await this.driveJson<{
				user?: { displayName?: string; emailAddress?: string };
				storageQuota?: { limit?: string; usage?: string };
			}>(`${DRIVE_API}/about?fields=${encodeURIComponent('user(displayName,emailAddress),storageQuota(limit,usage)')}`);
			this.state.email = about.user?.emailAddress ?? null;
			this.state.displayName = about.user?.displayName ?? null;
			this.quota = {
				limit: about.storageQuota?.limit ? Number(about.storageQuota.limit) : null,
				usage: about.storageQuota?.usage ? Number(about.storageQuota.usage) : null,
			};
			this.state.quotaLimit = this.quota.limit;
			this.state.quotaUsage = this.quota.usage;
		} catch (error) {
			this.state.accessToken = null;
			this.state.mounted = false;
			this.lastError = error instanceof Error ? error.message : String(error);
			this.syncStatus = 'error';
			this.persist();
			this.emitStatus();
			throw error;
		}

		this.state.mounted = true;
		if (!this.state.startPageToken) {
			try {
				const tokenRes = await this.driveJson<{ startPageToken: string }>(`${DRIVE_API}/changes/startPageToken`);
				this.state.startPageToken = tokenRes.startPageToken;
			} catch {
				// changes poller will retry fetching startPageToken
			}
		}
		this.persist();
		this.startChangesPoller();
		this.emitStatus();
		this.emitMount({ type: 'refresh', path: '/' });

		if (this.state.syncEnabled) {
			void this.syncHomeNow().catch(() => {});
		}
		return this.getStatus();
	}

	async mountDrive(): Promise<boolean> {
		if (!this.state.accessToken) return false;
		this.state.mounted = true;
		this.lastError = null;
		this.persist();
		this.startChangesPoller();
		this.emitStatus();
		this.emitMount({ type: 'refresh', path: '/' });
		return true;
	}

	unmountDrive(): void {
		if (!this.state.mounted) return;
		this.state.mounted = false;
		this.stopChangesPoller();
		this.clearCaches();
		this.persist();
		this.emitStatus();
		this.emitMount({ type: 'refresh', path: '/' });
	}

	disconnectDrive(): void {
		this.stopChangesPoller();
		if (this.syncTimer) {
			clearTimeout(this.syncTimer);
			this.syncTimer = null;
		}
		this.dirtyPaths.clear();
		this.homeRemoteIds.clear();
		this.clearCaches();
		const preservedClientId = this.state.clientId;
		this.state = { ...defaultPersisted(), clientId: preservedClientId };
		this.syncStatus = 'idle';
		this.lastError = null;
		this.quota = { limit: null, usage: null };
		this.persist();
		this.emitStatus();
		this.emitMount({ type: 'refresh', path: '/' });
	}

	// Launch Google OAuth in a proxied Stomp window (or browser popup) and resolve
	// automatically once the redirect URL delivers #access_token=...
	launchOAuthFlow(options: { clientId?: string; syncEnabled?: boolean } = {}): {
		promise: Promise<GoogleDriveStatus>;
		cancel: () => void;
		authUrl: string;
	} {
		const clientId = options.clientId?.trim() || this.state.clientId || DEFAULT_OAUTH_CLIENT_ID;
		this.setClientId(clientId);
		const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://vibeos.fracit.al';
		const redirectUri = origin + '/oauth/gdrive-callback';
		const stateNonce = 'vibeos-gdrive-' + Math.random().toString(36).slice(2, 12);
		const authUrl = buildGoogleOAuthUrl(clientId, redirectUri, stateNonce);

		let cancelled = false;
		let cleanup: (() => void) | null = null;

		const promise = new Promise<GoogleDriveStatus>((resolve, reject) => {
			if (typeof window === 'undefined') {
				reject(new Error('OAuth browser flow requires a window environment'));
				return;
			}
			const popup = window.open(authUrl, 'vibeos_gdrive_oauth', 'width=520,height=660,menubar=no,toolbar=no,status=no');
			if (!popup) {
				reject(new Error('Popup blocked. Allow popups or paste an OAuth access token under Advanced.'));
				return;
			}

			const finish = (err?: Error, status?: GoogleDriveStatus): void => {
				if (cleanup) {
					const fn = cleanup;
					cleanup = null;
					fn();
				}
				if (err) reject(err);
				else if (status) resolve(status);
			};

			const handleUrl = (candidateUrl: string): boolean => {
				const parsed = extractOAuthTokenFromUrl(candidateUrl);
				if (!parsed) return false;
				if (parsed.error) {
					finish(new Error('Google OAuth failed: ' + parsed.error));
					return true;
				}
				if (parsed.accessToken) {
					void this.connectWithToken(parsed.accessToken, {
						expiresIn: parsed.expiresIn,
						syncEnabled: options.syncEnabled,
						clientId,
					}).then(
						(status) => finish(undefined, status),
						(err: unknown) => finish(err instanceof Error ? err : new Error(String(err)))
					);
					return true;
				}
				return false;
			};

			const onPayload = (data: { type?: string; url?: string; accessToken?: string; expiresIn?: number; error?: string } | null): void => {
				if (cancelled || !data || typeof data !== 'object') return;
				if (data.type === 'vibeos-gdrive-oauth') {
					if (typeof data.error === 'string' && data.error) {
						finish(new Error('Google OAuth failed: ' + data.error));
						return;
					}
					if (typeof data.accessToken === 'string' && data.accessToken) {
						void this.connectWithToken(data.accessToken, {
							expiresIn: data.expiresIn,
							syncEnabled: options.syncEnabled,
							clientId,
						}).then(
							(status) => finish(undefined, status),
							(err: unknown) => finish(err instanceof Error ? err : new Error(String(err)))
						);
						return;
					}
				}
				if (typeof data.url === 'string' && (data.url.includes('access_token=') || data.url.includes('error='))) {
					handleUrl(data.url);
				}
			};

			const onMessage = (event: MessageEvent): void => {
				onPayload(event.data as { type?: string; url?: string; accessToken?: string; expiresIn?: number; error?: string } | null);
			};

			const OAUTH_RESULT_KEY = 'vibeos.gdrive.oauth.result';
			try { localStorage.removeItem(OAUTH_RESULT_KEY); } catch { /* ignore */ }

			let bc: BroadcastChannel | null = null;
			try {
				if (typeof BroadcastChannel === 'function') {
					bc = new BroadcastChannel('vibeos-gdrive-oauth');
					bc.onmessage = (ev) => onPayload(ev.data as { type?: string; url?: string; accessToken?: string; expiresIn?: number; error?: string } | null);
				}
			} catch {
				bc = null;
			}

			const onStorage = (event: StorageEvent): void => {
				if (event.key !== OAUTH_RESULT_KEY || !event.newValue) return;
				try {
					onPayload(JSON.parse(event.newValue));
				} catch { /* ignore */ }
			};

			window.addEventListener('message', onMessage);
			window.addEventListener('storage', onStorage);
			const startedAt = Date.now();
			const timer = setInterval(() => {
				if (cancelled) return;
				try {
					const stored = localStorage.getItem(OAUTH_RESULT_KEY);
					if (stored) {
						localStorage.removeItem(OAUTH_RESULT_KEY);
						onPayload(JSON.parse(stored));
						return;
					}
				} catch { /* ignore */ }
				// Note: under COOP same-origin (required for SharedArrayBuffer), popup.closed
				// becomes true immediately when the popup navigates to accounts.google.com.
				// Never reject early on popup.closed; rely on BroadcastChannel/localStorage
				// callback and a generous 5-minute timeout instead.
				if (Date.now() - startedAt > 5 * 60 * 1000) {
					finish(new Error('Google sign-in timed out after 5 minutes.'));
					return;
				}
				try {
					const href = popup.location.href;
					if (href && (href.includes('access_token=') || href.includes('error='))) {
						if (handleUrl(href)) {
							try {
								popup.close();
							} catch {
								// ignore close failure
							}
						}
					}
				} catch {
					// Cross-origin while user is on accounts.google.com; keep waiting for callback.
				}
			}, 350);

			cleanup = () => {
				clearInterval(timer);
				window.removeEventListener('message', onMessage);
				window.removeEventListener('storage', onStorage);
				try { bc?.close(); } catch { /* ignore */ }
				try {
					if (!popup.closed) popup.close();
				} catch {
					// ignore
				}
			};
		});

		return {
			promise,
			authUrl,
			cancel: () => {
				cancelled = true;
				cleanup?.();
				cleanup = null;
			},
		};
	}

	// Compute a storage breakdown by file type across Drive for the stacked usage meter.
	async getStorageBreakdown(): Promise<DriveStorageBreakdown> {
		const cats: Record<DriveStorageCategory['id'], DriveStorageCategory> = {
			videos: { id: 'videos', label: 'Videos', color: '#e01b24', bytes: 0, count: 0 },
			images: { id: 'images', label: 'Images', color: '#e5a50a', bytes: 0, count: 0 },
			documents: { id: 'documents', label: 'Documents', color: '#3584e4', bytes: 0, count: 0 },
			audio: { id: 'audio', label: 'Audio', color: '#9141ac', bytes: 0, count: 0 },
			archives: { id: 'archives', label: 'Archives', color: '#2ec27e', bytes: 0, count: 0 },
			other: { id: 'other', label: 'Other', color: '#77767b', bytes: 0, count: 0 },
		};
		const classify = (mime: string, name: string): DriveStorageCategory['id'] => {
			const m = (mime || '').toLowerCase();
			const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
			if (m.startsWith('video/') || ['mp4', 'mkv', 'webm', 'mov', 'avi'].includes(ext)) return 'videos';
			if (m.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) return 'images';
			if (m.startsWith('audio/') || ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(ext)) return 'audio';
			if (
				m.includes('zip') || m.includes('tar') || m.includes('gzip') || m.includes('7z') || m.includes('rar') ||
				m === 'application/wasm' || ['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz', 'iso', 'img', 'wasm'].includes(ext)
			) return 'archives';
			if (
				m.startsWith('text/') || m === 'application/pdf' || m.startsWith('application/vnd.google-apps.') ||
				m.includes('document') || m.includes('spreadsheet') || m.includes('presentation') || m.includes('json') ||
				['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'json', 'ts', 'js', 'py', 'c', 'rs'].includes(ext)
			) return 'documents';
			return 'other';
		};

		let pageToken: string | undefined;
		let scannedPages = 0;
		let totalBytes = 0;
		do {
			const params = new URLSearchParams({
				q: `trashed = false and mimeType != '${FOLDER_MIME}'`,
				fields: 'nextPageToken,files(name,mimeType,size)',
				pageSize: '1000',
			});
			if (pageToken) params.set('pageToken', pageToken);
			const data = await this.driveJson<{ files?: Array<{ name?: string; mimeType?: string; size?: string }>; nextPageToken?: string }>(
				`${DRIVE_API}/files?${params.toString()}`
			);
			for (const file of data.files ?? []) {
				const size = file.size ? Number(file.size) : 0;
				if (!Number.isFinite(size) || size <= 0) continue;
				const bucket = classify(file.mimeType ?? '', file.name ?? '');
				cats[bucket].bytes += size;
				cats[bucket].count += 1;
				totalBytes += size;
			}
			pageToken = data.nextPageToken;
			scannedPages++;
		} while (pageToken && scannedPages < 4);

		const quotaUsage = this.quota.usage ?? this.state.quotaUsage;
		const effectiveUsed = Math.max(totalBytes, quotaUsage ?? 0);
		if (effectiveUsed > totalBytes) {
			cats.other.bytes += effectiveUsed - totalBytes;
		}
		const categories = Object.values(cats)
			.filter((c) => c.bytes > 0)
			.sort((a, b) => b.bytes - a.bytes);
		return {
			totalUsed: effectiveUsed,
			quotaLimit: this.quota.limit ?? this.state.quotaLimit,
			categories,
		};
	}

	// ---- Drive v3 folder & file primitives ----

	private async listFolderById(folderId: string, force = false): Promise<DriveEntry[]> {
		const cached = this.folderCache.get(folderId);
		if (!force && cached && Date.now() - cached.fetchedAt < FOLDER_CACHE_TTL_MS) {
			return cached.children;
		}
		const children: DriveEntry[] = [];
		let pageToken: string | undefined;
		do {
			const params = new URLSearchParams({
				q: `'${escapeDriveQuery(folderId)}' in parents and trashed = false`,
				fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,parents)',
				pageSize: '1000',
				orderBy: 'folder,name',
			});
			if (pageToken) params.set('pageToken', pageToken);
			const data = await this.driveJson<{ files?: DriveApiFile[]; nextPageToken?: string }>(
				`${DRIVE_API}/files?${params.toString()}`
			);
			for (const file of data.files ?? []) {
				children.push(toDriveEntry(file, folderId));
			}
			pageToken = data.nextPageToken;
		} while (pageToken);

		this.folderCache.set(folderId, { fetchedAt: Date.now(), children });
		return children;
	}

	private async resolvePathEntry(relPath: string, force = false): Promise<DriveEntry | null> {
		const norm = normalizeRel(relPath);
		if (norm === '/') return null;
		if (!force) {
			const existing = this.pathIndex.get(norm);
			if (existing) return existing;
		}
		const parts = norm.slice(1).split('/');
		let parentId = 'root';
		let currentPath = '';
		let matched: DriveEntry | null = null;
		for (const part of parts) {
			currentPath += '/' + part;
			const children = await this.listFolderById(parentId, force);
			for (const child of children) {
				this.pathIndex.set(joinRel(currentPath.slice(0, currentPath.lastIndexOf('/')) || '/', child.name), child);
			}
			const found = children.find((entry) => entry.name === part) ?? null;
			if (!found) return null;
			matched = found;
			this.pathIndex.set(currentPath, found);
			parentId = found.id;
		}
		return matched;
	}

	private async resolveParentId(relPath: string): Promise<{ parentId: string; parentPath: string; name: string }> {
		const { parent, name } = splitRel(relPath);
		if (parent === '/') return { parentId: 'root', parentPath: '/', name };
		const parentEntry = await this.resolvePathEntry(parent);
		if (!parentEntry) throw fsError('ENOENT', 'open', GDRIVE_MOUNT_PATH + relPath);
		if (!parentEntry.isDirectory) throw fsError('ENOTDIR', 'open', GDRIVE_MOUNT_PATH + relPath);
		return { parentId: parentEntry.id, parentPath: parent, name };
	}

	private invalidateFolder(folderId: string, parentPath?: string): void {
		this.folderCache.delete(folderId);
		if (parentPath) {
			const prefix = parentPath === '/' ? '/' : parentPath + '/';
			for (const key of this.pathIndex.keys()) {
				if (key === parentPath || key.startsWith(prefix)) this.pathIndex.delete(key);
			}
		}
	}

	private cacheBlob(fileId: string, modifiedTime: string, bytes: Uint8Array): void {
		const existing = this.blobCache.get(fileId);
		if (existing) this.blobCacheBytes -= existing.bytes.byteLength;
		if (bytes.byteLength > BLOB_CACHE_MAX_BYTES) return;
		this.blobCache.set(fileId, { modifiedTime, bytes, touchedAt: Date.now() });
		this.blobCacheBytes += bytes.byteLength;
		while (this.blobCacheBytes > BLOB_CACHE_MAX_BYTES && this.blobCache.size > 1) {
			let oldestKey: string | null = null;
			let oldestTime = Infinity;
			for (const [key, value] of this.blobCache) {
				if (value.touchedAt < oldestTime) {
					oldestTime = value.touchedAt;
					oldestKey = key;
				}
			}
			if (!oldestKey) break;
			const dropped = this.blobCache.get(oldestKey);
			if (dropped) this.blobCacheBytes -= dropped.bytes.byteLength;
			this.blobCache.delete(oldestKey);
		}
	}

	private async downloadById(entry: DriveEntry): Promise<Uint8Array> {
		const cached = this.blobCache.get(entry.id);
		if (cached && cached.modifiedTime === entry.modifiedTime) {
			cached.touchedAt = Date.now();
			return cached.bytes.slice();
		}
		const exportMime = workspaceExportMime(entry.mimeType);
		const url = exportMime
			? `${DRIVE_API}/files/${encodeURIComponent(entry.id)}/export?mimeType=${encodeURIComponent(exportMime)}`
			: `${DRIVE_API}/files/${encodeURIComponent(entry.id)}?alt=media`;
		const res = await this.driveFetch(url);
		if (!res.ok) {
			throw fsError(res.status === 404 ? 'ENOENT' : 'EIO', 'read', GDRIVE_MOUNT_PATH + '/' + entry.name);
		}
		const bytes = new Uint8Array(await res.arrayBuffer());
		this.cacheBlob(entry.id, entry.modifiedTime, bytes);
		return bytes.slice();
	}

	private async createFolderById(name: string, parentId: string): Promise<DriveEntry> {
		const data = await this.driveJson<DriveApiFile>(
			`${DRIVE_API}/files?fields=${encodeURIComponent('id,name,mimeType,size,modifiedTime,createdTime,parents')}`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
			}
		);
		this.folderCache.delete(parentId);
		return toDriveEntry(data, parentId);
	}

	private async uploadFileById(
		name: string,
		parentId: string,
		bytes: Uint8Array,
		existingFileId?: string,
		mimeType = 'application/octet-stream'
	): Promise<DriveEntry> {
		const fields = encodeURIComponent('id,name,mimeType,size,modifiedTime,createdTime,parents');
		let data: DriveApiFile;
		if (existingFileId) {
			data = await this.driveJson<DriveApiFile>(
				`${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFileId)}?uploadType=media&fields=${fields}`,
				{
					method: 'PATCH',
					headers: { 'Content-Type': mimeType },
					body: bytes as unknown as BodyInit,
				}
			);
		} else {
			const boundary = 'vibeos_drive_boundary_' + Math.random().toString(36).slice(2);
			const metaPart = encoder.encode(
				`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
				JSON.stringify({ name, parents: [parentId] }) +
				`\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
			);
			const closing = encoder.encode(`\r\n--${boundary}--`);
			const body = new Uint8Array(metaPart.length + bytes.length + closing.length);
			body.set(metaPart, 0);
			body.set(bytes, metaPart.length);
			body.set(closing, metaPart.length + bytes.length);
			data = await this.driveJson<DriveApiFile>(
				`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=${fields}`,
				{
					method: 'POST',
					headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
					body: body as unknown as BodyInit,
				}
			);
		}
		const entry = toDriveEntry(data, parentId);
		this.recentUploadMtimes.set(entry.id, entry.modifiedTime);
		this.cacheBlob(entry.id, entry.modifiedTime, bytes.slice());
		this.folderCache.delete(parentId);
		return entry;
	}

	// ---- DriveMountProvider (/mnt/gdrive) ----

	async stat(relPath: string): Promise<GuestStat> {
		if (!this.isMounted()) throw fsError('ENOENT', 'stat', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		if (norm === '/') return rootStat();
		const entry = await this.resolvePathEntry(norm);
		if (!entry) throw fsError('ENOENT', 'stat', GDRIVE_MOUNT_PATH + norm);
		return toGuestStat(entry, norm);
	}

	async readdir(relPath: string): Promise<string[]> {
		if (!this.isMounted()) throw fsError('ENOENT', 'scandir', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		let folderId = 'root';
		if (norm !== '/') {
			const entry = await this.resolvePathEntry(norm);
			if (!entry) throw fsError('ENOENT', 'scandir', GDRIVE_MOUNT_PATH + norm);
			if (!entry.isDirectory) throw fsError('ENOTDIR', 'scandir', GDRIVE_MOUNT_PATH + norm);
			folderId = entry.id;
		}
		const children = await this.listFolderById(folderId);
		for (const child of children) {
			this.pathIndex.set(joinRel(norm, child.name), child);
		}
		return children.map((child) => child.name);
	}

	async readFileBytes(relPath: string): Promise<Uint8Array> {
		if (!this.isMounted()) throw fsError('ENOENT', 'open', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		if (norm === '/') throw fsError('EISDIR', 'open', GDRIVE_MOUNT_PATH);
		const entry = await this.resolvePathEntry(norm);
		if (!entry) throw fsError('ENOENT', 'open', GDRIVE_MOUNT_PATH + norm);
		if (entry.isDirectory) throw fsError('EISDIR', 'open', GDRIVE_MOUNT_PATH + norm);
		return this.downloadById(entry);
	}

	async writeFileBytes(relPath: string, bytes: Uint8Array): Promise<void> {
		if (!this.isMounted()) throw fsError('EROFS', 'open', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		if (norm === '/') throw fsError('EISDIR', 'open', GDRIVE_MOUNT_PATH);
		const { parentId, parentPath, name } = await this.resolveParentId(norm);
		const existing = await this.resolvePathEntry(norm);
		if (existing?.isDirectory) throw fsError('EISDIR', 'open', GDRIVE_MOUNT_PATH + norm);
		const saved = await this.uploadFileById(name, parentId, bytes, existing?.id);
		this.invalidateFolder(parentId, parentPath);
		this.pathIndex.set(norm, saved);
		this.emitMount({ type: 'write', path: norm });
	}

	async mkdir(relPath: string, recursive = false): Promise<void> {
		if (!this.isMounted()) throw fsError('EROFS', 'mkdir', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		if (norm === '/') {
			if (recursive) return;
			throw fsError('EEXIST', 'mkdir', GDRIVE_MOUNT_PATH);
		}
		const existing = await this.resolvePathEntry(norm);
		if (existing) {
			if (recursive && existing.isDirectory) return;
			throw fsError('EEXIST', 'mkdir', GDRIVE_MOUNT_PATH + norm);
		}
		if (recursive) {
			const parts = norm.slice(1).split('/');
			let cur = '';
			let parentId = 'root';
			for (const part of parts) {
				cur += '/' + part;
				let found = await this.resolvePathEntry(cur);
				if (!found) {
					found = await this.createFolderById(part, parentId);
					this.pathIndex.set(cur, found);
				} else if (!found.isDirectory) {
					throw fsError('EEXIST', 'mkdir', GDRIVE_MOUNT_PATH + cur);
				}
				parentId = found.id;
			}
			this.emitMount({ type: 'mkdir', path: norm });
			return;
		}
		const { parentId, parentPath, name } = await this.resolveParentId(norm);
		const created = await this.createFolderById(name, parentId);
		this.invalidateFolder(parentId, parentPath);
		this.pathIndex.set(norm, created);
		this.emitMount({ type: 'mkdir', path: norm });
	}

	async rm(relPath: string, recursive = false): Promise<void> {
		if (!this.isMounted()) throw fsError('EROFS', 'rm', GDRIVE_MOUNT_PATH + relPath);
		const norm = normalizeRel(relPath);
		if (norm === '/') throw fsError('EBUSY', 'rm', GDRIVE_MOUNT_PATH);
		const entry = await this.resolvePathEntry(norm);
		if (!entry) throw fsError('ENOENT', 'rm', GDRIVE_MOUNT_PATH + norm);
		if (entry.isDirectory && !recursive) {
			const children = await this.listFolderById(entry.id, true);
			if (children.length > 0) throw fsError('ENOTEMPTY', 'rm', GDRIVE_MOUNT_PATH + norm);
		}
		const res = await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(entry.id)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ trashed: true }),
		});
		if (!res.ok) throw fsError('EIO', 'rm', GDRIVE_MOUNT_PATH + norm);
		this.blobCache.delete(entry.id);
		const { parent } = splitRel(norm);
		this.invalidateFolder(entry.parentId, parent);
		this.pathIndex.delete(norm);
		this.emitMount({ type: 'rm', path: norm });
	}

	async rename(fromRel: string, toRel: string, noReplace = false): Promise<void> {
		if (!this.isMounted()) throw fsError('EROFS', 'rename', GDRIVE_MOUNT_PATH + fromRel);
		const srcNorm = normalizeRel(fromRel);
		const dstNorm = normalizeRel(toRel);
		if (srcNorm === dstNorm) return;
		const src = await this.resolvePathEntry(srcNorm);
		if (!src) throw fsError('ENOENT', 'rename', GDRIVE_MOUNT_PATH + srcNorm);
		const existingDst = await this.resolvePathEntry(dstNorm);
		if (existingDst) {
			if (noReplace) throw fsError('EEXIST', 'rename', GDRIVE_MOUNT_PATH + dstNorm);
			await this.rm(dstNorm, true);
		}
		const dstParent = await this.resolveParentId(dstNorm);
		const params = new URLSearchParams({
			fields: 'id,name,mimeType,size,modifiedTime,createdTime,parents',
		});
		if (dstParent.parentId !== src.parentId) {
			params.set('addParents', dstParent.parentId);
			params.set('removeParents', src.parentId);
		}
		const updated = await this.driveJson<DriveApiFile>(
			`${DRIVE_API}/files/${encodeURIComponent(src.id)}?${params.toString()}`,
			{
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: dstParent.name }),
			}
		);
		const srcParent = splitRel(srcNorm).parent;
		this.invalidateFolder(src.parentId, srcParent);
		this.invalidateFolder(dstParent.parentId, dstParent.parentPath);
		this.pathIndex.delete(srcNorm);
		this.pathIndex.set(dstNorm, toDriveEntry(updated, dstParent.parentId));
		this.emitMount({ type: 'rename', path: dstNorm });
	}

	async statfs(): Promise<GuestStatFs> {
		const total = this.quota.limit;
		const used = this.quota.usage ?? 0;
		const free = total !== null ? Math.max(0, total - used) : null;
		return {
			type: 'fuse.drivefs',
			totalBytes: total,
			freeBytes: free,
			availableBytes: free,
			usedBytes: used,
			filesystemId: 'gdrive',
			maxNameLength: 255,
			capacityScope: 'mount',
		};
	}

	// ---- Real-time /home/user <-> vibeOS/ sync engine ----

	private async ensureVibeosFolderId(): Promise<string> {
		if (this.state.vibeosFolderId) return this.state.vibeosFolderId;
		const rootChildren = await this.listFolderById('root', true);
		const existing = rootChildren.find((entry) => entry.isDirectory && entry.name === VIBEOS_ROOT_FOLDER);
		if (existing) {
			this.state.vibeosFolderId = existing.id;
			this.persist();
			return existing.id;
		}
		const created = await this.createFolderById(VIBEOS_ROOT_FOLDER, 'root');
		this.state.vibeosFolderId = created.id;
		this.persist();
		return created.id;
	}

	private async ensureRemoteDirPath(relDir: string, vibeosId: string): Promise<string> {
		const norm = normalizeRel(relDir);
		if (norm === '/') return vibeosId;
		const cachedId = this.homeRemoteIds.get(norm);
		if (cachedId) return cachedId;
		const parts = norm.slice(1).split('/');
		let parentId = vibeosId;
		let cur = '';
		for (const part of parts) {
			cur += '/' + part;
			const known = this.homeRemoteIds.get(cur);
			if (known) {
				parentId = known;
				continue;
			}
			const children = await this.listFolderById(parentId);
			let found = children.find((entry) => entry.isDirectory && entry.name === part);
			if (!found) found = await this.createFolderById(part, parentId);
			this.homeRemoteIds.set(cur, found.id);
			parentId = found.id;
		}
		return parentId;
	}

	private async buildSidecarPayload(): Promise<Uint8Array> {
		const inodes: Record<string, SidecarInode> = {};
		if (this.guestFs) {
			const map = await this.guestFs.inodes();
			for (const [path, inode] of map) {
				const norm = normalizeRel(path);
				if (isIgnoredHomePath(norm)) continue;
				inodes[norm] = {
					mode: inode.mode,
					uid: inode.uid,
					gid: inode.gid,
					...(inode.mtimeMs !== undefined ? { mtimeMs: inode.mtimeMs } : {}),
					...(inode.target !== undefined ? { target: inode.target } : {}),
				};
			}
		}
		const doc: SidecarDocument = { version: 1, updatedAt: Date.now(), inodes };
		return encoder.encode(JSON.stringify(doc, null, 2));
	}

	private async pushSidecar(vibeosId: string): Promise<void> {
		const children = await this.listFolderById(vibeosId);
		const existing = children.find((entry) => !entry.isDirectory && entry.name === INODE_SIDECAR_NAME);
		const payload = await this.buildSidecarPayload();
		await this.uploadFileById(INODE_SIDECAR_NAME, vibeosId, payload, existing?.id, 'application/json');
	}

	private async applyRemoteSidecar(vibeosId: string): Promise<void> {
		if (!this.guestFs) return;
		const children = await this.listFolderById(vibeosId);
		const sidecar = children.find((entry) => !entry.isDirectory && entry.name === INODE_SIDECAR_NAME);
		if (!sidecar) return;
		try {
			const bytes = await this.downloadById(sidecar);
			const parsed = JSON.parse(decoder.decode(bytes)) as Partial<SidecarDocument>;
			if (!parsed.inodes || typeof parsed.inodes !== 'object') return;
			for (const [path, meta] of Object.entries(parsed.inodes)) {
				if (isIgnoredHomePath(path)) continue;
				this.suppressLocalPaths.set(path, Date.now() + 2500);
				if (meta.target) {
					const exists = await this.guestFs.exists(path);
					if (!exists) {
						await this.guestFs.symlink(meta.target, path).catch(() => {});
					}
					continue;
				}
				const exists = await this.guestFs.exists(path);
				if (!exists) continue;
				if (typeof meta.mode === 'number') {
					await this.guestFs.chmod(path, meta.mode & 0o7777).catch(() => {});
				}
				if (typeof meta.mtimeMs === 'number') {
					await this.guestFs.utimes(path, meta.mtimeMs, meta.mtimeMs).catch(() => {});
				}
			}
		} catch {
			// malformed or unreadable sidecar does not abort sync
		}
	}

	private async pushLocalPath(relPath: string, vibeosId: string): Promise<void> {
		if (!this.guestFs || isIgnoredHomePath(relPath)) return;
		const exists = await this.guestFs.exists(relPath);
		const { parent, name } = splitRel(relPath);
		if (!name) return;
		if (!exists) {
			const parentId = await this.ensureRemoteDirPath(parent, vibeosId);
			const children = await this.listFolderById(parentId);
			const remote = children.find((entry) => entry.name === name);
			if (remote) {
				await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(remote.id)}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ trashed: true }),
				});
				this.folderCache.delete(parentId);
				this.homeRemoteIds.delete(relPath);
			}
			return;
		}
		const stat = await this.guestFs.lstat(relPath);
		if (stat.isSymlink) {
			// Symlinks are persisted via .vibeos-inodes.json sidecar.
			return;
		}
		const parentId = await this.ensureRemoteDirPath(parent, vibeosId);
		const children = await this.listFolderById(parentId);
		const existing = children.find((entry) => entry.name === name);
		if (stat.isDirectory) {
			if (!existing) {
				const created = await this.createFolderById(name, parentId);
				this.homeRemoteIds.set(relPath, created.id);
			} else {
				this.homeRemoteIds.set(relPath, existing.id);
			}
			return;
		}
		const bytes = await this.guestFs.readFileBytes(relPath);
		const uploaded = await this.uploadFileById(name, parentId, bytes, existing?.id);
		this.homeRemoteIds.set(relPath, uploaded.id);
	}

	private scheduleDirtyFlush(): void {
		if (this.syncTimer) clearTimeout(this.syncTimer);
		this.syncTimer = setTimeout(() => {
			this.syncTimer = null;
			void this.flushDirtyPaths();
		}, SYNC_DEBOUNCE_MS);
	}

	private async flushDirtyPaths(): Promise<void> {
		if (this.syncInFlight || !this.dirtyPaths.size || !this.state.syncEnabled || !this.state.accessToken) return;
		const batch = [...this.dirtyPaths];
		this.dirtyPaths.clear();
		this.syncInFlight = true;
		this.syncStatus = 'syncing';
		this.lastError = null;
		this.emitStatus();
		try {
			const vibeosId = await this.ensureVibeosFolderId();
			for (const relPath of batch) {
				await this.pushLocalPath(relPath, vibeosId);
			}
			await this.pushSidecar(vibeosId);
			this.state.lastSyncAt = Date.now();
			this.syncStatus = 'idle';
			this.persist();
		} catch (error) {
			this.lastError = error instanceof Error ? error.message : String(error);
			this.syncStatus = 'error';
		} finally {
			this.syncInFlight = false;
			this.emitStatus();
			if (this.dirtyPaths.size) this.scheduleDirtyFlush();
		}
	}

	async syncHomeNow(): Promise<void> {
		if (!this.state.accessToken || !this.guestFs) return;
		if (this.syncInFlight) return;
		this.syncInFlight = true;
		this.syncStatus = 'syncing';
		this.lastError = null;
		this.emitStatus();
		try {
			const vibeosId = await this.ensureVibeosFolderId();
			await this.syncDirectoryPair('/', vibeosId);
			await this.applyRemoteSidecar(vibeosId);
			await this.pushSidecar(vibeosId);
			this.state.lastSyncAt = Date.now();
			this.syncStatus = 'idle';
			this.persist();
		} catch (error) {
			this.lastError = error instanceof Error ? error.message : String(error);
			this.syncStatus = 'error';
			throw error;
		} finally {
			this.syncInFlight = false;
			this.emitStatus();
		}
	}

	private async syncDirectoryPair(localRelDir: string, remoteFolderId: string): Promise<void> {
		if (!this.guestFs) return;
		const localNames = (await this.guestFs.readdir(localRelDir).catch(() => [])).filter(
			(name) => !isIgnoredHomePath(joinRel(localRelDir, name))
		);
		const remoteEntries = (await this.listFolderById(remoteFolderId, true)).filter(
			(entry) => !(localRelDir === '/' && entry.name === INODE_SIDECAR_NAME)
		);
		const remoteByName = new Map(remoteEntries.map((entry) => [entry.name, entry]));
		const localSet = new Set(localNames);

		// Push local -> remote (create missing or update newer).
		for (const name of localNames) {
			const childRel = joinRel(localRelDir, name);
			const stat = await this.guestFs.lstat(childRel).catch(() => null);
			if (!stat || stat.isSymlink) continue;
			const remote = remoteByName.get(name);
			if (stat.isDirectory) {
				let dirId = remote?.isDirectory ? remote.id : undefined;
				if (!dirId) {
					const created = await this.createFolderById(name, remoteFolderId);
					dirId = created.id;
				}
				this.homeRemoteIds.set(childRel, dirId);
				await this.syncDirectoryPair(childRel, dirId);
			} else if (!remote || stat.mtimeMs > remote.mtimeMs + 1000) {
				const bytes = await this.guestFs.readFileBytes(childRel);
				const uploaded = await this.uploadFileById(name, remoteFolderId, bytes, remote?.id);
				this.homeRemoteIds.set(childRel, uploaded.id);
			} else {
				this.homeRemoteIds.set(childRel, remote.id);
				if (remote.mtimeMs > stat.mtimeMs + 1000) {
					const bytes = await this.downloadById(remote);
					this.suppressLocalPaths.set(childRel, Date.now() + 2500);
					await this.guestFs.writeFileBytes(childRel, bytes);
				}
			}
		}

		// Pull remote-only entries -> local OPFS.
		for (const remote of remoteEntries) {
			if (localSet.has(remote.name)) continue;
			const childRel = joinRel(localRelDir, remote.name);
			this.homeRemoteIds.set(childRel, remote.id);
			this.suppressLocalPaths.set(childRel, Date.now() + 2500);
			if (remote.isDirectory) {
				await this.guestFs.mkdir(childRel, { recursive: true });
				await this.syncDirectoryPair(childRel, remote.id);
			} else {
				const bytes = await this.downloadById(remote);
				await this.guestFs.writeFileBytes(childRel, bytes);
			}
		}
	}

	private startChangesPoller(): void {
		if (this.pollTimer) return;
		this.pollTimer = setInterval(() => {
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
			void this.pollRemoteChanges().catch(() => {});
		}, CHANGES_POLL_MS);
	}

	private stopChangesPoller(): void {
		if (!this.pollTimer) return;
		clearInterval(this.pollTimer);
		this.pollTimer = null;
	}

	async pollRemoteChanges(): Promise<void> {
		if (!this.isMounted() || !this.state.accessToken) return;
		if (!this.state.startPageToken) {
			const tokenRes = await this.driveJson<{ startPageToken: string }>(`${DRIVE_API}/changes/startPageToken`);
			this.state.startPageToken = tokenRes.startPageToken;
			this.persist();
			return;
		}
		const params = new URLSearchParams({
			pageToken: this.state.startPageToken,
			fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,size,modifiedTime,createdTime,trashed,parents))',
		});
		const data = await this.driveJson<{
			nextPageToken?: string;
			newStartPageToken?: string;
			changes?: Array<{ fileId: string; removed?: boolean; file?: DriveApiFile }>;
		}>(`${DRIVE_API}/changes?${params.toString()}`);

		const changes = data.changes ?? [];
		let needsVibeosSync = false;
		if (changes.length > 0) {
			for (const change of changes) {
				const file = change.file;
				if (file && this.recentUploadMtimes.get(file.id) === file.modifiedTime) {
					continue;
				}
				this.blobCache.delete(change.fileId);
				if (file?.parents) {
					for (const parentId of file.parents) this.folderCache.delete(parentId);
				} else {
					this.folderCache.clear();
				}
				if (this.state.syncEnabled && this.state.vibeosFolderId) {
					if (file?.parents?.includes(this.state.vibeosFolderId) || [...this.homeRemoteIds.values()].includes(change.fileId)) {
						needsVibeosSync = true;
					}
				}
			}
			this.pathIndex.clear();
			this.emitMount({ type: 'refresh', path: '/' });
		}

		const nextToken = data.newStartPageToken ?? data.nextPageToken;
		if (nextToken && nextToken !== this.state.startPageToken) {
			this.state.startPageToken = nextToken;
			this.persist();
		}

		if (needsVibeosSync && this.state.syncEnabled) {
			await this.syncHomeNow();
		}
	}
}

export const googleDrive = new GoogleDriveManager();

export const subscribeGoogleDrive = (listener: (status: GoogleDriveStatus) => void): (() => void) =>
	googleDrive.subscribeStatus(listener);
