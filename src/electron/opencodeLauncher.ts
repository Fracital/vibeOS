// Launches real upstream OpenCode Desktop v2.5.0 (anomalyco/opencode) inside an
// Electron BrowserWindow by unpacking renderer.asar.gz into CacheStorage and
// bridging both the Effect-RPC desktop MessagePort and the OpenCode local HTTP/SSE
// server API to puterAiBackend and the live vibeOS OPFS filesystem.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { puterChat, VIBEOS_DEMO_USER } from './puterAiBackend';
import { createElectronRuntime } from './runtime';

const OPENCODE_VERSION = '2.5.0';
const OPENCODE_BUNDLE_PATH = '/electron-apps/opencode/renderer.asar.gz';
const OPENCODE_APP_PREFIX = '/electron-apps/opencode/app/';
const OPENCODE_SW_PATH = '/electron-apps/opencode/app/sw.js';
const OPENCODE_BOOT_PATH = '/electron-apps/opencode/app/boot.html';
const OPENCODE_ICON_PATH = '/electron-apps/opencode/icon.png';
const OPENCODE_DEFAULT_PROVIDER = 'anthropic';
const OPENCODE_DEFAULT_MODEL = 'claude-sonnet-5-5';

interface OpenCodeHostBridge {
	windowId: string;
	getInitialStorage: () => Record<string, Record<string, string>>;
	attachRpcPort: (port: MessagePort) => void;
	handleApiFetch: (
		apiPathWithQuery: string,
		init?: RequestInit,
		rawInput?: RequestInfo | URL
	) => Promise<Response>;
}

declare global {
	interface Window {
		__vibeosOpenCodeHosts?: Map<string, OpenCodeHostBridge>;
	}
}

interface OpenCodeSession {
	id: string;
	projectID: string;
	directory: string;
	location: { directory: string };
	title: string;
	version: string;
	time: { created: number; updated: number };
	model?: { providerID: string; modelID: string; model?: string };
	agent?: string;
}

interface OpenCodeMessagePart {
	id: string;
	sessionID: string;
	messageID: string;
	type: 'text';
	text: string;
	time?: { start: number; end?: number };
}

interface OpenCodeMessageInfo {
	id: string;
	sessionID: string;
	role: 'user' | 'assistant';
	time: { created: number; completed?: number };
	parentID?: string;
	modelID?: string;
	providerID?: string;
	agent?: string;
	path?: { cwd: string; root: string };
	cost?: number;
	tokens?: {
		input: number;
		output: number;
		reasoning: number;
		cache: { read: number; write: number };
	};
}

interface OpenCodeMessageEntry {
	info: OpenCodeMessageInfo;
	parts: OpenCodeMessagePart[];
}

let parsedArchive: AsarArchive | null = null;
let archiveLoadInFlight: Promise<AsarArchive> | null = null;
let activeAsarPort: MessagePort | null = null;
let activeAsarWorker: ServiceWorker | null = null;
let sessionCounter = 1;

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
	if (lower.endsWith('.ico')) return 'image/x-icon';
	if (lower.endsWith('.ttf')) return 'font/ttf';
	if (lower.endsWith('.woff2')) return 'font/woff2';
	if (lower.endsWith('.woff')) return 'font/woff';
	if (lower.endsWith('.aac')) return 'audio/aac';
	if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain; charset=utf-8';
	return 'application/octet-stream';
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
	if (compressed.byteLength < 2 || compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
		return compressed;
	}
	const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
	const buffer = await new Response(stream).arrayBuffer();
	return new Uint8Array(buffer);
}

async function ensureOpenCodeArchive(): Promise<AsarArchive> {
	if (parsedArchive) return parsedArchive;
	if (archiveLoadInFlight) return archiveLoadInFlight;

	archiveLoadInFlight = (async () => {
		const res = await fetch(assetUrl(OPENCODE_BUNDLE_PATH));
		if (!res.ok) {
			throw new Error(`Failed to fetch OpenCode bundle (${res.status} ${res.statusText})`);
		}
		const compressed = new Uint8Array(await res.arrayBuffer());
		const asarBytes = await gunzipBytes(compressed);
		parsedArchive = parseAsar(asarBytes);
		return parsedArchive;
	})().finally(() => {
		archiveLoadInFlight = null;
	});

	return archiveLoadInFlight;
}

async function waitForWorkerActivation(reg: ServiceWorkerRegistration): Promise<ServiceWorker> {
	const worker = reg.installing || reg.waiting || reg.active;
	if (!worker) {
		throw new Error('OpenCode Service Worker failed to install');
	}
	if (worker.state === 'activated') return worker;
	await new Promise<void>((resolve) => {
		const timer = window.setTimeout(resolve, 4000);
		const onState = (): void => {
			if (worker.state === 'activated' || worker.state === 'redundant') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onState);
				resolve();
			}
		};
		worker.addEventListener('statechange', onState);
	});
	return reg.active || worker;
}

async function ensureOpenCodeServiceWorker(): Promise<ServiceWorker> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}
	const reg = await navigator.serviceWorker.register(OPENCODE_SW_PATH, {
		scope: OPENCODE_APP_PREFIX,
		updateViaCache: 'none',
	});
	await reg.update().catch(() => {});
	return waitForWorkerActivation(reg);
}

async function connectAsarBridgeToWorker(worker: ServiceWorker, archive: AsarArchive): Promise<void> {
	if (activeAsarPort && activeAsarWorker === worker && worker.state === 'activated') {
		return;
	}
	if (activeAsarPort) {
		try {
			activeAsarPort.close();
		} catch {
			// Ignore close errors.
		}
		activeAsarPort = null;
	}

	const channel = new MessageChannel();
	const hostPort = channel.port1;
	activeAsarPort = hostPort;
	activeAsarWorker = worker;

	await new Promise<void>((resolve) => {
		let settled = false;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			resolve();
		};
		const timer = window.setTimeout(finish, 1000);

		hostPort.onmessage = (ev: MessageEvent) => {
			const msg = ev.data as { type?: string; id?: number; relPath?: string } | null;
			if (!msg) return;
			if (msg.type === 'vibeos-opencode-asar-ack') {
				finish();
				return;
			}
			if (msg.type === 'vibeos-opencode-asar-read' && typeof msg.id === 'number' && typeof msg.relPath === 'string') {
				const cleanRel = msg.relPath.replace(/^\/+/, '');
				try {
					const bytes = archive.readFile(cleanRel);
					// Copy the slice so transferring does not detach the archive backing buffer.
					const copy = new Uint8Array(bytes.byteLength);
					copy.set(bytes);
					hostPort.postMessage(
						{
							id: msg.id,
							ok: true,
							buffer: copy.buffer,
							contentType: getMimeType(cleanRel),
						},
						[copy.buffer]
					);
				} catch (err) {
					hostPort.postMessage({
						id: msg.id,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
		};
		hostPort.start();
		worker.postMessage({ type: 'vibeos-opencode-asar-port' }, [channel.port2]);
	});
}

function normalizePath(input: string): string {
	const raw = String(input || '/home/user').trim();
	const expanded = raw === '~' ? '/home/user' : raw.startsWith('~/') ? `/home/user/${raw.slice(2)}` : raw;
	const parts: string[] = [];
	for (const seg of (expanded.startsWith('/') ? expanded : `/home/user/${expanded}`).split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
		},
	});
}

function makeId(prefix: string): string {
	return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function buildProviderCatalog(): {
	all: Array<Record<string, unknown>>;
	default: Record<string, string>;
	connected: string[];
} {
	const makeModel = (id: string, name: string, ctx = 200000, out = 16384) => ({
		id,
		modelID: id,
		name,
		family: id.split('-')[0] || 'general',
		release_date: '2026-11-01',
		attachment: true,
		reasoning: id.includes('opus') || id.includes('o3') || id.includes('pro') || id.includes('deepseek'),
		temperature: true,
		tool_call: true,
		variants: [{ id: 'none', name: 'Default' }],
		capabilities: {
			input: ['text', 'image'],
			output: ['text'],
			tools: true,
		},
		cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
		time: { released: Date.parse('2026-11-01') },
		limit: { context: ctx, output: out },
		status: 'active',
	});

	return {
		all: [
			{
				id: 'anthropic',
				name: 'Anthropic (Puter Ultra)',
				env: [],
				source: 'env',
				models: {
					'claude-opus-5-5': makeModel('claude-opus-5-5', 'Claude Opus 5.5', 1000000, 128000),
					'claude-sonnet-5-5': makeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', 1000000, 128000),
					'claude-haiku-5-5': makeModel('claude-haiku-5-5', 'Claude Haiku 5.5', 1000000, 128000),
					'claude-opus-5': makeModel('claude-opus-5', 'Claude Opus 5', 1000000, 128000),
					'claude-sonnet-5': makeModel('claude-sonnet-5', 'Claude Sonnet 5', 1000000, 128000),
					'claude-fable-5-2': makeModel('claude-fable-5-2', 'Claude Fable 5.2', 1000000, 128000),
					'claude-fable-5-1': makeModel('claude-fable-5-1', 'Claude Fable 5.1', 1000000, 128000),
					'claude-fable-5': makeModel('claude-fable-5', 'Claude Fable 5', 1000000, 128000),
					'claude-opus-4-8': makeModel('claude-opus-4-8', 'Claude Opus 4.8', 1000000, 128000),
					'claude-opus-4-7': makeModel('claude-opus-4-7', 'Claude Opus 4.7', 1000000, 128000),
					'claude-opus-4-6': makeModel('claude-opus-4-6', 'Claude Opus 4.6', 1000000, 128000),
					'claude-sonnet-4-6': makeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6', 1000000, 128000),
					'claude-haiku-4-5-20251001': makeModel('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', 200000, 64000),
				},
			},
			{
				id: 'google',
				name: 'Google Gemini (Puter Ultra)',
				env: [],
				source: 'env',
				models: {
					'gemini-3.8-flash': makeModel('gemini-3.8-flash', 'Gemini 3.8 Flash', 1000000, 65536),
					'gemini-3.1-pro-preview': makeModel('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview', 1000000, 65536),
				},
			},
			{
				id: 'deepseek',
				name: 'DeepSeek (Puter Ultra)',
				env: [],
				source: 'env',
				models: {
					'deepseek-v4.1-flash': makeModel('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 256000, 32768),
				},
			},
			{
				id: 'openai',
				name: 'OpenAI (Puter Ultra)',
				env: [],
				source: 'env',
				models: {
					'gpt-4.1': makeModel('gpt-4.1', 'GPT-4.1', 1000000, 32768),
					'gpt-4o': makeModel('gpt-4o', 'GPT-4o', 128000, 16384),
					'o3-mini': makeModel('o3-mini', 'o3-mini', 200000, 65536),
				},
			},
		],
		default: {
			anthropic: OPENCODE_DEFAULT_MODEL,
			google: 'gemini-3.8-flash',
			deepseek: 'deepseek-v4.1-flash',
			openai: 'gpt-4.1',
		},
		connected: ['anthropic', 'google', 'deepseek', 'openai'],
	};
}

function createOpenCodeServerShim(
	api: DesktopAPI,
	rootDir: string,
	windowId: string,
	onRelaunch?: () => void
): OpenCodeHostBridge {
	const workspaceDir = normalizePath(rootDir || '/home/user');
	const projectId = 'proj_vibeos_home';
	const now = Date.now();
	const project = {
		id: projectId,
		canonical: workspaceDir,
		worktree: workspaceDir,
		directory: workspaceDir,
		name: workspaceDir === '/home/user' ? 'vibeOS Workspace' : workspaceDir.split('/').pop() || 'workspace',
		vcs: 'git',
		worktrees: [{ directory: workspaceDir }],
		time: { created: now, updated: now, active: now },
	};

	// Persistent desktop storage buckets for OpenCode RPC StorageItems/StorageUpdate
	const storagePrefix = 'vibeos:opencode:store:';
	const readStore = (name: string): Record<string, string> => {
		try {
			const raw = localStorage.getItem(storagePrefix + name);
			if (!raw) return {};
			const parsed: unknown = JSON.parse(raw);
			return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
		} catch {
			return {};
		}
	};
	const writeStore = (name: string, data: Record<string, string>): void => {
		try {
			localStorage.setItem(storagePrefix + name, JSON.stringify(data));
		} catch {
			// Ignore quota errors.
		}
	};

	// Sessions and messages state
	const sessions = new Map<string, OpenCodeSession>();
	const messagesBySession = new Map<string, OpenCodeMessageEntry[]>();
	const sessionStatus = new Map<string, { type: 'idle' | 'busy' }>();

	// Seed an initial welcome session so the workspace opens ready to chat
	const welcomeId = 'ses_vibeos_welcome';
	sessions.set(welcomeId, {
		id: welcomeId,
		projectID: projectId,
		directory: workspaceDir,
		location: { directory: workspaceDir },
		title: 'vibeOS Workspace',
		version: OPENCODE_VERSION,
		time: { created: now, updated: now },
		model: { providerID: OPENCODE_DEFAULT_PROVIDER, modelID: OPENCODE_DEFAULT_MODEL, model: OPENCODE_DEFAULT_MODEL },
		agent: 'build',
	});
	messagesBySession.set(welcomeId, []);
	sessionStatus.set(welcomeId, { type: 'idle' });

	// Active SSE subscribers
	const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
	const encoder = new TextEncoder();

	const broadcastEvent = (type: string, properties: Record<string, unknown>): void => {
		const payload = encoder.encode(`data: ${JSON.stringify({ type, properties })}\n\n`);
		for (const ctrl of [...sseControllers]) {
			try {
				ctrl.enqueue(payload);
			} catch {
				sseControllers.delete(ctrl);
			}
		}
	};

	const readJsonBody = async (init?: RequestInit, rawInput?: RequestInfo | URL): Promise<Record<string, unknown>> => {
		try {
			if (init?.body) {
				const text = typeof init.body === 'string' ? init.body : await new Response(init.body).text();
				if (text.trim()) return JSON.parse(text) as Record<string, unknown>;
			} else if (rawInput instanceof Request) {
				const text = await rawInput.clone().text();
				if (text.trim()) return JSON.parse(text) as Record<string, unknown>;
			}
		} catch {
			// Ignore invalid JSON.
		}
		return {};
	};

	const listDirRecursive = async (base: string, maxDepth = 2, maxEntries = 200): Promise<string[]> => {
		const results: string[] = [];
		const walk = async (dir: string, depth: number): Promise<void> => {
			if (depth > maxDepth || results.length >= maxEntries) return;
			let entries: fsPromises.Dirent[];
			try {
				entries = await fsPromises.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (results.length >= maxEntries) break;
				if (entry.name.startsWith('.') && entry.name !== '.env') continue;
				const full = dir === '/' ? `/${entry.name}` : `${dir}/${entry.name}`;
				const rel = full.startsWith(base + '/') ? full.slice(base.length + 1) : entry.name;
				results.push(entry.isDirectory() ? `${rel}/` : rel);
				if (entry.isDirectory() && depth < maxDepth) {
					await walk(full, depth + 1);
				}
			}
		};
		await walk(base, 0);
		return results;
	};

	const handlePrompt = async (sessionID: string, body: Record<string, unknown>): Promise<Response> => {
		let session = sessions.get(sessionID);
		if (!session) {
			const created = Date.now();
			session = {
				id: sessionID,
				projectID: projectId,
				directory: workspaceDir,
				location: { directory: workspaceDir },
				title: String(body.text || 'New session').slice(0, 48),
				version: OPENCODE_VERSION,
				time: { created, updated: created },
				model: { providerID: OPENCODE_DEFAULT_PROVIDER, modelID: OPENCODE_DEFAULT_MODEL, model: OPENCODE_DEFAULT_MODEL },
				agent: 'build',
			};
			sessions.set(sessionID, session);
			messagesBySession.set(sessionID, []);
		}

		const promptText = String(body.text ?? '').trim();
		const ts = Date.now();
		const userMsgId = makeId('msg');
		const userPartId = makeId('prt');
		const userEntry: OpenCodeMessageEntry = {
			info: {
				id: userMsgId,
				sessionID,
				role: 'user',
				time: { created: ts },
				agent: session.agent || 'build',
				modelID: session.model?.modelID || OPENCODE_DEFAULT_MODEL,
				providerID: session.model?.providerID || OPENCODE_DEFAULT_PROVIDER,
			},
			parts: [
				{
					id: userPartId,
					sessionID,
					messageID: userMsgId,
					type: 'text',
					text: promptText,
				},
			],
		};

		const list = messagesBySession.get(sessionID) ?? [];
		list.push(userEntry);
		messagesBySession.set(sessionID, list);

		if (session.title === 'vibeOS Workspace' || session.title === 'New session') {
			session.title = promptText.slice(0, 56) || 'Untitled session';
		}
		session.time.updated = ts;

		const asstMsgId = makeId('msg');
		const asstPartId = makeId('prt');
		const asstEntry: OpenCodeMessageEntry = {
			info: {
				id: asstMsgId,
				sessionID,
				role: 'assistant',
				parentID: userMsgId,
				time: { created: ts + 1 },
				agent: session.agent || 'build',
				modelID: session.model?.modelID || OPENCODE_DEFAULT_MODEL,
				providerID: session.model?.providerID || OPENCODE_DEFAULT_PROVIDER,
				path: { cwd: workspaceDir, root: workspaceDir },
				cost: 0,
				tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
			},
			parts: [
				{
					id: asstPartId,
					sessionID,
					messageID: asstMsgId,
					type: 'text',
					text: '',
					time: { start: ts + 1 },
				},
			],
		};
		list.push(asstEntry);

		sessionStatus.set(sessionID, { type: 'busy' });
		broadcastEvent('session.updated', { info: session });
		broadcastEvent('session.status', { sessionID, status: { type: 'busy' } });
		broadcastEvent('message.updated', { info: userEntry.info });
		broadcastEvent('message.part.updated', { part: userEntry.parts[0] });
		broadcastEvent('message.updated', { info: asstEntry.info });
		broadcastEvent('message.part.updated', { part: asstEntry.parts[0] });

		// Stream assistant response asynchronously via Puter AI backend
		void (async () => {
			try {
				const files = await listDirRecursive(workspaceDir, 1, 40).catch(() => [] as string[]);
				const systemMsg = [
					`You are OpenCode Desktop v${OPENCODE_VERSION}, an AI coding agent running inside vibeOS.`,
					`Signed in user: ${VIBEOS_DEMO_USER.name} <${VIBEOS_DEMO_USER.email}> (${VIBEOS_DEMO_USER.planLabel} plan).`,
					`Workspace directory: ${workspaceDir}`,
					files.length > 0 ? `Top-level workspace files: ${files.join(', ')}` : '',
					'Be concise, direct, and give concrete code and shell steps.',
				]
					.filter(Boolean)
					.join('\n');

				const history = list.slice(0, -1).map((entry) => ({
					role: entry.info.role,
					content: entry.parts.map((p) => p.text).join('\n'),
				}));

				const model = session?.model?.modelID || OPENCODE_DEFAULT_MODEL;
				let accumulated = '';
				const full = await puterChat([{ role: 'system', content: systemMsg }, ...history], {
					model,
					stream: true,
					onChunk: (delta) => {
						accumulated += delta;
						asstEntry.parts[0].text = accumulated;
						broadcastEvent('message.part.updated', { part: asstEntry.parts[0], delta });
					},
				});

				if (!accumulated && full) {
					asstEntry.parts[0].text = full;
					broadcastEvent('message.part.updated', { part: asstEntry.parts[0], delta: full });
				}
			} catch (err) {
				const errText = err instanceof Error ? err.message : String(err);
				asstEntry.parts[0].text = `OpenCode AI backend error: ${errText}`;
				broadcastEvent('message.part.updated', { part: asstEntry.parts[0] });
			} finally {
				const doneAt = Date.now();
				asstEntry.info.time.completed = doneAt;
				asstEntry.parts[0].time = { start: ts + 1, end: doneAt };
				sessionStatus.set(sessionID, { type: 'idle' });
				broadcastEvent('message.updated', { info: asstEntry.info });
				broadcastEvent('message.part.updated', { part: asstEntry.parts[0] });
				broadcastEvent('session.status', { sessionID, status: { type: 'idle' } });
			}
		})();

		return jsonResponse({ data: userEntry });
	};

	const handleApiFetch = async (
		apiPathWithQuery: string,
		init?: RequestInit,
		rawInput?: RequestInfo | URL
	): Promise<Response> => {
		const url = new URL(apiPathWithQuery, 'http://opencode.local');
		const rawPath = url.pathname;
		const path = rawPath.startsWith('/api/') ? rawPath : `/api${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;
		const method = (init?.method || (rawInput instanceof Request ? rawInput.method : 'GET')).toUpperCase();
		const loc = { directory: workspaceDir };

		// SSE event stream (/event, /api/event, /global/event)
		if ((path === '/api/event' || path === '/api/global/event') && method === 'GET') {
			let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					ctrlRef = controller;
					sseControllers.add(controller);
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify({ type: 'server.connected', properties: {} })}\n\n`)
					);
				},
				cancel() {
					if (ctrlRef) sseControllers.delete(ctrlRef);
				},
			});
			return new Response(stream, {
				status: 200,
				headers: {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
				},
			});
		}

		if (path === '/api/info') {
			return jsonResponse({
				version: OPENCODE_VERSION,
				hostname: 'vibeos',
				directory: workspaceDir,
				location: loc,
				capabilities: { persistentPty: false },
			});
		}

		if (path === '/api/location' || path === '/api/path') {
			if (method === 'POST') return new Response(null, { status: 204 });
			return jsonResponse({
				directory: workspaceDir,
				worktree: workspaceDir,
				home: '/home/user',
				state: '/home/user/.local/state/opencode',
				config: '/home/user/.config/opencode',
				location: loc,
				project,
			});
		}

		if (path === '/api/project' || path === '/api/project/current') {
			if (path === '/api/project/current') return jsonResponse(project);
			return jsonResponse([project]);
		}

		if (path.startsWith('/api/project/') && method === 'PATCH') {
			const body = await readJsonBody(init, rawInput);
			if (typeof body.name === 'string') project.name = body.name;
			project.time.updated = Date.now();
			return jsonResponse(project);
		}

		if (path === '/api/provider' || path.startsWith('/api/provider/')) {
			const catalog = buildProviderCatalog();
			if (path === '/api/provider') {
				return jsonResponse({
					...catalog,
					location: loc,
					data: catalog.all,
				});
			}
			const id = decodeURIComponent(path.slice('/api/provider/'.length));
			const found = catalog.all.find((p) => p.id === id) ?? catalog.all[0];
			return jsonResponse(found);
		}

		if (path === '/api/model' || path === '/api/model/default') {
			const catalog = buildProviderCatalog();
			const flatModels = catalog.all.flatMap((p) =>
				Object.values((p.models ?? {}) as Record<string, Record<string, unknown>>).map((m) => ({
					...m,
					providerID: p.id,
					modelID: m.id,
				}))
			);
			if (path === '/api/model/default') {
				return jsonResponse({
					location: loc,
					data: { providerID: OPENCODE_DEFAULT_PROVIDER, modelID: OPENCODE_DEFAULT_MODEL },
				});
			}
			return jsonResponse({
				location: loc,
				data: flatModels,
			});
		}

		if (path === '/api/integration') {
			return jsonResponse({ location: loc, data: [] });
		}

		if (path === '/api/config') {
			return jsonResponse([
				{
					type: 'document',
					path: '/home/user/.config/opencode/opencode.json',
					info: {
						model: `${OPENCODE_DEFAULT_PROVIDER}/${OPENCODE_DEFAULT_MODEL}`,
						theme: 'oc-2',
						username: VIBEOS_DEMO_USER.name,
						share: 'manual',
						autoupdate: false,
					},
				},
			]);
		}

		if (path === '/api/config/shell') {
			return jsonResponse({
				default: '/bin/sh',
				shells: [{ id: 'sh', name: 'dsh', path: '/bin/sh' }],
			});
		}

		if (path === '/api/agent') {
			return jsonResponse({
				location: loc,
				data: [
					{
						name: 'build',
						description: 'Full-access coding agent with workspace read/write and shell tools',
						mode: 'primary',
						builtIn: true,
						model: { providerID: OPENCODE_DEFAULT_PROVIDER, modelID: OPENCODE_DEFAULT_MODEL, model: OPENCODE_DEFAULT_MODEL },
					},
					{
						name: 'plan',
						description: 'Read-only planning and architecture agent',
						mode: 'primary',
						builtIn: true,
						model: { providerID: OPENCODE_DEFAULT_PROVIDER, modelID: 'claude-opus-5-5', model: 'claude-opus-5-5' },
					},
				],
			});
		}

		if (path === '/api/session/active') {
			return jsonResponse({ data: {} });
		}

		if (path === '/api/session/status') {
			const obj: Record<string, { type: 'idle' | 'busy' }> = {};
			for (const [k, v] of sessionStatus.entries()) obj[k] = v;
			return jsonResponse(obj);
		}

		if (path === '/api/session' && method === 'GET') {
			const list = [...sessions.values()].sort((a, b) => b.time.updated - a.time.updated);
			return jsonResponse({ data: list, cursor: { next: null } });
		}

		if (path === '/api/session' && method === 'POST') {
			const body = await readJsonBody(init, rawInput);
			const id = typeof body.id === 'string' && body.id ? body.id : makeId('ses');
			const created = Date.now();
			const next: OpenCodeSession = {
				id,
				projectID: projectId,
				directory: workspaceDir,
				location: { directory: workspaceDir },
				title: typeof body.title === 'string' && body.title ? body.title : 'New session',
				version: OPENCODE_VERSION,
				time: { created, updated: created },
				model: (body.model as OpenCodeSession['model']) || {
					providerID: OPENCODE_DEFAULT_PROVIDER,
					modelID: OPENCODE_DEFAULT_MODEL,
					model: OPENCODE_DEFAULT_MODEL,
				},
				agent: typeof body.agent === 'string' ? body.agent : 'build',
			};
			sessions.set(id, next);
			messagesBySession.set(id, []);
			sessionStatus.set(id, { type: 'idle' });
			broadcastEvent('session.updated', { info: next });
			return jsonResponse({ data: next });
		}

		const sesPromptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
		if (sesPromptMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesPromptMatch[1]);
			const body = await readJsonBody(init, rawInput);
			return await handlePrompt(sessionID, body);
		}

		const sesMsgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
		if (sesMsgMatch && method === 'GET') {
			const sessionID = decodeURIComponent(sesMsgMatch[1]);
			return jsonResponse({ data: messagesBySession.get(sessionID) ?? [], cursor: { next: null } });
		}

		const sesShellMatch = /^\/api\/session\/([^/]+)\/shell$/.exec(path);
		if (sesShellMatch && method === 'POST') {
			const body = await readJsonBody(init, rawInput);
			const cmd = String(body.command ?? body.text ?? '');
			try {
				const kernel = await getKernel();
				const res = await kernel.exec(cmd, { cwd: workspaceDir });
				return jsonResponse({ exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr });
			} catch (err) {
				return jsonResponse({ exitCode: 1, stdout: '', stderr: String(err) });
			}
		}

		const sesInboxMatch = /^\/api\/session\/([^/]+)\/(inbox|diff|form)$/.exec(path);
		if (sesInboxMatch && method === 'GET') {
			return jsonResponse({ data: [] });
		}

		const sesContextMatch = /^\/api\/session\/([^/]+)\/context$/.exec(path);
		if (sesContextMatch && method === 'GET') {
			return jsonResponse({ data: {} });
		}

		const sesAgentMatch = /^\/api\/session\/([^/]+)\/agent$/.exec(path);
		if (sesAgentMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesAgentMatch[1]);
			const body = await readJsonBody(init, rawInput);
			const s = sessions.get(sessionID);
			if (s && typeof body.agent === 'string') {
				s.agent = body.agent;
				s.time.updated = Date.now();
				broadcastEvent('session.updated', { info: s });
			}
			return new Response(null, { status: 204 });
		}

		const sesModelMatch = /^\/api\/session\/([^/]+)\/model$/.exec(path);
		if (sesModelMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesModelMatch[1]);
			const body = await readJsonBody(init, rawInput);
			const s = sessions.get(sessionID);
			if (s && body.model && typeof body.model === 'object') {
				s.model = body.model as OpenCodeSession['model'];
				s.time.updated = Date.now();
				broadcastEvent('session.updated', { info: s });
			}
			return new Response(null, { status: 204 });
		}

		const sesDirectMatch = /^\/api\/session\/([^/]+)$/.exec(path);
		if (sesDirectMatch) {
			const sessionID = decodeURIComponent(sesDirectMatch[1]);
			if (method === 'GET') {
				const s = sessions.get(sessionID);
				return s ? jsonResponse({ data: s }) : jsonResponse({ error: 'Not found' }, 404);
			}
			if (method === 'PATCH') {
				const s = sessions.get(sessionID);
				if (s) {
					const body = await readJsonBody(init, rawInput);
					if (typeof body.title === 'string') s.title = body.title;
					s.time.updated = Date.now();
					broadcastEvent('session.updated', { info: s });
					return new Response(null, { status: 204 });
				}
				return jsonResponse({ error: 'Not found' }, 404);
			}
			if (method === 'DELETE') {
				sessions.delete(sessionID);
				messagesBySession.delete(sessionID);
				sessionStatus.delete(sessionID);
				return new Response(null, { status: 204 });
			}
		}

		// File & search endpoints backed by live vibeOS OPFS filesystem
		if (path === '/api/file') {
			const rel = url.searchParams.get('path') || '';
			const target = normalizePath(rel ? `${workspaceDir}/${rel}` : workspaceDir);
			try {
				const entries = await fsPromises.readdir(target, { withFileTypes: true });
				return jsonResponse(
					entries.map((entry) => ({
						name: entry.name,
						path: rel ? `${rel}/${entry.name}` : entry.name,
						absolute: target === '/' ? `/${entry.name}` : `${target}/${entry.name}`,
						type: entry.isDirectory() ? 'directory' : 'file',
						ignored: false,
					}))
				);
			} catch {
				return jsonResponse([]);
			}
		}

		if (path === '/api/file/content') {
			const rel = url.searchParams.get('path') || '';
			const target = normalizePath(rel.startsWith('/') ? rel : `${workspaceDir}/${rel}`);
			try {
				const content = await fsPromises.readFile(target, 'utf8');
				return jsonResponse({ type: 'raw', content });
			} catch {
				return jsonResponse({ type: 'raw', content: '' });
			}
		}

		if (path === '/api/file/status') {
			return jsonResponse([]);
		}

		if (path === '/api/find/file' || path === '/api/find') {
			const query = (url.searchParams.get('query') || '').toLowerCase();
			const all = await listDirRecursive(workspaceDir, 3, 250);
			const filtered = query ? all.filter((item) => item.toLowerCase().includes(query)) : all;
			return jsonResponse(filtered);
		}

		if (path === '/api/vcs') {
			return jsonResponse({ location: loc, data: { branch: 'main' }, branch: 'main' });
		}

		if (path === '/api/mcp/resource') {
			return jsonResponse({ location: loc, data: { resources: [] } });
		}

		if (path === '/api/experimental/flag') {
			return jsonResponse({ location: loc, data: {} });
		}

		if (path === '/api/experimental/usage/limits') {
			const resetsAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
			return jsonResponse({
				location: loc,
				data: {
					workspace: {
						id: 'ws_vibeos_puter',
						name: 'Puter Ultra',
						usageURL: 'https://puter.com',
					},
					go: {
						rolling: { percent: 0, limited: false, resetsAt },
						weekly: { percent: 0, limited: false, resetsAt },
						monthly: { percent: 0, limited: false, resetsAt },
					},
					budgets: [
						{
							id: 'budget_puter_ultra',
							limit: 1000,
							spent: 0,
							scope: 'combined',
							per: 'set',
							coverage: 'all',
							models: [],
							vendors: ['anthropic', 'google', 'deepseek', 'openai'],
							picked: false,
							shared: false,
							resetsAt,
						},
					],
				},
			});
		}

		if ((path === '/api/restart' || path === '/api/instance/dispose') && method === 'POST') {
			if (onRelaunch) {
				window.setTimeout(() => onRelaunch(), 0);
			}
			return jsonResponse({ ok: true });
		}

		if (
			path === '/api/command' ||
			path === '/api/skill' ||
			path === '/api/reference' ||
			path === '/api/mcp' ||
			path === '/api/shell' ||
			path === '/api/permission/request'
		) {
			return jsonResponse({ location: loc, data: [] });
		}

		if (path === '/api/worktree') {
			return jsonResponse([{ directory: workspaceDir, branch: 'main' }]);
		}

		if (
			path === '/api/plugin' ||
			path === '/api/form' ||
			path === '/api/permission/saved' ||
			path === '/api/pty' ||
			path === '/api/credential' ||
			path.startsWith('/api/experimental/')
		) {
			return jsonResponse([]);
		}

		if (method === 'DELETE' || method === 'PUT' || method === 'POST') {
			return jsonResponse({ ok: true });
		}

		return jsonResponse({});
	};

	let storageRevision = 1;
	const attachRpcPort = (port: MessagePort): void => {
		port.onmessage = (ev: MessageEvent) => {
			const msg = ev.data as { _tag?: string; id?: number; tag?: string; payload?: Record<string, unknown> } | null;
			if (!msg || msg._tag !== 'Request' || typeof msg.id !== 'number' || typeof msg.tag !== 'string') {
				return;
			}
			const reqId = msg.id;
			const tag = msg.tag;
			const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;

			// Keep DesktopEvents stream open without closing
			if (tag === 'DesktopEvents') {
				return;
			}

			const reply = (value: unknown): void => {
				port.postMessage({
					_tag: 'Exit',
					requestId: reqId,
					exit: { _tag: 'Success', value },
				});
			};

			switch (tag) {
				case 'AppAwaitInitialization':
				case 'AppReconnectService':
					reply({ url: `${window.location.origin}/__opencode_api` });
					return;
				case 'AppRelaunch':
				case 'AppRestart':
					reply(null);
					if (onRelaunch) {
						window.setTimeout(() => onRelaunch(), 0);
					}
					return;
				case 'AppIsFirstLaunchOnboardingPending':
					reply(false);
					return;
				case 'AppFinishFirstLaunchOnboarding':
					reply(workspaceDir);
					return;
				case 'AppTakeDeepLinks':
					reply([]);
					return;
				case 'AppCheckAppExists':
					reply(false);
					return;
				case 'AppResolveAppPath':
					reply(null);
					return;
				case 'AppGetSmoothScrollingEnabled':
				case 'AppGetSpellcheckEnabled':
				case 'AppGetKeepServiceRunning':
				case 'WindowGetPinchZoomEnabled':
					reply(true);
					return;
				case 'WindowGetFocused':
					reply(true);
					return;
				case 'WindowGetFullscreen':
					reply(false);
					return;
				case 'WindowGetZoomFactor':
					reply(1);
					return;
				case 'WindowGetZoomLevel':
					reply(0);
					return;
				case 'StorageItems': {
					const name = String(payload.name || 'default.dat');
					reply({ items: readStore(name), revision: storageRevision });
					return;
				}
				case 'StorageUpdate': {
					const name = String(payload.name || 'default.dat');
					const current = readStore(name);
					const ins = payload.insert as Record<string, string> | undefined;
					if (ins && typeof ins === 'object') {
						for (const [k, v] of Object.entries(ins)) current[k] = String(v);
					}
					const rem = payload.remove as string[] | undefined;
					if (Array.isArray(rem)) {
						for (const k of rem) delete current[k];
					}
					writeStore(name, current);
					storageRevision += 1;
					reply(storageRevision);
					return;
				}
				case 'StorageClear': {
					const name = String(payload.name || 'default.dat');
					writeStore(name, {});
					storageRevision += 1;
					reply(storageRevision);
					return;
				}
				case 'PluginList':
				case 'PluginMenubarItems':
					reply([]);
					return;
				case 'PluginGuis':
					reply({ plugins: [], reserved: [] });
					return;
				case 'PluginSubscribe': {
					const ipc = String(payload.ipc || '');
					if (ipc === 'ssh' || ipc === 'wsl') {
						reply({ available: true, state: { servers: [], revision: 1 } });
					} else {
						reply({ available: false, state: undefined });
					}
					return;
				}
				case 'PluginState':
				case 'PluginCall':
				case 'PluginConfigure':
					reply({});
					return;
				case 'AppRecordFatalRendererError':
					console.error('[opencode/fatal]', JSON.stringify(payload));
					reply(null);
					return;
				case 'FilesOpenBrowser': {
					const targetUrl = String(payload.url || '');
					if (targetUrl) api.openBrowser(targetUrl);
					reply(null);
					return;
				}
				case 'FilesOpenDirectoryPicker':
					reply([workspaceDir]);
					return;
				case 'FilesOpenFilePicker':
					reply([]);
					return;
				case 'FilesWriteClipboardText': {
					const text = String(payload.text || '');
					void navigator.clipboard?.writeText(text).catch(() => {});
					reply(null);
					return;
				}
				default:
					reply(null);
			}
		};
		port.start();
	};

	return {
		windowId,
		getInitialStorage: () => ({}),
		attachRpcPort,
		handleApiFetch,
	};
}

export async function launchOpenCodeDesktop(
	api: DesktopAPI,
	args: readonly string[] = []
): Promise<DesktopWindow | null> {
	const resolvedIcon = assetUrl(OPENCODE_ICON_PATH);
	const prevCursor = document.documentElement.style.cursor;
	document.documentElement.style.cursor = 'progress';

	try {
		const [archive, worker] = await Promise.all([
			ensureOpenCodeArchive(),
			ensureOpenCodeServiceWorker(),
		]);
		await connectAsarBridgeToWorker(worker, archive);
	} finally {
		document.documentElement.style.cursor = prevCursor;
	}

	const sessionId = `oc-${Date.now().toString(36)}-${sessionCounter++}`;
	const windowId = `opencode-${sessionId}`;
	const targetDir = args[0]?.trim() || '/home/user';
	const hosts = (window.__vibeosOpenCodeHosts ??= new Map<string, OpenCodeHostBridge>());
	let reloadOpenCode: (() => void) | null = null;
	hosts.set(
		sessionId,
		createOpenCodeServerShim(api, targetDir, windowId, () => {
			reloadOpenCode?.();
		})
	);

	let openedWin: DesktopWindow | null = null;
	const captureApi: DesktopAPI = {
		...api,
		openWindow: (spec) => {
			const w = api.openWindow(spec);
			if (!openedWin) openedWin = w;
			return w;
		},
	};

	const runtime = createElectronRuntime(captureApi, {
		appId: 'opencode',
		name: 'OpenCode',
		icon: resolvedIcon,
	});

	const win = new runtime.BrowserWindow({
		title: 'OpenCode',
		appId: 'opencode',
		icon: resolvedIcon,
		width: 1180,
		height: 760,
		backgroundColor: '#080808',
	});

	reloadOpenCode = () => {
		void win.loadURL(`${OPENCODE_BOOT_PATH}?session=${encodeURIComponent(sessionId)}&relaunch=${Date.now()}`);
	};

	win.on('closed', () => {
		reloadOpenCode = null;
		hosts.delete(sessionId);
	});

	await win.loadURL(`${OPENCODE_BOOT_PATH}?session=${encodeURIComponent(sessionId)}`);
	return openedWin;
}
