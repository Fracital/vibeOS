// Launches preinstalled AI Electron apps (Claude, Antigravity 2.0, OpenCode)
// through vibeOS's ASAR Electron runtime with a shared kernel FS and terminal bridge.
import { launchApplication, vibeosDesktopId } from '../dom/appRegistry';
import { stompFetch } from '../dom/browser';
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { openShellTerminal } from '../dom/terminal';
import { assetUrl, type DesktopAPI } from '../dom/types';
import { launchAsarApp } from './loader';
import {
	handlePuterApiFetch,
	installPuterFetchInterceptor,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterChatOptions,
	type VibeosDemoUser,
} from './puterAiBackend';
import { createElectronRuntime } from './runtime';

export interface VibeosFsEntry {
	name: string;
	path: string;
	isDirectory: boolean;
	isFile: boolean;
}

export interface VibeosHttpFetchInit {
	method?: string;
	headers?: Record<string, string>;
	body?: string;
}

export interface VibeosHttpFetchResponse {
	ok: boolean;
	status: number;
	statusText: string;
	text: string;
}

export interface VibeosExecResult {
	code: number;
	stdout: string;
	stderr: string;
}

export interface VibeosAiBridge {
	readonly homeDir: string;
	readonly demoUser: VibeosDemoUser;
	readdir(dirPath: string): Promise<VibeosFsEntry[]>;
	readFile(filePath: string): Promise<string>;
	writeFile(filePath: string, content: string): Promise<void>;
	mkdir(dirPath: string): Promise<void>;
	rm(targetPath: string, recursive?: boolean): Promise<void>;
	stat(targetPath: string): Promise<{ isFile: boolean; isDirectory: boolean; size: number; mtimeMs: number }>;
	httpFetch(url: string, init?: VibeosHttpFetchInit): Promise<VibeosHttpFetchResponse>;
	puterChat(
		messagesOrPrompt: string | ReadonlyArray<{ role: string; content: unknown }>,
		options?: PuterChatOptions
	): Promise<string>;
	execCommand(cmd: string, cwd?: string): Promise<VibeosExecResult>;
	openTerminal(cwd?: string): void;
	openBrowser(url: string): void;
	openWebWindow(title: string, url: string, icon?: string, appId?: string): Promise<void>;
	openApp(appId: string, args?: readonly string[]): Promise<boolean>;
}

declare global {
	interface Window {
		__vibeosAiBridge?: VibeosAiBridge;
	}
}

let activeApi: DesktopAPI | null = null;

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

function parentDir(filePath: string): string {
	const norm = normalizePath(filePath);
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '/' : norm.slice(0, idx);
}

function openTerminalAt(api: DesktopAPI, cwd?: string): void {
	const targetCwd = normalizePath(cwd || '/home/user');
	void launchApplication('xfce4-terminal.desktop', [targetCwd])
		.then((launched) => {
			if (!launched) {
				openShellTerminal(api, targetCwd);
			}
		})
		.catch(() => {
			openShellTerminal(api, targetCwd);
		});
}

function ensureAiBridge(api: DesktopAPI): void {
	activeApi = api;
	if (typeof window === 'undefined') return;
	installPuterFetchInterceptor(window);
	if (window.__vibeosAiBridge) return;

	window.__vibeosAiBridge = {
		homeDir: '/home/user',
		demoUser: VIBEOS_DEMO_USER,
		puterChat,
		async readdir(dirPath: string): Promise<VibeosFsEntry[]> {
			const norm = normalizePath(dirPath);
			const entries = await fsPromises.readdir(norm, { withFileTypes: true });
			const mapped = entries.map((entry) => ({
				name: entry.name,
				path: norm === '/' ? `/${entry.name}` : `${norm}/${entry.name}`,
				isDirectory: entry.isDirectory(),
				isFile: entry.isFile(),
			}));
			mapped.sort((a, b) => {
				if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
				return a.name.localeCompare(b.name);
			});
			return mapped;
		},
		async readFile(filePath: string): Promise<string> {
			return await fsPromises.readFile(normalizePath(filePath), 'utf8');
		},
		async writeFile(filePath: string, content: string): Promise<void> {
			const norm = normalizePath(filePath);
			const dir = parentDir(norm);
			if (dir !== '/') {
				await fsPromises.mkdir(dir, { recursive: true }).catch(() => undefined);
			}
			await fsPromises.writeFile(norm, content, 'utf8');
		},
		async mkdir(dirPath: string): Promise<void> {
			await fsPromises.mkdir(normalizePath(dirPath), { recursive: true });
		},
		async rm(targetPath: string, recursive = false): Promise<void> {
			await fsPromises.rm(normalizePath(targetPath), { recursive: Boolean(recursive), force: true });
		},
		async stat(targetPath: string): Promise<{ isFile: boolean; isDirectory: boolean; size: number; mtimeMs: number }> {
			const st = await fsPromises.stat(normalizePath(targetPath));
			return {
				isFile: st.isFile(),
				isDirectory: st.isDirectory(),
				size: st.size ?? 0,
				mtimeMs: st.mtimeMs ?? Date.now(),
			};
		},
		async httpFetch(url: string, init?: VibeosHttpFetchInit): Promise<VibeosHttpFetchResponse> {
			const method = init?.method ?? 'GET';
			const headers = init?.headers;
			const body = init?.body;
			const puterRes = await handlePuterApiFetch(url, { method, headers, body });
			if (puterRes) {
				const text = await puterRes.text();
				return {
					ok: puterRes.ok,
					status: puterRes.status,
					statusText: puterRes.statusText,
					text,
				};
			}
			const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(url);
			let res: Response;
			if (isLocal) {
				try {
					res = await fetch(url, { method, headers, body });
				} catch {
					res = await stompFetch(url, { method, headers, body });
				}
			} else {
				try {
					res = await stompFetch(url, { method, headers, body });
				} catch {
					res = await fetch(url, { method, headers, body });
				}
			}
			const text = await res.text();
			return {
				ok: res.ok,
				status: res.status,
				statusText: res.statusText,
				text,
			};
		},
		async execCommand(cmd: string, cwd?: string): Promise<VibeosExecResult> {
			const kernel = await getKernel();
			const res = await kernel.exec(cmd, { cwd: normalizePath(cwd || '/home/user') });
			return {
				code: res.exitCode,
				stdout: res.stdout,
				stderr: res.stderr,
			};
		},
		openTerminal(cwd?: string): void {
			if (activeApi) openTerminalAt(activeApi, cwd);
		},
		openBrowser(url: string): void {
			if (!activeApi) return;
			if (typeof activeApi.openBrowser === 'function') {
				activeApi.openBrowser(url);
			} else {
				activeApi.openWebApp(url, url);
			}
		},
		async openWebWindow(title: string, url: string, icon?: string, appId?: string): Promise<void> {
			if (!activeApi) return;
			const resolvedIcon = icon ? assetUrl(icon) : undefined;
			const runtime = createElectronRuntime(activeApi, {
				appId: appId || 'electron-web',
				name: title,
				icon: resolvedIcon,
			});
			const win = new runtime.BrowserWindow({
				title,
				appId: appId || 'electron-web',
				icon: resolvedIcon,
				width: 1120,
				height: 740,
				backgroundColor: '#1c1b18',
			});
			await win.loadURL(url);
		},
		async openApp(appId: string, args: readonly string[] = []): Promise<boolean> {
			return await launchApplication(vibeosDesktopId(appId), [...args]);
		},
	};
}

function buildDemoUserEnv(): Record<string, string> {
	return {
		VIBEOS_DEMO_USER_NAME: VIBEOS_DEMO_USER.name,
		VIBEOS_DEMO_USER_EMAIL: VIBEOS_DEMO_USER.email,
		VIBEOS_DEMO_PLAN: VIBEOS_DEMO_USER.plan,
		VIBEOS_DEMO_PLAN_LABEL: VIBEOS_DEMO_USER.planLabel,
		VIBEOS_DEMO_TIER: VIBEOS_DEMO_USER.tier,
	};
}

export async function launchClaude(api: DesktopAPI, args: readonly string[] = []): Promise<void> {
	ensureAiBridge(api);
	await launchAsarApp(api, assetUrl('/electron-apps/claude/asar-manifest.json'), {
		appId: 'claude',
		name: 'Claude',
		icon: assetUrl('/electron-apps/claude/icon.png'),
		fallbackUrl: 'https://claude.ai',
		width: 1080,
		height: 720,
		argv: ['claude', ...args],
		env: buildDemoUserEnv(),
	});
}

export async function launchAntigravity(api: DesktopAPI, args: readonly string[] = []): Promise<void> {
	ensureAiBridge(api);
	const hubUrl = new URL(
		assetUrl('/electron-apps/antigravity/hub/index.html'),
		typeof window !== 'undefined' ? window.location.href : 'http://localhost/'
	).href;
	await launchAsarApp(api, assetUrl('/electron-apps/antigravity/app.asar'), {
		appId: 'antigravity',
		name: 'Antigravity',
		icon: assetUrl('/electron-apps/antigravity/icon.png'),
		fallbackUrl: hubUrl,
		width: 1180,
		height: 760,
		argv: ['antigravity', ...args],
		env: {
			...buildDemoUserEnv(),
			// Point the real Antigravity Electron shell (dist/main.js) at the local
			// Antigravity Hub web app instead of spawning the native 242MB Go binary.
			DEV_URL: hubUrl,
			ANTIGRAVITY_USER_NAME: VIBEOS_DEMO_USER.name,
			ANTIGRAVITY_USER_EMAIL: VIBEOS_DEMO_USER.email,
			ANTIGRAVITY_PLAN: VIBEOS_DEMO_USER.plan,
		},
	});
}

export async function launchOpenCode(api: DesktopAPI, args: readonly string[] = []): Promise<void> {
	ensureAiBridge(api);
	await launchAsarApp(api, assetUrl('/electron-apps/opencode/app.asar'), {
		appId: 'opencode',
		name: 'OpenCode',
		icon: assetUrl('/electron-apps/opencode/icon.png'),
		width: 1080,
		height: 720,
		argv: ['opencode', ...args],
		env: buildDemoUserEnv(),
	});
}
