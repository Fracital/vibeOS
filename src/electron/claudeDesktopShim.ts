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
	formatPuterError,
	handlePuterApiFetch,
	installPuterFetchInterceptor,
	listPuterModels,
	mapToPuterModel,
	PUTER_CURATED_MODELS,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterMessage,
	type PuterModelInfo,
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
const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-5-5';

export const CLAUDE_DESKTOP_APP_VERSION = '1.1.0';
export const CLAUDE_DESKTOP_ELECTRON_VERSION = '35.0.0';
export const CLAUDE_DESKTOP_USER_AGENT =
	`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
	`Claude/${CLAUDE_DESKTOP_APP_VERSION} Chrome/134.0.0.0 ` +
	`Electron/${CLAUDE_DESKTOP_ELECTRON_VERSION} Safari/537.36`;

export function withClaudeDesktopHeaders(init?: RequestInit): RequestInit {
	const headers = new Headers(init?.headers);
	headers.set('anthropic-client-platform', 'desktop_app');
	const existingVersion = headers.get('anthropic-client-version');
	if (!existingVersion || existingVersion === 'unknown') {
		headers.set('anthropic-client-version', CLAUDE_DESKTOP_APP_VERSION);
	}
	headers.set('User-Agent', CLAUDE_DESKTOP_USER_AGENT);
	return {
		...init,
		headers,
	};
}

export function isClaudeExternalApiUrl(url: string): boolean {
	try {
		const host = new URL(url).hostname.toLowerCase();
		return (
			host === 'claude.ai' ||
			host.endsWith('.claude.ai') ||
			host === 'claude.com' ||
			host.endsWith('.claude.com') ||
			host === 'api.anthropic.com'
		);
	} catch {
		return false;
	}
}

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
	localSessions: Record<string, unknown>;
	localSessionEnvironment: Record<string, unknown>;
	localSessionPresets: Record<string, unknown>;
	claudeCode: Record<string, unknown>;
	gitState: Record<string, unknown>;
	fileSystem: Record<string, unknown>;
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
		'claude_code',
		'claude_code_desktop',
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
		'claude_code',
		'claude_code_desktop',
	],
	seat_tier: 'claude_max',
	features: [
		{ feature: 'chat', status: 'available' },
		{ feature: 'claude_code', status: 'available' },
		{ feature: 'claude_code_desktop', status: 'available' },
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

export interface ClaudeDemoModelEntry {
	id: string;
	model: string;
	name: string;
	display_name: string;
	description: string;
	section: string;
	context_window: number;
	puter_model: string;
}

function toClaudeDemoModelEntry(m: PuterModelInfo): ClaudeDemoModelEntry {
	const shortName =
		m.provider === 'anthropic' ? m.name.replace(/^Claude\s+/i, '').trim() || m.id : m.name || m.id;
	return {
		id: m.id,
		model: m.id,
		name: shortName,
		display_name: shortName,
		description: `${m.provider.toUpperCase()} model via Puter AI`,
		section: 'main',
		context_window: m.maxInputTokens || 200_000,
		puter_model: m.id,
	};
}

export const CLAUDE_DEMO_MODELS: ClaudeDemoModelEntry[] = PUTER_CURATED_MODELS.map(toClaudeDemoModelEntry);

let liveClaudeModelsWarmPromise: Promise<void> | null = null;

function warmLiveClaudeModels(): Promise<void> {
	if (liveClaudeModelsWarmPromise) return liveClaudeModelsWarmPromise;
	liveClaudeModelsWarmPromise = listPuterModels()
		.then((liveModels) => {
			const existingIds = new Set(CLAUDE_DEMO_MODELS.map((m) => m.id.toLowerCase()));
			for (const m of liveModels) {
				if (existingIds.has(m.id.toLowerCase())) continue;
				existingIds.add(m.id.toLowerCase());
				CLAUDE_DEMO_MODELS.push(toClaudeDemoModelEntry(m));
			}
		})
		.catch(() => {
			liveClaudeModelsWarmPromise = null;
		});
	return liveClaudeModelsWarmPromise;
}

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
		show_claude_desktop_download_link: false,
		is_desktop_upsell_enabled: false,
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
		features: {
			bad_moon_rising: { defaultValue: true },
			claude_code_waffles: { defaultValue: true },
			claude_ai_sot_has_desktop: { defaultValue: true },
			show_claude_desktop_download_link: { defaultValue: false },
			is_desktop_upsell_enabled: { defaultValue: false },
			ccr_v2_enabled: { defaultValue: true },
			tengu_code_web: { defaultValue: true },
		},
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
	project_uuid: string | null;
	is_starred: boolean;
	current_leaf_message_uuid: string | null;
	created_at: string;
	updated_at: string;
	chat_messages: StoredChatMessage[];
}

interface StoredProjectDoc {
	uuid: string;
	file_name: string;
	content: string;
	size_bytes: number;
	created_at: string;
	updated_at: string;
}

interface StoredProject {
	uuid: string;
	name: string;
	description: string;
	is_private: boolean;
	is_starter_project: boolean;
	is_starred: boolean;
	archived_at: string | null;
	prompt_template: string;
	docs: StoredProjectDoc[];
	settings: Record<string, unknown>;
	created_at: string;
	updated_at: string;
	creator: {
		uuid: string;
		full_name: string;
	};
}

const CLAUDE_DEMO_DIRECTORY_SERVERS = [
	{
		id: 'local-shell',
		slug: 'local-shell',
		type: 'remote',
		name: 'Local Shell',
		display_name: 'Local Shell',
		one_liner: 'Run shell commands directly in the local Linux environment.',
		description: 'Execute commands directly in the local Linux environment and /home/user directory.',
		category: 'Developer Tools',
		categories: ['Developer Tools', 'Engineering'],
		author: { name: 'Anthropic', url: 'https://claude.ai' },
		tool_names: ['bash', 'exec', 'ps', 'env'],
		prompt_names: ['Run tests', 'Inspect processes'],
		works_with: ['claude_ai', 'claude_desktop', 'claude_code'],
		verified_tier: 'anthropic',
		popularity_rank: 1,
		trending_rank: 1,
		added_at: '2026-01-15T00:00:00.000Z',
		remote: { url: 'https://localhost/mcp/shell', auth_type: 'none' },
		is_installed: true,
		enabled: true,
	},
	{
		id: 'filesystem',
		slug: 'filesystem',
		type: 'local',
		name: 'Filesystem',
		display_name: 'Filesystem',
		one_liner: 'Read, write, edit, and search files in /home/user.',
		description: 'Read, write, edit, and browse local files inside /home/user.',
		category: 'Productivity',
		categories: ['Productivity', 'Developer Tools'],
		author: { name: 'Anthropic', url: 'https://claude.ai' },
		tool_names: ['read_file', 'write_file', 'edit_file', 'ls'],
		prompt_names: ['Summarize project files', 'Create starter template'],
		works_with: ['claude_ai', 'claude_desktop', 'claude_code'],
		verified_tier: 'anthropic',
		popularity_rank: 2,
		trending_rank: 2,
		added_at: '2026-01-15T00:00:00.000Z',
		local: { version: '1.0.0', size: 4096, platforms: ['linux', 'darwin', 'win32'] },
		is_installed: true,
		enabled: true,
	},
	{
		id: 'github',
		slug: 'github',
		type: 'remote',
		name: 'GitHub',
		display_name: 'GitHub',
		one_liner: 'Inspect repositories, pull requests, issues, and code search.',
		description: 'Inspect repositories, pull requests, issues, and code search across GitHub.',
		category: 'Developer Tools',
		categories: ['Developer Tools', 'Engineering'],
		author: { name: 'GitHub', url: 'https://github.com' },
		tool_names: ['list_repos', 'get_pull_request', 'search_code', 'create_issue'],
		prompt_names: ['Review open PRs', 'Triage issues'],
		works_with: ['claude_ai', 'claude_desktop', 'claude_code'],
		verified_tier: 'partner',
		popularity_rank: 3,
		trending_rank: 3,
		added_at: '2026-01-15T00:00:00.000Z',
		remote: { url: 'https://api.githubcopilot.com/mcp/', auth_type: 'oauth' },
		is_installed: false,
		enabled: false,
	},
	{
		id: 'web-browser',
		slug: 'web-browser',
		type: 'remote',
		name: 'Web Search & Fetch',
		display_name: 'Web Search & Fetch',
		one_liner: 'Browse live pages and fetch documentation.',
		description: 'Browse live web pages and fetch documentation.',
		category: 'Research',
		categories: ['Research', 'Productivity'],
		author: { name: 'Anthropic', url: 'https://claude.ai' },
		tool_names: ['web_search', 'fetch_url'],
		prompt_names: ['Research documentation'],
		works_with: ['claude_ai', 'claude_desktop', 'claude_code'],
		verified_tier: 'anthropic',
		popularity_rank: 4,
		trending_rank: 4,
		added_at: '2026-01-15T00:00:00.000Z',
		remote: { url: 'https://localhost/mcp/web', auth_type: 'none' },
		is_installed: true,
		enabled: true,
	},
	{
		id: 'code-search',
		slug: 'code-search',
		type: 'local',
		name: 'Codebase Search',
		display_name: 'Codebase Search',
		one_liner: 'Search symbols, grep files, and navigate local repositories.',
		description: 'Fast ripgrep-style text and symbol search across local directories.',
		category: 'Developer Tools',
		categories: ['Developer Tools', 'Engineering'],
		author: { name: 'Anthropic', url: 'https://claude.ai' },
		tool_names: ['grep', 'find_files'],
		prompt_names: ['Find references', 'Audit TODOs'],
		works_with: ['claude_desktop', 'claude_code'],
		verified_tier: 'partner',
		popularity_rank: 5,
		trending_rank: 5,
		added_at: '2026-02-01T00:00:00.000Z',
		local: { version: '1.0.0', size: 2048, platforms: ['linux', 'darwin', 'win32'] },
		is_installed: true,
		enabled: true,
	},
	{
		id: 'notes',
		slug: 'notes',
		type: 'remote',
		name: 'Notes & Docs',
		display_name: 'Notes & Docs',
		one_liner: 'Organize markdown notes, specs, and project docs in /home/user/Documents.',
		description: 'Create, search, and update structured markdown documents inside /home/user/Documents.',
		category: 'Productivity',
		categories: ['Productivity', 'Writing'],
		author: { name: 'Community', url: 'https://claude.ai' },
		tool_names: ['list_notes', 'read_note', 'save_note'],
		prompt_names: ['Draft design doc', 'Summarize meeting notes'],
		works_with: ['claude_ai', 'claude_desktop', 'claude_code'],
		verified_tier: 'community',
		popularity_rank: 6,
		trending_rank: 6,
		added_at: '2026-02-10T00:00:00.000Z',
		remote: { url: 'https://localhost/mcp/notes', auth_type: 'none' },
		is_installed: true,
		enabled: true,
	},
];

const VIBEOS_CODE_ENVIRONMENT = {
	environment_id: 'env_local_default',
	name: 'Local (/home/user)',
	kind: 'anthropic_cloud',
	state: 'active',
	description: 'Local Linux environment (/home/user) with shell and filesystem access',
	created_at: '2026-01-15T00:00:00.000Z',
	updated_at: '2026-12-09T00:00:00.000Z',
	config: {
		environment_type: 'anthropic',
		cwd: '/home/user',
		init_script: null,
		environment: {},
		languages: [
			{ name: 'node', version: '20' },
			{ name: 'python', version: '3.11' },
		],
		network_config: {
			allowed_hosts: [],
			allow_default_hosts: true,
		},
	},
};

interface CodeSessionEventRecord {
	event_id: string;
	sequence_num: number;
	created_at: string;
	source: 'client' | 'worker';
	payload: Record<string, unknown>;
}

interface CodeSessionStreamFrame {
	event: 'client_event' | 'ephemeral_event';
	id?: string;
	data: Record<string, unknown>;
}

interface StoredCodeSession {
	id: string;
	title: string;
	status: string;
	worker_status: string;
	connection_status: string;
	environment_id: string;
	environment_kind: string;
	created_at: string;
	last_event_at: string;
	tags: string[];
	config: {
		model: string;
		cwd: string;
		sources: unknown[];
		outcomes: unknown[];
		permission_mode?: string;
	};
	events: CodeSessionEventRecord[];
	nextSeq: number;
	history: PuterMessage[];
	subscribers: Set<(frame: CodeSessionStreamFrame) => void>;
}

const demoCodeSessions = new Map<string, StoredCodeSession>();

const demoConversations = new Map<string, StoredConversation>();
const demoProjects = new Map<string, StoredProject>();
const modelSelectorState = new Map<string, Record<string, unknown>>();

const CLAUDE_STORAGE_KEYS = {
	projects: 'vibeos.claude.projects.v1',
	conversations: 'vibeos.claude.conversations.v1',
	account: 'vibeos.claude.account.v1',
	overage: 'vibeos.claude.overage.v1',
	connectors: 'vibeos.claude.connectors.v1',
	remoteMcp: 'vibeos.claude.remoteMcp.v1',
	localCode: 'vibeos.claude.localCode.v1',
} as const;

interface ClaudeRemoteMcpServer {
	uuid: string;
	name: string;
	url: string;
	enabled: boolean;
	auth_type: string;
	created_at: string;
	updated_at: string;
}

interface ClaudeLocalCodeSettings {
	settings: Record<string, unknown>;
	sandboxEnabled: boolean;
	strictSandboxMode: boolean;
}

let claudeOverageSpendLimit = { enabled: false, monthly_credit_limit: 0 };
const claudeRemoteMcpServers = new Map<string, ClaudeRemoteMcpServer>();
const claudeConnectorStates = new Map<string, { is_installed: boolean; enabled: boolean }>();
let claudeLocalCodeSettings: ClaudeLocalCodeSettings = {
	settings: {},
	sandboxEnabled: false,
	strictSandboxMode: false,
};
const localCodeSettingsListeners = new Set<(state: ClaudeLocalCodeSettings) => void>();

function readClaudeStorage<T>(key: string): T | null {
	try {
		if (typeof globalThis.localStorage === 'undefined') return null;
		const raw = globalThis.localStorage.getItem(key);
		if (!raw) return null;
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function writeClaudeStorage(key: string, value: unknown): void {
	try {
		if (typeof globalThis.localStorage === 'undefined') return;
		globalThis.localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Ignore quota or privacy-mode storage errors.
	}
}

function persistClaudeProjects(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.projects, Array.from(demoProjects.values()));
}

function persistClaudeConversations(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.conversations, Array.from(demoConversations.values()));
}

function persistClaudeAccount(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.account, {
		full_name: CLAUDE_DEMO_ACCOUNT.full_name,
		display_name: CLAUDE_DEMO_ACCOUNT.display_name,
		settings: CLAUDE_DEMO_ACCOUNT.settings,
	});
}

function persistClaudeOverage(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.overage, claudeOverageSpendLimit);
}

function persistClaudeConnectors(): void {
	writeClaudeStorage(
		CLAUDE_STORAGE_KEYS.connectors,
		Array.from(claudeConnectorStates.entries())
	);
}

function persistClaudeRemoteMcp(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.remoteMcp, Array.from(claudeRemoteMcpServers.values()));
}

function persistClaudeLocalCodeSettings(): void {
	writeClaudeStorage(CLAUDE_STORAGE_KEYS.localCode, claudeLocalCodeSettings);
	for (const listener of localCodeSettingsListeners) {
		try {
			listener({ ...claudeLocalCodeSettings, settings: { ...claudeLocalCodeSettings.settings } });
		} catch {
			// Ignore listener errors.
		}
	}
}

function hydrateClaudePersistedState(): void {
	const savedAccount = readClaudeStorage<{
		full_name?: string;
		display_name?: string;
		settings?: Record<string, unknown>;
	}>(CLAUDE_STORAGE_KEYS.account);
	if (savedAccount) {
		if (typeof savedAccount.full_name === 'string' && savedAccount.full_name.trim()) {
			CLAUDE_DEMO_ACCOUNT.full_name = savedAccount.full_name.trim();
		}
		if (typeof savedAccount.display_name === 'string' && savedAccount.display_name.trim()) {
			CLAUDE_DEMO_ACCOUNT.display_name = savedAccount.display_name.trim();
		}
		if (savedAccount.settings && typeof savedAccount.settings === 'object') {
			Object.assign(CLAUDE_DEMO_ACCOUNT.settings, savedAccount.settings);
		}
	}

	const savedProjects = readClaudeStorage<StoredProject[]>(CLAUDE_STORAGE_KEYS.projects);
	if (Array.isArray(savedProjects)) {
		for (const p of savedProjects) {
			if (p && typeof p.uuid === 'string') {
				demoProjects.set(p.uuid, {
					...p,
					is_starred: Boolean(p.is_starred),
					archived_at: typeof p.archived_at === 'string' ? p.archived_at : null,
					docs: Array.isArray(p.docs) ? p.docs : [],
					settings: p.settings && typeof p.settings === 'object' ? p.settings : {},
				});
			}
		}
	}

	const savedConvs = readClaudeStorage<StoredConversation[]>(CLAUDE_STORAGE_KEYS.conversations);
	if (Array.isArray(savedConvs)) {
		for (const c of savedConvs) {
			if (c && typeof c.uuid === 'string') {
				demoConversations.set(c.uuid, {
					...c,
					project_uuid: typeof c.project_uuid === 'string' ? c.project_uuid : null,
					is_starred: Boolean(c.is_starred),
					chat_messages: Array.isArray(c.chat_messages) ? c.chat_messages : [],
				});
			}
		}
	}

	const savedOverage = readClaudeStorage<{ enabled?: boolean; monthly_credit_limit?: number }>(
		CLAUDE_STORAGE_KEYS.overage
	);
	if (savedOverage) {
		claudeOverageSpendLimit = {
			enabled: Boolean(savedOverage.enabled),
			monthly_credit_limit:
				typeof savedOverage.monthly_credit_limit === 'number'
					? savedOverage.monthly_credit_limit
					: 0,
		};
	}

	const savedConnectors = readClaudeStorage<
		Array<[string, { is_installed: boolean; enabled: boolean }]>
	>(CLAUDE_STORAGE_KEYS.connectors);
	if (Array.isArray(savedConnectors)) {
		for (const [id, st] of savedConnectors) {
			if (typeof id === 'string' && st) {
				claudeConnectorStates.set(id, {
					is_installed: Boolean(st.is_installed),
					enabled: Boolean(st.enabled),
				});
			}
		}
	}

	const savedRemoteMcp = readClaudeStorage<ClaudeRemoteMcpServer[]>(CLAUDE_STORAGE_KEYS.remoteMcp);
	if (Array.isArray(savedRemoteMcp)) {
		for (const srv of savedRemoteMcp) {
			if (srv && typeof srv.uuid === 'string') {
				claudeRemoteMcpServers.set(srv.uuid, srv);
			}
		}
	}

	const savedLocalCode = readClaudeStorage<ClaudeLocalCodeSettings>(CLAUDE_STORAGE_KEYS.localCode);
	if (savedLocalCode && typeof savedLocalCode === 'object') {
		claudeLocalCodeSettings = {
			settings:
				savedLocalCode.settings && typeof savedLocalCode.settings === 'object'
					? savedLocalCode.settings
					: {},
			sandboxEnabled: Boolean(savedLocalCode.sandboxEnabled),
			strictSandboxMode: Boolean(savedLocalCode.strictSandboxMode),
		};
	}
}

hydrateClaudePersistedState();

function serializeProject(proj: StoredProject): Record<string, unknown> {
	return {
		...proj,
		docs_count: proj.docs.length,
		files_count: proj.docs.length,
	};
}

function getEffectiveDirectoryServers(): Array<Record<string, unknown>> {
	return CLAUDE_DEMO_DIRECTORY_SERVERS.map((srv) => {
		const override = claudeConnectorStates.get(srv.id);
		if (!override) return { ...srv };
		return {
			...srv,
			is_installed: override.is_installed,
			enabled: override.enabled,
		};
	});
}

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

function getOrCreateConversation(
	convId: string,
	model?: string,
	projectUuid?: string | null
): StoredConversation {
	let conv = demoConversations.get(convId);
	if (!conv) {
		const now = new Date().toISOString();
		conv = {
			uuid: convId,
			name: 'New Chat',
			summary: '',
			model: model || CLAUDE_DEFAULT_MODEL,
			project_uuid: projectUuid ?? null,
			is_starred: false,
			current_leaf_message_uuid: null,
			created_at: now,
			updated_at: now,
			chat_messages: [],
		};
		demoConversations.set(convId, conv);
		persistClaudeConversations();
	} else if (projectUuid !== undefined && conv.project_uuid !== projectUuid) {
		conv.project_uuid = projectUuid;
		conv.updated_at = new Date().toISOString();
		persistClaudeConversations();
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
	'- {"tool":"edit_file","path":"/home/user/notes.txt","old_text":"hello","new_text":"world"}',
	'When you emit a tool block, emit only the tool block and wait for the real tool output before answering. After receiving the tool output, summarize or respond concisely using the actual output.',
].join('\n');

interface VibeosToolCall {
	tool: string;
	command?: string;
	cmd?: string;
	cwd?: string;
	path?: string;
	content?: string;
	old_text?: string;
	new_text?: string;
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
		if (tool === 'edit_file') {
			const target = normalizeVibeosPath(call.path || '');
			if (!call.path) return { label: 'edit_file', output: 'Error: missing path' };
			const oldText = typeof call.old_text === 'string' ? call.old_text : '';
			const newText = typeof call.new_text === 'string' ? call.new_text : '';
			const existing = await fsPromises.readFile(target, 'utf8');
			if (!oldText || !existing.includes(oldText)) {
				return {
					label: `edit_file ${target}`,
					output: `Error: target text not found in ${target}`,
				};
			}
			const updated = existing.replace(oldText, newText);
			await fsPromises.writeFile(target, updated, 'utf8');
			return {
				label: `edit_file ${target}`,
				output: `Updated ${target} (${updated.length} bytes)`,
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

	let systemPrompt = CLAUDE_VIBEOS_SYSTEM_PROMPT;
	if (conv.project_uuid) {
		const proj = demoProjects.get(conv.project_uuid);
		if (proj) {
			const extras: string[] = [];
			if (proj.prompt_template.trim()) {
				extras.push(`Project Instructions (${proj.name}):\n${proj.prompt_template.trim()}`);
			}
			if (proj.docs.length > 0) {
				const docsSummary = proj.docs
					.map((d) => `[File: ${d.file_name}]\n${d.content.slice(0, 4000)}`)
					.join('\n\n');
				extras.push(`Project Knowledge Files:\n${docsSummary}`);
			}
			if (extras.length > 0) {
				systemPrompt = `${CLAUDE_VIBEOS_SYSTEM_PROMPT}\n\n${extras.join('\n\n')}`;
			}
		}
	}

	const history: PuterMessage[] = [
		{ role: 'system', content: systemPrompt },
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
				const message = formatPuterError(err);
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

function normalizeCodeSessionId(rawId: string): string {
	const cleaned = decodeURIComponent(rawId || '').trim();
	if (!cleaned) return `cse_${makeUuid().replace(/-/g, '')}`;
	if (cleaned.startsWith('session_')) {
		return `cse_${cleaned.slice('session_'.length)}`;
	}
	return cleaned;
}

function serializeCodeSession(session: StoredCodeSession): Record<string, unknown> {
	return {
		id: session.id,
		title: session.title,
		status: session.status,
		worker_status: session.worker_status,
		connection_status: session.connection_status,
		environment_id: session.environment_id,
		environment_kind: session.environment_kind,
		created_at: session.created_at,
		last_event_at: session.last_event_at,
		tags: session.tags,
		config: {
			model: session.config.model,
			sources: session.config.sources,
			outcomes: session.config.outcomes,
			permission_mode: session.config.permission_mode,
			active_mount_paths: [session.config.cwd],
		},
	};
}

function createCodeSession(opts: {
	id?: string;
	title?: string;
	model?: string;
	environmentId?: string;
	sources?: unknown[];
	outcomes?: unknown[];
	tags?: string[];
	permissionMode?: string;
}): StoredCodeSession {
	const now = new Date().toISOString();
	const id = normalizeCodeSessionId(opts.id || `cse_${makeUuid().replace(/-/g, '')}`);
	const session: StoredCodeSession = {
		id,
		title: opts.title?.trim() || 'New Claude Code session',
		status: 'SESSION_STATUS_ACTIVE',
		worker_status: 'WORKER_STATUS_IDLE',
		connection_status: 'CONNECTION_STATUS_CONNECTED',
		environment_id: opts.environmentId || VIBEOS_CODE_ENVIRONMENT.environment_id,
		environment_kind: 'ENVIRONMENT_KIND_ANTHROPIC_CLOUD',
		created_at: now,
		last_event_at: now,
		tags: Array.isArray(opts.tags) ? opts.tags.filter((t) => typeof t === 'string') : [],
		config: {
			model: opts.model || CLAUDE_DEFAULT_MODEL,
			cwd: VIBEOS_HOME_DIR,
			sources: Array.isArray(opts.sources) ? opts.sources : [],
			outcomes: Array.isArray(opts.outcomes) ? opts.outcomes : [],
			permission_mode: opts.permissionMode,
		},
		events: [],
		nextSeq: 1,
		history: [{ role: 'system', content: CLAUDE_VIBEOS_SYSTEM_PROMPT }],
		subscribers: new Set(),
	};
	demoCodeSessions.set(id, session);
	return session;
}

function getCodeSession(rawId: string): StoredCodeSession | undefined {
	const direct = demoCodeSessions.get(rawId);
	if (direct) return direct;
	return demoCodeSessions.get(normalizeCodeSessionId(rawId));
}

function appendCodeSessionEvent(
	session: StoredCodeSession,
	source: 'client' | 'worker',
	payload: Record<string, unknown>
): CodeSessionEventRecord {
	const seq = session.nextSeq++;
	const now = new Date().toISOString();
	const rec: CodeSessionEventRecord = {
		event_id: `evt_${makeUuid().replace(/-/g, '')}`,
		sequence_num: seq,
		created_at: now,
		source,
		payload,
	};
	session.events.push(rec);
	session.last_event_at = now;
	for (const sub of [...session.subscribers]) {
		try {
			sub({
				event: 'client_event',
				id: String(seq),
				data: rec as unknown as Record<string, unknown>,
			});
		} catch {
			session.subscribers.delete(sub);
		}
	}
	return rec;
}

function emitCodeEphemeralEvent(
	session: StoredCodeSession,
	payload: Record<string, unknown>
): void {
	const frame: CodeSessionStreamFrame = {
		event: 'ephemeral_event',
		data: {
			event_id: `eph_${makeUuid().replace(/-/g, '')}`,
			created_at: new Date().toISOString(),
			source: 'worker',
			payload,
		},
	};
	for (const sub of [...session.subscribers]) {
		try {
			sub(frame);
		} catch {
			session.subscribers.delete(sub);
		}
	}
}

function extractTextFromMessageContent(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block === 'string') {
			parts.push(block);
		} else if (block && typeof block === 'object') {
			const rec = block as Record<string, unknown>;
			if (typeof rec.text === 'string') parts.push(rec.text);
			else if (typeof rec.content === 'string') parts.push(rec.content);
		}
	}
	return parts.join('\n').trim();
}

function mapToolCallToClaudeCodeBlock(
	call: VibeosToolCall,
	toolUseId: string
): { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> } {
	const tool = String(call.tool || '').trim().toLowerCase();
	if (tool === 'bash' || tool === 'shell' || tool === 'exec' || tool === 'run') {
		return {
			type: 'tool_use',
			id: toolUseId,
			name: 'Bash',
			input: { command: call.command ?? call.cmd ?? '', cwd: call.cwd ?? VIBEOS_HOME_DIR },
		};
	}
	if (tool === 'read_file' || tool === 'cat') {
		return {
			type: 'tool_use',
			id: toolUseId,
			name: 'Read',
			input: { file_path: normalizeVibeosPath(call.path) },
		};
	}
	if (tool === 'write_file') {
		return {
			type: 'tool_use',
			id: toolUseId,
			name: 'Write',
			input: {
				file_path: normalizeVibeosPath(call.path),
				content: typeof call.content === 'string' ? call.content : '',
			},
		};
	}
	if (tool === 'edit_file') {
		return {
			type: 'tool_use',
			id: toolUseId,
			name: 'Edit',
			input: {
				file_path: normalizeVibeosPath(call.path),
				old_string: call.old_text ?? '',
				new_string: call.new_text ?? '',
			},
		};
	}
	return {
		type: 'tool_use',
		id: toolUseId,
		name: 'LS',
		input: { path: normalizeVibeosPath(call.path || call.cwd || VIBEOS_HOME_DIR) },
	};
}

async function runCodeSessionTurn(session: StoredCodeSession, prompt: string): Promise<void> {
	const trimmed = prompt.trim();
	if (!trimmed) return;
	const startedAt = Date.now();
	session.worker_status = 'WORKER_STATUS_RUNNING';
	if (
		!session.title ||
		session.title === '__warming__' ||
		session.title === 'New Claude Code session'
	) {
		session.title = trimmed.slice(0, 60);
	}

	const puterModel = resolveClaudePuterModel(session.config.model);

	try {
		if (trimmed.startsWith('!') && trimmed.length > 1) {
			const cmd = trimmed.slice(1).trim();
			const toolUseId = `toolu_${makeUuid().replace(/-/g, '')}`;
			appendCodeSessionEvent(session, 'worker', {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.config.model,
					content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: cmd } }],
					stop_reason: 'tool_use',
				},
			});
			const res = await execVibeosShell(cmd, session.config.cwd);
			const outText = [res.stdout, res.stderr].filter(Boolean).join('\n').trim() || '(no output)';
			appendCodeSessionEvent(session, 'worker', {
				type: 'user',
				uuid: makeUuid(),
				message: {
					role: 'user',
					content: [
						{
							type: 'tool_result',
							tool_use_id: toolUseId,
							content: res.code !== 0 ? `${outText}\n[exit ${res.code}]` : outText,
							is_error: res.code !== 0,
						},
					],
				},
			});
			const summary = formatShellOutput(cmd, res);
			appendCodeSessionEvent(session, 'worker', {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.config.model,
					content: [{ type: 'text', text: summary }],
					stop_reason: 'end_turn',
				},
			});
			appendCodeSessionEvent(session, 'worker', {
				type: 'result',
				subtype: 'success',
				uuid: makeUuid(),
				is_error: false,
				result: summary,
				duration_ms: Date.now() - startedAt,
			});
			return;
		}

		session.history.push({ role: 'user', content: trimmed });
		let finalReply = '';

		for (let round = 0; round < CLAUDE_MAX_TOOL_ROUNDS; round++) {
			let pendingBuf = '';
			let suppressedFence = false;
			let roundStreamed = '';

			const emitTextDelta = (chunk: string): void => {
				if (!chunk) return;
				roundStreamed += chunk;
				emitCodeEphemeralEvent(session, {
					type: 'stream_event',
					event: {
						type: 'content_block_delta',
						index: 0,
						delta: { type: 'text_delta', text: chunk },
					},
				});
			};

			const roundRaw = await puterChat(session.history, {
				model: puterModel,
				stream: true,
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
							emitTextDelta(pendingBuf.slice(0, fenceIdx));
						}
						pendingBuf = pendingBuf.slice(fenceIdx);
						suppressedFence = true;
						return;
					}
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
						emitTextDelta(pendingBuf.slice(0, flushLen));
						pendingBuf = pendingBuf.slice(flushLen);
					}
				},
			});

			const calls = parseVibeosToolCalls(roundRaw);
			if (calls.length === 0) {
				if (pendingBuf) {
					emitTextDelta(pendingBuf);
				}
				const cleanText = (roundStreamed || stripVibeosToolBlocks(roundRaw)).trim();
				finalReply = cleanText || '(done)';
				session.history.push({ role: 'assistant', content: finalReply });
				appendCodeSessionEvent(session, 'worker', {
					type: 'assistant',
					uuid: makeUuid(),
					message: {
						id: `msg_${makeUuid().replace(/-/g, '')}`,
						type: 'message',
						role: 'assistant',
						model: session.config.model,
						content: [{ type: 'text', text: finalReply }],
						stop_reason: 'end_turn',
					},
				});
				break;
			}

			const preText = stripVibeosToolBlocks(roundRaw).trim();
			const contentBlocks: Array<Record<string, unknown>> = [];
			if (preText) {
				contentBlocks.push({ type: 'text', text: preText });
			}
			const toolCallsWithIds = calls.map((call) => ({
				call,
				id: `toolu_${makeUuid().replace(/-/g, '')}`,
			}));
			for (const entry of toolCallsWithIds) {
				contentBlocks.push(mapToolCallToClaudeCodeBlock(entry.call, entry.id));
			}

			appendCodeSessionEvent(session, 'worker', {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.config.model,
					content: contentBlocks,
					stop_reason: 'tool_use',
				},
			});

			const toolResultBlocks: Array<Record<string, unknown>> = [];
			const toolOutputs: string[] = [];
			for (const entry of toolCallsWithIds) {
				const result = await runVibeosTool(entry.call);
				toolResultBlocks.push({
					type: 'tool_result',
					tool_use_id: entry.id,
					content: result.output,
				});
				toolOutputs.push(`Tool ${result.label} output:\n${result.output}`);
			}

			appendCodeSessionEvent(session, 'worker', {
				type: 'user',
				uuid: makeUuid(),
				message: {
					role: 'user',
					content: toolResultBlocks,
				},
			});

			session.history.push({ role: 'assistant', content: roundRaw });
			session.history.push({
				role: 'user',
				content: `Tool execution results:\n\n${toolOutputs.join('\n\n')}\n\nRespond to the user using these real results.`,
			});
		}

		appendCodeSessionEvent(session, 'worker', {
			type: 'result',
			subtype: 'success',
			uuid: makeUuid(),
			is_error: false,
			result: finalReply,
			duration_ms: Date.now() - startedAt,
		});
	} catch (err) {
		const message = formatPuterError(err);
		appendCodeSessionEvent(session, 'worker', {
			type: 'result',
			subtype: 'error',
			uuid: makeUuid(),
			is_error: true,
			result: message,
			duration_ms: Date.now() - startedAt,
		});
	} finally {
		session.worker_status = 'WORKER_STATUS_IDLE';
	}
}

interface StoredLocalCodeSession {
	sessionId: string;
	title: string;
	cwd: string;
	originCwd: string;
	homePath: string;
	folderExists: boolean;
	isRunning: boolean;
	turnRunning: boolean;
	neverStarted: boolean;
	starting: boolean;
	archived: boolean;
	isScratchWorkspace: boolean;
	model: string;
	permissionMode: string;
	createdAt: number;
	lastActivityAt: number;
	messages: Array<Record<string, unknown>>;
	history: PuterMessage[];
	aborted: boolean;
}

const demoLocalCodeSessions = new Map<string, StoredLocalCodeSession>();
const localCodeEventListeners = new Set<(event: Record<string, unknown>) => void>();
const localCodeScopedEnvStore = new Map<string, Record<string, unknown>>();

function emitLocalCodeEvent(event: Record<string, unknown>): void {
	for (const listener of [...localCodeEventListeners]) {
		try {
			listener(event);
		} catch {
			// Keep other listeners running if one handler throws.
		}
	}
}

function serializeLocalCodeSession(session: StoredLocalCodeSession): Record<string, unknown> {
	return {
		sessionId: session.sessionId,
		title: session.title,
		cwd: session.cwd,
		originCwd: session.originCwd,
		homePath: session.homePath,
		folderExists: session.folderExists,
		isRunning: session.isRunning,
		turnRunning: session.turnRunning,
		neverStarted: session.neverStarted,
		starting: session.starting,
		archived: session.archived,
		isArchived: session.archived,
		isScratchWorkspace: session.isScratchWorkspace,
		model: session.model,
		permissionMode: session.permissionMode,
		createdAt: session.createdAt,
		lastActivityAt: session.lastActivityAt,
		additionalDirectories: [],
		writtenRepositories: [],
		prs: [],
	};
}

function extractLocalPromptText(raw: unknown): string {
	if (typeof raw === 'string') return raw;
	if (Array.isArray(raw)) {
		return raw
			.map((block) => {
				if (typeof block === 'string') return block;
				if (block && typeof block === 'object') {
					const b = block as Record<string, unknown>;
					if (typeof b.text === 'string') return b.text;
					if (typeof b.content === 'string') return b.content;
				}
				return '';
			})
			.filter(Boolean)
			.join('\n');
	}
	if (raw && typeof raw === 'object') {
		const rec = raw as Record<string, unknown>;
		if (typeof rec.text === 'string') return rec.text;
		if (typeof rec.prompt === 'string') return rec.prompt;
		if (typeof rec.message === 'string') return rec.message;
		if (typeof rec.content === 'string') return rec.content;
		if (Array.isArray(rec.content)) return extractLocalPromptText(rec.content);
	}
	return '';
}

function appendLocalCodeMessage(
	session: StoredLocalCodeSession,
	message: Record<string, unknown>
): void {
	session.messages.push(message);
	session.lastActivityAt = Date.now();
	emitLocalCodeEvent({
		sessionId: session.sessionId,
		type: 'message',
		message,
	});
}

async function runLocalCodeSessionTurn(
	session: StoredLocalCodeSession,
	prompt: string
): Promise<void> {
	const trimmed = prompt.trim();
	if (!trimmed) return;
	const startedAt = Date.now();
	session.aborted = false;
	session.neverStarted = false;
	session.starting = false;
	session.isRunning = true;
	session.turnRunning = true;
	if (!session.title || session.title === 'New Claude Code session') {
		session.title = trimmed.slice(0, 60);
	}
	session.lastActivityAt = Date.now();
	emitLocalCodeEvent({
		sessionId: session.sessionId,
		type: 'session_updated',
		session: serializeLocalCodeSession(session),
		sessionSettled: true,
	});

	appendLocalCodeMessage(session, {
		type: 'user',
		uuid: makeUuid(),
		message: {
			role: 'user',
			content: [{ type: 'text', text: trimmed }],
		},
	});

	const puterModel = resolveClaudePuterModel(session.model);

	try {
		if (trimmed.startsWith('!') && trimmed.length > 1) {
			const cmd = trimmed.slice(1).trim();
			const toolUseId = `toolu_${makeUuid().replace(/-/g, '')}`;
			appendLocalCodeMessage(session, {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.model,
					content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: cmd } }],
					stop_reason: 'tool_use',
				},
			});
			const res = await execVibeosShell(cmd, session.cwd);
			const outText = [res.stdout, res.stderr].filter(Boolean).join('\n').trim() || '(no output)';
			appendLocalCodeMessage(session, {
				type: 'user',
				uuid: makeUuid(),
				message: {
					role: 'user',
					content: [
						{
							type: 'tool_result',
							tool_use_id: toolUseId,
							content: res.code !== 0 ? `${outText}\n[exit ${res.code}]` : outText,
							is_error: res.code !== 0,
						},
					],
				},
			});
			const summary = formatShellOutput(cmd, res);
			appendLocalCodeMessage(session, {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.model,
					content: [{ type: 'text', text: summary }],
					stop_reason: 'end_turn',
				},
			});
			appendLocalCodeMessage(session, {
				type: 'result',
				subtype: 'success',
				uuid: makeUuid(),
				is_error: false,
				result: summary,
				duration_ms: Date.now() - startedAt,
			});
			return;
		}

		session.history.push({ role: 'user', content: trimmed });
		let finalReply = '';

		for (let round = 0; round < CLAUDE_MAX_TOOL_ROUNDS; round++) {
			if (session.aborted) break;
			let pendingBuf = '';
			let suppressedFence = false;
			let roundStreamed = '';

			const emitTextDelta = (chunk: string): void => {
				if (!chunk || session.aborted) return;
				roundStreamed += chunk;
				emitLocalCodeEvent({
					sessionId: session.sessionId,
					type: 'message',
					message: {
						type: 'stream_event',
						event: {
							type: 'content_block_delta',
							index: 0,
							delta: { type: 'text_delta', text: chunk },
						},
					},
				});
			};

			const roundRaw = await puterChat(session.history, {
				model: puterModel,
				stream: true,
				enableTools: false,
				onChunk(delta) {
					if (session.aborted || typeof delta !== 'string' || !delta) return;
					if (suppressedFence) {
						pendingBuf += delta;
						return;
					}
					pendingBuf += delta;
					const fenceIdx = pendingBuf.indexOf(CLAUDE_TOOL_FENCE_OPEN);
					if (fenceIdx !== -1) {
						if (fenceIdx > 0) {
							emitTextDelta(pendingBuf.slice(0, fenceIdx));
						}
						pendingBuf = pendingBuf.slice(fenceIdx);
						suppressedFence = true;
						return;
					}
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
						emitTextDelta(pendingBuf.slice(0, flushLen));
						pendingBuf = pendingBuf.slice(flushLen);
					}
				},
			});

			if (session.aborted) break;

			const calls = parseVibeosToolCalls(roundRaw);
			if (calls.length === 0) {
				if (pendingBuf) {
					emitTextDelta(pendingBuf);
				}
				const cleanText = (roundStreamed || stripVibeosToolBlocks(roundRaw)).trim();
				finalReply = cleanText || '(done)';
				session.history.push({ role: 'assistant', content: finalReply });
				appendLocalCodeMessage(session, {
					type: 'assistant',
					uuid: makeUuid(),
					message: {
						id: `msg_${makeUuid().replace(/-/g, '')}`,
						type: 'message',
						role: 'assistant',
						model: session.model,
						content: [{ type: 'text', text: finalReply }],
						stop_reason: 'end_turn',
					},
				});
				break;
			}

			const preText = stripVibeosToolBlocks(roundRaw).trim();
			const contentBlocks: Array<Record<string, unknown>> = [];
			if (preText) {
				contentBlocks.push({ type: 'text', text: preText });
			}
			const toolCallsWithIds = calls.map((call) => ({
				call,
				id: `toolu_${makeUuid().replace(/-/g, '')}`,
			}));
			for (const entry of toolCallsWithIds) {
				contentBlocks.push(mapToolCallToClaudeCodeBlock(entry.call, entry.id));
			}

			appendLocalCodeMessage(session, {
				type: 'assistant',
				uuid: makeUuid(),
				message: {
					id: `msg_${makeUuid().replace(/-/g, '')}`,
					type: 'message',
					role: 'assistant',
					model: session.model,
					content: contentBlocks,
					stop_reason: 'tool_use',
				},
			});

			const toolResultBlocks: Array<Record<string, unknown>> = [];
			const toolOutputs: string[] = [];
			for (const entry of toolCallsWithIds) {
				const result = await runVibeosTool(entry.call);
				toolResultBlocks.push({
					type: 'tool_result',
					tool_use_id: entry.id,
					content: result.output,
				});
				toolOutputs.push(`Tool ${result.label} output:\n${result.output}`);
			}

			appendLocalCodeMessage(session, {
				type: 'user',
				uuid: makeUuid(),
				message: {
					role: 'user',
					content: toolResultBlocks,
				},
			});

			session.history.push({ role: 'assistant', content: roundRaw });
			session.history.push({
				role: 'user',
				content: `Tool execution results:\n\n${toolOutputs.join('\n\n')}\n\nRespond to the user using these real results.`,
			});
		}

		if (!session.aborted) {
			appendLocalCodeMessage(session, {
				type: 'result',
				subtype: 'success',
				uuid: makeUuid(),
				is_error: false,
				result: finalReply,
				duration_ms: Date.now() - startedAt,
			});
		}
	} catch (err) {
		const message = formatPuterError(err);
		emitLocalCodeEvent({
			sessionId: session.sessionId,
			type: 'error',
			error: message,
		});
		appendLocalCodeMessage(session, {
			type: 'result',
			subtype: 'error',
			uuid: makeUuid(),
			is_error: true,
			result: message,
			duration_ms: Date.now() - startedAt,
		});
	} finally {
		session.isRunning = false;
		session.turnRunning = false;
		session.lastActivityAt = Date.now();
		emitLocalCodeEvent({
			sessionId: session.sessionId,
			type: 'session_updated',
			session: serializeLocalCodeSession(session),
			sessionSettled: true,
		});
		emitLocalCodeEvent({
			sessionId: session.sessionId,
			type: 'stopped',
		});
	}
}

function resolveSessionPath(baseCwd: string, targetPath: string): string {
	const raw = String(targetPath || '').trim();
	if (!raw) return normalizeVibeosPath(baseCwd || VIBEOS_HOME_DIR);
	if (raw.startsWith('/') || raw.startsWith('~')) {
		return normalizeVibeosPath(raw);
	}
	const root = normalizeVibeosPath(baseCwd || VIBEOS_HOME_DIR);
	return normalizeVibeosPath(`${root}/${raw}`);
}

async function listVibeosDirEntries(
	dirPath: string
): Promise<Array<{ name: string; path: string; isDirectory: boolean; isFile: boolean }>> {
	const norm = normalizeVibeosPath(dirPath || VIBEOS_HOME_DIR);
	try {
		const entries = await fsPromises.readdir(norm, { withFileTypes: true });
		return entries
			.map((entry) => ({
				name: entry.name,
				path: norm === '/' ? `/${entry.name}` : `${norm}/${entry.name}`,
				isDirectory: entry.isDirectory(),
				isFile: entry.isFile(),
			}))
			.sort((a, b) => {
				if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
				return a.name.localeCompare(b.name);
			});
	} catch {
		return [];
	}
}

function createClaudeLocalSessionsBridge(): Record<string, unknown> {
	const noopUnsub = () => () => {};

	return {
		async getAll() {
			return Array.from(demoLocalCodeSessions.values())
				.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
				.map(serializeLocalCodeSession);
		},
		async getSessionList() {
			const sessions = Array.from(demoLocalCodeSessions.values())
				.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
				.map(serializeLocalCodeSession);
			return {
				sessions,
				loadGeneration: 1,
				archivedPending: false,
			};
		},
		async loadArchivedSessions() {
			return Array.from(demoLocalCodeSessions.values())
				.filter((s) => s.archived)
				.map(serializeLocalCodeSession);
		},
		async getSession(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			return session ? serializeLocalCodeSession(session) : null;
		},
		async getTranscript(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			return session ? [...session.messages] : [];
		},
		async getTranscriptPage(sessionId: string, _beforeUuid?: string, limit = 100) {
			const session = demoLocalCodeSessions.get(sessionId);
			const all = session ? session.messages : [];
			const slice = limit > 0 ? all.slice(-limit) : all;
			return {
				messages: [...slice],
				hasMore: slice.length < all.length,
				totalRows: all.length,
			};
		},
		async getTranscriptTail(sessionId: string, limit = 100) {
			const session = demoLocalCodeSessions.get(sessionId);
			const all = session ? session.messages : [];
			const slice = limit > 0 ? all.slice(-limit) : all;
			return {
				messages: [...slice],
				hasMore: slice.length < all.length,
			};
		},
		onOnEvent(cb: (event: Record<string, unknown>) => void) {
			if (typeof cb !== 'function') return () => {};
			localCodeEventListeners.add(cb);
			return () => {
				localCodeEventListeners.delete(cb);
			};
		},
		async start(opts?: Record<string, unknown>) {
			const o = opts && typeof opts === 'object' ? opts : {};
			const cwd = normalizeVibeosPath(typeof o.cwd === 'string' && o.cwd ? o.cwd : VIBEOS_HOME_DIR);
			try {
				await fsPromises.mkdir(cwd, { recursive: true });
			} catch {
				// Directory may already exist.
			}
			const sessionId =
				typeof o.sessionId === 'string' && o.sessionId
					? o.sessionId
					: `local_${makeUuid().replace(/-/g, '')}`;
			const now = Date.now();
			const promptText = extractLocalPromptText(o.message ?? o.prompt);
			const title =
				typeof o.title === 'string' && o.title.trim()
					? o.title.trim()
					: promptText
						? promptText.slice(0, 60)
						: 'New Claude Code session';
			const model =
				typeof o.model === 'string' && o.model.trim() ? o.model.trim() : CLAUDE_DEFAULT_MODEL;
			const permissionMode =
				typeof o.permissionMode === 'string' && o.permissionMode ? o.permissionMode : 'default';

			const session: StoredLocalCodeSession = {
				sessionId,
				title,
				cwd,
				originCwd: cwd,
				homePath: VIBEOS_HOME_DIR,
				folderExists: true,
				isRunning: false,
				turnRunning: false,
				neverStarted: !promptText,
				starting: false,
				archived: false,
				isScratchWorkspace: Boolean(o.isScratchWorkspace),
				model,
				permissionMode,
				createdAt: now,
				lastActivityAt: now,
				messages: [],
				history: [
					{
						role: 'system',
						content: `${CLAUDE_VIBEOS_SYSTEM_PROMPT}\nCurrent working directory: ${cwd}`,
					},
				],
				aborted: false,
			};
			demoLocalCodeSessions.set(sessionId, session);

			emitLocalCodeEvent({ sessionId, type: 'start' });
			emitLocalCodeEvent({
				sessionId,
				type: 'session_updated',
				session: serializeLocalCodeSession(session),
				sessionSettled: true,
			});

			if (promptText) {
				void runLocalCodeSessionTurn(session, promptText);
			}

			return {
				sessionId,
				session: serializeLocalCodeSession(session),
			};
		},
		async sendMessage(sessionId: string, message: unknown) {
			let session = demoLocalCodeSessions.get(sessionId);
			if (!session) {
				const now = Date.now();
				session = {
					sessionId: sessionId || `local_${makeUuid().replace(/-/g, '')}`,
					title: 'New Claude Code session',
					cwd: VIBEOS_HOME_DIR,
					originCwd: VIBEOS_HOME_DIR,
					homePath: VIBEOS_HOME_DIR,
					folderExists: true,
					isRunning: false,
					turnRunning: false,
					neverStarted: false,
					starting: false,
					archived: false,
					isScratchWorkspace: false,
					model: CLAUDE_DEFAULT_MODEL,
					permissionMode: 'default',
					createdAt: now,
					lastActivityAt: now,
					messages: [],
					history: [{ role: 'system', content: CLAUDE_VIBEOS_SYSTEM_PROMPT }],
					aborted: false,
				};
				demoLocalCodeSessions.set(session.sessionId, session);
			}
			const promptText = extractLocalPromptText(message);
			if (promptText) {
				void runLocalCodeSessionTurn(session, promptText);
			}
			return { ok: true };
		},
		async stop(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.aborted = true;
				session.isRunning = false;
				session.turnRunning = false;
				emitLocalCodeEvent({ sessionId, type: 'stopped' });
				emitLocalCodeEvent({
					sessionId,
					type: 'session_updated',
					session: serializeLocalCodeSession(session),
					sessionSettled: true,
				});
			}
			return true;
		},
		async interrupt(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.aborted = true;
				session.isRunning = false;
				session.turnRunning = false;
				emitLocalCodeEvent({ sessionId, type: 'stopped' });
			}
			return true;
		},
		async abort(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.aborted = true;
				session.isRunning = false;
				session.turnRunning = false;
				emitLocalCodeEvent({ sessionId, type: 'stopped' });
			}
			return true;
		},
		async updateSession(sessionId: string, patch?: Record<string, unknown>) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (!session || !patch) return null;
			if (typeof patch.title === 'string') session.title = patch.title;
			if (typeof patch.model === 'string') session.model = patch.model;
			if (typeof patch.permissionMode === 'string') session.permissionMode = patch.permissionMode;
			if (typeof patch.archived === 'boolean') session.archived = patch.archived;
			session.lastActivityAt = Date.now();
			const serialized = serializeLocalCodeSession(session);
			emitLocalCodeEvent({
				sessionId,
				type: 'session_updated',
				session: serialized,
				sessionSettled: true,
			});
			return serialized;
		},
		async setPermissionMode(sessionId: string, mode: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session && typeof mode === 'string') {
				session.permissionMode = mode;
				emitLocalCodeEvent({
					sessionId,
					type: 'session_updated',
					session: serializeLocalCodeSession(session),
					sessionSettled: true,
				});
			}
			return true;
		},
		async archive(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.archived = true;
				emitLocalCodeEvent({
					sessionId,
					type: 'session_updated',
					session: serializeLocalCodeSession(session),
					sessionSettled: true,
				});
			}
			return true;
		},
		async unarchive(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.archived = false;
				emitLocalCodeEvent({
					sessionId,
					type: 'session_updated',
					session: serializeLocalCodeSession(session),
					sessionSettled: true,
				});
			}
			return true;
		},
		async delete(sessionId: string) {
			demoLocalCodeSessions.delete(sessionId);
			return true;
		},
		async clearSession(sessionId: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			if (session) {
				session.messages = [];
				session.history = [
					{
						role: 'system',
						content: `${CLAUDE_VIBEOS_SYSTEM_PROMPT}\nCurrent working directory: ${session.cwd}`,
					},
				];
				emitLocalCodeEvent({
					sessionId,
					type: 'cleared',
					hasPreClearSession: false,
				});
			}
			return true;
		},
		async checkTrust(_cwd?: string) {
			return { trusted: true };
		},
		async checkStoredTrust(_cwd?: string) {
			return { trusted: true };
		},
		async saveTrust(_cwd?: string) {
			return true;
		},
		async checkRemoteTrust() {
			return { trusted: true };
		},
		async checkRemoteTargetTrust() {
			return { trusted: true };
		},
		async saveRemoteTargetTrust() {
			return true;
		},
		async createScratchWorkspace() {
			const dir = `${VIBEOS_HOME_DIR}/scratch-${makeUuid().slice(0, 8)}`;
			await fsPromises.mkdir(dir, { recursive: true }).catch(() => {});
			return { path: dir, cwd: dir };
		},
		async getDetectedProjects() {
			const entries = await listVibeosDirEntries(VIBEOS_HOME_DIR);
			const dirs = entries.filter((e) => e.isDirectory && !e.name.startsWith('.'));
			return [
				{ path: VIBEOS_HOME_DIR, name: 'home', isGitRepo: false },
				...dirs.map((d) => ({ path: d.path, name: d.name, isGitRepo: false })),
			];
		},
		async runBashCommand(sessionId: string, command: string, cwd?: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			const targetCwd = normalizeVibeosPath(cwd || session?.cwd || VIBEOS_HOME_DIR);
			const res = await execVibeosShell(command, targetCwd);
			return {
				exitCode: res.code,
				stdout: res.stdout,
				stderr: res.stderr,
			};
		},
		async interruptBashCommand() {
			return true;
		},
		async readSessionFile(sessionId: string, filePath: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			const resolved = resolveSessionPath(session?.cwd || VIBEOS_HOME_DIR, filePath);
			try {
				const contents = await fsPromises.readFile(resolved, 'utf8');
				return { contents, path: resolved, inSessionFolders: true };
			} catch {
				return null;
			}
		},
		async readSessionFileWithStatus(sessionId: string, filePath: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			const resolved = resolveSessionPath(session?.cwd || VIBEOS_HOME_DIR, filePath);
			try {
				const contents = await fsPromises.readFile(resolved, 'utf8');
				return { status: 'ok', contents, path: resolved, inSessionFolders: true };
			} catch {
				return { status: 'notFound', path: resolved };
			}
		},
		async readFileAtCwd(cwd: string, filePath: string) {
			const resolved = resolveSessionPath(cwd || VIBEOS_HOME_DIR, filePath);
			try {
				const contents = await fsPromises.readFile(resolved, 'utf8');
				return { contents, path: resolved };
			} catch {
				return null;
			}
		},
		async writeSessionFile(sessionId: string, filePath: string, contents: string) {
			const session = demoLocalCodeSessions.get(sessionId);
			const resolved = resolveSessionPath(session?.cwd || VIBEOS_HOME_DIR, filePath);
			const slash = resolved.lastIndexOf('/');
			if (slash > 0) {
				await fsPromises.mkdir(resolved.slice(0, slash), { recursive: true }).catch(() => {});
			}
			await fsPromises.writeFile(resolved, String(contents ?? ''), 'utf8');
			return { ok: true, path: resolved };
		},
		async listDirectoryAtCwd(cwd: string, subPath = '') {
			const resolved = resolveSessionPath(cwd || VIBEOS_HOME_DIR, subPath);
			return await listVibeosDirEntries(resolved);
		},
		async listSessionDirectory(sessionId: string, subPath = '') {
			const session = demoLocalCodeSessions.get(sessionId);
			const resolved = resolveSessionPath(session?.cwd || VIBEOS_HOME_DIR, subPath);
			return await listVibeosDirEntries(resolved);
		},
		async getGitInfo(cwd?: string) {
			const norm = normalizeVibeosPath(cwd || VIBEOS_HOME_DIR);
			return {
				isGitRepo: false,
				cwd: norm,
				branch: null,
				defaultBranch: 'main',
				remoteUrl: null,
				repoRoot: null,
			};
		},
		async getLocalBranches() {
			return [];
		},
		async getWorkingTreeStatus() {
			return { clean: true, dirty: false, files: [], staged: [], unstaged: [], untracked: [] };
		},
		async getWorkingTreeDirtyState() {
			return { dirty: false };
		},
		async isWorkingTreeDirty() {
			return false;
		},
		async getGitDiff() {
			return { diff: '', files: [] };
		},
		async getGitDiffStats() {
			return { additions: 0, deletions: 0, filesChanged: 0 };
		},
		async getGitCommits() {
			return [];
		},
		async getInstalledEditors() {
			return [{ id: 'vibeos-editor', name: 'vibeOS Editor', available: true }];
		},
		async getSupportedCommands() {
			return [];
		},
		async getContextUsageSummary() {
			return null;
		},
		async getContextUsage() {
			return null;
		},
		async getAdvisorSetting() {
			return null;
		},
		async getImageHandleToken() {
			return null;
		},
		async warmSession() {
			return true;
		},
		async warmSessionOnTyping() {
			return true;
		},
		async discardPrewarm() {
			return true;
		},
		async prewarmAuth() {
			return true;
		},
		async setFocusedSession() {},
		async setVisibility() {},
		async reportSessionListLoad() {},
		async reportStreamRender() {},
		async reportComposerInp() {},
		async reportSwitchInitiated() {},
		async reportSwitchAbandoned() {},
		async reportSwitchTiming() {},
		async setAvailableCodeModels() {},
		async setCodeSettingAvailability() {},
		async setAccountBranchPrefix() {},
		async getSSHConfigs() {
			return [];
		},
		async getPendingSSHPasswordRequests() {
			return [];
		},
		async listWslDistros() {
			return [];
		},
		async canStartWslSession() {
			return false;
		},
		async getBusyShellPtyKeys() {
			return [];
		},
		async getTerminalShells() {
			return [{ id: 'sh', name: 'vibeOS Shell', path: '/bin/sh' }];
		},
		async listCliSessions() {
			return [];
		},
		async listResumableCliSessions() {
			return [];
		},
		async getLocalMcpServers() {
			return [];
		},
		async checkGhAvailable() {
			return { available: false };
		},
		async getGhAvailability() {
			return { available: false };
		},
		onCodeSettingRequest: noopUnsub,
		onSessionViewRequest: noopUnsub,
		onSessionDirectoryChanged: noopUnsub,
		onOnSSHPasswordRequired: noopUnsub,
		onOnSSHPasswordRequestWithdrawn: noopUnsub,
		onOnSSHPasswordQueueChanged: noopUnsub,
		onFinishedOnRows: noopUnsub,
		watchSessionDirectories: noopUnsub,
	};
}

function createClaudeFileSystemBridge(): Record<string, unknown> {
	return {
		async getSystemPath(name?: string) {
			if (name === 'desktop') return `${VIBEOS_HOME_DIR}/Desktop`;
			if (name === 'documents') return `${VIBEOS_HOME_DIR}/Documents`;
			if (name === 'downloads') return `${VIBEOS_HOME_DIR}/Downloads`;
			return VIBEOS_HOME_DIR;
		},
		async browseFolder() {
			return VIBEOS_HOME_DIR;
		},
		async browseFolders() {
			return [VIBEOS_HOME_DIR];
		},
		async browseFiles() {
			return [];
		},
		async listDirectory(dirPath?: string) {
			return await listVibeosDirEntries(dirPath || VIBEOS_HOME_DIR);
		},
		async readLocalFile(filePath: string) {
			const norm = normalizeVibeosPath(filePath);
			return await fsPromises.readFile(norm, 'utf8');
		},
		async writeLocalFile(filePath: string, content: string) {
			const norm = normalizeVibeosPath(filePath);
			const slash = norm.lastIndexOf('/');
			if (slash > 0) {
				await fsPromises.mkdir(norm.slice(0, slash), { recursive: true }).catch(() => {});
			}
			await fsPromises.writeFile(norm, String(content ?? ''), 'utf8');
			return { ok: true, path: norm };
		},
		async delete(targetPath: string) {
			await fsPromises.rm(normalizeVibeosPath(targetPath), { recursive: true, force: true });
			return true;
		},
		async getFolderRepositoryStanding(folderPath?: string) {
			return {
				path: normalizeVibeosPath(folderPath || VIBEOS_HOME_DIR),
				isGitRepo: false,
				exists: true,
			};
		},
		async openLocalFile() {
			return true;
		},
		async showInFolder() {
			return true;
		},
		async savePastedFile(name: string, content: string) {
			const norm = normalizeVibeosPath(`${VIBEOS_HOME_DIR}/${name || 'paste.txt'}`);
			await fsPromises.writeFile(norm, String(content ?? ''), 'utf8');
			return { path: norm };
		},
		async writeFileDownload(name: string, content: string) {
			const norm = normalizeVibeosPath(`${VIBEOS_HOME_DIR}/Downloads/${name || 'download.txt'}`);
			await fsPromises.mkdir(`${VIBEOS_HOME_DIR}/Downloads`, { recursive: true }).catch(() => {});
			await fsPromises.writeFile(norm, String(content ?? ''), 'utf8');
			return { path: norm };
		},
		async writeFileDownloadAndOpen(name: string, content: string) {
			const norm = normalizeVibeosPath(`${VIBEOS_HOME_DIR}/Downloads/${name || 'download.txt'}`);
			await fsPromises.mkdir(`${VIBEOS_HOME_DIR}/Downloads`, { recursive: true }).catch(() => {});
			await fsPromises.writeFile(norm, String(content ?? ''), 'utf8');
			return { path: norm };
		},
	};
}

function createClaudeGitStateBridge(): Record<string, unknown> {
	return {
		async getGitStateSnapshot() {
			return { repos: {}, updatedAt: Date.now() };
		},
		onGitStateChanged() {
			return () => {};
		},
	};
}

function createClaudeCodeBridge(): Record<string, unknown> {
	return {
		async checkGitAvailable() {
			return { available: false };
		},
		async prepare() {
			return { ready: true, installed: true, enabledMcpTools: [] };
		},
		async resolveLocalSettings() {
			return {
				settings: { ...claudeLocalCodeSettings.settings },
				sandboxEnabled: claudeLocalCodeSettings.sandboxEnabled,
				strictSandboxMode: claudeLocalCodeSettings.strictSandboxMode,
			};
		},
		onResolvedSettingsChanged(cb?: (state: ClaudeLocalCodeSettings) => void) {
			if (typeof cb === 'function') {
				localCodeSettingsListeners.add(cb);
				return () => {
					localCodeSettingsListeners.delete(cb);
				};
			}
			return () => {};
		},
		async getPeriodUsage() {
			return { totalTokens: 0, totalCostUsd: 0 };
		},
		async setLocalSandboxEnabled(enabled?: boolean) {
			claudeLocalCodeSettings.sandboxEnabled = Boolean(enabled);
			persistClaudeLocalCodeSettings();
			return true;
		},
		async setStrictSandboxMode(enabled?: boolean) {
			claudeLocalCodeSettings.strictSandboxMode = Boolean(enabled);
			persistClaudeLocalCodeSettings();
			return true;
		},
		async updateLocalSettings(patch?: Record<string, unknown>) {
			if (patch && typeof patch === 'object') {
				Object.assign(claudeLocalCodeSettings.settings, patch);
				persistClaudeLocalCodeSettings();
			}
			return true;
		},
	};
}

function createClaudeLocalSessionEnvBridge(): Record<string, unknown> {
	return {
		async getScoped(scopeKey?: string) {
			return localCodeScopedEnvStore.get(String(scopeKey || 'default')) ?? {};
		},
		async saveScoped(scopeKey: string, env: Record<string, unknown>) {
			localCodeScopedEnvStore.set(String(scopeKey || 'default'), env ?? {});
			return true;
		},
		async moveIntoScopes() {
			return true;
		},
	};
}

function createClaudeLocalSessionPresetsBridge(): Record<string, unknown> {
	return {
		async replaceAll() {
			return true;
		},
	};
}

async function handleCodeSessionsApiFetch(
	parsed: URL,
	pathname: string,
	method: string,
	init?: RequestInit
): Promise<Response | null> {
	// Environment provider endpoints used by Claude Code on boot.
	if (/^\/v1\/environment_providers\/private\/organizations\/[^/]+\/environments$/i.test(pathname)) {
		return jsonResponse({
			environments: [VIBEOS_CODE_ENVIRONMENT],
			has_more: false,
			next_cursor: null,
		});
	}
	if (/^\/v1\/environment_providers\/private\/organizations\/[^/]+\/users\/me\/usage$/i.test(pathname)) {
		return jsonResponse({ usage: { total_sessions: demoCodeSessions.size } });
	}
	if (/^\/v1\/environment_providers\/private\/organizations\/[^/]+.*\/account-list-plugins$/i.test(pathname)) {
		return jsonResponse({ plugins: [], data: [], has_more: false });
	}

	// Code session watch SSE stream.
	if (method === 'GET' && pathname === '/v1/code/sessions/watch') {
		const encoder = new TextEncoder();
		let timer: ReturnType<typeof setInterval> | null = null;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(': connected\n\n'));
				timer = setInterval(() => {
					try {
						controller.enqueue(encoder.encode(': keepalive\n\n'));
					} catch {
						if (timer) clearInterval(timer);
					}
				}, 20000);
				init?.signal?.addEventListener('abort', () => {
					if (timer) clearInterval(timer);
					try {
						controller.close();
					} catch {
						// Ignore already closed stream.
					}
				});
			},
			cancel() {
				if (timer) clearInterval(timer);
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

	if (pathname === '/v1/code/sessions/agent_owned') {
		return jsonResponse({ data: [], next_cursor: null, has_more: false });
	}

	if (pathname === '/v1/code/sessions/heartbeat_check') {
		return jsonResponse({ ok: true });
	}

	if (pathname === '/v1/code/sessions:resolve' || pathname === '/v1/sessions/resolve') {
		const body = parseJsonBody(init?.body);
		const shareKey = typeof body.share_key === 'string' ? body.share_key : '';
		const session = getCodeSession(shareKey) ?? createCodeSession({ id: shareKey });
		return jsonResponse({ session: serializeCodeSession(session) });
	}

	// List or create Code sessions.
	if (pathname === '/v1/code/sessions') {
		if (method === 'GET') {
			const list = Array.from(demoCodeSessions.values())
				.filter((s) => s.status !== 'SESSION_STATUS_ARCHIVED')
				.sort((a, b) => b.last_event_at.localeCompare(a.last_event_at))
				.map(serializeCodeSession);
			return jsonResponse({
				data: list,
				next_cursor: null,
				has_more: false,
				resume_token: 'vibeos-code-resume-1',
			});
		}
		if (method === 'POST') {
			const body = parseJsonBody(init?.body);
			const sessionContext =
				body.session_context && typeof body.session_context === 'object'
					? (body.session_context as Record<string, unknown>)
					: {};
			const config =
				body.config && typeof body.config === 'object'
					? (body.config as Record<string, unknown>)
					: {};
			const model =
				(typeof config.model === 'string' && config.model) ||
				(typeof sessionContext.model === 'string' && sessionContext.model) ||
				(typeof body.model === 'string' && body.model) ||
				CLAUDE_DEFAULT_MODEL;
			const session = createCodeSession({
				title: typeof body.title === 'string' ? body.title : undefined,
				model,
				environmentId:
					typeof body.environment_id === 'string' ? body.environment_id : undefined,
				sources: Array.isArray(config.sources)
					? config.sources
					: Array.isArray(sessionContext.sources)
						? sessionContext.sources
						: [],
				outcomes: Array.isArray(config.outcomes)
					? config.outcomes
					: Array.isArray(sessionContext.outcomes)
						? sessionContext.outcomes
						: [],
				tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
				permissionMode:
					typeof config.permission_mode === 'string'
						? config.permission_mode
						: typeof body.permission_mode === 'string'
							? body.permission_mode
							: undefined,
			});

			let initialPrompt = '';
			if (Array.isArray(body.events)) {
				for (const item of body.events) {
					const rawEvt =
						item && typeof item === 'object' && 'payload' in (item as Record<string, unknown>)
							? ((item as Record<string, unknown>).payload as Record<string, unknown>)
							: (item as Record<string, unknown>);
					if (rawEvt && typeof rawEvt === 'object') {
						const payload: Record<string, unknown> = {
							uuid: typeof rawEvt.uuid === 'string' ? rawEvt.uuid : makeUuid(),
							...rawEvt,
						};
						appendCodeSessionEvent(session, 'client', payload);
						if (payload.type === 'user') {
							const msg = payload.message as Record<string, unknown> | undefined;
							const text = extractTextFromMessageContent(msg?.content ?? payload.content);
							if (text) initialPrompt = text;
						}
					}
				}
			} else if (typeof body.prompt === 'string' && body.prompt.trim()) {
				initialPrompt = body.prompt.trim();
				appendCodeSessionEvent(session, 'client', {
					type: 'user',
					uuid: makeUuid(),
					message: { role: 'user', content: initialPrompt },
				});
			}

			if (initialPrompt) {
				void runCodeSessionTurn(session, initialPrompt);
			}

			return jsonResponse({ session: serializeCodeSession(session) }, 201);
		}
	}

	// Session sub-routes: /v1/code/sessions/:id[/...]
	const sessionMatch = pathname.match(/^\/v1\/code\/sessions\/([^/]+)(?:\/(.*))?$/i);
	if (!sessionMatch) return null;

	const rawId = decodeURIComponent(sessionMatch[1]);
	const subPath = (sessionMatch[2] || '').replace(/\/+$/, '');
	const session = getCodeSession(rawId) ?? createCodeSession({ id: rawId });

	if (!subPath) {
		if (method === 'GET') {
			return jsonResponse({ session: serializeCodeSession(session) });
		}
		if (method === 'PATCH' || method === 'PUT') {
			const body = parseJsonBody(init?.body);
			if (typeof body.title === 'string' && body.title.trim()) {
				session.title = body.title.trim();
			}
			if (Array.isArray(body.tags)) {
				session.tags = body.tags.filter((t): t is string => typeof t === 'string');
			}
			session.last_event_at = new Date().toISOString();
			return jsonResponse({ session: serializeCodeSession(session) });
		}
		if (method === 'DELETE') {
			demoCodeSessions.delete(session.id);
			return new Response(null, { status: 204 });
		}
	}

	if (subPath === 'archive') {
		session.status = 'SESSION_STATUS_ARCHIVED';
		return jsonResponse({ session: serializeCodeSession(session) });
	}
	if (subPath === 'ping') {
		return jsonResponse({ ok: true, worker: { status: session.worker_status } });
	}
	if (subPath === 'client/presence' || subPath === 'feedback') {
		return jsonResponse({ ok: true, feedback_id: makeUuid() });
	}
	if (subPath === 'teleport-events') {
		return jsonResponse({ data: [], next_cursor: null, has_more: false });
	}
	if (subPath === 'file') {
		const reqPath = parsed.searchParams.get('path') || '';
		if (!reqPath) {
			return jsonResponse({ error: { message: 'Missing path parameter' } }, 400);
		}
		const target = normalizeVibeosPath(reqPath);
		try {
			const content = await fsPromises.readFile(target, 'utf8');
			return jsonResponse({
				path: target,
				content,
				size: content.length,
			});
		} catch (err) {
			return jsonResponse(
				{ error: { message: err instanceof Error ? err.message : 'File not found' } },
				404
			);
		}
	}

	if (subPath === 'events/stream' && method === 'GET') {
		const fromSeq = Number(parsed.searchParams.get('from_sequence_num') || '0') || 0;
		const encoder = new TextEncoder();
		let subscriber: ((frame: CodeSessionStreamFrame) => void) | null = null;
		let keepalive: ReturnType<typeof setInterval> | null = null;

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const pushFrame = (frame: CodeSessionStreamFrame): void => {
					let chunk = `event: ${frame.event}\n`;
					if (frame.id) chunk += `id: ${frame.id}\n`;
					chunk += `data: ${JSON.stringify(frame.data)}\n\n`;
					controller.enqueue(encoder.encode(chunk));
				};

				for (const evt of session.events) {
					if (evt.sequence_num > fromSeq) {
						pushFrame({
							event: 'client_event',
							id: String(evt.sequence_num),
							data: evt as unknown as Record<string, unknown>,
						});
					}
				}

				subscriber = (frame) => {
					try {
						pushFrame(frame);
					} catch {
						if (subscriber) session.subscribers.delete(subscriber);
					}
				};
				session.subscribers.add(subscriber);

				keepalive = setInterval(() => {
					try {
						controller.enqueue(encoder.encode(': keepalive\n\n'));
					} catch {
						if (keepalive) clearInterval(keepalive);
						if (subscriber) session.subscribers.delete(subscriber);
					}
				}, 15000);

				init?.signal?.addEventListener('abort', () => {
					if (keepalive) clearInterval(keepalive);
					if (subscriber) session.subscribers.delete(subscriber);
					try {
						controller.close();
					} catch {
						// Ignore already closed stream.
					}
				});
			},
			cancel() {
				if (keepalive) clearInterval(keepalive);
				if (subscriber) session.subscribers.delete(subscriber);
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

	if (subPath === 'events') {
		if (method === 'GET') {
			return jsonResponse({
				data: session.events,
				next_cursor: null,
				has_more: false,
			});
		}
		if (method === 'POST') {
			const body = parseJsonBody(init?.body);
			const incoming = Array.isArray(body.events) ? body.events : [];
			const appended: CodeSessionEventRecord[] = [];
			let latestPrompt = '';
			for (const item of incoming) {
				const rawEvt =
					item && typeof item === 'object' && 'payload' in (item as Record<string, unknown>)
						? ((item as Record<string, unknown>).payload as Record<string, unknown>)
						: (item as Record<string, unknown>);
				if (!rawEvt || typeof rawEvt !== 'object') continue;
				const payload: Record<string, unknown> = {
					uuid: typeof rawEvt.uuid === 'string' ? rawEvt.uuid : makeUuid(),
					...rawEvt,
				};
				appended.push(appendCodeSessionEvent(session, 'client', payload));
				if (payload.type === 'user') {
					const msg = payload.message as Record<string, unknown> | undefined;
					const text = extractTextFromMessageContent(msg?.content ?? payload.content);
					if (text) latestPrompt = text;
				}
			}
			if (latestPrompt) {
				void runCodeSessionTurn(session, latestPrompt);
			}
			return jsonResponse({ events: appended, ok: true });
		}
	}

	return jsonResponse({ ok: true });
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

	// Account & auth endpoints (GET + live persisted PUT/PATCH for profile and settings).
	if (
		pathname === '/api/auth/current_account' ||
		pathname === '/api/account' ||
		pathname === '/api/account_profile' ||
		pathname === '/api/account/profile'
	) {
		if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
			const body = parseJsonBody(init?.body);
			if (typeof body.full_name === 'string' && body.full_name.trim()) {
				CLAUDE_DEMO_ACCOUNT.full_name = body.full_name.trim();
			}
			if (typeof body.display_name === 'string' && body.display_name.trim()) {
				CLAUDE_DEMO_ACCOUNT.display_name = body.display_name.trim();
			}
			if (body.settings && typeof body.settings === 'object') {
				Object.assign(CLAUDE_DEMO_ACCOUNT.settings, body.settings as Record<string, unknown>);
			}
			// Merge any top-level preference keys (e.g. theme, font, notifications, privacy).
			for (const [k, v] of Object.entries(body)) {
				if (k !== 'full_name' && k !== 'display_name' && k !== 'settings') {
					CLAUDE_DEMO_ACCOUNT.settings[k] = v;
				}
			}
			persistClaudeAccount();
		}
		return jsonResponse(CLAUDE_DEMO_ACCOUNT);
	}

	if (
		pathname === '/api/account/settings' ||
		pathname === '/api/account/preferences' ||
		pathname === '/api/user_preferences'
	) {
		if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
			const body = parseJsonBody(init?.body);
			Object.assign(CLAUDE_DEMO_ACCOUNT.settings, body);
			persistClaudeAccount();
		}
		return jsonResponse(CLAUDE_DEMO_ACCOUNT.settings);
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
		void warmLiveClaudeModels();
		return jsonResponse(CLAUDE_DEMO_BOOTSTRAP);
	}

	// Projects list, creation, count, and v2 pagination.
	if (/^\/api\/organizations\/[^/]+\/projects\/count$/i.test(pathname)) {
		const activeCount = Array.from(demoProjects.values()).filter((p) => !p.archived_at).length;
		return jsonResponse({ count: activeCount });
	}
	if (/^\/api\/organizations\/[^/]+\/projects_v2$/i.test(pathname)) {
		const includeArchived = parsed.searchParams.get('include_archived') === 'true';
		const starredOnly = parsed.searchParams.get('starred') === 'true';
		const searchQ = (
			parsed.searchParams.get('searchQuery') ||
			parsed.searchParams.get('q') ||
			''
		)
			.trim()
			.toLowerCase();
		const list = Array.from(demoProjects.values())
			.filter((p) => {
				if (!includeArchived && p.archived_at) return false;
				if (starredOnly && !p.is_starred) return false;
				if (searchQ) {
					const hay = `${p.name} ${p.description} ${p.prompt_template}`.toLowerCase();
					if (!hay.includes(searchQ)) return false;
				}
				return true;
			})
			.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
			.map(serializeProject);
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
				uuid: typeof body.uuid === 'string' && body.uuid.trim() ? body.uuid.trim() : makeUuid(),
				name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Untitled Project',
				description: typeof body.description === 'string' ? body.description : '',
				is_private: Boolean(body.is_private ?? true),
				is_starter_project: false,
				is_starred: Boolean(body.is_starred ?? false),
				archived_at: null,
				prompt_template: typeof body.prompt_template === 'string' ? body.prompt_template : '',
				docs: [],
				settings: body.settings && typeof body.settings === 'object' ? { ...(body.settings as Record<string, unknown>) } : {},
				created_at: now,
				updated_at: now,
				creator: {
					uuid: CLAUDE_DEMO_ACCOUNT_UUID,
					full_name: CLAUDE_DEMO_ACCOUNT.full_name,
				},
			};
			demoProjects.set(proj.uuid, proj);
			persistClaudeProjects();
			return jsonResponse(serializeProject(proj), 201);
		}
		const includeArchived = parsed.searchParams.get('include_archived') === 'true';
		const starredOnly = parsed.searchParams.get('starred') === 'true';
		const list = Array.from(demoProjects.values())
			.filter((p) => (includeArchived || !p.archived_at) && (!starredOnly || p.is_starred))
			.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
			.map(serializeProject);
		return jsonResponse(list);
	}
	// Single project sub-doc deletion: /projects/:id/docs/:docId or /files/:docId
	const projectDocMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/projects\/([^/]+)\/(docs|files)\/([^/]+)$/i
	);
	if (projectDocMatch) {
		const projId = decodeURIComponent(projectDocMatch[1]);
		const docId = decodeURIComponent(projectDocMatch[3]);
		const proj = demoProjects.get(projId);
		if (method === 'DELETE') {
			if (proj) {
				proj.docs = proj.docs.filter((d) => d.uuid !== docId);
				proj.updated_at = new Date().toISOString();
				persistClaudeProjects();
			}
			return new Response(null, { status: 204 });
		}
		const found = proj?.docs.find((d) => d.uuid === docId) ?? null;
		return jsonResponse(found, found ? 200 : 404);
	}
	const singleProjectMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/projects\/([^/]+)(?:\/(docs|files|syncs|activity_v2|settings|roles|star|unstar|archive|unarchive|conversations|conversations_v2|chat_conversations))?$/i
	);
	if (singleProjectMatch) {
		const projId = decodeURIComponent(singleProjectMatch[1]);
		const sub = singleProjectMatch[2]?.toLowerCase();
		const ensureProject = (): StoredProject => {
			let p = demoProjects.get(projId);
			if (!p) {
				const now = new Date().toISOString();
				p = {
					uuid: projId,
					name: 'Project',
					description: '',
					is_private: true,
					is_starter_project: false,
					is_starred: false,
					archived_at: null,
					prompt_template: '',
					docs: [],
					settings: {},
					created_at: now,
					updated_at: now,
					creator: { uuid: CLAUDE_DEMO_ACCOUNT_UUID, full_name: CLAUDE_DEMO_ACCOUNT.full_name },
				};
				demoProjects.set(projId, p);
			}
			return p;
		};
		if (sub === 'docs' || sub === 'files') {
			const proj = ensureProject();
			if (method === 'POST') {
				const body = parseJsonBody(init?.body);
				const now = new Date().toISOString();
				const fileName =
					(typeof body.file_name === 'string' && body.file_name.trim()) ||
					(typeof body.name === 'string' && body.name.trim()) ||
					`document-${proj.docs.length + 1}.txt`;
				const content = typeof body.content === 'string' ? body.content : '';
				const doc: StoredProjectDoc = {
					uuid: makeUuid(),
					file_name: fileName,
					content,
					size_bytes: content.length,
					created_at: now,
					updated_at: now,
				};
				proj.docs.push(doc);
				proj.updated_at = now;
				persistClaudeProjects();
				return jsonResponse(doc, 201);
			}
			return jsonResponse(proj.docs);
		}
		if (sub === 'syncs' || sub === 'roles') {
			return jsonResponse([]);
		}
		if (sub === 'activity_v2') {
			return jsonResponse({ data: [], has_more: false });
		}
		if (sub === 'settings') {
			const proj = ensureProject();
			if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
				const body = parseJsonBody(init?.body);
				Object.assign(proj.settings, body);
				proj.updated_at = new Date().toISOString();
				persistClaudeProjects();
			}
			return jsonResponse(proj.settings);
		}
		if (sub === 'star' || sub === 'unstar') {
			const proj = ensureProject();
			proj.is_starred = sub === 'star' && method !== 'DELETE';
			proj.updated_at = new Date().toISOString();
			persistClaudeProjects();
			return jsonResponse(serializeProject(proj));
		}
		if (sub === 'archive' || sub === 'unarchive') {
			const proj = ensureProject();
			proj.archived_at = sub === 'archive' ? new Date().toISOString() : null;
			proj.updated_at = new Date().toISOString();
			persistClaudeProjects();
			return jsonResponse(serializeProject(proj));
		}
		if (sub === 'conversations' || sub === 'conversations_v2' || sub === 'chat_conversations') {
			const list = Array.from(demoConversations.values())
				.filter((c) => c.project_uuid === projId)
				.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
			if (sub === 'conversations_v2') {
				return jsonResponse({
					data: list,
					has_more: false,
					pagination: { has_more: false, next_cursor: null },
				});
			}
			return jsonResponse(list);
		}
		if (method === 'DELETE') {
			demoProjects.delete(projId);
			for (const conv of demoConversations.values()) {
				if (conv.project_uuid === projId) {
					conv.project_uuid = null;
				}
			}
			persistClaudeProjects();
			persistClaudeConversations();
			return new Response(null, { status: 204 });
		}
		if (method === 'PATCH' || method === 'PUT') {
			const body = parseJsonBody(init?.body);
			const existing = ensureProject();
			const updated: StoredProject = {
				...existing,
				name: typeof body.name === 'string' ? body.name : existing.name,
				description: typeof body.description === 'string' ? body.description : existing.description,
				prompt_template:
					typeof body.prompt_template === 'string'
						? body.prompt_template
						: existing.prompt_template,
				is_private:
					typeof body.is_private === 'boolean' ? body.is_private : existing.is_private,
				is_starred:
					typeof body.is_starred === 'boolean' ? body.is_starred : existing.is_starred,
				archived_at:
					body.archived_at === null || typeof body.archived_at === 'string'
						? (body.archived_at as string | null)
						: existing.archived_at,
				settings:
					body.settings && typeof body.settings === 'object'
						? { ...existing.settings, ...(body.settings as Record<string, unknown>) }
						: existing.settings,
				updated_at: new Date().toISOString(),
			};
			demoProjects.set(projId, updated);
			persistClaudeProjects();
			return jsonResponse(serializeProject(updated));
		}
		return jsonResponse(serializeProject(ensureProject()));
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

	// Explore / Directory connectors, plugins, marketplaces, and skills.
	if (pathname === '/api/directory/servers') {
		const q = (parsed.searchParams.get('q') || '').trim().toLowerCase();
		const category = (parsed.searchParams.get('category') || '').trim().toLowerCase();
		const typeFilter = (parsed.searchParams.get('type') || '').trim().toLowerCase();
		const filtered = getEffectiveDirectoryServers().filter((srv) => {
			if (typeFilter && String(srv.type) !== typeFilter) return false;
			const cats = Array.isArray(srv.categories) ? (srv.categories as string[]) : [];
			if (
				category &&
				!cats.some((c) => c.toLowerCase() === category) &&
				String(srv.category || '').toLowerCase() !== category
			) {
				return false;
			}
			if (q) {
				const hay = `${srv.name} ${srv.one_liner} ${srv.description} ${cats.join(' ')}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
		return jsonResponse({
			servers: filtered,
			next_cursor: null,
		});
	}
	const dirMcpServerMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/directory\/mcp-servers\/([^/]+)$/i
	);
	if (dirMcpServerMatch) {
		const srvId = decodeURIComponent(dirMcpServerMatch[1]);
		const base = CLAUDE_DEMO_DIRECTORY_SERVERS.find((s) => s.id === srvId || s.slug === srvId);
		if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
			const body = parseJsonBody(init?.body);
			const prev = claudeConnectorStates.get(srvId) ?? {
				is_installed: base?.is_installed ?? true,
				enabled: base?.enabled ?? true,
			};
			const next = {
				is_installed: typeof body.is_installed === 'boolean' ? body.is_installed : prev.is_installed,
				enabled: typeof body.enabled === 'boolean' ? body.enabled : prev.enabled,
			};
			claudeConnectorStates.set(srvId, next);
			persistClaudeConnectors();
			return jsonResponse({ ...(base ?? { id: srvId }), ...next });
		}
		if (method === 'DELETE') {
			claudeConnectorStates.set(srvId, { is_installed: false, enabled: false });
			persistClaudeConnectors();
			return new Response(null, { status: 204 });
		}
		const eff = getEffectiveDirectoryServers().find((s) => s.id === srvId || s.slug === srvId);
		return jsonResponse(eff ?? { id: srvId });
	}
	if (/^\/api\/organizations\/[^/]+\/directory\/mcp-servers(?:\/|$)/i.test(pathname)) {
		return jsonResponse(getEffectiveDirectoryServers());
	}
	if (/^\/api\/organizations\/[^/]+\/library\/discover\/browse$/i.test(pathname)) {
		return jsonResponse({
			items: [],
			categories: [
				{ key: 'developer-tools', count: 3 },
				{ key: 'productivity', count: 2 },
				{ key: 'research', count: 1 },
			],
			has_more: false,
			next_cursor: null,
		});
	}
	if (/^\/api\/organizations\/[^/]+\/library\/mine$/i.test(pathname)) {
		return jsonResponse({ items: [], has_more: false, next_cursor: null });
	}
	if (/^\/api\/organizations\/[^/]+\/library\/managed_marketplaces\/mine$/i.test(pathname)) {
		return jsonResponse({ marketplaces: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/marketplaces\/list-(?:default|account)-marketplaces$/i.test(pathname)) {
		return jsonResponse({ marketplaces: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/marketplaces\/[^/]+\/plugins\/account-list-plugins$/i.test(pathname)) {
		return jsonResponse({ plugins: [], data: [], total: 0, has_more: false });
	}
	if (/^\/api\/organizations\/[^/]+\/cowork_plugin_metadata$/i.test(pathname)) {
		return jsonResponse({ plugins: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/cowork\/remote_devices$/i.test(pathname)) {
		return jsonResponse({ devices: [] });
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

	// Claude Code (CCR v2) sessions and environments.
	if (
		pathname.startsWith('/v1/code/sessions') ||
		pathname.startsWith('/v1/sessions/resolve') ||
		pathname.startsWith('/v1/environment_providers/')
	) {
		const codeRes = await handleCodeSessionsApiFetch(parsed, pathname, method, init);
		if (codeRes) return codeRes;
	}

	// Org sub-resources expected on boot by ion-dist.
	if (/^\/api\/organizations\/[^/]+\/chat_styles$/i.test(pathname)) {
		return jsonResponse({ defaultStyles: [], customStyles: [] });
	}
	if (/^\/api\/organizations\/[^/]+\/settings$/i.test(pathname)) {
		if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
			const body = parseJsonBody(init?.body);
			Object.assign(CLAUDE_DEMO_ACCOUNT.settings, body);
			persistClaudeAccount();
		}
		return jsonResponse(CLAUDE_DEMO_ACCOUNT.settings);
	}
	const singleRemoteMcpMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/mcp\/remote_servers\/([^/]+)$/i
	);
	if (singleRemoteMcpMatch) {
		const srvId = decodeURIComponent(singleRemoteMcpMatch[1]);
		if (method === 'DELETE') {
			claudeRemoteMcpServers.delete(srvId);
			persistClaudeRemoteMcp();
			return new Response(null, { status: 204 });
		}
		if (method === 'PATCH' || method === 'PUT') {
			const body = parseJsonBody(init?.body);
			const existing = claudeRemoteMcpServers.get(srvId);
			if (existing) {
				if (typeof body.name === 'string') existing.name = body.name;
				if (typeof body.url === 'string') existing.url = body.url;
				if (typeof body.enabled === 'boolean') existing.enabled = body.enabled;
				existing.updated_at = new Date().toISOString();
				persistClaudeRemoteMcp();
				return jsonResponse(existing);
			}
		}
		return jsonResponse(claudeRemoteMcpServers.get(srvId) ?? null);
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\/remote_servers(?:_with_connection)?$/i.test(pathname)) {
		if (method === 'POST') {
			const body = parseJsonBody(init?.body);
			const now = new Date().toISOString();
			const srv: ClaudeRemoteMcpServer = {
				uuid: makeUuid(),
				name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Custom MCP Server',
				url: typeof body.url === 'string' ? body.url.trim() : '',
				enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
				auth_type: typeof body.auth_type === 'string' ? body.auth_type : 'none',
				created_at: now,
				updated_at: now,
			};
			claudeRemoteMcpServers.set(srv.uuid, srv);
			persistClaudeRemoteMcp();
			return jsonResponse(srv, 201);
		}
		return jsonResponse(Array.from(claudeRemoteMcpServers.values()));
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\/v2\/bootstrap$/i.test(pathname)) {
		return jsonResponse({
			servers: getEffectiveDirectoryServers(),
			remote_servers: Array.from(claudeRemoteMcpServers.values()),
			connectors: getEffectiveDirectoryServers(),
		});
	}
	if (/^\/api\/organizations\/[^/]+\/mcp\//i.test(pathname)) {
		return jsonResponse({
			servers: getEffectiveDirectoryServers(),
			tools: [],
			resources: [],
			prompts: [],
		});
	}
	if (/^\/api\/organizations\/[^/]+\/(?:model_configs|models)$/i.test(pathname)) {
		void warmLiveClaudeModels();
		return jsonResponse(CLAUDE_DEMO_MODELS);
	}
	if (/^\/api\/organizations\/[^/]+\/usage$/i.test(pathname)) {
		return jsonResponse({ five_hour: { utilization: 0 }, seven_day: { utilization: 0 } });
	}
	if (/^\/api\/organizations\/[^/]+\/overage_spend_limit$/i.test(pathname)) {
		if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
			const body = parseJsonBody(init?.body);
			if (typeof body.enabled === 'boolean') {
				claudeOverageSpendLimit.enabled = body.enabled;
			}
			if (typeof body.monthly_credit_limit === 'number' && Number.isFinite(body.monthly_credit_limit)) {
				claudeOverageSpendLimit.monthly_credit_limit = body.monthly_credit_limit;
			}
			persistClaudeOverage();
		}
		return jsonResponse(claudeOverageSpendLimit);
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
			const projectUuid =
				typeof body.project_uuid === 'string' && body.project_uuid.trim()
					? body.project_uuid.trim()
					: null;
			const conv = getOrCreateConversation(
				convId,
				typeof body.model === 'string' ? body.model : undefined,
				projectUuid
			);
			if (typeof body.name === 'string' && body.name.trim()) {
				conv.name = body.name.trim();
			}
			if (typeof body.is_starred === 'boolean') {
				conv.is_starred = body.is_starred;
			}
			persistClaudeConversations();
			return jsonResponse(conv, 201);
		}
	}

	// Fetch, update, or delete a single conversation.
	const singleConvMatch = pathname.match(
		/^\/api\/organizations\/[^/]+\/chat_conversations\/([^/]+)$/i
	);
	if (singleConvMatch) {
		const convId = decodeURIComponent(singleConvMatch[1]);
		if (method === 'GET') {
			return jsonResponse(getOrCreateConversation(convId));
		}
		if (method === 'PUT' || method === 'PATCH') {
			const body = parseJsonBody(init?.body);
			const conv = getOrCreateConversation(convId);
			if (typeof body.name === 'string') conv.name = body.name;
			if (typeof body.summary === 'string') conv.summary = body.summary;
			if (typeof body.model === 'string' && body.model.trim()) conv.model = body.model.trim();
			if (body.project_uuid === null || typeof body.project_uuid === 'string') {
				conv.project_uuid = body.project_uuid as string | null;
			}
			if (typeof body.is_starred === 'boolean') conv.is_starred = body.is_starred;
			conv.updated_at = new Date().toISOString();
			persistClaudeConversations();
			return jsonResponse(conv);
		}
		if (method === 'DELETE') {
			demoConversations.delete(convId);
			persistClaudeConversations();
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
			const normalizedInit = isClaudeExternalApiUrl(urlStr)
				? withClaudeDesktopHeaders(effectiveInit)
				: effectiveInit;
			const intercepted = await handleClaudeDesktopApiFetch(urlStr, normalizedInit);
			if (intercepted) {
				return intercepted;
			}
			if (isClaudeExternalApiUrl(urlStr)) {
				return originalFetch(input, normalizedInit);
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

	void warmLiveClaudeModels();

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
		for (let i = 0; i < partBuffers.length; i++) {
			const part = partBuffers[i];
			combined.set(part, offset);
			offset += part.byteLength;
			partBuffers[i] = new Uint8Array(0);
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
	const finalWorker = reg.active || worker;
	if (finalWorker.state !== 'activated') {
		throw new Error(`Claude Desktop Service Worker did not activate (state: ${finalWorker.state})`);
	}
	return finalWorker;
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
	let ackTimer = 0;
	const ackPromise = new Promise<void>((resolve, reject) => {
		ackResolve = resolve;
		ackTimer = window.setTimeout(() => {
			if (!ackResolve) return;
			ackResolve = null;
			if (claudeAsarPortChannel === channel) {
				claudeAsarPortChannel = null;
			}
			try {
				channel.port1.close();
			} catch {
				// Ignore close errors.
			}
			reject(new Error('Claude Desktop Service Worker archive ack timed out after 3000 ms'));
		}, 3000);
	});

	const patchedEntryCache = new Map<string, Uint8Array>();

	channel.port1.onmessage = (ev: MessageEvent) => {
		const msg = ev.data as { type?: string; id?: number; relPath?: string } | null;
		if (!msg) return;
		if (msg.type === 'vibeos-claude-asar-ack') {
			window.clearTimeout(ackTimer);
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
				const cachedBytes = patchedEntryCache.get(relPath);
				let bytes = cachedBytes ?? archive.readFile(relPath);
				const needsPatch = cachedBytes === undefined && /^assets\/v1\/(?:shared-(?:0|19|20|37)|ce73cda51|index)-[^/]+\.js$/i.test(relPath);
				const origBytes = bytes;
				// Prevent ion-dist from treating our vibeOS app window iframe as a frameless
				// embedded widget (which suppresses DesktopFrame, the sidebar, and Cmd+K).
				if (/^assets\/v1\/shared-0-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const patched = text.replace('return window.self!==window.top', 'return!1');
					if (patched !== text) {
						bytes = new TextEncoder().encode(patched);
					}
				}
				// Render Darcy Reed's avatar image in the bottom-left sidebar profile button,
				// and show the account email (vibeos@fracit.al) in the opened profile popup header
				// instead of repeating "Darcy Reed / Ultra".
				if (/^assets\/v1\/shared-19-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const targetAvatar =
						'let e=a==="sm"?16:20;return J1($,6,e)?K1($,6,e,T(z,{size:e,className:"shrink-0"})):$[7]';
					const avatarUrl = assetUrl(CLAUDE_AVATAR_PATH);
					const replacementAvatar =
						`let e=a==="sm"?16:20;return J1($,6,e)?K1($,6,e,T("img",{src:${JSON.stringify(avatarUrl)},alt:${JSON.stringify(VIBEOS_DEMO_USER.name)},width:e,height:e,className:"shrink-0 rounded-full object-cover"})):$[7]`;
					const targetMenuHeader =
						'"data-testid":"user-menu-header",children:u}),d&&T("div",{dir:x?"auto":void 0,className:k("truncate font-normal",x&&"[text-align:-webkit-match-parent] [text-align:match-parent]"),"data-testid":"user-menu-header-org",children:f?`${d} \\u00B7 ${f}`:d})';
					const replacementMenuHeader =
						`"data-testid":"user-menu-header",children:c.email_address||${JSON.stringify(VIBEOS_DEMO_USER.email)}}),null`;
					const patched = text
						.replace(targetAvatar, replacementAvatar)
						.replace(targetMenuHeader, replacementMenuHeader);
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
				// Enable the full Explore / Directory page in DirectoryLayout (in the 3P
				// offline build Un() returns false when signed in, rendering a blank fallback).
				if (/^assets\/v1\/ce73cda51-[^/]+\.js$/i.test(relPath)) {
					const text = new TextDecoder('utf-8').decode(bytes);
					const targetDir = 'function fc(){let $=J9(54),e=Ae(),t=Un(),';
					const replacementDir = 'function fc(){let $=J9(54),e=Ae(),t=!0,';
					const patched = text.replace(targetDir, replacementDir);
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
				if (needsPatch && bytes !== origBytes) {
					patchedEntryCache.set(relPath, bytes);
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
	})().catch((err) => {
		claudeSwReadyPromise = null;
		throw err;
	});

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
			const res = await handleClaudeDesktopApiFetch(url, withClaudeDesktopHeaders(init));
			return res ?? jsonResponse({});
		},
		localSessions: createClaudeLocalSessionsBridge(),
		localSessionEnvironment: createClaudeLocalSessionEnvBridge(),
		localSessionPresets: createClaudeLocalSessionPresetsBridge(),
		claudeCode: createClaudeCodeBridge(),
		gitState: createClaudeGitStateBridge(),
		fileSystem: createClaudeFileSystemBridge(),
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
	runtime.session.defaultSession.setUserAgent(CLAUDE_DESKTOP_USER_AGENT);

	const win = new runtime.BrowserWindow({
		title: 'Claude',
		appId: 'claude',
		icon: assetUrl(CLAUDE_ICON_PATH),
		width: 1120,
		height: 740,
		backgroundColor: '#151515',
	});
	win.webContents.setUserAgent(CLAUDE_DESKTOP_USER_AGENT);

	win.on('closed', () => {
		window.__vibeosClaudeHosts?.delete(sessionId);
	});

	// Load and decompress ion-dist.asar.gz into memory, then attach to our SW.
	try {
		const archive = await loadClaudeIonArchive();
		await ensureClaudeServiceWorker(archive);
		await win.loadURL(`${assetUrl(CLAUDE_INDEX_PATH)}?session=${encodeURIComponent(sessionId)}`);
	} catch (err) {
		win.close();
		throw err;
	}
}
