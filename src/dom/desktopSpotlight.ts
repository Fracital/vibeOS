// Desktop spotlight widget powered by vendored zero-SW Stomp DirectLoader in scripts/stomp/.
import './desktopSpotlight.css';
import { assetUrl } from './types';

interface DirectTransportInstance {
	ready: boolean;
	init(): Promise<void>;
	request(
		remote: URL,
		method: string,
		body: BodyInit | null,
		headers: [string, string][],
		signal?: AbortSignal,
	): Promise<{
		body: ReadableStream<Uint8Array> | null;
		headers: HeadersInit;
		status: number;
		statusText: string;
	}>;
}

interface DirectFrameHandle {
	destroy(): void;
}

interface DirectFrameInitContext {
	url: string;
	isTop: boolean;
}

interface DirectLoaderHandle {
	mount(iframe: HTMLIFrameElement, url: string, options?: { html?: string; referrer?: string; preload?: boolean }): Promise<DirectFrameHandle>;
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
	}): Promise<DirectLoaderHandle>;
}

interface EpoxyModuleExports {
	default: new (opts: { wisp: string }) => DirectTransportInstance;
}

export interface DesktopSpotlightOptions {
	host: HTMLElement;
	openUrl: (url: string) => void;
}

export interface DesktopSpotlightHandle {
	dismiss(): void;
}

const STOMP_DIR = '/scripts/stomp/';
const RELAY_URL = 'wss://holywisp.fracit.al/';
const CANONICAL_HOST = 'fracit.al';
const FRAME_PATH = '/_/v';
const FRAME_BRIDGE = '__frAdBridge';
const SLOTS = ['left-rail-1', 'mobile-unit-tabs'] as const;
const SLOT_WIDTH = 300;
const FILL_TIMEOUT_MS = 26000;
const BOOT_DELAY_MS = 600;
const FILL_STATES = new Set(['playing', 'filled', 'loaded', 'render', 'impression']);
const DEST_PARAMS = ['adurl', 'url', 'dest', 'destination', 'redirect', 'u', 'r'] as const;

const PREFETCH_SCRIPTS = [
	`https://js.rev.iq/${CANONICAL_HOST}`,
	'https://securepubads.g.doubleclick.net/tag/js/gpt.js',
];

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

// Render the header label inside a closed shadow root so cosmetic text filters cannot match it.
function populateCloakedLabel(host: HTMLElement, text: string): void {
	const shadow = host.attachShadow({ mode: 'closed' });
	const style = document.createElement('style');
	style.textContent = [
		':host{display:inline-flex;align-items:center;}',
		'span{font-family:Inter,"Open Sans",system-ui,-apple-system,sans-serif;font-size:11px;font-weight:500;line-height:1;color:#ffffffa5;user-select:none;-webkit-user-select:none;}',
	].join('');
	const span = document.createElement('span');
	span.textContent = text;
	shadow.append(style, span);
}

export function mountDesktopSpotlight(options: DesktopSpotlightOptions): DesktopSpotlightHandle {
	const card = document.createElement('aside');
	card.className = 'vo-spotlight vo-spotlight-visible';

	const head = document.createElement('div');
	head.className = 'vo-spotlight-head';

	const tagEl = document.createElement('span');
	tagEl.className = 'vo-spotlight-tag';
	populateCloakedLabel(tagEl, 'Sponsored');

	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'vo-spotlight-close';
	closeBtn.title = 'Dismiss';
	closeBtn.setAttribute('aria-label', 'Dismiss');
	closeBtn.append(createCloseIcon());

	head.append(tagEl, closeBtn);

	const stage = document.createElement('div');
	stage.className = 'vo-spotlight-stage';

	const createStageFrame = (): HTMLIFrameElement => {
		const frameEl = document.createElement('iframe');
		frameEl.className = 'vo-spotlight-frame';
		return frameEl;
	};

	let iframe = createStageFrame();
	stage.append(iframe);

	card.append(head, stage);
	options.host.append(card);

	let disposed = false;
	let filled = false;
	let slotIndex = 0;
	let frameTag = `vo-${Math.random().toString(36).slice(2, 10)}`;
	let bootTimer = 0;
	let fillTimer = 0;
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
					mo.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['width', 'height', 'style'] });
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
		fillTimer = window.setTimeout(() => {
			if (disposed || filled) return;
			tryNextSlotOrDismiss();
		}, FILL_TIMEOUT_MS);
		try {
			const frame = await loader.mount(iframe, targetUrl, { preload: true });
			if (disposed) {
				frame.destroy();
				return;
			}
			activeFrame = frame;
		} catch {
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
			const epoxyUrl = assetUrl(`${STOMP_DIR}epoxy/index.mjs`);
			const [directMod, epoxyMod] = (await Promise.all([
				import(/* @vite-ignore */ directUrl),
				import(/* @vite-ignore */ epoxyUrl),
			])) as [DirectModuleExports, EpoxyModuleExports];
			if (disposed) return;

			const transport = new epoxyMod.default({ wisp: RELAY_URL });
			await transport.init();
			if (disposed) return;

			const directLoader = await directMod.createDirectLoader({
				transport,
				wasm: assetUrl(`${STOMP_DIR}core.wasm`),
				obfuscateDom: true,
				apiName: '$v$s',
				frameBridge: FRAME_BRIDGE,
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
				return;
			}
			loader = directLoader;

			void directLoader.prefetch(PREFETCH_SCRIPTS, 'script').catch(() => undefined);
			await mountSlot(0);
		} catch {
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
