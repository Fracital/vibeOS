// Puter AI backend and API fetch interceptor for vibeOS AI Electron apps.
// Routes Anthropic, OpenAI, and Gemini API calls through Puter.js v2 (direct
// browser requests first to preserve cookies and sign-in sessions, with
// Stomp/Wisp fallback on network error) when no user-supplied API key is set.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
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
	enableTools?: boolean;
	cwd?: string;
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
		id: 'claude-opus-5-5',
		name: 'Claude Opus 5.5',
		provider: 'anthropic',
		family: 'claude-opus-5.5',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-sonnet-5-5',
		name: 'Claude Sonnet 5.5',
		provider: 'anthropic',
		family: 'claude-sonnet-5.5',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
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
		id: 'claude-opus-5',
		name: 'Claude Opus 5',
		provider: 'anthropic',
		family: 'claude-opus-5',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-sonnet-5',
		name: 'Claude Sonnet 5',
		provider: 'anthropic',
		family: 'claude-sonnet-5',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-fable-5-2',
		name: 'Claude Fable 5.2',
		provider: 'anthropic',
		family: 'claude-fable-5.2',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-fable-5-1',
		name: 'Claude Fable 5.1',
		provider: 'anthropic',
		family: 'claude-fable-5.1',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 128_000,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'claude-fable-5',
		name: 'Claude Fable 5',
		provider: 'anthropic',
		family: 'claude-fable-5',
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
		id: 'gpt-4.1',
		name: 'GPT-4.1',
		provider: 'openai',
		family: 'gpt-4.1',
		maxInputTokens: 1_000_000,
		maxOutputTokens: 32_768,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'gpt-4o',
		name: 'GPT-4o',
		provider: 'openai',
		family: 'gpt-4o',
		maxInputTokens: 128_000,
		maxOutputTokens: 16_384,
		toolCalling: true,
		vision: true,
	},
	{
		id: 'o3-mini',
		name: 'o3-mini',
		provider: 'openai',
		family: 'o3-mini',
		maxInputTokens: 200_000,
		maxOutputTokens: 65_536,
		toolCalling: true,
		vision: false,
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
		prompt: string | Array<Record<string, unknown>>,
		options?: Record<string, unknown>
	): Promise<unknown>;
	listModels?: (provider?: string) => Promise<unknown>;
}

interface PuterAuthApi {
	isSignedIn?: () => boolean;
	signIn?: (options?: Record<string, unknown>) => Promise<unknown>;
}

interface PuterGlobal {
	ai?: PuterAiApi;
	auth?: PuterAuthApi;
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
let puterSignInPromise: Promise<void> | null = null;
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
			puterLoadPromise = null;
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

		// Ensure *.puter.com calls try native fetch first and fall back to Stomp/Wisp on network error.
		installPuterFetchInterceptor(window);

		const timer = globalThis.setTimeout(() => {
			finishError('Timed out loading Puter AI SDK (https://js.puter.com/v2/).');
		}, PUTER_LOAD_TIMEOUT_MS);

		const attachScript = (src: string, revokeUrl?: string, allowWispFallback = false): void => {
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
					script.remove();
					if (allowWispFallback && !settled) {
						// Direct script load failed; fall back to Stomp/Wisp for filtered networks.
						void wispFetch(PUTER_SDK_URL)
							.then(async (resp) => {
								if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
								const code = await resp.text();
								if (!code || code.length < 256) throw new Error('Empty Puter SDK response');
								if (settled) return;
								const blobUrl = URL.createObjectURL(
									new Blob([code], { type: 'application/javascript; charset=utf-8' })
								);
								attachScript(blobUrl, blobUrl, false);
							})
							.catch(() => {
								globalThis.clearTimeout(timer);
								finishError(
									'Failed to load Puter AI SDK (https://js.puter.com/v2/). Check network connectivity or content blockers.'
								);
							});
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

		// Load Puter.js v2 directly first so cookies, CORS, and sign-in popups work natively;
		// fall back to Stomp/Wisp only if the direct script fails to load.
		attachScript(PUTER_SDK_URL, undefined, true);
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

const DIRECT_FIRST_PARTY_PROVIDERS = new Set([
	'claude',
	'anthropic',
	'gemini',
	'google',
	'openai',
	'openai-completion',
	'openai-responses',
	'deepseek',
]);

const DIRECT_PROVIDER_ORDER: Record<string, number> = {
	anthropic: 0,
	google: 1,
	openai: 2,
	deepseek: 3,
};

function isDirectFirstPartyEntry(rawProvider: unknown, id: string): boolean {
	if (id.includes('/')) return false;
	const p = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
	if (DIRECT_FIRST_PARTY_PROVIDERS.has(p)) return true;
	return /^(claude-|gemini-|gpt-|o1|o3|o4|deepseek-)/i.test(id);
}

function normalizeRawModelList(raw: unknown): PuterModelInfo[] {
	const items: unknown[] = Array.isArray(raw)
		? raw
		: raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown[] }).models)
			? (raw as { models: unknown[] }).models
			: raw && typeof raw === 'object'
				? Object.values(raw as Record<string, unknown>)
				: [];

	const seen = new Set<string>();
	const curatedList: PuterModelInfo[] = [];
	for (const curated of PUTER_CURATED_MODELS) {
		seen.add(curated.id);
		curatedList.push(curated);
	}

	// Keep direct first-party providers (claude/anthropic, gemini/google, openai, deepseek)
	// ahead of third-party catalogs (alibaba, openrouter, etc.) so pickers never truncate them.
	const directDiscovered: PuterModelInfo[] = [];
	const otherDiscovered: PuterModelInfo[] = [];

	for (const entry of items) {
		if (!entry) continue;
		if (typeof entry === 'string') {
			const id = entry.trim();
			if (!id || seen.has(id)) continue;
			seen.add(id);
			const model: PuterModelInfo = {
				id,
				name: id,
				provider: normalizeProvider('', id),
				family: id,
				maxInputTokens: 128_000,
				maxOutputTokens: 32_768,
				toolCalling: true,
			};
			if (isDirectFirstPartyEntry('', id)) {
				directDiscovered.push(model);
			} else {
				otherDiscovered.push(model);
			}
			continue;
		}
		if (typeof entry !== 'object') continue;
		const rec = entry as Record<string, unknown>;
		const id = typeof rec.id === 'string' ? rec.id.trim() : typeof rec.name === 'string' ? rec.name.trim() : '';
		if (!id || seen.has(id)) continue;
		seen.add(id);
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
		const model: PuterModelInfo = {
			id,
			name,
			provider: normalizeProvider(rec.provider, id),
			family: id,
			maxInputTokens,
			maxOutputTokens,
			toolCalling: true,
		};
		if (isDirectFirstPartyEntry(rec.provider, id)) {
			directDiscovered.push(model);
		} else {
			otherDiscovered.push(model);
		}
	}

	directDiscovered.sort((a, b) => {
		const pa = DIRECT_PROVIDER_ORDER[a.provider] ?? 99;
		const pb = DIRECT_PROVIDER_ORDER[b.provider] ?? 99;
		if (pa !== pb) return pa - pb;
		return a.id.localeCompare(b.id);
	});

	return [...curatedList, ...directDiscovered, ...otherDiscovered];
}

export function getCachedPuterModels(): ReadonlyArray<PuterModelInfo> {
	return cachedLiveModels ?? PUTER_CURATED_MODELS;
}

export async function listPuterModels(forceRefresh = false): Promise<PuterModelInfo[]> {
	if (!forceRefresh && cachedLiveModels) {
		return cachedLiveModels;
	}
	if (!forceRefresh && liveModelsPromise) {
		return liveModelsPromise;
	}

	liveModelsPromise = (async () => {
		const hostPuter =
			typeof window !== 'undefined' ? window.__vibeosIdeHostBridge?.puter : undefined;
		if (hostPuter && typeof hostPuter.listModels === 'function') {
			try {
				const remote = await hostPuter.listModels(forceRefresh);
				const normalized = normalizeRawModelList(remote);
				if (normalized.length > 0) {
					cachedLiveModels = normalized;
					return normalized;
				}
			} catch {
				// Fall through to direct fetch or curated model list.
			}
		}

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
			const resp = await fetch(PUTER_MODELS_DETAILS_URL).catch(() =>
				wispFetch(PUTER_MODELS_DETAILS_URL)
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

	// Pass modern 2026 model IDs, cached live IDs, and provider-qualified IDs straight through untouched.
	if (
		CURATED_MODEL_IDS.has(lower) ||
		Boolean(cachedLiveModels?.some((m) => m.id.toLowerCase() === lower)) ||
		clean.includes('/') ||
		clean.includes(':') ||
		/^claude-(?:opus|sonnet|haiku|fable)-(?:4-[5-9]|5)/i.test(lower) ||
		/^gemini-3(?:\.\d+)?-/i.test(lower) ||
		/^gpt-(?:4(?:\.\d+|o)|5(?:\.\d+)?)/i.test(lower) ||
		/^deepseek-v4/i.test(lower) ||
		/^(?:o3|o4)(?:-|$)/i.test(lower)
	) {
		return clean;
	}

	// Map legacy/alias names to current 2026 equivalents.
	if (lower === 'opus' || lower === 'sonnet' || lower === 'haiku' || lower === 'fable' || lower.includes('claude')) {
		if (lower.includes('opus')) return 'claude-opus-5-5';
		if (lower.includes('haiku')) return 'claude-haiku-5-5';
		if (lower.includes('fable')) return 'claude-fable-5-2';
		return 'claude-sonnet-5-5';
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

export const resolvePuterModel = mapToPuterModel;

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

const PUTER_SIGN_IN_REQUIRED_MSG =
	'Puter sign-in is required to contact the AI backend (you cancelled or closed the sign-in window). Retry your prompt to sign in to Puter.';

const PUTER_AUTH_ERROR_RE =
	/\b(auth|auth_canceled|auth_cancelled|unauthorized|unauthenticated|forbidden|not_authenticated|no_auth|no_user|not_logged_in|token_auth_failed|whoami|sign[\s_-]?in|log[\s_-]?in|popup|user_denied)\b|cancel(?:led|ed)?|closed|dismissed|aborted/i;

interface ExtractedPuterErrorInfo {
	messages: string[];
	codes: string[];
	statuses: number[];
}

function isPuterSignedIn(): boolean | null {
	const g = globalThis as unknown as { puter?: PuterGlobal };
	if (g.puter?.auth && typeof g.puter.auth.isSignedIn === 'function') {
		try {
			return Boolean(g.puter.auth.isSignedIn());
		} catch {
			return null;
		}
	}
	return null;
}

function isUsableErrorString(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	if (!trimmed) return false;
	if (trimmed.toLowerCase() === '[object object]') return false;
	return true;
}

function collectPuterErrorInfo(
	value: unknown,
	out: ExtractedPuterErrorInfo,
	seen: Set<unknown>,
	depth = 0
): void {
	if (value === null || value === undefined || depth > 5) return;
	if (typeof value === 'string') {
		if (isUsableErrorString(value)) out.messages.push(value.trim());
		return;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		out.messages.push(String(value));
		return;
	}
	if (typeof value !== 'object') return;
	if (seen.has(value)) return;
	seen.add(value);

	if (value instanceof Error) {
		if (isUsableErrorString(value.message)) {
			out.messages.push(value.message.trim());
		}
		const rec = value as unknown as Record<string, unknown>;
		if (rec.cause !== undefined) {
			collectPuterErrorInfo(rec.cause, out, seen, depth + 1);
		}
		if (rec.error !== undefined) {
			collectPuterErrorInfo(rec.error, out, seen, depth + 1);
		}
		if (typeof rec.code === 'string' && rec.code.trim()) {
			out.codes.push(rec.code.trim());
		}
		if (typeof rec.status === 'number' && Number.isFinite(rec.status)) {
			out.statuses.push(rec.status);
		}
		return;
	}

	const rec = value as Record<string, unknown>;
	if (rec.error !== undefined && rec.error !== null && rec.error !== false) {
		collectPuterErrorInfo(rec.error, out, seen, depth + 1);
	}

	for (const key of ['message', 'msg', 'detail', 'details', 'reason', 'description', 'statusText']) {
		const candidate = rec[key];
		if (isUsableErrorString(candidate)) {
			out.messages.push(candidate.trim());
		} else if (candidate && typeof candidate === 'object') {
			collectPuterErrorInfo(candidate, out, seen, depth + 1);
		}
	}

	for (const key of ['code', 'error_code', 'type', 'delegate']) {
		const candidate = rec[key];
		if (isUsableErrorString(candidate)) {
			out.codes.push(candidate.trim());
		} else if (typeof candidate === 'number' && Number.isFinite(candidate)) {
			out.codes.push(String(candidate));
		}
	}

	for (const key of ['status', 'statusCode', 'httpStatus']) {
		const candidate = rec[key];
		if (typeof candidate === 'number' && Number.isFinite(candidate)) {
			out.statuses.push(candidate);
		}
	}
}

function isPuterAuthErrorFromInfo(info: ExtractedPuterErrorInfo): boolean {
	if (info.statuses.some((s) => s === 401 || s === 403)) {
		return true;
	}
	const combined = [...info.messages, ...info.codes].join(' ');
	if (combined && PUTER_AUTH_ERROR_RE.test(combined)) {
		return true;
	}
	if (isPuterSignedIn() === false && !combined && info.statuses.length === 0) {
		return true;
	}
	return false;
}

export function isPuterAuthError(err: unknown): boolean {
	const info: ExtractedPuterErrorInfo = { messages: [], codes: [], statuses: [] };
	collectPuterErrorInfo(err, info, new Set());
	return isPuterAuthErrorFromInfo(info);
}

export function formatPuterError(err: unknown): string {
	if (err === null || err === undefined) {
		return isPuterSignedIn() === false
			? PUTER_SIGN_IN_REQUIRED_MSG
			: 'Unknown AI backend error.';
	}

	const info: ExtractedPuterErrorInfo = { messages: [], codes: [], statuses: [] };
	collectPuterErrorInfo(err, info, new Set());

	const primaryMsg = info.messages.find((m) => m.length > 0);
	const primaryCode = info.codes.find((c) => c.length > 0);
	const primaryStatus = info.statuses.find((s) => s > 0);

	if (primaryMsg && primaryMsg.startsWith(PUTER_SIGN_IN_REQUIRED_MSG)) {
		return primaryMsg;
	}

	if (isPuterAuthErrorFromInfo(info)) {
		const details: string[] = [];
		if (primaryMsg) details.push(primaryMsg);
		if (
			primaryCode &&
			(!primaryMsg || !primaryMsg.toLowerCase().includes(primaryCode.toLowerCase()))
		) {
			details.push(primaryCode);
		}
		if (primaryStatus && (!primaryMsg || !primaryMsg.includes(String(primaryStatus)))) {
			details.push(`HTTP ${primaryStatus}`);
		}
		return details.length > 0
			? `${PUTER_SIGN_IN_REQUIRED_MSG} [${details.join(', ')}]`
			: PUTER_SIGN_IN_REQUIRED_MSG;
	}

	if (primaryMsg) {
		const extras: string[] = [];
		if (primaryCode && !primaryMsg.toLowerCase().includes(primaryCode.toLowerCase())) {
			extras.push(primaryCode);
		}
		if (primaryStatus && !primaryMsg.includes(String(primaryStatus))) {
			extras.push(`HTTP ${primaryStatus}`);
		}
		return extras.length > 0 ? `${primaryMsg} (${extras.join(', ')})` : primaryMsg;
	}

	if (primaryCode || primaryStatus) {
		const parts: string[] = [];
		if (primaryCode) parts.push(primaryCode);
		if (primaryStatus) parts.push(`HTTP ${primaryStatus}`);
		return `Puter AI error (${parts.join(', ')})`;
	}

	if (typeof err === 'object') {
		try {
			const serialized = JSON.stringify(err);
			if (serialized && serialized !== '{}' && serialized !== '[]') {
				return serialized.length > 240 ? `${serialized.slice(0, 237)}...` : serialized;
			}
		} catch {
			// Ignore circular JSON serialization errors.
		}
		return isPuterSignedIn() === false
			? PUTER_SIGN_IN_REQUIRED_MSG
			: 'Unknown AI backend error.';
	}

	const fallback = String(err).trim();
	if (!fallback || fallback.toLowerCase() === '[object object]') {
		return isPuterSignedIn() === false
			? PUTER_SIGN_IN_REQUIRED_MSG
			: 'Unknown AI backend error.';
	}
	return fallback;
}

function toPuterError(err: unknown): Error {
	const message = formatPuterError(err);
	if (err instanceof Error && err.message === message) {
		return err;
	}
	return new Error(message);
}

function isPuterErrorResponse(resp: unknown): boolean {
	if (!resp || typeof resp !== 'object') return false;
	const rec = resp as Record<string, unknown>;
	if (rec.success === false) return true;
	if (
		rec.error !== undefined &&
		rec.error !== null &&
		rec.error !== false &&
		!extractResponseText(resp)
	) {
		return true;
	}
	return false;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return (
		Boolean(value) &&
		typeof value === 'object' &&
		typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === 'function'
	);
}

const VIBEOS_AGENT_HOME = '/home/user';
const VIBEOS_MAX_TOOL_ROUNDS = 4;
const VIBEOS_TOOL_FENCE_OPEN = '```vibeos-tool';

const VIBEOS_AGENT_SYSTEM_PROMPT = [
	'You are an AI coding agent running inside vibeOS with real shell and filesystem access rooted at /home/user.',
	'You CAN execute real shell commands and read, list, or write files on this system. Never claim you lack shell or filesystem access.',
	'Whenever the user asks to run a command, list files, inspect code, or edit files, immediately invoke the provided tools (run_command, list_dir, read_file, write_file).',
	'If native tool calling is not available for the current model, emit a fenced tool block instead:',
	'```vibeos-tool',
	'{"tool":"run_command","command":"ls -la","cwd":"/home/user"}',
	'```',
	'Supported fallback tools: run_command (command, cwd), list_dir (path), read_file (path), write_file (path, content).',
	'After receiving tool output, answer concisely using the real results.',
].join('\n');

const VIBEOS_AGENT_TOOLS = [
	{
		type: 'function',
		function: {
			name: 'run_command',
			description: 'Execute a shell command inside the vibeOS Linux environment.',
			parameters: {
				type: 'object',
				properties: {
					command: { type: 'string', description: 'Shell command line to run.' },
					cwd: { type: 'string', description: 'Working directory (defaults to /home/user).' },
				},
				required: ['command'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'list_dir',
			description: 'List files and subdirectories in a vibeOS directory.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Directory path (defaults to /home/user).' },
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'read_file',
			description: 'Read a UTF-8 text file from the vibeOS filesystem.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the file to read.' },
				},
				required: ['path'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'write_file',
			description: 'Write UTF-8 text content to a file in the vibeOS filesystem.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the file to write.' },
					content: { type: 'string', description: 'Text content to write.' },
				},
				required: ['path', 'content'],
			},
		},
	},
] as const;

interface NormalizedToolCall {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

function normalizeAgentPath(raw?: string, baseDir = VIBEOS_AGENT_HOME): string {
	const trimmed = String(raw || baseDir).trim();
	const expanded =
		trimmed === '~'
			? VIBEOS_AGENT_HOME
			: trimmed.startsWith('~/')
				? `${VIBEOS_AGENT_HOME}/${trimmed.slice(2)}`
				: trimmed;
	const combined = expanded.startsWith('/') ? expanded : `${baseDir}/${expanded}`;
	const parts: string[] = [];
	for (const seg of combined.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

function parentAgentDir(filePath: string): string {
	const norm = normalizeAgentPath(filePath);
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '/' : norm.slice(0, idx);
}

async function execVibeosAgentCommand(
	command: string,
	cwd = VIBEOS_AGENT_HOME
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	const normCwd = normalizeAgentPath(cwd);
	const hostBridge =
		typeof window !== 'undefined' ? window.__vibeosIdeHostBridge : undefined;
	if (hostBridge && typeof hostBridge.execCommand === 'function') {
		return await hostBridge.execCommand(command, normCwd);
	}
	const kernel = await getKernel();
	const res = await kernel.exec(command, { cwd: normCwd });
	return {
		stdout: res.stdout,
		stderr: res.stderr,
		exitCode: res.exitCode,
	};
}

function formatAgentCommandBlock(
	label: string,
	output: string,
	exitCode?: number
): string {
	const lines: string[] = [label];
	const cleanOut = output.replace(/\r?\n$/, '');
	if (cleanOut) {
		lines.push(cleanOut);
	} else if (exitCode === undefined || exitCode === 0) {
		lines.push('(no output)');
	}
	if (typeof exitCode === 'number' && exitCode !== 0) {
		lines.push(`[exit ${exitCode}]`);
	}
	return `\`\`\`sh\n${lines.join('\n')}\n\`\`\``;
}

async function executeVibeosAgentTool(
	rawName: string,
	args: Record<string, unknown>,
	defaultCwd = VIBEOS_AGENT_HOME
): Promise<{ label: string; output: string; markdownBlock: string }> {
	const name = rawName.trim().toLowerCase();
	try {
		if (name === 'run_command' || name === 'bash' || name === 'shell' || name === 'exec' || name === 'run') {
			const cmd = String(args.command ?? args.cmd ?? '').trim();
			if (!cmd) {
				return {
					label: '$ (empty)',
					output: 'Error: missing command',
					markdownBlock: formatAgentCommandBlock('$ (empty)', 'Error: missing command', 1),
				};
			}
			const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : defaultCwd;
			const res = await execVibeosAgentCommand(cmd, cwd);
			const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
			const output =
				(combined || '(no output)') + (res.exitCode !== 0 ? `\n[exit ${res.exitCode}]` : '');
			return {
				label: `$ ${cmd}`,
				output,
				markdownBlock: formatAgentCommandBlock(`$ ${cmd}`, combined, res.exitCode),
			};
		}

		if (name === 'list_dir' || name === 'ls' || name === 'list_directory' || name === 'readdir') {
			const target = normalizeAgentPath(
				typeof args.path === 'string' ? args.path : typeof args.cwd === 'string' ? args.cwd : defaultCwd,
				defaultCwd
			);
			const entries = await fsPromises.readdir(target, { withFileTypes: true });
			const sorted = entries
				.map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
				.sort((a, b) => a.localeCompare(b));
			const output = sorted.length > 0 ? sorted.join('\n') : '(empty directory)';
			return {
				label: `$ ls ${target}`,
				output,
				markdownBlock: formatAgentCommandBlock(`$ ls ${target}`, output),
			};
		}

		if (name === 'read_file' || name === 'cat') {
			const rawPath = typeof args.path === 'string' ? args.path : '';
			if (!rawPath.trim()) {
				return {
					label: 'read_file',
					output: 'Error: missing path',
					markdownBlock: formatAgentCommandBlock('read_file', 'Error: missing path', 1),
				};
			}
			const target = normalizeAgentPath(rawPath, defaultCwd);
			const text = await fsPromises.readFile(target, 'utf8');
			const output = text || '(empty file)';
			const preview = output.length > 1600 ? `${output.slice(0, 1600)}\n... (${output.length} chars)` : output;
			return {
				label: `$ cat ${target}`,
				output,
				markdownBlock: formatAgentCommandBlock(`$ cat ${target}`, preview),
			};
		}

		if (name === 'write_file') {
			const rawPath = typeof args.path === 'string' ? args.path : '';
			if (!rawPath.trim()) {
				return {
					label: 'write_file',
					output: 'Error: missing path',
					markdownBlock: formatAgentCommandBlock('write_file', 'Error: missing path', 1),
				};
			}
			const target = normalizeAgentPath(rawPath, defaultCwd);
			const content = typeof args.content === 'string' ? args.content : '';
			const dir = parentAgentDir(target);
			if (dir !== '/') {
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => undefined);
			}
			await fsPromises.writeFile(target, content, 'utf8');
			const output = `Wrote ${content.length} bytes to ${target}`;
			return {
				label: `$ write_file ${target}`,
				output,
				markdownBlock: formatAgentCommandBlock(`$ write_file ${target}`, output),
			};
		}

		const unknownMsg = `Unknown tool: ${rawName}`;
		return {
			label: rawName || 'tool',
			output: unknownMsg,
			markdownBlock: formatAgentCommandBlock(rawName || 'tool', unknownMsg, 1),
		};
	} catch (err) {
		const msg = formatPuterError(err);
		return {
			label: rawName || 'tool',
			output: `Error: ${msg}`,
			markdownBlock: formatAgentCommandBlock(rawName || 'tool', `Error: ${msg}`, 1),
		};
	}
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
	if (!raw) return {};
	if (typeof raw === 'object' && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) return {};
		try {
			const parsed = JSON.parse(trimmed);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Ignore malformed JSON arguments.
		}
	}
	return {};
}

interface StreamingToolCallAcc {
	id: string;
	name: string;
	argsText: string;
	argsObj?: Record<string, unknown>;
}

function collectToolCallsFromObject(
	obj: unknown,
	accMap: Map<number, StreamingToolCallAcc>,
	completedList: NormalizedToolCall[]
): void {
	if (!obj || typeof obj !== 'object') return;
	const rec = obj as Record<string, unknown>;

	const candidateArrays: unknown[] = [];
	if (Array.isArray(rec.tool_calls)) candidateArrays.push(rec.tool_calls);
	if (rec.message && typeof rec.message === 'object') {
		const msg = rec.message as Record<string, unknown>;
		if (Array.isArray(msg.tool_calls)) candidateArrays.push(msg.tool_calls);
		if (Array.isArray(msg.content)) {
			for (const block of msg.content) {
				if (block && typeof block === 'object') {
					const b = block as Record<string, unknown>;
					if (b.type === 'tool_use' && typeof b.name === 'string') {
						completedList.push({
							id: typeof b.id === 'string' && b.id ? b.id : `call_${completedList.length + 1}`,
							name: b.name,
							arguments: parseToolArgs(b.input),
						});
					}
				}
			}
		}
	}
	if (rec.delta && typeof rec.delta === 'object') {
		const delta = rec.delta as Record<string, unknown>;
		if (Array.isArray(delta.tool_calls)) candidateArrays.push(delta.tool_calls);
	}
	if (Array.isArray(rec.choices) && rec.choices.length > 0) {
		const first = rec.choices[0] as Record<string, unknown>;
		if (first && typeof first === 'object') {
			if (first.message && typeof first.message === 'object') {
				const msg = first.message as Record<string, unknown>;
				if (Array.isArray(msg.tool_calls)) candidateArrays.push(msg.tool_calls);
			}
			if (first.delta && typeof first.delta === 'object') {
				const delta = first.delta as Record<string, unknown>;
				if (Array.isArray(delta.tool_calls)) candidateArrays.push(delta.tool_calls);
			}
		}
	}

	for (const arr of candidateArrays) {
		if (!Array.isArray(arr)) continue;
		for (let i = 0; i < arr.length; i++) {
			const rawCall = arr[i];
			if (!rawCall || typeof rawCall !== 'object') continue;
			const call = rawCall as Record<string, unknown>;
			const fn =
				call.function && typeof call.function === 'object'
					? (call.function as Record<string, unknown>)
					: call;
			const idx = typeof call.index === 'number' ? call.index : i;
			let slot = accMap.get(idx);
			if (!slot) {
				slot = {
					id: typeof call.id === 'string' && call.id ? call.id : `call_${Date.now().toString(36)}_${idx}`,
					name: '',
					argsText: '',
				};
				accMap.set(idx, slot);
			}
			if (typeof call.id === 'string' && call.id) slot.id = call.id;
			if (typeof fn.name === 'string' && fn.name) slot.name = fn.name;
			if (typeof fn.arguments === 'string') {
				slot.argsText += fn.arguments;
			} else if (fn.arguments && typeof fn.arguments === 'object') {
				slot.argsObj = fn.arguments as Record<string, unknown>;
			} else if (fn.input && typeof fn.input === 'object') {
				slot.argsObj = fn.input as Record<string, unknown>;
			}
		}
	}
}

function finalizeCollectedToolCalls(
	accMap: Map<number, StreamingToolCallAcc>,
	completedList: NormalizedToolCall[]
): NormalizedToolCall[] {
	const out: NormalizedToolCall[] = [...completedList];
	const indices = [...accMap.keys()].sort((a, b) => a - b);
	for (const idx of indices) {
		const slot = accMap.get(idx);
		if (!slot || !slot.name) continue;
		out.push({
			id: slot.id,
			name: slot.name,
			arguments: slot.argsObj ?? parseToolArgs(slot.argsText),
		});
	}
	return out;
}

function parseFallbackToolBlocks(text: string): NormalizedToolCall[] {
	const calls: NormalizedToolCall[] = [];
	const re = /```vibeos-tool\s*([\s\S]*?)```/gi;
	let match: RegExpExecArray | null;
	let seq = 1;
	while ((match = re.exec(text)) !== null) {
		const body = match[1].trim();
		if (!body) continue;
		try {
			const parsed = JSON.parse(body) as unknown;
			const items = Array.isArray(parsed) ? parsed : [parsed];
			for (const item of items) {
				if (!item || typeof item !== 'object') continue;
				const rec = item as Record<string, unknown>;
				const name = typeof rec.tool === 'string' ? rec.tool : typeof rec.name === 'string' ? rec.name : '';
				if (!name) continue;
				calls.push({
					id: `vibeos_tag_${seq++}`,
					name,
					arguments: rec,
				});
			}
		} catch {
			// Ignore malformed fallback tool block JSON.
		}
	}
	return calls;
}

function stripFallbackToolBlocks(text: string): string {
	return text.replace(/```vibeos-tool\s*[\s\S]*?```/gi, '').trim();
}

async function ensurePuterSignedIn(): Promise<void> {
	const g = globalThis as unknown as { puter?: PuterGlobal };
	const auth = g.puter?.auth;
	if (!auth || typeof auth.isSignedIn !== 'function' || typeof auth.signIn !== 'function') {
		return;
	}
	let signedIn: boolean;
	try {
		signedIn = Boolean(auth.isSignedIn());
	} catch {
		return;
	}
	if (signedIn) {
		return;
	}
	if (!puterSignInPromise) {
		puterSignInPromise = Promise.resolve()
			.then(async () => {
				await auth.signIn!({ attempt_temp_user_creation: true });
			})
			.finally(() => {
				puterSignInPromise = null;
			});
	}
	await puterSignInPromise;
}

export async function puterChat(
	messagesOrPrompt: string | ReadonlyArray<{ role: string; content: unknown }>,
	options?: PuterChatOptions
): Promise<string> {
	const hostPuter =
		typeof window !== 'undefined' ? window.__vibeosIdeHostBridge?.puter : undefined;
	if (hostPuter && typeof hostPuter.chat === 'function') {
		try {
			return await hostPuter.chat(messagesOrPrompt, options);
		} catch (err) {
			throw toPuterError(err);
		}
	}

	const ai = await loadPuterSdk();
	const model = mapToPuterModel(options?.model);
	const wantStream = Boolean(options?.stream || options?.onChunk);
	const enableTools = options?.enableTools !== false;
	const defaultCwd = options?.cwd || VIBEOS_AGENT_HOME;

	const baseMessages: Array<Record<string, unknown>> =
		typeof messagesOrPrompt === 'string'
			? [{ role: 'user', content: messagesOrPrompt }]
			: messagesOrPrompt.map((m) => ({
					role: m.role === 'model' ? 'assistant' : m.role || 'user',
					content: flattenContent(m.content),
				}));

	if (enableTools) {
		// Direct !command shortcut for instant shell execution in any IDE chat.
		let lastUserText = '';
		for (let i = baseMessages.length - 1; i >= 0; i--) {
			if (baseMessages[i].role === 'user') {
				lastUserText = String(baseMessages[i].content ?? '').trim();
				break;
			}
		}
		if (lastUserText.startsWith('!') && lastUserText.length > 1) {
			const bangCmd = lastUserText.slice(1).trim();
			if (bangCmd) {
				const res = await execVibeosAgentCommand(bangCmd, defaultCwd);
				const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
				const formatted = formatAgentCommandBlock(`$ ${bangCmd}`, combined, res.exitCode);
				options?.onChunk?.(formatted);
				return formatted;
			}
		}
	}

	try {
		await ensurePuterSignedIn();
	} catch (err) {
		throw toPuterError(err);
	}

	const baseOpts: Record<string, unknown> = {
		model,
		stream: wantStream,
	};
	if (typeof options?.temperature === 'number') {
		baseOpts.temperature = options.temperature;
	}
	if (typeof options?.maxTokens === 'number') {
		baseOpts.max_tokens = options.maxTokens;
	}

	if (!enableTools) {
		const payload: string | Array<Record<string, unknown>> =
			typeof messagesOrPrompt === 'string' ? messagesOrPrompt : baseMessages;
		let resp: unknown;
		try {
			resp = await ai.chat(payload, baseOpts);
			if (isPuterErrorResponse(resp)) {
				throw resp;
			}
		} catch (err) {
			throw toPuterError(err);
		}

		if (isAsyncIterable(resp)) {
			let fullText = '';
			try {
				for await (const part of resp) {
					if (isPuterErrorResponse(part)) {
						throw part;
					}
					const chunk = extractResponseText(part);
					if (chunk) {
						fullText += chunk;
						options?.onChunk?.(chunk);
					}
				}
			} catch (err) {
				throw toPuterError(err);
			}
			return fullText;
		}

		const text = extractResponseText(resp);
		if (text && options?.onChunk) {
			options.onChunk(text);
		}
		return text;
	}

	// Build conversation with vibeOS agent system prompt injected once.
	// Puter's AI gateway rejects messages with missing or empty `content`, so normalize every entry.
	const sanitizePuterMessages = (
		msgs: Array<Record<string, unknown>>,
		stripNativeTools = false
	): Array<Record<string, unknown>> => {
		const out: Array<Record<string, unknown>> = [];
		for (const raw of msgs) {
			const role = typeof raw.role === 'string' && raw.role ? raw.role : 'user';
			const textContent =
				typeof raw.content === 'string'
					? raw.content
					: raw.content != null
						? String(raw.content)
						: '';
			if (stripNativeTools && role === 'tool') {
				const toolName = typeof raw.name === 'string' && raw.name ? raw.name : 'tool';
				out.push({
					role: 'user',
					content: `[Tool ${toolName} output]\n${textContent || '(no output)'}`,
				});
				continue;
			}
			if (stripNativeTools && raw.tool_calls) {
				const callsText = textContent.trim() ? textContent : '(executed tools)';
				out.push({ role: 'assistant', content: callsText });
				continue;
			}
			if (!textContent.trim() && !raw.tool_calls) {
				// Skip empty history turns so Puter never sees an empty message.
				continue;
			}
			const next: Record<string, unknown> = {
				...raw,
				role,
				content: textContent.trim() ? textContent : 'Calling tools...',
			};
			out.push(next);
		}
		return out;
	};

	const conversation: Array<Record<string, unknown>> = sanitizePuterMessages(
		baseMessages.map((m) => ({ ...m }))
	);
	const existingSysIdx = conversation.findIndex((m) => m.role === 'system');
	if (existingSysIdx >= 0) {
		const prev = String(conversation[existingSysIdx].content ?? '');
		if (!prev.includes('vibeos-tool') && !prev.includes('run_command')) {
			conversation[existingSysIdx] = {
				role: 'system',
				content: prev ? `${prev}\n\n${VIBEOS_AGENT_SYSTEM_PROMPT}` : VIBEOS_AGENT_SYSTEM_PROMPT,
			};
		}
	} else {
		conversation.unshift({ role: 'system', content: VIBEOS_AGENT_SYSTEM_PROMPT });
	}

	let totalVisible = '';
	let nativeToolsSupported = true;

	const emitVisible = (chunk: string): void => {
		if (!chunk) return;
		totalVisible += chunk;
		options?.onChunk?.(chunk);
	};

	for (let round = 0; round < VIBEOS_MAX_TOOL_ROUNDS; round++) {
		const roundOpts: Record<string, unknown> = { ...baseOpts };
		if (nativeToolsSupported) {
			roundOpts.tools = VIBEOS_AGENT_TOOLS;
		}

		let resp: unknown;
		try {
			const payload = sanitizePuterMessages(conversation, !nativeToolsSupported);
			resp = await ai.chat(payload, roundOpts);
			if (isPuterErrorResponse(resp)) {
				throw resp;
			}
		} catch (err) {
			if (nativeToolsSupported && !isPuterAuthError(err)) {
				// Retry without native tools parameter if this Puter model rejects tool schemas or role=tool.
				nativeToolsSupported = false;
				delete roundOpts.tools;
				try {
					const fallbackPayload = sanitizePuterMessages(conversation, true);
					resp = await ai.chat(fallbackPayload, roundOpts);
					if (isPuterErrorResponse(resp)) {
						throw resp;
					}
				} catch (retryErr) {
					throw toPuterError(retryErr);
				}
			} else {
				throw toPuterError(err);
			}
		}

		const accMap = new Map<number, StreamingToolCallAcc>();
		const completedCalls: NormalizedToolCall[] = [];
		let roundRawText = '';
		let pendingBuf = '';
		let suppressedFence = false;
		let roundStreamed = '';

		const feedTextChunk = (delta: string): void => {
			if (!delta) return;
			roundRawText += delta;
			if (!options?.onChunk) return;
			if (suppressedFence) {
				pendingBuf += delta;
				return;
			}
			pendingBuf += delta;
			const fenceIdx = pendingBuf.indexOf(VIBEOS_TOOL_FENCE_OPEN);
			if (fenceIdx !== -1) {
				if (fenceIdx > 0) {
					const before = pendingBuf.slice(0, fenceIdx);
					roundStreamed += before;
					emitVisible(before);
				}
				pendingBuf = pendingBuf.slice(fenceIdx);
				suppressedFence = true;
				return;
			}
			let holdLen = 0;
			const maxCheck = Math.min(pendingBuf.length, VIBEOS_TOOL_FENCE_OPEN.length - 1);
			for (let k = maxCheck; k >= 1; k--) {
				if (VIBEOS_TOOL_FENCE_OPEN.startsWith(pendingBuf.slice(-k))) {
					holdLen = k;
					break;
				}
			}
			const flushLen = pendingBuf.length - holdLen;
			if (flushLen > 0) {
				const out = pendingBuf.slice(0, flushLen);
				roundStreamed += out;
				emitVisible(out);
				pendingBuf = pendingBuf.slice(flushLen);
			}
		};

		if (isAsyncIterable(resp)) {
			try {
				for await (const part of resp) {
					if (isPuterErrorResponse(part)) {
						throw part;
					}
					collectToolCallsFromObject(part, accMap, completedCalls);
					const chunk = extractResponseText(part);
					if (chunk) {
						feedTextChunk(chunk);
					}
				}
			} catch (err) {
				throw toPuterError(err);
			}
		} else {
			collectToolCallsFromObject(resp, accMap, completedCalls);
			const text = extractResponseText(resp);
			if (text) {
				feedTextChunk(text);
			}
		}

		const nativeCalls = finalizeCollectedToolCalls(accMap, completedCalls);
		const tagCalls = nativeCalls.length === 0 ? parseFallbackToolBlocks(roundRawText) : [];
		const activeCalls = nativeCalls.length > 0 ? nativeCalls : tagCalls;

		if (activeCalls.length === 0) {
			if (pendingBuf) {
				emitVisible(pendingBuf);
			} else if (!options?.onChunk && roundRawText) {
				totalVisible += roundRawText;
			} else if (!roundStreamed && roundRawText) {
				emitVisible(stripFallbackToolBlocks(roundRawText));
			}
			break;
		}

		// Flush any pre-tool prose if not streamed yet.
		if (!options?.onChunk) {
			const prose = stripFallbackToolBlocks(roundRawText);
			if (prose) {
				totalVisible += prose;
			}
		}

		const renderedBlocks: string[] = [];
		const toolResults: Array<{ call: NormalizedToolCall; output: string }> = [];

		for (const call of activeCalls) {
			const res = await executeVibeosAgentTool(call.name, call.arguments, defaultCwd);
			toolResults.push({ call, output: res.output });
			renderedBlocks.push(res.markdownBlock);
		}

		const prefix = totalVisible && !totalVisible.endsWith('\n') ? '\n\n' : totalVisible ? '\n' : '';
		const toolBlockText = `${prefix}${renderedBlocks.join('\n\n')}\n\n`;
		emitVisible(toolBlockText);

		if (nativeCalls.length > 0) {
			conversation.push({
				role: 'assistant',
				content: roundRawText.trim() ? roundRawText : 'Calling tools...',
				tool_calls: nativeCalls.map((c) => ({
					id: c.id,
					type: 'function',
					function: {
						name: c.name,
						arguments: JSON.stringify(c.arguments),
					},
				})),
			});
			for (const { call, output } of toolResults) {
				conversation.push({
					role: 'tool',
					tool_call_id: call.id,
					name: call.name,
					content: output && output.trim() ? output : '(no output)',
				});
			}
		} else {
			conversation.push({
				role: 'assistant',
				content: roundRawText.trim() ? roundRawText : '(executed tools)',
			});
			const summaryLines = toolResults.map(
				({ call, output }) => `[Tool ${call.name} output]\n${output || '(no output)'}`
			);
			conversation.push({
				role: 'user',
				content: `${summaryLines.join('\n\n')}\n\nRespond concisely to the user using the actual tool output above.`,
			});
		}
	}

	return totalVisible;
}

function readHeadersMap(headersInit?: HeadersInit): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headersInit) return out;
	if (typeof (headersInit as Headers).forEach === 'function') {
		(headersInit as Headers).forEach((value, key) => {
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
				const msg = formatPuterError(err);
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
	const models = cachedLiveModels ?? PUTER_CURATED_MODELS;
	return jsonResponse({
		object: 'list',
		data: models.map((m) => ({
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
		const message = formatPuterError(err);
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
		if (
			!effectiveInit &&
			input &&
			typeof input === 'object' &&
			'url' in input &&
			typeof (input as Request).clone === 'function'
		) {
			const cloned = (input as Request).clone();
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
			// Try native browser fetch first for *.puter.com so cookies, credentials: 'include',
			// CORS, and signin_session auth work properly; fall back to wispFetch only on network error.
			if (/^https?:\/\/(?:[^/]+\.)?puter\.com(?:\/|$)/i.test(urlStr)) {
				try {
					return await originalFetch(input, init);
				} catch {
					return await wispFetch(urlStr, effectiveInit);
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
