// Single shared pure-TS Wisp transport and client loader for vibeOS.
// Dynamically imports the single vendored /scripts/stomp/transport.mjs bundle
// (26 KB, zero WASM, zero SharedArrayBuffer, automatic WebTransport -> WebSocket
// fallback) so Stomp, proxy-runner, desktopSpotlight, and direct vibeOS TCP/UDP
// clients share one runtime with zero duplication or main-bundle bloat.

import { assetUrl } from './types';
import { getRelayUrl, onRelayChange, resolveRelayUrl, supportsWebTransport } from './relayEndpoints';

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

let modulePromise: Promise<HolyWispModuleExports> | null = null;
let sharedClient: WispClientInstance | null = null;
let sharedClientRelay: string | null = null;
let sharedClientConnectPromise: Promise<WispClientInstance> | null = null;

onRelayChange((nextRelay) => {
	if (sharedClient && sharedClientRelay && sharedClientRelay !== nextRelay) {
		try {
			sharedClient.close();
		} catch {
			// Ignore close errors on stale relay switch.
		}
		sharedClient = null;
		sharedClientRelay = null;
		sharedClientConnectPromise = null;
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
	const targetRelay = relayUrl ?? (await resolveRelayUrl());
	if (sharedClient && sharedClient.ready && sharedClientRelay === targetRelay) {
		return sharedClient;
	}
	if (sharedClientConnectPromise && sharedClientRelay === targetRelay) {
		return sharedClientConnectPromise;
	}
	if (sharedClient && sharedClientRelay !== targetRelay) {
		try {
			sharedClient.close();
		} catch {
			// Ignore errors closing previous relay client.
		}
		sharedClient = null;
	}
	sharedClientRelay = targetRelay;
	sharedClientConnectPromise = (async () => {
		const mod = await loadHolyWispModule();
		const client = new mod.WispClient({
			wisp: targetRelay,
			wispV2: true,
			webTransport: supportsWebTransport(),
			transparentHttp: true,
		});
		await client.connect();
		sharedClient = client;
		return client;
	})().finally(() => {
		sharedClientConnectPromise = null;
	});
	return sharedClientConnectPromise;
}

export async function openWispTcpStream(
	host: string,
	port: number,
	handlers: WispStreamHandlers,
	relayUrl?: string,
): Promise<{ client: WispClientInstance; streamId: number }> {
	const client = await getSharedWispClient(relayUrl);
	const streamId = client.openStream(1, host, port, handlers);
	return { client, streamId };
}

export async function openWispUdpStream(
	host: string,
	port: number,
	handlers: WispStreamHandlers,
	relayUrl?: string,
): Promise<{ client: WispClientInstance; streamId: number }> {
	const client = await getSharedWispClient(relayUrl);
	const streamId = client.openStream(2, host, port, handlers);
	return { client, streamId };
}

// Expose the single shared client helpers lazily for desktop apps and guest tools.
(globalThis as unknown as {
	__vibeosWispClient?: {
		getRelayUrl: typeof getRelayUrl;
		loadModule: typeof loadHolyWispModule;
		getClient: typeof getSharedWispClient;
		openTcpStream: typeof openWispTcpStream;
		openUdpStream: typeof openWispUdpStream;
	};
}).__vibeosWispClient = {
	getRelayUrl,
	loadModule: loadHolyWispModule,
	getClient: getSharedWispClient,
	openTcpStream: openWispTcpStream,
	openUdpStream: openWispUdpStream,
};
