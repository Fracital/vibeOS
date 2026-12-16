// Launches real upstream OpenCode Desktop v2.5.0 (anomalyco/opencode) inside an
// Electron BrowserWindow by unpacking renderer.asar.gz into CacheStorage and
// bridging both the Effect-RPC desktop MessagePort and the OpenCode local HTTP/SSE
// server API to puterAiBackend and the live vibeOS OPFS filesystem.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import {
	formatPuterError,
	getCachedPuterModels,
	listPuterModels,
	PUTER_CURATED_MODELS,
	PUTER_DEFAULT_MODEL,
	puterChat,
	resolvePuterModel,
	VIBEOS_DEMO_USER,
	type PuterModelInfo,
} from './puterAiBackend';
import { createElectronRuntime } from './runtime';

const OPENCODE_VERSION = '2.5.0';
const OPENCODE_BUNDLE_PATH = '/electron-apps/opencode/renderer.asar.gz';
const OPENCODE_APP_PREFIX = '/electron-apps/opencode/app/';
const OPENCODE_SW_PATH = '/electron-apps/opencode/app/sw.js';
const OPENCODE_BOOT_PATH = '/electron-apps/opencode/app/boot.html';
const OPENCODE_ICON_PATH = '/electron-apps/opencode/icon.png';
const OPENCODE_DEFAULT_PROVIDER = 'anthropic';
const OPENCODE_DEFAULT_MODEL = PUTER_DEFAULT_MODEL;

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

interface OpenCodeSessionModel {
	id: string;
	providerID: string;
	modelID: string;
	model?: string;
	variant?: string;
}

interface OpenCodeSession {
	id: string;
	projectID: string;
	directory: string;
	location: { directory: string };
	title: string;
	version: string;
	time: { created: number; updated: number };
	model?: OpenCodeSessionModel;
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

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
	anthropic: 'Anthropic (Puter Ultra)',
	google: 'Google Gemini (Puter Ultra)',
	openai: 'OpenAI (Puter Ultra)',
	deepseek: 'DeepSeek (Puter Ultra)',
};

function inferProviderForModelId(modelId: string): string {
	const lower = modelId.toLowerCase();
	if (lower.startsWith('claude')) return 'anthropic';
	if (lower.startsWith('gemini')) return 'google';
	if (/^(gpt-|o1|o3|o4)/i.test(lower)) return 'openai';
	if (lower.startsWith('deepseek')) return 'deepseek';
	const found = getCachedPuterModels().find((m) => m.id.toLowerCase() === lower);
	return found?.provider || OPENCODE_DEFAULT_PROVIDER;
}

function normalizeSessionModel(raw: unknown): OpenCodeSessionModel {
	if (raw && typeof raw === 'object') {
		const rec = raw as Record<string, unknown>;
		const modelID = String(rec.id || rec.modelID || rec.model || OPENCODE_DEFAULT_MODEL).trim() || OPENCODE_DEFAULT_MODEL;
		const providerID =
			typeof rec.providerID === 'string' && rec.providerID.trim()
				? rec.providerID.trim()
				: inferProviderForModelId(modelID);
		const variant = typeof rec.variant === 'string' && rec.variant.trim() ? rec.variant.trim() : undefined;
		return {
			id: modelID,
			providerID,
			modelID,
			model: modelID,
			...(variant ? { variant } : {}),
		};
	}
	return {
		id: OPENCODE_DEFAULT_MODEL,
		providerID: OPENCODE_DEFAULT_PROVIDER,
		modelID: OPENCODE_DEFAULT_MODEL,
		model: OPENCODE_DEFAULT_MODEL,
	};
}

function buildProviderCatalog(models: ReadonlyArray<PuterModelInfo> = getCachedPuterModels()): {
	all: Array<Record<string, unknown>>;
	default: Record<string, string>;
	connected: string[];
} {
	const makeModel = (m: PuterModelInfo, providerID: string) => ({
		id: m.id,
		modelID: m.id,
		providerID,
		name: m.name,
		family: m.family || m.id.split('-')[0] || 'general',
		release_date: '2026-11-01',
		attachment: true,
		reasoning:
			m.id.includes('opus') ||
			m.id.includes('o3') ||
			m.id.includes('o4') ||
			m.id.includes('pro') ||
			m.id.includes('deepseek') ||
			m.id.includes('reasoner'),
		temperature: true,
		tool_call: m.toolCalling !== false,
		variants: [{ id: 'none', name: 'Default' }],
		capabilities: {
			input: m.vision === false ? ['text'] : ['text', 'image'],
			output: ['text'],
			tools: m.toolCalling !== false,
		},
		cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
		time: { released: Date.parse('2026-11-01') },
		limit: {
			context: m.maxInputTokens || 200000,
			output: m.maxOutputTokens || 32768,
		},
		status: 'active',
	});

	const providerOrder = ['anthropic', 'google', 'openai', 'deepseek'];
	const grouped = new Map<string, Record<string, Record<string, unknown>>>();
	const defaults: Record<string, string> = {};

	const sourceModels = models.length > 0 ? models : PUTER_CURATED_MODELS;
	for (const m of sourceModels) {
		const providerID = (m.provider || inferProviderForModelId(m.id) || 'puter').toLowerCase();
		let bucket = grouped.get(providerID);
		if (!bucket) {
			bucket = {};
			grouped.set(providerID, bucket);
		}
		if (!bucket[m.id]) {
			bucket[m.id] = makeModel(m, providerID);
			if (!defaults[providerID]) {
				defaults[providerID] = m.id;
			}
		}
	}

	if (grouped.has('anthropic') && grouped.get('anthropic')![OPENCODE_DEFAULT_MODEL]) {
		defaults.anthropic = OPENCODE_DEFAULT_MODEL;
	}

	const sortedProviderIds = [...grouped.keys()].sort((a, b) => {
		const ia = providerOrder.indexOf(a);
		const ib = providerOrder.indexOf(b);
		if (ia !== -1 && ib !== -1) return ia - ib;
		if (ia !== -1) return -1;
		if (ib !== -1) return 1;
		return a.localeCompare(b);
	});

	const all = sortedProviderIds.map((id) => ({
		id,
		name: PROVIDER_DISPLAY_NAMES[id] || `${id.charAt(0).toUpperCase()}${id.slice(1)} (Puter Ultra)`,
		env: [],
		source: 'env',
		models: grouped.get(id)!,
	}));

	return {
		all,
		default: defaults,
		connected: sortedProviderIds,
	};
}

export function createOpenCodeServerShim(
	api: DesktopAPI,
	rootDir: string,
	windowId: string,
	onRelaunch?: () => void
): OpenCodeHostBridge {
	let workspaceDir = normalizePath(rootDir || '/home/user');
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
	const readJsonBucket = <T>(key: string): T | null => {
		try {
			if (typeof localStorage === 'undefined') return null;
			const raw = localStorage.getItem(storagePrefix + key);
			if (!raw) return null;
			return JSON.parse(raw) as T;
		} catch {
			return null;
		}
	};
	const writeJsonBucket = (key: string, value: unknown): void => {
		try {
			if (typeof localStorage === 'undefined') return;
			localStorage.setItem(storagePrefix + key, JSON.stringify(value));
		} catch {
			// Ignore quota errors.
		}
	};

	const now = Date.now();
	interface OpenCodeProjectRecord {
		id: string;
		canonical: string;
		worktree: string;
		directory: string;
		name: string;
		vcs: string;
		worktrees: Array<{ directory: string }>;
		time: { created: number; updated: number; active: number };
	}

	const defaultProjectName = (dir: string): string => {
		const base = dir.split('/').filter(Boolean).pop();
		return base || 'home';
	};

	const projectId = 'proj_home';
	const projects = new Map<string, OpenCodeProjectRecord>();
	const savedProjects = readJsonBucket<OpenCodeProjectRecord[]>('projects_v1');
	if (Array.isArray(savedProjects)) {
		for (const p of savedProjects) {
			if (p && typeof p.id === 'string' && p.name !== 'vibeOS Workspace') {
				projects.set(p.id, p);
			}
		}
	}
	if (!projects.has(projectId)) {
		projects.set(projectId, {
			id: projectId,
			canonical: workspaceDir,
			worktree: workspaceDir,
			directory: workspaceDir,
			name: defaultProjectName(workspaceDir),
			vcs: 'git',
			worktrees: [{ directory: workspaceDir }],
			time: { created: now, updated: now, active: now },
		});
	}
	let activeProjectId = projectId;
	const getActiveProject = (): OpenCodeProjectRecord =>
		projects.get(activeProjectId) ?? projects.values().next().value!;
	const persistProjects = (): void => {
		writeJsonBucket('projects_v1', Array.from(projects.values()));
	};

	// Persisted OpenCode config (opencode.json)
	const configInfo: Record<string, unknown> = {
		model: `${OPENCODE_DEFAULT_PROVIDER}/${OPENCODE_DEFAULT_MODEL}`,
		theme: 'oc-2',
		username: VIBEOS_DEMO_USER.name,
		share: 'manual',
		autoupdate: false,
		...(readJsonBucket<Record<string, unknown>>('config_v1') ?? {}),
	};
	const persistConfig = (): void => {
		writeJsonBucket('config_v1', configInfo);
	};

	// Sessions and messages state
	const sessions = new Map<string, OpenCodeSession>();
	const messagesBySession = new Map<string, OpenCodeMessageEntry[]>();
	const sessionStatus = new Map<string, { type: 'idle' | 'busy' }>();

	// Warm the live Puter model catalog in the background so /api/provider and /api/model include all live models.
	void listPuterModels().catch(() => {});

	const savedSessions = readJsonBucket<OpenCodeSession[]>('sessions_v1');
	if (Array.isArray(savedSessions) && savedSessions.length > 0) {
		for (const s of savedSessions) {
			if (s && typeof s.id === 'string') {
				const cleaned = s.title === 'vibeOS Workspace' ? { ...s, title: 'New session' } : s;
				sessions.set(cleaned.id, cleaned);
				messagesBySession.set(cleaned.id, []);
				sessionStatus.set(cleaned.id, { type: 'idle' });
			}
		}
	}
	if (sessions.size === 0) {
		const welcomeId = 'ses_welcome';
		sessions.set(welcomeId, {
			id: welcomeId,
			projectID: activeProjectId,
			directory: workspaceDir,
			location: { directory: workspaceDir },
			title: 'New session',
			version: OPENCODE_VERSION,
			time: { created: now, updated: now },
			model: normalizeSessionModel({ providerID: OPENCODE_DEFAULT_PROVIDER, id: OPENCODE_DEFAULT_MODEL }),
			agent: 'build',
		});
		messagesBySession.set(welcomeId, []);
		sessionStatus.set(welcomeId, { type: 'idle' });
	}
	const persistSessions = (): void => {
		writeJsonBucket('sessions_v1', Array.from(sessions.values()));
	};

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
			} else if (
				rawInput &&
				typeof rawInput === 'object' &&
				'clone' in rawInput &&
				typeof (rawInput as Request).clone === 'function'
			) {
				const text = await (rawInput as Request).clone().text();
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

	const handlePrompt = async (
		sessionID: string,
		body: Record<string, unknown>,
		returnStatus: 200 | 204 = 200
	): Promise<Response> => {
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
				model: normalizeSessionModel({ providerID: OPENCODE_DEFAULT_PROVIDER, id: OPENCODE_DEFAULT_MODEL }),
				agent: 'build',
			};
			sessions.set(sessionID, session);
			messagesBySession.set(sessionID, []);
		}

		// Sync model/agent from prompt metadata if provided.
		const metadata = body.metadata && typeof body.metadata === 'object' ? (body.metadata as Record<string, unknown>) : null;
		if (metadata?.model && typeof metadata.model === 'object') {
			session.model = normalizeSessionModel(metadata.model);
		}
		if (typeof metadata?.agent === 'string' && metadata.agent.trim()) {
			session.agent = metadata.agent.trim();
		}

		const activeModelId = session.model?.id || session.model?.modelID || OPENCODE_DEFAULT_MODEL;
		const activeProviderId = session.model?.providerID || inferProviderForModelId(activeModelId);

		const promptText = String(body.text ?? '').trim();
		const ts = Date.now();
		const userMsgId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : makeId('msg');
		const userPartId = makeId('prt');
		const userEntry: OpenCodeMessageEntry = {
			info: {
				id: userMsgId,
				sessionID,
				role: 'user',
				time: { created: ts },
				agent: session.agent || 'build',
				modelID: activeModelId,
				providerID: activeProviderId,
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

		if (session.title === 'New session' || session.title === 'Untitled session') {
			session.title = promptText.slice(0, 56) || 'Untitled session';
		}
		session.time.updated = ts;
		persistSessions();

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
				modelID: activeModelId,
				providerID: activeProviderId,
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
		broadcastEvent('session.updated', { sessionID, info: session });
		broadcastEvent('session.status', { sessionID, status: { type: 'busy' } });
		broadcastEvent('message.updated', { sessionID, info: userEntry.info });
		broadcastEvent('message.part.updated', { sessionID, part: userEntry.parts[0], time: ts });
		broadcastEvent('message.updated', { sessionID, info: asstEntry.info });
		broadcastEvent('message.part.updated', { sessionID, part: asstEntry.parts[0], time: ts + 1 });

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

				const model = resolvePuterModel(activeModelId);
				let accumulated = '';
				const full = await puterChat([{ role: 'system', content: systemMsg }, ...history], {
					model,
					stream: true,
					onChunk: (delta) => {
						accumulated += delta;
						asstEntry.parts[0].text = accumulated;
						broadcastEvent('message.part.updated', {
							sessionID,
							part: asstEntry.parts[0],
							delta,
							time: Date.now(),
						});
					},
				});

				if (!accumulated && full) {
					asstEntry.parts[0].text = full;
					broadcastEvent('message.part.updated', {
						sessionID,
						part: asstEntry.parts[0],
						delta: full,
						time: Date.now(),
					});
				}
			} catch (err) {
				const errText = formatPuterError(err);
				asstEntry.parts[0].text = `OpenCode AI backend error: ${errText}`;
				broadcastEvent('message.part.updated', {
					sessionID,
					part: asstEntry.parts[0],
					time: Date.now(),
				});
			} finally {
				const doneAt = Date.now();
				asstEntry.info.time.completed = doneAt;
				asstEntry.parts[0].time = { start: ts + 1, end: doneAt };
				sessionStatus.set(sessionID, { type: 'idle' });
				broadcastEvent('message.updated', { sessionID, info: asstEntry.info });
				broadcastEvent('message.part.updated', { sessionID, part: asstEntry.parts[0], time: doneAt });
				broadcastEvent('session.status', { sessionID, status: { type: 'idle' } });
			}
		})();

		if (returnStatus === 204) {
			return new Response(null, { status: 204 });
		}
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
		const rawMethod =
			init?.method ||
			(rawInput &&
			typeof rawInput === 'object' &&
			'method' in rawInput &&
			typeof (rawInput as { method?: unknown }).method === 'string'
				? (rawInput as { method: string }).method
				: 'GET');
		const method = rawMethod.toUpperCase();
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
				hostname: 'localhost',
				directory: workspaceDir,
				location: loc,
				capabilities: { persistentPty: false },
			});
		}

		if (path === '/api/location' || path === '/api/location/reload' || path === '/api/path') {
			if (method === 'POST') return new Response(null, { status: 204 });
			return jsonResponse({
				directory: workspaceDir,
				worktree: workspaceDir,
				home: '/home/user',
				state: '/home/user/.local/state/opencode',
				config: '/home/user/.config/opencode',
				location: loc,
				project: getActiveProject(),
			});
		}

		if (path === '/api/project' || path === '/api/project/current') {
			if (path === '/api/project/current') {
				if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
					const body = await readJsonBody(init, rawInput);
					if (typeof body.id === 'string' && projects.has(body.id)) {
						activeProjectId = body.id;
						workspaceDir = getActiveProject().directory;
					} else if (typeof body.directory === 'string' && body.directory.trim()) {
						const dir = normalizePath(body.directory.trim());
						const found = Array.from(projects.values()).find((p) => p.directory === dir);
						if (found) {
							activeProjectId = found.id;
							workspaceDir = found.directory;
						}
					}
					getActiveProject().time.active = Date.now();
					persistProjects();
				}
				return jsonResponse(getActiveProject());
			}
			if (method === 'POST') {
				const body = await readJsonBody(init, rawInput);
				const dir = normalizePath(
					typeof body.directory === 'string' && body.directory.trim()
						? body.directory.trim()
						: typeof body.worktree === 'string' && body.worktree.trim()
							? body.worktree.trim()
							: workspaceDir
				);
				const ts = Date.now();
				const newProj: OpenCodeProjectRecord = {
					id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : makeId('proj'),
					canonical: dir,
					worktree: dir,
					directory: dir,
					name:
						typeof body.name === 'string' && body.name.trim()
							? body.name.trim()
							: defaultProjectName(dir),
					vcs: 'git',
					worktrees: [{ directory: dir }],
					time: { created: ts, updated: ts, active: ts },
				};
				projects.set(newProj.id, newProj);
				activeProjectId = newProj.id;
				workspaceDir = newProj.directory;
				persistProjects();
				broadcastEvent('project.updated', { project: newProj });
				return jsonResponse(newProj, 201);
			}
			return jsonResponse(Array.from(projects.values()));
		}

		if (path.startsWith('/api/project/')) {
			const targetId = decodeURIComponent(path.slice('/api/project/'.length));
			if (method === 'DELETE') {
				if (projects.size > 1) {
					projects.delete(targetId);
					if (activeProjectId === targetId) {
						activeProjectId = projects.keys().next().value!;
						workspaceDir = getActiveProject().directory;
					}
					persistProjects();
				}
				return new Response(null, { status: 204 });
			}
			const proj = projects.get(targetId) ?? getActiveProject();
			if (method === 'PATCH' || method === 'PUT') {
				const body = await readJsonBody(init, rawInput);
				if (typeof body.name === 'string' && body.name.trim()) proj.name = body.name.trim();
				if (typeof body.directory === 'string' && body.directory.trim()) {
					const dir = normalizePath(body.directory.trim());
					proj.directory = dir;
					proj.canonical = dir;
					proj.worktree = dir;
					proj.worktrees = [{ directory: dir }];
					if (proj.id === activeProjectId) workspaceDir = dir;
				}
				proj.time.updated = Date.now();
				persistProjects();
				broadcastEvent('project.updated', { project: proj });
			}
			return jsonResponse(proj);
		}

		if (path === '/api/provider' || path.startsWith('/api/provider/')) {
			const catalog = buildProviderCatalog(getCachedPuterModels());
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
			const catalog = buildProviderCatalog(getCachedPuterModels());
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
					data: {
						id: OPENCODE_DEFAULT_MODEL,
						providerID: OPENCODE_DEFAULT_PROVIDER,
						modelID: OPENCODE_DEFAULT_MODEL,
					},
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

		if (path === '/api/config' || path === '/api/experimental/config') {
			if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
				const body = await readJsonBody(init, rawInput);
				const patch =
					body.info && typeof body.info === 'object'
						? (body.info as Record<string, unknown>)
						: body;
				Object.assign(configInfo, patch);
				persistConfig();
				broadcastEvent('config.updated', { info: { ...configInfo } });
			}
			return jsonResponse([
				{
					type: 'document',
					path: '/home/user/.config/opencode/opencode.json',
					info: { ...configInfo },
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
				model: normalizeSessionModel(body.model),
				agent: typeof body.agent === 'string' ? body.agent : 'build',
			};
			sessions.set(id, next);
			messagesBySession.set(id, []);
			sessionStatus.set(id, { type: 'idle' });
			persistSessions();
			broadcastEvent('session.updated', { sessionID: id, info: next });
			return jsonResponse({ data: next });
		}

		const sesPromptAsyncMatch = /^\/api\/session\/([^/]+)\/prompt_async$/.exec(path);
		if (sesPromptAsyncMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesPromptAsyncMatch[1]);
			const body = await readJsonBody(init, rawInput);
			return await handlePrompt(sessionID, body, 204);
		}

		const sesPromptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
		if (sesPromptMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesPromptMatch[1]);
			const body = await readJsonBody(init, rawInput);
			return await handlePrompt(sessionID, body, 200);
		}

		const sesCommandMatch = /^\/api\/session\/([^/]+)\/command$/.exec(path);
		if (sesCommandMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesCommandMatch[1]);
			const body = await readJsonBody(init, rawInput);
			const cmdText = String(body.text ?? body.name ?? '').trim();
			if (cmdText) {
				return await handlePrompt(sessionID, { ...body, text: cmdText }, 204);
			}
			return new Response(null, { status: 204 });
		}

		const sesMsgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
		if (sesMsgMatch && method === 'GET') {
			const sessionID = decodeURIComponent(sesMsgMatch[1]);
			return jsonResponse({ data: messagesBySession.get(sessionID) ?? [], cursor: { next: null } });
		}

		const sesShellMatch = /^\/api\/session\/([^/]+)\/shell$/.exec(path);
		if (sesShellMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesShellMatch[1]);
			const body = await readJsonBody(init, rawInput);
			const cmd = String(body.command ?? body.text ?? '').trim();
			if (cmd) {
				void (async () => {
					try {
						const hostBridge = (
							window as unknown as {
								__vibeosIdeHostBridge?: {
									execCommand?: (
										command: string,
										cwd?: string
									) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
								};
							}
						).__vibeosIdeHostBridge;
						const res = hostBridge?.execCommand
							? await hostBridge.execCommand(cmd, workspaceDir)
							: await (await getKernel()).exec(cmd, { cwd: workspaceDir });
						const output = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
						const ts = Date.now();
						const msgId = makeId('msg');
						const partId = makeId('prt');
						const entry: OpenCodeMessageEntry = {
							info: {
								id: msgId,
								sessionID,
								role: 'assistant',
								time: { created: ts, completed: ts },
								path: { cwd: workspaceDir, root: workspaceDir },
							},
							parts: [
								{
									id: partId,
									sessionID,
									messageID: msgId,
									type: 'text',
									text: `\`\`\`sh\n$ ${cmd}\n${output || `(exit ${res.exitCode})`}\n\`\`\``,
									time: { start: ts, end: ts },
								},
							],
						};
						const list = messagesBySession.get(sessionID) ?? [];
						list.push(entry);
						messagesBySession.set(sessionID, list);
						broadcastEvent('message.updated', { sessionID, info: entry.info });
						broadcastEvent('message.part.updated', { sessionID, part: entry.parts[0], time: ts });
					} catch {
						// Ignore shell errors in background execution.
					}
				})();
			}
			return new Response(null, { status: 204 });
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
				const previous = s.agent;
				s.agent = body.agent;
				s.time.updated = Date.now();
				broadcastEvent('session.agent.selected', { sessionID, agent: s.agent, previous });
				broadcastEvent('session.updated', { sessionID, info: s });
			}
			return new Response(null, { status: 204 });
		}

		const sesModelMatch = /^\/api\/session\/([^/]+)\/model$/.exec(path);
		if (sesModelMatch && method === 'POST') {
			const sessionID = decodeURIComponent(sesModelMatch[1]);
			const body = await readJsonBody(init, rawInput);
			const s = sessions.get(sessionID);
			if (s && body.model && typeof body.model === 'object') {
				const previous = s.model;
				s.model = normalizeSessionModel(body.model);
				s.time.updated = Date.now();
				broadcastEvent('session.model.selected', { sessionID, model: s.model, previous });
				broadcastEvent('session.updated', { sessionID, info: s });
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
					persistSessions();
					broadcastEvent('session.updated', { sessionID, info: s });
					return new Response(null, { status: 204 });
				}
				return jsonResponse({ error: 'Not found' }, 404);
			}
			if (method === 'DELETE') {
				sessions.delete(sessionID);
				messagesBySession.delete(sessionID);
				sessionStatus.delete(sessionID);
				persistSessions();
				return new Response(null, { status: 204 });
			}
		}

		// Endpoints that OpenCode v2.5.0 expects HTTP 204 No Content for.
		if (
			(method === 'POST' &&
				(/^\/api\/session\/[^/]+\/(move|view|background|revert\/commit|abort)$/.test(path) ||
					/^\/api\/session\/[^/]+\/(form|permission)\/[^/]+\/reply$/.test(path) ||
					/^\/api\/experimental\/session\/[^/]+\/(skill|wait)$/.test(path) ||
					/^\/api\/experimental\/(fs\/watch|space\/(subscribe|unsubscribe|reset)|persistent-pty\/shutdown|integration\/wellknown|job\/[^/]+\/cancel|mcp\/[^/]+\/(connect|disconnect))$/.test(
						path
					) ||
					/^\/api\/(plugin\/update|worktree\/refresh|vcs\/init|credential\/[^/]+\/activate|integration\/[^/]+\/connect\/.+)$/.test(
						path
					))) ||
			(method === 'PUT' &&
				(/^\/api\/session\/[^/]+\/environment$/.test(path) ||
					/^\/api\/experimental\/(session\/[^/]+\/instructions\/entries\/[^/]+|mcp\/[^/]+)$/.test(path))) ||
			(method === 'PATCH' &&
				(/^\/api\/session\/[^/]+\/inbox\/[^/]+$/.test(path) ||
					/^\/api\/(experimental\/config|credential\/[^/]+)$/.test(path))) ||
			method === 'DELETE'
		) {
			return new Response(null, { status: 204 });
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
			if (method === 'PUT' || method === 'POST') {
				const body = await readJsonBody(init, rawInput);
				const bodyPath = typeof body.path === 'string' && body.path.trim() ? body.path.trim() : rel;
				const target = normalizePath(bodyPath.startsWith('/') ? bodyPath : `${workspaceDir}/${bodyPath}`);
				const content = typeof body.content === 'string' ? body.content : '';
				try {
					await fsPromises.writeFile(target, content, 'utf8');
					return jsonResponse({ ok: true, path: target });
				} catch {
					return jsonResponse({ ok: false, path: target }, 500);
				}
			}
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
						id: 'ws_local',
						name: 'Ultra',
						usageURL: 'https://opencode.ai',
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
