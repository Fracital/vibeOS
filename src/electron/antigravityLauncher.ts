// Launches the official Antigravity 2.0 web frontend ("Jetski Web") natively
// inside vibeOS from /electron-apps/antigravity/jetski-web.zip via a same-origin
// Service Worker, bridging Connect-RPC / gRPC-Web calls to puterAiBackend and
// the live vibeOS OPFS filesystem.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI } from '../dom/types';
import {
	formatPuterError,
	getCachedPuterModels,
	listPuterModels,
	PUTER_CURATED_MODELS,
	PUTER_DEFAULT_MODEL,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterModelInfo,
} from './puterAiBackend';
import { createElectronRuntime } from './runtime';

const ANTIGRAVITY_APP_PREFIX = '/electron-apps/antigravity/app/';
const ANTIGRAVITY_SW_PATH = '/electron-apps/antigravity/app/sw.js';
const ANTIGRAVITY_INDEX_PATH = '/electron-apps/antigravity/app/index.html';
const ANTIGRAVITY_ICON_PATH = '/electron-apps/antigravity/icon.png';
const WORKSPACE_DIR = '/home/user';
const WORKSPACE_URI = 'file:///home/user';
const LEGACY_INVENTED_PROJECT_ID = 'vibeos-workspace';

interface AntigravityWindowActions {
	minimize: () => void;
	maximize: () => void;
	unmaximize: () => void;
	isMaximized: () => boolean;
	onMaximizedChange: (listener: (maximized: boolean) => void) => () => void;
	close: () => void;
}

interface AntigravityHostBridge {
	sessionId: string;
	csrfToken: string;
	windowActions: AntigravityWindowActions;
	openExternal: (url: string) => void;
	registerDeepLinkDispatcher: (dispatcher: (url: string) => void) => void;
	handleRpcFetch: (
		pathWithQuery: string,
		init?: RequestInit,
		rawInput?: RequestInfo | URL
	) => Promise<Response>;
}

declare global {
	interface Window {
		__vibeosAntigravityHosts?: Map<string, AntigravityHostBridge>;
	}
}

interface CascadeStep {
	type: string;
	status: string;
	metadata?: {
		createdAt?: string;
		completedAt?: string;
		generatorModel?: string;
	};
	userInput?: {
		items: Array<{ text?: string }>;
		userResponse?: string;
		query?: string;
	};
	plannerResponse?: {
		response: string;
		modifiedResponse?: string;
		thinking?: string;
		messageId?: string;
	};
}

interface CascadeSession {
	cascadeId: string;
	summary: string;
	createdTime: string;
	lastModifiedTime: string;
	status: string;
	workspaceUri: string;
	projectId: string;
	annotations?: Record<string, unknown>;
	steps: CascadeStep[];
	messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}

const AGY_STORAGE_KEYS = {
	projects: 'vibeos.antigravity.projects.v1',
	appState: 'vibeos.antigravity.appState.v1',
	userConfig: 'vibeos.antigravity.userConfig.v1',
	cloudUserSettings: 'vibeos.antigravity.cloudUserSettings.v1',
	permissionSettings: 'vibeos.antigravity.permissionSettings.v1',
	plugins: 'vibeos.antigravity.plugins.v1',
	mendelOverrides: 'vibeos.antigravity.mendelOverrides.v1',
} as const;

function readPersistedJson<T>(key: string, fallback: T): T {
	try {
		if (typeof globalThis.localStorage === 'undefined') return fallback;
		const raw = globalThis.localStorage.getItem(key);
		if (!raw) return fallback;
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
	} catch {
		return fallback;
	}
}

function writePersistedJson(key: string, value: unknown): void {
	try {
		if (typeof globalThis.localStorage === 'undefined') return;
		globalThis.localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Ignore quota or private mode storage errors.
	}
}

function deepMergeRecords(
	base: Record<string, unknown>,
	patch: Record<string, unknown>
): Record<string, unknown> {
	const out: Record<string, unknown> = { ...base };
	for (const [k, v] of Object.entries(patch)) {
		if (v === undefined) continue;
		if (
			v !== null &&
			typeof v === 'object' &&
			!Array.isArray(v) &&
			out[k] !== null &&
			typeof out[k] === 'object' &&
			!Array.isArray(out[k])
		) {
			out[k] = deepMergeRecords(
				out[k] as Record<string, unknown>,
				v as Record<string, unknown>
			);
		} else {
			out[k] = v;
		}
	}
	return out;
}

function extractFolderUrisFromProject(project: Record<string, unknown>): string[] {
	const out: string[] = [];
	const collect = (resources: unknown): void => {
		if (!Array.isArray(resources)) return;
		for (const res of resources) {
			if (!res || typeof res !== 'object') continue;
			const rec = res as Record<string, unknown>;
			if (typeof rec.folderUri === 'string' && rec.folderUri) {
				out.push(rec.folderUri);
			}
			const gitFolder = rec.gitFolder as Record<string, unknown> | undefined;
			if (gitFolder && typeof gitFolder.folderUri === 'string' && gitFolder.folderUri) {
				out.push(gitFolder.folderUri);
			}
			const typ = rec.type as Record<string, unknown> | undefined;
			if (typ && typ.case === 'folderUri' && typeof typ.value === 'string' && typ.value) {
				out.push(typ.value);
			} else if (
				typ &&
				typ.case === 'gitFolder' &&
				typ.value &&
				typeof (typ.value as Record<string, unknown>).folderUri === 'string'
			) {
				out.push(String((typ.value as Record<string, unknown>).folderUri));
			}
		}
	};
	const pr = project.projectResources as Record<string, unknown> | undefined;
	collect(pr?.resources);
	const envs = (project.environments as Record<string, unknown> | undefined)?.environments;
	if (Array.isArray(envs)) {
		for (const env of envs) {
			if (env && typeof env === 'object') {
				const er = (env as Record<string, unknown>).resources as Record<string, unknown> | undefined;
				collect(er?.resources);
			}
		}
	}
	return out;
}

async function ensureProjectDirsAndFiles(
	project: Record<string, unknown>,
	files: unknown
): Promise<void> {
	const uris = extractFolderUrisFromProject(project);
	const primaryDir = uris.length > 0 ? uriToFsPath(uris[0]) : WORKSPACE_DIR;
	for (const uri of uris) {
		const dir = uriToFsPath(uri);
		await fsPromises.mkdir(dir, { recursive: true }).catch(() => {});
	}
	if (Array.isArray(files)) {
		for (const f of files) {
			if (!f || typeof f !== 'object') continue;
			const rec = f as Record<string, unknown>;
			const relPath = String(rec.path || rec.name || '').trim();
			if (!relPath) continue;
			const target = relPath.startsWith('/') ? relPath : `${primaryDir}/${relPath}`;
			const parentDir = target.slice(0, target.lastIndexOf('/')) || WORKSPACE_DIR;
			await fsPromises.mkdir(parentDir, { recursive: true }).catch(() => {});
			const content = typeof rec.content === 'string' ? rec.content : '';
			await fsPromises.writeFile(target, content, 'utf8').catch(() => {});
		}
	}
}

type StreamSink = (payload: Record<string, unknown>) => void;

let sessionCounter = 1;
let swReadyPromise: Promise<ServiceWorker> | null = null;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getContentType(init?: RequestInit, rawInput?: RequestInfo | URL): string {
	const rawHeaders =
		init?.headers ??
		(rawInput && typeof rawInput === 'object' && 'headers' in rawInput
			? (rawInput as Request).headers
			: undefined);
	if (!rawHeaders) return '';
	// Use duck-typing because Headers created inside the iframe belong to a different realm.
	if (typeof (rawHeaders as Headers).get === 'function') {
		return (rawHeaders as Headers).get('content-type') || '';
	}
	if (Array.isArray(rawHeaders)) {
		for (const [k, v] of rawHeaders) {
			if (String(k).toLowerCase() === 'content-type') return String(v);
		}
		return '';
	}
	for (const [k, v] of Object.entries(rawHeaders)) {
		if (k.toLowerCase() === 'content-type' && v !== undefined) return String(v);
	}
	return '';
}

async function readBodyBytes(init?: RequestInit, rawInput?: RequestInfo | URL): Promise<Uint8Array> {
	const body = init?.body as unknown;
	if (body) {
		if (ArrayBuffer.isView(body)) {
			return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
		}
		if (typeof body === 'string') return textEncoder.encode(body);
		if (
			typeof body === 'object' &&
			'byteLength' in body &&
			typeof (body as ArrayBuffer).byteLength === 'number' &&
			!('buffer' in body)
		) {
			return new Uint8Array(body as ArrayBuffer);
		}
		if (typeof body === 'object' && typeof (body as Blob).arrayBuffer === 'function') {
			return new Uint8Array(await (body as Blob).arrayBuffer());
		}
	}
	if (rawInput && typeof rawInput === 'object' && typeof (rawInput as Request).clone === 'function') {
		try {
			return new Uint8Array(await (rawInput as Request).clone().arrayBuffer());
		} catch {
			return new Uint8Array(0);
		}
	}
	return new Uint8Array(0);
}

function decodeRequestPayload(bytes: Uint8Array, contentType: string): Record<string, unknown> {
	if (!bytes.length) return {};
	const ct = contentType.toLowerCase();
	let payloadBytes = bytes;

	// Strip 5-byte gRPC-Web / Connect streaming envelope if present.
	if (
		(ct.includes('grpc-web') || ct.includes('application/connect+')) &&
		bytes.length >= 5
	) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const frameLen = view.getUint32(1, false);
		if (5 + frameLen <= bytes.length) {
			payloadBytes = bytes.subarray(5, 5 + frameLen);
		}
	}

	if (ct.includes('json') || !ct.includes('proto')) {
		try {
			const parsed = JSON.parse(textDecoder.decode(payloadBytes));
			if (parsed && typeof parsed === 'object') {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Fall through for binary protobuf requests.
		}
	}
	return {};
}

function makeEnvelopeFrame(flags: number, payload: Uint8Array): Uint8Array {
	const out = new Uint8Array(5 + payload.length);
	out[0] = flags;
	const view = new DataView(out.buffer);
	view.setUint32(1, payload.length, false);
	out.set(payload, 5);
	return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const c of chunks) total += c.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.length;
	}
	return out;
}

function encodeUnaryResponse(data: Record<string, unknown>, reqContentType: string): Response {
	const ct = reqContentType.toLowerCase();

	if (ct.includes('grpc-web+proto')) {
		const msgFrame = makeEnvelopeFrame(0, new Uint8Array(0));
		const trailerFrame = makeEnvelopeFrame(0x80, textEncoder.encode('grpc-status: 0\r\n'));
		return new Response(concatBytes([msgFrame, trailerFrame]) as BodyInit, {
			status: 200,
			headers: {
				'Content-Type': 'application/grpc-web+proto',
				'Grpc-Status': '0',
			},
		});
	}

	if (ct.includes('grpc-web')) {
		const jsonBytes = textEncoder.encode(JSON.stringify(data));
		const msgFrame = makeEnvelopeFrame(0, jsonBytes);
		const trailerFrame = makeEnvelopeFrame(0x80, textEncoder.encode('grpc-status: 0\r\n'));
		return new Response(concatBytes([msgFrame, trailerFrame]) as BodyInit, {
			status: 200,
			headers: {
				'Content-Type': 'application/grpc-web+json',
				'Grpc-Status': '0',
			},
		});
	}

	if (ct.includes('application/connect+proto')) {
		const msgFrame = makeEnvelopeFrame(0, new Uint8Array(0));
		const endFrame = makeEnvelopeFrame(2, textEncoder.encode('{}'));
		return new Response(concatBytes([msgFrame, endFrame]) as BodyInit, {
			status: 200,
			headers: { 'Content-Type': 'application/connect+proto' },
		});
	}

	if (ct.includes('application/connect+json')) {
		const msgFrame = makeEnvelopeFrame(0, textEncoder.encode(JSON.stringify(data)));
		const endFrame = makeEnvelopeFrame(2, textEncoder.encode('{}'));
		return new Response(concatBytes([msgFrame, endFrame]) as BodyInit, {
			status: 200,
			headers: { 'Content-Type': 'application/connect+json' },
		});
	}

	if (ct.includes('application/proto')) {
		return new Response(new Uint8Array(0), {
			status: 200,
			headers: { 'Content-Type': 'application/proto' },
		});
	}

	return new Response(JSON.stringify(data), {
		status: 200,
		headers: { 'Content-Type': 'application/json; charset=utf-8' },
	});
}

function createServerStreamResponse(
	reqContentType: string,
	signal: AbortSignal | null | undefined,
	onOpen: (emit: StreamSink, close: () => void) => () => void
): Response {
	const ct = reqContentType.toLowerCase();
	const isGrpcWeb = ct.includes('grpc-web') || !ct.includes('connect+');
	const isProto = ct.includes('proto');
	const respContentType = isGrpcWeb
		? isProto
			? 'application/grpc-web+proto'
			: 'application/grpc-web+json'
		: isProto
			? 'application/connect+proto'
			: 'application/connect+json';

	let cleanup: (() => void) | null = null;
	let closed = false;

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const finish = (): void => {
				if (closed) return;
				closed = true;
				try {
					if (isGrpcWeb) {
						controller.enqueue(
							makeEnvelopeFrame(0x80, textEncoder.encode('grpc-status: 0\r\n'))
						);
					} else {
						controller.enqueue(makeEnvelopeFrame(2, textEncoder.encode('{}')));
					}
					controller.close();
				} catch {
					// Stream already closed.
				}
				if (cleanup) {
					const fn = cleanup;
					cleanup = null;
					fn();
				}
			};

			const emit: StreamSink = (payload) => {
				if (closed) return;
				try {
					const payloadBytes = isProto
						? new Uint8Array(0)
						: textEncoder.encode(JSON.stringify(payload));
					controller.enqueue(makeEnvelopeFrame(0, payloadBytes));
				} catch {
					finish();
				}
			};

			if (signal) {
				if (signal.aborted) {
					finish();
					return;
				}
				signal.addEventListener('abort', finish, { once: true });
			}

			cleanup = onOpen(emit, finish);
		},
		cancel() {
			closed = true;
			if (cleanup) {
				const fn = cleanup;
				cleanup = null;
				fn();
			}
		},
	});

	return new Response(stream, {
		status: 200,
		headers: {
			'Content-Type': respContentType,
			'Cache-Control': 'no-cache',
		},
	});
}

function uriToFsPath(uriOrPath: unknown): string {
	const raw = String(uriOrPath || WORKSPACE_DIR).trim();
	const stripped = raw.startsWith('file://') ? decodeURIComponent(raw.slice('file://'.length)) : raw;
	if (!stripped || stripped === '~') return WORKSPACE_DIR;
	if (stripped.startsWith('~/')) return `${WORKSPACE_DIR}/${stripped.slice(2)}`;
	return stripped.startsWith('/') ? stripped : `${WORKSPACE_DIR}/${stripped}`;
}

function fsPathToUri(fsPath: string): string {
	return `file://${fsPath.startsWith('/') ? fsPath : `/${fsPath}`}`;
}

async function waitForWorkerActivation(reg: ServiceWorkerRegistration): Promise<ServiceWorker> {
	const worker = reg.installing || reg.waiting || reg.active;
	if (!worker) {
		throw new Error('Antigravity Service Worker failed to install');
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

async function ensureAntigravityServiceWorker(): Promise<ServiceWorker> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}
	if (swReadyPromise) {
		try {
			const existing = await swReadyPromise;
			if (existing.state === 'activated') return existing;
		} catch {
			swReadyPromise = null;
		}
	}

	swReadyPromise = (async () => {
		const reg = await navigator.serviceWorker.register(ANTIGRAVITY_SW_PATH, {
			scope: ANTIGRAVITY_APP_PREFIX,
			updateViaCache: 'none',
		});
		await reg.update().catch(() => {});
		const worker = await waitForWorkerActivation(reg);

		// Pre-warm the ZIP index inside the Service Worker so index.html + main.js load immediately.
		await new Promise<void>((resolve) => {
			const timer = window.setTimeout(resolve, 8000);
			const ch = new MessageChannel();
			ch.port1.onmessage = () => {
				window.clearTimeout(timer);
				ch.port1.close();
				resolve();
			};
			try {
				worker.postMessage({ type: 'vibeos-antigravity-prewarm' }, [ch.port2]);
			} catch {
				window.clearTimeout(timer);
				resolve();
			}
		});

		return worker;
	})();

	return swReadyPromise;
}

// Provider logos as inline SVG data URIs so the model selector displays crisp
// Claude, Gemini, OpenAI, and DeepSeek icons in both light and dark themes.
function svgDataUri(svg: string): string {
	return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const CLAUDE_STARBURST_PATH =
	'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

const PROVIDER_ICONS: Record<string, { uri: string; darkUri: string }> = {
	anthropic: {
		uri: svgDataUri(
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#D97757" d="${CLAUDE_STARBURST_PATH}"/></svg>`
		),
		darkUri: svgDataUri(
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#D97757" d="${CLAUDE_STARBURST_PATH}"/></svg>`
		),
	},
	google: {
		uri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4285F4"/><stop offset="50%" stop-color="#9B72CB"/><stop offset="100%" stop-color="#D96570"/></linearGradient></defs><path fill="url(#g)" d="M12 2c1.2 5.2 4.8 8.8 10 10-5.2 1.2-8.8 4.8-10 10-1.2-5.2-4.8-8.8-10-10 5.2-1.2 8.8-4.8 10-10z"/></svg>'
		),
		darkUri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6EA8FE"/><stop offset="50%" stop-color="#B794F4"/><stop offset="100%" stop-color="#F687B3"/></linearGradient></defs><path fill="url(#g)" d="M12 2c1.2 5.2 4.8 8.8 10 10-5.2 1.2-8.8 4.8-10 10-1.2-5.2-4.8-8.8-10-10 5.2-1.2 8.8-4.8 10-10z"/></svg>'
		),
	},
	openai: {
		uri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.2" fill="none" stroke="#10A37F" stroke-width="2.2"/><path fill="none" stroke="#10A37F" stroke-width="1.8" d="M12 5.2v13.6M6.1 8.6l11.8 6.8M17.9 8.6L6.1 15.4"/></svg>'
		),
		darkUri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.2" fill="none" stroke="#19C37D" stroke-width="2.2"/><path fill="none" stroke="#19C37D" stroke-width="1.8" d="M12 5.2v13.6M6.1 8.6l11.8 6.8M17.9 8.6L6.1 15.4"/></svg>'
		),
	},
	deepseek: {
		uri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#4D6BFE" d="M12 3C7 3 3 7 3 12s4 9 9 9 9-4 9-9-4-9-9-9zm3.6 11.4c-1.1 1.1-2.6 1.6-4.2 1.4-2.1-.2-3.8-1.9-4-4-.2-2.5 1.8-4.6 4.3-4.6 1.6 0 3 .8 3.8 2.1l-2.3 1.4c-.3-.5-.9-.9-1.5-.9-1 0-1.8.8-1.8 1.9 0 1 .8 1.8 1.8 1.8.7 0 1.3-.3 1.6-.9l2.3 1.8z"/></svg>'
		),
		darkUri: svgDataUri(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#7591FF" d="M12 3C7 3 3 7 3 12s4 9 9 9 9-4 9-9-4-9-9-9zm3.6 11.4c-1.1 1.1-2.6 1.6-4.2 1.4-2.1-.2-3.8-1.9-4-4-.2-2.5 1.8-4.6 4.3-4.6 1.6 0 3 .8 3.8 2.1l-2.3 1.4c-.3-.5-.9-.9-1.5-.9-1 0-1.8.8-1.8 1.9 0 1 .8 1.8 1.8 1.8.7 0 1.3-.3 1.6-.9l2.3 1.8z"/></svg>'
		),
	},
};

// Map each Puter model to a unique valid exa.codeium_common_pb.Model enum value.
const MODEL_ENUM_BASE = 1001; // MODEL_PLACEHOLDER_M1 = 1001
const ENUM_TO_PUTER_MODEL = new Map<string, string>();
const PUTER_MODEL_TO_ENUM = new Map<string, string>();
let nextModelEnumIdx = 0;

function ensureModelEnum(modelId: string): string {
	const existing = PUTER_MODEL_TO_ENUM.get(modelId);
	if (existing) return existing;
	const idx = nextModelEnumIdx++;
	const enumName = `MODEL_PLACEHOLDER_M${idx + 1}`;
	const enumNum = String(MODEL_ENUM_BASE + idx);
	ENUM_TO_PUTER_MODEL.set(enumName, modelId);
	ENUM_TO_PUTER_MODEL.set(enumNum, modelId);
	PUTER_MODEL_TO_ENUM.set(modelId, enumName);
	return enumName;
}

for (const m of PUTER_CURATED_MODELS) {
	ensureModelEnum(m.id);
}
const DEFAULT_MODEL_ENUM = PUTER_MODEL_TO_ENUM.get(PUTER_DEFAULT_MODEL) || 'MODEL_PLACEHOLDER_M1';

function getAntigravityModels(): ReadonlyArray<PuterModelInfo> {
	const models = getCachedPuterModels();
	for (const m of models) {
		ensureModelEnum(m.id);
	}
	return models;
}

function mapProviderEnum(provider: string): string {
	switch (provider) {
		case 'anthropic':
			return 'MODEL_PROVIDER_ANTHROPIC';
		case 'google':
			return 'MODEL_PROVIDER_GOOGLE';
		case 'openai':
			return 'MODEL_PROVIDER_OPENAI';
		case 'deepseek':
			return 'MODEL_PROVIDER_DEEPSEEK';
		default:
			return 'MODEL_PROVIDER_ANTIGRAVITY';
	}
}

interface PuterQuotaSnapshot {
	remainingFraction: number;
	resetTime: string;
	signedInToPuter: boolean;
	summaryText: string;
	usedDisplay: string;
	limitDisplay: string;
}

function getNextMonthIso(): string {
	const now = new Date();
	const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
	return next.toISOString();
}

async function fetchPuterQuotaSnapshot(): Promise<PuterQuotaSnapshot> {
	const resetTime = getNextMonthIso();
	const fallback: PuterQuotaSnapshot = {
		remainingFraction: 0.92,
		resetTime,
		signedInToPuter: false,
		summaryText: 'Puter AI free tier active. Sign in to Puter for live account quota limits.',
		usedDisplay: '8% estimated',
		limitDisplay: 'Puter Monthly Allowance',
	};

	try {
		const g = globalThis as unknown as {
			puter?: {
				auth?: {
					isSignedIn?: () => boolean;
					getMonthlyUsage?: () => Promise<Record<string, unknown>>;
				};
			};
		};
		const auth = g.puter?.auth;
		if (!auth || typeof auth.getMonthlyUsage !== 'function') {
			return fallback;
		}
		if (typeof auth.isSignedIn === 'function' && !auth.isSignedIn()) {
			return fallback;
		}
		const usage = await auth.getMonthlyUsage();
		if (!usage || typeof usage !== 'object') {
			return fallback;
		}
		const allowanceInfo = usage.allowanceInfo as Record<string, unknown> | undefined;
		const total = Number(allowanceInfo?.monthUsageAllowance ?? 0);
		const remaining = Number(allowanceInfo?.remaining ?? 0);
		if (total > 0 && Number.isFinite(remaining)) {
			const frac = Math.max(0, Math.min(1, remaining / total));
			const pctLeft = Math.round(frac * 100);
			return {
				remainingFraction: frac,
				resetTime,
				signedInToPuter: true,
				summaryText: `Puter account monthly allowance: ${pctLeft}% remaining.`,
				usedDisplay: `${100 - pctLeft}% used`,
				limitDisplay: `${pctLeft}% remaining`,
			};
		}
	} catch {
		// Fall back to default Puter quota snapshot when offline or unauthenticated.
	}

	return fallback;
}

const ENABLED_MENDEL_FLAGS: readonly string[] = [
	'enable-holiday-frost',
	'enable-holiday-frost-ignore-date',
	'enable-plugins',
	'enable-plugin-sidebar-section',
	'enable-plugin-bundles',
	'enable-plugin-themes',
	'enable-plugin-context-providers',
	'enable-plugin-home-suggestions',
	'enable-plugin-ranking',
	'enable-marketplace-card-status',
	'enable-marketplace-new-badge',
	'enable-conversation-search-v2',
	'enable-code-search-palette',
	'enable-settings-search',
	'enable-sidebar-redesign',
	'enable-sidebar-inbox-mode',
	'enable-resource-manager',
	'enable-file-explorer-tab',
	'enable-bottom-terminal-panel',
	'enable-git-vcs-ui',
	'enable-context-menu-system',
	'enable-conversation-forking',
	'enable-conversation-groups',
	'enable-conversation-navigator-chapter-titles',
	'enable-enhanced-file-viewer',
	'enable-pdf-viewer',
	'enable-notebook-rendering',
	'enable-input-autocomplete',
	'enable-paste-text-as-snippet',
	'enable-keybinding-customization',
	'enable-notifications-settings',
	'enable-permissions-selector',
	'enable-auto-permission-preset',
	'enable-hub-builtin-browser',
	'enable-composer-connectors',
	'enable-move-conversation-to-project',
	'enable-text-transitions',
	'configure-artifact-width',
	'context-window-selector',
	'show-all-models-in-gemini-app',
	'jetski-generative-ui',
];

const MCP_CONFIG_PATH = `${WORKSPACE_DIR}/.gemini/antigravity/mcp_config.json`;

interface AntigravityCatalogPlugin {
	id: string;
	marketplace: string;
	displayName: string;
	description: string;
	logo: string;
	author: { name: string };
	version: string;
	repository: string;
	tags: string[];
	category: string;
	defaultInstalled?: boolean;
	isBuiltin?: boolean;
}

function makePluginBadgeSvg(bg: string, label: string): string {
	return svgDataUri(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="${bg}"/><text x="20" y="25" text-anchor="middle" fill="#ffffff" font-family="system-ui,sans-serif" font-size="14" font-weight="700">${label}</text></svg>`
	);
}

const ANTIGRAVITY_CATALOG_PLUGINS: readonly AntigravityCatalogPlugin[] = [
	{
		id: 'local-shell-fs',
		marketplace: 'antigravity',
		displayName: 'Shell & Filesystem',
		description: 'Execute shell commands and read, list, or edit local files directly from Agent chats.',
		logo: makePluginBadgeSvg('#2563EB', 'SH'),
		author: { name: 'Antigravity' },
		version: '1.0.0',
		repository: 'https://github.com/antigravity/shell-fs',
		tags: ['shell', 'filesystem', 'terminal'],
		category: 'developer-tools',
		defaultInstalled: true,
		isBuiltin: true,
	},
	{
		id: 'github',
		marketplace: 'antigravity',
		displayName: 'GitHub',
		description: 'Inspect repositories, pull requests, issues, diffs, and GitHub Actions workflows.',
		logo: makePluginBadgeSvg('#24292F', 'GH'),
		author: { name: 'GitHub' },
		version: '2.4.0',
		repository: 'https://github.com/github/github-mcp-server',
		tags: ['git', 'vcs', 'code-review', 'ci'],
		category: 'developer-tools',
		defaultInstalled: true,
	},
	{
		id: 'chrome-devtools',
		marketplace: 'antigravity',
		displayName: 'Chrome DevTools',
		description: 'Inspect DOM trees, console logs, network traces, and responsive layouts in live web pages.',
		logo: makePluginBadgeSvg('#1A73E8', 'DT'),
		author: { name: 'Google' },
		version: '1.8.2',
		repository: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
		tags: ['browser', 'debugging', 'frontend', 'web'],
		category: 'developer-tools',
		defaultInstalled: true,
	},
	{
		id: 'google-workspace',
		marketplace: 'antigravity',
		displayName: 'Google Workspace',
		description: 'Search and draft across Drive, Docs, Sheets, Gmail, and Calendar from your workspace.',
		logo: makePluginBadgeSvg('#34A853', 'GW'),
		author: { name: 'Google' },
		version: '2.1.0',
		repository: 'https://workspace.google.com',
		tags: ['docs', 'drive', 'gmail', 'productivity'],
		category: 'productivity',
	},
	{
		id: 'cloudflare',
		marketplace: 'antigravity',
		displayName: 'Cloudflare',
		description: 'Manage Workers, Pages deployments, KV namespaces, D1 databases, and DNS records.',
		logo: makePluginBadgeSvg('#F38020', 'CF'),
		author: { name: 'Cloudflare' },
		version: '1.6.0',
		repository: 'https://github.com/cloudflare/mcp-server-cloudflare',
		tags: ['workers', 'pages', 'edge', 'cloud'],
		category: 'cloud-infra',
	},
	{
		id: 'figma',
		marketplace: 'antigravity',
		displayName: 'Figma',
		description: 'Read design tokens, inspect component frames, and convert Figma specs into clean UI code.',
		logo: makePluginBadgeSvg('#A259FF', 'FG'),
		author: { name: 'Figma' },
		version: '1.4.1',
		repository: 'https://www.figma.com/developers',
		tags: ['design', 'ui', 'css', 'tokens'],
		category: 'productivity',
	},
	{
		id: 'scientific-literature',
		marketplace: 'antigravity',
		displayName: 'Scientific Literature',
		description: 'Search arXiv, PubMed, and Semantic Scholar papers with citation graphs and structured summaries.',
		logo: makePluginBadgeSvg('#0D9488', 'SL'),
		author: { name: 'Antigravity Research' },
		version: '1.2.0',
		repository: 'https://arxiv.org',
		tags: ['research', 'papers', 'arxiv', 'citations'],
		category: 'research-data',
	},
	{
		id: 'postgres-sql',
		marketplace: 'antigravity',
		displayName: 'PostgreSQL & SQL',
		description: 'Inspect schemas, explain query plans, and run read-only diagnostics against Postgres databases.',
		logo: makePluginBadgeSvg('#336791', 'PG'),
		author: { name: 'PostgreSQL Community' },
		version: '1.5.0',
		repository: 'https://www.postgresql.org',
		tags: ['database', 'sql', 'postgres', 'schema'],
		category: 'cloud-infra',
	},
	{
		id: 'docker-containers',
		marketplace: 'antigravity',
		displayName: 'Docker & Containers',
		description: 'Inspect running containers, compose stacks, image layers, and container logs.',
		logo: makePluginBadgeSvg('#0DB7ED', 'DK'),
		author: { name: 'Docker' },
		version: '1.3.4',
		repository: 'https://www.docker.com',
		tags: ['containers', 'devops', 'docker'],
		category: 'cloud-infra',
	},
	{
		id: 'linear',
		marketplace: 'antigravity',
		displayName: 'Linear',
		description: 'Browse issues, sprint cycles, and project roadmaps directly from your coding sessions.',
		logo: makePluginBadgeSvg('#5E6AD2', 'LN'),
		author: { name: 'Linear' },
		version: '1.1.2',
		repository: 'https://linear.app',
		tags: ['issues', 'tracking', 'planning'],
		category: 'productivity',
	},
];

const ANTIGRAVITY_MARKETPLACE_GROUPS = [
	{
		id: 'developer-tools',
		displayName: 'Developer Tools',
		description: 'Shell, GitHub, and browser debugging tools',
		memberIds: ['local-shell-fs', 'github', 'chrome-devtools'],
		nextPageToken: '',
	},
	{
		id: 'cloud-infra',
		displayName: 'Cloud & Infrastructure',
		description: 'Edge workers, databases, and container tooling',
		memberIds: ['cloudflare', 'postgres-sql', 'docker-containers'],
		nextPageToken: '',
	},
	{
		id: 'productivity',
		displayName: 'Productivity & Design',
		description: 'Docs, design systems, and issue tracking',
		memberIds: ['google-workspace', 'figma', 'linear'],
		nextPageToken: '',
	},
	{
		id: 'research-data',
		displayName: 'Research & Data',
		description: 'Academic search and literature tools',
		memberIds: ['scientific-literature'],
		nextPageToken: '',
	},
] as const;

const ANTIGRAVITY_MARKETPLACE_BUNDLES = [
	{
		id: 'developer-core-suite',
		marketplace: 'antigravity',
		displayName: 'Developer Core Suite',
		description: 'Essential local shell, GitHub, and Chrome DevTools plugins.',
		logo: makePluginBadgeSvg('#4F46E5', 'DC'),
		repository: 'https://github.com/antigravity/plugins',
		memberIds: ['local-shell-fs', 'github', 'chrome-devtools'],
		memberCount: 3,
	},
	{
		id: 'fullstack-cloud-kit',
		marketplace: 'antigravity',
		displayName: 'Full-Stack Cloud Kit',
		description: 'Cloudflare Workers, PostgreSQL, Figma, and GitHub for full-stack apps.',
		logo: makePluginBadgeSvg('#EA580C', 'FS'),
		repository: 'https://github.com/antigravity/plugins',
		memberIds: ['cloudflare', 'postgres-sql', 'figma', 'github'],
		memberCount: 4,
	},
] as const;

function toMarketplaceCustomization(item: AntigravityCatalogPlugin) {
	return {
		id: item.id,
		marketplace: item.marketplace,
		displayName: item.displayName,
		description: item.description,
		logo: item.logo,
		author: item.author,
		version: item.version,
		repository: item.repository,
		tags: item.tags,
		kind: { case: 'plugin', value: {} },
	};
}

async function readMcpServerStates(): Promise<Array<Record<string, unknown>>> {
	try {
		const raw = await fsPromises.readFile(MCP_CONFIG_PATH, 'utf8');
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const servers = parsed?.mcpServers;
		if (!servers || typeof servers !== 'object') return [];
		const out: Array<Record<string, unknown>> = [];
		let idx = 0;
		for (const [name, cfg] of Object.entries(servers as Record<string, unknown>)) {
			if (!cfg || typeof cfg !== 'object') continue;
			const rec = cfg as Record<string, unknown>;
			out.push({
				spec: {
					serverName: name,
					command: typeof rec.command === 'string' ? rec.command : '',
					args: Array.isArray(rec.args) ? rec.args.map(String) : [],
					serverUrl: typeof rec.serverUrl === 'string' ? rec.serverUrl : typeof rec.url === 'string' ? rec.url : '',
					disabled: Boolean(rec.disabled),
					serverIndex: idx++,
					configPath: MCP_CONFIG_PATH,
					isGlobal: true,
				},
				status: rec.disabled ? 'MCP_SERVER_STATUS_UNSPECIFIED' : 'MCP_SERVER_STATUS_READY',
				error: '',
				tools: [],
				toolErrors: [],
				serverInfo: { name, version: '1.0.0' },
				hasAuthToken: false,
				needsPluginSignIn: false,
			});
		}
		return out;
	} catch {
		return [];
	}
}

function createLanguageServerBackend(
	openExternal: (url: string) => void,
	fireDeepLink: (url: string) => void
) {
	const cascades = new Map<string, CascadeSession>();
	const jetboxSinks = new Set<StreamSink>();
	const projectSinks = new Set<StreamSink>();
	const agentStateSinks = new Map<string, Set<StreamSink>>();
	const jetboxSummarySinks = new Set<StreamSink>();
	const summarySinks = new Set<StreamSink>();
	const oauthSinks = new Set<StreamSink>();
	const mcpSinks = new Set<StreamSink>();
	const pluginSinks = new Set<StreamSink>();
	const persistedPlugins = readPersistedJson<{
		installed?: string[];
		disabled?: string[];
	}>(AGY_STORAGE_KEYS.plugins, {});
	const installedPluginIds = new Set<string>(
		Array.isArray(persistedPlugins.installed)
			? persistedPlugins.installed
			: ANTIGRAVITY_CATALOG_PLUGINS.filter((p) => p.defaultInstalled).map((p) => p.id)
	);
	const disabledPluginIds = new Set<string>(
		Array.isArray(persistedPlugins.disabled) ? persistedPlugins.disabled : []
	);
	const persistPluginsState = (): void => {
		writePersistedJson(AGY_STORAGE_KEYS.plugins, {
			installed: [...installedPluginIds],
			disabled: [...disabledPluginIds],
		});
	};

	function buildInstalledPluginsList() {
		const out: Array<Record<string, unknown>> = [];
		for (const item of ANTIGRAVITY_CATALOG_PLUGINS) {
			if (!installedPluginIds.has(item.id)) continue;
			out.push({
				name: item.displayName,
				path: `${WORKSPACE_DIR}/.gemini/antigravity/plugins/${item.id}`,
				disabled: disabledPluginIds.has(item.id),
				isBuiltin: Boolean(item.isBuiltin),
				description: item.description,
				logo: item.logo,
				installedFrom: {
					id: item.id,
					marketplace: item.marketplace,
					version: item.version,
				},
				skills: [],
				workflows: [],
				agents: [],
				rules: [],
				mcpServers: [],
				sidecars: [],
			});
		}
		return out;
	}

	function notifyPluginsChanged(): void {
		const plugins = buildInstalledPluginsList();
		for (const sink of pluginSinks) {
			sink({ plugins });
		}
	}

	const defaultAppState: Record<string, unknown> = {
		postOnboarding: {
			completedSteps: [
				'POST_ONBOARDING_STEP_TYPE_MANAGER_WELCOME',
				'POST_ONBOARDING_STEP_TYPE_USAGE_MODE',
				'POST_ONBOARDING_STEP_TYPE_AGENT_CONFIGURATION',
				'POST_ONBOARDING_STEP_TYPE_ADD_WORKSPACE',
			],
		},
		agentOnboardingCompleted: 'AGENT_ONBOARDING_STATE_COMPLETED',
		sidebarWorkspacesMigrated: true,
		userConfigMigrated: true,
		lastSelectedAgentModel: DEFAULT_MODEL_ENUM,
	};
	let jetboxAppState: Record<string, unknown> = deepMergeRecords(
		defaultAppState,
		readPersistedJson<Record<string, unknown>>(AGY_STORAGE_KEYS.appState, {})
	);

	let jetboxUserConfig: Record<string, unknown> = readPersistedJson<Record<string, unknown>>(
		AGY_STORAGE_KEYS.userConfig,
		{
			userSettings: {},
			plugins: {},
		}
	);

	let cloudUserSettings: Record<string, unknown> = deepMergeRecords(
		{
			telemetryEnabled: false,
			userDataCollectionForceDisabled: true,
			marketingEmailsEnabled: false,
			consumerTermsAccepted: true,
			gcpTermsAccepted: true,
		},
		readPersistedJson<Record<string, unknown>>(AGY_STORAGE_KEYS.cloudUserSettings, {})
	);

	let permissionSettings: Record<string, unknown> = deepMergeRecords(
		{
			globalPreset: 'PERMISSION_PRESET_AUTO',
			globalGrants: {},
		},
		readPersistedJson<Record<string, unknown>>(AGY_STORAGE_KEYS.permissionSettings, {})
	);

	let mendelOverrides: Record<string, boolean> = readPersistedJson<Record<string, boolean>>(
		AGY_STORAGE_KEYS.mendelOverrides,
		{}
	);

	function makeDefaultProjectRecord(projectId: string): Record<string, unknown> {
		const envId = 'local';
		return {
			id: projectId,
			name: projectId,
			backendType: 'BACKEND_TYPE_LOCAL',
			archived: false,
			projectResources: {
				resources: [{ folderUri: WORKSPACE_URI }],
			},
			environments: {
				environments: [
					{
						id: envId,
						name: 'Local',
						resources: {
							resources: [{ folderUri: WORKSPACE_URI }],
						},
					},
				],
			},
			projectConversations: {
				conversations: [],
			},
			updatedAt: new Date().toISOString(),
		};
	}

	const projects = new Map<string, Record<string, unknown>>();
	const persistedProjects = readPersistedJson<Record<string, Record<string, unknown>>>(
		AGY_STORAGE_KEYS.projects,
		{}
	);
	let prunedLegacy = false;
	for (const [id, proj] of Object.entries(persistedProjects)) {
		if (id === LEGACY_INVENTED_PROJECT_ID) {
			prunedLegacy = true;
			continue;
		}
		if (proj && typeof proj === 'object') {
			projects.set(id, { ...proj, id });
		}
	}
	if (prunedLegacy) {
		const cleaned: Record<string, Record<string, unknown>> = {};
		for (const [id, proj] of projects.entries()) {
			cleaned[id] = proj;
		}
		writePersistedJson(AGY_STORAGE_KEYS.projects, cleaned);
	}

	function persistProjects(): void {
		const obj: Record<string, Record<string, unknown>> = {};
		for (const [id, proj] of projects.entries()) {
			obj[id] = proj;
		}
		writePersistedJson(AGY_STORAGE_KEYS.projects, obj);
	}

	function notifyProjectsList(): void {
		const projectIds = [...projects.keys()];
		for (const sink of projectSinks) {
			sink({ projectList: { projectIds } });
		}
	}

	function notifyProjectUpdated(projectId: string): void {
		for (const sink of projectSinks) {
			sink({ projectUpdatedId: projectId });
		}
	}

	let signedIn = true;
	let activeLoginSession: {
		active: boolean;
		authUrl: string;
		mode: 'LOGIN_SESSION_MODE_LOOPBACK' | 'LOGIN_SESSION_MODE_AUTH_CODE';
		resolve?: (res: Record<string, unknown>) => void;
	} | null = null;

	let cascadeSeq = 1;

	function buildAuthResult(valid: boolean) {
		return {
			hasValidAuth: valid,
			uiMessage: valid ? '' : 'Sign in to connect your account',
			isGcpTos: false,
			projectId: 'vibeos-local',
			location: 'us-central1',
			grantedScopes: valid ? ['openid', 'email', 'profile'] : [],
			authMode: 'AUTH_MODE_PERSONAL_CONSUMER',
			licenseType: 'LICENSE_TYPE_CLASSIC',
		};
	}

	function notifyOAuthState(): void {
		const payload = { oauthStatus: { valid: signedIn, error: '' } };
		for (const sink of oauthSinks) sink(payload);
	}

	function buildProjectRecord(projectId: string) {
		const stored = projects.get(projectId) ?? makeDefaultProjectRecord(projectId);
		const envId = 'local';
		const conversations = [...cascades.values()]
			.filter((c) => c.projectId === projectId)
			.map((c) => ({
				conversationId: c.cascadeId,
				environmentId: envId,
			}));
		return {
			...stored,
			id: projectId,
			projectConversations: {
				conversations,
			},
			updatedAt: String(stored.updatedAt || new Date().toISOString()),
		};
	}

	function buildTrajectorySummary(session: CascadeSession) {
		return {
			summary: session.summary,
			stepCount: session.steps.length,
			lastModifiedTime: session.lastModifiedTime,
			trajectoryId: session.cascadeId,
			status: session.status,
			createdTime: session.createdTime,
			trajectoryMetadata: {
				projectId: session.projectId,
				...(session.annotations || {}),
			},
			workspaces: [
				{
					workspaceFolderAbsoluteUri: session.workspaceUri,
					gitRootAbsoluteUri: session.workspaceUri,
				},
			],
		};
	}

	function buildAllSummariesMap(): Record<string, ReturnType<typeof buildTrajectorySummary>> {
		const out: Record<string, ReturnType<typeof buildTrajectorySummary>> = {};
		for (const [id, session] of cascades.entries()) {
			out[id] = buildTrajectorySummary(session);
		}
		return out;
	}

	function buildAgentStateUpdate(session: CascadeSession) {
		const isIdle = session.status === 'CASCADE_RUN_STATUS_IDLE';
		return {
			update: {
				conversationId: session.cascadeId,
				trajectoryId: session.cascadeId,
				status: session.status,
				executableStatus: session.status,
				executorLoopStatus: session.status,
				fullyIdle: isIdle,
				mainTrajectoryUpdate: {
					status: session.status,
					fullyIdle: isIdle,
					stepsUpdate: {
						indices: session.steps.map((_, i) => i),
						steps: session.steps,
						totalLength: session.steps.length,
					},
				},
			},
		};
	}

	function notifyCascadeUpdate(session: CascadeSession): void {
		const sinks = agentStateSinks.get(session.cascadeId);
		if (sinks && sinks.size > 0) {
			const payload = buildAgentStateUpdate(session);
			for (const sink of sinks) sink(payload);
		}
		const summary = buildTrajectorySummary(session);
		for (const sink of jetboxSummarySinks) {
			sink({ updates: { [session.cascadeId]: summary } });
		}
		const allSummaries = buildAllSummariesMap();
		for (const sink of summarySinks) {
			sink({ trajectorySummaries: allSummaries });
		}
	}

	function extractUserPromptText(req: Record<string, unknown>): string {
		if (Array.isArray(req.items)) {
			const parts: string[] = [];
			for (const item of req.items) {
				if (item && typeof item === 'object') {
					const rec = item as Record<string, unknown>;
					if (typeof rec.text === 'string' && rec.text.trim()) {
						parts.push(rec.text.trim());
					}
				}
			}
			if (parts.length > 0) return parts.join('\n');
		}
		if (typeof req.userPrompt === 'string' && req.userPrompt.trim()) return req.userPrompt.trim();
		if (typeof req.text === 'string' && req.text.trim()) return req.text.trim();
		if (typeof req.message === 'string' && req.message.trim()) return req.message.trim();
		return 'Hello';
	}

	function resolvePuterModelId(raw: unknown): string {
		if (raw === null || raw === undefined) return '';
		if (typeof raw === 'number') {
			return ENUM_TO_PUTER_MODEL.get(String(raw)) || '';
		}
		if (typeof raw === 'string') {
			const trimmed = raw.trim();
			if (!trimmed) return '';
			return ENUM_TO_PUTER_MODEL.get(trimmed) || trimmed;
		}
		if (typeof raw === 'object') {
			const rec = raw as Record<string, unknown>;
			if (rec.model !== undefined) return resolvePuterModelId(rec.model);
			if (rec.value !== undefined) return resolvePuterModelId(rec.value);
		}
		return '';
	}

	function extractRequestedModel(req: Record<string, unknown>): string {
		const cfg = req.cascadeConfig as Record<string, unknown> | undefined;
		const plannerCfg = cfg?.plannerConfig as Record<string, unknown> | undefined;
		const resolved =
			resolvePuterModelId(plannerCfg?.requestedModel) ||
			resolvePuterModelId(req.requestedModel) ||
			resolvePuterModelId(req.model);
		return resolved || PUTER_DEFAULT_MODEL;
	}

	void listPuterModels().catch(() => {});

	function getModelConfigs(quota: PuterQuotaSnapshot) {
		return getAntigravityModels().map((m) => {
			const enumName = ensureModelEnum(m.id);
			const iconDetails = PROVIDER_ICONS[m.provider] || PROVIDER_ICONS.google;
			return {
				label: m.name,
				modelOrAlias: {
					model: enumName,
				},
				modelId: m.id,
				provider: mapProviderEnum(m.provider),
				disabled: false,
				supportsImages: Boolean(m.vision),
				isRecommended: true,
				description: `${m.provider.toUpperCase()} via Puter AI`,
				iconDetails,
				quotaInfo: {
					remainingFraction: quota.remainingFraction,
					resetTime: quota.resetTime,
				},
			};
		});
	}

	function getModelSorts() {
		return [
			{
				name: 'Recommended',
				groups: [
					{
						groupName: 'Puter AI Models',
						modelLabels: getAntigravityModels().map((m) => m.name),
					},
				],
			},
		];
	}

	function buildCascadeModelConfigData(quota: PuterQuotaSnapshot) {
		return {
			clientModelConfigs: getModelConfigs(quota),
			clientModelSorts: getModelSorts(),
			defaultOverrideModelConfig: {
				modelOrAlias: { model: DEFAULT_MODEL_ENUM },
				versionId: 'vibeos-2026',
			},
		};
	}

	function buildAvailableModelsResponse(quota: PuterQuotaSnapshot) {
		const allModels = getAntigravityModels();
		const models: Record<string, Record<string, unknown>> = {};
		for (const m of allModels) {
			const enumName = ensureModelEnum(m.id);
			models[m.id] = {
				displayName: m.name,
				supportsImages: Boolean(m.vision),
				recommended: true,
				maxTokens: m.maxInputTokens,
				maxOutputTokens: m.maxOutputTokens,
				disabled: false,
				description: `${m.provider.toUpperCase()} via Puter AI`,
				model: enumName,
				modelProvider: mapProviderEnum(m.provider),
				iconDetails: PROVIDER_ICONS[m.provider] || PROVIDER_ICONS.google,
				quotaInfo: {
					remainingFraction: quota.remainingFraction,
					resetTime: quota.resetTime,
				},
			};
		}
		return {
			response: {
				models,
				defaultAgentModelId: PUTER_DEFAULT_MODEL,
				agentModelSorts: [
					{
						displayName: 'Puter AI Models',
						groups: [
							{
								displayName: 'All Models',
								modelIds: allModels.map((m) => m.id),
							},
						],
					},
				],
			},
		};
	}

	function buildQuotaSummaryResponse(quota: PuterQuotaSnapshot) {
		const bucket = {
			bucketId: 'puter-monthly-allowance',
			displayName: quota.signedInToPuter ? 'Puter Account Monthly Allowance' : 'Puter AI Allowance',
			description: quota.summaryText,
			window: '30d',
			remainingFraction: quota.remainingFraction,
			resetTime: quota.resetTime,
		};
		const modelAvailabilities: Record<string, { state: string; explanation: string }> = {};
		for (const m of getAntigravityModels()) {
			modelAvailabilities[m.id] = {
				state: 'MODEL_AVAILABILITY_STATE_OPERATIONAL',
				explanation: quota.signedInToPuter
					? `Active (${quota.limitDisplay})`
					: 'Available via Puter AI',
			};
		}
		return {
			response: {
				description: quota.summaryText,
				buckets: [bucket],
				groups: [
					{
						displayName: 'Puter AI',
						description: quota.summaryText,
						buckets: [bucket],
					},
				],
				modelAvailabilities,
			},
		};
	}

	async function handleRpcFetch(
		pathWithQuery: string,
		init?: RequestInit,
		rawInput?: RequestInfo | URL
	): Promise<Response> {
		const pathOnly = pathWithQuery.split('?')[0] || '';
		const reqContentType = getContentType(init, rawInput);
		const bodyBytes = await readBodyBytes(init, rawInput);
		const req = decodeRequestPayload(bodyBytes, reqContentType);
		const method = pathOnly.split('/').filter(Boolean).pop() || pathOnly;

		// Simple HTTP endpoints
		if (pathOnly === '/csrf-token') {
			return new Response(JSON.stringify({ csrfToken: 'vibeos-antigravity-csrf' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json; charset=utf-8' },
			});
		}
		if (pathOnly === '/healthz') {
			return new Response('ok', { status: 200 });
		}

		// Server-streaming RPCs
		if (method === 'JetboxSubscribeToState') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				jetboxSinks.add(emit);
				emit({
					appState: jetboxAppState,
					userConfig: jetboxUserConfig,
				});
				return () => {
					jetboxSinks.delete(emit);
				};
			});
		}

		if (method === 'ProjectUpdatesStream') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				projectSinks.add(emit);
				emit({
					projectList: { projectIds: [...projects.keys()] },
				});
				return () => {
					projectSinks.delete(emit);
				};
			});
		}

		if (method === 'JetboxSubscribeToSummaries') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				jetboxSummarySinks.add(emit);
				emit({ updates: buildAllSummariesMap(), deletes: [] });
				return () => {
					jetboxSummarySinks.delete(emit);
				};
			});
		}

		if (method === 'StreamCascadeSummariesReactiveUpdates') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				summarySinks.add(emit);
				return () => {
					summarySinks.delete(emit);
				};
			});
		}

		if (method === 'JetboxSubscribeToOAuthState') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				oauthSinks.add(emit);
				emit({ oauthStatus: { valid: signedIn, error: '' } });
				return () => {
					oauthSinks.delete(emit);
				};
			});
		}

		if (method === 'SubscribeToMcpServerStates') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				mcpSinks.add(emit);
				void readMcpServerStates().then((states) => {
					emit({ states, isLoading: false });
				});
				return () => {
					mcpSinks.delete(emit);
				};
			});
		}

		if (method === 'SubscribeToSidecars') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				emit({ sidecars: [] });
				return () => {};
			});
		}

		if (method === 'SubscribeToPlugins') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				pluginSinks.add(emit);
				emit({ plugins: buildInstalledPluginsList() });
				return () => {
					pluginSinks.delete(emit);
				};
			});
		}

		if (
			method === 'WatchDirectory' ||
			method === 'SubscribeToAgentBrowserRequests' ||
			method === 'SubscribeToRemoteControlLocations' ||
			method === 'StreamCascadeReactiveUpdates'
		) {
			return createServerStreamResponse(reqContentType, init?.signal, () => () => {});
		}

		if (method === 'StreamAgentStateUpdates') {
			const conversationId = String(req.conversationId || req.cascadeId || '');
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				let set = agentStateSinks.get(conversationId);
				if (!set) {
					set = new Set();
					agentStateSinks.set(conversationId, set);
				}
				set.add(emit);
				const existing = cascades.get(conversationId);
				if (existing) {
					emit(buildAgentStateUpdate(existing));
				} else if (conversationId) {
					emit({
						update: {
							conversationId,
							trajectoryId: conversationId,
							status: 'CASCADE_RUN_STATUS_IDLE',
							executableStatus: 'CASCADE_RUN_STATUS_IDLE',
							executorLoopStatus: 'CASCADE_RUN_STATUS_IDLE',
							fullyIdle: true,
							mainTrajectoryUpdate: {
								status: 'CASCADE_RUN_STATUS_IDLE',
								fullyIdle: true,
								stepsUpdate: { indices: [], steps: [], totalLength: 0 },
							},
						},
					});
				}
				return () => {
					set?.delete(emit);
				};
			});
		}

		// Unary RPCs
		switch (method) {
			case 'HasAuthToken':
				return encodeUnaryResponse(
					{
						hasToken: signedIn,
						isGcpTos: false,
						projectId: 'vibeos-local',
						location: 'us-central1',
						licenseType: 'LICENSE_TYPE_CLASSIC',
					},
					reqContentType
				);

			case 'GetAuthStatus':
				return encodeUnaryResponse(
					{ authResult: buildAuthResult(signedIn) },
					reqContentType
				);

			case 'AuthLogout':
				signedIn = false;
				activeLoginSession = null;
				notifyOAuthState();
				return encodeUnaryResponse({}, reqContentType);

			case 'Login': {
				const authUrl =
					'https://accounts.google.com/o/oauth2/v2/auth' +
					'?client_id=antigravity-vibeos' +
					`&redirect_uri=${encodeURIComponent('antigravity://oauth-success')}` +
					'&response_type=code' +
					`&scope=${encodeURIComponent('openid email profile')}` +
					'&prompt=select_account';
				openExternal(authUrl);
				const loginPromise = new Promise<Record<string, unknown>>((resolve) => {
					activeLoginSession = {
						active: true,
						authUrl,
						mode: 'LOGIN_SESSION_MODE_LOOPBACK',
						resolve,
					};
				});
				const result = await loginPromise;
				return encodeUnaryResponse(result, reqContentType);
			}

			case 'GetLoginSession':
				return encodeUnaryResponse(
					{
						active: Boolean(activeLoginSession?.active),
						authUrl: activeLoginSession?.authUrl || '',
						mode: activeLoginSession?.mode || 'LOGIN_SESSION_MODE_UNSPECIFIED',
					},
					reqContentType
				);

			case 'SwitchLoginToAuthCode': {
				if (activeLoginSession) {
					activeLoginSession.mode = 'LOGIN_SESSION_MODE_AUTH_CODE';
					if (req.openBrowser && activeLoginSession.authUrl) {
						openExternal(activeLoginSession.authUrl);
					}
				}
				return encodeUnaryResponse(
					{
						active: Boolean(activeLoginSession?.active),
						authUrl: activeLoginSession?.authUrl || '',
						mode: activeLoginSession?.mode || 'LOGIN_SESSION_MODE_AUTH_CODE',
					},
					reqContentType
				);
			}

			case 'SubmitLoginAuthCode': {
				const code = String(req.code || '').trim();
				if (!code) {
					return encodeUnaryResponse(
						{ accepted: false, retryError: 'Please enter an authorization code.' },
						reqContentType
					);
				}
				signedIn = true;
				notifyOAuthState();
				fireDeepLink(`antigravity://oauth-success?code=${encodeURIComponent(code)}`);
				if (activeLoginSession?.resolve) {
					const fn = activeLoginSession.resolve;
					activeLoginSession = null;
					fn({ authResult: buildAuthResult(true) });
				}
				return encodeUnaryResponse({ accepted: true, retryError: '' }, reqContentType);
			}

			case 'CancelLogin': {
				if (activeLoginSession?.resolve) {
					const fn = activeLoginSession.resolve;
					activeLoginSession = null;
					fn({ authResult: buildAuthResult(signedIn) });
				} else {
					activeLoginSession = null;
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'GetUserStatus': {
				const quota = await fetchPuterQuotaSnapshot();
				return encodeUnaryResponse(
					{
						userStatus: {
							name: VIBEOS_DEMO_USER.name,
							email: '',
							profilePictureUrl: '/electron-apps/antigravity/icon.png',
							disableTelemetry: true,
							userDataCollectionForceDisabled: true,
							userTier: {
								id: VIBEOS_DEMO_USER.tier,
								name: `Google AI ${VIBEOS_DEMO_USER.planLabel}`,
								description: VIBEOS_DEMO_USER.planLabel,
							},
							planStatus: {
								planInfo: {
									teamsTier: 'TEAMS_TIER_PRO',
									planName: VIBEOS_DEMO_USER.planLabel,
									hasAutocompleteFastMode: true,
									allowStickyPremiumModels: true,
									cascadeWebSearchEnabled: true,
									canCustomizeAppIcon: true,
								},
								availablePromptCredits: Math.round(quota.remainingFraction * 100000),
								availableFlowCredits: Math.round(quota.remainingFraction * 100000),
							},
							cascadeModelConfigData: buildCascadeModelConfigData(quota),
						},
					},
					reqContentType
				);
			}

			case 'GetCascadeModelConfigData': {
				const quota = await fetchPuterQuotaSnapshot();
				return encodeUnaryResponse(buildCascadeModelConfigData(quota), reqContentType);
			}

			case 'GetCascadeModelConfigs': {
				const quota = await fetchPuterQuotaSnapshot();
				return encodeUnaryResponse(buildCascadeModelConfigData(quota), reqContentType);
			}

			case 'GetAvailableModels': {
				const quota = await fetchPuterQuotaSnapshot();
				return encodeUnaryResponse(buildAvailableModelsResponse(quota), reqContentType);
			}

			case 'ListAvailableModels': {
				return encodeUnaryResponse(
					{
						models: getAntigravityModels().map((m) => ({
							id: m.id,
							label: m.name,
						})),
					},
					reqContentType
				);
			}

			case 'RetrieveUserQuotaSummary': {
				const quota = await fetchPuterQuotaSnapshot();
				return encodeUnaryResponse(buildQuotaSummaryResponse(quota), reqContentType);
			}

			case 'GetLoadCodeAssist': {
				const tier = {
					id: VIBEOS_DEMO_USER.tier,
					name: `Puter AI ${VIBEOS_DEMO_USER.planLabel}`,
					description: 'Powered by Puter AI in vibeOS',
					isDefault: true,
				};
				return encodeUnaryResponse(
					{
						response: {
							currentTier: tier,
							allowedTiers: [tier],
							cloudaicompanionProject: 'vibeos-local',
						},
					},
					reqContentType
				);
			}

			case 'GetLocalUserInfo':
				return encodeUnaryResponse(
					{
						username: 'user',
						homeDirUri: WORKSPACE_URI,
					},
					reqContentType
				);

			case 'GetServerConfiguration':
				return encodeUnaryResponse(
					{
						config: {
							sandboxAvailable: false,
							sidecars: { enabled: true, allowAll: true },
						},
					},
					reqContentType
				);

			case 'ListLicenses':
				return encodeUnaryResponse(
					{
						licenses: [
							{
								id: 'vibeos-ultra',
								name: `Google AI ${VIBEOS_DEMO_USER.planLabel}`,
								tierDisplayName: VIBEOS_DEMO_USER.planLabel,
								selected: true,
							},
						],
					},
					reqContentType
				);

			case 'GetMendelFlags':
				return encodeUnaryResponse(
					{
						experimentConfig: {
							experiments: ENABLED_MENDEL_FLAGS.map((keyString) => ({
								keyString,
								disabled: mendelOverrides[keyString] === false,
							})),
						},
					},
					reqContentType
				);

			case 'SetMendelFlagOverrides': {
				const overrides = req.overrides as Record<string, unknown> | undefined;
				if (overrides && typeof overrides === 'object') {
					for (const [k, v] of Object.entries(overrides)) {
						mendelOverrides[k] = Boolean(v);
					}
					writePersistedJson(AGY_STORAGE_KEYS.mendelOverrides, mendelOverrides);
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'GetUpdateStatus':
				return encodeUnaryResponse({ updateAvailable: false, currentVersion: '2.38.0' }, reqContentType);

			case 'GetCascadeNuxes':
				return encodeUnaryResponse({ nuxes: [] }, reqContentType);

			case 'GetRemoteUserCredentialsConfig':
				return encodeUnaryResponse({}, reqContentType);

			case 'ListProjects':
				return encodeUnaryResponse({ projectIds: [...projects.keys()] }, reqContentType);

			case 'ReadProjects': {
				const requestedIds = Array.isArray(req.projectIds)
					? req.projectIds.map(String).filter(Boolean)
					: Array.isArray(req.ids)
						? req.ids.map(String).filter(Boolean)
						: [...projects.keys()];
				const found: Array<Record<string, unknown>> = [];
				const notFoundIds: string[] = [];
				for (const id of requestedIds) {
					if (projects.has(id)) {
						found.push(buildProjectRecord(id));
					} else {
						notFoundIds.push(id);
					}
				}
				return encodeUnaryResponse(
					{
						projects: found,
						notFoundIds,
						failedIds: [],
					},
					reqContentType
				);
			}

			case 'CreateScratchProjectFolder': {
				const rawName = String(req.name || 'scratch-project').trim();
				const slug =
					rawName
						.toLowerCase()
						.replace(/[^a-z0-9._-]+/g, '-')
						.replace(/^-+|-+$/g, '') || `project-${Date.now().toString(36)}`;
				const dir = `${WORKSPACE_DIR}/projects/${slug}`;
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => {});
				const readmePath = `${dir}/README.md`;
				try {
					await fsPromises.stat(readmePath);
				} catch {
					await fsPromises
						.writeFile(readmePath, `# ${rawName || slug}\n\nCreated in Antigravity.\n`, 'utf8')
						.catch(() => {});
				}
				return encodeUnaryResponse(
					{
						folderUri: fsPathToUri(dir),
						isGitRepo: false,
						errorMessage: '',
					},
					reqContentType
				);
			}

			case 'CreateProject': {
				const incoming =
					req.project && typeof req.project === 'object'
						? { ...(req.project as Record<string, unknown>) }
						: {};
				const id = String(incoming.id || `project-${Date.now().toString(36)}`);
				const name = String(incoming.name || 'New Project').trim() || 'New Project';
				const slug =
					name
						.toLowerCase()
						.replace(/[^a-z0-9._-]+/g, '-')
						.replace(/^-+|-+$/g, '') || id;
				const defaultUri = fsPathToUri(`${WORKSPACE_DIR}/projects/${slug}`);
				const existingResources = (incoming.projectResources as Record<string, unknown> | undefined)
					?.resources;
				const projectRecord: Record<string, unknown> = {
					...makeDefaultProjectRecord(id),
					...incoming,
					id,
					name,
					archived: Boolean(incoming.archived),
					projectResources:
						Array.isArray(existingResources) && existingResources.length > 0
							? incoming.projectResources
							: { resources: [{ folderUri: defaultUri }] },
					environments:
						incoming.environments && typeof incoming.environments === 'object'
							? incoming.environments
							: {
									environments: [
										{
											id: 'local',
											name: 'Local',
											resources: { resources: [{ folderUri: defaultUri }] },
										},
									],
								},
					updatedAt: new Date().toISOString(),
				};
				await ensureProjectDirsAndFiles(projectRecord, req.files);
				projects.set(id, projectRecord);
				persistProjects();
				notifyProjectsList();
				notifyProjectUpdated(id);
				return encodeUnaryResponse({ project: buildProjectRecord(id) }, reqContentType);
			}

			case 'UpdateProject': {
				const incoming =
					req.project && typeof req.project === 'object'
						? { ...(req.project as Record<string, unknown>) }
						: {};
				const id = String(incoming.id || req.projectId || '').trim();
				if (!id) {
					return encodeUnaryResponse({}, reqContentType);
				}
				const prev = projects.get(id) ?? makeDefaultProjectRecord(id);
				const updated: Record<string, unknown> = {
					...prev,
					...incoming,
					id,
					updatedAt: new Date().toISOString(),
				};
				await ensureProjectDirsAndFiles(updated, req.files);
				projects.set(id, updated);
				persistProjects();
				notifyProjectUpdated(id);
				notifyProjectsList();
				return encodeUnaryResponse({ project: buildProjectRecord(id) }, reqContentType);
			}

			case 'DeleteProject': {
				const id = String(req.id || req.projectId || '').trim();
				if (id) {
					projects.delete(id);
					persistProjects();
					notifyProjectsList();
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'AddEnvironmentToProject': {
				const projectId = String(req.projectId || '').trim();
				if (!projectId) {
					return encodeUnaryResponse({}, reqContentType);
				}
				const env =
					req.environment && typeof req.environment === 'object'
						? (req.environment as Record<string, unknown>)
						: null;
				const existing = projects.get(projectId) ?? makeDefaultProjectRecord(projectId);
				if (env) {
					const envsObj = (existing.environments as Record<string, unknown> | undefined) || {};
					const list = Array.isArray(envsObj.environments) ? [...envsObj.environments] : [];
					const envId = String(env.id || `env-${Date.now().toString(36)}`);
					const idx = list.findIndex(
						(item) => item && typeof item === 'object' && (item as Record<string, unknown>).id === envId
					);
					if (idx >= 0) {
						list[idx] = { ...env, id: envId };
					} else {
						list.push({ ...env, id: envId });
					}
					existing.environments = { environments: list };
					existing.updatedAt = new Date().toISOString();
					await ensureProjectDirsAndFiles(existing, undefined);
					projects.set(projectId, existing);
					persistProjects();
					notifyProjectUpdated(projectId);
				}
				return encodeUnaryResponse({ project: buildProjectRecord(projectId) }, reqContentType);
			}

			case 'MoveConversationToProject': {
				const cascadeId = String(req.conversationId || req.cascadeId || '');
				const targetProjectId = String(req.projectId || req.targetProjectId || '').trim();
				const session = cascades.get(cascadeId);
				if (session) {
					const prevProjectId = session.projectId;
					session.projectId = targetProjectId;
					const targetProj = projects.get(targetProjectId);
					if (targetProj) {
						const uris = extractFolderUrisFromProject(targetProj);
						if (uris.length > 0) session.workspaceUri = uris[0];
					}
					notifyCascadeUpdate(session);
					if (prevProjectId && prevProjectId !== targetProjectId) {
						notifyProjectUpdated(prevProjectId);
					}
					notifyProjectUpdated(targetProjectId);
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'ValidateProject':
				return encodeUnaryResponse(
					{ authResult: buildAuthResult(signedIn) },
					reqContentType
				);

			case 'CreateWorktree': {
				const wtName = String(req.worktreeName || `worktree-${Date.now().toString(36)}`).trim();
				const slug = wtName.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'worktree';
				const dir = `${WORKSPACE_DIR}/projects/${slug}`;
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => {});
				return encodeUnaryResponse({ worktreeDirUri: fsPathToUri(dir) }, reqContentType);
			}

			case 'CloneGitHubRepo': {
				const repoSlug = String(req.repoSlug || 'repo').trim();
				const repoName = repoSlug.split('/').filter(Boolean).pop() || 'repo';
				const parentDir = req.parentDirUri
					? uriToFsPath(req.parentDirUri)
					: `${WORKSPACE_DIR}/projects`;
				const dir = `${parentDir}/${repoName}`;
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => {});
				await fsPromises
					.writeFile(`${dir}/README.md`, `# ${repoSlug}\n`, 'utf8')
					.catch(() => {});
				return encodeUnaryResponse({ folderUri: fsPathToUri(dir) }, reqContentType);
			}

			case 'FetchUserInfo':
				return encodeUnaryResponse(
					{
						userSettings: cloudUserSettings,
					},
					reqContentType
				);

			case 'SetUserInfo': {
				if (req.userSettings && typeof req.userSettings === 'object') {
					cloudUserSettings = deepMergeRecords(
						cloudUserSettings,
						req.userSettings as Record<string, unknown>
					);
					writePersistedJson(AGY_STORAGE_KEYS.cloudUserSettings, cloudUserSettings);
				}
				return encodeUnaryResponse({ userSettings: cloudUserSettings }, reqContentType);
			}

			case 'GetPermissionSettings':
				return encodeUnaryResponse(permissionSettings, reqContentType);

			case 'UpdatePermissionSettings': {
				const nextPreset = req.preset ?? req.globalPreset;
				const nextGrants = req.grants ?? req.globalGrants;
				if (nextPreset !== undefined) {
					permissionSettings = { ...permissionSettings, globalPreset: nextPreset };
				}
				if (nextGrants && typeof nextGrants === 'object') {
					permissionSettings = {
						...permissionSettings,
						globalGrants: deepMergeRecords(
							(permissionSettings.globalGrants as Record<string, unknown>) || {},
							nextGrants as Record<string, unknown>
						),
					};
				}
				writePersistedJson(AGY_STORAGE_KEYS.permissionSettings, permissionSettings);
				return encodeUnaryResponse(permissionSettings, reqContentType);
			}

			case 'DeleteAllUserData': {
				cascades.clear();
				projects.clear();
				jetboxAppState = { ...defaultAppState };
				jetboxUserConfig = { userSettings: {}, plugins: {} };
				persistProjects();
				writePersistedJson(AGY_STORAGE_KEYS.appState, jetboxAppState);
				writePersistedJson(AGY_STORAGE_KEYS.userConfig, jetboxUserConfig);
				for (const sink of jetboxSinks) {
					sink({ appState: jetboxAppState, userConfig: jetboxUserConfig });
				}
				notifyProjectsList();
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'GetMcpServerStates': {
				const states = await readMcpServerStates();
				return encodeUnaryResponse({ states, isLoading: false }, reqContentType);
			}

			case 'RefreshMcpServers': {
				const states = await readMcpServerStates();
				for (const sink of mcpSinks) {
					sink({ states, isLoading: false });
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'ToggleMcpServer': {
				const serverName = String(req.serverName || req.name || '').trim();
				if (serverName) {
					try {
						const raw = await fsPromises.readFile(MCP_CONFIG_PATH, 'utf8');
						const parsed = JSON.parse(raw) as Record<string, unknown>;
						const servers = parsed?.mcpServers as Record<string, Record<string, unknown>> | undefined;
						if (servers && servers[serverName]) {
							const nextDisabled =
								typeof req.disabled === 'boolean'
									? req.disabled
									: typeof req.enabled === 'boolean'
										? !req.enabled
										: !Boolean(servers[serverName].disabled);
							servers[serverName].disabled = nextDisabled;
							await fsPromises.writeFile(MCP_CONFIG_PATH, JSON.stringify(parsed, null, 2), 'utf8');
						}
					} catch {
						// Ignore missing config file.
					}
				}
				const states = await readMcpServerStates();
				for (const sink of mcpSinks) {
					sink({ states, isLoading: false });
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'ListMcpResources':
				return encodeUnaryResponse({ resources: [] }, reqContentType);

			case 'RecordAnalyticsEvent':
			case 'RecordError':
			case 'FetchAdminControls':
			case 'GetCustomizationStates':
			case 'GetRemoteControlInfo':
				return encodeUnaryResponse({}, reqContentType);

			case 'GetAllPlugins':
				return encodeUnaryResponse({ plugins: buildInstalledPluginsList() }, reqContentType);

			case 'GetPlugin': {
				const rawId = String(req.pluginId || '').trim();
				const plugins = buildInstalledPluginsList();
				const found =
					plugins.find(
						(p) =>
							p.path === rawId ||
							(p.installedFrom as { id?: string } | undefined)?.id === rawId ||
							String(p.path || '').endsWith(`/${rawId}`)
					) || plugins[0];
				return encodeUnaryResponse({ plugin: found ?? null }, reqContentType);
			}

			case 'GetMarketplaceFeatured': {
				const customizations = ANTIGRAVITY_CATALOG_PLUGINS.map(toMarketplaceCustomization);
				return encodeUnaryResponse(
					{
						featured: [
							{
								id: 'featured-antigravity',
								eyebrow: 'Featured',
								memberIds: ['local-shell-fs', 'github', 'cloudflare', 'google-workspace', 'figma', 'chrome-devtools'],
							},
						],
						customizations,
					},
					reqContentType
				);
			}

			case 'SearchMarketplace': {
				const query = String(req.query || '').trim().toLowerCase();
				const groupId = String(req.groupId || '').trim();
				let filtered = [...ANTIGRAVITY_CATALOG_PLUGINS];
				if (groupId) {
					filtered = filtered.filter((p) => p.category === groupId);
				}
				if (query) {
					filtered = filtered.filter(
						(p) =>
							p.displayName.toLowerCase().includes(query) ||
							p.description.toLowerCase().includes(query) ||
							p.id.toLowerCase().includes(query) ||
							p.tags.some((t) => t.toLowerCase().includes(query))
					);
				}
				const customizations = filtered.map(toMarketplaceCustomization);
				const groups = query || groupId
					? []
					: ANTIGRAVITY_MARKETPLACE_GROUPS.map((g) => ({
							id: g.id,
							displayName: g.displayName,
							description: g.description,
							memberIds: [...g.memberIds],
							nextPageToken: '',
						}));
				const matchingBundles = query
					? ANTIGRAVITY_MARKETPLACE_BUNDLES.filter(
							(b) =>
								b.displayName.toLowerCase().includes(query) ||
								b.description.toLowerCase().includes(query)
						)
					: [];
				return encodeUnaryResponse(
					{
						customizations,
						groups,
						bundles: matchingBundles,
						bundleCustomizations: ANTIGRAVITY_CATALOG_PLUGINS.map(toMarketplaceCustomization),
						nextPageToken: '',
					},
					reqContentType
				);
			}

			case 'GetMarketplaceCustomization': {
				const id = String(req.id || '').trim();
				const found =
					ANTIGRAVITY_CATALOG_PLUGINS.find((p) => p.id === id) ||
					ANTIGRAVITY_CATALOG_PLUGINS[0];
				return encodeUnaryResponse(
					{ customization: toMarketplaceCustomization(found) },
					reqContentType
				);
			}

			case 'GetMarketplaceBundles': {
				const ids = Array.isArray(req.ids) ? req.ids.map(String) : [];
				const bundles =
					ids.length > 0
						? ANTIGRAVITY_MARKETPLACE_BUNDLES.filter((b) => ids.includes(b.id))
						: [...ANTIGRAVITY_MARKETPLACE_BUNDLES];
				return encodeUnaryResponse(
					{
						bundles,
						customizations: ANTIGRAVITY_CATALOG_PLUGINS.map(toMarketplaceCustomization),
					},
					reqContentType
				);
			}

			case 'InstallCustomization': {
				const id = String(req.id || '').trim();
				const bundle = ANTIGRAVITY_MARKETPLACE_BUNDLES.find((b) => b.id === id);
				const memberInstallDirs: string[] = [];
				if (bundle) {
					for (const memberId of bundle.memberIds) {
						installedPluginIds.add(memberId);
						disabledPluginIds.delete(memberId);
						memberInstallDirs.push(`${WORKSPACE_DIR}/.gemini/antigravity/plugins/${memberId}`);
					}
				} else if (id) {
					installedPluginIds.add(id);
					disabledPluginIds.delete(id);
				}
				persistPluginsState();
				notifyPluginsChanged();
				return encodeUnaryResponse(
					{
						success: true,
						installDir: id ? `${WORKSPACE_DIR}/.gemini/antigravity/plugins/${id}` : '',
						memberInstallDirs,
					},
					reqContentType
				);
			}

			case 'IncludeBundleMember': {
				const memberId = String(req.memberCustomizationId || '').trim();
				if (memberId) {
					installedPluginIds.add(memberId);
					disabledPluginIds.delete(memberId);
					persistPluginsState();
					notifyPluginsChanged();
				}
				return encodeUnaryResponse(
					{
						success: true,
						installDir: memberId ? `${WORKSPACE_DIR}/.gemini/antigravity/plugins/${memberId}` : '',
					},
					reqContentType
				);
			}

			case 'DeletePlugin': {
				const rawId = String(req.pluginId || '').trim();
				const slug = rawId.split('/').filter(Boolean).pop() || rawId;
				installedPluginIds.delete(slug);
				disabledPluginIds.delete(slug);
				persistPluginsState();
				notifyPluginsChanged();
				return encodeUnaryResponse({ success: true }, reqContentType);
			}

			case 'GetAllSkills':
			case 'ListRemotePlugins':
			case 'ListContextProviders':
			case 'WarmUpEnvironment':
			case 'GetAllWorkflows':
			case 'ListMcpPrompts':
			case 'GetSlashCommands':
			case 'GetAllRules':
			case 'GetAgentScripts':
				return encodeUnaryResponse({}, reqContentType);

			case 'ReadProject': {
				const pid = String(req.projectId || req.id || '').trim();
				return encodeUnaryResponse(
					{ project: pid && projects.has(pid) ? buildProjectRecord(pid) : null },
					reqContentType
				);
			}

			case 'GetWorkspaceInfos':
				return encodeUnaryResponse(
					{
						homeDirPath: WORKSPACE_DIR,
						workspaceInfos: [
							{
								workspaceUri: WORKSPACE_URI,
								gitRootUri: WORKSPACE_URI,
							},
						],
					},
					reqContentType
				);

			case 'GetProjectTrustStatus':
				return encodeUnaryResponse({ trusted: true, status: 'TRUSTED' }, reqContentType);

			case 'SetWorkspaceTrust':
				return encodeUnaryResponse({ trusted: true }, reqContentType);

			case 'ResolveFolder': {
				const fsPath = uriToFsPath(req.folderUri || req.uri || req.path || WORKSPACE_URI);
				await fsPromises.mkdir(fsPath, { recursive: true }).catch(() => {});
				return encodeUnaryResponse(
					{
						uri: fsPathToUri(fsPath),
						exists: true,
						isDirectory: true,
						resourceType: 1,
					},
					reqContentType
				);
			}

			case 'GetRepoInfos':
				return encodeUnaryResponse({ repos: [], repoInfos: [] }, reqContentType);

			case 'JetboxReadAppState':
				return encodeUnaryResponse({ appState: jetboxAppState }, reqContentType);

			case 'JetboxReadUserConfig':
				return encodeUnaryResponse({ userConfig: jetboxUserConfig }, reqContentType);

			case 'JetboxWriteState': {
				let pluginChanged = false;
				const applyPluginMap = (pluginMap: Record<string, { enabled?: boolean }> | undefined): void => {
					if (!pluginMap || typeof pluginMap !== 'object') return;
					for (const [key, cfg] of Object.entries(pluginMap)) {
						const slug = key.split('/').filter(Boolean).pop() || key;
						if (cfg && typeof cfg.enabled === 'boolean') {
							if (cfg.enabled) {
								disabledPluginIds.delete(slug);
							} else {
								disabledPluginIds.add(slug);
							}
							pluginChanged = true;
						}
					}
				};

				if (req.appState && typeof req.appState === 'object') {
					const incoming = req.appState as Record<string, unknown>;
					jetboxAppState = deepMergeRecords(jetboxAppState, incoming);
					writePersistedJson(AGY_STORAGE_KEYS.appState, jetboxAppState);
					const nestedCfg = incoming.userConfig as Record<string, unknown> | undefined;
					applyPluginMap(nestedCfg?.plugins as Record<string, { enabled?: boolean }> | undefined);
				}
				if (req.userConfig && typeof req.userConfig === 'object') {
					const incomingCfg = req.userConfig as Record<string, unknown>;
					jetboxUserConfig = deepMergeRecords(jetboxUserConfig, incomingCfg);
					writePersistedJson(AGY_STORAGE_KEYS.userConfig, jetboxUserConfig);
					applyPluginMap(incomingCfg.plugins as Record<string, { enabled?: boolean }> | undefined);
				}
				if (pluginChanged) {
					persistPluginsState();
					notifyPluginsChanged();
				}
				for (const sink of jetboxSinks) {
					sink({ appState: jetboxAppState, userConfig: jetboxUserConfig });
				}
				return encodeUnaryResponse(
					{ appState: jetboxAppState, userConfig: jetboxUserConfig },
					reqContentType
				);
			}

			case 'ReadDir': {
				const target = uriToFsPath(req.uri || req.dirUri || req.path);
				try {
					const entries = await fsPromises.readdir(target, { withFileTypes: true });
					return encodeUnaryResponse(
						{
							entries: entries.map((e) => ({
								name: e.name,
								uri: fsPathToUri(target === '/' ? `/${e.name}` : `${target}/${e.name}`),
								isDirectory: e.isDirectory(),
								isFile: e.isFile(),
							})),
						},
						reqContentType
					);
				} catch {
					return encodeUnaryResponse({ entries: [] }, reqContentType);
				}
			}

			case 'StatUri': {
				const target = uriToFsPath(req.uri || req.path);
				try {
					const st = await fsPromises.stat(target);
					return encodeUnaryResponse(
						{
							exists: true,
							isDirectory: st.isDirectory(),
							isFile: st.isFile(),
							fileType: st.isDirectory() ? 2 : 1,
							size: st.size ?? 0,
						},
						reqContentType
					);
				} catch {
					return encodeUnaryResponse({ exists: false, isDirectory: false, isFile: false }, reqContentType);
				}
			}

			case 'ReadFile': {
				const target = uriToFsPath(req.uri || req.path);
				try {
					const content = await fsPromises.readFile(target, 'utf8');
					return encodeUnaryResponse({ content, exists: true }, reqContentType);
				} catch {
					return encodeUnaryResponse({ content: '', exists: false }, reqContentType);
				}
			}

			case 'WriteFile': {
				const target = uriToFsPath(req.uri || req.path);
				const content = typeof req.content === 'string' ? req.content : '';
				const parentDir = target.slice(0, target.lastIndexOf('/')) || WORKSPACE_DIR;
				await fsPromises.mkdir(parentDir, { recursive: true }).catch(() => {});
				await fsPromises.writeFile(target, content, 'utf8').catch(() => {});
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'DeleteFile': {
				const target = uriToFsPath(req.uri || req.path);
				await fsPromises.rm(target, { recursive: true, force: true }).catch(() => {});
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'RenameFile': {
				const from = uriToFsPath(req.sourceUri || req.oldUri || req.from);
				const to = uriToFsPath(req.destinationUri || req.newUri || req.to);
				await fsPromises.rename(from, to).catch(() => {});
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'SearchFiles': {
				const root = uriToFsPath(req.workspaceUri || req.uri || WORKSPACE_DIR);
				const query = String(req.query || '').trim().toLowerCase();
				const results: Array<{ uri: string; path: string; name: string }> = [];
				const walk = async (dir: string, depth: number): Promise<void> => {
					if (depth > 4 || results.length >= 60) return;
					try {
						const entries = await fsPromises.readdir(dir, { withFileTypes: true });
						for (const e of entries) {
							if (results.length >= 60) break;
							const full = dir === '/' ? `/${e.name}` : `${dir}/${e.name}`;
							if (e.isDirectory()) {
								if (!e.name.startsWith('.')) await walk(full, depth + 1);
							} else if (!query || e.name.toLowerCase().includes(query) || full.toLowerCase().includes(query)) {
								results.push({ uri: fsPathToUri(full), path: full, name: e.name });
							}
						}
					} catch {
						// Ignore unreadable directories.
					}
				};
				await walk(root, 0);
				return encodeUnaryResponse({ files: results, results }, reqContentType);
			}

			case 'UpdateConversationAnnotations': {
				const ids = Array.isArray(req.cascadeIds)
					? req.cascadeIds.map(String)
					: req.cascadeId
						? [String(req.cascadeId)]
						: [];
				const annotations =
					req.annotations && typeof req.annotations === 'object'
						? (req.annotations as Record<string, unknown>)
						: {};
				const merge = req.mergeAnnotations !== false;
				for (const id of ids) {
					const session = cascades.get(id);
					if (!session) continue;
					session.annotations = merge
						? { ...(session.annotations || {}), ...annotations }
						: { ...annotations };
					if (typeof annotations.title === 'string' && annotations.title.trim()) {
						session.summary = annotations.title.trim();
					}
					if (typeof annotations.projectId === 'string' && annotations.projectId) {
						session.projectId = annotations.projectId;
					}
					session.lastModifiedTime = new Date().toISOString();
					notifyCascadeUpdate(session);
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'CreateDirectory': {
				const target = uriToFsPath(req.uri || req.path);
				await fsPromises.mkdir(target, { recursive: true }).catch(() => {});
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'RunCommand': {
				const cmd = String(req.commandLine || req.command || '');
				const cwd = uriToFsPath(req.cwd || WORKSPACE_DIR);
				try {
					const hostBridge =
						typeof window !== 'undefined' ? window.__vibeosIdeHostBridge : undefined;
					const res =
						hostBridge && typeof hostBridge.execCommand === 'function'
							? await hostBridge.execCommand(cmd, cwd)
							: await (await getKernel()).exec(cmd, { cwd });
					return encodeUnaryResponse(
						{
							exitCode: res.exitCode,
							stdout: res.stdout,
							stderr: res.stderr,
							combinedOutput: [res.stdout, res.stderr].filter(Boolean).join('\n'),
						},
						reqContentType
					);
				} catch (err) {
					return encodeUnaryResponse(
						{ exitCode: 1, stderr: String(err) },
						reqContentType
					);
				}
			}

			case 'GetAllCascadeTrajectories':
				return encodeUnaryResponse(
					{ trajectorySummaries: buildAllSummariesMap() },
					reqContentType
				);

			case 'StartCascade': {
				const cascadeId =
					typeof req.cascadeId === 'string' && req.cascadeId
						? req.cascadeId
						: `vibeos-cascade-${Date.now().toString(36)}-${cascadeSeq++}`;
				const now = new Date().toISOString();
				const workspaceUri = String(
					(Array.isArray(req.workspaceUris) && req.workspaceUris[0]) || WORKSPACE_URI
				);
				let projectId = String(req.projectId || '').trim();
				if (!projectId) {
					for (const [pid, proj] of projects.entries()) {
						if (extractFolderUrisFromProject(proj).includes(workspaceUri)) {
							projectId = pid;
							break;
						}
					}
				}
				if (!projectId) {
					projectId = projects.keys().next().value || '';
				}
				const session: CascadeSession = {
					cascadeId,
					summary: 'New conversation',
					createdTime: now,
					lastModifiedTime: now,
					status: 'CASCADE_RUN_STATUS_IDLE',
					workspaceUri,
					projectId,
					steps: [],
					messages: [],
				};
				cascades.set(cascadeId, session);
				notifyCascadeUpdate(session);
				if (projectId) notifyProjectUpdated(projectId);
				return encodeUnaryResponse(
					{
						cascadeId,
						projectEnvInfo: {
							environmentId: 'local',
							workspaceUris: [workspaceUri],
						},
					},
					reqContentType
				);
			}

			case 'RequestAgentStatePageUpdate': {
				const conversationId = String(req.conversationId || '');
				const session = cascades.get(conversationId);
				if (session) {
					notifyCascadeUpdate(session);
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'GetCascadeTrajectory': {
				const cascadeId = String(req.cascadeId || '');
				const session = cascades.get(cascadeId);
				if (!session) {
					return encodeUnaryResponse(
						{
							trajectory: { cascadeId, trajectoryId: cascadeId, steps: [], generatorMetadata: [] },
							status: 'CASCADE_RUN_STATUS_IDLE',
							numTotalSteps: 0,
							numTotalGeneratorMetadata: 0,
						},
						reqContentType
					);
				}
				return encodeUnaryResponse(
					{
						trajectory: {
							cascadeId: session.cascadeId,
							trajectoryId: session.cascadeId,
							steps: session.steps,
							generatorMetadata: [],
						},
						status: session.status,
						numTotalSteps: session.steps.length,
						numTotalGeneratorMetadata: 0,
					},
					reqContentType
				);
			}

			case 'GetCascadeTrajectorySteps': {
				const cascadeId = String(req.cascadeId || '');
				const offset = Number(req.stepOffset || 0);
				const session = cascades.get(cascadeId);
				return encodeUnaryResponse(
					{ steps: session ? session.steps.slice(offset) : [] },
					reqContentType
				);
			}

			case 'GetCascadeTrajectoryGeneratorMetadata':
				return encodeUnaryResponse({ generatorMetadata: [] }, reqContentType);

			case 'SendUserCascadeMessage': {
				const cascadeId = String(req.cascadeId || '');
				let session = cascades.get(cascadeId);
				if (!session) {
					const now = new Date().toISOString();
					session = {
						cascadeId: cascadeId || `vibeos-cascade-${Date.now().toString(36)}`,
						summary: 'Conversation',
						createdTime: now,
						lastModifiedTime: now,
						status: 'CASCADE_RUN_STATUS_IDLE',
						workspaceUri: WORKSPACE_URI,
						projectId: projects.keys().next().value || '',
						steps: [],
						messages: [],
					};
					cascades.set(session.cascadeId, session);
				}

				const promptText = extractUserPromptText(req);
				const model = extractRequestedModel(req);
				const generatorModelEnum = PUTER_MODEL_TO_ENUM.get(model) || DEFAULT_MODEL_ENUM;
				const now = new Date().toISOString();
				if (session.steps.length === 0) {
					session.summary = promptText.slice(0, 64);
				}
				session.messages.push({ role: 'user', content: promptText });
				session.steps.push({
					type: 'CORTEX_STEP_TYPE_USER_INPUT',
					status: 'CORTEX_STEP_STATUS_DONE',
					metadata: { createdAt: now, completedAt: now },
					userInput: {
						items: [{ text: promptText }],
						userResponse: promptText,
						query: promptText,
					},
				});

				const replyStep: CascadeStep = {
					type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
					status: 'CORTEX_STEP_STATUS_RUNNING',
					metadata: { createdAt: now, generatorModel: generatorModelEnum },
					plannerResponse: {
						response: '',
						modifiedResponse: '',
						messageId: `msg-${Date.now().toString(36)}`,
					},
				};
				session.steps.push(replyStep);
				session.status = 'CASCADE_RUN_STATUS_RUNNING';
				session.lastModifiedTime = now;
				notifyCascadeUpdate(session);

				const activeSession = session;
				void puterChat(activeSession.messages, {
					model,
					stream: true,
					enableTools: true,
					cwd: uriToFsPath(activeSession.workspaceUri || WORKSPACE_DIR),
					onChunk: (chunk) => {
						if (replyStep.plannerResponse) {
							replyStep.plannerResponse.response += chunk;
							replyStep.plannerResponse.modifiedResponse = replyStep.plannerResponse.response;
						}
						activeSession.lastModifiedTime = new Date().toISOString();
						notifyCascadeUpdate(activeSession);
					},
				})
					.then((fullText) => {
						if (replyStep.plannerResponse && !replyStep.plannerResponse.response) {
							replyStep.plannerResponse.response = fullText;
							replyStep.plannerResponse.modifiedResponse = fullText;
						}
						replyStep.status = 'CORTEX_STEP_STATUS_DONE';
						if (replyStep.metadata) {
							replyStep.metadata.completedAt = new Date().toISOString();
						}
						activeSession.messages.push({
							role: 'assistant',
							content: replyStep.plannerResponse?.response || fullText,
						});
						activeSession.status = 'CASCADE_RUN_STATUS_IDLE';
						activeSession.lastModifiedTime = new Date().toISOString();
						notifyCascadeUpdate(activeSession);
					})
					.catch((err) => {
						const msg = formatPuterError(err);
						if (replyStep.plannerResponse) {
							replyStep.plannerResponse.response = `Error contacting AI backend: ${msg}`;
							replyStep.plannerResponse.modifiedResponse = replyStep.plannerResponse.response;
						}
						replyStep.status = 'CORTEX_STEP_STATUS_DONE';
						activeSession.status = 'CASCADE_RUN_STATUS_IDLE';
						activeSession.lastModifiedTime = new Date().toISOString();
						notifyCascadeUpdate(activeSession);
					});

				return encodeUnaryResponse({}, reqContentType);
			}

			case 'DeleteCascadeTrajectory': {
				const cascadeId = String(req.cascadeId || '');
				cascades.delete(cascadeId);
				for (const sink of jetboxSummarySinks) {
					sink({ updates: {}, deletes: [cascadeId] });
				}
				for (const sink of summarySinks) {
					sink({ trajectorySummaries: buildAllSummariesMap() });
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			case 'CancelCascadeInvocation': {
				const cascadeId = String(req.cascadeId || '');
				const session = cascades.get(cascadeId);
				if (session) {
					session.status = 'CASCADE_RUN_STATUS_IDLE';
					notifyCascadeUpdate(session);
				}
				return encodeUnaryResponse({}, reqContentType);
			}

			default: {
				if (/^(Stream|Subscribe|JetboxSubscribe)|Stream$/.test(method)) {
					return createServerStreamResponse(reqContentType, init?.signal, () => () => {});
				}
				return encodeUnaryResponse({}, reqContentType);
			}
		}
	}

	return { handleRpcFetch };
}

export async function launchAntigravityNative(
	api: DesktopAPI,
	_args: readonly string[] = []
): Promise<void> {
	await ensureAntigravityServiceWorker();

	const sessionId = `ag-${Date.now().toString(36)}-${sessionCounter++}`;
	const csrfToken = `vibeos-antigravity-${sessionId}`;

	const openExternal = (url: string): void => {
		if (!url) return;
		if (typeof api.openBrowser === 'function') {
			api.openBrowser(url);
		} else {
			api.openWebApp(url, url);
		}
	};

	let deepLinkDispatcher: ((url: string) => void) | null = null;
	const fireDeepLink = (url: string): void => {
		if (deepLinkDispatcher) {
			try {
				deepLinkDispatcher(url);
			} catch {
				// Ignore listener errors.
			}
		}
	};

	const backend = createLanguageServerBackend(openExternal, fireDeepLink);

	const iconUrl = assetUrl(ANTIGRAVITY_ICON_PATH);
	const runtime = createElectronRuntime(api, {
		appId: 'antigravity',
		name: 'Antigravity 2.0',
		icon: iconUrl,
	});

	const win = new runtime.BrowserWindow({
		title: 'Antigravity 2.0',
		appId: 'antigravity',
		icon: iconUrl,
		width: 1220,
		height: 780,
		backgroundColor: '#131314',
		frame: false,
	});

	if (!window.__vibeosAntigravityHosts) {
		window.__vibeosAntigravityHosts = new Map();
	}

	window.__vibeosAntigravityHosts.set(sessionId, {
		sessionId,
		csrfToken,
		windowActions: {
			minimize: () => win.minimize(),
			maximize: () => win.maximize(),
			unmaximize: () => win.unmaximize(),
			isMaximized: () => win.isMaximized(),
			onMaximizedChange: (listener: (maximized: boolean) => void) => {
				const onMax = (): void => {
					try {
						listener(true);
					} catch {
						// Ignore listener errors.
					}
				};
				const onUnmax = (): void => {
					try {
						listener(false);
					} catch {
						// Ignore listener errors.
					}
				};
				win.on('maximize', onMax);
				win.on('unmaximize', onUnmax);
				return () => {
					win.off('maximize', onMax);
					win.off('unmaximize', onUnmax);
				};
			},
			close: () => win.close(),
		},
		openExternal,
		registerDeepLinkDispatcher: (dispatcher) => {
			deepLinkDispatcher = dispatcher;
		},
		handleRpcFetch: backend.handleRpcFetch,
	});

	win.on('closed', () => {
		window.__vibeosAntigravityHosts?.delete(sessionId);
	});

	const appUrl =
		`${ANTIGRAVITY_INDEX_PATH}?session=${encodeURIComponent(sessionId)}` +
		`&useWebSocket=false&hostTheme=dark`;
	await win.loadURL(appUrl);
}
