// Launches the official Antigravity 2.0 web frontend ("Jetski Web") natively
// inside vibeOS from /electron-apps/antigravity/jetski-web.zip via a same-origin
// Service Worker, bridging Connect-RPC / gRPC-Web calls to puterAiBackend and
// the live vibeOS OPFS filesystem.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI } from '../dom/types';
import { PUTER_CURATED_MODELS, puterChat, VIBEOS_DEMO_USER } from './puterAiBackend';
import { createElectronRuntime } from './runtime';

const ANTIGRAVITY_APP_PREFIX = '/electron-apps/antigravity/app/';
const ANTIGRAVITY_SW_PATH = '/electron-apps/antigravity/app/sw.js';
const ANTIGRAVITY_INDEX_PATH = '/electron-apps/antigravity/app/index.html';
const ANTIGRAVITY_ICON_PATH = '/electron-apps/antigravity/icon.png';
const WORKSPACE_DIR = '/home/user';
const WORKSPACE_URI = 'file:///home/user';
const DEFAULT_PROJECT_ID = 'vibeos-workspace';

interface AntigravityWindowActions {
	minimize: () => void;
	maximize: () => void;
	unmaximize: () => void;
	isMaximized: () => boolean;
	close: () => void;
}

interface AntigravityHostBridge {
	sessionId: string;
	csrfToken: string;
	windowActions: AntigravityWindowActions;
	openExternal: (url: string) => void;
	handleRpcFetch: (
		pathWithQuery: string,
		init?: RequestInit,
		rawInput?: RequestInfo | URL
	) => Promise<Response>;
}

declare global {
	interface Window {
		__vibeosAntigravityHosts?: Map<string, AntigravityHostBridge>;
		__vibeosAntigravityRpcLog?: Array<{ method: string; req: unknown; handled: boolean }>;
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
	steps: CascadeStep[];
	messages: Array<{ role: 'user' | 'assistant'; content: string }>;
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

function createLanguageServerBackend() {
	const cascades = new Map<string, CascadeSession>();
	const jetboxSinks = new Set<StreamSink>();
	const projectSinks = new Set<StreamSink>();
	const cascadeSinks = new Map<string, Set<StreamSink>>();
	const summarySinks = new Set<StreamSink>();

	let jetboxAppState: Record<string, unknown> = {
		selectedProjectId: DEFAULT_PROJECT_ID,
		onboardingCompleted: true,
		theme: 'dark',
	};

	let cascadeSeq = 1;

	function buildProjectRecord(projectId = DEFAULT_PROJECT_ID) {
		return {
			id: projectId,
			name: 'vibeOS Workspace',
			rootUri: WORKSPACE_URI,
			workspaceUri: WORKSPACE_URI,
			trusted: true,
			environments: [
				{
					id: 'local',
					name: 'Local',
					rootUri: WORKSPACE_URI,
					workspaceUri: WORKSPACE_URI,
				},
			],
		};
	}

	function buildTrajectorySummary(session: CascadeSession) {
		return {
			cascadeId: session.cascadeId,
			summary: session.summary,
			stepCount: session.steps.length,
			lastModifiedTime: session.lastModifiedTime,
			createdTime: session.createdTime,
			status: session.status,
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

	function notifyCascadeUpdate(session: CascadeSession): void {
		const sinks = cascadeSinks.get(session.cascadeId);
		if (sinks) {
			const payload = {
				cascadeId: session.cascadeId,
				trajectory: {
					cascadeId: session.cascadeId,
					trajectoryId: session.cascadeId,
					steps: session.steps,
					generatorMetadata: [],
				},
				status: session.status,
				numTotalSteps: session.steps.length,
			};
			for (const sink of sinks) sink(payload);
		}
		const summaryPayload = {
			trajectorySummaries: buildAllSummariesMap(),
		};
		for (const sink of summarySinks) sink(summaryPayload);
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

	function extractRequestedModel(req: Record<string, unknown>): string {
		const cfg = req.cascadeConfig as Record<string, unknown> | undefined;
		const plannerCfg = cfg?.plannerConfig as Record<string, unknown> | undefined;
		const requested =
			(typeof plannerCfg?.requestedModel === 'string' ? plannerCfg.requestedModel : '') ||
			(typeof (plannerCfg?.requestedModel as Record<string, unknown> | undefined)?.model === 'string'
				? String((plannerCfg?.requestedModel as Record<string, unknown>).model)
				: '') ||
			(typeof req.model === 'string' ? req.model : '');
		return requested || 'claude-sonnet-4-6';
	}

	function getModelConfigs() {
		return PUTER_CURATED_MODELS.map((m, idx) => ({
			label: m.name,
			modelOrAlias: {
				case: 'model',
				value: m.id,
			},
			model: m.id,
			alias: m.id,
			supportsImages: Boolean(m.vision),
			isRecommended: idx < 4,
			quotaInfo: {
				remainingFraction: 1,
				resetTime: new Date(Date.now() + 86_400_000).toISOString(),
			},
		}));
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

		if (typeof window !== 'undefined') {
			window.__vibeosAntigravityRpcLog = window.__vibeosAntigravityRpcLog || [];
			if (window.__vibeosAntigravityRpcLog.length < 200) {
				window.__vibeosAntigravityRpcLog.push({ method, req, handled: true });
			}
		}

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
					userConfig: {
						userSettings: {
							theme: 'dark',
							telemetryEnabled: false,
						},
					},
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
					projects: [buildProjectRecord()],
				});
				return () => {
					projectSinks.delete(emit);
				};
			});
		}

		if (method === 'JetboxSubscribeToSummaries' || method === 'StreamCascadeSummariesReactiveUpdates') {
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				summarySinks.add(emit);
				emit({ trajectorySummaries: buildAllSummariesMap() });
				return () => {
					summarySinks.delete(emit);
				};
			});
		}

		if (
			method === 'SubscribeToSidecars' ||
			method === 'WatchDirectory' ||
			method === 'SubscribeToMcpServerStates' ||
			method === 'SubscribeToPlugins' ||
			method === 'SubscribeToAgentBrowserRequests' ||
			method === 'SubscribeToRemoteControlLocations'
		) {
			return createServerStreamResponse(reqContentType, init?.signal, () => () => {});
		}

		if (method === 'StreamCascadeReactiveUpdates' || method === 'StreamAgentStateUpdates') {
			const cascadeId = String(req.cascadeId || req.protocolVersion || '');
			return createServerStreamResponse(reqContentType, init?.signal, (emit) => {
				let set = cascadeSinks.get(cascadeId);
				if (!set) {
					set = new Set();
					cascadeSinks.set(cascadeId, set);
				}
				set.add(emit);
				const existing = cascades.get(cascadeId);
				if (existing) {
					emit({
						cascadeId: existing.cascadeId,
						trajectory: {
							cascadeId: existing.cascadeId,
							trajectoryId: existing.cascadeId,
							steps: existing.steps,
							generatorMetadata: [],
						},
						status: existing.status,
						numTotalSteps: existing.steps.length,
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
				return encodeUnaryResponse({ hasToken: true }, reqContentType);

			case 'GetAuthStatus':
				return encodeUnaryResponse(
					{
						authResult: {
							hasValidAuth: true,
							email: VIBEOS_DEMO_USER.email,
							name: VIBEOS_DEMO_USER.name,
							isGcpTos: false,
							projectId: 'vibeos-local',
							location: 'us-central1',
							grantedScopes: ['openid', 'email', 'profile'],
							userTier: {
								id: VIBEOS_DEMO_USER.tier,
								name: `Google AI ${VIBEOS_DEMO_USER.planLabel}`,
								description: VIBEOS_DEMO_USER.planLabel,
							},
							tierDisplayName: VIBEOS_DEMO_USER.planLabel,
						},
					},
					reqContentType
				);

			case 'GetUserStatus':
				return encodeUnaryResponse(
					{
						userStatus: {
							name: VIBEOS_DEMO_USER.name,
							email: VIBEOS_DEMO_USER.email,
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
								availablePromptCredits: 100000,
								availableFlowCredits: 100000,
							},
							cascadeModelConfigData: {
								clientModelConfigs: getModelConfigs(),
								defaultOverrideModelConfig: {
									modelOrAlias: { case: 'model', value: 'claude-sonnet-4-6' },
								},
							},
						},
					},
					reqContentType
				);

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
							sidecars: { enabled: false, allowAll: false },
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
				return encodeUnaryResponse({ experimentConfig: { experiments: [] } }, reqContentType);

			case 'GetUpdateStatus':
				return encodeUnaryResponse({ updateAvailable: false, currentVersion: '2.38.0' }, reqContentType);

			case 'GetCascadeNuxes':
				return encodeUnaryResponse({ nuxes: [] }, reqContentType);

			case 'GetRemoteUserCredentialsConfig':
				return encodeUnaryResponse({}, reqContentType);

			case 'ListProjects':
				return encodeUnaryResponse({ projectIds: [DEFAULT_PROJECT_ID] }, reqContentType);

			case 'ReadProjects':
				return encodeUnaryResponse(
					{
						projects: [buildProjectRecord()],
						notFoundIds: [],
						failedIds: [],
					},
					reqContentType
				);

			case 'FetchUserInfo':
				return encodeUnaryResponse(
					{
						name: VIBEOS_DEMO_USER.name,
						email: VIBEOS_DEMO_USER.email,
						userTier: {
							id: VIBEOS_DEMO_USER.tier,
							name: `Google AI ${VIBEOS_DEMO_USER.planLabel}`,
							description: VIBEOS_DEMO_USER.planLabel,
						},
					},
					reqContentType
				);

			case 'RecordAnalyticsEvent':
			case 'RecordError':
			case 'FetchAdminControls':
			case 'GetCustomizationStates':
			case 'GetRemoteControlInfo':
				return encodeUnaryResponse({}, reqContentType);

			case 'GetAllSkills':
			case 'ListRemotePlugins':
			case 'GetAllWorkflows':
			case 'ListMcpPrompts':
			case 'GetSlashCommands':
			case 'GetAllRules':
			case 'GetAgentScripts':
				return encodeUnaryResponse({}, reqContentType);

			case 'ReadProject':
				return encodeUnaryResponse({ project: buildProjectRecord(String(req.projectId || DEFAULT_PROJECT_ID)) }, reqContentType);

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
				const fsPath = uriToFsPath(req.uri || req.path || WORKSPACE_URI);
				return encodeUnaryResponse(
					{
						uri: fsPathToUri(fsPath),
						exists: true,
						isDirectory: true,
					},
					reqContentType
				);
			}

			case 'GetRepoInfos':
				return encodeUnaryResponse({ repoInfos: [] }, reqContentType);

			case 'JetboxWriteState': {
				if (req.appState && typeof req.appState === 'object') {
					jetboxAppState = { ...jetboxAppState, ...(req.appState as Record<string, unknown>) };
				}
				for (const sink of jetboxSinks) {
					sink({ appState: jetboxAppState });
				}
				return encodeUnaryResponse({}, reqContentType);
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
							size: st.size ?? 0,
						},
						reqContentType
					);
				} catch {
					return encodeUnaryResponse({ exists: false, isDirectory: false, isFile: false }, reqContentType);
				}
			}

			case 'WriteFile': {
				const target = uriToFsPath(req.uri || req.path);
				const content = typeof req.content === 'string' ? req.content : '';
				await fsPromises.writeFile(target, content, 'utf8').catch(() => {});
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
					const kernel = await getKernel();
					const res = await kernel.exec(cmd, { cwd });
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
				const cascadeId = `vibeos-cascade-${Date.now().toString(36)}-${cascadeSeq++}`;
				const now = new Date().toISOString();
				const workspaceUri = String(
					(Array.isArray(req.workspaceUris) && req.workspaceUris[0]) || WORKSPACE_URI
				);
				const session: CascadeSession = {
					cascadeId,
					summary: 'New conversation',
					createdTime: now,
					lastModifiedTime: now,
					status: 'CASCADE_RUN_STATUS_IDLE',
					workspaceUri,
					steps: [],
					messages: [],
				};
				cascades.set(cascadeId, session);
				notifyCascadeUpdate(session);
				return encodeUnaryResponse({ cascadeId }, reqContentType);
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
						steps: [],
						messages: [],
					};
					cascades.set(session.cascadeId, session);
				}

				const promptText = extractUserPromptText(req);
				const model = extractRequestedModel(req);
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
					},
				});

				const replyStep: CascadeStep = {
					type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
					status: 'CORTEX_STEP_STATUS_RUNNING',
					metadata: { createdAt: now, generatorModel: model },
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
						const msg = err instanceof Error ? err.message : String(err);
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
				if (typeof window !== 'undefined' && window.__vibeosAntigravityRpcLog?.length) {
					window.__vibeosAntigravityRpcLog[window.__vibeosAntigravityRpcLog.length - 1].handled = false;
				}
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
	const backend = createLanguageServerBackend();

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
			close: () => win.close(),
		},
		openExternal: (url: string) => {
			if (!url) return;
			if (typeof api.openBrowser === 'function') {
				api.openBrowser(url);
			} else {
				api.openWebApp(url, url);
			}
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
