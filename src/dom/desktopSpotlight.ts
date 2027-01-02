// Desktop spotlight widget powered by vendored zero-SW Stomp DirectLoader in scripts/stomp/.
import './desktopSpotlight.css';
import { assetUrl } from './types';
import { isRelayAvailable, resolveReachableRelayUrl, supportsWebTransport } from './relayEndpoints';

export interface DirectTransportResponse {
	body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string | null;
	headers: HeadersInit;
	status: number;
	statusText: string;
}

export interface DirectTransportInstance {
	ready: boolean;
	init(): Promise<void>;
	request(
		remote: URL,
		method: string,
		body: BodyInit | null,
		headers: [string, string][],
		signal?: AbortSignal
	): Promise<DirectTransportResponse>;
	dispose?: () => void;
}

export interface DirectFrameHandle {
	destroy(): void;
	postMessage?(data: unknown, targetOrigin?: string): void;
}

export interface DirectFrameInitContext {
	url: string;
	isTop: boolean;
}

export interface DirectErrorInfo {
	url?: string;
	stage?: string;
	error?: unknown;
}

export interface DirectMountOptions {
	html?: string;
	referrer?: string;
	preload?: boolean;
}

export interface DirectShadowMountOptions extends DirectMountOptions {
	workerUrl?: string;
	inProcess?: boolean;
	onNavigate?: (url: string, info?: { method?: string; tabId?: string }) => boolean | void;
}

export interface DirectLoaderHandle {
	mount(iframe: HTMLIFrameElement, url: string, options?: DirectMountOptions): Promise<DirectFrameHandle>;
	mountShadow?(container: HTMLElement, url: string, options?: DirectShadowMountOptions): Promise<DirectFrameHandle>;
	prefetch(urls: string[], kind?: 'script' | 'style' | 'raw'): Promise<void>;
	dispose(): void;
}

export interface DirectLoaderCreateOptions {
	transport: DirectTransportInstance;
	wasm?: string;
	obfuscateDom?: boolean;
	useEdgeBundle?: boolean;
	apiName?: string;
	frameBridge?: string;
	onFrameMessage?: (data: unknown, frame: DirectFrameHandle) => void;
	onOpen?: (url: string, target?: string, features?: string) => void;
	onNavigate?: (url: string, frame: DirectFrameHandle) => boolean | void;
	onFrameInit?: (win: Window, ctx: DirectFrameInitContext) => void;
	onError?: (err: DirectErrorInfo) => void;
}

export interface DirectModuleExports {
	createDirectLoader(options: DirectLoaderCreateOptions): Promise<DirectLoaderHandle>;
}

interface FallbackCard {
	id: string;
	badge: string;
	title: string;
	body: string;
	cta: string;
	url: string;
	accent: string;
}

export interface DesktopSpotlightOptions {
	host: HTMLElement;
	openUrl: (url: string, meta?: { fromAd?: boolean }) => void;
	bootDelayMs?: number;
	fillTimeoutMs?: number;
	closeCooldownMs?: () => number;
	createTransport?: (workerUrl: string, epoxyUrl: string) => Promise<DirectTransportInstance>;
	loadDirectModule?: (directUrl: string) => Promise<DirectModuleExports>;
}

export interface DesktopSpotlightHandle {
	dismiss(): void;
}

const STOMP_DIR = '/scripts/stomp/';
const CANONICAL_HOST = 'fracit.al';
const SUPPORT_URL = 'https://fracit.al/';
const FRAME_PATH = '/_/v';
const FRAME_BRIDGE = '__frAdBridge';
const SLOTS = ['left-rail-1', 'mobile-unit-tabs'] as const;
const SLOT_WIDTH = 300;
const FILL_TIMEOUT_MS = 45000;
const BOOT_DELAY_MS = 600;
const WORKER_INIT_TIMEOUT_MS = 15000;
const AD_FREE_KEY = 'fr:adFreeUntil';
const AD_FREE_DURATION_MS = 3600_000;
const CLOSE_MIN_MS = 5 * 60_000;
const CLOSE_RANGE_MS = 5 * 60_000;
const REWARD_INITIAL_DELAY_MS = 1500;
const REWARD_RELOAD_DELAY_MS = 200;
const REWARD_APPEAR_TIMEOUT_MS = 10_000;
const REWARD_GONE_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 0x7fffffff;
const FILL_STATES = new Set(['playing', 'filled', 'loaded', 'render', 'impression']);
const DEST_PARAMS = ['adurl', 'url', 'dest', 'destination', 'redirect', 'u', 'r'] as const;

const WORKER_RPC_ID = 'stomp-transport-worker';
const PORT_RPC_ID = 'transport';
const TRANSPORT_GONE_KEY = '$stomp$transportGone';
const BODY_HIGH_WATER = 4 * 1024 * 1024;

// Built-in first-party house cards matching Fracital FallbackSidebarCard when ad slots are blocked or unfilled.
const BUILTIN_HOUSE_CARDS: readonly FallbackCard[] = [
	{
		id: 'house-support',
		badge: 'Sponsored',
		title: 'Keep Browsing Fast & Free',
		body: 'Allow ads on this site or grab Premium to help cover relay bandwidth and hosting.',
		cta: 'Support Us',
		url: SUPPORT_URL,
		accent: '#3b82f6',
	},
	{
		id: 'house-premium',
		badge: 'Sponsored',
		title: 'Go Ad-Free with Premium',
		body: 'Remove ads across browsing and music, get cloud perks, and keep the servers fast.',
		cta: 'Support Us',
		url: SUPPORT_URL,
		accent: '#7c5cff',
	},
];

// Ad-network hostnames routed over holyWisp transparent HTTP/S (Wisp v2 extension 0xE5)
// so Prebid/GPT bidders do not hit Epoxy TLS handshake EOFs.
const AD_TRANSPARENT_DOMAINS: string[] = [
	'rev.iq',
	'*.rev.iq',
	'*.r9x.in',
	'gvl.inth.app',
	'user.consent.rocks',
	'*.escalated.io',
	'*.doubleclick.net',
	'googlesyndication.com',
	'*.googlesyndication.com',
	'*.googleadservices.com',
	'*.googletagservices.com',
	'*.adtrafficquality.google',
	'imasdk.googleapis.com',
	'*.2mdn.net',
	'*.risecodes.com',
	'*.onlinemediasolutions.com',
	'*.pubx.ai',
	'*.pubmatic.com',
	'*.openx.net',
	'*.adnxs.com',
	'*.adnxs-simple.com',
	'*.3lift.com',
	'*.criteo.com',
	'*.criteo.net',
	'*.rlcdn.com',
	'id5-sync.com',
	'*.id5-sync.com',
	'*.adsrvr.org',
	'*.media.net',
	'*.gumgum.com',
	'*.inmobi.com',
	'*.missena.io',
	'*.sparteo.com',
	'*.smilewanted.com',
	'*.trustedstack.com',
	'*.richaudience.com',
	'*.nexx360.io',
	'*.omni-dex.io',
	'*.servenobids.com',
	'*.yellowblue.io',
	'*.dotomi.com',
	'*.cootlogix.com',
	'*.marphezis.com',
	'*.bbvms.com',
	'bids.ws',
	'*.bids.ws',
	'*.genieesspv.jp',
	'*.gssprt.jp',
	'*.iionads.com',
	'*.apester.com',
	'*.amazon-adsystem.com',
	'*.rubiconproject.com',
	'*.casalemedia.com',
	'*.indexww.com',
	'*.flashtalking.com',
	'*.adform.net',
	'*.serving-sys.com',
	'*.sharethrough.com',
	'*.smartadserver.com',
	'*.yieldmo.com',
	'*.kargo.com',
	'*.adroll.com',
	'*.stackadapt.com',
];

const PREFETCH_SCRIPTS = [
	`https://js.rev.iq/${CANONICAL_HOST}`,
	'https://securepubads.g.doubleclick.net/tag/js/gpt.js',
];

type RpcResult = [unknown, Transferable[]] | void;
type RpcHandler = (args: unknown) => RpcResult | Promise<RpcResult>;

interface RpcEnvelope {
	$type: 'request' | 'response';
	$token: number;
	$method?: string;
	$args?: unknown;
	$data?: unknown;
	$error?: string;
}

class RpcPeer {
	private counter = 0;
	private pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();
	private aborted: string | undefined;

	constructor(
		private readonly methods: Record<string, RpcHandler>,
		private readonly id: string,
		private readonly sendRaw: (msg: unknown, transfer: Transferable[]) => void
	) {}

	receive(msg: unknown): void {
		if (!msg || typeof msg !== 'object') return;
		const pkt = (msg as Record<string, unknown>)[this.id] as RpcEnvelope | undefined;
		if (!pkt || typeof pkt !== 'object') return;
		if (pkt.$type === 'response') {
			const entry = this.pending.get(pkt.$token);
			if (!entry) return;
			this.pending.delete(pkt.$token);
			if (pkt.$error !== undefined) {
				entry.reject(new Error(pkt.$error));
			} else {
				entry.resolve(pkt.$data);
			}
			return;
		}
		if (pkt.$type === 'request') {
			const method = pkt.$method;
			const handler = method ? this.methods[method] : undefined;
			let result: RpcResult | Promise<RpcResult>;
			try {
				if (!handler) throw new Error(`Unknown RPC method ${String(method)}`);
				result = handler(pkt.$args);
			} catch (err) {
				this.sendRaw(
					{
						[this.id]: {
							$type: 'response',
							$token: pkt.$token,
							$error: err instanceof Error ? err.message : String(err),
						},
					},
					[]
				);
				return;
			}
			Promise.resolve(result).then(
				(res) => {
					this.sendRaw(
						{
							[this.id]: {
								$type: 'response',
								$token: pkt.$token,
								$data: res ? res[0] : undefined,
							},
						},
						res ? res[1] : []
					);
				},
				(err) => {
					this.sendRaw(
						{
							[this.id]: {
								$type: 'response',
								$token: pkt.$token,
								$error: err instanceof Error ? err.message : String(err),
							},
						},
						[]
					);
				}
			);
		}
	}

	call<T = unknown>(method: string, args: unknown, transfer: Transferable[] = []): Promise<T> {
		if (this.aborted !== undefined) return Promise.reject(new Error(this.aborted));
		const token = this.counter++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(token, {
				resolve: resolve as (val: unknown) => void,
				reject,
			});
			this.sendRaw(
				{
					[this.id]: {
						$type: 'request',
						$method: method,
						$args: args,
						$token: token,
					},
				},
				transfer
			);
		});
	}

	abort(reason: string): void {
		this.aborted = reason;
		for (const entry of this.pending.values()) {
			entry.reject(new Error(reason));
		}
		this.pending.clear();
	}
}

function bodyPortToStream(port: MessagePort): ReadableStream<Uint8Array> {
	let open = true;
	let received = 0;
	let credited = 0;
	const closePort = (): void => {
		if (!open) return;
		open = false;
		try {
			port.close();
		} catch {
			// ignore already closed port
		}
	};

	return new ReadableStream<Uint8Array>(
		{
			start(controller) {
				port.addEventListener('message', (event: MessageEvent) => {
					if (!open) return;
					const msg = event.data as
						| { type: 'data'; data: Uint8Array | Uint8Array[] }
						| { type: 'end' }
						| { type: 'error'; error: unknown }
						| null;
					if (!msg || typeof msg !== 'object') return;
					if (msg.type === 'data') {
						const chunks = Array.isArray(msg.data) ? msg.data : [msg.data];
						for (let i = 0; i < chunks.length; i++) {
							const chunk = chunks[i];
							received += chunk.byteLength;
							controller.enqueue(chunk);
						}
					} else if (msg.type === 'end') {
						closePort();
						controller.close();
					} else if (msg.type === 'error') {
						closePort();
						controller.error(msg.error);
					}
				});
				port.start();
			},
			pull(controller) {
				if (!open) return;
				const want = BODY_HIGH_WATER - (controller.desiredSize ?? 0);
				const target = received - want;
				const delta = target - credited;
				const uncredited = received - credited;
				if (
					delta >= BODY_HIGH_WATER / 8 ||
					(delta > 0 && target === received && uncredited >= BODY_HIGH_WATER / 2)
				) {
					credited = target;
					port.postMessage({ type: 'credit', bytes: delta });
				}
			},
			cancel(reason) {
				if (!open) return;
				try {
					port.postMessage({ type: 'cancel', reason: String(reason) });
				} catch {
					// ignore cancel post on closed port
				}
				closePort();
			},
		},
		{
			highWaterMark: BODY_HIGH_WATER,
			size: (chunk) => chunk.byteLength,
		}
	);
}

function bodyTransferables(body: BodyInit | null): Transferable[] {
	if (body instanceof ArrayBuffer || body instanceof ReadableStream) {
		return [body as Transferable];
	}
	return [];
}

async function createWorkerTransport(workerUrl: string, epoxyUrl: string): Promise<DirectTransportInstance> {
	const resolvedWorkerUrl = new URL(workerUrl, location.href);
	const resolvedEpoxyUrl = new URL(epoxyUrl, location.href).href;
	const worker = new Worker(resolvedWorkerUrl);

	let rejectWorkerError!: (err: Error) => void;
	const workerErrorPromise = new Promise<never>((_resolve, reject) => {
		rejectWorkerError = reject;
	});
	workerErrorPromise.catch(() => undefined);

	worker.addEventListener('error', (ev) => {
		rejectWorkerError(new Error(ev.message || `Transport worker failed at ${resolvedWorkerUrl.href}`));
	});

	const workerRpc = new RpcPeer(
		{
			decorate: (args) => {
				const { headers } = args as { headers: [string, string][] };
				return [headers, []];
			},
			admit: () => [true, []],
			tick: () => undefined,
			carrier: () => undefined,
			transportNote: () => undefined,
		},
		WORKER_RPC_ID,
		(msg, transfer) => worker.postMessage(msg, transfer)
	);

	worker.addEventListener('message', (ev) => {
		workerRpc.receive(ev.data);
	});

	const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => {
		let timer = 0;
		return Promise.race([
			promise,
			workerErrorPromise,
			new Promise<never>((_resolve, reject) => {
				timer = window.setTimeout(() => {
					reject(new Error(`${label} timed out after ${WORKER_INIT_TIMEOUT_MS} ms`));
				}, WORKER_INIT_TIMEOUT_MS);
			}),
		]).finally(() => {
			if (timer) window.clearTimeout(timer);
		});
	};

	const terminateWorker = (): void => {
		workerRpc.abort('Transport worker terminated');
		try {
			worker.terminate();
		} catch {
			// ignore terminate errors
		}
	};

	const resolvedFallbackUrl = new URL(assetUrl(`${STOMP_DIR}epoxy/index.mjs`), location.href).href;
	try {
		const wispUrl = await resolveReachableRelayUrl();
		if (!wispUrl) {
			throw new Error('Wisp relay offline');
		}
		await withTimeout(
			workerRpc.call('init', {
				module: resolvedEpoxyUrl,
				options: [{ wisp: wispUrl, webTransport: supportsWebTransport(wispUrl) }],
				fallbackModule: resolvedFallbackUrl,
				webTransport: supportsWebTransport(wispUrl),
				transparentDomains: AD_TRANSPARENT_DOMAINS,
			}),
			'Transport worker init'
		);
	} catch (err) {
		terminateWorker();
		throw err;
	}

	const channel = new MessageChannel();
	const port = channel.port1;
	let resolveReady!: () => void;
	const readyPromise = new Promise<void>((resolve) => {
		resolveReady = resolve;
	});

	const portRpc = new RpcPeer(
		{
			ready: () => {
				resolveReady();
				return undefined;
			},
			waiting: () => undefined,
		},
		PORT_RPC_ID,
		(msg, transfer) => port.postMessage(msg, transfer)
	);

	port.addEventListener('message', (ev) => {
		const data = ev.data as Record<string, unknown> | null;
		if (data && typeof data === 'object' && TRANSPORT_GONE_KEY in data) {
			portRpc.abort('Transport port closed');
			try {
				port.close();
			} catch {
				// ignore close errors
			}
			return;
		}
		portRpc.receive(data);
	});
	port.start();

	workerRpc.call('serve', channel.port2, [channel.port2]).catch((err) => {
		rejectWorkerError(err instanceof Error ? err : new Error(String(err)));
	});

	try {
		await withTimeout(readyPromise, 'Transport port ready');
	} catch (err) {
		portRpc.abort('Transport port failed');
		try {
			port.close();
		} catch {
			// ignore close errors
		}
		terminateWorker();
		throw err;
	}

	let disposed = false;
	const transport: DirectTransportInstance = {
		ready: true,
		async init() {
			await readyPromise;
		},
		async request(remote, method, body, headers, signal) {
			if (signal?.aborted) {
				throw signal.reason ?? new DOMException('Aborted', 'AbortError');
			}
			const raw = await portRpc.call<{
				body: unknown;
				headers: HeadersInit;
				status: number;
				statusText: string;
			}>(
				'request',
				{
					remote: remote.href,
					method,
					body,
					headers,
				},
				bodyTransferables(body)
			);
			const rawBody = raw.body as { $stompBodyPort?: MessagePort } | null;
			const resolvedBody =
				rawBody && typeof rawBody === 'object' && rawBody.$stompBodyPort instanceof MessagePort
					? bodyPortToStream(rawBody.$stompBodyPort)
					: (raw.body as DirectTransportResponse['body']);
			return {
				body: resolvedBody,
				headers: raw.headers,
				status: raw.status,
				statusText: raw.statusText,
			};
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			transport.ready = false;
			workerRpc.call('goodbye', undefined).catch(() => undefined);
			portRpc.abort('Transport disposed');
			try {
				port.close();
			} catch {
				// ignore close errors
			}
			terminateWorker();
		},
	};

	return transport;
}

function readAdFreeUntil(): number {
	try {
		const raw = localStorage.getItem(AD_FREE_KEY);
		if (!raw) return 0;
		const parsed = Number(raw);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
	} catch {
		return 0;
	}
}

function writeAdFreeUntil(until: number): void {
	try {
		localStorage.setItem(AD_FREE_KEY, String(until));
	} catch {
		// ignore storage errors
	}
}

export function buildFrameUrl(slot: string, tag: string, includeMaxWidth = true): string {
	const params = new URLSearchParams({ slot });
	if (includeMaxWidth) params.set('mw', String(SLOT_WIDTH));
	params.set('t', tag);
	return `https://${CANONICAL_HOST}${FRAME_PATH}?${params.toString()}`;
}

export function unwrapDestination(rawUrl: string): string | null {
	try {
		const parsed = new URL(rawUrl);
		for (const key of DEST_PARAMS) {
			const val = parsed.searchParams.get(key);
			if (!val || !/^https?:\/\//i.test(val)) continue;
			const target = new URL(val);
			if (target.hostname !== parsed.hostname) return target.href;
		}
	} catch {
		return null;
	}
	return null;
}

function isDocumentHidden(): boolean {
	try {
		return Boolean(globalThis.document?.hidden);
	} catch {
		return false;
	}
}

function createIconSvg(pathData: string, evenOdd = true): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	if (evenOdd) {
		path.setAttribute('fill-rule', 'evenodd');
		path.setAttribute('clip-rule', 'evenodd');
	}
	path.setAttribute('d', pathData);
	svg.append(path);
	return svg;
}

function createCloseIcon(): SVGSVGElement {
	return createIconSvg(
		'M5.47 5.47a.75.75 0 0 1 1.06 0L12 10.94l5.47-5.47a.75.75 0 1 1 1.06 1.06L13.06 12l5.47 5.47a.75.75 0 1 1-1.06 1.06L12 13.06l-5.47 5.47a.75.75 0 0 1-1.06-1.06L10.94 12 5.47 6.53a.75.75 0 0 1 0-1.06Z',
		true
	);
}

function createHeartIcon(): SVGSVGElement {
	return createIconSvg(
		'm11.645 20.91-.007-.003-.022-.012a15.247 15.247 0 0 1-.383-.218 25.18 25.18 0 0 1-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0 1 12 5.052 5.5 5.5 0 0 1 16.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 0 1-4.244 3.17 15.247 15.247 0 0 1-.383.219l-.022.012-.007.004-.003.001a.752.752 0 0 1-.704 0l-.003-.001Z',
		false
	);
}

function createGiftIcon(): SVGSVGElement {
	return createIconSvg(
		'M9.375 3a1.875 1.875 0 0 0 0 3.75h1.875v4.5H3.375A1.875 1.875 0 0 1 1.5 9.375v-.75c0-1.036.84-1.875 1.875-1.875h3.193A3.375 3.375 0 0 1 12 2.753a3.375 3.375 0 0 1 5.432 3.997h3.943c1.035 0 1.875.84 1.875 1.875v.75c0 1.036-.84 1.875-1.875 1.875H12.75v-4.5h1.875a1.875 1.875 0 1 0-1.875-1.875V6.75h-1.5V4.875C11.25 3.839 10.41 3 9.375 3ZM11.25 12.75H3v6.75a2.25 2.25 0 0 0 2.25 2.25h6v-9ZM12.75 12.75v9h6.75a2.25 2.25 0 0 0 2.25-2.25v-6.75h-9Z',
		false
	);
}

function ensureRewardedAnchor(doc: Document | null | undefined): boolean {
	try {
		if (!doc?.body || doc.location?.href === 'about:blank') return false;
		if (doc.querySelector("[data-av-rewarded='true']")) return true;
		const btn = doc.createElement('button');
		btn.setAttribute('data-av-rewarded', 'true');
		btn.setAttribute('aria-hidden', 'true');
		btn.tabIndex = -1;
		btn.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
		doc.body.appendChild(btn);
		return true;
	} catch {
		return false;
	}
}

// Tracks whether any element matching `selector` in `win.document` meets `minWidth` x `minHeight`
// without forcing synchronous main-thread layout: ResizeObserver reads browser-computed contentRect
// values after layout, while a childList-only MutationObserver coalesced through requestAnimationFrame
// registers newly inserted candidates and skips work while document.hidden is true.
export function observeSizedElements(
	win: Window,
	selector: string,
	minWidth: number,
	minHeight: number,
	onChange: (hasMatch: boolean) => void
): () => void {
	let stopped = false;
	let rafId = 0;
	let rafUsesTimeout = false;
	let dirtyWhileHidden = false;
	let lastState = false;
	let mo: MutationObserver | null = null;
	let observedTarget: Node | null = null;
	let ro: ResizeObserver | null = null;
	const observed = new WeakSet<Element>();
	const matched = new Set<Element>();

	const ResizeObs =
		(win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? globalThis.ResizeObserver;
	const MutationObs =
		(win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver ??
		globalThis.MutationObserver;

	const emit = (): void => {
		if (stopped) return;
		for (const el of matched) {
			if (!el.isConnected) matched.delete(el);
		}
		const next = matched.size > 0;
		if (next !== lastState) {
			lastState = next;
			onChange(next);
		}
	};

	if (typeof ResizeObs === 'function') {
		ro = new ResizeObs((entries) => {
			if (stopped) return;
			for (let i = 0; i < entries.length; i++) {
				const entry = entries[i];
				const rect = entry.contentRect;
				if (rect.width >= minWidth && rect.height >= minHeight) {
					matched.add(entry.target);
				} else {
					matched.delete(entry.target);
				}
			}
			emit();
		});
	}

	const cancelScheduledSync = (): void => {
		if (!rafId) return;
		if (rafUsesTimeout) {
			clearTimeout(rafId);
		} else if (typeof win.cancelAnimationFrame === 'function') {
			win.cancelAnimationFrame(rafId);
		} else if (typeof globalThis.cancelAnimationFrame === 'function') {
			globalThis.cancelAnimationFrame(rafId);
		}
		rafId = 0;
	};

	const syncCandidates = (): void => {
		rafId = 0;
		if (stopped) return;
		if (isDocumentHidden()) {
			dirtyWhileHidden = true;
			return;
		}
		try {
			const doc = win.document;
			const root = doc?.body || doc?.documentElement;
			if (!root) return;
			const nodes = root.querySelectorAll(selector);
			for (let i = 0; i < nodes.length; i++) {
				const el = nodes[i];
				if (ro) {
					if (!observed.has(el)) {
						observed.add(el);
						ro.observe(el);
					}
				} else {
					const htmlEl = el as HTMLElement;
					const w = htmlEl.clientWidth || el.getBoundingClientRect().width;
					const h = htmlEl.clientHeight || el.getBoundingClientRect().height;
					if (w >= minWidth && h >= minHeight) matched.add(el);
					else matched.delete(el);
				}
			}
			emit();
		} catch {
			// ignore cross-origin or detached document reads
		}
	};

	const scheduleSync = (): void => {
		if (stopped || rafId) return;
		if (isDocumentHidden()) {
			dirtyWhileHidden = true;
			return;
		}
		const raf =
			typeof win.requestAnimationFrame === 'function'
				? win.requestAnimationFrame.bind(win)
				: typeof globalThis.requestAnimationFrame === 'function'
					? globalThis.requestAnimationFrame.bind(globalThis)
					: null;
		if (raf) {
			rafUsesTimeout = false;
			rafId = raf(syncCandidates);
		} else {
			rafUsesTimeout = true;
			rafId = Number(setTimeout(syncCandidates, 16));
		}
	};

	const attachObserver = (): void => {
		if (stopped) return;
		try {
			const doc = win.document;
			const target = doc?.body || doc?.documentElement;
			if (!target) return;
			if (typeof MutationObs === 'function' && observedTarget !== target) {
				mo?.disconnect();
				mo = new MutationObs(scheduleSync);
				// Observe childList only: ResizeObserver tracks size changes without attribute mutation spam.
				mo.observe(target, { childList: true, subtree: true });
				observedTarget = target;
			}
			scheduleSync();
		} catch {
			// ignore observer setup errors on detached documents
		}
	};

	const onVisibilityChange = (): void => {
		if (stopped || isDocumentHidden()) return;
		if (dirtyWhileHidden) {
			dirtyWhileHidden = false;
			scheduleSync();
		}
	};

	attachObserver();
	try {
		win.document?.addEventListener('DOMContentLoaded', attachObserver, { once: true });
		win.addEventListener('load', attachObserver, { once: true });
	} catch {
		// ignore listener errors on synthetic test windows
	}
	globalThis.document?.addEventListener?.('visibilitychange', onVisibilityChange);

	return () => {
		if (stopped) return;
		stopped = true;
		cancelScheduledSync();
		if (mo) {
			mo.disconnect();
			mo = null;
		}
		observedTarget = null;
		if (ro) {
			ro.disconnect();
			ro = null;
		}
		matched.clear();
		try {
			win.document?.removeEventListener('DOMContentLoaded', attachObserver);
			win.removeEventListener('load', attachObserver);
		} catch {
			// ignore detached window listener teardown
		}
		globalThis.document?.removeEventListener?.('visibilitychange', onVisibilityChange);
	};
}

export function installRewardedFrameHooks(win: Window): void {
	const w = win as unknown as {
		__frAdBridge?: (detail: Record<string, unknown>) => void;
		googletag?: {
			cmd?: Array<() => void>;
			pubads?: () => {
				addEventListener?: (type: string, fn: (e: Record<string, unknown>) => void) => unknown;
				refresh?: (slots?: unknown[]) => void;
			} | null;
			destroySlots?: (slots?: unknown[]) => unknown;
		};
	};

	let anchorMo: MutationObserver | null = null;
	const stopAnchorObserver = (): void => {
		if (anchorMo) {
			anchorMo.disconnect();
			anchorMo = null;
		}
	};

	const attachAnchor = (): void => {
		try {
			if (ensureRewardedAnchor(win.document)) {
				stopAnchorObserver();
			}
		} catch {
			// ignore detached frame reads
		}
	};

	attachAnchor();
	try {
		if (!win.document?.body) {
			const MutationObs =
				(win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver ??
				globalThis.MutationObserver;
			const rootNode = win.document?.documentElement || win.document;
			if (rootNode && typeof MutationObs === 'function') {
				anchorMo = new MutationObs(attachAnchor);
				anchorMo.observe(rootNode, { childList: true });
			}
		}
		win.document?.addEventListener('DOMContentLoaded', attachAnchor, { once: true });
		win.addEventListener('load', attachAnchor, { once: true });
		win.addEventListener('pagehide', stopAnchorObserver, { once: true });
	} catch {
		// ignore frame event registration errors
	}

	const g = (w.googletag = w.googletag || {});
	g.cmd = g.cmd || [];
	g.cmd.push(() => {
		attachAnchor();
		const gt = w.googletag;
		const p = gt && typeof gt.pubads === 'function' ? gt.pubads() : null;
		if (!p || !gt) return;
		const origOn = p.addEventListener;
		const origDestroy = gt.destroySlots;
		let heldSlot: unknown = null;
		let heldEntry: { show: () => boolean; refresh: () => void } | null = null;
		let activeSlot: unknown = null;
		let stopVisWatch: (() => void) | null = null;
		let shownAt = 0;
		let earned = 0;

		const notifyHost = (detail: Record<string, unknown>): void => {
			if (typeof w.__frAdBridge === 'function') {
				w.__frAdBridge({ tag: 'rewarded', ...detail });
			}
		};

		const clearVisWatch = (): void => {
			if (stopVisWatch) {
				stopVisWatch();
				stopVisWatch = null;
			}
		};

		const startVisWatch = (): void => {
			clearVisWatch();
			stopVisWatch = observeSizedElements(win, 'iframe, ins', 200, 200, (visible) => {
				if (!activeSlot) {
					clearVisWatch();
					return;
				}
				notifyHost({ state: 'rewarded-visible', visible });
			});
		};

		win.addEventListener('pagehide', clearVisWatch, { once: true });

		win.addEventListener('message', (ev) => {
			const cmd = (ev?.data as { __frAdCmd?: string } | null)?.__frAdCmd;
			if (!cmd || !heldEntry) return;
			if (cmd === 'show-rewarded') {
				try {
					const opened = heldEntry.show();
					if (opened === false) notifyHost({ state: 'rewarded-closed', seconds: 0 });
					else startVisWatch();
				} catch {
					notifyHost({ state: 'rewarded-closed', seconds: 0 });
				}
			} else if (cmd === 'refresh-rewarded') {
				heldEntry.refresh();
			}
		});

		const hold = (e: Record<string, unknown>): void => {
			if (!e || e.__frHeld || typeof e.makeRewardedVisible !== 'function') return;
			e.__frHeld = true;
			const rawShow = e.makeRewardedVisible as () => unknown;
			e.makeRewardedVisible = () => true;
			heldSlot = e.slot;
			heldEntry = {
				show: () => {
					activeSlot = e.slot;
					shownAt = Date.now();
					earned = 0;
					return rawShow.call(e) !== false;
				},
				refresh: () => {
					try {
						p.refresh?.([e.slot]);
					} catch {
						// ignore
					}
				},
			};
			notifyHost({ state: 'rewarded-ready' });
		};

		if (typeof origDestroy === 'function') {
			gt.destroySlots = (slots?: unknown[]) => {
				if (heldSlot && (!slots || slots.includes(heldSlot))) {
					heldSlot = null;
					heldEntry = null;
					activeSlot = null;
					clearVisWatch();
					notifyHost({ state: 'rewarded-cleared' });
				}
				return origDestroy.call(gt, slots);
			};
		}

		if (typeof origOn === 'function') {
			p.addEventListener = (type: string, fn: (e: Record<string, unknown>) => void) => {
				if (type === 'rewardedSlotReady' && typeof fn === 'function') {
					return origOn.call(p, type, (ev) => {
						hold(ev);
						return fn(ev);
					});
				}
				return origOn.call(p, type, fn);
			};
			origOn.call(p, 'rewardedSlotReady', hold);
			origOn.call(p, 'rewardedSlotGranted', (ev) => {
				if (activeSlot && ev?.slot === activeSlot) {
					earned = Math.max(1, Math.round((Date.now() - shownAt) / 1000));
					notifyHost({ state: 'rewarded-granted', seconds: earned });
				}
			});
			origOn.call(p, 'rewardedSlotClosed', (ev) => {
				if (activeSlot && ev?.slot === activeSlot) {
					clearVisWatch();
					activeSlot = null;
					notifyHost({ state: 'rewarded-closed', seconds: earned });
				}
			});
		}
	});
}

interface VisibleCountdown {
	start(durationMs: number, fn: () => void): void;
	pause(): void;
	resume(): void;
	cancel(): void;
}

function createVisibleCountdown(): VisibleCountdown {
	let timerId = 0;
	let remainingMs = 0;
	let startedAt = 0;
	let callback: (() => void) | null = null;

	const clearRaw = (): void => {
		if (timerId) {
			window.clearTimeout(timerId);
			timerId = 0;
		}
	};

	const arm = (): void => {
		clearRaw();
		if (!callback || isDocumentHidden()) return;
		startedAt = Date.now();
		timerId = window.setTimeout(
			() => {
				timerId = 0;
				const fn = callback;
				callback = null;
				remainingMs = 0;
				fn?.();
			},
			Math.min(Math.max(1, remainingMs), MAX_TIMEOUT_MS)
		);
	};

	return {
		start(durationMs, fn) {
			clearRaw();
			remainingMs = Math.max(1, durationMs);
			callback = fn;
			arm();
		},
		pause() {
			if (!callback || !timerId) return;
			const elapsed = Math.max(0, Date.now() - startedAt);
			remainingMs = Math.max(16, remainingMs - elapsed);
			clearRaw();
		},
		resume() {
			if (!callback || timerId || isDocumentHidden()) return;
			arm();
		},
		cancel() {
			clearRaw();
			callback = null;
			remainingMs = 0;
		},
	};
}

export function mountDesktopSpotlight(options: DesktopSpotlightOptions): DesktopSpotlightHandle {
	const bootDelayDefault = options.bootDelayMs ?? BOOT_DELAY_MS;
	const fillTimeoutDefault = options.fillTimeoutMs ?? FILL_TIMEOUT_MS;
	const nextCloseCooldownMs =
		options.closeCooldownMs ?? (() => CLOSE_MIN_MS + Math.random() * CLOSE_RANGE_MS);
	const transportFactory = options.createTransport ?? createWorkerTransport;
	const directModuleLoader =
		options.loadDirectModule ??
		((directUrl: string) => import(/* @vite-ignore */ directUrl) as Promise<DirectModuleExports>);

	const card = document.createElement('aside');
	card.className = 'vo-spotlight vo-spotlight-visible';

	const header = document.createElement('div');
	header.className = 'vo-spotlight-header';

	const controls = document.createElement('div');
	controls.className = 'vo-spotlight-controls';

	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'vo-spotlight-btn vo-spotlight-close';
	closeBtn.title = 'Close ads';
	closeBtn.setAttribute('aria-label', 'Close');
	closeBtn.append(createCloseIcon(), document.createTextNode('Close'));

	const supportBtn = document.createElement('button');
	supportBtn.type = 'button';
	supportBtn.className = 'vo-spotlight-btn vo-spotlight-support';
	supportBtn.title = 'Support Us';
	supportBtn.setAttribute('aria-label', 'Support Us');
	supportBtn.append(createHeartIcon(), document.createTextNode('Support Us'));

	const rewardBtn = document.createElement('button');
	rewardBtn.type = 'button';
	rewardBtn.className = 'vo-spotlight-btn vo-spotlight-reward';
	rewardBtn.title = '1 hour without ads';
	rewardBtn.setAttribute('aria-label', '1 hour without ads');
	rewardBtn.hidden = true;
	rewardBtn.append(createGiftIcon(), document.createTextNode('1 hour without ads'));

	controls.append(closeBtn, supportBtn);
	header.append(controls, rewardBtn);

	const stage = document.createElement('div');
	stage.className = 'vo-spotlight-stage';

	card.append(header, stage);

	const rewardedOverlay = document.createElement('div');
	rewardedOverlay.className = 'vo-rewarded-overlay';
	rewardedOverlay.setAttribute('aria-hidden', 'true');

	const createRewardedFrameEl = (): HTMLIFrameElement => {
		const frameEl = document.createElement('iframe');
		frameEl.className = 'vo-rewarded-frame';
		frameEl.tabIndex = -1;
		frameEl.addEventListener('load', () => {
			ensureRewardedAnchor(frameEl.contentDocument);
		});
		return frameEl;
	};

	let rewardedIframe: HTMLIFrameElement | null = null;

	let disposed = false;
	let closed = false;
	let booting = false;
	let filled = false;
	let showingFallback = false;
	let slotIndex = 0;
	let fallbackPickIndex = 0;
	let frameTag = `vo-${Math.random().toString(36).slice(2, 10)}`;
	let bootTimer = 0;
	let bootIdleId = 0;
	let reopenTimer = 0;
	let adFreeTimer = 0;
	let rewardedMountTimer = 0;
	let pendingVisibleBoot = false;
	let pendingVisibleReopen = false;
	let pendingVisibleRewardedMount = false;
	let rewardedReloads = 0;
	let rewardReady = false;
	let rewardShowing = false;
	let rewardBridgeVisible = false;
	let rewardDomVisible = false;
	let rewardShownAt = 0;
	let rewardEarnedSeconds = 0;
	let rewardSeen = false;
	let transport: DirectTransportInstance | null = null;
	let loader: DirectLoaderHandle | null = null;
	let activeFrame: DirectFrameHandle | null = null;
	let rewardedFrame: DirectFrameHandle | null = null;
	let stageNode: HTMLElement | null = null;
	let cleanupFrameWatch: (() => void) | null = null;
	let cleanupRewardDomWatch: (() => void) | null = null;
	let lastOpened: { url: string; at: number } | null = null;

	const fillCountdown = createVisibleCountdown();
	const rewardAppearCountdown = createVisibleCountdown();
	const rewardGoneCountdown = createVisibleCountdown();

	const clearTimer = (id: number): number => {
		if (id) window.clearTimeout(id);
		return 0;
	};

	const clearBootSchedule = (): void => {
		bootTimer = clearTimer(bootTimer);
		pendingVisibleBoot = false;
		if (bootIdleId) {
			const win = window as Window & { cancelIdleCallback?: (id: number) => void };
			win.cancelIdleCallback?.(bootIdleId);
			bootIdleId = 0;
		}
	};

	const clearFillTimer = (): void => {
		fillCountdown.cancel();
	};

	const clearReopenTimer = (): void => {
		reopenTimer = clearTimer(reopenTimer);
		pendingVisibleReopen = false;
	};

	const clearAdFreeTimer = (): void => {
		adFreeTimer = clearTimer(adFreeTimer);
	};

	const clearRewardWatch = (): void => {
		rewardAppearCountdown.cancel();
		rewardGoneCountdown.cancel();
		if (cleanupRewardDomWatch) {
			try {
				cleanupRewardDomWatch();
			} catch {
				// ignore observer teardown errors on detached iframe
			}
			cleanupRewardDomWatch = null;
		}
	};

	const syncRewardButton = (): void => {
		rewardBtn.hidden = !rewardReady || rewardShowing;
	};

	const setRewardOverlayActive = (active: boolean): void => {
		if (active) {
			if (!rewardedOverlay.isConnected && document.body) {
				document.body.append(rewardedOverlay);
			}
			rewardedOverlay.classList.add('vo-rewarded-active');
			rewardedOverlay.setAttribute('aria-hidden', 'false');
			if (rewardedIframe) rewardedIframe.tabIndex = 0;
		} else {
			rewardedOverlay.classList.remove('vo-rewarded-active');
			rewardedOverlay.setAttribute('aria-hidden', 'true');
			if (rewardedIframe) rewardedIframe.tabIndex = -1;
		}
	};

	const stopFrameWatch = (): void => {
		if (cleanupFrameWatch) {
			try {
				cleanupFrameWatch();
			} catch {
				// ignore observer teardown errors on a detached iframe document
			}
			cleanupFrameWatch = null;
		}
	};

	const destroyActiveFrame = (): void => {
		stopFrameWatch();
		try {
			activeFrame?.destroy();
		} catch {
			// ignore teardown errors on an already detached frame
		}
		activeFrame = null;
		if (stageNode) {
			stageNode.remove();
			stageNode = null;
		}
	};

	const destroyRewardedFrame = (detachOverlay = false): void => {
		rewardedMountTimer = clearTimer(rewardedMountTimer);
		pendingVisibleRewardedMount = false;
		clearRewardWatch();
		try {
			rewardedFrame?.destroy();
		} catch {
			// ignore teardown errors on an already detached rewarded frame
		}
		rewardedFrame = null;
		rewardReady = false;
		rewardShowing = false;
		rewardBridgeVisible = false;
		rewardDomVisible = false;
		setRewardOverlayActive(false);
		if (rewardedIframe) {
			rewardedIframe.remove();
			rewardedIframe = null;
		}
		if (detachOverlay && rewardedOverlay.isConnected) {
			rewardedOverlay.remove();
		}
		syncRewardButton();
	};

	const disposeTransportAndLoader = (): void => {
		destroyActiveFrame();
		destroyRewardedFrame(true);
		try {
			loader?.dispose();
		} catch {
			// ignore loader dispose errors
		}
		loader = null;
		try {
			transport?.dispose?.();
		} catch {
			// ignore transport dispose errors
		}
		transport = null;
		booting = false;
	};

	const showCard = (): void => {
		card.hidden = false;
		card.classList.add('vo-spotlight-visible');
	};

	const hideCard = (): void => {
		card.hidden = true;
		card.classList.remove('vo-spotlight-visible', 'vo-spotlight-filled');
	};

	const markFilled = (): void => {
		if (disposed || closed || showingFallback || filled) return;
		filled = true;
		clearFillTimer();
		stopFrameWatch();
		card.classList.add('vo-spotlight-visible', 'vo-spotlight-filled');
	};

	const openTarget = (rawUrl: string, fromAd = true): void => {
		const trimmed = rawUrl.trim();
		if (!/^https?:\/\//i.test(trimmed)) return;
		try {
			if (new URL(trimmed).pathname === FRAME_PATH) return;
		} catch {
			return;
		}
		const target = fromAd ? trimmed : (unwrapDestination(trimmed) ?? trimmed);
		const now = Date.now();
		if (lastOpened && lastOpened.url === target && now - lastOpened.at < 1500) return;
		lastOpened = { url: target, at: now };
		options.openUrl(target, { fromAd });
	};

	const renderFallbackCard = (): void => {
		if (disposed || closed || readAdFreeUntil() > Date.now()) return;
		clearFillTimer();
		destroyActiveFrame();
		filled = false;
		showingFallback = true;
		showCard();

		const cardData = BUILTIN_HOUSE_CARDS[fallbackPickIndex++ % BUILTIN_HOUSE_CARDS.length];
		const wrap = document.createElement('div');
		wrap.className = 'vo-spotlight-fallback';

		const badge = document.createElement('div');
		badge.className = 'vo-spotlight-fallback-badge';
		badge.textContent = cardData.badge || 'Sponsored';

		const title = document.createElement('div');
		title.className = 'vo-spotlight-fallback-title';
		title.textContent = cardData.title;

		const body = document.createElement('div');
		body.className = 'vo-spotlight-fallback-body';
		body.textContent = cardData.body;

		const cta = document.createElement('button');
		cta.type = 'button';
		cta.className = 'vo-spotlight-fallback-cta';
		cta.style.background = cardData.accent;
		cta.textContent = cardData.cta;
		cta.addEventListener('click', () => {
			openTarget(cardData.url, false);
		});

		wrap.append(badge, title, body, cta);
		stageNode = wrap;
		stage.append(wrap);
		card.classList.add('vo-spotlight-filled');
	};

	const sendRewardedCommand = (cmd: 'show-rewarded' | 'refresh-rewarded'): boolean => {
		let sent = false;
		if (rewardedFrame && typeof rewardedFrame.postMessage === 'function') {
			try {
				rewardedFrame.postMessage({ __frAdCmd: cmd });
				sent = true;
			} catch {
				// ignore direct frame postMessage error
			}
		}
		if (!sent && rewardedIframe?.contentWindow) {
			try {
				rewardedIframe.contentWindow.postMessage({ __frAdCmd: cmd }, '*');
				sent = true;
			} catch {
				// ignore iframe contentWindow postMessage error
			}
		}
		return sent;
	};

	const launchIdleBoot = (): void => {
		if (disposed || closed || booting || loader) return;
		if (readAdFreeUntil() > Date.now()) {
			enterAdFreeState(readAdFreeUntil());
			return;
		}
		if (isDocumentHidden()) {
			pendingVisibleBoot = true;
			return;
		}
		const win = window as Window & {
			requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
		};
		if (typeof win.requestIdleCallback === 'function') {
			bootIdleId = win.requestIdleCallback(
				() => {
					bootIdleId = 0;
					if (isDocumentHidden()) {
						pendingVisibleBoot = true;
						return;
					}
					void boot();
				},
				{ timeout: 1500 }
			);
		} else {
			void boot();
		}
	};

	const scheduleBoot = (delayMs = bootDelayDefault): void => {
		clearBootSchedule();
		if (disposed || closed || booting || loader) return;
		const adFreeUntil = readAdFreeUntil();
		if (adFreeUntil > Date.now()) {
			enterAdFreeState(adFreeUntil);
			return;
		}
		if (delayMs <= 0) {
			launchIdleBoot();
			return;
		}
		bootTimer = window.setTimeout(() => {
			bootTimer = 0;
			launchIdleBoot();
		}, delayMs);
	};

	const enterAdFreeState = (until: number): void => {
		clearAdFreeTimer();
		clearReopenTimer();
		clearFillTimer();
		clearBootSchedule();
		closed = false;
		filled = false;
		showingFallback = false;
		hideCard();
		disposeTransportAndLoader();

		const remaining = until - Date.now();
		if (remaining <= 0 || disposed) return;
		adFreeTimer = window.setTimeout(
			() => {
				adFreeTimer = 0;
				if (disposed) return;
				const currentUntil = readAdFreeUntil();
				if (currentUntil > Date.now()) {
					enterAdFreeState(currentUntil);
					return;
				}
				showCard();
				scheduleBoot(0);
			},
			Math.min(remaining + 50, MAX_TIMEOUT_MS)
		);
	};

	const grantAdFreeHour = (): void => {
		const until = Date.now() + AD_FREE_DURATION_MS;
		writeAdFreeUntil(until);
		enterAdFreeState(until);
	};

	const mountRewardedNow = (): void => {
		pendingVisibleRewardedMount = false;
		if (disposed || closed || !loader || readAdFreeUntil() > Date.now()) return;
		if (isDocumentHidden()) {
			pendingVisibleRewardedMount = true;
			return;
		}
		if (!rewardedOverlay.isConnected && document.body) {
			document.body.append(rewardedOverlay);
		}
		try {
			rewardedFrame?.destroy();
		} catch {
			// ignore previous rewarded frame teardown errors
		}
		rewardedFrame = null;
		const freshRewardedIframe = createRewardedFrameEl();
		if (rewardedIframe && rewardedIframe.parentNode === rewardedOverlay) {
			rewardedIframe.replaceWith(freshRewardedIframe);
		} else {
			rewardedIframe?.remove();
			rewardedOverlay.append(freshRewardedIframe);
		}
		rewardedIframe = freshRewardedIframe;

		const rewardedUrl = buildFrameUrl('rewarded', 'rewarded', false);
		void loader
			.mount(freshRewardedIframe, rewardedUrl, { preload: true })
			.then((frame) => {
				if (disposed || closed || rewardedIframe !== freshRewardedIframe || readAdFreeUntil() > Date.now()) {
					frame.destroy();
					return;
				}
				rewardedFrame = frame;
			})
			.catch(() => undefined);
	};

	const scheduleRewardedMount = (delayMs?: number): void => {
		rewardedMountTimer = clearTimer(rewardedMountTimer);
		pendingVisibleRewardedMount = false;
		if (disposed || closed || !loader || readAdFreeUntil() > Date.now()) return;
		const delay = delayMs ?? (rewardedReloads === 0 ? REWARD_INITIAL_DELAY_MS : REWARD_RELOAD_DELAY_MS);
		rewardedMountTimer = window.setTimeout(() => {
			rewardedMountTimer = 0;
			mountRewardedNow();
		}, delay);
	};

	const finishRewardedSession = (earnedSeconds: number): void => {
		clearRewardWatch();
		rewardShowing = false;
		rewardBridgeVisible = false;
		rewardDomVisible = false;
		setRewardOverlayActive(false);

		if (earnedSeconds > 0) {
			grantAdFreeHour();
			return;
		}

		syncRewardButton();
		sendRewardedCommand('refresh-rewarded');
		if (!rewardSeen && !disposed && !closed && loader) {
			rewardedReloads += 1;
			scheduleRewardedMount(REWARD_RELOAD_DELAY_MS);
		}
	};

	const syncRewardVisibilityState = (): void => {
		if (disposed || !rewardShowing) return;
		const isVisible = rewardBridgeVisible || rewardDomVisible;
		if (isVisible) {
			rewardSeen = true;
			rewardAppearCountdown.cancel();
			rewardGoneCountdown.cancel();
		} else if (rewardSeen) {
			rewardGoneCountdown.start(REWARD_GONE_TIMEOUT_MS, () => {
				if (!disposed && rewardShowing && !rewardBridgeVisible && !rewardDomVisible) {
					finishRewardedSession(rewardEarnedSeconds);
				}
			});
		}
	};

	const openRewardedAd = (): void => {
		if (disposed || closed || !rewardReady || rewardShowing) return;
		rewardReady = false;
		rewardShowing = true;
		rewardBridgeVisible = false;
		rewardDomVisible = false;
		rewardEarnedSeconds = 0;
		rewardSeen = false;
		rewardShownAt = Date.now();
		syncRewardButton();
		setRewardOverlayActive(true);

		clearRewardWatch();
		rewardAppearCountdown.start(REWARD_APPEAR_TIMEOUT_MS, () => {
			if (!disposed && rewardShowing && !rewardSeen) {
				finishRewardedSession(rewardEarnedSeconds);
			}
		});

		try {
			const rewardWin = rewardedIframe?.contentWindow;
			if (rewardWin && rewardWin.document) {
				cleanupRewardDomWatch = observeSizedElements(rewardWin, 'iframe, ins', 200, 200, (visible) => {
					rewardDomVisible = visible;
					syncRewardVisibilityState();
				});
			}
		} catch {
			// cross-origin rewarded frame still reports visibility through __frAdBridge
		}

		if (!sendRewardedCommand('show-rewarded')) {
			finishRewardedSession(0);
		}
	};

	const reopenAfterCooldown = (): void => {
		pendingVisibleReopen = false;
		if (disposed) return;
		const adFreeUntil = readAdFreeUntil();
		if (adFreeUntil > Date.now()) {
			enterAdFreeState(adFreeUntil);
			return;
		}
		if (isDocumentHidden()) {
			pendingVisibleReopen = true;
			return;
		}
		closed = false;
		showCard();
		if (loader) {
			void mountSlot(0);
			scheduleRewardedMount(REWARD_RELOAD_DELAY_MS);
		} else {
			scheduleBoot(0);
		}
	};

	const hideForCooldown = (): void => {
		if (disposed || closed) return;
		closed = true;
		clearBootSchedule();
		clearFillTimer();
		clearReopenTimer();
		destroyActiveFrame();
		destroyRewardedFrame(true);
		filled = false;
		showingFallback = false;
		hideCard();

		const cooldownMs = Math.max(0, nextCloseCooldownMs());
		reopenTimer = window.setTimeout(() => {
			reopenTimer = 0;
			reopenAfterCooldown();
		}, cooldownMs);
	};

	const tryNextSlotOrFallback = (): void => {
		if (disposed || closed || filled || showingFallback) return;
		if (slotIndex + 1 < SLOTS.length) {
			void mountSlot(slotIndex + 1);
		} else {
			renderFallbackCard();
		}
	};

	const handleBridgeMessage = (data: unknown): void => {
		if (disposed || !data || typeof data !== 'object') return;
		const msg = data as { state?: string; tag?: string; url?: string; seconds?: number; visible?: boolean };
		if (msg.state === 'open' && typeof msg.url === 'string') {
			openTarget(msg.url);
			return;
		}
		if (msg.tag === 'rewarded' || (typeof msg.state === 'string' && msg.state.startsWith('rewarded-'))) {
			if (msg.state === 'rewarded-ready') {
				if (!closed) {
					rewardReady = true;
					syncRewardButton();
				}
			} else if (msg.state === 'rewarded-cleared') {
				rewardReady = false;
				syncRewardButton();
			} else if (msg.state === 'rewarded-visible') {
				rewardBridgeVisible = Boolean(msg.visible);
				syncRewardVisibilityState();
			} else if (msg.state === 'rewarded-granted') {
				if (rewardShowing) {
					rewardEarnedSeconds =
						typeof msg.seconds === 'number' && msg.seconds > 0
							? msg.seconds
							: Math.max(1, Math.round((Date.now() - rewardShownAt) / 1000));
				}
			} else if (msg.state === 'rewarded-closed') {
				if (!rewardShowing) return;
				const earned =
					rewardEarnedSeconds > 0
						? rewardEarnedSeconds
						: typeof msg.seconds === 'number' && msg.seconds > 0
							? msg.seconds
							: 0;
				finishRewardedSession(earned);
			} else if (msg.state === 'rewarded-done') {
				const earned =
					typeof msg.seconds === 'number'
						? msg.seconds
						: rewardEarnedSeconds > 0
							? rewardEarnedSeconds
							: 1;
				finishRewardedSession(earned);
			}
			return;
		}
		if (closed || showingFallback) return;
		if (msg.tag && msg.tag !== frameTag) return;
		if (typeof msg.state === 'string' && FILL_STATES.has(msg.state)) {
			markFilled();
		} else if (msg.state === 'empty' || msg.state === 'error') {
			if (!filled) tryNextSlotOrFallback();
		}
	};

	const onWindowMessage = (event: MessageEvent): void => {
		const data = event.data as { __frAd?: boolean } | null;
		if (!data || typeof data !== 'object' || data.__frAd !== true) return;
		handleBridgeMessage(data);
	};

	const onWindowStorage = (event: StorageEvent): void => {
		if (event.key !== AD_FREE_KEY) return;
		const adFreeUntil = readAdFreeUntil();
		if (adFreeUntil > Date.now()) {
			enterAdFreeState(adFreeUntil);
		}
	};

	const onDocumentVisibilityChange = (): void => {
		if (disposed) return;
		if (isDocumentHidden()) {
			fillCountdown.pause();
			rewardAppearCountdown.pause();
			rewardGoneCountdown.pause();
			return;
		}
		fillCountdown.resume();
		rewardAppearCountdown.resume();
		rewardGoneCountdown.resume();
		if (pendingVisibleReopen) {
			reopenAfterCooldown();
			return;
		}
		if (pendingVisibleBoot) {
			pendingVisibleBoot = false;
			launchIdleBoot();
		}
		if (pendingVisibleRewardedMount) {
			mountRewardedNow();
		}
	};

	window.addEventListener('message', onWindowMessage);
	window.addEventListener('storage', onWindowStorage);
	document.addEventListener('visibilitychange', onDocumentVisibilityChange);

	const dismiss = (): void => {
		if (disposed) return;
		disposed = true;
		window.removeEventListener('message', onWindowMessage);
		window.removeEventListener('storage', onWindowStorage);
		document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
		clearBootSchedule();
		clearFillTimer();
		clearReopenTimer();
		clearAdFreeTimer();
		hideCard();
		disposeTransportAndLoader();
		card.remove();
	};

	closeBtn.addEventListener('click', hideForCooldown);
	supportBtn.addEventListener('click', () => openTarget(SUPPORT_URL, false));
	rewardBtn.addEventListener('click', openRewardedAd);

	const watchFrameFill = (win: Window, expectedTag: string): void => {
		stopFrameWatch();
		const isCurrent = (): boolean =>
			!disposed && !closed && !showingFallback && !filled && frameTag === expectedTag;

		// Listen to GPT slotRenderEnded directly as a fallback in case the bridge event is missed.
		try {
			const gtWin = win as Window & {
				googletag?: {
					cmd?: Array<() => void>;
					pubads?: () => {
						addEventListener?: (type: string, fn: (e: { isEmpty?: boolean }) => void) => void;
					};
				};
			};
			gtWin.googletag = gtWin.googletag || {};
			gtWin.googletag.cmd = gtWin.googletag.cmd || [];
			gtWin.googletag.cmd.push(() => {
				if (!isCurrent()) return;
				const pubads = gtWin.googletag?.pubads?.();
				pubads?.addEventListener?.('slotRenderEnded', (ev) => {
					if (isCurrent() && ev && !ev.isEmpty) markFilled();
				});
			});
		} catch {
			// ignore GPT hook errors
		}

		// ResizeObserver + childList-only MutationObserver detects rendered creatives (> 40x40)
		// without attribute mutation spam, 1 Hz polling, or synchronous getBoundingClientRect.
		cleanupFrameWatch = observeSizedElements(win, 'iframe, video', 40.5, 40.5, (hasCreative) => {
			if (!isCurrent()) {
				stopFrameWatch();
				return;
			}
			if (hasCreative) markFilled();
		});
	};

	const mountIframeSlot = async (targetUrl: string): Promise<DirectFrameHandle> => {
		if (!loader) throw new Error('DirectLoader not initialized');
		const frameEl = document.createElement('iframe');
		frameEl.className = 'vo-spotlight-frame';
		stageNode = frameEl;
		stage.append(frameEl);
		return loader.mount(frameEl, targetUrl, { preload: true });
	};

	const mountSlot = async (nextIndex: number): Promise<void> => {
		if (disposed || closed || !loader || readAdFreeUntil() > Date.now()) return;
		const slot = SLOTS[nextIndex];
		if (!slot) {
			renderFallbackCard();
			return;
		}
		clearFillTimer();
		destroyActiveFrame();

		slotIndex = nextIndex;
		frameTag = `vo-${Math.random().toString(36).slice(2, 10)}`;
		filled = false;
		showingFallback = false;
		showCard();

		const targetUrl = buildFrameUrl(slot, frameTag);
		fillCountdown.start(fillTimeoutDefault, () => {
			if (disposed || closed || filled || showingFallback) return;
			tryNextSlotOrFallback();
		});

		try {
			let frame: DirectFrameHandle;
			if (typeof loader.mountShadow === 'function') {
				const shadowHostEl = document.createElement('div');
				shadowHostEl.className = 'vo-spotlight-shadow-host';
				stageNode = shadowHostEl;
				stage.append(shadowHostEl);
				try {
					frame = await loader.mountShadow(shadowHostEl, targetUrl, {
						preload: true,
						workerUrl: assetUrl(`${STOMP_DIR}vdomWorker.js`),
						onNavigate: (url) => {
							try {
								if (new URL(url).pathname === FRAME_PATH) return true;
							} catch {
								return false;
							}
							openTarget(url);
							return false;
						},
					});
				} catch {
					if (disposed || closed || readAdFreeUntil() > Date.now()) return;
					shadowHostEl.remove();
					stageNode = null;
					frame = await mountIframeSlot(targetUrl);
				}
			} else {
				frame = await mountIframeSlot(targetUrl);
			}
			if (disposed || closed || readAdFreeUntil() > Date.now()) {
				frame.destroy();
				return;
			}
			activeFrame = frame;
		} catch (err) {
			console.warn('[desktopSpotlight] mount failed', targetUrl, err);
			if (!disposed && !closed) tryNextSlotOrFallback();
		}
	};

	const boot = async (): Promise<void> => {
		if (disposed || closed || booting || loader) return;
		const adFreeUntil = readAdFreeUntil();
		if (adFreeUntil > Date.now()) {
			enterAdFreeState(adFreeUntil);
			return;
		}
		if (!/^https?:$/.test(location.protocol)) {
			dismiss();
			return;
		}
		let loggedOffline = false;
		booting = true;
		try {
			if (!options.createTransport) {
				const reachableRelay = await resolveReachableRelayUrl();
				if (!reachableRelay) {
					if (!disposed && !closed && readAdFreeUntil() <= Date.now()) {
						renderFallbackCard();
					}
					return;
				}
			}
			const directUrl = assetUrl(`${STOMP_DIR}direct.mjs`);
			const workerUrl = assetUrl(`${STOMP_DIR}transportWorker.js`);
			const epoxyUrl = assetUrl(`${STOMP_DIR}transport.mjs`);
			const [directMod, workerTransport] = await Promise.all([
				directModuleLoader(directUrl),
				transportFactory(workerUrl, epoxyUrl),
			]);
			if (disposed || readAdFreeUntil() > Date.now()) {
				workerTransport.dispose?.();
				return;
			}
			transport = workerTransport;

			const directLoader = await directMod.createDirectLoader({
				transport: workerTransport,
				wasm: assetUrl(`${STOMP_DIR}core.wasm`),
				// Keep DOM obfuscation off so Google rewarded interstitial_ad_frame.js (data-jc=24)
				// resolves dismiss-button instead of setting interstitialAdFrame=null and triggering
				// disableDismissListeners TypeError in countdown_handler.js (data-jc=94).
				obfuscateDom: false,
				useEdgeBundle: false,
				apiName: '$v$s',
				frameBridge: FRAME_BRIDGE,
				onError: (err) => {
					if (!isRelayAvailable()) {
						if (!loggedOffline) {
							loggedOffline = true;
							console.debug('[desktopSpotlight] relay offline', err.stage ?? 'error', err.url ?? '');
						}
						return;
					}
					console.warn('[desktopSpotlight]', err.stage ?? 'error', err.url ?? '', err.error ?? err);
				},
				onFrameMessage: (data) => {
					handleBridgeMessage(data);
				},
				onOpen: (url) => {
					openTarget(url);
				},
				onNavigate: (url) => {
					try {
						if (new URL(url).pathname === FRAME_PATH) return true;
					} catch {
						return false;
					}
					openTarget(url);
					return false;
				},
				onFrameInit: (win, ctx) => {
					const w = win as Window & { __voSpotlightClickBound?: boolean };
					if (!w.__voSpotlightClickBound) {
						w.__voSpotlightClickBound = true;
						win.addEventListener(
							'click',
							(event) => {
								if (!event.isTrusted) return;
								const target = event.target as Element | null;
								const link =
									target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
								if (!link) return;
								const raw = link.getAttribute('href') || '';
								if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return;
								const href = (link as HTMLAnchorElement).href || raw;
								if (!/^https?:/i.test(href)) return;
								event.preventDefault();
								event.stopImmediatePropagation();
								openTarget(href);
							},
							true
						);
					}
					if (!ctx.isTop) return;
					if (/[?&]t=rewarded(?:&|$)/.test(ctx.url)) {
						installRewardedFrameHooks(win);
						return;
					}
					if (!disposed && !closed && !showingFallback && !filled) {
						watchFrameFill(win, frameTag);
					}
				},
			});
			if (disposed || readAdFreeUntil() > Date.now()) {
				directLoader.dispose();
				workerTransport.dispose?.();
				return;
			}
			loader = directLoader;

			void directLoader.prefetch(PREFETCH_SCRIPTS, 'script').catch(() => undefined);
			if (!closed) {
				await mountSlot(0);
				scheduleRewardedMount();
			}
		} catch (err) {
			console.warn('[desktopSpotlight] boot failed', err);
			if (!disposed && !closed && readAdFreeUntil() <= Date.now()) {
				renderFallbackCard();
			}
		} finally {
			booting = false;
		}
	};

	const initialAdFreeUntil = readAdFreeUntil();
	card.hidden = true;
	card.classList.remove('vo-spotlight-visible', 'vo-spotlight-filled');
	if (initialAdFreeUntil > Date.now()) {
		options.host.append(card);
		enterAdFreeState(initialAdFreeUntil);
	} else {
		options.host.append(card);
		// Defer zero-SW boot past first paint so desktop startup stays snappy.
		scheduleBoot(bootDelayDefault);
	}

	return { dismiss };
}
