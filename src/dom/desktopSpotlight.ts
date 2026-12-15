// Desktop spotlight widget powered by vendored zero-SW Stomp DirectLoader in scripts/stomp/.
import './desktopSpotlight.css';
import { assetUrl } from './types';
import { resolveRelayUrl, supportsWebTransport } from './relayEndpoints';

interface DirectTransportResponse {
	body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string | null;
	headers: HeadersInit;
	status: number;
	statusText: string;
}

interface DirectTransportInstance {
	ready: boolean;
	init(): Promise<void>;
	request(
		remote: URL,
		method: string,
		body: BodyInit | null,
		headers: [string, string][],
		signal?: AbortSignal,
	): Promise<DirectTransportResponse>;
	dispose?: () => void;
}

interface DirectFrameHandle {
	destroy(): void;
}

interface DirectFrameInitContext {
	url: string;
	isTop: boolean;
}

interface DirectErrorInfo {
	url?: string;
	stage?: string;
	error?: unknown;
}

interface DirectLoaderHandle {
	mount(
		iframe: HTMLIFrameElement,
		url: string,
		options?: { html?: string; referrer?: string; preload?: boolean },
	): Promise<DirectFrameHandle>;
	prefetch(urls: string[], kind?: 'script' | 'style' | 'raw'): Promise<void>;
	dispose(): void;
}

interface DirectModuleExports {
	createDirectLoader(options: {
		transport: DirectTransportInstance;
		wasm?: string;
		obfuscateDom?: boolean;
		apiName?: string;
		frameBridge?: string;
		onFrameMessage?: (data: unknown, frame: DirectFrameHandle) => void;
		onOpen?: (url: string, target?: string, features?: string) => void;
		onNavigate?: (url: string, frame: DirectFrameHandle) => boolean | void;
		onFrameInit?: (win: Window, ctx: DirectFrameInitContext) => void;
		onError?: (err: DirectErrorInfo) => void;
	}): Promise<DirectLoaderHandle>;
}

export interface DesktopSpotlightOptions {
	host: HTMLElement;
	openUrl: (url: string) => void;
}

export interface DesktopSpotlightHandle {
	dismiss(): void;
}

const STOMP_DIR = '/scripts/stomp/';
const CANONICAL_HOST = 'fracit.al';
const FRAME_PATH = '/_/v';
const FRAME_BRIDGE = '__frAdBridge';
const SLOTS = ['left-rail-1', 'mobile-unit-tabs'] as const;
const SLOT_WIDTH = 300;
const FILL_TIMEOUT_MS = 45000;
const BOOT_DELAY_MS = 600;
const WORKER_INIT_TIMEOUT_MS = 15000;
const FILL_STATES = new Set(['playing', 'filled', 'loaded', 'render', 'impression']);
const DEST_PARAMS = ['adurl', 'url', 'dest', 'destination', 'redirect', 'u', 'r'] as const;

const WORKER_RPC_ID = 'stomp-transport-worker';
const PORT_RPC_ID = 'transport';
const TRANSPORT_GONE_KEY = '$stomp$transportGone';
const BODY_HIGH_WATER = 4 * 1024 * 1024;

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
		private readonly sendRaw: (msg: unknown, transfer: Transferable[]) => void,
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
					[],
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
						res ? res[1] : [],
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
						[],
					);
				},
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
				transfer,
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
				if (delta >= BODY_HIGH_WATER / 8 || (delta > 0 && target === received && uncredited >= BODY_HIGH_WATER / 2)) {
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
		},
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
		(msg, transfer) => worker.postMessage(msg, transfer),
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
		await withTimeout(
			workerRpc.call('init', {
				module: resolvedEpoxyUrl,
				options: [{ wisp: await resolveRelayUrl(), webTransport: supportsWebTransport() }],
				fallbackModule: resolvedFallbackUrl,
				webTransport: supportsWebTransport(),
				transparentDomains: AD_TRANSPARENT_DOMAINS,
			}),
			'Transport worker init',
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
		(msg, transfer) => port.postMessage(msg, transfer),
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
				bodyTransferables(body),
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

function buildFrameUrl(slot: string, tag: string): string {
	const params = new URLSearchParams({
		slot,
		mw: String(SLOT_WIDTH),
		t: tag,
	});
	return `https://${CANONICAL_HOST}${FRAME_PATH}?${params.toString()}`;
}

function unwrapDestination(rawUrl: string): string | null {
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

function createCloseIcon(): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('fill-rule', 'evenodd');
	path.setAttribute(
		'd',
		'M5.47 5.47a.75.75 0 0 1 1.06 0L12 10.94l5.47-5.47a.75.75 0 1 1 1.06 1.06L13.06 12l5.47 5.47a.75.75 0 1 1-1.06 1.06L12 13.06l-5.47 5.47a.75.75 0 0 1-1.06-1.06L10.94 12 5.47 6.53a.75.75 0 0 1 0-1.06Z',
	);
	path.setAttribute('clip-rule', 'evenodd');
	svg.append(path);
	return svg;
}

export function mountDesktopSpotlight(options: DesktopSpotlightOptions): DesktopSpotlightHandle {
	const card = document.createElement('aside');
	card.className = 'vo-spotlight vo-spotlight-visible';

	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'vo-spotlight-close';
	closeBtn.title = 'Close';
	closeBtn.setAttribute('aria-label', 'Close');
	closeBtn.append(createCloseIcon(), document.createTextNode('Close'));

	const stage = document.createElement('div');
	stage.className = 'vo-spotlight-stage';

	const createStageFrame = (): HTMLIFrameElement => {
		const frameEl = document.createElement('iframe');
		frameEl.className = 'vo-spotlight-frame';
		return frameEl;
	};

	let iframe = createStageFrame();
	stage.append(iframe);

	card.append(closeBtn, stage);
	options.host.append(card);

	let disposed = false;
	let filled = false;
	let slotIndex = 0;
	let frameTag = `vo-${Math.random().toString(36).slice(2, 10)}`;
	let bootTimer = 0;
	let fillTimer = 0;
	let transport: DirectTransportInstance | null = null;
	let loader: DirectLoaderHandle | null = null;
	let activeFrame: DirectFrameHandle | null = null;
	let cleanupFrameWatch: (() => void) | null = null;
	let lastOpened: { url: string; at: number } | null = null;

	const clearFillTimer = (): void => {
		if (fillTimer) {
			window.clearTimeout(fillTimer);
			fillTimer = 0;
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

	const markFilled = (): void => {
		if (disposed || filled) return;
		filled = true;
		clearFillTimer();
		stopFrameWatch();
		card.classList.add('vo-spotlight-visible', 'vo-spotlight-filled');
	};

	const openTarget = (rawUrl: string): void => {
		const trimmed = rawUrl.trim();
		if (!/^https?:\/\//i.test(trimmed)) return;
		try {
			if (new URL(trimmed).pathname === FRAME_PATH) return;
		} catch {
			return;
		}
		const target = unwrapDestination(trimmed) ?? trimmed;
		const now = Date.now();
		if (lastOpened && lastOpened.url === target && now - lastOpened.at < 1500) return;
		lastOpened = { url: target, at: now };
		options.openUrl(target);
	};

	const destroyFrame = (): void => {
		stopFrameWatch();
		try {
			activeFrame?.destroy();
		} catch {
			// ignore teardown errors on an already detached iframe
		}
		activeFrame = null;
	};

	const onWindowMessage = (event: MessageEvent): void => {
		const data = event.data as { __frAd?: boolean } | null;
		if (!data || typeof data !== 'object' || data.__frAd !== true) return;
		handleBridgeMessage(data);
	};
	window.addEventListener('message', onWindowMessage);

	const dismiss = (): void => {
		if (disposed) return;
		disposed = true;
		window.removeEventListener('message', onWindowMessage);
		if (bootTimer) {
			window.clearTimeout(bootTimer);
			bootTimer = 0;
		}
		clearFillTimer();
		card.classList.remove('vo-spotlight-visible', 'vo-spotlight-filled');
		destroyFrame();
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
		card.remove();
	};

	closeBtn.addEventListener('click', () => {
		dismiss();
	});

	const tryNextSlotOrDismiss = (): void => {
		if (disposed || filled) return;
		if (slotIndex + 1 < SLOTS.length) {
			void mountSlot(slotIndex + 1);
		} else {
			dismiss();
		}
	};

	const handleBridgeMessage = (data: unknown): void => {
		if (disposed || !data || typeof data !== 'object') return;
		const msg = data as { state?: string; tag?: string; url?: string };
		if (msg.state === 'open' && typeof msg.url === 'string') {
			openTarget(msg.url);
			return;
		}
		if (msg.tag && msg.tag !== frameTag) return;
		if (typeof msg.state === 'string' && FILL_STATES.has(msg.state)) {
			markFilled();
		} else if (msg.state === 'empty' || msg.state === 'error') {
			if (filled) return;
			tryNextSlotOrDismiss();
		}
	};

	const watchFrameFill = (win: Window, expectedTag: string): void => {
		stopFrameWatch();
		let mo: MutationObserver | null = null;
		let scanTimer = 0;
		let pollTimer = 0;

		const isCurrent = (): boolean => !disposed && !filled && frameTag === expectedTag;

		const hasRenderedCreative = (): boolean => {
			try {
				const doc = win.document;
				if (!doc?.body) return false;
				const nodes = doc.body.querySelectorAll('iframe, video');
				for (let i = 0; i < nodes.length; i++) {
					const el = nodes[i] as HTMLElement;
					const rect = el.getBoundingClientRect();
					if (rect.width > 40 && rect.height > 40) return true;
				}
			} catch {
				// ignore cross-origin or detached document reads
			}
			return false;
		};

		const scan = (): void => {
			scanTimer = 0;
			if (!isCurrent()) {
				stopFrameWatch();
				return;
			}
			if (hasRenderedCreative()) markFilled();
		};

		const scheduleScan = (): void => {
			if (!isCurrent() || scanTimer) return;
			scanTimer = window.setTimeout(scan, 200);
		};

		const attachObserver = (): void => {
			if (!isCurrent()) return;
			try {
				const doc = win.document;
				const target = doc?.body || doc?.documentElement;
				if (!target) return;
				if (!mo) {
					mo = new MutationObserver(scheduleScan);
					mo.observe(target, {
						childList: true,
						subtree: true,
						attributes: true,
						attributeFilter: ['width', 'height', 'style'],
					});
				}
				scheduleScan();
			} catch {
				// ignore observer setup errors
			}
		};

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

		attachObserver();
		win.document?.addEventListener('DOMContentLoaded', attachObserver, { once: true });
		win.addEventListener('load', attachObserver, { once: true });
		pollTimer = window.setInterval(() => {
			if (!isCurrent()) {
				stopFrameWatch();
				return;
			}
			if (document.hidden) return;
			if (hasRenderedCreative()) markFilled();
		}, 1000);

		cleanupFrameWatch = () => {
			if (scanTimer) {
				window.clearTimeout(scanTimer);
				scanTimer = 0;
			}
			if (pollTimer) {
				window.clearInterval(pollTimer);
				pollTimer = 0;
			}
			if (mo) {
				mo.disconnect();
				mo = null;
			}
		};
	};

	const mountSlot = async (nextIndex: number): Promise<void> => {
		if (disposed || !loader) return;
		const slot = SLOTS[nextIndex];
		if (!slot) {
			dismiss();
			return;
		}
		clearFillTimer();
		destroyFrame();
		// Replace the iframe element before mounting a new slot so a pending about:blank
		// navigation from destroy() cannot clobber the fresh DirectLoader document.
		const freshFrame = createStageFrame();
		iframe.replaceWith(freshFrame);
		iframe = freshFrame;

		slotIndex = nextIndex;
		frameTag = `vo-${Math.random().toString(36).slice(2, 10)}`;
		filled = false;
		const targetUrl = buildFrameUrl(slot, frameTag);
		if (nextIndex + 1 < SLOTS.length) {
			fillTimer = window.setTimeout(() => {
				if (disposed || filled) return;
				void mountSlot(nextIndex + 1);
			}, FILL_TIMEOUT_MS);
		}
		try {
			const frame = await loader.mount(iframe, targetUrl, { preload: true });
			if (disposed) {
				frame.destroy();
				return;
			}
			activeFrame = frame;
		} catch (err) {
			console.warn('[desktopSpotlight] mount failed', targetUrl, err);
			if (!disposed) tryNextSlotOrDismiss();
		}
	};

	const boot = async (): Promise<void> => {
		if (disposed) return;
		if (!/^https?:$/.test(location.protocol)) {
			dismiss();
			return;
		}
		try {
			const directUrl = assetUrl(`${STOMP_DIR}direct.mjs`);
			const workerUrl = assetUrl(`${STOMP_DIR}transportWorker.js`);
			const epoxyUrl = assetUrl(`${STOMP_DIR}transport.mjs`);
			const [directMod, workerTransport] = await Promise.all([
				import(/* @vite-ignore */ directUrl) as Promise<DirectModuleExports>,
				createWorkerTransport(workerUrl, epoxyUrl),
			]);
			if (disposed) {
				workerTransport.dispose?.();
				return;
			}
			transport = workerTransport;

			const directLoader = await directMod.createDirectLoader({
				transport: workerTransport,
				wasm: assetUrl(`${STOMP_DIR}core.wasm`),
				obfuscateDom: true,
				apiName: '$v$s',
				frameBridge: FRAME_BRIDGE,
				onError: (err) => {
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
								const link = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
								if (!link) return;
								const raw = link.getAttribute('href') || '';
								if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return;
								const href = (link as HTMLAnchorElement).href || raw;
								if (!/^https?:/i.test(href)) return;
								event.preventDefault();
								event.stopImmediatePropagation();
								openTarget(href);
							},
							true,
						);
					}
					if (ctx.isTop && !disposed && !filled) {
						watchFrameFill(win, frameTag);
					}
				},
			});
			if (disposed) {
				directLoader.dispose();
				workerTransport.dispose?.();
				return;
			}
			loader = directLoader;

			void directLoader.prefetch(PREFETCH_SCRIPTS, 'script').catch(() => undefined);
			await mountSlot(0);
		} catch (err) {
			console.warn('[desktopSpotlight] boot failed', err);
			dismiss();
		}
	};

	// Defer zero-SW boot past first paint so desktop startup stays snappy.
	bootTimer = window.setTimeout(() => {
		bootTimer = 0;
		if (disposed) return;
		const win = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
		if (typeof win.requestIdleCallback === 'function') {
			win.requestIdleCallback(() => void boot(), { timeout: 1500 });
		} else {
			void boot();
		}
	}, BOOT_DELAY_MS);

	return { dismiss };
}
