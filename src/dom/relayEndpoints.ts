// Public Wisp relay endpoints, in order of preference, shared by every vibeOS network client
// (vibeDOS guest networking, the Stomp browser, libcurl, LunaSSH, git, Remmina, spotlight).
// Callers read getRelayUrl() when they open a connection, so a probe that finished earlier in
// the page session or a failover after a dropped connection applies to the next connection.

export const RELAY_ENDPOINTS: readonly string[] = [
	'wss://wisp.baby/',
	'wss://wisp.mercurywork.shop/',
	'wss://anura.pro/',
];
export const PRIMARY_RELAY = RELAY_ENDPOINTS[0];

// A relay that is up opens its WebSocket in tens of milliseconds; waiting for the browser's own
// connect timeout (several seconds) would stall the first connection of every client.
export const RELAY_PROBE_TIMEOUT_MS = 1500;

type RelayListener = (url: string) => void;

export type RelayHealth = 'unknown' | 'online' | 'offline';

const RELAY_BACKOFF_INITIAL_MS = 15_000;
const RELAY_BACKOFF_MAX_MS = 300_000;
const RELAY_FAILURE_TTL_MS = 60_000;

let selected = PRIMARY_RELAY;
let probing: Promise<string> | null = null;
let health: RelayHealth = 'unknown';
let offlineUntil = 0;
let backoffMs = RELAY_BACKOFF_INITIAL_MS;
let onlineListenerBound = false;
const failedAt = new Map<string, number>();
const listeners = new Set<RelayListener>();

function isBrowserOffline(): boolean {
	try {
		return typeof navigator !== 'undefined' && navigator.onLine === false;
	} catch {
		return false;
	}
}

function bindOnlineResetListener(): void {
	if (onlineListenerBound) return;
	if (typeof globalThis.addEventListener !== 'function') return;
	onlineListenerBound = true;
	try {
		globalThis.addEventListener('online', () => {
			if (health === 'offline') {
				health = 'unknown';
			}
			offlineUntil = 0;
			backoffMs = RELAY_BACKOFF_INITIAL_MS;
			failedAt.clear();
			probing = null;
			notifyListeners();
		});
	} catch {
		// Non-window runtimes may reject global listener registration.
	}
}

function notifyListeners(): void {
	for (const listener of listeners) {
		try {
			listener(selected);
		} catch {
			// a listener failing must not stop the others from switching
		}
	}
}

function markOffline(): void {
	bindOnlineResetListener();
	const wasOffline = health === 'offline';
	health = 'offline';
	offlineUntil = Date.now() + backoffMs;
	backoffMs = Math.min(RELAY_BACKOFF_MAX_MS, backoffMs * 2);
	if (!wasOffline) {
		notifyListeners();
	}
}

function markOnline(winner: string): void {
	const changed = winner !== selected;
	health = 'online';
	offlineUntil = 0;
	backoffMs = RELAY_BACKOFF_INITIAL_MS;
	failedAt.delete(winner);
	if (changed) {
		selected = winner;
		notifyListeners();
	}
}

function allEndpointsRecentlyFailed(now: number): boolean {
	return RELAY_ENDPOINTS.every((endpoint) => {
		const at = failedAt.get(endpoint);
		return at !== undefined && now - at <= RELAY_FAILURE_TTL_MS;
	});
}

export function getRelayHealth(): RelayHealth {
	if (isBrowserOffline()) return 'offline';
	return health;
}

export function isRelayAvailable(): boolean {
	if (isBrowserOffline()) return false;
	if (health === 'offline' && Date.now() < offlineUntil) return false;
	return true;
}

export function resetRelayHealthForTest(): void {
	selected = PRIMARY_RELAY;
	probing = null;
	health = 'unknown';
	offlineUntil = 0;
	backoffMs = RELAY_BACKOFF_INITIAL_MS;
	failedAt.clear();
}

export function isKnownRelay(url: string | null | undefined): boolean {
	return url != null && RELAY_ENDPOINTS.includes(url);
}

export const RELAY_OVERRIDE_KEY = 'vibeos.relay.override';

declare const __VIBEOS_DEV_RELAY__: string | undefined;

// a ws:// or wss:// URL in local storage under RELAY_OVERRIDE_KEY replaces every endpoint, for
// testing against a dev relay; falls back to VIBEOS_DEV_RELAY when launched via dev:wisp.
export function getRelayOverride(): string | null {
	try {
		const store = (globalThis as { localStorage?: Storage }).localStorage;
		const v = store?.getItem(RELAY_OVERRIDE_KEY)?.trim();
		if (v && /^wss?:\/\/\S+$/i.test(v)) return v;
	} catch {
		// Safari Private Mode or sandboxed iframes can throw on localStorage access.
	}
	const devGlobal = (globalThis as { __VIBEOS_DEV_RELAY__?: string }).__VIBEOS_DEV_RELAY__;
	const devRelay = (typeof __VIBEOS_DEV_RELAY__ === 'string' ? __VIBEOS_DEV_RELAY__ : devGlobal)?.trim();
	return devRelay && /^wss?:\/\/\S+$/i.test(devRelay) ? devRelay : null;
}

// Known WebSocket-only relays (e.g. behind Cloudflare without HTTP/3 Extended CONNECT) that
// reject WebTransport with net::ERR_METHOD_NOT_SUPPORTED before falling back to WebSocket.
const WS_ONLY_RELAY_HOSTS: ReadonlySet<string> = new Set([
	'wisp.baby',
	'wisp.mercurywork.shop',
	'anura.pro',
]);

// Detect WebTransport availability without throwing on Safari/iOS/older WebViews, and skip it
// for relays known to be WebSocket-only so the browser does not log ERR_METHOD_NOT_SUPPORTED.
export function supportsWebTransport(relayUrl?: string): boolean {
	try {
		if (typeof (globalThis as { WebTransport?: unknown }).WebTransport !== 'function') {
			return false;
		}
		const target = relayUrl ?? getRelayUrl();
		if (target) {
			const host = new URL(target).hostname.toLowerCase();
			if (WS_ONLY_RELAY_HOSTS.has(host)) return false;
		}
		return true;
	} catch {
		return false;
	}
}

// The relay to use right now. Never blocks: before the first probe finishes it is the primary.
export function getRelayUrl(): string {
	return getRelayOverride() ?? selected;
}

export function onRelayChange(listener: RelayListener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function select(url: string): void {
	if (url === selected) return;
	selected = url;
	notifyListeners();
}

// Opens a WebSocket and resolves true once it is open, false on error, close or timeout.
export function probeRelay(url: string, timeoutMs = RELAY_PROBE_TIMEOUT_MS): Promise<boolean> {
	return new Promise((resolve) => {
		if (typeof WebSocket !== 'function') {
			resolve(false);
			return;
		}
		let ws: WebSocket;
		try {
			ws = new WebSocket(url);
		} catch {
			resolve(false);
			return;
		}
		let done = false;
		const finish = (ok: boolean): void => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			ws.onopen = null;
			ws.onerror = null;
			ws.onclose = null;
			try {
				ws.close();
			} catch {
				// closing a socket that never opened can throw in some engines
			}
			resolve(ok);
		};
		const timer = setTimeout(() => finish(false), timeoutMs);
		ws.onopen = () => finish(true);
		ws.onerror = () => finish(false);
		ws.onclose = () => finish(false);
	});
}

// Probes every endpoint in parallel once per page session and keeps the first one in list
// order that opened. If none opened, opens the offline circuit breaker with exponential backoff.
export function resolveRelayUrl(timeoutMs = RELAY_PROBE_TIMEOUT_MS): Promise<string> {
	bindOnlineResetListener();
	if (getRelayOverride()) return Promise.resolve(getRelayOverride()!);
	if (!isRelayAvailable()) return Promise.resolve(selected);
	if (probing) return probing;
	probing = (async () => {
		const results = await Promise.all(RELAY_ENDPOINTS.map((url) => probeRelay(url, timeoutMs)));
		const winner = RELAY_ENDPOINTS.find((_, i) => results[i]);
		if (winner) {
			markOnline(winner);
		} else {
			const now = Date.now();
			for (const url of RELAY_ENDPOINTS) failedAt.set(url, now);
			markOffline();
		}
		return selected;
	})();
	return probing;
}

// Like resolveRelayUrl, but returns null immediately when the browser is offline or the
// circuit breaker is open, and returns null when all relays fail the probe.
export async function resolveReachableRelayUrl(timeoutMs = RELAY_PROBE_TIMEOUT_MS): Promise<string | null> {
	const override = getRelayOverride();
	if (override) return override;
	if (!isRelayAvailable()) return null;
	const url = await resolveRelayUrl(timeoutMs);
	return health === 'online' ? url : null;
}

// Starts the session probe without waiting for it.
export function startRelayProbe(): void {
	if (!isRelayAvailable()) return;
	void resolveRelayUrl();
}

// Called when a connection to url failed or dropped. Switches to the next endpoint that has
// not failed in the last minute. Only starts a fresh probe if the circuit breaker is closed
// and at least one endpoint has not recently failed.
export function reportRelayFailure(url: string): string {
	const now = Date.now();
	failedAt.set(url, now);
	if (url === selected) {
		const next = RELAY_ENDPOINTS.find((candidate) => {
			if (candidate === url) return false;
			const at = failedAt.get(candidate);
			return at === undefined || now - at > RELAY_FAILURE_TTL_MS;
		});
		if (next) select(next);
	}
	if (isBrowserOffline()) {
		probing = null;
		markOffline();
		return selected;
	}
	if (allEndpointsRecentlyFailed(now)) {
		probing = null;
		markOffline();
		return selected;
	}
	if (!isRelayAvailable()) {
		return selected;
	}
	probing = null;
	startRelayProbe();
	return selected;
}
