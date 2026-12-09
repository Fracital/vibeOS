// Puter AI backend and API fetch interceptor for vibeOS AI Electron apps.
// Routes Anthropic, OpenAI, and Gemini API calls through Puter.js v2 when no
// user-supplied API key is configured.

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

interface PuterAiApi {
	chat(
		prompt: string | Array<{ role: string; content: string }>,
		options?: Record<string, unknown>
	): Promise<unknown>;
}

interface PuterGlobal {
	ai?: PuterAiApi;
}

declare global {
	interface Window {
		puter?: PuterGlobal;
		__vibeosDemoUser?: VibeosDemoUser;
		__vibeosPuterChat?: typeof puterChat;
	}
}

const PUTER_SDK_URL = 'https://js.puter.com/v2/';
const PUTER_LOAD_TIMEOUT_MS = 15_000;
const INTERCEPTOR_INSTALLED_KEY = '__vibeosPuterFetchInstalled';

let puterLoadPromise: Promise<PuterAiApi> | null = null;

function getExistingPuterAi(): PuterAiApi | null {
	const g = globalThis as unknown as { puter?: PuterGlobal };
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
			`script[src="${PUTER_SDK_URL}"]`
		);
		if (existingScript) {
			waitForGlobal();
			return;
		}

		const script = document.createElement('script');
		script.src = PUTER_SDK_URL;
		script.async = true;
		script.crossOrigin = 'anonymous';
		script.addEventListener('load', () => {
			waitForGlobal();
		});
		script.addEventListener('error', () => {
			finishError(
				'Failed to load Puter AI SDK (https://js.puter.com/v2/). Check network connectivity or content blockers.'
			);
		});

		const timer = globalThis.setTimeout(() => {
			finishError('Timed out loading Puter AI SDK (https://js.puter.com/v2/).');
		}, PUTER_LOAD_TIMEOUT_MS);

		script.addEventListener('load', () => globalThis.clearTimeout(timer), { once: true });
		script.addEventListener('error', () => globalThis.clearTimeout(timer), { once: true });

		(document.head ?? document.documentElement).appendChild(script);
	});

	return puterLoadPromise;
}

export function mapToPuterModel(requested?: string): string {
	const raw = (requested ?? '').trim();
	if (!raw) return 'claude-3-5-sonnet';
	const lower = raw.toLowerCase();

	if (lower.includes('claude')) {
		if (lower.includes('opus')) return 'claude-opus-4';
		if (lower.includes('sonnet-4') || lower.includes('4-sonnet') || lower.includes('claude-4')) {
			return 'claude-sonnet-4';
		}
		if (lower.includes('3-7') || lower.includes('3.7')) return 'claude-3-7-sonnet';
		if (lower.includes('haiku')) return 'claude-3-5-haiku';
		return 'claude-3-5-sonnet';
	}

	if (lower.includes('gemini')) {
		if (lower.includes('flash')) return 'gemini-2.5-flash';
		return 'gemini-2.5-pro';
	}

	if (lower.includes('gpt') || lower.startsWith('o1') || lower.startsWith('o3') || lower.startsWith('o4')) {
		if (lower.includes('4o-mini')) return 'gpt-4o-mini';
		if (lower.includes('4.1')) return 'gpt-4.1';
		if (lower.startsWith('o3')) return 'o3-mini';
		if (lower.startsWith('o1')) return 'o1-mini';
		return 'gpt-4o';
	}

	return raw;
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
	}
	return content == null ? '' : String(content);
}

function extractResponseText(resp: unknown): string {
	if (typeof resp === 'string') return resp;
	if (!resp || typeof resp !== 'object') return resp == null ? '' : String(resp);
	const rec = resp as Record<string, unknown>;
	if (rec.message && typeof rec.message === 'object') {
		const msg = rec.message as Record<string, unknown>;
		if (msg.content !== undefined) {
			return flattenContent(msg.content);
		}
	}
	if (typeof rec.text === 'string') return rec.text;
	if (rec.content !== undefined) return flattenContent(rec.content);
	if (rec.delta && typeof rec.delta === 'object') {
		const delta = rec.delta as Record<string, unknown>;
		if (typeof delta.text === 'string') return delta.text;
		if (typeof delta.content === 'string') return delta.content;
	}
	if (Array.isArray(rec.choices) && rec.choices.length > 0) {
		const first = rec.choices[0] as Record<string, unknown>;
		if (first.delta && typeof first.delta === 'object') {
			const delta = first.delta as Record<string, unknown>;
			if (typeof delta.content === 'string') return delta.content;
		}
		if (first.message && typeof first.message === 'object') {
			const msg = first.message as Record<string, unknown>;
			if (msg.content !== undefined) return flattenContent(msg.content);
		}
	}
	return String(resp);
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
	const requestedModel = typeof body.model === 'string' ? body.model : 'claude-3-5-sonnet';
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
	const requestedModel = typeof body.model === 'string' ? body.model : 'gpt-4o';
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
		data: [
			{ id: 'claude-3-5-sonnet', object: 'model', created, owned_by: 'anthropic' },
			{ id: 'claude-sonnet-4', object: 'model', created, owned_by: 'anthropic' },
			{ id: 'gemini-2.5-pro', object: 'model', created, owned_by: 'google' },
			{ id: 'gemini-2.5-flash', object: 'model', created, owned_by: 'google' },
			{ id: 'gpt-4o', object: 'model', created, owned_by: 'openai' },
		],
	});
}

async function handleGeminiGenerateContent(
	parsedUrl: URL,
	body: Record<string, unknown>,
	isStream: boolean
): Promise<Response> {
	const modelMatch = parsedUrl.pathname.match(/\/models\/([^/:]+)/i);
	const requestedModel = modelMatch?.[1] || 'gemini-2.5-pro';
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
