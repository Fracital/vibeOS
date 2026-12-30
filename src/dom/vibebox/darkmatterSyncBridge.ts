// Event-driven vibeOS <-> Windows-edition Darkmatter sync-chain metadata bridge.
// Propagates only non-secret sync-chain metadata (chain ID, validated endpoint,
// device label, account hints, and UI settings). Never serializes raw tokens,
// cookies, API keys, CSRF tokens, BIP39 sync words, or private paths.
// Zero idle timers (no setInterval/setTimeout) and zero idle heap allocations.

export const DARKMATTER_DEFAULT_URL = 'https://kali.best/';
export const DARKMATTER_DEFAULT_API_BASE = 'https://api.kali.best';
export const DARKMATTER_SECONDARY_URL = 'https://cantseegravity.int.eli.gift/';
export const DARKMATTER_SYNC_STORAGE_KEY = 'vibeos.darkmatter.sync-chain.v1';
export const DARKMATTER_SYNC_EVENT_NAME = 'vibeos:darkmatter-sync-changed';
export const DARKMATTER_GUEST_SYNC_ENV_PREFIX = 'CSG_SYNC_';

// Real cantseegravity/Darkmatter sync API contract constants (no secrets).
export const DARKMATTER_SYNC_API_ROUTES = Object.freeze({
	push: '/v1/sync/push',
	pull: '/v1/sync/pull',
	sessions: '/v1/sync/sessions',
	snapshot: '/v1/sync/snapshot',
	events: '/v1/sync/events',
	revoke: '/v1/sync/revoke',
	accountsVault: '/v1/accounts/vault',
	trustQrCode: '/v1/trust/qr-code',
	trustQrRedeem: '/v1/trust/qr-redeem',
});

export const DARKMATTER_SYNC_CRYPTO_SPEC = Object.freeze({
	kdf: 'HKDF-SHA256',
	salt: 'holywisp-darkmatter-sync-v2',
	authKeyInfo: 'chain-auth-key',
	aeadKeyInfo: 'aead-enc-key',
	cipher: 'AES-256-GCM',
	frameVersion: 0x02,
	nonceBytes: 12,
	tagBytes: 16,
});

export const DARKMATTER_SYNC_AUTH_HEADERS = Object.freeze({
	chain: 'X-HW-Sync-Chain',
	device: 'X-HW-Sync-Device',
	auth: 'X-HW-Sync-Auth',
});

export function resolveDarkmatterApiUrl(
	routeKey: keyof typeof DARKMATTER_SYNC_API_ROUTES,
	apiBase?: string | null,
): string {
	const base = normalizeDarkmatterEndpoint(apiBase, DARKMATTER_DEFAULT_API_BASE).replace(/\/+$/, '');
	return `${base}${DARKMATTER_SYNC_API_ROUTES[routeKey]}`;
}

export interface DarkmatterAccountHint {
	readonly id: string;
	readonly label: string;
	readonly provider?: string;
}

export interface DarkmatterSyncSettings {
	readonly theme?: 'dark' | 'light' | 'system';
	readonly syncEnabled: boolean;
	readonly autoOpenPanel?: boolean;
}

export interface DarkmatterSyncChainMetadata {
	readonly version: 1;
	readonly syncChainId: string;
	readonly endpoint: string;
	readonly apiBase: string;
	readonly fallbackEndpoint: string;
	readonly deviceLabel: string;
	readonly accountHints: readonly DarkmatterAccountHint[];
	readonly settings: DarkmatterSyncSettings;
	readonly updatedAt: number;
	readonly sourceEdition: string;
}

export interface DarkmatterGuestSyncPayload {
	readonly metadata: DarkmatterSyncChainMetadata;
	readonly launchUrl: string;
	readonly env: Readonly<Record<string, string>>;
}

export interface DarkmatterSyncSink {
	applySyncPayload(editionId: string, payload: DarkmatterGuestSyncPayload): void;
}

export interface DarkmatterSyncBridge {
	getState(): DarkmatterSyncChainMetadata;
	updateState(patch: Partial<DarkmatterSyncChainMetadata>, sourceEdition?: string): DarkmatterSyncChainMetadata;
	propagateToEdition(editionId: string, sink?: DarkmatterSyncSink): DarkmatterGuestSyncPayload;
	ingestFromEdition(editionId: string, patch: Partial<DarkmatterSyncChainMetadata>): DarkmatterSyncChainMetadata;
	onChange(listener: (state: DarkmatterSyncChainMetadata) => void): () => void;
	dispose(): void;
}

const SECRET_KEY_RE =
	/(?:^|_|-)(token|cookie|secret|password|passwd|mnemonic|words|seed|api_?key|csrf|auth|private_?key|session_?id)(?:$|_|-)/i;
const CHAIN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const EDITION_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;

function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

export function normalizeDarkmatterEndpoint(
	raw: string | null | undefined,
	fallback = DARKMATTER_DEFAULT_URL,
): string {
	const trimmed = typeof raw === 'string' ? raw.trim() : '';
	if (!trimmed) return fallback;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return fallback;
	}
	if (parsed.username || parsed.password) {
		return fallback;
	}
	if (parsed.protocol === 'https:') {
		return parsed.toString();
	}
	if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) {
		return parsed.toString();
	}
	return fallback;
}

function sanitizeText(value: unknown, maxLen: number): string {
	if (typeof value !== 'string') return '';
	return value.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, maxLen);
}

function sanitizeChainId(value: unknown): string {
	const cleaned = sanitizeText(value, 64);
	return CHAIN_ID_RE.test(cleaned) ? cleaned : '';
}

function sanitizeEditionId(value: unknown): string {
	const cleaned = sanitizeText(value, 48).toLowerCase();
	return EDITION_ID_RE.test(cleaned) ? cleaned : 'vibeos';
}

function sanitizeAccountHints(raw: unknown): readonly DarkmatterAccountHint[] {
	if (!Array.isArray(raw)) return Object.freeze([]);
	const out: DarkmatterAccountHint[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') continue;
		const rec = entry as Record<string, unknown>;
		const id = sanitizeText(rec.id, 64);
		const label = sanitizeText(rec.label, 80);
		if (!id || !label || seen.has(id)) continue;
		seen.add(id);
		const provider = sanitizeText(rec.provider, 32);
		out.push(
			provider
				? Object.freeze({ id, label, provider })
				: Object.freeze({ id, label }),
		);
		if (out.length >= 16) break;
	}
	return Object.freeze(out);
}

function stripSecretKeys(input: unknown): Record<string, unknown> {
	if (!input || typeof input !== 'object') return {};
	const clean: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
		if (SECRET_KEY_RE.test(key)) continue;
		clean[key] = value;
	}
	return clean;
}

function defaultMetadata(): DarkmatterSyncChainMetadata {
	return Object.freeze({
		version: 1,
		syncChainId: '',
		endpoint: DARKMATTER_DEFAULT_URL,
		apiBase: DARKMATTER_DEFAULT_API_BASE,
		fallbackEndpoint: DARKMATTER_SECONDARY_URL,
		deviceLabel: 'vibeOS',
		accountHints: Object.freeze([]),
		settings: Object.freeze({
			theme: 'dark',
			syncEnabled: true,
		}),
		updatedAt: 0,
		sourceEdition: 'vibeos',
	});
}

export function sanitizeSyncMetadata(
	raw: Partial<DarkmatterSyncChainMetadata> | null | undefined,
	base: DarkmatterSyncChainMetadata = defaultMetadata(),
): DarkmatterSyncChainMetadata {
	const safe = stripSecretKeys(raw);
	const safeSettings = stripSecretKeys(safe.settings);
	const theme =
		safeSettings.theme === 'dark' || safeSettings.theme === 'light' || safeSettings.theme === 'system'
			? safeSettings.theme
			: base.settings.theme ?? 'dark';
	const syncEnabled =
		typeof safeSettings.syncEnabled === 'boolean'
			? safeSettings.syncEnabled
			: base.settings.syncEnabled;
	const autoOpenPanel =
		typeof safeSettings.autoOpenPanel === 'boolean'
			? safeSettings.autoOpenPanel
			: base.settings.autoOpenPanel;
	const settings: DarkmatterSyncSettings = Object.freeze({
		theme,
		syncEnabled,
		...(typeof autoOpenPanel === 'boolean' ? { autoOpenPanel } : {}),
	});

	const updatedAt =
		typeof safe.updatedAt === 'number' && Number.isFinite(safe.updatedAt) && safe.updatedAt >= 0
			? Math.floor(safe.updatedAt)
			: base.updatedAt;

	return Object.freeze({
		version: 1,
		syncChainId:
			'syncChainId' in safe ? sanitizeChainId(safe.syncChainId) : base.syncChainId,
		endpoint:
			'endpoint' in safe
				? normalizeDarkmatterEndpoint(safe.endpoint as string, base.endpoint)
				: base.endpoint,
		apiBase:
			'apiBase' in safe
				? normalizeDarkmatterEndpoint(safe.apiBase as string, base.apiBase).replace(/\/+$/, '')
				: base.apiBase,
		fallbackEndpoint:
			'fallbackEndpoint' in safe
				? normalizeDarkmatterEndpoint(
						safe.fallbackEndpoint as string,
						DARKMATTER_SECONDARY_URL,
					)
				: base.fallbackEndpoint,
		deviceLabel:
			'deviceLabel' in safe
				? sanitizeText(safe.deviceLabel, 64) || base.deviceLabel
				: base.deviceLabel,
		accountHints:
			'accountHints' in safe
				? sanitizeAccountHints(safe.accountHints)
				: base.accountHints,
		settings,
		updatedAt,
		sourceEdition:
			'sourceEdition' in safe
				? sanitizeEditionId(safe.sourceEdition)
				: base.sourceEdition,
	});
}

function getStorage(): Storage | null {
	try {
		return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
	} catch {
		return null;
	}
}

export function readDarkmatterSyncState(): DarkmatterSyncChainMetadata {
	const storage = getStorage();
	if (!storage) return defaultMetadata();
	try {
		const raw = storage.getItem(DARKMATTER_SYNC_STORAGE_KEY);
		if (!raw) return defaultMetadata();
		const parsed = JSON.parse(raw) as Partial<DarkmatterSyncChainMetadata>;
		return sanitizeSyncMetadata(parsed);
	} catch {
		return defaultMetadata();
	}
}

export function writeDarkmatterSyncState(
	patch: Partial<DarkmatterSyncChainMetadata>,
	sourceEdition?: string,
): DarkmatterSyncChainMetadata {
	const current = readDarkmatterSyncState();
	const next = sanitizeSyncMetadata(
		{
			...patch,
			sourceEdition: sourceEdition ?? patch.sourceEdition ?? current.sourceEdition,
			updatedAt: Date.now(),
		},
		current,
	);
	const storage = getStorage();
	if (storage) {
		try {
			storage.setItem(DARKMATTER_SYNC_STORAGE_KEY, JSON.stringify(next));
		} catch {
			// Ignore quota or storage restriction failures; return sanitized state.
		}
	}
	if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
		window.dispatchEvent(new CustomEvent(DARKMATTER_SYNC_EVENT_NAME, { detail: next }));
	}
	return next;
}

export function resolveDarkmatterLaunchUrl(
	state?: DarkmatterSyncChainMetadata,
	editionId?: string,
): string {
	const meta = state ? sanitizeSyncMetadata(state) : readDarkmatterSyncState();
	const base = normalizeDarkmatterEndpoint(meta.endpoint, DARKMATTER_DEFAULT_URL);
	if (!meta.syncChainId && !editionId) {
		return base;
	}
	const url = new URL(base);
	const hashParts: string[] = [];
	if (editionId) {
		hashParts.push(`edition=${encodeURIComponent(sanitizeEditionId(editionId))}`);
	}
	if (meta.syncChainId) {
		hashParts.push(`chain=${encodeURIComponent(meta.syncChainId)}`);
	}
	if (hashParts.length > 0) {
		// Non-secret hash fragment only; never attach tokens as URL query params.
		url.hash = `dm-sync&${hashParts.join('&')}`;
	}
	return url.toString();
}

export function buildDarkmatterGuestSyncPayload(
	editionId: string,
	state?: DarkmatterSyncChainMetadata,
): DarkmatterGuestSyncPayload {
	const safeEdition = sanitizeEditionId(editionId);
	const meta = state ? sanitizeSyncMetadata(state) : readDarkmatterSyncState();
	const launchUrl = resolveDarkmatterLaunchUrl(meta, safeEdition);
	const env: Record<string, string> = {
		[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}EDITION`]: safeEdition,
		[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}ENDPOINT`]: meta.endpoint,
		[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}API_BASE`]: meta.apiBase,
		[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}ENABLED`]: meta.settings.syncEnabled ? '1' : '0',
		[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}DEVICE_LABEL`]: meta.deviceLabel,
	};
	if (meta.syncChainId) {
		env[`${DARKMATTER_GUEST_SYNC_ENV_PREFIX}CHAIN_ID`] = meta.syncChainId;
	}
	return Object.freeze({
		metadata: meta,
		launchUrl,
		env: Object.freeze(env),
	});
}

const lastPropagatedByEdition = new Map<string, DarkmatterGuestSyncPayload>();

export function getLastDarkmatterSyncPayload(editionId: string): DarkmatterGuestSyncPayload | null {
	return lastPropagatedByEdition.get(sanitizeEditionId(editionId)) ?? null;
}

export function createDarkmatterSyncBridge(options?: {
	readonly onPropagate?: (editionId: string, payload: DarkmatterGuestSyncPayload) => void;
}): DarkmatterSyncBridge {
	const listeners = new Set<(state: DarkmatterSyncChainMetadata) => void>();
	let disposed = false;

	const onWindowSync = (ev: Event): void => {
		if (disposed || listeners.size === 0) return;
		const detail = (ev as CustomEvent<DarkmatterSyncChainMetadata>).detail;
		const state = detail ? sanitizeSyncMetadata(detail) : readDarkmatterSyncState();
		for (const listener of listeners) {
			listener(state);
		}
	};

	const winAvailable = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
	if (winAvailable) {
		window.addEventListener(DARKMATTER_SYNC_EVENT_NAME, onWindowSync);
	}

	return {
		getState() {
			return readDarkmatterSyncState();
		},
		updateState(patch, sourceEdition) {
			return writeDarkmatterSyncState(patch, sourceEdition);
		},
		propagateToEdition(editionId, sink) {
			const safeEdition = sanitizeEditionId(editionId);
			const payload = buildDarkmatterGuestSyncPayload(safeEdition);
			lastPropagatedByEdition.set(safeEdition, payload);
			sink?.applySyncPayload(safeEdition, payload);
			options?.onPropagate?.(safeEdition, payload);
			return payload;
		},
		ingestFromEdition(editionId, patch) {
			return writeDarkmatterSyncState(patch, sanitizeEditionId(editionId));
		},
		onChange(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		dispose() {
			disposed = true;
			listeners.clear();
			if (winAvailable && typeof window.removeEventListener === 'function') {
				window.removeEventListener(DARKMATTER_SYNC_EVENT_NAME, onWindowSync);
			}
		},
	};
}

let sharedBridge: DarkmatterSyncBridge | null = null;

export function getSharedDarkmatterSyncBridge(): DarkmatterSyncBridge {
	if (!sharedBridge) {
		sharedBridge = createDarkmatterSyncBridge();
	}
	return sharedBridge;
}

export function propagateDarkmatterSyncToEdition(
	editionId: string,
	sink?: DarkmatterSyncSink,
): DarkmatterGuestSyncPayload {
	return getSharedDarkmatterSyncBridge().propagateToEdition(editionId, sink);
}
