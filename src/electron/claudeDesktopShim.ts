// Real Claude Desktop 3P offline SPA (ion-dist.asar from patrickjaja/claude-desktop-extra)
// launcher and demo-mode shims.
// Loads the gzipped chunked ion-dist.asar via ion-manifest.json into memory, serves it
// through a same-origin Service Worker MessagePort, mocks Claude.ai account/org/bootstrap
// endpoints for the locked-in Darcy Reed (Claude Max / Ultra) demo user, and routes chat
// completions through puterAiBackend.
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import {
	handlePuterApiFetch,
	installPuterFetchInterceptor,
	mapToPuterModel,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterMessage,
} from './puterAiBackend';
import { createElectronRuntime } from './runtime';

const CLAUDE_SHIM_INSTALLED_KEY = '__vibeosClaudeDesktopShimInstalled';
const CLAUDE_FETCH_INSTALLED_KEY = '__vibeosClaudeFetchInstalled';
const CLAUDE_ION_MANIFEST_PATH = '/electron-apps/claude/ion-manifest.json';
const CLAUDE_APP_PREFIX = '/electron-apps/claude/app/';
const CLAUDE_SW_PATH = '/electron-apps/claude/app/sw.js';
const CLAUDE_INDEX_PATH = '/electron-apps/claude/app/index.html';
const CLAUDE_ICON_PATH = '/electron-apps/claude/icon.png';
const CLAUDE_AVATAR_PATH = '/electron-apps/claude/avatar.png';
const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-4-6';

interface ClaudeIonManifest {
	version?: string;
	releaseTag?: string;
	encoding?: string;
	entry?: string;
	fileCount?: number;
	compressedSize?: number;
	uncompressedSize?: number;
	chunks: string[];
}

interface ClaudeHostBridge {
	sessionId: string;
	handleApiFetch: (url: string, init?: RequestInit) => Promise<Response>;
}

declare global {
	interface Window {
		__vibeosClaudeHosts?: Map<string, ClaudeHostBridge>;
		__vibeosClaudeApiLog?: Array<{ method: string; path: string; status: number; fallback: boolean }>;
	}
}

export const CLAUDE_DEMO_ACCOUNT_UUID = '00000000-0000-4000-8000-00000000d4c1';
export const CLAUDE_DEMO_ORG_UUID = '00000000-0000-4000-8000-0000000000a1';
export const CLAUDE_DEMO_MEMBERSHIP_UUID = '00000000-0000-4000-8000-0000000000b1';

export interface ClaudeDemoOrganization {
	uuid: string;
	name: string;
	plan_display_name: string;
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
	is_verified: boolean;
	age_is_verified: boolean;
	invites: unknown[];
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
	plan_display_name: 'Ultra',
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
	display_name: VIBEOS_DEMO_USER.name,
	email_address: VIBEOS_DEMO_USER.email,
	verified_phone_number: null,
	has_birth_date: true,
	is_verified: true,
	age_is_verified: true,
	invites: [],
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
		has_finished_claudeai_onboarding: true,
		preview_feature_uses_artifacts: true,
		preview_feature_uses_latex: true,
		enabled_artifacts_attachment: true,
		enabled_monkeys_in_a_barrel: true,
	},
};

export const CLAUDE_DEMO_CURRENT_USER_ACCESS = {
	organization_permissions: [
		'chat',
		'artifacts',
		'projects',
		'mcp',
		'claude_pro',
		'claude_max',
	],
	seat_tier: 'claude_max',
	features: [
		{ feature: 'chat', status: 'available' },
		{ feature: 'web_search', status: 'available' },
		{ feature: 'artifacts', status: 'available' },
		{ feature: 'projects', status: 'available' },
		{ feature: 'mcp', status: 'available' },
		{ feature: 'saffron', status: 'available' },
		{ feature: 'wiggle', status: 'available' },
		{ feature: 'skills', status: 'available' },
		{ feature: 'cobalt_plinth', status: 'available' },
		{ feature: 'extended_thinking', status: 'available' },
		{ feature: 'cowork', status: 'available' },
		{ feature: 'explore', status: 'available' },
		{ feature: 'customize', status: 'available' },
		{ feature: 'scheduled_tasks', status: 'available' },
	],
};

export const CLAUDE_DEMO_MODELS = [
	{
		id: 'claude-sonnet-4-6',
		model: 'claude-sonnet-4-6',
		name: 'Sonnet 4.6',
		display_name: 'Sonnet 4.6',
		description: 'Balanced speed and intelligence via Puter AI',
		section: 'main',
		context_window: 1_000_000,
		puter_model: 'claude-sonnet-4-6',
	},
	{
		id: 'claude-opus-4-8',
		model: 'claude-opus-4-8',
		name: 'Opus 4.8',
		display_name: 'Opus 4.8',
		description: 'Flagship deep reasoning via Puter AI',
		section: 'main',
		context_window: 1_000_000,
		puter_model: 'claude-opus-4-8',
	},
	{
		id: 'claude-opus-4-7',
		model: 'claude-opus-4-7',
		name: 'Opus 4.7',
		display_name: 'Opus 4.7',
		description: 'Deep reasoning via Puter AI',
		section: 'main',
		context_window: 1_000_000,
		puter_model: 'claude-opus-4-7',
	},
	{
		id: 'claude-opus-4-6',
		model: 'claude-opus-4-6',
		name: 'Opus 4.6',
		display_name: 'Opus 4.6',
		description: 'High-capability reasoning via Puter AI',
		section: 'main',
		context_window: 1_000_000,
		puter_model: 'claude-opus-4-6',
	},
	{
		id: 'claude-haiku-4-5-20251001',
		model: 'claude-haiku-4-5-20251001',
		name: 'Haiku 4.5',
		display_name: 'Haiku 4.5',
		description: 'Fast everyday assistant via Puter AI',
		section: 'main',
		context_window: 200_000,
		puter_model: 'claude-haiku-4-5-20251001',
	},
];

export const CLAUDE_DEMO_BOOTSTRAP = {
	account: CLAUDE_DEMO_ACCOUNT,
	organizations: [CLAUDE_DEMO_ORGANIZATION],
	active_organization_uuid: CLAUDE_DEMO_ORG_UUID,
	featureFlagsOrgUuid: CLAUDE_DEMO_ORG_UUID,
	current_user_access: CLAUDE_DEMO_CURRENT_USER_ACCESS,
	active_plan: 'ultra' as const,
	billing_type: 'stripe_subscription' as const,
	rate_limit_tier: 'default_claude_max_20x' as const,
	classic_mode_available: true,
	model_selector_config: [
		{
			id: 'chat',
			default_model: CLAUDE_DEFAULT_MODEL,
			models: CLAUDE_DEMO_MODELS,
		},
		{
			id: 'cowork',
			default_model: CLAUDE_DEFAULT_MODEL,
			models: CLAUDE_DEMO_MODELS,
		},
		{
			id: 'code',
			default_model: CLAUDE_DEFAULT_MODEL,
			models: CLAUDE_DEMO_MODELS,
		},
	],
	model_selector_state: [
		{
			id: 'chat',
			model: CLAUDE_DEFAULT_MODEL,
			selection_source: 'user',
		},
		{
			id: 'cowork',
			model: CLAUDE_DEFAULT_MODEL,
			selection_source: 'user',
		},
		{
			id: 'code',
			model: CLAUDE_DEFAULT_MODEL,
			selection_source: 'user',
		},
	],
	feature_flags: {
		desktop_app_enabled: true,
		artifacts_enabled: true,
		projects_enabled: true,
		explore_enabled: true,
		cowork_enabled: true,
		code_enabled: true,
		scheduled_tasks_enabled: true,
		customize_enabled: true,
		extended_thinking_enabled: true,
		mcp_enabled: true,
	},
	growthbook: {
		features: {},
	},
};

interface StoredChatMessage {
	uuid: string;
	sender: 'human' | 'assistant';
	text: string;
	content: Array<{ type: 'text'; text: string }>;
	parent_message_uuid: string;
	created_at: string;
	updated_at: string;
	index: number;
}

interface StoredConversation {
	uuid: string;
	name: string;
	summary: string;
	model: string;
	current_leaf_message_uuid: string | null;
	created_at: string;
	updated_at: string;
	chat_messages: StoredChatMessage[];
}

interface StoredProject {
	uuid: string;
	name: string;
	description: string;
	is_private: boolean;
	is_starter_project: boolean;
	prompt_template: string;
	created_at: string;
	updated_at: string;
	creator: {
		uuid: string;
		full_name: string;
	};
}

const CLAUDE_DEMO_DIRECTORY_SERVERS = [
	{
		id: 'vibeos-shell',
		slug: 'vibeos-shell',
		name: 'vibeOS Shell',
		display_name: 'vibeOS Shell',
		description: 'Execute commands directly in the live vibeOS Linux kernel and /home/user workspace.',
		category: 'Developer Tools',
		is_installed: true,
		enabled: true,
	},
	{
		id: 'vibeos-filesystem',
		slug: 'vibeos-filesystem',
		name: 'vibeOS Filesystem',
		display_name: 'vibeOS Filesystem',
		description: 'Read, write, and browse files inside /home/user on vibeOS.',
		category: 'Productivity',
		is_installed: true,
		enabled: true,
	},
	{
		id: 'github',
		slug: 'github',
		name: 'GitHub',
		display_name: 'GitHub',
		description: 'Inspect repositories, pull requests, issues, and code search.',
		category: 'Developer Tools',
		is_installed: false,
		enabled: false,
	},
	{
		id: 'web-browser',
		slug: 'web-browser',
		name: 'Web Search & Fetch',
		display_name: 'Web Search & Fetch',
		description: 'Browse live pages and fetch documentation over the vibeOS network relay.',
		category: 'Research',
		is_installed: true,
		enabled: true,
	},
];

const demoConversations = new Map<string, StoredConversation>();
const demoProjects = new Map<string, StoredProject>();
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
			model: model || CLAUDE_DEFAULT_MODEL,
			current_leaf_message_uuid: null,
			created_at: now,
			updated_at: now,
			chat_messages: [],
		};
		demoConversations.set(convId, conv);
	}
	return conv;
}

function resolveClaudePuterModel(requested?: unknown): string {
	const raw = typeof requested === 'string' && requested.trim() ? requested.trim() : CLAUDE_DEFAULT_MODEL;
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

const VIBEOS_HOME_DIR = '/home/user';
const CLAUDE_TOOL_FENCE_OPEN = '```vibeos-tool';
const CLAUDE_MAX_TOOL_ROUNDS = 4;

const CLAUDE_VIBEOS_SYSTEM_PROMPT = [
	'You are Claude running inside vibeOS (a live Linux desktop environment in the browser).',
	`The signed-in user is ${VIBEOS_DEMO_USER.name} and the working directory is ${VIBEOS_HOME_DIR}.`,
	'You HAVE real, live shell and filesystem access through vibeOS tools. NEVER say you cannot run commands or access the filesystem.',
	'When the user asks you to run a command, list files, inspect directories, read a file, or write a file, invoke a tool by replying with a fenced tool block:',
	'```vibeos-tool',
	'{"tool":"bash","command":"ls -la"}',
	'```',
	'Available tools:',
	'- {"tool":"bash","command":"<shell command>","cwd":"/home/user"}',
	'- {"tool":"ls","path":"/home/user"}',
	'- {"tool":"read_file","path":"/home/user/Documents/hello.c"}',
	'- {"tool":"write_file","path":"/home/user/notes.txt","content":"hello"}',
	'When you emit a tool block, emit only the tool block and wait for the real tool output before answering. After receiving the tool output, summarize or respond concisely using the actual output.',
].join('\n');

interface VibeosToolCall {
	tool: string;
	command?: string;
	cmd?: string;
	cwd?: string;
	path?: string;
	content?: string;
}

function normalizeVibeosPath(input?: string): string {
	const raw = String(input || VIBEOS_HOME_DIR).trim();
	const expanded =
		raw === '~'
			? VIBEOS_HOME_DIR
			: raw.startsWith('~/')
				? `${VIBEOS_HOME_DIR}/${raw.slice(2)}`
				: raw;
	const parts: string[] = [];
	for (const seg of (expanded.startsWith('/') ? expanded : `${VIBEOS_HOME_DIR}/${expanded}`).split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

function parentVibeosDir(filePath: string): string {
	const norm = normalizeVibeosPath(filePath);
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '/' : norm.slice(0, idx);
}

async function execVibeosShell(
	cmd: string,
	cwd = VIBEOS_HOME_DIR
): Promise<{ code: number; stdout: string; stderr: string }> {
	const normCwd = normalizeVibeosPath(cwd);
	const hostBridge = typeof window !== 'undefined' ? window.__vibeosIdeHostBridge : undefined;
	if (hostBridge && typeof hostBridge.execCommand === 'function') {
		try {
			const res = await hostBridge.execCommand(cmd, normCwd);
			return {
				code: res.exitCode,
				stdout: res.stdout,
				stderr: res.stderr,
			};
		} catch {
			// Fall back to local AI bridge or direct kernel execution.
		}
	}
	const bridge = typeof window !== 'undefined' ? window.__vibeosAiBridge : undefined;
	if (bridge && typeof bridge.execCommand === 'function') {
		try {
			return await bridge.execCommand(cmd, normCwd);
		} catch {
			// Fall back to direct kernel execution.
		}
	}
	const kernel = await getKernel();
	const res = await kernel.exec(cmd, { cwd: normCwd });
	return {
		code: res.exitCode,
		stdout: res.stdout,
		stderr: res.stderr,
	};
}

function formatShellOutput(cmd: string, res: { code: number; stdout: string; stderr: string }): string {
	const lines: string[] = [`$ ${cmd}`];
	if (res.stdout) lines.push(res.stdout.replace(/\r?\n$/, ''));
	if (res.stderr) lines.push(res.stderr.replace(/\r?\n$/, ''));
	if (!res.stdout && !res.stderr && res.code === 0) {
		lines.push('(no output)');
	}
	if (res.code !== 0) {
		lines.push(`[exit ${res.code}]`);
	}
	return `\`\`\`sh\n${lines.join('\n')}\n\`\`\``;
}

async function runVibeosTool(call: VibeosToolCall): Promise<{ label: string; output: string }> {
	const tool = String(call.tool || '').trim().toLowerCase();
	try {
		if (tool === 'bash' || tool === 'shell' || tool === 'exec' || tool === 'run') {
			const cmd = String(call.command ?? call.cmd ?? '').trim();
			if (!cmd) return { label: 'bash', output: 'Error: missing command' };
			const res = await execVibeosShell(cmd, call.cwd || VIBEOS_HOME_DIR);
			const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
			const suffix = res.code !== 0 ? `\n[exit ${res.code}]` : '';
			return {
				label: `$ ${cmd}`,
				output: (combined || '(no output)') + suffix,
			};
		}
		if (tool === 'ls' || tool === 'list_directory' || tool === 'readdir') {
			const target = normalizeVibeosPath(call.path || call.cwd || VIBEOS_HOME_DIR);
			const entries = await fsPromises.readdir(target, { withFileTypes: true });
			const sorted = entries
				.map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
				.sort((a, b) => a.localeCompare(b));
			return {
				label: `ls ${target}`,
				output: sorted.length > 0 ? sorted.join('\n') : '(empty directory)',
			};
		}
		if (tool === 'read_file' || tool === 'cat') {
			const target = normalizeVibeosPath(call.path || '');
			if (!call.path) return { label: 'read_file', output: 'Error: missing path' };
			const text = await fsPromises.readFile(target, 'utf8');
			return {
				label: `read_file ${target}`,
				output: text || '(empty file)',
			};
		}
		if (tool === 'write_file') {
			const target = normalizeVibeosPath(call.path || '');
			if (!call.path) return { label: 'write_file', output: 'Error: missing path' };
			const content = typeof call.content === 'string' ? call.content : '';
			const dir = parentVibeosDir(target);
			if (dir !== '/') {
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => undefined);
			}
			await fsPromises.writeFile(target, content, 'utf8');
			return {
				label: `write_file ${target}`,
				output: `Wrote ${content.length} bytes to ${target}`,
			};
		}
		return { label: tool || 'tool', output: `Unknown tool: ${tool}` };
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		return { label: tool || 'tool', output: `Error: ${msg}` };
	}
}

function parseVibeosToolCalls(text: string): VibeosToolCall[] {
	const calls: VibeosToolCall[] = [];
	const re = /```vibeos-tool\s*([\s\S]*?)```/gi;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text)) !== null) {
		const body = match[1].trim();
		if (!body) continue;
		try {
			const parsed = JSON.parse(body) as unknown;
			if (Array.isArray(parsed)) {
				for (const item of parsed) {
					if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).tool === 'string') {
						calls.push(item as VibeosToolCall);
					}
				}
			} else if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).tool === 'string') {
				calls.push(parsed as VibeosToolCall);
			}
		} catch {
			// Ignore malformed JSON tool blocks.
		}
	}
	return calls;
}

function stripVibeosToolBlocks(text: string): string {
	return text.replace(/```vibeos-tool\s*[\s\S]*?```/gi, '').trim();
}

async function handleClaudeConversationCompletion(
	convId: string,
	init?: RequestInit
): Promise<Response> {
	const body = parseJsonBody(init?.body);
	const prompt = typeof body.prompt === 'string' ? body.prompt : '';
	const renderingMode = typeof body.rendering_mode === 'string' ? body.rendering_mode : '';
	const turnUuids =
		body.turn_message_uuids && typeof body.turn_message_uuids === 'object'
			? (body.turn_message_uuids as Record<string, unknown>)
			: null;
	const humanMsgUuid =
		typeof turnUuids?.human_message_uuid === 'string' && turnUuids.human_message_uuid.trim()
			? turnUuids.human_message_uuid.trim()
			: makeUuid();
	const msgUuid =
		typeof turnUuids?.assistant_message_uuid === 'string' &&
		turnUuids.assistant_message_uuid.trim()
			? turnUuids.assistant_message_uuid.trim()
			: makeUuid();
	const requestedModel =
		typeof body.model === 'string' && body.model.trim()
			? body.model.trim()
			: CLAUDE_DEFAULT_MODEL;
	const puterModel = resolveClaudePuterModel(requestedModel);

	const conv = getOrCreateConversation(convId, requestedModel);
	const prevLeaf =
		conv.current_leaf_message_uuid ?? '00000000-0000-4000-8000-000000000000';
	const now = new Date().toISOString();
	if (prompt) {
		if (conv.chat_messages.length === 0) {
			conv.name = prompt.slice(0, 60);
		}
		conv.chat_messages.push({
			uuid: humanMsgUuid,
			sender: 'human',
			text: prompt,
			content: [{ type: 'text', text: prompt }],
			parent_message_uuid: prevLeaf,
			created_at: now,
			updated_at: now,
			index: conv.chat_messages.length,
		});
		conv.current_leaf_message_uuid = humanMsgUuid;
	}

	const trimmedPrompt = prompt.trim();
	const isBangCommand = trimmedPrompt.startsWith('!') && trimmedPrompt.length > 1;
	const bangCmd = isBangCommand ? trimmedPrompt.slice(1).trim() : '';

	const history: PuterMessage[] = [
		{ role: 'system', content: CLAUDE_VIBEOS_SYSTEM_PROMPT },
		...conv.chat_messages.map((m) => ({
			role: (m.sender === 'human' ? 'user' : 'assistant') as 'user' | 'assistant',
			content: m.text,
		})),
	];
	if (conv.chat_messages.length === 0) {
		history.push({ role: 'user', content: prompt || 'Hello' });
	}

	const runCompletionWithTools = async (
		onVisibleDelta?: (delta: string) => void
	): Promise<string> => {
		if (isBangCommand && bangCmd) {
			const res = await execVibeosShell(bangCmd, VIBEOS_HOME_DIR);
			const formatted = formatShellOutput(bangCmd, res);
			onVisibleDelta?.(formatted);
			return formatted;
		}

		const toolHistory: PuterMessage[] = [...history];
		let visibleFull = '';

		for (let round = 0; round < CLAUDE_MAX_TOOL_ROUNDS; round++) {
			let pendingBuf = '';
			let suppressedFence = false;
			let roundStreamed = '';

			const emitVisible = (chunk: string): void => {
				if (typeof chunk !== 'string' || !chunk) return;
				visibleFull += chunk;
				roundStreamed += chunk;
				onVisibleDelta?.(chunk);
			};

			const roundRaw = await puterChat(toolHistory, {
				model: puterModel,
				stream: Boolean(onVisibleDelta),
				enableTools: false,
				onChunk(delta) {
					if (typeof delta !== 'string' || !delta) return;
					if (suppressedFence) {
						pendingBuf += delta;
						return;
					}
					pendingBuf += delta;
					const fenceIdx = pendingBuf.indexOf(CLAUDE_TOOL_FENCE_OPEN);
					if (fenceIdx !== -1) {
						if (fenceIdx > 0) {
							emitVisible(pendingBuf.slice(0, fenceIdx));
						}
						pendingBuf = pendingBuf.slice(fenceIdx);
						suppressedFence = true;
						return;
					}
					// Keep a short tail if it could still be the start of ```vibeos-tool.
					let holdLen = 0;
					const maxCheck = Math.min(pendingBuf.length, CLAUDE_TOOL_FENCE_OPEN.length - 1);
					for (let k = maxCheck; k >= 1; k--) {
						if (CLAUDE_TOOL_FENCE_OPEN.startsWith(pendingBuf.slice(-k))) {
							holdLen = k;
							break;
						}
					}
					const flushLen = pendingBuf.length - holdLen;
					if (flushLen > 0) {
						emitVisible(pendingBuf.slice(0, flushLen));
						pendingBuf = pendingBuf.slice(flushLen);
					}
				},
			});

			const calls = parseVibeosToolCalls(roundRaw);
			if (calls.length === 0) {
				if (pendingBuf) {
					emitVisible(pendingBuf);
				} else if (!onVisibleDelta && roundRaw) {
					emitVisible(roundRaw);
				} else if (!roundStreamed && roundRaw) {
					emitVisible(stripVibeosToolBlocks(roundRaw));
				}
				break;
			}

			const toolOutputs: string[] = [];
			for (const call of calls) {
				const result = await runVibeosTool(call);
				const block = `\n\`\`\`sh\n${result.label}\n${result.output}\n\`\`\`\n`;
				emitVisible(block);
				toolOutputs.push(`Tool ${result.label} output:\n${result.output}`);
			}

			toolHistory.push({ role: 'assistant', content: roundRaw });
			toolHistory.push({
				role: 'user',
				content: `Tool execution results:\n\n${toolOutputs.join('\n\n')}\n\nRespond to the user using these real results.`,
			});
		}

		return visibleFull;
	};

	if (!wantsEventStream(init)) {
		const replyText = await runCompletionWithTools();
		const doneAt = new Date().toISOString();
		const assistantMsg: StoredChatMessage = {
			uuid: msgUuid,
			sender: 'assistant',
			text: replyText,
			content: [{ type: 'text', text: replyText }],
			parent_message_uuid: humanMsgUuid,
			created_at: doneAt,
			updated_at: doneAt,
			index: conv.chat_messages.length,
		};
		conv.chat_messages.push(assistantMsg);
		conv.current_leaf_message_uuid = msgUuid;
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
						uuid: msgUuid,
						type: 'message',
						role: 'assistant',
						model: requestedModel,
						parent_uuid: humanMsgUuid,
						content: [],
					},
				});
				emitSse('content_block_start', {
					type: 'content_block_start',
					index: 0,
					content_block: { type: 'text', text: '' },
				});

				fullText = await runCompletionWithTools((delta) => {
					if (typeof delta !== 'string' || !delta) return;
					if (renderingMode !== 'messages') {
						emitSse('completion', {
							type: 'completion',
							id: msgUuid,
							completion: delta,
							stop_reason: null,
							model: requestedModel,
						});
					}
					emitSse('content_block_delta', {
						type: 'content_block_delta',
						index: 0,
						delta: { type: 'text_delta', text: delta },
					});
				});

				const doneAt = new Date().toISOString();
				conv.chat_messages.push({
					uuid: msgUuid,
					sender: 'assistant',
					text: fullText,
					content: [{ type: 'text', text: fullText }],
					parent_message_uuid: humanMsgUuid,
					created_at: doneAt,
					updated_at: doneAt,
					index: conv.chat_messages.length,
				});
				conv.current_leaf_message_uuid = msgUuid;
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
	const res = await handleClaudeDesktopApiFetchInner(url, init);
	if (res && typeof window !== 'undefined') {
		const method = (init?.method ?? 'GET').toUpperCase();
		let pathname = url;
		try {
			pathname = new URL(url, location.href).pathname;
		} catch {
			// Keep raw url string.
		}
		window.__vibeosClaudeApiLog = window.__vibeosClaudeApiLog || [];
		if (window.__vibeosClaudeApiLog.length < 250) {
			window.__vibeosClaudeApiLog.push({
				method,
				path: pathname,
				status: res.status,
				fallback: false,
			});
		}
	}
	return res;
}

async function handleClaudeDesktopApiFetchInner(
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
		(pathname === '/api/auth/current_account' ||
			pathname === '/api/account' ||
			pathname === '/api/account_profile')
	) {
		return jsonResponse(CLAUDE_DEMO_ACCOUNT);
	}

	if (pathname === '/api/account/standing') {
		return jsonResponse({ standing: 'good', restricted: false });
	}
	if (pathname === '/api/account/current_appeal') {
		return jsonResponse({ appeal: null });
	}
	if (pathname === '/api/account/deletion-allowed') {
		return jsonResponse({ allowed: false });
	}

	// Telemetry / RUM / logging sinks.
	if (
		pathname.startsWith('/api/event_logging') ||
		pathname === '/api/v2/rum' ||
		pathname === '/api/v2/profile' ||
		pathname.startsWith('/cdn-cgi/')
	) {
		return jsonResponse({ ok: true });
	}

	// Organizations list and single org.
	if (method === 'GET' && pathname === '/api/organizations') {
		return jsonResponse([CLAUDE_DEMO_ORGANIZATION]);
	}
	if (method === 'GET' && /^\/api\/organizations\/[^/]+$/i.test(pathname)) {
		return jsonResponse(CLAUDE_DEMO_ORGANIZATION);
	}

	// Current user access permissions (must match before generic /api/bootstrap/*).
	if (method === 'GET' && /^\/api\/bootstrap\/[^/]+\/current_user_access$/i.test(pathname)) {
		return jsonResponse(CLAUDE_DEMO_CURRENT_USER_ACCESS);
	}

	// Bootstrap configuration (global, edge-api, or org-scoped including /app_start).
	if (
		method === 'GET' &&
		(pathname === '/api/bootstrap' ||
			pathname === '/edge-api/bootstrap' ||
			/^\/(?:edge-)?api\/bootstrap\/[^/]+(?:\/app_start)?$/i.test(pathname) ||
			/^\/api\/organizations\/[^/]+\/bootstrap$/i.test(pathname))
	) {
		return jsonResponse(CLAUDE_DEMO_BOOTSTRAP);
	}

	// Projects list, creation, count, and v2 pagination.
	if (/^\/api\/organizations\/[^/]+\/projects\/count$/i.test(pathname)) {
		return jsonResponse({ count: demoProjects.size });
	}
	if (/^\/api\/organizations\/[^/]+\/projects_v2$/i.test(pathname)) {
		const list = Array.from(demoProjects.values()).sort((a, b) =>
			b.updated_at.localeCompare(a.updated_at)
		);
		return jsonResponse({
			data: list,
			has_more: false,
			pagination: { has_more: false, next_cursor: null },
		});
	}
	if (/^\/api\/organizations\/[^/]+\/projects$/i.test(pathname)) {
		if (method === 'POST') {
			const body = parseJsonBody(init?.body);
			const now = new Date().toISOString();
			const proj: StoredProject = {
				uuid: makeUuid(),
				name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Untitled Project',
				description: typeof body.description === 'string' ? body.description : '',
				is_private: Boolean(body.is_private ?? true),
				is_starter_project: false,
				prompt_template: typeof body.prompt_template === 'string' ? body.prompt_template : '',
				created_at: now,
				updated_at: now,
				creator: {
					uuid: CLAUDE_DEMO_ACCOUNT_UUID,
					full_name: VIBEOS_DEMO_USER.name,
				},
			};
			demoProjects.set(proj.uuid, proj);
			return jsonResponse(proj, 201);
		}
		const list = Array.from(demoProjects.values()).sort((a, b) =>
			b.updated_at.localeCompare(a.updated_at)
		);
		return jsonResponse(list);
	}
	const singleProjectMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/projects\/([^/]+)(?:\/(docs|files|syncs|activity_v2|settings|roles))?$/i
	);
	if (singleProjectMatch) {
		const projId = decodeURIComponent(singleProjectMatch[1]);
		const sub = singleProjectMatch[2]?.toLowerCase();
		if (sub === 'docs' || sub === 'files' || sub === 'syncs' || sub === 'roles') {
			return jsonResponse([]);
		}
		if (sub === 'activity_v2') {
			return jsonResponse({ data: [], has_more: false });
		}
		if (sub === 'settings') {
			return jsonResponse({});
		}
		if (method === 'DELETE') {
			demoProjects.delete(projId);
			return new Response(null, { status: 204 });
		}
		const existing = demoProjects.get(projId);
		if (method === 'PATCH' || method === 'PUT') {
			const body = parseJsonBody(init?.body);
			const updated: StoredProject = {
				...(existing ?? {
					uuid: projId,
					name: 'Project',
					description: '',
					is_private: true,
					is_starter_project: false,
					prompt_template: '',
					created_at: new Date().toISOString(),
					updated_at: new Date().toISOString(),
					creator: { uuid: CLAUDE_DEMO_ACCOUNT_UUID, full_name: VIBEOS_DEMO_USER.name },
				}),
				name: typeof body.name === 'string' ? body.name : (existing?.name ?? 'Project'),
				description:
					typeof body.description === 'string' ? body.description : (existing?.description ?? ''),
				updated_at: new Date().toISOString(),
			};
			demoProjects.set(projId, updated);
			return jsonResponse(updated);
		}
		return jsonResponse(
			existing ?? {
				uuid: projId,
				name: 'Project',
				description: '',
				is_private: true,
				is_starter_project: false,
				prompt_template: '',
				created_at: new Date().toISOString(),
				updated_at: new Date().toISOString(),
				creator: { uuid: CLAUDE_DEMO_ACCOUNT_UUID, full_name: VIBEOS_DEMO_USER.name },
			}
		);
	}

	// Artifacts and published artifacts.
	if (/^\/api\/organizations\/[^/]+\/(?:published_artifacts|artifacts)(?:\/|$)/i.test(pathname)) {
		return jsonResponse({
			artifacts: [],
			data: [],
			has_more: false,
			pagination: { has_more: false, next_cursor: null },
		});
	}

	// Explore / Directory connectors, plugins, and skills.
	if (/^\/api\/organizations\/[^/]+\/directory\/mcp-servers(?:\/|$)/i.test(pathname)) {
		return jsonResponse(CLAUDE_DEMO_DIRECTORY_SERVERS);
	}
	if (/^\/api\/organizations\/[^/]+\/(?:directory\/plugins|plugins\/list-plugins)/i.test(pathname)) {
		return jsonResponse({ plugins: [], data: [], total: 0, has_more: false });
	}
	if (/^\/api\/organizations\/[^/]+\/skills\/(?:list-skills|list-org-skills)/i.test(pathname)) {
		return jsonResponse({ skills: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/spaces(?:\/|$)/i.test(pathname)) {
		return jsonResponse({ spaces: [], data: [] });
	}

	// Org sub-resources expected on boot by ion-dist.
	if (/^\/api\/organizations\/[^/]+\/chat_styles$/i.test(pathname)) {
		return jsonResponse({ defaultStyles: [], customStyles: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/settings$/i.test(pathname)) {
		return jsonResponse(CLAUDE_DEMO_ACCOUNT.settings);
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\/remote_servers(?:_with_connection)?$/i.test(pathname)) {
		return jsonResponse([]);
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\/v2\/bootstrap$/i.test(pathname)) {
		return jsonResponse({ servers: [], remote_servers: [], connectors: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\//i.test(pathname)) {
		return jsonResponse({ servers: [], tools: [], resources: [], prompts: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/(?:model_configs|models)$/i.test(pathname)) {
		return jsonResponse(CLAUDE_DEMO_MODELS);
	}
	if (/^\/api\/organizations\/[^/]+\/usage$/i.test(pathname)) {
		return jsonResponse({ five_hour: { utilization: 0 }, seven_day: { utilization: 0 } });
	}
	if (/^\/api\/organizations\/[^/]+\/overage_spend_limit$/i.test(pathname)) {
		return jsonResponse({ enabled: false, monthly_credit_limit: 0 });
	}
	if (/^\/api\/organizations\/[^/]+\/dust\/generate_session_title$/i.test(pathname)) {
		const body = parseJsonBody(init?.body);
		const first = typeof body.first_session_message === 'string' ? body.first_session_message.trim() : '';
		return jsonResponse({ title: first ? first.slice(0, 60) : 'New Chat' });
	}
	if (/^\/api\/organizations\/[^/]+\/chat_conversations_v2$/i.test(pathname)) {
		const list = Array.from(demoConversations.values()).sort((a, b) =>
			b.updated_at.localeCompare(a.updated_at)
		);
		return jsonResponse({
			data: list,
			has_more: false,
			pagination: { has_more: false, next_cursor: null },
		});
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
				model: CLAUDE_DEFAULT_MODEL,
			}
		);
	}

	// Chat conversation title endpoint.
	const titleMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/chat_conversations\/([^/]+)\/title$/i
	);
	if (method === 'POST' && titleMatch) {
		const convId = decodeURIComponent(titleMatch[1]);
		const body = parseJsonBody(init?.body);
		const conv = getOrCreateConversation(convId);
		const content = typeof body.message_content === 'string' ? body.message_content.trim() : '';
		if (content && (conv.name === 'New Chat' || !conv.name)) {
			conv.name = content.slice(0, 60);
		}
		return jsonResponse({ title: conv.name || 'New Chat' });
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

	// Catch-all for remaining Claude /api/*, /edge-api/*, and /claudeai-rpc/* calls so nothing 404s.
	if (
		pathname.startsWith('/api/') ||
		pathname.startsWith('/edge-api/') ||
		pathname.startsWith('/claudeai-rpc/') ||
		pathname.startsWith('/v1/')
	) {
		return jsonResponse({});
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

let claudeSessionSeq = 1;
let claudeIonArchivePromise: Promise<AsarArchive> | null = null;
let claudeSwReadyPromise: Promise<ServiceWorker> | null = null;
let claudeAsarPortChannel: MessageChannel | null = null;

function getClaudeMimeType(relPath: string): string {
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
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
	if (lower.endsWith('.webp')) return 'image/webp';
	if (lower.endsWith('.ico')) return 'image/x-icon';
	if (lower.endsWith('.woff2')) return 'font/woff2';
	if (lower.endsWith('.woff')) return 'font/woff';
	if (lower.endsWith('.ttf')) return 'font/ttf';
	if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain; charset=utf-8';
	return 'application/octet-stream';
}

async function loadClaudeIonArchive(): Promise<AsarArchive> {
	if (claudeIonArchivePromise) {
		return claudeIonArchivePromise;
	}
	claudeIonArchivePromise = (async () => {
		const manifestUrl = assetUrl(CLAUDE_ION_MANIFEST_PATH);
		const manifestRes = await fetch(manifestUrl, { cache: 'force-cache' });
		if (!manifestRes.ok) {
			throw new Error(`Failed to fetch Claude ion-manifest.json: ${manifestRes.status}`);
		}
		const manifest = (await manifestRes.json()) as ClaudeIonManifest;
		if (!Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
			throw new Error('Claude ion-manifest.json has no chunks');
		}

		const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
		const gunzipIfNeeded = async (bytes: Uint8Array): Promise<Uint8Array> => {
			if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
				const ds = new DecompressionStream('gzip');
				const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
				return new Uint8Array(await new Response(stream).arrayBuffer());
			}
			return bytes;
		};
		const partBuffers = await Promise.all(
			manifest.chunks.map(async (chunkName) => {
				const res = await fetch(`${baseDir}${chunkName}`, { cache: 'force-cache' });
				if (!res.ok) {
					throw new Error(`Failed to fetch Claude archive chunk ${chunkName}: ${res.status}`);
				}
				const bytes = new Uint8Array(await res.arrayBuffer());
				return manifest.encoding === 'gzip-chunks' ? gunzipIfNeeded(bytes) : bytes;
			})
		);

		let totalLen = 0;
		for (const part of partBuffers) totalLen += part.byteLength;
		const combined = new Uint8Array(totalLen);
		let offset = 0;
		for (const part of partBuffers) {
			combined.set(part, offset);
			offset += part.byteLength;
		}

		const rawAsarBytes =
			manifest.encoding === 'gzip' ? await gunzipIfNeeded(combined) : combined;

		return parseAsar(rawAsarBytes);
	})().catch((err) => {
		claudeIonArchivePromise = null;
		throw err;
	});

	return claudeIonArchivePromise;
}

async function waitForClaudeWorkerActivation(reg: ServiceWorkerRegistration): Promise<ServiceWorker> {
	const worker = reg.installing || reg.waiting || reg.active;
	if (!worker) {
		throw new Error('Claude Desktop Service Worker failed to install');
	}
	if (worker.state === 'activated') return worker;
	await new Promise<void>((resolve) => {
		const timer = window.setTimeout(resolve, 5000);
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

async function attachClaudeAsarPort(worker: ServiceWorker, archive: AsarArchive): Promise<void> {
	if (claudeAsarPortChannel) {
		try {
			claudeAsarPortChannel.port1.close();
		} catch {
			// Ignore close errors.
		}
		claudeAsarPortChannel = null;
	}

	const channel = new MessageChannel();
	claudeAsarPortChannel = channel;

	let ackResolve: (() => void) | null = null;
	const ackPromise = new Promise<void>((resolve) => {
		ackResolve = resolve;
		window.setTimeout(resolve, 3000);
	});

	channel.port1.onmessage = (ev: MessageEvent) => {
		const msg = ev.data as { type?: string; id?: number; relPath?: string } | null;
		if (!msg) return;
		if (msg.type === 'vibeos-claude-asar-ack') {
			if (ackResolve) {
				const fn = ackResolve;
				ackResolve = null;
				fn();
			}
			return;
		}
		if (msg.type === 'vibeos-claude-asar-read' && typeof msg.id === 'number') {
			const relPath = String(msg.relPath || '').replace(/^\/+/, '');
			try {
				let bytes = archive.readFile(relPath);
				// Prevent ion-dist from treating our vibeOS app window iframe as a frameless
				// embedded widget (which suppresses DesktopFrame, the sidebar, and Cmd+K).
				if (/^assets\/v1\/shared-0-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const patched = text.replace('return window.self!==window.top', 'return!1');
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Render Darcy Reed's avatar image in the bottom-left sidebar profile button.
				if (/^assets\/v1\/shared-19-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const targetAvatar =
						'let e=a==="sm"?16:20;return J1($,6,e)?K1($,6,e,T(z,{size:e,className:"shrink-0"})):$[7]';
					const avatarUrl = assetUrl(CLAUDE_AVATAR_PATH);
					const replacementAvatar =
						`let e=a==="sm"?16:20;return J1($,6,e)?K1($,6,e,T("img",{src:${JSON.stringify(avatarUrl)},alt:${JSON.stringify(VIBEOS_DEMO_USER.name)},width:e,height:e,className:"shrink-0 rounded-full object-cover"})):$[7]`;
					const patched = text.replace(targetAvatar, replacementAvatar);
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Enable sidebar menu gates (Artifacts, Projects, Scheduled, Design, Explore)
				// so all sidebar menus appear and open cleanly in vibeOS.
				if (/^assets\/v1\/shared-20-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const targetGates = 'let n=new Set(te);h&&n.add("scheduled")';
					const replacementGates =
						'let n=new Set(te);n.add("artifacts");n.add("cowork-artifacts");n.add("artifacts-chorus");n.add("scheduled");n.add("design");n.add("frame-gallery");h&&n.add("scheduled")';
					const targetFilter =
						'return e.modes!==void 0&&!e.modes.includes(i)&&!r||!Qy(e,t)||e.id==="projects"&&!u||e.id==="projects"&&!d?!1:(e.id,!0)';
					const replacementFilter =
						'return e.modes!==void 0&&!e.modes.includes(i)&&!r||!Qy(e,t)?!1:(e.id,!0)';
					const targetNavEnd = '{id:"customize",surface:"customize",icon:"Tool",label:$y.customize}]';
					const replacementNavEnd =
						'{id:"explore",href:"/directory",icon:"Globe",label:"Explore",modes:["chat","cowork","code"]},{id:"customize",surface:"customize",icon:"Tool",label:$y.customize}]';
					const patched = text
						.replace(targetGates, replacementGates)
						.replace(targetFilter, replacementFilter)
						.replace(targetNavEnd, replacementNavEnd);
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Route Chat submissions through standard /api/organizations/.../chat_conversations
				// + /completion SSE instead of Electron-only LocalSessions IPC.
				if (/^assets\/v1\/shared-37-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const target =
						'var Ek={agentRouteType:{type:"new"},isLocalAgentModeContext:!0,isCCDRoute:!1,currentCCDSessionId:null,isCCDLocalSession:!1}';
					const replacement =
						'var Ek={agentRouteType:null,isLocalAgentModeContext:!1,isCCDRoute:!1,currentCCDSessionId:null,isCCDLocalSession:!1}';
					const patched = text.replace(target, replacement);
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Mount the bundled chat conversation view at /chat/$conversationUuid inside
				// the sidebar layout instead of redirecting back to /new?surface=cowork.
				if (/^assets\/v1\/index-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const targetRoute = 'withSidebar:[n,...r?[r]:[],t("chat/$uuid"),';
					const replacementRoute =
						'withSidebar:[n,...r?[r]:[],Ax({getParentRoute:()=>aQ,path:"chat/$conversationUuid",component:PY("CicSidepanelChatRoute"),staticData:{titleCarriesUserContent:!0,appNameIsPageH1:!0}}),';
					const targetGuard =
						'if(n==="cowork")return J0($,0)?K0($,0,k(Rf,{to:Dw})):$[0];if(n==="pending")return J0($,1)?K0($,1,k(aI,{})):$[1];';
					const patched = text
						.replace(targetRoute, replacementRoute)
						.replace(targetGuard, '');
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Copy into a standalone ArrayBuffer so we can zero-copy transfer it to the SW.
				const copy = new Uint8Array(bytes.byteLength);
				copy.set(bytes);
				channel.port1.postMessage(
					{
						id: msg.id,
						ok: true,
						buffer: copy.buffer,
						contentType: getClaudeMimeType(relPath),
					},
					[copy.buffer]
				);
			} catch (err) {
				channel.port1.postMessage({
					id: msg.id,
					ok: false,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	};
	channel.port1.start();

	worker.postMessage({ type: 'vibeos-claude-asar-port' }, [channel.port2]);
	await ackPromise;
}

async function ensureClaudeServiceWorker(archive: AsarArchive): Promise<ServiceWorker> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}
	if (claudeSwReadyPromise) {
		try {
			const existing = await claudeSwReadyPromise;
			if (existing.state === 'activated') {
				await attachClaudeAsarPort(existing, archive);
				return existing;
			}
		} catch {
			claudeSwReadyPromise = null;
		}
	}

	claudeSwReadyPromise = (async () => {
		const reg = await navigator.serviceWorker.register(assetUrl(CLAUDE_SW_PATH), {
			scope: assetUrl(CLAUDE_APP_PREFIX),
			updateViaCache: 'none',
		});
		await reg.update().catch(() => {});
		const worker = await waitForClaudeWorkerActivation(reg);
		await attachClaudeAsarPort(worker, archive);
		return worker;
	})();

	return claudeSwReadyPromise;
}

export async function launchClaudeDesktop(
	api: DesktopAPI,
	_args: readonly string[] = []
): Promise<void> {
	installClaudeDesktopShims();

	const sessionId = `claude-${claudeSessionSeq++}-${Date.now().toString(36)}`;
	const hostBridge: ClaudeHostBridge = {
		sessionId,
		async handleApiFetch(url: string, init?: RequestInit): Promise<Response> {
			const res = await handleClaudeDesktopApiFetch(url, init);
			return res ?? jsonResponse({});
		},
	};

	if (typeof window !== 'undefined') {
		window.__vibeosClaudeHosts = window.__vibeosClaudeHosts || new Map();
		window.__vibeosClaudeHosts.set(sessionId, hostBridge);
	}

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

	const runtime = createElectronRuntime(captureApi, {
		appId: 'claude',
		name: 'Claude',
		icon: assetUrl(CLAUDE_ICON_PATH),
	});

	const win = new runtime.BrowserWindow({
		title: 'Claude',
		appId: 'claude',
		icon: assetUrl(CLAUDE_ICON_PATH),
		width: 1120,
		height: 740,
		backgroundColor: '#151515',
	});

	win.on('closed', () => {
		window.__vibeosClaudeHosts?.delete(sessionId);
	});

	// Load and decompress ion-dist.asar.gz into memory, then attach to our SW.
	const archive = await loadClaudeIonArchive();
	await ensureClaudeServiceWorker(archive);

	await win.loadURL(`${assetUrl(CLAUDE_INDEX_PATH)}?session=${encodeURIComponent(sessionId)}`);
}
