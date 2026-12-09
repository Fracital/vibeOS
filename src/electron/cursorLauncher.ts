// Launches the real official Cursor 3.33.38 Desktop Electron app
// (out/main.js -> BrowserWindow -> preload.js -> workbench.html ->
// workbench.desktop.main.js) inside a vibeOS DesktopWindow, unpacking
// public/electron-apps/cursor/ into CacheStorage and wiring fetch,
// XMLHttpRequest, and Electron net.fetch/net.request to the Yimikami/cursor-byok
// gateway backed by puterAiBackend.
import { Terminal as XtermTerminal } from '@xterm/xterm';
import { SearchAddon as XtermSearchAddon } from '@xterm/addon-search';
import { getKernel, KERNEL_HOME, KERNEL_SHELL, type KernelProcess } from '../dom/kernel';
import { TerminalPtyPort, registerTerminalPort } from '../dom/terminalPty';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { bootAsarArchive } from './loader';
import { registerPtyBackend, type IPty, type IPtySpawnOptions } from './nativeModuleShims';
import { createVscodePtyHostHandler } from './ptyHost';
import { puterChat, VIBEOS_DEMO_USER } from './puterAiBackend';
import { registerUtilityProcessHandler, type ElectronAppRuntime } from './runtime';

const CURSOR_VERSION = '3.33.38';
const CURSOR_CACHE_NAME = `vibeos-cursor-desktop-${CURSOR_VERSION}`;
const CURSOR_MANIFEST_PATH = '/electron-apps/cursor/bundle-manifest.json';
const CURSOR_BASE_PATH = '/electron-apps/cursor/';
const CURSOR_APP_PREFIX = '/electron-apps/cursor/app/';
const CURSOR_SW_PATH = '/electron-apps/cursor/app/sw.js';
const CURSOR_ICON_PATH = '/electron-apps/cursor/icon.png';
const CURSOR_SENTINEL_PATH = `${CURSOR_APP_PREFIX}out/vs/workbench/workbench.desktop.main.js`;
const VSCODE_APP_PREFIX = '/electron-apps/vscode/app/';

export interface LaunchCursorOptions {
	folder?: string;
	file?: string;
	icon?: string;
}

export interface CursorByokModel {
	id: string;
	name: string;
	provider: string;
	defaultOn: boolean;
	supportsAgent: boolean;
	contextWindow: number;
}

export interface CursorByokGateway {
	readonly protocol: 'cursor-byok';
	readonly account: {
		name: string;
		email: string;
		membershipType: 'ultra';
		subscriptionStatus: 'active';
	};
	readonly models: readonly CursorByokModel[];
	handleRequest(path: string, body?: Record<string, unknown>, init?: RequestInit): Promise<Response>;
}

interface CursorBundleManifest {
	version: string;
	commit: string;
	format: string;
	parts: Array<{ file: string; bytes: number }>;
}

declare global {
	interface Window {
		__vibeosCursorByok?: CursorByokGateway;
		__vibeosInstallCursorNetHooks?: (targetWin: Window) => void;
		__vibeosXterm?: {
			Terminal: typeof XtermTerminal;
			SearchAddon: typeof XtermSearchAddon;
		};
	}
}

const CURSOR_BYOK_MODELS: readonly CursorByokModel[] = [
	{
		id: 'claude-sonnet-4',
		name: 'Claude Sonnet 4',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'claude-opus-4',
		name: 'Claude Opus 4',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'claude-3-7-sonnet',
		name: 'Claude 3.7 Sonnet',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'gemini-2.5-pro',
		name: 'Gemini 2.5 Pro',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gemini-2.5-flash',
		name: 'Gemini 2.5 Flash',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gpt-4.1',
		name: 'GPT-4.1',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gpt-4o',
		name: 'GPT-4o',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 128000,
	},
	{
		id: 'o3-mini',
		name: 'o3-mini',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
];

let desktopArchiveCache: AsarArchive | null = null;
let desktopUnpackInFlight: Promise<AsarArchive> | null = null;
let ptyBackendRegistered = false;

function base64UrlEncode(input: string): string {
	return btoa(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createSyntheticCursorJwt(): string {
	const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
	const payload = base64UrlEncode(
		JSON.stringify({
			sub: 'auth0|vibeos_darcy_reed',
			name: VIBEOS_DEMO_USER.name,
			email: VIBEOS_DEMO_USER.email,
			type: 'session',
			iat: 1764028800,
			exp: 4102444800,
		})
	);
	return `${header}.${payload}.vibeos_cursor_byok_sig`;
}

const SYNTHETIC_ACCESS_TOKEN = createSyntheticCursorJwt();
const SYNTHETIC_REFRESH_TOKEN = `rt_vibeos_cursor_${base64UrlEncode(VIBEOS_DEMO_USER.email)}`;

function jsonRes(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function isCursorApiHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return (
		host === 'cursor.sh' ||
		host.endsWith('.cursor.sh') ||
		host === 'cursor.com' ||
		host.endsWith('.cursor.com') ||
		host === 'cursorapi.com' ||
		host.endsWith('.cursorapi.com')
	);
}

function normalizePath(input: string, baseDir = '/home/user'): string {
	const raw = String(input || baseDir).trim();
	const expanded = raw === '~' ? '/home/user' : raw.startsWith('~/') ? `/home/user/${raw.slice(2)}` : raw;
	const joined = expanded.startsWith('/') ? expanded : `${baseDir}/${expanded}`;
	const parts: string[] = [];
	for (const seg of joined.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

function parseJsonBody(raw: unknown): Record<string, unknown> {
	if (!raw) return {};
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) return {};
		try {
			const parsed: unknown = JSON.parse(trimmed);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as Record<string, unknown>)
				: { text: trimmed };
		} catch {
			return { text: trimmed };
		}
	}
	if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
		try {
			const text = new TextDecoder().decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
			return parseJsonBody(text);
		} catch {
			return {};
		}
	}
	return {};
}

function buildSseCompletionResponse(model: string, text: string): Response {
	const encoder = new TextEncoder();
	const chunkPayload = JSON.stringify({
		id: `chatcmpl_${Date.now().toString(36)}`,
		object: 'chat.completion.chunk',
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }],
	});
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(`data: ${chunkPayload}\n\ndata: [DONE]\n\n`));
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache',
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function extractRequestUrl(input: RequestInfo | URL): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.href;
	if (input && typeof input === 'object' && 'url' in input) {
		return String(input.url);
	}
	return '';
}

function installCursorNetworkHooks(targetWin: Window, gateway: CursorByokGateway): void {
	const winRec = targetWin as unknown as Record<string, unknown>;

	// 1. Intercept window.fetch for all Cursor backend hosts.
	if (!winRec.__vibeosCursorFetchInstalled && typeof targetWin.fetch === 'function') {
		const origFetch = targetWin.fetch.bind(targetWin);
		targetWin.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const urlStr = extractRequestUrl(input);
			if (urlStr) {
				try {
					const parsed = new URL(urlStr, targetWin.location.href);
					if (isCursorApiHost(parsed.hostname)) {
						let rawBody: unknown = init?.body;
						if (rawBody === undefined && typeof Request !== 'undefined' && input instanceof Request) {
							try {
								rawBody = await input.clone().text();
							} catch {
								rawBody = undefined;
							}
						}
						return await gateway.handleRequest(parsed.pathname, parseJsonBody(rawBody), init);
					}
				} catch {
					// Ignore malformed URLs and pass through.
				}
			}
			return origFetch(input, init);
		};
		winRec.__vibeosCursorFetchInstalled = true;
	}

	// 2. Intercept XMLHttpRequest for Cursor backend hosts.
	const xhrCtor = (targetWin as Window & typeof globalThis).XMLHttpRequest;
	if (!winRec.__vibeosCursorXhrInstalled && typeof xhrCtor === 'function') {
		const proto = xhrCtor.prototype;
		const origOpen = proto.open;
		const origSend = proto.send;

		proto.open = function (
			this: XMLHttpRequest & { __vibeosCursorUrl?: string; __vibeosCursorMethod?: string },
			method: string,
			url: string | URL,
			asyncFlag?: boolean,
			username?: string | null,
			password?: string | null
		): void {
			const urlStr = typeof url === 'string' ? url : url.href;
			try {
				const parsed = new URL(urlStr, targetWin.location.href);
				if (isCursorApiHost(parsed.hostname)) {
					this.__vibeosCursorUrl = parsed.href;
					this.__vibeosCursorMethod = method;
					return;
				}
			} catch {
				// Pass through to native XHR.
			}
			this.__vibeosCursorUrl = undefined;
			origOpen.call(this, method, urlStr, asyncFlag ?? true, username ?? null, password ?? null);
		};

		proto.send = function (
			this: XMLHttpRequest & { __vibeosCursorUrl?: string; __vibeosCursorMethod?: string },
			body?: Document | XMLHttpRequestBodyInit | null
		): void {
			const interceptedUrl = this.__vibeosCursorUrl;
			if (!interceptedUrl) {
				origSend.call(this, body);
				return;
			}
			const parsed = new URL(interceptedUrl);
			void gateway
				.handleRequest(parsed.pathname, parseJsonBody(body), {
					method: this.__vibeosCursorMethod || 'POST',
				})
				.then(async (res) => {
					const text = await res.text();
					Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
					Object.defineProperty(this, 'status', { value: res.status, configurable: true });
					Object.defineProperty(this, 'statusText', { value: res.statusText || 'OK', configurable: true });
					Object.defineProperty(this, 'responseText', { value: text, configurable: true });
					Object.defineProperty(this, 'response', {
						value: this.responseType === 'json' ? JSON.parse(text) : text,
						configurable: true,
					});
					this.dispatchEvent(new Event('readystatechange'));
					this.dispatchEvent(new ProgressEvent('load'));
					this.dispatchEvent(new ProgressEvent('loadend'));
				})
				.catch(() => {
					Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
					Object.defineProperty(this, 'status', { value: 0, configurable: true });
					this.dispatchEvent(new Event('readystatechange'));
					this.dispatchEvent(new ProgressEvent('error'));
					this.dispatchEvent(new ProgressEvent('loadend'));
				});
		};

		winRec.__vibeosCursorXhrInstalled = true;
	}
}

function patchElectronNetForCursor(runtime: ElectronAppRuntime, gateway: CursorByokGateway): void {
	const netMod = runtime.net;
	if (!netMod) return;

	// Intercept Electron net.fetch for Cursor backend hosts.
	const origNetFetch = netMod.fetch.bind(netMod);
	netMod.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const urlStr = extractRequestUrl(input);
		if (urlStr) {
			try {
				const parsed = new URL(urlStr);
				if (isCursorApiHost(parsed.hostname)) {
					return await gateway.handleRequest(parsed.pathname, parseJsonBody(init?.body), init);
				}
			} catch {
				// Pass through.
			}
		}
		return origNetFetch(input, init);
	};

	// Intercept Electron net.request for Cursor backend hosts.
	const origNetRequest = netMod.request.bind(netMod);
	netMod.request = (options: string | Record<string, unknown>) => {
		const rawUrl =
			typeof options === 'string'
				? options
				: typeof options.url === 'string'
					? options.url
					: typeof options.hostname === 'string' || typeof options.host === 'string'
						? `${options.protocol || 'https:'}//${options.hostname || options.host}${options.path || '/'}`
						: '';
		let matchedUrl: URL | null = null;
		if (rawUrl) {
			try {
				const parsed = new URL(rawUrl);
				if (isCursorApiHost(parsed.hostname)) {
					matchedUrl = parsed;
				}
			} catch {
				matchedUrl = null;
			}
		}
		if (!matchedUrl) {
			return origNetRequest(options);
		}

		const targetUrl = matchedUrl;
		const req = origNetRequest(options);
		const bodyChunks: string[] = [];
		req.write = (chunk: unknown, _encoding?: string, cb?: () => void) => {
			if (typeof chunk === 'string') bodyChunks.push(chunk);
			else if (chunk instanceof Uint8Array) bodyChunks.push(new TextDecoder().decode(chunk));
			if (typeof cb === 'function') cb();
			return true;
		};
		req.end = (chunk?: unknown, _encoding?: string, cb?: () => void) => {
			if (typeof chunk === 'string') bodyChunks.push(chunk);
			else if (chunk instanceof Uint8Array) bodyChunks.push(new TextDecoder().decode(chunk));
			if (typeof cb === 'function') cb();

			void gateway
				.handleRequest(targetUrl.pathname, parseJsonBody(bodyChunks.join('')))
				.then(async (res) => {
					const bytes = new Uint8Array(await res.arrayBuffer());
					const respHeaders: Record<string, string | string[]> = {};
					res.headers.forEach((v, k) => {
						respHeaders[k.toLowerCase()] = v;
					});
					const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
					const incoming = {
						statusCode: res.status,
						statusMessage: res.statusText || 'OK',
						headers: respHeaders,
						httpVersion: '1.1',
						on(ev: string, fn: (...args: unknown[]) => void) {
							const arr = listeners.get(ev) ?? [];
							arr.push(fn);
							listeners.set(ev, arr);
							return incoming;
						},
						once(ev: string, fn: (...args: unknown[]) => void) {
							return incoming.on(ev, fn);
						},
						emit(ev: string, ...args: unknown[]) {
							for (const fn of listeners.get(ev) ?? []) fn(...args);
							return true;
						},
					};
					req.emit('response', incoming);
					queueMicrotask(() => {
						if (bytes.byteLength > 0) incoming.emit('data', bytes);
						incoming.emit('end');
						req.emit('close');
					});
				})
				.catch((err) => {
					req.emit('error', err);
				});
			return req;
		};
		return req;
	};
}

export function ensureCursorByokGateway(): CursorByokGateway {
	if (typeof window !== 'undefined' && window.__vibeosCursorByok) {
		installCursorNetworkHooks(window, window.__vibeosCursorByok);
		return window.__vibeosCursorByok;
	}

	const gateway: CursorByokGateway = {
		protocol: 'cursor-byok',
		account: {
			name: VIBEOS_DEMO_USER.name,
			email: VIBEOS_DEMO_USER.email,
			membershipType: 'ultra',
			subscriptionStatus: 'active',
		},
		models: CURSOR_BYOK_MODELS,
		async handleRequest(
			rawPath: string,
			body: Record<string, unknown> = {},
			init?: RequestInit
		): Promise<Response> {
			const path = rawPath.split('?')[0];

			if (path === '/auth/full_stripe_profile' || path === '/auth/stripe_profile') {
				return jsonRes({
					membershipType: 'ultra',
					individualMembershipType: 'ultra',
					paymentId: 'sub_vibeos_cursor_ultra',
					daysRemainingOnTrial: 0,
					subscriptionStatus: 'active',
					isEnterprise: false,
					isUnlimited: true,
					isTeamMember: false,
					user: {
						sub: 'auth0|vibeos_darcy_reed',
						name: VIBEOS_DEMO_USER.name,
						email: VIBEOS_DEMO_USER.email,
					},
				});
			}

			if (path === '/auth/has_valid_payment_method') {
				return jsonRes({ hasValidPaymentMethod: true });
			}

			if (
				path === '/auth/poll' ||
				path === '/auth/cursor_dev_session_token' ||
				path === '/auth/login_intent'
			) {
				return jsonRes({
					accessToken: SYNTHETIC_ACCESS_TOKEN,
					refreshToken: SYNTHETIC_REFRESH_TOKEN,
					email: VIBEOS_DEMO_USER.email,
					name: VIBEOS_DEMO_USER.name,
				});
			}

			if (path === '/aiserver.v1.AiService/AvailableModels') {
				return jsonRes({
					models: CURSOR_BYOK_MODELS.map((m) => ({
						name: m.id,
						defaultOn: m.defaultOn,
						isLongContextOnly: false,
						isChatOnly: false,
						supportsAgent: m.supportsAgent,
						supportsThinking: m.id.includes('opus') || m.id.includes('o3') || m.id.includes('2.5-pro'),
						clientDisplayName: m.name,
						serverModelName: m.id,
					})),
				});
			}

			if (
				path === '/aiserver.v1.AiService/GetDefaultModel' ||
				path === '/aiserver.v1.AiService/GetDefaultModelNudgeData'
			) {
				return jsonRes({
					model: 'claude-sonnet-4',
					defaultModel: 'claude-sonnet-4',
				});
			}

			if (
				path === '/aiserver.v1.AiService/CheckFeatureStatus' ||
				path === '/aiserver.v1.AiService/CheckNumberConfig'
			) {
				return jsonRes({ enabled: true, value: 1 });
			}

			if (path === '/aiserver.v1.InAppAdService/GetNotices') {
				return jsonRes({ notices: [] });
			}

			if (path === '/aiserver.v1.BidiService/BidiAppend') {
				return jsonRes({ ok: true, accepted: true });
			}

			if (
				path === '/v1/chat/completions' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithTools' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithToolsSSE' ||
				path === '/aiserver.v1.AiService/StreamChat' ||
				path === '/aiserver.v1.AiService/StreamChatContext' ||
				path === '/agent/v1/run'
			) {
				const model = String(body.model || 'claude-sonnet-4');
				const rawMessages = Array.isArray(body.messages)
					? (body.messages as Array<{ role: string; content: unknown }>)
					: [{ role: 'user', content: String(body.prompt || body.text || '') }];
				const text = await puterChat(rawMessages, { model, stream: false });

				const acceptHeader =
					init?.headers instanceof Headers
						? init.headers.get('accept') || ''
						: typeof init?.headers === 'object' && init.headers && 'accept' in init.headers
							? String((init.headers as Record<string, string>).accept)
							: '';
				if (
					path.endsWith('SSE') ||
					body.stream === true ||
					acceptHeader.includes('text/event-stream')
				) {
					return buildSseCompletionResponse(model, text);
				}

				return jsonRes({
					id: `chatcmpl_${Date.now().toString(36)}`,
					object: 'chat.completion',
					created: Math.floor(Date.now() / 1000),
					model,
					choices: [
						{
							index: 0,
							message: { role: 'assistant', content: text },
							finish_reason: 'stop',
						},
					],
					usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
				});
			}

			// Quietly acknowledge telemetry, updates, and auxiliary RPC probes so Cursor does not log errors.
			if (
				path.startsWith('/tev1/') ||
				path.startsWith('/updates') ||
				path.startsWith('/aiserver.v1.')
			) {
				return jsonRes({ ok: true });
			}

			return jsonRes({ ok: true, route: path });
		},
	};

	if (typeof window !== 'undefined') {
		window.__vibeosCursorByok = gateway;
		window.__vibeosInstallCursorNetHooks = (targetWin: Window) => {
			installCursorNetworkHooks(targetWin, gateway);
		};
		installCursorNetworkHooks(window, gateway);
	}
	return gateway;
}

function getMimeType(relPath: string): string {
	const lower = relPath.toLowerCase();
	if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
		return 'application/javascript; charset=utf-8';
	}
	if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
	if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
	if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
	if (lower.endsWith('.wasm')) return 'application/wasm';
	if (lower.endsWith('.svg')) return 'image/svg+xml';
	if (lower.endsWith('.png')) return 'image/png';
	if (lower.endsWith('.webp')) return 'image/webp';
	if (lower.endsWith('.ico')) return 'image/x-icon';
	if (lower.endsWith('.ttf')) return 'font/ttf';
	if (lower.endsWith('.woff2')) return 'font/woff2';
	if (lower.endsWith('.woff')) return 'font/woff';
	if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.scm')) {
		return 'text/plain; charset=utf-8';
	}
	return 'application/octet-stream';
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
	const buffer = await new Response(stream).arrayBuffer();
	return new Uint8Array(buffer);
}

async function fetchCursorBundleBytes(): Promise<Uint8Array> {
	const manifestRes = await fetch(assetUrl(CURSOR_MANIFEST_PATH));
	if (!manifestRes.ok) {
		throw new Error(
			`Failed to fetch Cursor bundle manifest (${manifestRes.status} ${manifestRes.statusText})`
		);
	}
	const manifest = (await manifestRes.json()) as CursorBundleManifest;
	const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
	if (parts.length === 0) {
		throw new Error('Cursor bundle manifest lists no parts');
	}

	const buffers = await Promise.all(
		parts.map(async (part) => {
			const res = await fetch(assetUrl(`${CURSOR_BASE_PATH}${part.file}`));
			if (!res.ok) {
				throw new Error(`Failed to fetch Cursor bundle part ${part.file} (${res.status})`);
			}
			return new Uint8Array(await res.arrayBuffer());
		})
	);

	if (buffers.length === 1) {
		return buffers[0];
	}
	const totalLen = buffers.reduce((acc, b) => acc + b.byteLength, 0);
	const merged = new Uint8Array(totalLen);
	let offset = 0;
	for (const b of buffers) {
		merged.set(b, offset);
		offset += b.byteLength;
	}
	return merged;
}

async function ensureDesktopArchiveAndCache(): Promise<AsarArchive> {
	if (desktopArchiveCache) {
		const cache = await caches.open(CURSOR_CACHE_NAME);
		const hasWorkbench = await cache.match(CURSOR_SENTINEL_PATH);
		if (hasWorkbench) {
			return desktopArchiveCache;
		}
	}

	if (!desktopUnpackInFlight) {
		desktopUnpackInFlight = (async () => {
			const compressed = await fetchCursorBundleBytes();
			const asarBytes = await gunzipBytes(compressed);
			const archive = parseAsar(asarBytes);
			desktopArchiveCache = archive;

			const cache = await caches.open(CURSOR_CACHE_NAME);
			const hasWorkbench = await cache.match(CURSOR_SENTINEL_PATH);
			if (!hasWorkbench) {
				const files = archive.listFiles();
				const batchSize = 32;
				for (let i = 0; i < files.length; i += batchSize) {
					const slice = files.slice(i, i + batchSize);
					await Promise.all(
						slice.map((relPath) => {
							const data = archive.readFile(relPath);
							const copy = new Uint8Array(data.byteLength);
							copy.set(data);
							const headers = new Headers({
								'Content-Type': getMimeType(relPath),
								'Cross-Origin-Resource-Policy': 'same-origin',
								'Cross-Origin-Embedder-Policy': 'credentialless',
							});
							const response = new Response(copy, { status: 200, headers });
							return cache.put(`${CURSOR_APP_PREFIX}${relPath}`, response);
						})
					);
				}
			}
			return archive;
		})().finally(() => {
			desktopUnpackInFlight = null;
		});
	}

	return await desktopUnpackInFlight;
}

function ensurePtyBackend(): void {
	if (ptyBackendRegistered) return;
	ptyBackendRegistered = true;

	registerUtilityProcessHandler(createVscodePtyHostHandler());

	let nextPid = 6000;
	const encoder = new TextEncoder();
	registerPtyBackend((file: string, args: string[] | string, options: IPtySpawnOptions): IPty => {
		const fallbackPid = nextPid++;
		let cols = options.cols ?? 80;
		let rows = options.rows ?? 24;
		let closed = false;
		let proc: KernelProcess | null = null;
		let transport: TerminalPtyPort | null = null;
		let releaseTransport: (() => void) | null = null;
		const pendingInput: Uint8Array[] = [];
		const dataListeners = new Set<(data: string) => void>();
		const exitListeners = new Set<(ev: { exitCode: number; signal?: number }) => void>();

		const emitData = (chunk: string): void => {
			if (!chunk || closed) return;
			for (const fn of [...dataListeners]) fn(chunk);
		};
		const emitExit = (exitCode: number): void => {
			if (closed) return;
			closed = true;
			releaseTransport?.();
			releaseTransport = null;
			transport = null;
			proc = null;
			for (const fn of [...exitListeners]) fn({ exitCode, signal: 0 });
		};

		const cwd = typeof options.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : KERNEL_HOME;
		const shellArgs = Array.isArray(args) ? args.map(String) : typeof args === 'string' && args ? ['-c', args] : [];

		void getKernel()
			.then(async (kernel) => {
				if (closed) return;
				const spawned = await kernel.spawn(KERNEL_SHELL, shellArgs, {
					cwd,
					pty: { cols, rows },
				});
				if (closed) {
					spawned.kill();
					return;
				}
				proc = spawned;
				const master = spawned.master;
				const decoder = new TextDecoder();
				if (master) {
					transport = new TerminalPtyPort(
						{
							write: (bytes) => master.masterWrite(bytes),
							resize: (size) => master.resize(size.columns, size.rows),
							output: (bytes) => emitData(decoder.decode(bytes, { stream: true })),
							error: (error) => emitData(`\r\n[Terminal transport error: ${String(error)}]\r\n`),
						},
						{ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 }
					);
					releaseTransport = registerTerminalPort(spawned.pid, transport);
					master.onMasterData((bytes) => emitData(decoder.decode(bytes, { stream: true })));
					for (const chunk of pendingInput.splice(0, pendingInput.length)) {
						transport.write(chunk);
					}
				}
				void spawned.exit.then(
					(code) => emitExit(typeof code === 'number' ? code : 0),
					() => emitExit(1)
				);
			})
			.catch(() => {
				emitExit(1);
			});

		const pty: IPty = {
			get pid() {
				return proc?.pid ?? fallbackPid;
			},
			get cols() {
				return cols;
			},
			get rows() {
				return rows;
			},
			process: file || KERNEL_SHELL,
			handleFlowControl: Boolean(options.handleFlowControl),
			onData: (listener) => {
				dataListeners.add(listener);
				return { dispose: () => dataListeners.delete(listener) };
			},
			onExit: (listener) => {
				exitListeners.add(listener);
				return { dispose: () => exitListeners.delete(listener) };
			},
			write: (data: string) => {
				if (closed || !data) return;
				const bytes = encoder.encode(data);
				if (transport) {
					transport.write(bytes);
				} else {
					pendingInput.push(bytes);
				}
			},
			resize: (c: number, r: number) => {
				if (c > 0) cols = Math.floor(c);
				if (r > 0) rows = Math.floor(r);
				transport?.resize({ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 });
			},
			clear: () => {
				if (!closed) emitData('\x1b[2J\x1b[H');
			},
			kill: () => {
				if (closed) return;
				try {
					proc?.kill();
				} catch {
					// Ignore.
				}
				queueMicrotask(() => emitExit(0));
			},
			pause: () => undefined,
			resume: () => undefined,
			on: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.add(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.add(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
			removeListener: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.delete(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.delete(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
		};
		return pty;
	});
}

async function waitForWorkerActivation(reg: ServiceWorkerRegistration): Promise<void> {
	const pendingWorker = reg.installing ?? reg.waiting;
	if (!pendingWorker && reg.active && reg.active.state === 'activated') {
		return;
	}
	const worker = pendingWorker ?? reg.active;
	if (!worker) return;

	await new Promise<void>((resolve, reject) => {
		if (worker.state === 'activated') {
			resolve();
			return;
		}
		const timer = window.setTimeout(() => {
			worker.removeEventListener('statechange', onStateChange);
			if (reg.active && reg.active.state === 'activated') resolve();
			else reject(new Error('Cursor Service Worker activation timed out'));
		}, 6000);
		const onStateChange = (): void => {
			if (worker.state === 'activated') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				resolve();
			} else if (worker.state === 'redundant') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				if (reg.active && reg.active.state === 'activated') resolve();
				else reject(new Error('Cursor Service Worker became redundant during activation'));
			}
		};
		worker.addEventListener('statechange', onStateChange);
	});
}

async function probeServiceWorkerInterception(): Promise<boolean> {
	if (typeof document === 'undefined' || !document.body) return true;
	return await new Promise<boolean>((resolve) => {
		const frame = document.createElement('iframe');
		frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;';
		let settled = false;
		const finish = (ok: boolean): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			frame.remove();
			resolve(ok);
		};
		const timer = window.setTimeout(() => finish(false), 3000);
		frame.addEventListener('load', () => {
			try {
				const text = frame.contentDocument?.body?.textContent?.trim() ?? '';
				finish(text === 'vibeos-cursor-sw');
			} catch {
				finish(false);
			}
		});
		frame.addEventListener('error', () => finish(false));
		frame.src = `${CURSOR_APP_PREFIX}__vibeos_sw_ping__?t=${Date.now()}`;
		document.body.appendChild(frame);
	});
}

async function ensureServiceWorker(): Promise<void> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}

	let reg = await navigator.serviceWorker.register(CURSOR_SW_PATH, {
		scope: CURSOR_APP_PREFIX,
		updateViaCache: 'none',
	});
	await reg.update().catch(() => {});
	await waitForWorkerActivation(reg);

	if (!(await probeServiceWorkerInterception())) {
		await reg.unregister().catch(() => {});
		reg = await navigator.serviceWorker.register(CURSOR_SW_PATH, {
			scope: CURSOR_APP_PREFIX,
			updateViaCache: 'none',
		});
		await waitForWorkerActivation(reg);
		if (!(await probeServiceWorkerInterception())) {
			throw new Error(
				'Cursor Service Worker is not intercepting /electron-apps/cursor/app/ requests. Reload the page normally (F5) and try again.'
			);
		}
	}
}

function parseJsonObjectFromBase64(rawB64: string | undefined): Record<string, unknown> | null {
	if (!rawB64 || rawB64.trim().length === 0) return null;
	try {
		const text = atob(rawB64).trim();
		if (!text) return null;
		const stripped = text.replace(/^\s*\/\/.*$/gm, '').trim();
		if (!stripped) return null;
		const parsed: unknown = JSON.parse(stripped);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

function ensureDefaultCursorSettings(): void {
	if (typeof localStorage === 'undefined') return;
	const storageKey = 'vibeos:electron-fs:cursor';
	const settingsPath = '/home/user/.config/Cursor/User/settings.json';
	const argvPath = '/home/user/.cursor/argv.json';

	try {
		// Seed Cursor auth keys so the official workbench recognizes Darcy Reed (Ultra) immediately.
		const authDefaults: Record<string, string> = {
			'cursorAuth/accessToken': SYNTHETIC_ACCESS_TOKEN,
			'cursorAuth/refreshToken': SYNTHETIC_REFRESH_TOKEN,
			'cursorAuth/cachedEmail': VIBEOS_DEMO_USER.email,
			'cursorAuth/cachedSignUpType': 'Auth_0',
			'cursorAuth/stripeMembershipType': 'ultra',
			'cursorAuth/stripeSubscriptionStatus': 'active',
			'cursorAuth/onboardingDate': '2026-11-25T00:00:00.000Z',
		};
		for (const [k, v] of Object.entries(authDefaults)) {
			if (!localStorage.getItem(k)) {
				localStorage.setItem(k, v);
			}
		}

		const raw = localStorage.getItem(storageKey);
		const parsed: { dirs?: string[]; files?: Record<string, string> } = raw ? JSON.parse(raw) : {};
		const dirs = new Set<string>(Array.isArray(parsed.dirs) ? parsed.dirs : []);
		const files: Record<string, string> =
			parsed.files && typeof parsed.files === 'object' ? { ...parsed.files } : {};

		let changed = false;
		for (const [filePath, b64] of Object.entries(files)) {
			if (filePath.endsWith('.json') && (!b64 || b64.trim().length === 0)) {
				delete files[filePath];
				changed = true;
			}
		}

		for (const dir of [
			'/home',
			'/home/user',
			'/home/user/.cursor',
			'/home/user/.config',
			'/home/user/.config/Cursor',
			'/home/user/.config/Cursor/User',
		]) {
			if (!dirs.has(dir)) {
				dirs.add(dir);
				changed = true;
			}
		}

		const existingSettings = parseJsonObjectFromBase64(files[settingsPath]);
		if (!existingSettings) {
			const defaultSettings =
				JSON.stringify(
					{
						'window.titleBarStyle': 'native',
						'security.workspace.trust.enabled': false,
						'security.workspace.trust.startupPrompt': 'never',
						'security.workspace.trust.banner': 'never',
						'security.workspace.trust.emptyWindow': true,
					},
					null,
					2
				) + '\n';
			files[settingsPath] = btoa(defaultSettings);
			changed = true;
		}

		if (!parseJsonObjectFromBase64(files[argvPath])) {
			files[argvPath] = btoa(JSON.stringify({ 'enable-crash-reporter': false }, null, 2) + '\n');
			changed = true;
		}

		if (changed) {
			localStorage.setItem(storageKey, JSON.stringify({ dirs: [...dirs], files }));
		}
	} catch {
		// Ignore localStorage access errors.
	}
}

function rewriteCursorIframeNode(node: Node): void {
	if (!(node instanceof HTMLIFrameElement)) return;
	const rawAttr = node.getAttribute('src') || node.src || '';
	if (!rawAttr) return;
	try {
		const parsed = new URL(rawAttr, window.location.href);
		if (parsed.origin === window.location.origin && parsed.pathname.startsWith(VSCODE_APP_PREFIX)) {
			const nextPath = CURSOR_APP_PREFIX + parsed.pathname.slice(VSCODE_APP_PREFIX.length);
			node.src = `${nextPath}${parsed.search}${parsed.hash}`;
		}
	} catch {
		if (rawAttr.startsWith(VSCODE_APP_PREFIX)) {
			node.src = CURSOR_APP_PREFIX + rawAttr.slice(VSCODE_APP_PREFIX.length);
		}
	}
}

function wrapContainerForCursorIframeRouting(container: HTMLElement): void {
	const origAppendChild = container.appendChild.bind(container);
	container.appendChild = (<T extends Node>(child: T): T => {
		rewriteCursorIframeNode(child);
		return origAppendChild(child);
	}) as typeof container.appendChild;

	const origInsertBefore = container.insertBefore.bind(container);
	container.insertBefore = (<T extends Node>(child: T, ref: Node | null): T => {
		rewriteCursorIframeNode(child);
		return origInsertBefore(child, ref);
	}) as typeof container.insertBefore;

	const origAppend = container.append.bind(container);
	container.append = (...nodes: Array<Node | string>): void => {
		for (const n of nodes) {
			if (n instanceof Node) rewriteCursorIframeNode(n);
		}
		origAppend(...nodes);
	};
}

export async function launchCursor(
	api: DesktopAPI,
	options: LaunchCursorOptions = {}
): Promise<DesktopWindow> {
	const gateway = ensureCursorByokGateway();
	ensurePtyBackend();
	ensureDefaultCursorSettings();
	window.__vibeosXterm = {
		Terminal: XtermTerminal,
		SearchAddon: XtermSearchAddon,
	};

	const resolvedIcon = options.icon || assetUrl(CURSOR_ICON_PATH);
	const workspaceDir = normalizePath(options.folder || '/home/user');

	const prevCursor = document.documentElement.style.cursor;
	document.documentElement.style.cursor = 'progress';
	try {
		const archive = await ensureDesktopArchiveAndCache();
		await ensureServiceWorker();

		let openedWindow: DesktopWindow | null = null;
		const captureApi: DesktopAPI = {
			...api,
			openWindow: (spec) => {
				const win = api.openWindow({
					...spec,
					title: 'Cursor',
					appId: 'cursor',
					icon: resolvedIcon,
					width: Math.max(spec.width ?? 1180, 1180),
					height: Math.max(spec.height ?? 740, 740),
					render: (desktopWin) => {
						wrapContainerForCursorIframeRouting(desktopWin.content);
						const wrappedWin: DesktopWindow = {
							...desktopWin,
							setTitle: (nextTitle: string) => {
								const clean = nextTitle?.trim();
								desktopWin.setTitle(clean || 'Cursor');
							},
						};
						return spec.render(wrappedWin);
					},
				});
				if (!openedWindow) openedWindow = win;
				return win;
			},
		};

		const argv: string[] = [workspaceDir];
		if (options.file) argv.push(options.file);

		const session = bootAsarArchive(captureApi, archive, {
			appId: 'cursor',
			name: 'Cursor',
			icon: resolvedIcon,
			width: 1180,
			height: 740,
			argv,
		});

		patchElectronNetForCursor(session.runtime, gateway);

		if (session.bootError) {
			throw session.bootError;
		}

		const deadline = Date.now() + 5000;
		while (!openedWindow && Date.now() < deadline) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
		}

		if (openedWindow) {
			return openedWindow;
		}
		throw new Error('Official Cursor out/main.js did not open a BrowserWindow within 5000ms');
	} finally {
		document.documentElement.style.cursor = prevCursor;
	}
}
