// Public Wisp relay endpoints, in order of preference, shared by every vibeOS network client
// (vibeDOS guest networking, the Stomp browser, libcurl, LunaSSH, git, Remmina, spotlight).
// Callers read getRelayUrl() when they open a connection, so a probe that finished earlier in
// the page session or a failover after a dropped connection applies to the next connection.

export const RELAY_ENDPOINTS: readonly string[] = ['wss://wisp.baby/', 'wss://holywisp.fracit.al/'];
export const PRIMARY_RELAY = RELAY_ENDPOINTS[0];

// A relay that is up opens its WebSocket in tens of milliseconds; waiting for the browser's own
// connect timeout (several seconds) would stall the first connection of every client.
export const RELAY_PROBE_TIMEOUT_MS = 1500;

type RelayListener = (url: string) => void;

let selected = PRIMARY_RELAY;
let probing: Promise<string> | null = null;
const failedAt = new Map<string, number>();
const listeners = new Set<RelayListener>();

export function isKnownRelay(url: string | null | undefined): boolean {
	return url != null && RELAY_ENDPOINTS.includes(url);
}

export const RELAY_OVERRIDE_KEY = 'vibeos.relay.override';

// a ws:// or wss:// URL in local storage under RELAY_OVERRIDE_KEY replaces every endpoint, for
// testing against a dev relay; read on each call so setting it applies to the next connection
export function getRelayOverride(): string | null {
	try {
		const store = (globalThis as { localStorage?: Storage }).localStorage;
		const v = store?.getItem(RELAY_OVERRIDE_KEY)?.trim();
		return v && /^wss?:\/\/\S+$/i.test(v) ? v : null;
	} catch {
		return null;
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
	for (const listener of listeners) {
		try {
			listener(url);
		} catch {
			// a listener failing must not stop the others from switching
		}
	}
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
// order that opened. If none opened, the selection stays as it was.
export function resolveRelayUrl(timeoutMs = RELAY_PROBE_TIMEOUT_MS): Promise<string> {
	if (probing) return probing;
	probing = (async () => {
		const results = await Promise.all(RELAY_ENDPOINTS.map((url) => probeRelay(url, timeoutMs)));
		const winner = RELAY_ENDPOINTS.find((_, i) => results[i]);
		if (winner) select(winner);
		return selected;
	})();
	return probing;
}

// Starts the session probe without waiting for it.
export function startRelayProbe(): void {
	void resolveRelayUrl();
}

// Called when a connection to url failed or dropped. Switches to the next endpoint that has
// not failed in the last minute and starts a fresh probe so a recovered primary is picked up.
export function reportRelayFailure(url: string): string {
	const now = Date.now();
	failedAt.set(url, now);
	if (url === selected) {
		const next = RELAY_ENDPOINTS.find((candidate) => {
			if (candidate === url) return false;
			const at = failedAt.get(candidate);
			return at === undefined || now - at > 60_000;
		});
		if (next) select(next);
	}
	probing = null;
	startRelayProbe();
	return selected;
}
