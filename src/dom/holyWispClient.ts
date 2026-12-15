// Single shared pure-TS Wisp transport and client loader for vibeOS.
// Dynamically imports the single vendored /scripts/stomp/transport.mjs bundle
// (26 KB, zero WASM, zero SharedArrayBuffer, automatic WebTransport -> WebSocket
// fallback) so Stomp, proxy-runner, desktopSpotlight, and direct vibeOS TCP/UDP
// clients share one runtime with zero duplication or main-bundle bloat.

import { assetUrl } from './types';
import {
	getRelayOverride,
	getRelayUrl,
	isKnownRelay,
	onRelayChange,
	reportRelayFailure,
	resolveRelayUrl,
	supportsWebTransport,
} from './relayEndpoints';

export const STOMP_DIR = '/scripts/stomp/';
export const STOMP_TRANSPORT_PATH = `${STOMP_DIR}transport.mjs`;
export const STOMP_FALLBACK_TRANSPORT_PATH = `${STOMP_DIR}epoxy/index.mjs`;

export interface WispStreamHandlers {
	onOpen?: () => void;
	onData: (data: Uint8Array) => void;
	onClose: (reason: number) => void;
}

export interface WispClientCapabilities {
	v2: boolean;
	udp: boolean;
	streamConfirm: boolean;
	streamCredit: boolean;
	uploadCredit: boolean;
	uploadCreditWindow: number;
	transparentHttp: boolean;
	carrier: 'websocket' | 'webtransport' | 'pipe' | string;
}

export interface WispClientInstance {
	readonly ready: boolean;
	readonly capabilities: WispClientCapabilities;
	connect(): Promise<void>;
	openStream(type: number, host: string, port: number, handlers: WispStreamHandlers): number;
	sendStreamData(streamId: number, data: Uint8Array): Promise<void>;
	closeStream(streamId: number, reason?: number): void;
	close(): void;
}

export interface HolyWispTransportOptions {
	wisp: string;
	webTransport?: boolean | { url?: string; timeoutMs?: number; serverCertificateHashes?: Array<{ algorithm: string; value: ArrayBuffer }> };
	wisp_v2?: boolean;
	handshakeTimeoutMs?: number;
	streamCreditWindow?: number;
	transparentDomains?: string[];
	partition?: string;
}

export interface HolyWispTransportInstance {
	readonly ready: boolean;
	readonly capabilities: WispClientCapabilities;
	init(): Promise<void>;
	getClient(): WispClientInstance;
	openStream(type: number, host: string, port: number, handlers: WispStreamHandlers): number;
	openTcpStream(host: string, port: number, handlers: WispStreamHandlers): number;
	openUdpStream(host: string, port: number, handlers: WispStreamHandlers): number;
	sendStreamData(streamId: number, data: Uint8Array): Promise<void>;
	closeStream(streamId: number, reason?: number): void;
	close(): void;
}

export interface HolyWispModuleExports {
	default: new (opts: HolyWispTransportOptions) => HolyWispTransportInstance;
	HolyWispTransport: new (opts: HolyWispTransportOptions) => HolyWispTransportInstance;
	WispClient: new (opts: { wisp: string; wispV2?: boolean; webTransport?: boolean; handshakeTimeoutMs?: number; streamCreditWindow?: number; transparentHttp?: boolean }) => WispClientInstance;
	openDedicatedUdp?: (endpointUrl: string, port: number, handlers: WispStreamHandlers, opts?: Record<string, unknown>) => Promise<unknown>;
	compileDomainMatcher?: (patterns: string[]) => (hostname: string) => boolean;
	STREAM_TCP?: number;
	STREAM_UDP?: number;
	STREAM_HTTP?: number;
}

export interface StompTransportDescriptor {
	module: string;
	options: [HolyWispTransportOptions];
	fallbackModule: string;
}

export function createStompTransportConfig(relayUrl: string): StompTransportDescriptor {
	return {
		module: assetUrl(STOMP_TRANSPORT_PATH),
		options: [{ wisp: relayUrl, webTransport: supportsWebTransport() }],
		fallbackModule: assetUrl(STOMP_FALLBACK_TRANSPORT_PATH),
	};
}

export type SharedWispConnectionState = 'idle' | 'connecting' | 'ready' | 'error' | 'closed';

export interface SharedWispStatus {
	readonly state: SharedWispConnectionState;
	readonly relayUrl: string | null;
	readonly lastError: string | null;
	readonly consecutiveFailures: number;
	readonly nextRetryAt: number | null;
}

export interface ReconnectWispOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
	signal?: AbortSignal;
}

const DEFAULT_RECONNECT_BASE_MS = 250;
const DEFAULT_RECONNECT_MAX_MS = 8000;

let modulePromise: Promise<HolyWispModuleExports> | null = null;
let sharedClient: WispClientInstance | null = null;
let sharedClientRelay: string | null = null;
let sharedClientConnectPromise: Promise<WispClientInstance> | null = null;
let connectGeneration = 0;
let sharedStatus: SharedWispStatus = Object.freeze({
	state: 'idle',
	relayUrl: null,
	lastError: null,
	consecutiveFailures: 0,
	nextRetryAt: null,
});
const statusListeners = new Set<(status: SharedWispStatus) => void>();

function updateSharedStatus(next: Partial<SharedWispStatus>): void {
	sharedStatus = Object.freeze({
		...sharedStatus,
		...next,
	});
	for (const listener of [...statusListeners]) {
		try {
			listener(sharedStatus);
		} catch {
			// A failing status listener must not disrupt Wisp client state transitions.
		}
	}
}

export function getSharedWispStatus(): SharedWispStatus {
	return sharedStatus;
}

export function onSharedWispStatusChange(listener: (status: SharedWispStatus) => void): () => void {
	statusListeners.add(listener);
	return () => {
		statusListeners.delete(listener);
	};
}

function safeCloseClient(client: WispClientInstance | null): void {
	if (!client) return;
	try {
		client.close();
	} catch {
		// Ignore close errors on already-closed or partially initialized Wisp clients.
	}
}

function computeBackoffMs(failures: number, baseMs = DEFAULT_RECONNECT_BASE_MS, maxMs = DEFAULT_RECONNECT_MAX_MS): number {
	const exp = Math.min(Math.max(0, failures - 1), 10);
	return Math.min(maxMs, baseMs * Math.pow(2, exp));
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(new Error('Wisp reconnect aborted'));
	}
	return new Promise((resolve, reject) => {
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new Error('Wisp reconnect aborted'));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

export function closeSharedWispClient(): void {
	connectGeneration++;
	const prev = sharedClient;
	sharedClient = null;
	sharedClientRelay = null;
	sharedClientConnectPromise = null;
	safeCloseClient(prev);
	updateSharedStatus({
		state: 'closed',
		relayUrl: null,
		lastError: null,
		consecutiveFailures: 0,
		nextRetryAt: null,
	});
}

onRelayChange((nextRelay) => {
	if (sharedClientRelay && sharedClientRelay !== nextRelay) {
		connectGeneration++;
		const prev = sharedClient;
		sharedClient = null;
		sharedClientRelay = null;
		sharedClientConnectPromise = null;
		safeCloseClient(prev);
		updateSharedStatus({
			state: 'idle',
			relayUrl: nextRelay,
			lastError: null,
			consecutiveFailures: 0,
			nextRetryAt: null,
		});
	}
});

export function loadHolyWispModule(): Promise<HolyWispModuleExports> {
	if (!modulePromise) {
		const url = assetUrl(STOMP_TRANSPORT_PATH);
		modulePromise = (import(/* @vite-ignore */ url) as Promise<HolyWispModuleExports>).catch((err) => {
			modulePromise = null;
			throw err;
		});
	}
	return modulePromise;
}

export async function getSharedWispClient(relayUrl?: string): Promise<WispClientInstance> {
	const targetRelay = relayUrl ?? getRelayOverride() ?? (await resolveRelayUrl());
	if (sharedClient && sharedClient.ready && sharedClientRelay === targetRelay) {
		return sharedClient;
	}
	if (sharedClientConnectPromise && sharedClientRelay === targetRelay) {
		return sharedClientConnectPromise;
	}
	if (sharedClient) {
		// Close either a stale relay client or a disconnected client on the same relay.
		const prev = sharedClient;
		sharedClient = null;
		safeCloseClient(prev);
	}
	const relayChanged = sharedClientRelay !== targetRelay;
	const myGen = ++connectGeneration;
	sharedClientRelay = targetRelay;
	updateSharedStatus({
		state: 'connecting',
		relayUrl: targetRelay,
		lastError: null,
		consecutiveFailures: relayChanged ? 0 : sharedStatus.consecutiveFailures,
		nextRetryAt: null,
	});

	const pending = (async () => {
		const mod = await loadHolyWispModule();
		if (myGen !== connectGeneration || sharedClientRelay !== targetRelay) {
			throw new Error('Wisp connection superseded by relay change or close');
		}
		const client = new mod.WispClient({
			wisp: targetRelay,
			wispV2: true,
			webTransport: supportsWebTransport(),
			transparentHttp: true,
		});
		try {
			await client.connect();
		} catch (err) {
			safeCloseClient(client);
			if (myGen === connectGeneration) {
				const failures = sharedStatus.consecutiveFailures + 1;
				const backoffMs = computeBackoffMs(failures);
				updateSharedStatus({
					state: 'error',
					relayUrl: targetRelay,
					lastError: err instanceof Error ? err.message : String(err),
					consecutiveFailures: failures,
					nextRetryAt: Date.now() + backoffMs,
				});
				if (!relayUrl && isKnownRelay(targetRelay)) {
					reportRelayFailure(targetRelay);
				}
			}
			throw err;
		}
		if (myGen !== connectGeneration || sharedClientRelay !== targetRelay) {
			safeCloseClient(client);
			throw new Error('Wisp connection superseded by relay change or close');
		}
		sharedClient = client;
		updateSharedStatus({
			state: 'ready',
			relayUrl: targetRelay,
			lastError: null,
			consecutiveFailures: 0,
			nextRetryAt: null,
		});
		return client;
	})().finally(() => {
		if (sharedClientConnectPromise === pending) {
			sharedClientConnectPromise = null;
		}
	});
	sharedClientConnectPromise = pending;
	return pending;
}

export async function reconnectSharedWispClient(
	relayUrl?: string,
	options: ReconnectWispOptions = {},
): Promise<WispClientInstance> {
	const maxAttempts = Math.max(1, options.maxAttempts ?? 4);
	const baseDelayMs = Math.max(10, options.baseDelayMs ?? DEFAULT_RECONNECT_BASE_MS);
	const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_RECONNECT_MAX_MS);
	let lastErr: unknown;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		if (options.signal?.aborted) {
			throw new Error('Wisp reconnect aborted');
		}
		try {
			return await getSharedWispClient(relayUrl);
		} catch (err) {
			lastErr = err;
			if (attempt >= maxAttempts) break;
			const delayMs = computeBackoffMs(attempt, baseDelayMs, maxDelayMs);
			updateSharedStatus({
				state: 'error',
				lastError: err instanceof Error ? err.message : String(err),
				nextRetryAt: Date.now() + delayMs,
			});
			await sleepWithSignal(delayMs, options.signal);
		}
	}
	throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Wisp reconnect failed'));
}

function validateStreamEndpoint(host: string, port: number): string {
	const cleanHost = host.trim();
	if (!cleanHost) {
		throw new Error('Wisp stream host must be non-empty');
	}
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Invalid Wisp stream port: ${port}`);
	}
	return cleanHost;
}

export async function openWispTcpStream(
	host: string,
	port: number,
	handlers: WispStreamHandlers,
	relayUrl?: string,
): Promise<{ client: WispClientInstance; streamId: number }> {
	const cleanHost = validateStreamEndpoint(host, port);
	const client = await getSharedWispClient(relayUrl);
	const streamId = client.openStream(1, cleanHost, port, handlers);
	return { client, streamId };
}

export async function openWispUdpStream(
	host: string,
	port: number,
	handlers: WispStreamHandlers,
	relayUrl?: string,
): Promise<{ client: WispClientInstance; streamId: number }> {
	const cleanHost = validateStreamEndpoint(host, port);
	const client = await getSharedWispClient(relayUrl);
	const streamId = client.openStream(2, cleanHost, port, handlers);
	return { client, streamId };
}

// Expose the single shared client helpers lazily for desktop apps and guest tools.
(globalThis as unknown as {
	__vibeosWispClient?: {
		getRelayUrl: typeof getRelayUrl;
		loadModule: typeof loadHolyWispModule;
		getClient: typeof getSharedWispClient;
		reconnect: typeof reconnectSharedWispClient;
		closeClient: typeof closeSharedWispClient;
		getStatus: typeof getSharedWispStatus;
		onStatusChange: typeof onSharedWispStatusChange;
		openTcpStream: typeof openWispTcpStream;
		openUdpStream: typeof openWispUdpStream;
	};
}).__vibeosWispClient = {
	getRelayUrl,
	loadModule: loadHolyWispModule,
	getClient: getSharedWispClient,
	reconnect: reconnectSharedWispClient,
	closeClient: closeSharedWispClient,
	getStatus: getSharedWispStatus,
	onStatusChange: onSharedWispStatusChange,
	openTcpStream: openWispTcpStream,
	openUdpStream: openWispUdpStream,
};
