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
		options: [{ wisp: relayUrl, webTransport: supportsWebTransport(relayUrl) }],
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
			webTransport: supportsWebTransport(targetRelay),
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

// ---------------------------------------------------------------------------
// holyWisp runtime.json discovery & /_hw/ control API client
// ---------------------------------------------------------------------------

export const DEFAULT_HOLYWISP_RUNTIME_FILE = '/run/holywisp/runtime.json';

export interface HolyWispRuntimeInfo {
	v: number;
	pid: number;
	version: string;
	ws_url: string;
	wt_url?: string;
	http_url?: string;
	control_url: string;
	auth_token: string;
	capabilities: string[];
}

export interface DiscoverHolyWispRuntimeOptions {
	runtimeFile?: string;
	url?: string;
	authToken?: string;
	env?: Record<string, string | undefined>;
	readFile?: (path: string) => Promise<string | null>;
}

function getRuntimeEnv(explicit?: Record<string, string | undefined>): Record<string, string | undefined> {
	if (explicit) return explicit;
	const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
	return proc?.env ?? {};
}

function normalizeControlBaseUrl(url: string): string {
	const trimmed = url.trim();
	if (!trimmed) return '';
	return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function synthesizeRuntimeFromUrl(rawUrl: string, authToken = ''): HolyWispRuntimeInfo {
	const clean = rawUrl.trim().replace(/\/+$/, '');
	let wsUrl = clean;
	let httpUrl = clean;
	if (clean.startsWith('http://')) {
		wsUrl = `ws://${clean.slice(7)}/`;
	} else if (clean.startsWith('https://')) {
		wsUrl = `wss://${clean.slice(8)}/`;
	} else if (clean.startsWith('ws://')) {
		wsUrl = `${clean}/`;
		httpUrl = `http://${clean.slice(5)}`;
	} else if (clean.startsWith('wss://')) {
		wsUrl = `${clean}/`;
		httpUrl = `https://${clean.slice(6)}`;
	}
	return {
		v: 1,
		pid: 0,
		version: 'override',
		ws_url: wsUrl,
		http_url: httpUrl,
		control_url: `${httpUrl}/_hw/`,
		auth_token: authToken,
		capabilities: [],
	};
}

export async function discoverHolyWispRuntime(
	options: DiscoverHolyWispRuntimeOptions = {},
): Promise<HolyWispRuntimeInfo | null> {
	const env = getRuntimeEnv(options.env);
	const urlOverride = options.url ?? env.HOLYWISP_URL;
	if (urlOverride && urlOverride.trim().length > 0) {
		return synthesizeRuntimeFromUrl(urlOverride, options.authToken ?? env.HOLYWISP_AUTH_TOKEN ?? '');
	}

	const runtimeFile = options.runtimeFile ?? env.HOLYWISP_RUNTIME_FILE ?? DEFAULT_HOLYWISP_RUNTIME_FILE;
	let rawText: string | null = null;
	if (options.readFile) {
		rawText = await options.readFile(runtimeFile);
	} else if (typeof (globalThis as { process?: unknown }).process === 'object') {
		try {
			const fsModuleName = 'node:fs/promises';
			const fs = (await import(/* @vite-ignore */ fsModuleName)) as {
				readFile(path: string, enc: string): Promise<string>;
			};
			rawText = await fs.readFile(runtimeFile, 'utf8');
		} catch {
			return null;
		}
	}
	if (!rawText) return null;

	try {
		const parsed = JSON.parse(rawText) as Partial<HolyWispRuntimeInfo>;
		if (parsed.v !== 1 || typeof parsed.ws_url !== 'string' || !parsed.ws_url.trim()) {
			return null;
		}
		const controlUrl =
			typeof parsed.control_url === 'string' && parsed.control_url.trim()
				? normalizeControlBaseUrl(parsed.control_url)
				: parsed.http_url
					? normalizeControlBaseUrl(`${parsed.http_url.replace(/\/+$/, '')}/_hw/`)
					: '';
		return {
			v: 1,
			pid: typeof parsed.pid === 'number' ? parsed.pid : 0,
			version: typeof parsed.version === 'string' ? parsed.version : 'unknown',
			ws_url: parsed.ws_url,
			...(typeof parsed.wt_url === 'string' ? { wt_url: parsed.wt_url } : {}),
			...(typeof parsed.http_url === 'string' ? { http_url: parsed.http_url } : {}),
			control_url: controlUrl,
			auth_token: typeof parsed.auth_token === 'string' ? parsed.auth_token : '',
			capabilities: Array.isArray(parsed.capabilities)
				? parsed.capabilities.filter((c): c is string => typeof c === 'string')
				: [],
		};
	} catch {
		return null;
	}
}

export type HostSource = 'vibeos' | 'holywisp' | 'os';

export interface HolyWispHostRecord {
	hostname: string;
	ip: string;
	source?: HostSource;
}

export interface HolyWispListenerRecord {
	proto: 'tcp' | 'udp';
	address: string;
	port: number;
	owner?: string;
}

export interface HolyWispControlInfo {
	v?: number;
	pid?: number;
	version?: string;
	capabilities?: string[];
	[key: string]: unknown;
}

export interface HolyWispControlClientOptions {
	controlUrl: string;
	authToken?: string;
	fetchImpl?: typeof fetch;
}

export class HolyWispControlClient {
	private readonly baseUrl: string;
	private readonly authToken: string;
	private readonly fetchImpl: typeof fetch;

	constructor(options: HolyWispControlClientOptions) {
		this.baseUrl = normalizeControlBaseUrl(options.controlUrl);
		this.authToken = options.authToken ?? '';
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
	}

	private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
		const headers: Record<string, string> = { ...extra };
		if (this.authToken) {
			headers.Authorization = `Bearer ${this.authToken}`;
		}
		return headers;
	}

	async getInfo(): Promise<HolyWispControlInfo> {
		const res = await this.fetchImpl(`${this.baseUrl}info`, {
			method: 'GET',
			headers: this.buildHeaders(),
		});
		if (!res.ok) throw new Error(`holyWisp /_hw/info failed (${res.status})`);
		return (await res.json()) as HolyWispControlInfo;
	}

	async getHosts(): Promise<HolyWispHostRecord[]> {
		const res = await this.fetchImpl(`${this.baseUrl}hosts`, {
			method: 'GET',
			headers: this.buildHeaders(),
		});
		if (!res.ok) throw new Error(`holyWisp GET /_hw/hosts failed (${res.status})`);
		const data = (await res.json()) as HolyWispHostRecord[] | { hosts?: HolyWispHostRecord[] };
		const list = Array.isArray(data) ? data : Array.isArray(data?.hosts) ? data.hosts : [];
		return list
			.filter((entry) => typeof entry?.hostname === 'string' && typeof entry?.ip === 'string')
			.map((entry) => ({
				hostname: entry.hostname.trim().toLowerCase(),
				ip: entry.ip.trim(),
				...(entry.source ? { source: entry.source } : {}),
			}));
	}

	async upsertHost(entry: HolyWispHostRecord): Promise<void> {
		const res = await this.fetchImpl(`${this.baseUrl}hosts`, {
			method: 'POST',
			headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
			body: JSON.stringify({
				hostname: entry.hostname.trim().toLowerCase(),
				ip: entry.ip.trim(),
				source: entry.source ?? 'vibeos',
			}),
		});
		if (!res.ok) throw new Error(`holyWisp POST /_hw/hosts failed (${res.status})`);
	}

	async deleteHost(hostname: string): Promise<void> {
		const res = await this.fetchImpl(`${this.baseUrl}hosts/${encodeURIComponent(hostname.trim().toLowerCase())}`, {
			method: 'DELETE',
			headers: this.buildHeaders(),
		});
		if (!res.ok && res.status !== 404) {
			throw new Error(`holyWisp DELETE /_hw/hosts failed (${res.status})`);
		}
	}

	async getListeners(): Promise<HolyWispListenerRecord[]> {
		const res = await this.fetchImpl(`${this.baseUrl}listeners`, {
			method: 'GET',
			headers: this.buildHeaders(),
		});
		if (!res.ok) throw new Error(`holyWisp GET /_hw/listeners failed (${res.status})`);
		const data = (await res.json()) as HolyWispListenerRecord[] | { listeners?: HolyWispListenerRecord[] };
		const list = Array.isArray(data) ? data : Array.isArray(data?.listeners) ? data.listeners : [];
		return list.filter((l) => typeof l?.port === 'number');
	}
}

// ---------------------------------------------------------------------------
// Unified HostsTable (precedence: vibeos > holywisp > os)
// ---------------------------------------------------------------------------

const HOST_SOURCE_ORDER: readonly HostSource[] = ['vibeos', 'holywisp', 'os'];

function isIpv6Literal(ip: string): boolean {
	return ip.includes(':');
}

function normalizeHostKey(hostname: string): string {
	let h = hostname.trim().toLowerCase();
	if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
	while (h.endsWith('.')) h = h.slice(0, -1);
	return h;
}

export class HostsTable {
	private readonly layers: Record<HostSource, Map<string, { ipv4?: string; ipv6?: string }>> = {
		vibeos: new Map(),
		holywisp: new Map(),
		os: new Map(),
	};
	private versionCounter = 0;
	private readonly listeners = new Set<() => void>();

	constructor() {
		this.layers.os.set('localhost', { ipv4: '127.0.0.1', ipv6: '::1' });
	}

	get version(): number {
		return this.versionCounter;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private notify(): void {
		this.versionCounter++;
		for (const listener of [...this.listeners]) {
			try {
				listener();
			} catch {
				// Ignore subscriber errors.
			}
		}
	}

	setEntry(hostname: string, ip: string, source: HostSource = 'vibeos'): void {
		const key = normalizeHostKey(hostname);
		const cleanIp = ip.trim();
		if (!key || !cleanIp) return;
		const layer = this.layers[source];
		const prev = layer.get(key) ?? {};
		if (isIpv6Literal(cleanIp)) {
			prev.ipv6 = cleanIp;
		} else {
			prev.ipv4 = cleanIp;
		}
		layer.set(key, prev);
		this.notify();
	}

	removeEntry(hostname: string, source?: HostSource): void {
		const key = normalizeHostKey(hostname);
		if (!key) return;
		let changed = false;
		const targets = source ? [source] : HOST_SOURCE_ORDER;
		for (const src of targets) {
			if (this.layers[src].delete(key)) changed = true;
		}
		if (changed) this.notify();
	}

	replaceSource(source: HostSource, entries: ReadonlyArray<{ hostname: string; ip: string }>): void {
		const layer = this.layers[source];
		layer.clear();
		if (source === 'os') {
			layer.set('localhost', { ipv4: '127.0.0.1', ipv6: '::1' });
		}
		for (const entry of entries) {
			const key = normalizeHostKey(entry.hostname);
			const cleanIp = entry.ip.trim();
			if (!key || !cleanIp) continue;
			const cur = layer.get(key) ?? {};
			if (isIpv6Literal(cleanIp)) cur.ipv6 = cleanIp;
			else cur.ipv4 = cleanIp;
			layer.set(key, cur);
		}
		this.notify();
	}

	parseEtcHosts(text: string, source: HostSource = 'vibeos'): void {
		const parsed: Array<{ hostname: string; ip: string }> = [];
		for (const rawLine of text.split(/\r?\n/)) {
			const noComment = rawLine.split('#')[0]?.trim() ?? '';
			if (!noComment) continue;
			const parts = noComment.split(/\s+/);
			if (parts.length < 2) continue;
			const ip = parts[0];
			for (let i = 1; i < parts.length; i++) {
				if (parts[i]) parsed.push({ hostname: parts[i], ip });
			}
		}
		this.replaceSource(source, parsed);
	}

	formatEtcHosts(source?: HostSource): string {
		const lines: string[] = [];
		const map = this.toStompHostsMap(source);
		for (const [host, ip] of Object.entries(map)) {
			lines.push(`${ip}\t${host}`);
		}
		return `${lines.join('\n')}\n`;
	}

	resolve(hostname: string, family: 'ipv4' | 'ipv6' | 'any' = 'any'): string | null {
		const key = normalizeHostKey(hostname);
		if (!key) return null;
		for (const src of HOST_SOURCE_ORDER) {
			const rec = this.layers[src].get(key);
			if (!rec) continue;
			if (family === 'ipv4' && rec.ipv4) return rec.ipv4;
			if (family === 'ipv6' && rec.ipv6) return rec.ipv6;
			if (family === 'any') {
				if (rec.ipv4) return rec.ipv4;
				if (rec.ipv6) return rec.ipv6;
			}
		}
		return null;
	}

	toStompHostsMap(onlySource?: HostSource): Record<string, string> {
		const out: Record<string, string> = {};
		const sources = onlySource ? [onlySource] : [...HOST_SOURCE_ORDER].reverse();
		for (const src of sources) {
			for (const [host, rec] of this.layers[src].entries()) {
				const ip = rec.ipv4 ?? rec.ipv6;
				if (ip) out[host] = ip;
			}
		}
		return out;
	}

	async syncFromHolyWisp(control: HolyWispControlClient): Promise<void> {
		const remote = await control.getHosts();
		const hwEntries: Array<{ hostname: string; ip: string }> = [];
		const osEntries: Array<{ hostname: string; ip: string }> = [];
		for (const rec of remote) {
			if (rec.source === 'os') osEntries.push(rec);
			else if (rec.source !== 'vibeos') hwEntries.push(rec);
		}
		if (osEntries.length > 0) this.replaceSource('os', osEntries);
		this.replaceSource('holywisp', hwEntries);
	}

	async syncToHolyWisp(control: HolyWispControlClient, source: HostSource = 'vibeos'): Promise<void> {
		for (const [hostname, rec] of this.layers[source].entries()) {
			if (rec.ipv4) await control.upsertHost({ hostname, ip: rec.ipv4, source });
			if (rec.ipv6) await control.upsertHost({ hostname, ip: rec.ipv6, source });
		}
	}
}

// ---------------------------------------------------------------------------
// Unified LoopbackRouter (127.0.0.1 / ::1 bind/listen/accept/connect + STomp)
// ---------------------------------------------------------------------------

export interface LoopbackConnection {
	readonly localAddress: string;
	readonly localPort: number;
	readonly remoteAddress: string;
	readonly remotePort: number;
	readonly available: number;
	readonly closed: boolean;
	onReadable: (() => void) | null;
	send(data: Uint8Array): void;
	read(max: number, peek?: boolean): Uint8Array | null;
	waitReadable(timeoutMs?: number): Promise<void>;
	close(): void;
}

class MemoryLoopbackEnd implements LoopbackConnection {
	peer: MemoryLoopbackEnd | null = null;
	private readonly queue: Uint8Array[] = [];
	private queuedBytes = 0;
	private isClosed = false;
	private waiters: Array<() => void> = [];
	onReadable: (() => void) | null = null;

	constructor(
		readonly localAddress: string,
		readonly localPort: number,
		readonly remoteAddress: string,
		readonly remotePort: number,
	) {}

	get available(): number {
		return this.queuedBytes;
	}

	get closed(): boolean {
		return this.isClosed;
	}

	enqueue(data: Uint8Array): void {
		if (this.isClosed || data.byteLength === 0) return;
		this.queue.push(data.slice());
		this.queuedBytes += data.byteLength;
		this.wake();
	}

	markPeerClosed(): void {
		if (this.isClosed) return;
		this.isClosed = true;
		this.wake();
	}

	send(data: Uint8Array): void {
		if (this.isClosed || !this.peer || this.peer.closed) return;
		this.peer.enqueue(data);
	}

	read(max: number, peek = false): Uint8Array | null {
		if (this.queuedBytes === 0) return null;
		const want = Math.min(max, this.queuedBytes);
		const out = new Uint8Array(want);
		let off = 0;
		if (peek) {
			for (const chunk of this.queue) {
				const take = Math.min(chunk.byteLength, want - off);
				out.set(chunk.subarray(0, take), off);
				off += take;
				if (off >= want) break;
			}
			return out;
		}
		while (off < want && this.queue.length > 0) {
			const head = this.queue[0];
			const need = want - off;
			if (head.byteLength <= need) {
				out.set(head, off);
				off += head.byteLength;
				this.queue.shift();
			} else {
				out.set(head.subarray(0, need), off);
				this.queue[0] = head.subarray(need);
				off += need;
			}
		}
		this.queuedBytes -= off;
		return out;
	}

	waitReadable(timeoutMs = 0): Promise<void> {
		if (this.queuedBytes > 0 || this.isClosed) return Promise.resolve();
		return new Promise((resolve) => {
			let timer: ReturnType<typeof setTimeout> | null = null;
			const done = (): void => {
				if (timer !== null) clearTimeout(timer);
				const idx = this.waiters.indexOf(done);
				if (idx >= 0) this.waiters.splice(idx, 1);
				resolve();
			};
			this.waiters.push(done);
			if (timeoutMs > 0) timer = setTimeout(done, timeoutMs);
		});
	}

	close(): void {
		if (this.isClosed) return;
		this.isClosed = true;
		this.peer?.markPeerClosed();
		this.wake();
	}

	private wake(): void {
		const list = this.waiters.splice(0);
		for (const fn of list) fn();
		this.onReadable?.();
	}
}

export interface LoopbackBindOptions {
	proto?: 'tcp' | 'udp';
	address: string;
	port: number;
	reuseAddr?: boolean;
	exclusiveAddrUse?: boolean;
	ownerId?: string;
}

export interface LoopbackBindingHandle {
	readonly id: number;
	readonly proto: 'tcp' | 'udp';
	readonly address: string;
	readonly port: number;
	readonly reuseAddr: boolean;
	readonly exclusiveAddrUse: boolean;
	listen(onAccept: (conn: LoopbackConnection) => void, backlog?: number): void;
	unbind(): void;
}

export interface StompLoopbackRequest {
	url: string;
	method?: string;
	headers?: Record<string, string> | Array<[string, string]>;
	body?: Uint8Array | string | null;
}

export interface StompLoopbackResponse {
	status: number;
	statusText: string;
	headers: Array<[string, string]>;
	body: Uint8Array;
}

export type StompLoopbackHandler = (req: StompLoopbackRequest) => Promise<StompLoopbackResponse | null>;

interface LoopbackBindingRecord {
	id: number;
	proto: 'tcp' | 'udp';
	address: string;
	family: 'ipv4' | 'ipv6';
	port: number;
	reuseAddr: boolean;
	exclusiveAddrUse: boolean;
	ownerId: string;
	listening: boolean;
	backlogMax: number;
	onAccept: ((conn: LoopbackConnection) => void) | null;
}

export function normalizeLoopbackAddress(raw: string): string {
	let a = raw.trim().toLowerCase();
	if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
	if (a === 'localhost') return '127.0.0.1';
	if (a === '0:0:0:0:0:0:0:1' || a === '::ffff:127.0.0.1') return a === '::ffff:127.0.0.1' ? '127.0.0.1' : '::1';
	if (a === '0:0:0:0:0:0:0:0') return '::';
	return a;
}

export function isLoopbackAddress(raw: string): boolean {
	const a = normalizeLoopbackAddress(raw);
	return a === '::1' || a === '127.0.0.1' || a.startsWith('127.');
}

function addressFamily(addr: string): 'ipv4' | 'ipv6' {
	return addr.includes(':') ? 'ipv6' : 'ipv4';
}

function addressConflicts(a: string, b: string): boolean {
	if (a === b) return true;
	if (a === '0.0.0.0' && addressFamily(b) === 'ipv4') return true;
	if (b === '0.0.0.0' && addressFamily(a) === 'ipv4') return true;
	if (a === '::' || b === '::') return true;
	return false;
}

const loopbackEnc = new TextEncoder();
const loopbackDec = new TextDecoder();

export class LoopbackRouter {
	private readonly bindings = new Map<number, LoopbackBindingRecord>();
	private nextBindingId = 1;
	private nextEphemeralPort = 49152;

	private allocEphemeralPort(proto: 'tcp' | 'udp'): number {
		for (let i = 0; i < 16384; i++) {
			const p = this.nextEphemeralPort;
			this.nextEphemeralPort = p >= 65535 ? 49152 : p + 1;
			let used = false;
			for (const b of this.bindings.values()) {
				if (b.proto === proto && b.port === p) {
					used = true;
					break;
				}
			}
			if (!used) return p;
		}
		throw new Error('EADDRINUSE: no ephemeral loopback ports available');
	}

	bind(options: LoopbackBindOptions): LoopbackBindingHandle {
		const proto = options.proto ?? 'tcp';
		const address = normalizeLoopbackAddress(options.address);
		const family = addressFamily(address);
		const reuseAddr = options.reuseAddr === true;
		const exclusiveAddrUse = options.exclusiveAddrUse === true;
		const port = options.port === 0 ? this.allocEphemeralPort(proto) : options.port & 0xffff;

		for (const existing of this.bindings.values()) {
			if (existing.proto !== proto || existing.port !== port) continue;
			if (!addressConflicts(existing.address, address)) continue;
			if (existing.exclusiveAddrUse || exclusiveAddrUse || !reuseAddr) {
				const err = new Error(`EADDRINUSE: ${proto} ${address}:${port} is already bound`) as Error & { code?: string };
				err.code = 'EADDRINUSE';
				throw err;
			}
		}

		const id = this.nextBindingId++;
		const rec: LoopbackBindingRecord = {
			id,
			proto,
			address,
			family,
			port,
			reuseAddr,
			exclusiveAddrUse,
			ownerId: options.ownerId ?? 'vibeos',
			listening: false,
			backlogMax: 128,
			onAccept: null,
		};
		this.bindings.set(id, rec);

		return {
			id,
			proto,
			address,
			port,
			reuseAddr,
			exclusiveAddrUse,
			listen: (onAccept: (conn: LoopbackConnection) => void, backlog = 128): void => {
				const cur = this.bindings.get(id);
				if (!cur) throw new Error('Loopback binding is closed');
				cur.listening = true;
				cur.backlogMax = Math.max(1, backlog);
				cur.onAccept = onAccept;
			},
			unbind: (): void => {
				this.bindings.delete(id);
			},
		};
	}

	listListeners(): HolyWispListenerRecord[] {
		const out: HolyWispListenerRecord[] = [];
		for (const b of this.bindings.values()) {
			if (!b.listening) continue;
			out.push({ proto: b.proto, address: b.address, port: b.port, owner: b.ownerId });
		}
		return out;
	}

	private findListener(address: string, port: number, proto: 'tcp' | 'udp' = 'tcp'): LoopbackBindingRecord | null {
		const norm = normalizeLoopbackAddress(address);
		const fam = addressFamily(norm);
		let wildcardMatch: LoopbackBindingRecord | null = null;
		let crossLoopbackMatch: LoopbackBindingRecord | null = null;
		// Prefer most recently bound listener when SO_REUSEADDR allowed multiple bindings.
		const all = [...this.bindings.values()].reverse();
		for (const b of all) {
			if (!b.listening || b.proto !== proto || b.port !== port) continue;
			if (b.address === norm) return b;
			if (!wildcardMatch && ((b.address === '0.0.0.0' && fam === 'ipv4') || b.address === '::')) {
				wildcardMatch = b;
			}
			if (!crossLoopbackMatch && isLoopbackAddress(norm) && isLoopbackAddress(b.address)) {
				crossLoopbackMatch = b;
			}
		}
		return wildcardMatch ?? crossLoopbackMatch;
	}

	connect(options: { address: string; port: number; clientPort?: number }): LoopbackConnection | null {
		const normAddr = normalizeLoopbackAddress(options.address);
		const listener = this.findListener(normAddr, options.port & 0xffff, 'tcp');
		if (!listener || !listener.onAccept) return null;

		const clientPort = options.clientPort ?? this.allocEphemeralPort('tcp');
		const clientEnd = new MemoryLoopbackEnd(normAddr, clientPort, listener.address, listener.port);
		const serverEnd = new MemoryLoopbackEnd(listener.address, listener.port, normAddr, clientPort);
		clientEnd.peer = serverEnd;
		serverEnd.peer = clientEnd;
		listener.onAccept(serverEnd);
		return clientEnd;
	}

	createStompLoopbackHandler(hostsTable: HostsTable = sharedHostsTable): StompLoopbackHandler {
		return async (req: StompLoopbackRequest): Promise<StompLoopbackResponse | null> => {
			let parsedUrl: URL;
			try {
				parsedUrl = new URL(req.url);
			} catch {
				return null;
			}
			if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;

			const rawHost = parsedUrl.hostname;
			const normalizedHost = normalizeHostKey(rawHost);
			let targetIp: string | null = null;
			if (isLoopbackAddress(normalizedHost)) {
				targetIp = normalizeLoopbackAddress(normalizedHost);
			} else {
				const resolved = hostsTable.resolve(normalizedHost, 'any');
				if (resolved && isLoopbackAddress(resolved)) {
					targetIp = normalizeLoopbackAddress(resolved);
				}
			}
			if (!targetIp) return null;

			const port = parsedUrl.port ? Number.parseInt(parsedUrl.port, 10) : parsedUrl.protocol === 'https:' ? 443 : 80;
			const conn = this.connect({ address: targetIp, port });
			if (!conn) return null;

			const method = (req.method ?? 'GET').toUpperCase();
			const path = `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`;
			const headerEntries: Array<[string, string]> = Array.isArray(req.headers)
				? req.headers.map(([k, v]) => [k, v])
				: req.headers
					? Object.entries(req.headers)
					: [];

			let hasHostHeader = false;
			let hasContentLength = false;
			const headerLines: string[] = [`${method} ${path} HTTP/1.1`];
			for (const [k, v] of headerEntries) {
				const lower = k.toLowerCase();
				if (lower === 'host') hasHostHeader = true;
				if (lower === 'content-length') hasContentLength = true;
				if (lower === 'connection') continue;
				headerLines.push(`${k}: ${v}`);
			}
			// Preserve original Host header (never rewrite to 127.0.0.1).
			if (!hasHostHeader) {
				headerLines.push(`Host: ${parsedUrl.host}`);
			}
			const bodyBytes =
				req.body == null
					? new Uint8Array(0)
					: typeof req.body === 'string'
						? loopbackEnc.encode(req.body)
						: req.body;
			if (bodyBytes.byteLength > 0 && !hasContentLength) {
				headerLines.push(`Content-Length: ${bodyBytes.byteLength}`);
			}
			headerLines.push('Connection: close', '', '');

			const headBytes = loopbackEnc.encode(headerLines.join('\r\n'));
			conn.send(headBytes);
			if (bodyBytes.byteLength > 0) conn.send(bodyBytes);

			const chunks: Uint8Array[] = [];
			let totalBytes = 0;
			const deadline = Date.now() + 5000;
			while (!conn.closed && Date.now() < deadline) {
				const chunk = conn.read(65536);
				if (chunk && chunk.byteLength > 0) {
					chunks.push(chunk);
					totalBytes += chunk.byteLength;
					continue;
				}
				const rem = deadline - Date.now();
				if (rem <= 0) break;
				await conn.waitReadable(Math.min(500, rem));
			}
			// Drain any final bytes queued before close.
			for (;;) {
				const tail = conn.read(65536);
				if (!tail || tail.byteLength === 0) break;
				chunks.push(tail);
				totalBytes += tail.byteLength;
			}
			conn.close();

			const full = new Uint8Array(totalBytes);
			let offset = 0;
			for (const c of chunks) {
				full.set(c, offset);
				offset += c.byteLength;
			}

			let sep = -1;
			for (let i = 0; i + 3 < full.byteLength; i++) {
				if (full[i] === 13 && full[i + 1] === 10 && full[i + 2] === 13 && full[i + 3] === 10) {
					sep = i;
					break;
				}
			}
			if (sep < 0) {
				return { status: 502, statusText: 'Bad Gateway', headers: [], body: new Uint8Array(0) };
			}
			const rawHead = loopbackDec.decode(full.subarray(0, sep));
			const lines = rawHead.split('\r\n');
			const statusMatch = /^HTTP\/\d\.\d\s+(\d{3})\s*(.*)$/.exec(lines[0] ?? '');
			const status = statusMatch ? Number.parseInt(statusMatch[1], 10) : 200;
			const statusText = statusMatch ? statusMatch[2] ?? '' : 'OK';
			const respHeaders: Array<[string, string]> = [];
			for (let i = 1; i < lines.length; i++) {
				const colon = lines[i].indexOf(':');
				if (colon <= 0) continue;
				respHeaders.push([lines[i].slice(0, colon).trim(), lines[i].slice(colon + 1).trim()]);
			}
			return {
				status,
				statusText,
				headers: respHeaders,
				body: full.subarray(sep + 4),
			};
		};
	}
}

export const sharedHostsTable = new HostsTable();
export const sharedLoopbackRouter = new LoopbackRouter();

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
		discoverRuntime: typeof discoverHolyWispRuntime;
		hostsTable: HostsTable;
		loopbackRouter: LoopbackRouter;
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
	discoverRuntime: discoverHolyWispRuntime,
	hostsTable: sharedHostsTable,
	loopbackRouter: sharedLoopbackRouter,
};
