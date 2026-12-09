// Puter AI backend and API fetch interceptor for vibeOS AI Electron apps.
// Routes Anthropic, OpenAI, and Gemini API calls through Puter.js v2 (tunneled
// over Stomp/Wisp so puter.com works even behind restrictive network filters)
// when no user-supplied API key is configured.
import { wispFetch } from './wispNet';

export const VIBEOS_DEMO_USER = {
	name: 'Darcy Reed',
	email: 'vibeos@fracit.al',
	plan: 'ultra',
	planLabel: 'Ultra',
	tier: 'ultra',
} as const;

export type VibeosDemoUser = typeof VIBEOS_DEMO_USER;

export interface PuterMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export interface PuterChatOptions {
	model?: string;
	stream?: boolean;
	onChunk?: (text: string) => void;
	temperature?: number;
	maxTokens?: number;
}

export interface PuterModelInfo {
	id: string;
	name: string;
	provider: 'anthropic' | 'openai' | 'google' | 'deepseek' | string;
	family: string;
	maxInputTokens: number;
	maxOutputTokens: number;
	toolCalling?: boolean;
	vision?: boolean;
}

export const PUTER_DEFAULT_MODEL = 'claude-haiku-5-5';

export const PUTER_CURATED_MODELS: ReadonlyArray<PuterModelInfo> = [
	{
		id: 'claude-haiku-5-5',
		name: 'Claude Haiku 5.5',
		provider: 'anthropic',
		family: 'claude-haiku-5.5',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-sonnet-4-6',
		name: 'Claude Sonnet 4.6',
		provider: 'anthropic',
		family: 'claude-sonnet-4.6',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-opus-4-8',
		name: 'Claude Opus 4.8',
		provider: 'anthropic',
		family: 'claude-opus-4.8',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-opus-4-7',
		name: 'Claude Opus 4.7',
		provider: 'anthropic',
		family: 'claude-opus-4.7',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-opus-4-6',
		name: 'Claude Opus 4.6',
		provider: 'anthropic',
		family: 'claude-opus-4.6',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-haiku-4-5-20251001',
		name: 'Claude Haiku 4.5',
		provider: 'anthropic',
		family: 'claude-haiku-4.5',
		maxInputTokens: 200_000,
		maxOutputTokens: 64_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gemini-3.8-flash',
		name: 'Gemini 3.8 Flash',
		provider: 'google',
		family: 'gemini-3.8-flash',
		maxInputTokens: 1_048_576,
		maxOutputTokens: 65_536,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gemini-3.1-pro-preview',
		name: 'Gemini 3.1 Pro',
		provider: 'google',
		family: 'gemini-3.1-pro',
		maxInputTokens: 1_048_576,
		maxOutputTokens: 65_536,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gemini-3-flash-preview',
		name: 'Gemini 3 Flash',
		provider: 'google',
		family: 'gemini-3-flash',
		maxInputTokens: 1_048_576,
		maxOutputTokens: 65_536,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gpt-5.4-pro',
		name: 'GPT-5.4 Pro',
		provider: 'openai',
		family: 'gpt-5.4-pro',
		maxInputTokens: 1_050_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gpt-5.4-mini',
		name: 'GPT-5.4 Mini',
		provider: 'openai',
		family: 'gpt-5.4-mini',
		maxInputTokens: 400_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gpt-5.3-codex',
		name: 'GPT-5.3 Codex',
		provider: 'openai',
		family: 'gpt-5.3-codex',
		maxInputTokens: 128_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: false,
	},
	{
		id: 'gpt-5.1',
		name: 'GPT-5.1',
		provider: 'openai',
		family: 'gpt-5.1',
		maxInputTokens: 400_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'deepseek-v4.1-flash',
		name: 'DeepSeek V4.1 Flash',
		provider: 'deepseek',
		family: 'deepseek-v4.1-flash',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: false,
	},
	{
		id: 'deepseek-v4-pro',
		name: 'DeepSeek V4 Pro',
		provider: 'deepseek',
		family: 'deepseek-v4-pro',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: false,
	},
];

interface PuterAiApi {
	chat(
		prompt: string | Array<{ role: string; content: string }>,
		options?: Record<string, unknown>
	): Promise<unknown>;
	listModels?: (provider?: string) => Promise<unknown>;
}

interface PuterGlobal {
	ai?: PuterAiApi;
	quiet?: boolean;
}

declare global {
	interface Window {
		puter?: PuterGlobal;
		__vibeosDemoUser?: VibeosDemoUser;
		__vibeosPuterChat?: typeof puterChat;
		__vibeosPuterModels?: ReadonlyArray<PuterModelInfo>;
		__vibeosListPuterModels?: typeof listPuterModels;
	}
}

const PUTER_SDK_URL = 'https://js.puter.com/v2/';
const PUTER_MODELS_DETAILS_URL = 'https://api.puter.com/puterai/chat/models/details';
const PUTER_LOAD_TIMEOUT_MS = 15_000;
const INTERCEPTOR_INSTALLED_KEY = '__vibeosPuterFetchInstalled';

let puterLoadPromise: Promise<PuterAiApi> | null = null;
let cachedLiveModels: PuterModelInfo[] | null = null;
let liveModelsPromise: Promise<PuterModelInfo[]> | null = null;

function getExistingPuterAi(): PuterAiApi | null {
	const g = globalThis as unknown as { puter?: PuterGlobal };
	if (g.puter) {
		g.puter.quiet = true;
	}
	if (g.puter?.ai && typeof g.puter.ai.chat === 'function') {
		return g.puter.ai;
	}
	return null;
}

export function loadPuterSdk(): Promise<PuterAiApi> {
	const existing = getExistingPuterAi();
	if (existing) {
		return Promise.resolve(existing);
	}
	if (puterLoadPromise) {
		return puterLoadPromise;
	}

	puterLoadPromise = new Promise<PuterAiApi>((resolve, reject) => {
		if (typeof document === 'undefined') {
			puterLoadPromise = null;
			reject(new Error('Puter AI SDK requires a browser document context.'));
			return;
		}

		let settled = false;
		const finishError = (message: string): void => {
			if (settled) return;
			settled = true;
			puterLoadPromise = null;
			reject(new Error(message));
		};
		const finishSuccess = (api: PuterAiApi): void => {
			if (settled) return;
			settled = true;
			resolve(api);
		};

		const waitForGlobal = (): void => {
			const startedAt = Date.now();
			const check = (): void => {
				if (settled) return;
				const api = getExistingPuterAi();
				if (api) {
					finishSuccess(api);
					return;
				}
				if (Date.now() - startedAt >= PUTER_LOAD_TIMEOUT_MS) {
					finishError('Timed out waiting for window.puter.ai.chat to initialize.');
					return;
				}
				globalThis.setTimeout(check, 60);
			};
			check();
		};

		const existingScript = document.querySelector<HTMLScriptElement>(
			`script[data-vibeos-puter-sdk="1"], script[src="${PUTER_SDK_URL}"]`
		);
		if (existingScript) {
			waitForGlobal();
			return;
		}

		// Ensure Puter's own api.puter.com calls route through Stomp/Wisp too.
		installPuterFetchInterceptor(window);

		const timer = globalThis.setTimeout(() => {
			finishError('Timed out loading Puter AI SDK (https://js.puter.com/v2/).');
		}, PUTER_LOAD_TIMEOUT_MS);

		const attachScript = (src: string, revokeUrl?: string): void => {
			const script = document.createElement('script');
			script.dataset.vibeosPuterSdk = '1';
			script.src = src;
			script.async = true;
			if (!revokeUrl) script.crossOrigin = 'anonymous';
			script.addEventListener(
				'load',
				() => {
					globalThis.clearTimeout(timer);
					if (revokeUrl) URL.revokeObjectURL(revokeUrl);
					waitForGlobal();
				},
				{ once: true }
			);
			script.addEventListener(
				'error',
				() => {
					if (revokeUrl) URL.revokeObjectURL(revokeUrl);
					if (revokeUrl) {
						// Blob injection failed; try direct URL fallback.
						attachScript(PUTER_SDK_URL);
						return;
					}
					globalThis.clearTimeout(timer);
					finishError(
						'Failed to load Puter AI SDK (https://js.puter.com/v2/). Check network connectivity or content blockers.'
					);
				},
				{ once: true }
			);
			(document.head ?? document.documentElement).appendChild(script);
		};

		// Fetch Puter.js v2 through Stomp/Wisp first so it bypasses network filters.
		void wispFetch(PUTER_SDK_URL)
			.then(async (resp) => {
				if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
				const code = await resp.text();
				if (!code || code.length < 256) throw new Error('Empty Puter SDK response');
				if (settled) return;
				const blobUrl = URL.createObjectURL(
					new Blob([code], { type: 'application/javascript; charset=utf-8' })
				);
				attachScript(blobUrl, blobUrl);
			})
			.catch(() => {
				if (settled) return;
				attachScript(PUTER_SDK_URL);
			});
	});

	return puterLoadPromise;
}

const CURATED_MODEL_IDS = new Set(PUTER_CURATED_MODELS.map((m) => m.id.toLowerCase()));

function normalizeProvider(rawProvider: unknown, id: string): string {
	const p = typeof rawProvider === 'string' ? rawProvider.toLowerCase() : '';
	if (p.includes('claude') || p.includes('anthropic') || id.startsWith('claude')) return 'anthropic';
	if (p.includes('gemini') || p.includes('google') || id.startsWith('gemini')) return 'google';
	if (p.includes('openai') || /^(gpt-|o1|o3|o4)/i.test(id)) return 'openai';
	if (p.includes('deepseek') || id.startsWith('deepseek')) return 'deepseek';
	return p || 'puter';
}

function normalizeRawModelList(raw: unknown): PuterModelInfo[] {
	const items: unknown[] = Array.isArray(raw)
		? raw
		: raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown[] }).models)
			? (raw as { models: unknown[] }).models
			: raw && typeof raw === 'object'
				? Object.values(raw as Record<string, unknown>)
				: [];

	const byId = new Map<string, PuterModelInfo>();
	for (const curated of PUTER_CURATED_MODELS) {
		byId.set(curated.id, curated);
	}

	for (const entry of items) {
		if (!entry) continue;
		if (typeof entry === 'string') {
			const id = entry.trim();
			if (!id || byId.has(id)) continue;
			byId.set(id, {
				id,
				name: id,
				provider: normalizeProvider('', id),
				family: id,
				maxInputTokens: 128_000,
				maxOutputTokens: 32_768,
				toolCalling: true,
			});
			continue;
		}
		if (typeof entry !== 'object') continue;
		const rec = entry as Record<string, unknown>;
		const id = typeof rec.id === 'string' ? rec.id.trim() : typeof rec.name === 'string' ? rec.name.trim() : '';
		if (!id) continue;
		if (byId.has(id)) continue;
		const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id;
		const maxInputTokens =
			typeof rec.context === 'number' && rec.context > 0
				? rec.context
				: typeof rec.max_input_tokens === 'number' && rec.max_input_tokens > 0
					? rec.max_input_tokens
					: 128_000;
		const maxOutputTokens =
			typeof rec.max_tokens === 'number' && rec.max_tokens > 0
				? rec.max_tokens
				: typeof rec.max_output_tokens === 'number' && rec.max_output_tokens > 0
					? rec.max_output_tokens
					: 32_768;
		byId.set(id, {
			id,
			name,
			provider: normalizeProvider(rec.provider, id),
			family: id,
			maxInputTokens,
			maxOutputTokens,
			toolCalling: true,
		});
	}

	return [...byId.values()];
}

export async function listPuterModels(forceRefresh = false): Promise<PuterModelInfo[]> {
	if (!forceRefresh && cachedLiveModels) {
		return cachedLiveModels;
	}
	if (!forceRefresh && liveModelsPromise) {
		return liveModelsPromise;
	}

	liveModelsPromise = (async () => {
		try {
			const existing = getExistingPuterAi();
			if (existing && typeof existing.listModels === 'function') {
				const raw = await existing.listModels();
				const normalized = normalizeRawModelList(raw);
				if (normalized.length > 0) {
					cachedLiveModels = normalized;
					return normalized;
				}
			}
		} catch {
			// Fall through to HTTP details endpoint.
		}

		try {
			const resp = await wispFetch(PUTER_MODELS_DETAILS_URL).catch(() =>
				fetch(PUTER_MODELS_DETAILS_URL)
			);
			if (resp.ok) {
				const raw: unknown = await resp.json();
				const normalized = normalizeRawModelList(raw);
				if (normalized.length > 0) {
					cachedLiveModels = normalized;
					return normalized;
				}
			}
		} catch {
			// Fall back to curated 2026 model list.
		}

		const fallback = [...PUTER_CURATED_MODELS];
		cachedLiveModels = fallback;
		return fallback;
	})().finally(() => {
		liveModelsPromise = null;
	});

	return liveModelsPromise;
}

export function mapToPuterModel(requested?: string): string {
	const raw = (requested ?? '').trim();
	if (!raw) return PUTER_DEFAULT_MODEL;
	const clean = raw.replace(/^puter[-:/]/i, '').trim();
	if (!clean) return PUTER_DEFAULT_MODEL;
	const lower = clean.toLowerCase();

	// Pass modern 2026 model IDs and provider-qualified IDs straight through untouched.
	if (
		CURATED_MODEL_IDS.has(lower) ||
		clean.includes('/') ||
		clean.includes(':') ||
		/^claude-(?:opus|sonnet|haiku|fable)-(?:4-[5-9]|5)/i.test(lower) ||
		/^gemini-3(?:\.\d+)?-/i.test(lower) ||
		/^gpt-5(?:\.\d+)?/i.test(lower) ||
		/^deepseek-v4/i.test(lower) ||
		/^(?:o3|o4)(?:-|$)/i.test(lower)
	) {
		return clean;
	}

	// Map legacy/alias names to current 2026 equivalents.
	if (lower.includes('claude')) {
		if (lower.includes('opus')) return 'claude-opus-4-8';
		if (lower.includes('haiku')) return 'claude-haiku-5-5';
		return 'claude-sonnet-4-6';
	}

	if (lower.includes('gemini')) {
		if (lower.includes('flash')) return 'gemini-3.8-flash';
		return 'gemini-3.1-pro-preview';
	}

	if (lower.includes('deepseek')) {
		if (lower.includes('reasoner') || lower.includes('r1') || lower.includes('pro')) {
			return 'deepseek-v4-pro';
		}
		return 'deepseek-v4.1-flash';
	}

	if (lower.includes('gpt') || lower.startsWith('o1')) {
		if (lower.includes('mini') || lower.includes('nano')) return 'gpt-5.4-mini';
		if (lower.includes('codex')) return 'gpt-5.3-codex';
		return 'gpt-5.4-pro';
	}

	return clean;
}

function flattenContent(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const item of content) {
			if (typeof item === 'string') {
				parts.push(item);
			} else if (item && typeof item === 'object') {
				const rec = item as Record<string, unknown>;
				if (typeof rec.text === 'string') {
					parts.push(rec.text);
				} else if (typeof rec.content === 'string') {
					parts.push(rec.content);
				}
			}
		}
		return parts.join('\n');
	}
	if (content && typeof content === 'object') {
		const rec = content as Record<string, unknown>;
		if (typeof rec.text === 'string') return rec.text;
		if (typeof rec.content === 'string') return rec.content;
		return '';
	}
	return typeof content === 'number' || typeof content === 'boolean' ? String(content) : '';
}

function extractResponseText(resp: unknown): string {
	if (typeof resp === 'string') return resp;
	if (!resp || typeof resp !== 'object') return '';
	const rec = resp as Record<string, unknown>;
	if (typeof rec.text === 'string') return rec.text;
	if (rec.delta && typeof rec.delta === 'object') {
		const delta = rec.delta as Record<string, unknown>;
		if (typeof delta.text === 'string') return delta.text;
		if (typeof delta.content === 'string') return delta.content;
	}
	if (rec.message && typeof rec.message === 'object') {
		const msg = rec.message as Record<string, unknown>;
		if (msg.content !== undefined) {
			return flattenContent(msg.content);
		}
	}
	if (rec.content !== undefined) return flattenContent(rec.content);
	if (Array.isArray(rec.choices) && rec.choices.length > 0) {
		const first = rec.choices[0] as Record<string, unknown>;
		if (first && typeof first === 'object') {
			if (first.delta && typeof first.delta === 'object') {
				const delta = first.delta as Record<string, unknown>;
				if (typeof delta.content === 'string') return delta.content;
				if (typeof delta.text === 'string') return delta.text;
			}
			if (first.message && typeof first.message === 'object') {
				const msg = first.message as Record<string, unknown>;
				if (msg.content !== undefined) return flattenContent(msg.content);
			}
			if (typeof first.text === 'string') return first.text;
		}
	}
	if (Array.isArray(rec.candidates) && rec.candidates.length > 0) {
		const first = rec.candidates[0] as Record<string, unknown>;
		if (first && typeof first === 'object' && first.content && typeof first.content === 'object') {
			const parts = (first.content as Record<string, unknown>).parts;
			if (parts !== undefined) return flattenContent(parts);
		}
	}
	// Never stringify non-text metadata or usage objects into "[object Object]".
	return '';
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return (
		Boolean(value) &&
		typeof value === 'object' &&
		typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === 'function'
	);
}

export async function puterChat(
	messagesOrPrompt: string | ReadonlyArray<{ role: string; content: unknown }>,
	options?: PuterChatOptions
): Promise<string> {
	const ai = await loadPuterSdk();
	const model = mapToPuterModel(options?.model);
	const wantStream = Boolean(options?.stream || options?.onChunk);

	const payload: string | Array<{ role: string; content: string }> =
		typeof messagesOrPrompt === 'string'
			? messagesOrPrompt
			: messagesOrPrompt.map((m) => ({
					role: m.role === 'model' ? 'assistant' : m.role || 'user',
					content: flattenContent(m.content),
				}));

	const chatOpts: Record<string, unknown> = {
		model,
		stream: wantStream,
	};
	if (typeof options?.temperature === 'number') {
		chatOpts.temperature = options.temperature;
	}
	if (typeof options?.maxTokens === 'number') {
		chatOpts.max_tokens = options.maxTokens;
	}

	const resp = await ai.chat(payload, chatOpts);

	if (isAsyncIterable(resp)) {
		let fullText = '';
		for await (const part of resp) {
			const chunk = extractResponseText(part);
			if (chunk) {
				fullText += chunk;
				options?.onChunk?.(chunk);
			}
		}
		return fullText;
	}

	const text = extractResponseText(resp);
	if (text && options?.onChunk) {
		options.onChunk(text);
	}
	return text;
}

function readHeadersMap(headersInit?: HeadersInit): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headersInit) return out;
	if (headersInit instanceof Headers) {
		headersInit.forEach((value, key) => {
			out[key.toLowerCase()] = value;
		});
	} else if (Array.isArray(headersInit)) {
		for (const [key, value] of headersInit) {
			out[String(key).toLowerCase()] = String(value);
		}
	} else {
		for (const [key, value] of Object.entries(headersInit)) {
			if (value !== undefined) {
				out[key.toLowerCase()] = String(value);
			}
		}
	}
	return out;
}

function isPlaceholderKey(raw: string): boolean {
	const trimmed = raw.trim().replace(/^Bearer\s+/i, '').trim();
	if (!trimmed) return true;
	const lower = trimmed.toLowerCase();
	if (
		lower === 'demo' ||
		lower === 'puter' ||
		lower === 'none' ||
		lower === 'null' ||
		lower === 'undefined' ||
		lower === 'dummy' ||
		lower === 'placeholder' ||
		lower === 'test' ||
		lower.startsWith('vibeos-demo') ||
		lower.startsWith('puter-') ||
		lower.startsWith('sk-demo') ||
		lower.startsWith('sk-ant-demo') ||
		lower.startsWith('aiza-demo')
	) {
		return true;
	}
	return false;
}

function hasUserSuppliedApiKey(parsedUrl: URL, headers: Record<string, string>): boolean {
	const xApiKey = headers['x-api-key'] ?? headers['x-goog-api-key'] ?? '';
	if (xApiKey && !isPlaceholderKey(xApiKey)) {
		return true;
	}
	const auth = headers['authorization'] ?? '';
	if (auth && !isPlaceholderKey(auth)) {
		return true;
	}
	const queryKey = parsedUrl.searchParams.get('key') ?? '';
	if (queryKey && !isPlaceholderKey(queryKey)) {
		return true;
	}
	return false;
}

function parseJsonBody(body: BodyInit | null | undefined): Record<string, unknown> {
	if (!body) return {};
	if (typeof body === 'string') {
		try {
			return JSON.parse(body) as Record<string, unknown>;
		} catch {
			return {};
		}
	}
	if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
		try {
			const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
			return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
		} catch {
			return {};
		}
	}
	return {};
}

function estimateTokens(text: string): number {
	return Math.max(1, Math.ceil(text.length / 4));
}

function createSseResponse(
	producer: (emit: (chunk: string) => void) => Promise<void>
): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const emit = (chunk: string): void => {
				controller.enqueue(encoder.encode(chunk));
			};
			try {
				await producer(emit);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				emit(`event: error\ndata: ${JSON.stringify({ error: { message: msg } })}\n\n`);
			} finally {
				controller.close();
			}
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

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json; charset=utf-8' },
	});
}

async function handleAnthropicMessages(body: Record<string, unknown>): Promise<Response> {
	const requestedModel = typeof body.model === 'string' ? body.model : PUTER_DEFAULT_MODEL;
	const wantStream = Boolean(body.stream);
	const messages: Array<{ role: string; content: unknown }> = [];

	if (body.system !== undefined) {
		const sysText = flattenContent(body.system);
		if (sysText) {
			messages.push({ role: 'system', content: sysText });
		}
	}
	if (Array.isArray(body.messages)) {
		for (const m of body.messages) {
			if (m && typeof m === 'object') {
				const rec = m as Record<string, unknown>;
				messages.push({
					role: typeof rec.role === 'string' ? rec.role : 'user',
					content: rec.content ?? '',
				});
			}
		}
	}

	const msgId = `msg_vibeos_${Date.now().toString(36)}`;
	const inputTokens = estimateTokens(JSON.stringify(messages));

	if (wantStream) {
		return createSseResponse(async (emit) => {
			emit(
				`event: message_start\ndata: ${JSON.stringify({
					type: 'message_start',
					message: {
						id: msgId,
						type: 'message',
						role: 'assistant',
						model: requestedModel,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage: { input_tokens: inputTokens, output_tokens: 0 },
					},
				})}\n\n`
			);
			emit(
				`event: content_block_start\ndata: ${JSON.stringify({
					type: 'content_block_start',
					index: 0,
					content_block: { type: 'text', text: '' },
				})}\n\n`
			);

			const fullText = await puterChat(messages, {
				model: requestedModel,
				stream: true,
				onChunk: (chunk) => {
					emit(
						`event: content_block_delta\ndata: ${JSON.stringify({
							type: 'content_block_delta',
							index: 0,
							delta: { type: 'text_delta', text: chunk },
						})}\n\n`
					);
				},
			});

			emit(
				`event: content_block_stop\ndata: ${JSON.stringify({
					type: 'content_block_stop',
					index: 0,
				})}\n\n`
			);
			emit(
				`event: message_delta\ndata: ${JSON.stringify({
					type: 'message_delta',
					delta: { stop_reason: 'end_turn', stop_sequence: null },
					usage: { output_tokens: estimateTokens(fullText) },
				})}\n\n`
			);
			emit(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
		});
	}

	const text = await puterChat(messages, { model: requestedModel, stream: false });
	return jsonResponse({
		id: msgId,
		type: 'message',
		role: 'assistant',
		model: requestedModel,
		content: [{ type: 'text', text }],
		stop_reason: 'end_turn',
		stop_sequence: null,
		usage: {
			input_tokens: inputTokens,
			output_tokens: estimateTokens(text),
		},
	});
}

async function handleOpenAiChatCompletions(body: Record<string, unknown>): Promise<Response> {
	const requestedModel = typeof body.model === 'string' ? body.model : PUTER_DEFAULT_MODEL;
	const wantStream = Boolean(body.stream);
	const rawMessages = Array.isArray(body.messages) ? body.messages : [];
	const messages = rawMessages
		.filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
		.map((m) => ({
			role: typeof m.role === 'string' ? m.role : 'user',
			content: m.content ?? '',
		}));

	const chatId = `chatcmpl-vibeos-${Date.now().toString(36)}`;
	const created = Math.floor(Date.now() / 1000);
	const promptTokens = estimateTokens(JSON.stringify(messages));

	if (wantStream) {
		return createSseResponse(async (emit) => {
			let sentRole = false;
			await puterChat(messages, {
				model: requestedModel,
				stream: true,
				onChunk: (chunk) => {
					const delta: Record<string, unknown> = sentRole
						? { content: chunk }
						: { role: 'assistant', content: chunk };
					sentRole = true;
					emit(
						`data: ${JSON.stringify({
							id: chatId,
							object: 'chat.completion.chunk',
							created,
							model: requestedModel,
							choices: [{ index: 0, delta, finish_reason: null }],
						})}\n\n`
					);
				},
			});

			emit(
				`data: ${JSON.stringify({
					id: chatId,
					object: 'chat.completion.chunk',
					created,
					model: requestedModel,
					choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
				})}\n\n`
			);
			emit('data: [DONE]\n\n');
		});
	}

	const text = await puterChat(messages, { model: requestedModel, stream: false });
	const completionTokens = estimateTokens(text);
	return jsonResponse({
		id: chatId,
		object: 'chat.completion',
		created,
		model: requestedModel,
		choices: [
			{
				index: 0,
				message: { role: 'assistant', content: text },
				finish_reason: 'stop',
			},
		],
		usage: {
			prompt_tokens: promptTokens,
			completion_tokens: completionTokens,
			total_tokens: promptTokens + completionTokens,
		},
	});
}

function handleOpenAiModels(): Response {
	const created = Math.floor(Date.now() / 1000);
	return jsonResponse({
		object: 'list',
		data: PUTER_CURATED_MODELS.map((m) => ({
			id: m.id,
			object: 'model',
			created,
			owned_by: m.provider,
		})),
	});
}

async function handleGeminiGenerateContent(
	parsedUrl: URL,
	body: Record<string, unknown>,
	isStream: boolean
): Promise<Response> {
	const modelMatch = parsedUrl.pathname.match(/\/models\/([^/:]+)/i);
	const requestedModel = modelMatch?.[1] || 'gemini-3.1-pro-preview';
	const messages: Array<{ role: string; content: unknown }> = [];

	const sysInstr = body.systemInstruction ?? body.system_instruction;
	if (sysInstr && typeof sysInstr === 'object') {
		const rec = sysInstr as Record<string, unknown>;
		const sysText = flattenContent(rec.parts ?? rec.content ?? '');
		if (sysText) {
			messages.push({ role: 'system', content: sysText });
		}
	}

	if (Array.isArray(body.contents)) {
		for (const item of body.contents) {
			if (item && typeof item === 'object') {
				const rec = item as Record<string, unknown>;
				const role = rec.role === 'model' ? 'assistant' : 'user';
				messages.push({ role, content: rec.parts ?? rec.content ?? '' });
			}
		}
	} else if (typeof body.prompt === 'string') {
		messages.push({ role: 'user', content: body.prompt });
	}

	if (isStream) {
		return createSseResponse(async (emit) => {
			await puterChat(messages, {
				model: requestedModel,
				stream: true,
				onChunk: (chunk) => {
					emit(
						`data: ${JSON.stringify({
							candidates: [
								{
									content: { role: 'model', parts: [{ text: chunk }] },
									index: 0,
								},
							],
							modelVersion: requestedModel,
						})}\n\n`
					);
				},
			});
			emit(
				`data: ${JSON.stringify({
					candidates: [
						{
							content: { role: 'model', parts: [{ text: '' }] },
							finishReason: 'STOP',
							index: 0,
						},
					],
					modelVersion: requestedModel,
				})}\n\n`
			);
		});
	}

	const text = await puterChat(messages, { model: requestedModel, stream: false });
	return jsonResponse({
		candidates: [
			{
				content: { role: 'model', parts: [{ text }] },
				finishReason: 'STOP',
				index: 0,
			},
		],
		modelVersion: requestedModel,
	});
}

export async function handlePuterApiFetch(
	url: string,
	init?: RequestInit
): Promise<Response | null> {
	let parsed: URL;
	try {
		parsed = new URL(url, typeof location !== 'undefined' ? location.href : 'https://localhost');
	} catch {
		return null;
	}

	const pathname = parsed.pathname;
	const method = (init?.method ?? 'GET').toUpperCase();
	const isAnthropicMessages = method === 'POST' && /\/v1\/messages\/?$/i.test(pathname);
	const isOpenAiChat = method === 'POST' && /\/v1\/chat\/completions\/?$/i.test(pathname);
	const isOpenAiModels = method === 'GET' && /\/v1\/models\/?$/i.test(pathname);
	const isGeminiStream = method === 'POST' && /:streamGenerateContent$/i.test(pathname);
	const isGeminiUnary = method === 'POST' && /:generateContent$/i.test(pathname);

	if (
		!isAnthropicMessages &&
		!isOpenAiChat &&
		!isOpenAiModels &&
		!isGeminiStream &&
		!isGeminiUnary
	) {
		return null;
	}

	const headers = readHeadersMap(init?.headers);
	if (hasUserSuppliedApiKey(parsed, headers)) {
		return null;
	}

	try {
		if (isOpenAiModels) {
			return handleOpenAiModels();
		}
		const body = parseJsonBody(init?.body);
		if (isAnthropicMessages) {
			return await handleAnthropicMessages(body);
		}
		if (isOpenAiChat) {
			return await handleOpenAiChatCompletions(body);
		}
		return await handleGeminiGenerateContent(parsed, body, isGeminiStream);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return jsonResponse(
			{
				error: {
					type: 'puter_backend_error',
					message,
				},
			},
			502
		);
	}
}

export function installPuterFetchInterceptor(targetWindow?: Window): () => void {
	const win = targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
	if (!win || typeof win.fetch !== 'function') {
		return () => undefined;
	}

	const winRecord = win as unknown as Record<string, unknown>;
	win.__vibeosDemoUser = VIBEOS_DEMO_USER;
	win.__vibeosPuterChat = puterChat;
	win.__vibeosPuterModels = PUTER_CURATED_MODELS;
	win.__vibeosListPuterModels = listPuterModels;

	if (winRecord[INTERCEPTOR_INSTALLED_KEY]) {
		return () => undefined;
	}

	const originalFetch = win.fetch.bind(win);
	const wrappedFetch: typeof window.fetch = async (input, init) => {
		const urlStr =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: input && typeof input === 'object' && 'url' in input
						? String(input.url)
						: '';

		let effectiveInit = init;
		if (!effectiveInit && typeof Request !== 'undefined' && input instanceof Request) {
			const cloned = input.clone();
			const bodyText =
				cloned.method !== 'GET' && cloned.method !== 'HEAD' ? await cloned.text() : undefined;
			effectiveInit = {
				method: cloned.method,
				headers: cloned.headers,
				body: bodyText,
			};
		}

		if (urlStr) {
			const intercepted = await handlePuterApiFetch(urlStr, effectiveInit);
			if (intercepted) {
				return intercepted;
			}
			// Route Puter.js SDK traffic (*.puter.com) over Stomp/Wisp with direct fallback.
			if (/^https?:\/\/(?:[^/]+\.)?puter\.com(?:\/|$)/i.test(urlStr)) {
				try {
					return await wispFetch(urlStr, effectiveInit);
				} catch {
					return originalFetch(input, init);
				}
			}
		}

		return originalFetch(input, init);
	};

	win.fetch = wrappedFetch;
	winRecord[INTERCEPTOR_INSTALLED_KEY] = true;

	return () => {
		if (win.fetch === wrappedFetch) {
			win.fetch = originalFetch;
		}
		delete winRecord[INTERCEPTOR_INSTALLED_KEY];
	};
}
