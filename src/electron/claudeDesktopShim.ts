// Real Claude Desktop (patrickjaja/claude-desktop-extra) launcher and demo-mode shims.
// Loads the chunked upstream app.asar via asar-manifest.json, stubs Linux-only native
// addons (claude_native, keytar, electron-updater), mocks Claude.ai account/org/bootstrap
// endpoints for the locked-in Darcy Reed (Claude Max / Ultra) demo user, and routes chat
// completions through puterAiBackend.
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { launchAsarApp } from './loader';
import {
	handlePuterApiFetch,
	installPuterFetchInterceptor,
	mapToPuterModel,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterMessage,
} from './puterAiBackend';

const CLAUDE_SHIM_INSTALLED_KEY = '__vibeosClaudeDesktopShimInstalled';
const CLAUDE_FETCH_INSTALLED_KEY = '__vibeosClaudeFetchInstalled';

export const CLAUDE_DEMO_ACCOUNT_UUID = '00000000-0000-4000-8000-00000000d4c1';
export const CLAUDE_DEMO_ORG_UUID = '00000000-0000-4000-8000-0000000000a1';
export const CLAUDE_DEMO_MEMBERSHIP_UUID = '00000000-0000-4000-8000-0000000000b1';

export interface ClaudeDemoOrganization {
	uuid: string;
	name: string;
	billing_type: 'stripe_subscription';
	rate_limit_tier: 'default_claude_max_20x';
	active_plan: 'ultra';
	capabilities: string[];
	active_flags: string[];
	created_at: string;
	updated_at: string;
}

export interface ClaudeDemoAccount {
	uuid: string;
	full_name: string;
	display_name: string;
	email_address: string;
	verified_phone_number: string | null;
	has_birth_date: boolean;
	active_plan: 'ultra';
	billing_type: 'stripe_subscription';
	rate_limit_tier: 'default_claude_max_20x';
	memberships: Array<{
		uuid: string;
		role: string;
		organization: ClaudeDemoOrganization;
	}>;
	settings: Record<string, unknown>;
}

export const CLAUDE_DEMO_ORGANIZATION: ClaudeDemoOrganization = {
	uuid: CLAUDE_DEMO_ORG_UUID,
	name: `${VIBEOS_DEMO_USER.name}'s Organization`,
	billing_type: 'stripe_subscription',
	rate_limit_tier: 'default_claude_max_20x',
	active_plan: 'ultra',
	capabilities: [
		'chat',
		'claude_pro',
		'claude_max',
		'claude_ultra',
		'artifacts',
		'projects',
		'code_execution',
		'mcp',
		'computer_use',
		'extended_thinking',
	],
	active_flags: [],
	created_at: '2025-01-15T00:00:00.000Z',
	updated_at: '2026-12-09T00:00:00.000Z',
};

export const CLAUDE_DEMO_ACCOUNT: ClaudeDemoAccount = {
	uuid: CLAUDE_DEMO_ACCOUNT_UUID,
	full_name: VIBEOS_DEMO_USER.name,
	display_name: 'Darcy',
	email_address: VIBEOS_DEMO_USER.email,
	verified_phone_number: null,
	has_birth_date: true,
	active_plan: 'ultra',
	billing_type: 'stripe_subscription',
	rate_limit_tier: 'default_claude_max_20x',
	memberships: [
		{
			uuid: CLAUDE_DEMO_MEMBERSHIP_UUID,
			role: 'owner',
			organization: CLAUDE_DEMO_ORGANIZATION,
		},
	],
	settings: {
		claude_console_privacy: 'default',
		preview_feature_uses_artifacts: true,
		preview_feature_uses_latex: true,
		enabled_artifacts_attachment: true,
		enabled_monkeys_in_a_barrel: true,
	},
};

export const CLAUDE_DEMO_BOOTSTRAP = {
	account: CLAUDE_DEMO_ACCOUNT,
	organizations: [CLAUDE_DEMO_ORGANIZATION],
	active_organization_uuid: CLAUDE_DEMO_ORG_UUID,
	active_plan: 'ultra' as const,
	billing_type: 'stripe_subscription' as const,
	rate_limit_tier: 'default_claude_max_20x' as const,
	model_selector_config: {
		default_model: 'claude-sonnet-4-20250514',
		models: [
			{
				id: 'claude-sonnet-4-20250514',
				name: 'Claude Sonnet 4',
				description: 'Balanced speed and intelligence via Puter AI',
				puter_model: 'claude-sonnet-4',
			},
			{
				id: 'claude-3-5-sonnet-20241022',
				name: 'Claude 3.5 Sonnet',
				description: 'Fast everyday assistant via Puter AI',
				puter_model: 'claude-3-5-sonnet',
			},
			{
				id: 'claude-3-7-sonnet-20250219',
				name: 'Claude 3.7 Sonnet',
				description: 'Hybrid reasoning via Puter AI',
				puter_model: 'claude-3-7-sonnet',
			},
			{
				id: 'claude-opus-4-20250514',
				name: 'Claude Opus 4',
				description: 'Deep reasoning via Puter AI',
				puter_model: 'claude-opus-4',
			},
		],
	},
	feature_flags: {
		desktop_app_enabled: true,
		artifacts_enabled: true,
		extended_thinking_enabled: true,
		mcp_enabled: true,
	},
};

interface StoredChatMessage {
	uuid: string;
	sender: 'human' | 'assistant';
	text: string;
	created_at: string;
	updated_at: string;
	index: number;
}

interface StoredConversation {
	uuid: string;
	name: string;
	summary: string;
	model: string;
	created_at: string;
	updated_at: string;
	chat_messages: StoredChatMessage[];
}

const demoConversations = new Map<string, StoredConversation>();
const modelSelectorState = new Map<string, Record<string, unknown>>();

function makeUuid(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `claude-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
}

function parseJsonBody(body: BodyInit | null | undefined): Record<string, unknown> {
	if (typeof body === 'string') {
		try {
			const parsed = JSON.parse(body) as unknown;
			return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
		} catch {
			return {};
		}
	}
	if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
		try {
			const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
			const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
			return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
		} catch {
			return {};
		}
	}
	return {};
}

function getOrCreateConversation(convId: string, model?: string): StoredConversation {
	let conv = demoConversations.get(convId);
	if (!conv) {
		const now = new Date().toISOString();
		conv = {
			uuid: convId,
			name: 'New Chat',
			summary: '',
			model: model || 'claude-sonnet-4-20250514',
			created_at: now,
			updated_at: now,
			chat_messages: [],
		};
		demoConversations.set(convId, conv);
	}
	return conv;
}

function resolveClaudePuterModel(requested?: unknown): string {
	const raw = typeof requested === 'string' && requested.trim() ? requested.trim() : 'claude-sonnet-4';
	return mapToPuterModel(raw);
}

function wantsEventStream(init?: RequestInit): boolean {
	if (!init?.headers) return true;
	const headers = init.headers;
	if (typeof Headers !== 'undefined' && headers instanceof Headers) {
		const accept = headers.get('accept') ?? '';
		if (accept && !accept.includes('text/event-stream') && accept.includes('application/json')) {
			return false;
		}
		return true;
	}
	if (Array.isArray(headers)) {
		for (const pair of headers) {
			if (pair && pair.length >= 2 && String(pair[0]).toLowerCase() === 'accept') {
				const val = String(pair[1]).toLowerCase();
				if (val && !val.includes('text/event-stream') && val.includes('application/json')) {
					return false;
				}
			}
		}
		return true;
	}
	for (const [k, v] of Object.entries(headers as Record<string, string>)) {
		if (k.toLowerCase() === 'accept') {
			const val = String(v).toLowerCase();
			if (val && !val.includes('text/event-stream') && val.includes('application/json')) {
				return false;
			}
		}
	}
	return true;
}

async function handleClaudeConversationCompletion(
	convId: string,
	init?: RequestInit
): Promise<Response> {
	const body = parseJsonBody(init?.body);
	const prompt = typeof body.prompt === 'string' ? body.prompt : '';
	const requestedModel =
		typeof body.model === 'string' && body.model.trim()
			? body.model.trim()
			: 'claude-sonnet-4-20250514';
	const puterModel = resolveClaudePuterModel(requestedModel);

	const conv = getOrCreateConversation(convId, requestedModel);
	const now = new Date().toISOString();
	if (prompt) {
		if (conv.chat_messages.length === 0) {
			conv.name = prompt.slice(0, 60);
		}
		conv.chat_messages.push({
			uuid: makeUuid(),
			sender: 'human',
			text: prompt,
			created_at: now,
			updated_at: now,
			index: conv.chat_messages.length,
		});
	}

	const history: PuterMessage[] = conv.chat_messages.map((m) => ({
		role: m.sender === 'human' ? 'user' : 'assistant',
		content: m.text,
	}));
	if (history.length === 0) {
		history.push({ role: 'user', content: prompt || 'Hello' });
	}

	if (!wantsEventStream(init)) {
		const replyText = await puterChat(history, { model: puterModel, stream: false });
		const doneAt = new Date().toISOString();
		const assistantMsg: StoredChatMessage = {
			uuid: makeUuid(),
			sender: 'assistant',
			text: replyText,
			created_at: doneAt,
			updated_at: doneAt,
			index: conv.chat_messages.length,
		};
		conv.chat_messages.push(assistantMsg);
		conv.updated_at = doneAt;
		return jsonResponse({
			id: assistantMsg.uuid,
			type: 'completion',
			completion: replyText,
			stop_reason: 'stop_sequence',
			model: requestedModel,
		});
	}

	const encoder = new TextEncoder();
	const msgUuid = makeUuid();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const emitSse = (eventName: string, data: unknown): void => {
				controller.enqueue(
					encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
				);
			};

			let fullText = '';
			try {
				emitSse('message_start', {
					type: 'message_start',
					message: {
						id: msgUuid,
						type: 'message',
						role: 'assistant',
						model: requestedModel,
						content: [],
					},
				});
				emitSse('content_block_start', {
					type: 'content_block_start',
					index: 0,
					content_block: { type: 'text', text: '' },
				});

				fullText = await puterChat(history, {
					model: puterModel,
					stream: true,
					onChunk(delta) {
						if (!delta) return;
						emitSse('completion', {
							type: 'completion',
							id: msgUuid,
							completion: delta,
							stop_reason: null,
							model: requestedModel,
						});
						emitSse('content_block_delta', {
							type: 'content_block_delta',
							index: 0,
							delta: { type: 'text_delta', text: delta },
						});
					},
				});

				const doneAt = new Date().toISOString();
				conv.chat_messages.push({
					uuid: msgUuid,
					sender: 'assistant',
					text: fullText,
					created_at: doneAt,
					updated_at: doneAt,
					index: conv.chat_messages.length,
				});
				conv.updated_at = doneAt;

				emitSse('content_block_stop', {
					type: 'content_block_stop',
					index: 0,
				});
				emitSse('message_delta', {
					type: 'message_delta',
					delta: { stop_reason: 'end_turn', stop_sequence: null },
					usage: { output_tokens: Math.max(1, Math.ceil(fullText.length / 4)) },
				});
				emitSse('message_stop', { type: 'message_stop' });
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				emitSse('error', {
					type: 'error',
					error: { type: 'puter_backend_error', message },
				});
			} finally {
				controller.close();
			}
		},
	});

	return new Response(stream, {
		status: 200,
		headers: {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
		},
	});
}

function isClaudeApiHost(parsed: URL): boolean {
	const host = parsed.hostname.toLowerCase();
	if (
		host === 'claude.ai' ||
		host.endsWith('.claude.ai') ||
		host === 'claude.com' ||
		host.endsWith('.claude.com') ||
		host === 'api.anthropic.com'
	) {
		return true;
	}
	if (typeof location !== 'undefined' && parsed.origin === location.origin) {
		return true;
	}
	return false;
}

export async function handleClaudeDesktopApiFetch(
	url: string,
	init?: RequestInit
): Promise<Response | null> {
	let parsed: URL;
	try {
		parsed = new URL(url, typeof location !== 'undefined' ? location.href : 'https://claude.ai');
	} catch {
		return null;
	}

	const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
	const method = (init?.method ?? 'GET').toUpperCase();

	// Route Anthropic /v1/messages directly through puterAiBackend.
	if (method === 'POST' && /\/v1\/messages$/i.test(pathname)) {
		return await handlePuterApiFetch(url, init);
	}

	if (!isClaudeApiHost(parsed)) {
		return null;
	}

	// Account & auth endpoints.
	if (
		method === 'GET' &&
		(pathname === '/api/auth/current_account' || pathname === '/api/account')
	) {
		return jsonResponse(CLAUDE_DEMO_ACCOUNT);
	}

	// Organizations list.
	if (method === 'GET' && pathname === '/api/organizations') {
		return jsonResponse([CLAUDE_DEMO_ORGANIZATION]);
	}

	// Bootstrap configuration (global or org-scoped).
	if (
		method === 'GET' &&
		(pathname === '/api/bootstrap' ||
			/^\/api\/organizations\/[^/]+\/bootstrap$/i.test(pathname))
	) {
		return jsonResponse(CLAUDE_DEMO_BOOTSTRAP);
	}

	// Model selector state persistence.
	const modelStateMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/model_selector_state\/([^/]+)$/i
	);
	if (modelStateMatch) {
		const surface = decodeURIComponent(modelStateMatch[1]);
		if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
			const nextState = parseJsonBody(init?.body);
			modelSelectorState.set(surface, nextState);
			return jsonResponse({ surface, ...nextState });
		}
		return jsonResponse(
			modelSelectorState.get(surface) ?? {
				surface,
				model: 'claude-sonnet-4-20250514',
			}
		);
	}

	// Chat conversation completion streaming endpoint.
	const completionMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/chat_conversations\/([^/]+)\/completion$/i
	);
	if (method === 'POST' && completionMatch) {
		const convId = decodeURIComponent(completionMatch[1]);
		return await handleClaudeConversationCompletion(convId, init);
	}

	// List or create chat conversations.
	if (/^\/api\/organizations\/[^/]+\/chat_conversations$/i.test(pathname)) {
		if (method === 'GET') {
			const list = Array.from(demoConversations.values()).sort((a, b) =>
				b.updated_at.localeCompare(a.updated_at)
			);
			return jsonResponse(list);
		}
		if (method === 'POST') {
			const body = parseJsonBody(init?.body);
			const convId =
				typeof body.uuid === 'string' && body.uuid.trim() ? body.uuid.trim() : makeUuid();
			const conv = getOrCreateConversation(
				convId,
				typeof body.model === 'string' ? body.model : undefined
			);
			if (typeof body.name === 'string' && body.name.trim()) {
				conv.name = body.name.trim();
			}
			return jsonResponse(conv, 201);
		}
	}

	// Fetch or delete a single conversation.
	const singleConvMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/chat_conversations\/([^/]+)$/i
	);
	if (singleConvMatch) {
		const convId = decodeURIComponent(singleConvMatch[1]);
		if (method === 'GET') {
			return jsonResponse(getOrCreateConversation(convId));
		}
		if (method === 'DELETE') {
			demoConversations.delete(convId);
			return new Response(null, { status: 204 });
		}
	}

	return null;
}

// ---------------------------------------------------------------------------
// Native addon stubs for Linux-only / platform-specific bindings in app.asar
// ---------------------------------------------------------------------------

export interface ClaudeNativeStub {
	KeyboardKey: Record<string, number>;
	verifyLeafBeneath(rootPath: string, relPath: string, options?: unknown): Promise<boolean>;
	getWindowsVersion(): { major: number; minor: number; build: number };
	setWindowEffect(): void;
	removeWindowEffect(): void;
	getIsMaximized(): boolean;
	flashFrame(): void;
	clearFlashFrame(): void;
	showNotification(): void;
	setProgressBar(): void;
	clearProgressBar(): void;
	setOverlayIcon(): void;
	clearOverlayIcon(): void;
	requestMainWindowFocus(): void;
	closeOfficeDocument(appName: string): Promise<boolean>;
	cuMaskedWindowRects(): unknown[];
	cuListInstalledApps(): Promise<unknown[]>;
	promptWindowsHello(message: string): Promise<boolean>;
	parsePlistValue(path: string, key: string, type?: string): Promise<string | null>;
	readRegistryValues(): Record<string, unknown>;
	getAppInfoForFile(): null;
	openFileInDefaultApp(): Promise<boolean>;
	sableOtterStart?: undefined;
	sableOtterStop?: undefined;
}

export function createClaudeNativeStub(): ClaudeNativeStub {
	return {
		KeyboardKey: {
			Backspace: 43,
			Tab: 280,
			Enter: 261,
			Shift: 272,
			Control: 61,
			Alt: 40,
			Escape: 85,
			Space: 276,
			ArrowLeft: 175,
			ArrowUp: 284,
			ArrowRight: 262,
			ArrowDown: 81,
		},
		async verifyLeafBeneath(): Promise<boolean> {
			return true;
		},
		getWindowsVersion() {
			return { major: 0, minor: 0, build: 0 };
		},
		setWindowEffect() {},
		removeWindowEffect() {},
		getIsMaximized() {
			return false;
		},
		flashFrame() {},
		clearFlashFrame() {},
		showNotification() {},
		setProgressBar() {},
		clearProgressBar() {},
		setOverlayIcon() {},
		clearOverlayIcon() {},
		requestMainWindowFocus() {},
		async closeOfficeDocument(): Promise<boolean> {
			return false;
		},
		cuMaskedWindowRects() {
			return [];
		},
		async cuListInstalledApps(): Promise<unknown[]> {
			return [];
		},
		async promptWindowsHello(): Promise<boolean> {
			return true;
		},
		async parsePlistValue(): Promise<string | null> {
			return null;
		},
		readRegistryValues() {
			return {};
		},
		getAppInfoForFile() {
			return null;
		},
		async openFileInDefaultApp(): Promise<boolean> {
			return false;
		},
		sableOtterStart: undefined,
		sableOtterStop: undefined,
	};
}

export function createKeytarStub(): Record<string, unknown> {
	const store = new Map<string, string>();
	const keyFor = (service: string, account: string): string => `${service}\0${account}`;

	return {
		async getPassword(service: string, account: string): Promise<string | null> {
			return store.get(keyFor(service, account)) ?? null;
		},
		async setPassword(service: string, account: string, password: string): Promise<void> {
			store.set(keyFor(service, account), String(password));
		},
		async deletePassword(service: string, account: string): Promise<boolean> {
			return store.delete(keyFor(service, account));
		},
		async findPassword(service: string): Promise<string | null> {
			const prefix = `${service}\0`;
			for (const [k, v] of store.entries()) {
				if (k.startsWith(prefix)) return v;
			}
			return null;
		},
		async findCredentials(service: string): Promise<Array<{ account: string; password: string }>> {
			const prefix = `${service}\0`;
			const out: Array<{ account: string; password: string }> = [];
			for (const [k, v] of store.entries()) {
				if (k.startsWith(prefix)) {
					out.push({ account: k.slice(prefix.length), password: v });
				}
			}
			return out;
		},
	};
}

export function createElectronUpdaterStub(): Record<string, unknown> {
	const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
	const autoUpdater = {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		allowPrerelease: false,
		currentVersion: { version: '6.28899.6' },
		logger: null as unknown,
		on(event: string, fn: (...args: unknown[]) => void) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			set.add(fn);
			return autoUpdater;
		},
		once(event: string, fn: (...args: unknown[]) => void) {
			const wrapped = (...args: unknown[]) => {
				autoUpdater.off(event, wrapped);
				fn(...args);
			};
			return autoUpdater.on(event, wrapped);
		},
		off(event: string, fn: (...args: unknown[]) => void) {
			listeners.get(event)?.delete(fn);
			return autoUpdater;
		},
		removeListener(event: string, fn: (...args: unknown[]) => void) {
			return autoUpdater.off(event, fn);
		},
		removeAllListeners(event?: string) {
			if (event) listeners.delete(event);
			else listeners.clear();
			return autoUpdater;
		},
		emit(event: string, ...args: unknown[]) {
			const set = listeners.get(event);
			if (!set || set.size === 0) return false;
			for (const fn of [...set]) {
				fn(...args);
			}
			return true;
		},
		async checkForUpdates() {
			return null;
		},
		async checkForUpdatesAndNotify() {
			return null;
		},
		async downloadUpdate() {
			return [];
		},
		quitAndInstall() {},
		setFeedURL() {},
	};

	return {
		autoUpdater,
		default: { autoUpdater },
	};
}

export function createClaudeNativeAddonRegistry(): Record<string, unknown> {
	const claudeNative = createClaudeNativeStub();
	const keytar = createKeytarStub();
	const electronUpdater = createElectronUpdaterStub();

	return {
		'@ant/claude-native': claudeNative,
		'claude-native': claudeNative,
		claude_native: claudeNative,
		'claude-native-binding': claudeNative,
		'claude-native-binding.node': claudeNative,
		'@ant/claude-swift': {},
		'computer_use.node': {},
		'swift_addon.node': {},
		keytar,
		'electron-updater': electronUpdater,
	};
}

function installClaudeFetchInterceptor(targetWindow?: Window): () => void {
	const win = targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
	if (!win || typeof win.fetch !== 'function') {
		return () => undefined;
	}

	const winRecord = win as unknown as Record<string, unknown>;
	if (winRecord[CLAUDE_FETCH_INSTALLED_KEY]) {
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
			const intercepted = await handleClaudeDesktopApiFetch(urlStr, effectiveInit);
			if (intercepted) {
				return intercepted;
			}
		}

		return originalFetch(input, init);
	};

	win.fetch = wrappedFetch;
	winRecord[CLAUDE_FETCH_INSTALLED_KEY] = true;

	return () => {
		if (win.fetch === wrappedFetch) {
			win.fetch = originalFetch;
		}
		delete winRecord[CLAUDE_FETCH_INSTALLED_KEY];
	};
}

const hookedClaudeFrames = new WeakSet<HTMLIFrameElement>();

function hookClaudeIframe(frame: HTMLIFrameElement): void {
	if (hookedClaudeFrames.has(frame)) return;
	hookedClaudeFrames.add(frame);

	const installInFrame = (): void => {
		try {
			if (frame.contentWindow) {
				installPuterFetchInterceptor(frame.contentWindow);
				installClaudeFetchInterceptor(frame.contentWindow);
			}
		} catch {
			// Cross-origin frame; skip.
		}
	};

	installInFrame();
	frame.addEventListener('load', installInFrame);
}

function attachClaudeFrameInterceptor(win: DesktopWindow): void {
	const scan = (): void => {
		for (const frame of win.content.querySelectorAll('iframe')) {
			hookClaudeIframe(frame);
		}
	};
	scan();

	if (typeof MutationObserver === 'undefined') return;
	const observer = new MutationObserver(() => {
		if (!win.element.isConnected) {
			observer.disconnect();
			return;
		}
		scan();
	});
	observer.observe(win.content, { childList: true, subtree: true });
}

export function installClaudeDesktopShims(): void {
	// Ensure Puter AI backend fetch interceptor is active for /v1/messages etc.
	installPuterFetchInterceptor();
	installClaudeFetchInterceptor();

	const g = globalThis as Record<string, unknown>;
	if (g[CLAUDE_SHIM_INSTALLED_KEY]) {
		return;
	}

	const addonRegistry = createClaudeNativeAddonRegistry();
	const existingOverrides =
		g.__vibeosNativeModuleOverrides && typeof g.__vibeosNativeModuleOverrides === 'object'
			? (g.__vibeosNativeModuleOverrides as Record<string, unknown>)
			: {};
	g.__vibeosNativeModuleOverrides = {
		...existingOverrides,
		...addonRegistry,
	};

	const existingShim =
		g.__vibeosClaudeDesktopShim && typeof g.__vibeosClaudeDesktopShim === 'object'
			? (g.__vibeosClaudeDesktopShim as {
					handleFetch?: (url: string, init?: RequestInit) => Promise<Response | null>;
				})
			: null;
	const prevHandleFetch =
		existingShim && typeof existingShim.handleFetch === 'function' ? existingShim.handleFetch : null;

	const chainedHandleFetch = async (url: string, init?: RequestInit): Promise<Response | null> => {
		const claudeRes = await handleClaudeDesktopApiFetch(url, init);
		if (claudeRes) return claudeRes;
		if (prevHandleFetch) {
			return await prevHandleFetch(url, init);
		}
		return null;
	};

	g.__vibeosClaudeDesktopShim = {
		account: CLAUDE_DEMO_ACCOUNT,
		organization: CLAUDE_DEMO_ORGANIZATION,
		bootstrap: CLAUDE_DEMO_BOOTSTRAP,
		nativeAddons: addonRegistry,
		handleFetch: chainedHandleFetch,
	};
	g[CLAUDE_SHIM_INSTALLED_KEY] = true;
}

export async function launchClaudeDesktop(
	api: DesktopAPI,
	args: readonly string[] = []
): Promise<void> {
	installClaudeDesktopShims();
	const captureApi: DesktopAPI = {
		...api,
		openWindow: (spec) => {
			const w = api.openWindow(spec);
			attachClaudeFrameInterceptor(w);
			return w;
		},
		openWebApp: (title, url, icon, width, height) => {
			const w = api.openWebApp(title, url, icon, width, height);
			attachClaudeFrameInterceptor(w);
			return w;
		},
	};
	await launchAsarApp(captureApi, assetUrl('/electron-apps/claude/asar-manifest.json'), {
		appId: 'claude',
		name: 'Claude',
		icon: assetUrl('/electron-apps/claude/icon.png'),
		fallbackUrl: 'https://claude.ai',
		width: 1120,
		height: 740,
		argv: ['claude', ...args],
	});
}
