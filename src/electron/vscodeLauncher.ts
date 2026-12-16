// Launches the real unmodified upstream Visual Studio Code 1.149.0 Desktop
// (out/main.js -> out/mainImpl.js -> BrowserWindow -> preload.js -> workbench.html ->
// workbench.desktop.main.js) inside a vibeOS DesktopWindow, unpacking desktop.asar.gz
// into CacheStorage and bridging its filesystem, networking, and terminal hooks to vibeOS.
import { Terminal as XtermTerminal } from '@xterm/xterm';
import { SearchAddon as XtermSearchAddon } from '@xterm/addon-search';
import { launchApplication } from '../dom/appRegistry';
import * as fsPromises from '../dom/fsPromises';
import { getKernel, KERNEL_HOME, KERNEL_SHELL, type KernelProcess } from '../dom/kernel';
import { openShellTerminal } from '../dom/terminal';
import { TerminalPtyPort, registerTerminalPort } from '../dom/terminalPty';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { bootAsarArchive } from './loader';
import { registerPtyBackend, type IPty, type IPtySpawnOptions } from './nativeModuleShims';
import { createVscodePtyHostHandler } from './ptyHost';
import { registerUtilityProcessHandler } from './runtime';
import {
	formatPuterError,
	handlePuterApiFetch,
	installPuterFetchInterceptor,
	listPuterModels,
	PUTER_CURATED_MODELS,
	PUTER_DEFAULT_MODEL,
	puterChat,
	VIBEOS_DEMO_USER,
	type PuterModelInfo,
} from './puterAiBackend';
import { wispFetch } from './wispNet';

const VSCODE_DESKTOP_CACHE_NAME = 'vibeos-vscode-desktop-1.149.0';
const VSCODE_DESKTOP_BUNDLE_PATH = '/electron-apps/vscode/desktop.asar.gz';
const VSCODE_DESKTOP_SENTINEL_PATH = '/electron-apps/vscode/app/out/vs/workbench/workbench.desktop.main.js';
const VSCODE_CACHE_NAME = 'vibeos-vscode-1.149.0';
const VSCODE_APP_PREFIX = '/electron-apps/vscode/app/';
const VSCODE_BUNDLE_PATH = '/electron-apps/vscode/bundle.asar.gz';
const VSCODE_ICON_PATH = '/electron-apps/vscode/icon.png';
const VSCODE_SW_PATH = '/electron-apps/vscode/app/sw.js';
const VSCODE_INDEX_PATH = '/electron-apps/vscode/app/index.html';
const VSCODE_SENTINEL_PATH = `${VSCODE_APP_PREFIX}out/vs/workbench/workbench.web.main.internal.js`;
const VSCODE_MANIFEST_PATH = `${VSCODE_APP_PREFIX}extensions-manifest.json`;
const RPC_CHANNEL_NAME = 'vibeos-vscode-host';

// VS Code FileType enum values (matches vscode.FileType).
const VS_FILE_TYPE_UNKNOWN = 0;
const VS_FILE_TYPE_FILE = 1;
const VS_FILE_TYPE_DIRECTORY = 2;
const VS_FILE_TYPE_SYMLINK = 64;

export interface LaunchVSCodeOptions {
	folder?: string;
	file?: string;
	icon?: string;
}

interface VscodeHostBridge {
	folder: string;
	file?: string;
	fs: typeof fsPromises;
	openTerminal: (cwd?: string) => void;
	openExternal: (url: string) => void;
	wispFetch: (input: string, init?: RequestInit) => Promise<Response>;
	openFolder: (folder: string, reuse?: boolean) => void;
	minimize: () => void;
	toggleMaximize: () => boolean;
	isMaximized: () => boolean;
	close: () => void;
	focus: () => void;
	startDrag: (screenX: number, screenY: number) => void;
	onReady: () => void;
}

interface RpcRequestMessage {
	kind: 'vibeos-rpc-req';
	id: string;
	op: string;
	args?: Record<string, unknown>;
}

declare global {
	interface Window {
		__vibeosVscodeHosts?: Map<string, VscodeHostBridge>;
		__vibeosXterm?: {
			Terminal: typeof XtermTerminal;
			SearchAddon: typeof XtermSearchAddon;
		};
		__vibeosOnVscodeWorkbenchStartup?: (
			workbenchWin: Window,
			accessor: { get: (id: unknown) => unknown },
			serviceIds: {
				ILanguageModelsService: unknown;
				IChatAgentService: unknown;
				IContextKeyService: unknown;
				IChatEntitlementService?: unknown;
				IExtensionManagementService?: unknown;
				IExtensionManagementServerService?: unknown;
				IExtensionGalleryService?: unknown;
			}
		) => void;
	}
}

let unpackInFlight: Promise<void> | null = null;
let desktopArchiveCache: AsarArchive | null = null;
let desktopUnpackInFlight: Promise<AsarArchive> | null = null;
let ptyBackendRegistered = false;
let rpcChannel: BroadcastChannel | null = null;
let activeDesktopApi: DesktopAPI | null = null;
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
	if (lower.endsWith('.ttf')) return 'font/ttf';
	if (lower.endsWith('.woff2')) return 'font/woff2';
	if (lower.endsWith('.woff')) return 'font/woff';
	if (lower.endsWith('.mp3')) return 'audio/mpeg';
	if (lower.endsWith('.ogg')) return 'audio/ogg';
	if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.scm')) {
		return 'text/plain; charset=utf-8';
	}
	return 'application/octet-stream';
}

function openTerminalAt(api: DesktopAPI, cwd?: string): void {
	const targetCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : '/home/user';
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

function extractErrorCode(err: unknown): string {
	if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
		return (err as { code: string }).code;
	}
	const msg = err instanceof Error ? err.message : String(err);
	const match = /\b(ENOENT|EEXIST|EISDIR|ENOTDIR|EACCES|EPERM|EINVAL)\b/.exec(msg);
	return match ? match[1] : 'UNKNOWN';
}

function fileTypeFromStats(stats: fsPromises.Stats): number {
	let kind = VS_FILE_TYPE_UNKNOWN;
	if (stats.isFile()) kind = VS_FILE_TYPE_FILE;
	else if (stats.isDirectory()) kind = VS_FILE_TYPE_DIRECTORY;
	if (stats.isSymbolicLink()) kind |= VS_FILE_TYPE_SYMLINK;
	return kind;
}

function fileTypeFromDirent(entry: fsPromises.Dirent): number {
	let kind = VS_FILE_TYPE_UNKNOWN;
	if (entry.isFile()) kind = VS_FILE_TYPE_FILE;
	else if (entry.isDirectory()) kind = VS_FILE_TYPE_DIRECTORY;
	if (entry.isSymbolicLink()) kind |= VS_FILE_TYPE_SYMLINK;
	return kind;
}

async function handleRpcOperation(op: string, args: Record<string, unknown>): Promise<unknown> {
	switch (op) {
		case 'stat': {
			const target = String(args.path ?? '/');
			const st = await fsPromises.stat(target);
			return {
				type: fileTypeFromStats(st),
				ctime: Math.floor(st.ctimeMs || Date.now()),
				mtime: Math.floor(st.mtimeMs || Date.now()),
				size: st.size ?? 0,
			};
		}
		case 'readDirectory': {
			const target = String(args.path ?? '/');
			const entries = await fsPromises.readdir(target, { withFileTypes: true });
			return entries.map((entry): [string, number] => [entry.name, fileTypeFromDirent(entry)]);
		}
		case 'readFile': {
			const target = String(args.path ?? '/');
			return await fsPromises.readFile(target);
		}
		case 'writeFile': {
			const target = String(args.path ?? '/');
			const rawContent = args.content;
			const bytes =
				rawContent instanceof Uint8Array
					? rawContent
					: rawContent instanceof ArrayBuffer
						? new Uint8Array(rawContent)
						: new Uint8Array();
			const create = Boolean(args.create);
			const overwrite = Boolean(args.overwrite);

			let exists = false;
			try {
				await fsPromises.stat(target);
				exists = true;
			} catch {
				exists = false;
			}

			if (!exists && !create) {
				const err = new Error(`ENOENT: no such file, '${target}'`) as Error & { code: string };
				err.code = 'ENOENT';
				throw err;
			}
			if (exists && !overwrite) {
				const err = new Error(`EEXIST: file already exists, '${target}'`) as Error & { code: string };
				err.code = 'EEXIST';
				throw err;
			}

			await fsPromises.writeFile(target, bytes);
			return null;
		}
		case 'createDirectory': {
			const target = String(args.path ?? '/');
			await fsPromises.mkdir(target, { recursive: true });
			return null;
		}
		case 'delete': {
			const target = String(args.path ?? '/');
			const recursive = Boolean(args.recursive);
			await fsPromises.rm(target, { recursive, force: false });
			return null;
		}
		case 'rename': {
			const oldPath = String(args.oldPath ?? '');
			const newPath = String(args.newPath ?? '');
			const overwrite = Boolean(args.overwrite);

			let destExists = false;
			try {
				await fsPromises.stat(newPath);
				destExists = true;
			} catch {
				destExists = false;
			}
			if (destExists && !overwrite) {
				const err = new Error(`EEXIST: destination already exists, '${newPath}'`) as Error & { code: string };
				err.code = 'EEXIST';
				throw err;
			}
			if (destExists && overwrite) {
				await fsPromises.rm(newPath, { recursive: true, force: true });
			}
			await fsPromises.rename(oldPath, newPath);
			return null;
		}
		case 'openTerminal': {
			const cwd = typeof args.cwd === 'string' ? args.cwd : '/home/user';
			if (activeDesktopApi) {
				openTerminalAt(activeDesktopApi, cwd);
			}
			return null;
		}
		default:
			throw new Error(`Unsupported vibeOS VS Code RPC operation: ${op}`);
	}
}

function ensureRpcBridge(api: DesktopAPI): void {
	activeDesktopApi = api;
	if (rpcChannel) return;

	rpcChannel = new BroadcastChannel(RPC_CHANNEL_NAME);
	rpcChannel.onmessage = (event: MessageEvent<unknown>) => {
		const msg = event.data as Partial<RpcRequestMessage> | null;
		if (!msg || msg.kind !== 'vibeos-rpc-req' || typeof msg.id !== 'string' || typeof msg.op !== 'string') {
			return;
		}
		const reqId = msg.id;
		const op = msg.op;
		const args = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as Record<string, unknown>;

		void handleRpcOperation(op, args)
			.then((result) => {
				rpcChannel?.postMessage({
					kind: 'vibeos-rpc-res',
					id: reqId,
					ok: true,
					result,
				});
			})
			.catch((err: unknown) => {
				rpcChannel?.postMessage({
					kind: 'vibeos-rpc-res',
					id: reqId,
					ok: false,
					code: extractErrorCode(err),
					message: err instanceof Error ? err.message : String(err),
				});
			});
	};
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
	// If the dev server sent Content-Encoding: gzip, the browser already decompressed the ASAR.
	if (compressed.byteLength >= 2 && !(compressed[0] === 0x1f && compressed[1] === 0x8b)) {
		return compressed;
	}
	const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
	const buffer = await new Response(stream).arrayBuffer();
	return new Uint8Array(buffer);
}

async function fetchBundleBytes(url: string): Promise<Uint8Array> {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Failed to fetch VS Code bundle (${response.status} ${response.statusText})`);
	}
	return new Uint8Array(await response.arrayBuffer());
}

async function ensureAssetsCached(): Promise<void> {
	const cache = await caches.open(VSCODE_CACHE_NAME);
	const [hasWorkbench, hasManifest] = await Promise.all([
		cache.match(VSCODE_SENTINEL_PATH),
		cache.match(VSCODE_MANIFEST_PATH),
	]);
	if (hasWorkbench && hasManifest) {
		return;
	}

	if (!unpackInFlight) {
		unpackInFlight = (async () => {
			const compressed = await fetchBundleBytes(assetUrl(VSCODE_BUNDLE_PATH));
			const asarBytes = await gunzipBytes(compressed);
			const archive = parseAsar(asarBytes);
			const files = archive.listFiles();

			const batchSize = 32;
			for (let i = 0; i < files.length; i += batchSize) {
				const slice = files.slice(i, i + batchSize);
				await Promise.all(
					slice.map((relPath) => {
						const data = archive.readFile(relPath);
						// Copy out of the shared ASAR backing buffer so Response owns a compact slice.
						const copy = new Uint8Array(data.byteLength);
						copy.set(data);
						const headers = new Headers({
							'Content-Type': getMimeType(relPath),
							'Cross-Origin-Resource-Policy': 'same-origin',
							'Cross-Origin-Embedder-Policy': 'credentialless',
						});
						const response = new Response(copy, { status: 200, headers });
						return cache.put(`${VSCODE_APP_PREFIX}${relPath}`, response);
					})
				);
			}
		})().finally(() => {
			unpackInFlight = null;
		});
	}

	await unpackInFlight;
}

async function ensureDesktopArchiveAndCache(): Promise<AsarArchive> {
	if (desktopArchiveCache) {
		const cache = await caches.open(VSCODE_DESKTOP_CACHE_NAME);
		const hasWorkbench = await cache.match(VSCODE_DESKTOP_SENTINEL_PATH);
		if (hasWorkbench) {
			return desktopArchiveCache;
		}
	}

	if (!desktopUnpackInFlight) {
		desktopUnpackInFlight = (async () => {
			const compressed = await fetchBundleBytes(assetUrl(VSCODE_DESKTOP_BUNDLE_PATH));
			const asarBytes = await gunzipBytes(compressed);
			const archive = parseAsar(asarBytes);
			desktopArchiveCache = archive;

			const cache = await caches.open(VSCODE_DESKTOP_CACHE_NAME);
			const hasWorkbench = await cache.match(VSCODE_DESKTOP_SENTINEL_PATH);
			if (!hasWorkbench) {
				const files = archive.listFiles();
				const batchSize = 32;
				for (let i = 0; i < files.length; i += batchSize) {
					const slice = files.slice(i, i + batchSize);
					await Promise.all(
						slice.map((relPath) => {
							const data = archive.readFile(relPath);
							const copy = new Uint8Array(data.byteLength);
							copy.set(data);
							const headers = new Headers({
								'Content-Type': getMimeType(relPath),
								'Cross-Origin-Resource-Policy': 'same-origin',
								'Cross-Origin-Embedder-Policy': 'credentialless',
							});
							const response = new Response(copy, { status: 200, headers });
							return cache.put(`${VSCODE_APP_PREFIX}${relPath}`, response);
						})
					);
				}
			}
			return archive;
		})().finally(() => {
			desktopUnpackInFlight = null;
		});
	}

	return await desktopUnpackInFlight;
}

function ensurePtyBackend(api: DesktopAPI): void {
	activeDesktopApi = api;
	if (ptyBackendRegistered) return;
	ptyBackendRegistered = true;

	registerUtilityProcessHandler(createVscodePtyHostHandler());

	let nextPid = 5000;
	const encoder = new TextEncoder();
	registerPtyBackend((file: string, args: string[] | string, options: IPtySpawnOptions): IPty => {
		const fallbackPid = nextPid++;
		let cols = options.cols ?? 80;
		let rows = options.rows ?? 24;
		let closed = false;
		let proc: KernelProcess | null = null;
		let transport: TerminalPtyPort | null = null;
		let releaseTransport: (() => void) | null = null;
		const pendingInput: Uint8Array[] = [];
		const dataListeners = new Set<(data: string) => void>();
		const exitListeners = new Set<(ev: { exitCode: number; signal?: number }) => void>();

		const emitData = (chunk: string): void => {
			if (!chunk || closed) return;
			for (const fn of [...dataListeners]) fn(chunk);
		};
		const emitExit = (exitCode: number): void => {
			if (closed) return;
			closed = true;
			releaseTransport?.();
			releaseTransport = null;
			transport = null;
			proc = null;
			for (const fn of [...exitListeners]) fn({ exitCode, signal: 0 });
		};

		const cwd = typeof options.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : KERNEL_HOME;
		const shellArgs = Array.isArray(args) ? args.map(String) : typeof args === 'string' && args ? ['-c', args] : [];

		void getKernel()
			.then(async (kernel) => {
				if (closed) return;
				const spawned = await kernel.spawn(KERNEL_SHELL, shellArgs, {
					cwd,
					pty: { cols, rows },
				});
				if (closed) {
					spawned.kill();
					return;
				}
				proc = spawned;
				const master = spawned.master;
				const decoder = new TextDecoder();
				if (master) {
					transport = new TerminalPtyPort(
						{
							write: (bytes) => master.masterWrite(bytes),
							resize: (size) => master.resize(size.columns, size.rows),
							output: (bytes) => emitData(decoder.decode(bytes, { stream: true })),
							error: (error) => emitData(`\r\n[Terminal transport error: ${String(error)}]\r\n`),
						},
						{ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 }
					);
					releaseTransport = registerTerminalPort(spawned.pid, transport);
					master.onMasterData((bytes) => emitData(decoder.decode(bytes, { stream: true })));
					for (const chunk of pendingInput.splice(0, pendingInput.length)) {
						transport.write(chunk);
					}
				}
				void spawned.exit.then(
					(code) => emitExit(typeof code === 'number' ? code : 0),
					() => emitExit(1)
				);
			})
			.catch(() => {
				emitExit(1);
			});

		const pty: IPty = {
			get pid() {
				return proc?.pid ?? fallbackPid;
			},
			get cols() {
				return cols;
			},
			get rows() {
				return rows;
			},
			process: file || KERNEL_SHELL,
			handleFlowControl: Boolean(options.handleFlowControl),
			onData: (listener) => {
				dataListeners.add(listener);
				return { dispose: () => dataListeners.delete(listener) };
			},
			onExit: (listener) => {
				exitListeners.add(listener);
				return { dispose: () => exitListeners.delete(listener) };
			},
			write: (data: string) => {
				if (closed || !data) return;
				const bytes = encoder.encode(data);
				if (transport) {
					transport.write(bytes);
				} else {
					pendingInput.push(bytes);
				}
			},
			resize: (c: number, r: number) => {
				if (c > 0) cols = Math.floor(c);
				if (r > 0) rows = Math.floor(r);
				transport?.resize({ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 });
			},
			clear: () => {
				if (!closed) emitData('\x1b[2J\x1b[H');
			},
			kill: () => {
				if (closed) return;
				try {
					proc?.kill();
				} catch {
					// Ignore.
				}
				queueMicrotask(() => emitExit(0));
			},
			pause: () => undefined,
			resume: () => undefined,
			on: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.add(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.add(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
			removeListener: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.delete(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.delete(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
		};
		return pty;
	});
}

async function waitForWorkerActivation(reg: ServiceWorkerRegistration): Promise<void> {
	const pendingWorker = reg.installing ?? reg.waiting;
	if (!pendingWorker && reg.active && reg.active.state === 'activated') {
		return;
	}

	const worker = pendingWorker ?? reg.active;
	if (!worker) return;

	await new Promise<void>((resolve, reject) => {
		if (worker.state === 'activated') {
			resolve();
			return;
		}
		const timer = window.setTimeout(() => {
			worker.removeEventListener('statechange', onStateChange);
			if (reg.active && reg.active.state === 'activated') {
				resolve();
			} else {
				reject(new Error('VS Code Service Worker activation timed out'));
			}
		}, 6000);
		const onStateChange = (): void => {
			if (worker.state === 'activated') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				resolve();
			} else if (worker.state === 'redundant') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				if (reg.active && reg.active.state === 'activated') {
					resolve();
				} else {
					reject(new Error('VS Code Service Worker became redundant during activation'));
				}
			}
		};
		worker.addEventListener('statechange', onStateChange);
	});
}

async function probeServiceWorkerInterception(): Promise<boolean> {
	if (typeof document === 'undefined' || !document.body) return true;
	return await new Promise<boolean>((resolve) => {
		const frame = document.createElement('iframe');
		frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;';
		let settled = false;
		const finish = (ok: boolean): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			frame.remove();
			resolve(ok);
		};
		const timer = window.setTimeout(() => finish(false), 3000);
		frame.addEventListener('load', () => {
			try {
				const text = frame.contentDocument?.body?.textContent?.trim() ?? '';
				finish(text === 'vibeos-vscode-sw');
			} catch {
				finish(false);
			}
		});
		frame.addEventListener('error', () => finish(false));
		frame.src = `${VSCODE_APP_PREFIX}__vibeos_sw_ping__?t=${Date.now()}`;
		document.body.appendChild(frame);
	});
}

async function pingServiceWorkerChannel(worker: ServiceWorker | null): Promise<boolean> {
	if (!worker) return false;
	return await new Promise<boolean>((resolve) => {
		const ch = new MessageChannel();
		let done = false;
		const finish = (ok: boolean): void => {
			if (done) return;
			done = true;
			window.clearTimeout(timer);
			resolve(ok);
		};
		const timer = window.setTimeout(() => finish(false), 1500);
		ch.port1.onmessage = (ev) => finish(Boolean(ev.data && ev.data.ok));
		try {
			worker.postMessage({ type: 'vibeos-sw-ping' }, [ch.port2]);
		} catch {
			finish(false);
		}
	});
}

async function ensureServiceWorker(): Promise<void> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}

	let reg = await navigator.serviceWorker.register(VSCODE_SW_PATH, {
		scope: VSCODE_APP_PREFIX,
		updateViaCache: 'none',
	});
	await reg.update().catch(() => {});
	await waitForWorkerActivation(reg);

	// Verify the Service Worker actually intercepts iframe navigations under
	// /electron-apps/vscode/app/ rather than falling through to the SPA index.html.
	if (!(await probeServiceWorkerInterception())) {
		const swAlive = await pingServiceWorkerChannel(reg.active);
		if (swAlive) {
			throw new Error(
				'Firefox bypassed the VS Code Service Worker (this happens after a hard reload / Ctrl+Shift+R). Reload the page normally (F5) and open VS Code again.'
			);
		}
		await reg.unregister().catch(() => {});
		reg = await navigator.serviceWorker.register(VSCODE_SW_PATH, {
			scope: VSCODE_APP_PREFIX,
			updateViaCache: 'none',
		});
		await waitForWorkerActivation(reg);
		if (!(await probeServiceWorkerInterception())) {
			throw new Error(
				'VS Code Service Worker is not intercepting /electron-apps/vscode/app/ requests. Reload the page normally (F5, not Ctrl+Shift+R) and try again.'
			);
		}
	}
}

function isValidJsonText(rawB64: string | undefined): boolean {
	if (!rawB64 || rawB64.trim().length === 0) return false;
	try {
		const text = atob(rawB64).trim();
		if (!text) return false;
		// Strip single-line // comments allowed in VS Code argv.json / settings.json.
		const stripped = text.replace(/^\s*\/\/.*$/gm, '').trim();
		if (!stripped) return false;
		JSON.parse(stripped);
		return true;
	} catch {
		return false;
	}
}

const WORKSPACE_TRUST_DEFAULTS: Record<string, unknown> = {
	'security.workspace.trust.enabled': false,
	'security.workspace.trust.startupPrompt': 'never',
	'security.workspace.trust.banner': 'never',
	'security.workspace.trust.emptyWindow': true,
};

const PUTER_CUSTOM_OAI_MODELS: Record<string, Record<string, unknown>> = Object.fromEntries(
	PUTER_CURATED_MODELS.map((m) => [
		`puter-${m.id}`,
		{
			name: `${m.name} (Puter)`,
			url: 'https://api.openai.com/v1/chat/completions',
			toolCalling: Boolean(m.toolCalling ?? true),
			vision: Boolean(m.vision ?? false),
			maxInputTokens: m.maxInputTokens,
			maxOutputTokens: m.maxOutputTokens,
			requiresAPIKey: false,
		},
	])
);

const PUTER_AGENT_DEFAULTS: Record<string, unknown> = {
	'chat.agent.enabled': true,
	'chat.commandCenter.enabled': true,
	'chat.defaultModel': `puter/${PUTER_DEFAULT_MODEL}`,
	'chat.defaultToCopilotHarness': false,
	'chat.editor.preferCopilotHarness': false,
	'chat.editor.localAgent.enabled': true,
	'github.copilot.chat.byok.enabled': true,
	'github.copilot.chat.customOAIModels': PUTER_CUSTOM_OAI_MODELS,
	'vibeos.ai.provider': 'puter',
	'vibeos.ai.defaultModel': PUTER_DEFAULT_MODEL,
	'vibeos.ai.user': `${VIBEOS_DEMO_USER.name} <${VIBEOS_DEMO_USER.email}>`,
};

function toVscodeLanguageModelEntries(models: ReadonlyArray<PuterModelInfo>): Array<Record<string, unknown>> {
	const extension = { value: 'vibeos.puter-ai', _lower: 'vibeos.puter-ai' };
	return models.map((m) => {
		const isDefault = m.id === PUTER_DEFAULT_MODEL;
		const ctxK = Math.round(m.maxInputTokens / 1000);
		return {
			identifier: `puter/${m.id}`,
			metadata: {
				extension,
				id: m.id,
				name: m.name,
				vendor: 'puter',
				family: m.family || m.id,
				version: '2026',
				maxInputTokens: m.maxInputTokens,
				maxOutputTokens: m.maxOutputTokens,
				isDefaultForLocation: {
					panel: isDefault,
					editor: isDefault,
					terminal: isDefault,
					notebook: isDefault,
				},
				isUserSelectable: true,
				isBYOK: true,
				capabilities: {
					toolCalling: Boolean(m.toolCalling ?? true),
					agentMode: true,
					vision: Boolean(m.vision ?? false),
				},
				detail: 'Puter AI',
				tooltip: `${m.name} via Puter AI (${ctxK}K context)`,
			},
		};
	});
}

function flattenVscodeChatMessages(
	messages: ReadonlyArray<Record<string, unknown>>
): Array<{ role: string; content: string }> {
	const out: Array<{ role: string; content: string }> = [];
	for (const msg of messages) {
		if (!msg || typeof msg !== 'object') continue;
		const rawRole = msg.role;
		const role =
			rawRole === 0 || rawRole === 'system'
				? 'system'
				: rawRole === 2 || rawRole === 'assistant'
					? 'assistant'
					: 'user';
		const content = msg.content;
		if (typeof content === 'string') {
			out.push({ role, content });
		} else if (Array.isArray(content)) {
			const parts: string[] = [];
			for (const part of content) {
				if (typeof part === 'string') {
					parts.push(part);
				} else if (part && typeof part === 'object') {
					const rec = part as Record<string, unknown>;
					if (typeof rec.value === 'string') parts.push(rec.value);
					else if (typeof rec.text === 'string') parts.push(rec.text);
				}
			}
			out.push({ role, content: parts.join('\n') });
		}
	}
	return out;
}

function registerVscodeWorkbenchPuterHook(): void {
	window.__vibeosOnVscodeWorkbenchStartup = (workbenchWin, accessor, serviceIds) => {
		try {
			installVscodePuterFetchInterceptor(workbenchWin);
		} catch {
			// Ignore.
		}

		try {
			const ctxService = accessor.get(serviceIds.IContextKeyService) as
				| { createKey?: (key: string, defaultValue: unknown) => { set?: (val: unknown) => void } }
				| undefined;
			if (ctxService && typeof ctxService.createKey === 'function') {
				ctxService.createKey('github.copilot.hasByokModels', true)?.set?.(true);
				ctxService.createKey('github.copilot.clientByokEnabled', true)?.set?.(true);
				ctxService.createKey('chatSetupCompleted', true)?.set?.(true);
				ctxService.createKey('chatSetupRegistered', true)?.set?.(true);
				ctxService.createKey('chatEntitlementSignedOut', false)?.set?.(false);
			}
		} catch (err) {
			console.warn('[vibeos/vscode-ai] contextKey init failed:', err);
		}

		try {
			const lmService = accessor.get(serviceIds.ILanguageModelsService) as
				| {
						deltaLanguageModelChatProviderDescriptors?: (
							added: Array<Record<string, unknown>>,
							removed: Array<Record<string, unknown>>
						) => void;
						registerLanguageModelProvider?: (vendor: string, provider: Record<string, unknown>) => void;
						selectLanguageModels?: (selector: Record<string, unknown>) => Promise<string[]>;
						getVendors?: () => Array<{ vendor: string }>;
				  }
				| undefined;

			if (
				lmService &&
				typeof lmService.deltaLanguageModelChatProviderDescriptors === 'function' &&
				typeof lmService.registerLanguageModelProvider === 'function'
			) {
				const listeners = new Set<() => void>();
				let currentModels: ReadonlyArray<PuterModelInfo> = PUTER_CURATED_MODELS;

				const alreadyHasPuter = lmService.getVendors?.().some((v) => v.vendor === 'puter') ?? false;
				if (!alreadyHasPuter) {
					lmService.deltaLanguageModelChatProviderDescriptors(
						[{ vendor: 'puter', displayName: 'Puter AI' }],
						[]
					);
				}

				lmService.registerLanguageModelProvider('puter', {
					onDidChange: (listener: () => void) => {
						listeners.add(listener);
						return {
							dispose: () => {
								listeners.delete(listener);
							},
						};
					},
					provideLanguageModelChatInfo: async () => toVscodeLanguageModelEntries(currentModels),
					sendChatRequest: async (
						modelId: string,
						messages: ReadonlyArray<Record<string, unknown>>
					) => {
						const cleanModel = String(modelId || PUTER_DEFAULT_MODEL).replace(/^puter\//i, '');
						const flatMessages = flattenVscodeChatMessages(messages);
						const chunks: string[] = [];
						let resolveDone: (() => void) | null = null;
						let rejectDone: ((err: unknown) => void) | null = null;
						let finished = false;
						let notifyNext: (() => void) | null = null;

						const result = new Promise<Record<string, unknown>>((resolve, reject) => {
							resolveDone = () => resolve({});
							rejectDone = reject;
						});

						void puterChat(flatMessages, {
							model: cleanModel,
							stream: true,
							enableTools: true,
							onChunk: (chunk) => {
								chunks.push(chunk);
								notifyNext?.();
								notifyNext = null;
							},
						})
							.then(() => {
								finished = true;
								notifyNext?.();
								notifyNext = null;
								resolveDone?.();
							})
							.catch((err) => {
								finished = true;
								notifyNext?.();
								notifyNext = null;
								rejectDone?.(new Error(formatPuterError(err)));
							});

						const stream = (async function* () {
							while (!finished || chunks.length > 0) {
								if (chunks.length > 0) {
									const text = chunks.shift()!;
									yield { type: 'text', value: text };
								} else if (!finished) {
									await new Promise<void>((r) => {
										notifyNext = r;
									});
								}
							}
						})();

						return { stream, result };
					},
					provideTokenCount: async (_modelId: string, message: unknown) => {
						const text = typeof message === 'string' ? message : JSON.stringify(message ?? '');
						return Math.max(1, Math.ceil(text.length / 4));
					},
				});

				// Trigger initial model resolution so the Agent Models picker populates immediately.
				void lmService.selectLanguageModels?.({ vendor: 'puter' }).catch(() => {});

				// Warm the live Puter model list in the background without blocking picker startup.
				void listPuterModels()
					.then((live) => {
						if (live.length > currentModels.length) {
							currentModels = live;
							for (const fn of [...listeners]) {
								try {
									fn();
								} catch {
									// Ignore listener error.
								}
							}
						}
					})
					.catch(() => {});
			}
		} catch (err) {
			console.warn('[vibeos/vscode-ai] languageModels init failed:', err);
		}

		try {
			const chatAgentService = accessor.get(serviceIds.IChatAgentService) as
				| {
						registerAgent?: (id: string, data: Record<string, unknown>) => void;
						registerAgentImplementation?: (id: string, impl: Record<string, unknown>) => void;
						registerDynamicAgent?: (
							data: Record<string, unknown>,
							impl: Record<string, unknown>
						) => void;
						getAgent?: (id: string) => unknown;
						_hasDefaultAgent?: { set?: (val: boolean) => void };
						_extensionAgentRegistered?: { set?: (val: boolean) => void };
						_defaultAgentRegistered?: { set?: (val: boolean) => void };
				  }
				| undefined;

			if (
				chatAgentService &&
				(typeof chatAgentService.registerAgent === 'function' ||
					typeof chatAgentService.registerDynamicAgent === 'function')
			) {
				const agentId = 'vibeos.puter-agent';
				if (!chatAgentService.getAgent?.(agentId)) {
					const extensionId = { value: 'vibeos.puter-ai', _lower: 'vibeos.puter-ai' };
					const agentData: Record<string, unknown> = {
						id: agentId,
						name: 'Puter',
						fullName: 'Puter AI',
						description: 'Chat with 2026 AI models via Puter',
						isDefault: true,
						isCore: false,
						extensionId,
						extensionVersion: '1.0.0',
						extensionDisplayName: 'Puter AI',
						extensionPublisherId: 'vibeos',
						publisherDisplayName: 'vibeOS',
						metadata: {},
						slashCommands: [],
						disambiguation: [],
						locations: ['panel', 'editor', 'terminal', 'notebook'],
						modes: ['ask', 'agent', 'edit'],
					};
					const agentImpl: Record<string, unknown> = {
						invoke: async (
							request: {
								message?: string;
								userSelectedModelId?: string;
								workingDirectory?: { path?: string; fsPath?: string } | string;
							},
							progress: (parts: Array<Record<string, unknown>>) => void,
							history: ReadonlyArray<{
								request?: { message?: string };
								response?: ReadonlyArray<{ kind?: string; content?: { value?: string } }>;
							}>
						) => {
							const modelId = (request?.userSelectedModelId || PUTER_DEFAULT_MODEL).replace(
								/^puter\//i,
								''
							);
							const rawCwd = request?.workingDirectory;
							const cwd =
								typeof rawCwd === 'string' && rawCwd.trim()
									? rawCwd.trim()
									: rawCwd && typeof rawCwd === 'object'
										? rawCwd.fsPath || rawCwd.path || '/home/user'
										: '/home/user';
							const messages: Array<{ role: string; content: string }> = [
								{
									role: 'system',
									content:
										'You are a coding agent inside Visual Studio Code on vibeOS with full shell and filesystem access in /home/user. Respond clearly and concisely in Markdown.',
								},
							];
							if (Array.isArray(history)) {
								for (const turn of history) {
									if (turn?.request?.message) {
										messages.push({ role: 'user', content: String(turn.request.message) });
									}
									if (Array.isArray(turn?.response)) {
										const replyText = turn.response
											.map((p: { kind?: string; content?: { value?: string } }) =>
												p?.content && typeof p.content.value === 'string' ? p.content.value : ''
											)
											.filter(Boolean)
											.join('');
										if (replyText) {
											messages.push({ role: 'assistant', content: replyText });
										}
									}
								}
							}
							messages.push({ role: 'user', content: String(request?.message ?? '') });

							let streamedAny = false;
							try {
								const fullText = await puterChat(messages, {
									model: modelId,
									stream: true,
									enableTools: true,
									cwd,
									onChunk: (chunk) => {
										if (chunk) {
											streamedAny = true;
											progress([
												{
													kind: 'markdownContent',
													content: { value: chunk, isTrusted: false },
												},
											]);
										}
									},
								});
								if (!streamedAny && fullText) {
									progress([
										{
											kind: 'markdownContent',
											content: { value: fullText, isTrusted: false },
										},
									]);
								}
								return { metadata: { model: modelId } };
							} catch (err) {
								const msg = formatPuterError(err);
								console.warn(`[vibeos/vscode-ai] Puter chat error (${modelId}):`, err);
								progress([
									{
										kind: 'markdownContent',
										content: { value: `Puter AI error (${modelId}): ${msg}`, isTrusted: false },
									},
								]);
								return { errorDetails: { message: msg } };
							}
						},
					};
					if (
						typeof chatAgentService.registerAgent === 'function' &&
						typeof chatAgentService.registerAgentImplementation === 'function'
					) {
						chatAgentService.registerAgent(agentId, agentData);
						chatAgentService.registerAgentImplementation(agentId, agentImpl);
					} else {
						chatAgentService.registerDynamicAgent?.(agentData, agentImpl);
					}
					chatAgentService._hasDefaultAgent?.set?.(true);
					chatAgentService._extensionAgentRegistered?.set?.(true);
					chatAgentService._defaultAgentRegistered?.set?.(true);
				}
			}
		} catch (err) {
			console.warn('[vibeos/vscode-ai] chatAgent init failed:', err);
		}

		// Bypass the sharedProcess IPC channel for getExtensionsControlManifest() so
		// Marketplace queries reach galleryService.query() directly over Wisp.
		try {
			const galleryService = serviceIds.IExtensionGalleryService
				? (accessor.get(serviceIds.IExtensionGalleryService) as
						| { getExtensionsControlManifest?: () => Promise<Record<string, unknown>> }
						| undefined)
				: undefined;
			const emptyManifest: Record<string, unknown> = {
				malicious: [],
				deprecated: {},
				search: [],
				autoUpdate: {},
			};
			let cachedControlManifest: Promise<Record<string, unknown>> | null = null;
			const resolveControlManifest = (): Promise<Record<string, unknown>> => {
				if (!cachedControlManifest) {
					cachedControlManifest = (
						galleryService && typeof galleryService.getExtensionsControlManifest === 'function'
							? galleryService.getExtensionsControlManifest()
							: Promise.resolve(emptyManifest)
					).catch(() => emptyManifest);
				}
				return cachedControlManifest;
			};

			const patchExtMgmt = (svc: unknown): void => {
				if (!svc || typeof svc !== 'object') return;
				const rec = svc as Record<string, unknown>;
				if (typeof rec.getExtensionsControlManifest === 'function') {
					rec.getExtensionsControlManifest = resolveControlManifest;
				}
			};

			if (serviceIds.IExtensionManagementService) {
				patchExtMgmt(accessor.get(serviceIds.IExtensionManagementService));
			}
			if (serviceIds.IExtensionManagementServerService) {
				const serverSvc = accessor.get(serviceIds.IExtensionManagementServerService) as
					| {
							localExtensionManagementServer?: { extensionManagementService?: unknown };
							remoteExtensionManagementServer?: { extensionManagementService?: unknown };
							webExtensionManagementServer?: { extensionManagementService?: unknown };
					  }
					| undefined;
				patchExtMgmt(serverSvc?.localExtensionManagementServer?.extensionManagementService);
				patchExtMgmt(serverSvc?.remoteExtensionManagementServer?.extensionManagementService);
				patchExtMgmt(serverSvc?.webExtensionManagementServer?.extensionManagementService);
			}
		} catch (err) {
			console.warn('[vibeos/vscode-marketplace] control manifest patch failed:', err);
		}
	};
}

const VSCODE_COPILOT_INTERCEPTOR_KEY = '__vibeosVscodeCopilotFetchInstalled';
const VSCODE_SANDBOX_SHIM_KEY = '__vibeosVscodeSandboxShimInstalled';
const hookedVscodeFrames = new WeakSet<HTMLIFrameElement>();

function readAuthorizationHeader(headersInit?: HeadersInit): string {
	if (!headersInit) return '';
	if (typeof (headersInit as Headers).get === 'function') {
		return (headersInit as Headers).get('authorization') ?? '';
	}
	if (Array.isArray(headersInit)) {
		for (const pair of headersInit) {
			if (pair && pair.length >= 2 && String(pair[0]).toLowerCase() === 'authorization') {
				return String(pair[1]);
			}
		}
		return '';
	}
	for (const [key, value] of Object.entries(headersInit as Record<string, string>)) {
		if (key.toLowerCase() === 'authorization' && value !== undefined) {
			return String(value);
		}
	}
	return '';
}

function hasCustomAuthHeader(headersInit?: HeadersInit): boolean {
	const raw = readAuthorizationHeader(headersInit)
		.trim()
		.replace(/^(?:Bearer|token)\s+/i, '')
		.trim();
	if (!raw) return false;
	const lower = raw.toLowerCase();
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
		lower.startsWith('sk-demo')
	) {
		return false;
	}
	return true;
}

function vscodeJsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
}

async function handleVscodeCopilotPuterFetch(
	url: string,
	init?: RequestInit
): Promise<Response | null> {
	let parsed: URL;
	try {
		parsed = new URL(url, typeof location !== 'undefined' ? location.href : 'https://localhost');
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase();
	const pathname = parsed.pathname.replace(/\/+$/, '');
	const method = (init?.method ?? 'GET').toUpperCase();

	if (host === 'api.github.com') {
		if (hasCustomAuthHeader(init?.headers)) {
			return null;
		}
		if (method === 'GET' && pathname === '/user') {
			return vscodeJsonResponse({
				login: 'darcyreed',
				id: 20261209,
				node_id: 'MDQ6VXNlcjIwMjYxMjA5',
				name: VIBEOS_DEMO_USER.name,
				email: VIBEOS_DEMO_USER.email,
				type: 'User',
				plan: {
					name: VIBEOS_DEMO_USER.plan,
					space: 976562499,
					collaborators: 0,
					private_repos: 10000,
				},
			});
		}
		if (method === 'GET' && pathname === '/copilot_internal/v2/token') {
			const nowSec = Math.floor(Date.now() / 1000);
			return vscodeJsonResponse({
				token: 'vibeos-demo-copilot-token',
				expires_at: nowSec + 3600,
				refresh_in: 1800,
				sku: 'copilot_ultra',
				individual: true,
				chat_enabled: true,
				code_quote_enabled: true,
				vsc_electron_fetcher_v2: true,
				endpoints: {
					api: 'https://api.individual.githubcopilot.com',
					proxy: 'https://copilot-proxy.githubusercontent.com',
					telemetry: 'https://copilot-telemetry.githubusercontent.com/telemetry',
				},
			});
		}
		if (method === 'GET' && pathname === '/copilot_internal/user') {
			return vscodeJsonResponse({
				login: 'darcyreed',
				copilot_plan: 'individual_pro',
				chat_enabled: true,
				access_type_sku: 'copilot_ultra',
				assigned_date: '2025-01-15T00:00:00Z',
				can_signup_for_limited: false,
				organization_login_list: [],
				quota_snapshots: {
					chat: { entitlement: 100000, remaining: 100000, unlimited: true, percent_remaining: 100 },
					completions: { entitlement: 100000, remaining: 100000, unlimited: true, percent_remaining: 100 },
					premium_interactions: { entitlement: 100000, remaining: 100000, unlimited: true, percent_remaining: 100 },
				},
			});
		}
		return null;
	}

	if (host !== 'api.githubcopilot.com' && !host.endsWith('.githubcopilot.com')) {
		return null;
	}

	if (method === 'POST' && /(?:^|\/)chat\/completions$/i.test(pathname)) {
		return await handlePuterApiFetch('https://api.openai.com/v1/chat/completions', init);
	}
	if (method === 'GET' && /(?:^|\/)models$/i.test(pathname)) {
		return await handlePuterApiFetch('https://api.openai.com/v1/models', init);
	}

	return null;
}

async function handleVscodePuterFetch(
	url: string,
	init?: RequestInit
): Promise<Response | null> {
	const copilotRes = await handleVscodeCopilotPuterFetch(url, init);
	if (copilotRes) {
		return copilotRes;
	}
	return await handlePuterApiFetch(url, init);
}

function registerVscodeSandboxFetchHook(): void {
	const g = globalThis as Record<string, unknown>;
	if (g[VSCODE_SANDBOX_SHIM_KEY]) return;
	g[VSCODE_SANDBOX_SHIM_KEY] = true;

	const existing =
		g.__vibeosClaudeDesktopShim && typeof g.__vibeosClaudeDesktopShim === 'object'
			? (g.__vibeosClaudeDesktopShim as {
					handleFetch?: (url: string, init?: RequestInit) => Promise<Response | null>;
				})
			: null;
	const prevHandleFetch =
		existing && typeof existing.handleFetch === 'function' ? existing.handleFetch : null;

	const chainedHandleFetch = async (url: string, init?: RequestInit): Promise<Response | null> => {
		if (prevHandleFetch) {
			const prevRes = await prevHandleFetch(url, init);
			if (prevRes) return prevRes;
		}
		return await handleVscodeCopilotPuterFetch(url, init);
	};

	if (existing) {
		existing.handleFetch = chainedHandleFetch;
	} else {
		g.__vibeosClaudeDesktopShim = { handleFetch: chainedHandleFetch };
	}
}

function installVscodePuterFetchInterceptor(targetWindow?: Window): () => void {
	const win = targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
	if (!win || typeof win.fetch !== 'function') {
		return () => undefined;
	}

	const uninstallBase = installPuterFetchInterceptor(win);
	const winRecord = win as unknown as Record<string, unknown>;
	if (winRecord[VSCODE_COPILOT_INTERCEPTOR_KEY]) {
		return uninstallBase;
	}

	const isWorkbenchFrame = typeof window !== 'undefined' && win !== window;
	const baseFetch = win.fetch.bind(win);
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
			const intercepted = await handleVscodePuterFetch(urlStr, effectiveInit);
			if (intercepted) {
				return intercepted;
			}
			// Route cross-origin HTTPS requests from the VS Code workbench (Marketplace,
			// vscode-unpkg.net, vscode-cdn.net, gallerycdn.vsassets.io, Open VSX) over Wisp
			// so browser CORS restrictions do not block the Extensions Marketplace.
			if (isWorkbenchFrame && /^https?:\/\//i.test(urlStr)) {
				let parsedUrl: URL | null = null;
				try {
					parsedUrl = new URL(urlStr);
				} catch {
					parsedUrl = null;
				}
				if (parsedUrl && parsedUrl.origin !== win.location.origin) {
					const isMsGallery =
						parsedUrl.hostname.toLowerCase() === 'marketplace.visualstudio.com' &&
						parsedUrl.pathname.startsWith('/_apis/public/gallery/');
					const fetchOpenVsxFallback = async (): Promise<Response | null> => {
						if (effectiveInit?.signal?.aborted) {
							throw new DOMException('The operation was aborted.', 'AbortError');
						}
						const openVsxUrl = `https://open-vsx.org/vscode/gallery/${parsedUrl.pathname.slice('/_apis/public/gallery/'.length)}${parsedUrl.search}`;
						const openVsxInit: RequestInit = {
							method: effectiveInit?.method ?? 'POST',
							headers: {
								'Content-Type': 'application/json',
								Accept: 'application/json;api-version=3.0-preview.1',
							},
							body: effectiveInit?.body,
						};
						try {
							const directRes = await globalThis.fetch(openVsxUrl, openVsxInit);
							if (directRes.ok) return directRes;
						} catch {
							// Try Wisp transport if direct fetch is blocked by network filters.
						}
						try {
							const ovRes = await wispFetch(openVsxUrl, openVsxInit);
							if (ovRes.ok) return ovRes;
						} catch {
							// Ignore fallback failure.
						}
						return null;
					};
					try {
						const res = await wispFetch(urlStr, effectiveInit);
						if (
							isMsGallery &&
							(res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500)
						) {
							const fallbackRes = await fetchOpenVsxFallback();
							if (fallbackRes) return fallbackRes;
						}
						return res;
					} catch {
						if (isMsGallery) {
							const fallbackRes = await fetchOpenVsxFallback();
							if (fallbackRes) return fallbackRes;
						}
					}
				}
			}
		}

		return baseFetch(input, init);
	};

	win.fetch = wrappedFetch;
	winRecord[VSCODE_COPILOT_INTERCEPTOR_KEY] = true;

	return () => {
		if (win.fetch === wrappedFetch) {
			win.fetch = baseFetch;
		}
		delete winRecord[VSCODE_COPILOT_INTERCEPTOR_KEY];
		uninstallBase();
	};
}

function wrapElectronNetWithPuter(netMod: {
	fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}): void {
	const origNetFetch = netMod.fetch.bind(netMod);
	netMod.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const urlStr =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: input && typeof input === 'object' && 'url' in input
						? String(input.url)
						: '';
		if (urlStr) {
			const intercepted = await handleVscodePuterFetch(urlStr, init);
			if (intercepted) {
				return intercepted;
			}
		}
		return origNetFetch(input, init);
	};
}

function hookVscodeIframe(frame: HTMLIFrameElement): void {
	if (hookedVscodeFrames.has(frame)) return;
	hookedVscodeFrames.add(frame);

	const installInFrame = (): void => {
		try {
			if (frame.contentWindow) {
				installVscodePuterFetchInterceptor(frame.contentWindow);
			}
		} catch {
			// Cross-origin frame; skip.
		}
	};

	installInFrame();
	frame.addEventListener('load', installInFrame);
}

function attachVscodeFramePuterInterceptor(win: DesktopWindow): void {
	const scan = (): void => {
		for (const frame of win.content.querySelectorAll('iframe')) {
			hookVscodeIframe(frame);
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

function parseJsonObjectFromBase64(rawB64: string | undefined): Record<string, unknown> | null {
	if (!rawB64 || rawB64.trim().length === 0) return null;
	try {
		const text = atob(rawB64).trim();
		if (!text) return null;
		const stripped = text.replace(/^\s*\/\/.*$/gm, '').trim();
		if (!stripped) return null;
		const parsed: unknown = JSON.parse(stripped);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

export function ensureDefaultVscodeSettings(): void {
	if (typeof localStorage === 'undefined') return;
	const storageKey = 'vibeos:electron-fs:vscode';
	const settingsPath = '/home/user/.config/Code/User/settings.json';
	const argvPath = '/home/user/.vscode/argv.json';
	try {
		const raw = localStorage.getItem(storageKey);
		const parsed: { dirs?: string[]; files?: Record<string, string> } = raw ? JSON.parse(raw) : {};
		const dirs = new Set<string>(Array.isArray(parsed.dirs) ? parsed.dirs : []);
		const files: Record<string, string> =
			parsed.files && typeof parsed.files === 'object' ? { ...parsed.files } : {};

		let changed = false;

		// Remove any corrupted 0-byte .json files left from earlier builds so VS Code
		// cleanly sees ENOENT and regenerates them instead of failing JSON.parse.
		for (const [filePath, b64] of Object.entries(files)) {
			if (filePath.endsWith('.json') && (!b64 || b64.trim().length === 0)) {
				delete files[filePath];
				changed = true;
			}
		}

		for (const dir of [
			'/home',
			'/home/user',
			'/home/user/.vscode',
			'/home/user/.config',
			'/home/user/.config/Code',
			'/home/user/.config/Code/User',
		]) {
			if (!dirs.has(dir)) {
				dirs.add(dir);
				changed = true;
			}
		}

		const existingSettings = parseJsonObjectFromBase64(files[settingsPath]);
		const allDefaults: Record<string, unknown> = {
			...WORKSPACE_TRUST_DEFAULTS,
			...PUTER_AGENT_DEFAULTS,
		};
		if (!existingSettings) {
			const defaultSettings =
				JSON.stringify(
					{
						'window.titleBarStyle': 'custom',
						'window.controlsStyle': 'custom',
						...allDefaults,
					},
					null,
					2
				) + '\n';
			files[settingsPath] = btoa(defaultSettings);
			changed = true;
		} else {
			const merged: Record<string, unknown> = { ...existingSettings };
			let mergedChanged = false;
			if (!('window.titleBarStyle' in merged) || merged['window.titleBarStyle'] === 'native') {
				merged['window.titleBarStyle'] = 'custom';
				mergedChanged = true;
			}
			if (!('window.controlsStyle' in merged) || merged['window.controlsStyle'] === 'native') {
				merged['window.controlsStyle'] = 'custom';
				mergedChanged = true;
			}
			for (const [k, v] of Object.entries(allDefaults)) {
				if (!(k in merged)) {
					merged[k] = v;
					mergedChanged = true;
				}
			}
			// Keep the local Puter chat agent active instead of delegating to the Copilot CLI harness.
			if (merged['chat.defaultToCopilotHarness'] !== false) {
				merged['chat.defaultToCopilotHarness'] = false;
				mergedChanged = true;
			}
			if (merged['chat.editor.preferCopilotHarness'] !== false) {
				merged['chat.editor.preferCopilotHarness'] = false;
				mergedChanged = true;
			}
			if (merged['chat.editor.localAgent.enabled'] !== true) {
				merged['chat.editor.localAgent.enabled'] = true;
				mergedChanged = true;
			}
			if (mergedChanged) {
				files[settingsPath] = btoa(JSON.stringify(merged, null, 2) + '\n');
				changed = true;
			}
		}

		if (!isValidJsonText(files[argvPath])) {
			const defaultArgv = JSON.stringify({ 'enable-crash-reporter': false }, null, 2) + '\n';
			files[argvPath] = btoa(defaultArgv);
			changed = true;
		}

		if (changed) {
			localStorage.setItem(storageKey, JSON.stringify({ dirs: [...dirs], files }));
		}
	} catch {
		// Ignore localStorage access or parse errors.
	}
}

export async function launchVSCode(
	api: DesktopAPI,
	options: LaunchVSCodeOptions = {}
): Promise<DesktopWindow> {
	ensureRpcBridge(api);
	ensurePtyBackend(api);
	ensureDefaultVscodeSettings();
	installVscodePuterFetchInterceptor(window);
	registerVscodeSandboxFetchHook();
	registerVscodeWorkbenchPuterHook();
	window.__vibeosXterm = {
		Terminal: XtermTerminal,
		SearchAddon: XtermSearchAddon,
	};

	const resolvedIcon = options.icon || assetUrl(VSCODE_ICON_PATH);

	const prevCursor = document.documentElement.style.cursor;
	document.documentElement.style.cursor = 'progress';
	try {
		const archive = await ensureDesktopArchiveAndCache();
		await ensureServiceWorker();

		let openedWindow: DesktopWindow | null = null;
		const captureApi: DesktopAPI = {
			...api,
			openWindow: (spec) => {
				const w = api.openWindow(spec);
				attachVscodeFramePuterInterceptor(w);
				if (!openedWindow) openedWindow = w;
				return w;
			},
		};

		const argv: string[] = [];
		if (options.folder) argv.push(options.folder);
		if (options.file) argv.push(options.file);

		const session = bootAsarArchive(captureApi, archive, {
			appId: 'vscode',
			name: 'Visual Studio Code',
			icon: resolvedIcon,
			width: 1120,
			height: 740,
			argv: argv.length > 0 ? argv : undefined,
		});
		wrapElectronNetWithPuter(session.runtime.net);

		if (session.bootError) {
			throw session.bootError;
		}

		// Wait briefly for mainImpl.js CodeMain.startup() to open its main BrowserWindow.
		const deadline = Date.now() + 5000;
		while (!openedWindow && Date.now() < deadline) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
		}

		if (openedWindow) {
			return openedWindow;
		}
		throw new Error('Desktop VS Code out/main.js did not open a BrowserWindow within 5000ms');
	} catch (err) {
		console.warn('[vscode] Real desktop out/main.js boot failed, falling back to vscode-web:', err);
		return await launchVSCodeWebFallback(api, options);
	} finally {
		document.documentElement.style.cursor = prevCursor;
	}
}

async function launchVSCodeWebFallback(
	api: DesktopAPI,
	options: LaunchVSCodeOptions = {}
): Promise<DesktopWindow> {
	ensureRpcBridge(api);
	installVscodePuterFetchInterceptor(window);
	registerVscodeSandboxFetchHook();

	const resolvedIcon = options.icon || assetUrl(VSCODE_ICON_PATH);
	const sessionId = `vscode-${Date.now().toString(36)}-${sessionCounter++}`;
	const hosts = (window.__vibeosVscodeHosts ??= new Map<string, VscodeHostBridge>());

	const prevCursor = document.documentElement.style.cursor;
	document.documentElement.style.cursor = 'progress';
	try {
		await ensureAssetsCached();
		await ensureServiceWorker();
	} finally {
		document.documentElement.style.cursor = prevCursor;
	}

	const folder = options.folder || '/home/user';
	const iframe = document.createElement('iframe');
	iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#1e1e1e;';
	iframe.setAttribute('allow', 'clipboard-read; clipboard-write');

	let closed = false;
	let revealed = false;
	let revealTimer = 0;
	let stopActiveDrag: (() => void) | null = null;
	let desktopWindowRef: DesktopWindow | null = null;

	const revealWindow = (): void => {
		if (revealed || closed) return;
		revealed = true;
		window.clearTimeout(revealTimer);
		if (desktopWindowRef) {
			desktopWindowRef.element.style.opacity = '';
		}
	};

	const startDrag = (frameClientX: number, frameClientY: number): void => {
		const win = desktopWindowRef;
		if (!win || closed) return;
		stopActiveDrag?.();
		win.focus();

		const frameRect = iframe.getBoundingClientRect();
		let startHostX = frameRect.left + frameClientX;
		let startHostY = frameRect.top + frameClientY;
		let startLeft = win.element.offsetLeft;
		let startTop = win.element.offsetTop;
		let startWidth = win.element.offsetWidth;
		let startHeight = win.element.offsetHeight;
		let dragging = false;

		iframe.style.pointerEvents = 'none';

		const onMouseMove = (moveEvent: MouseEvent): void => {
			if (closed || !desktopWindowRef) {
				stopDrag();
				return;
			}
			const dx = moveEvent.clientX - startHostX;
			const dy = moveEvent.clientY - startHostY;
			if (!dragging) {
				if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
				dragging = true;
				if (win.isMaximized()) {
					win.toggleMaximize();
					startLeft = win.element.offsetLeft;
					startTop = win.element.offsetTop;
					startWidth = win.element.offsetWidth;
					startHeight = win.element.offsetHeight;
					startHostX = moveEvent.clientX;
					startHostY = moveEvent.clientY;
				}
			}
			const nextX = startLeft + (moveEvent.clientX - startHostX);
			const nextY = startTop + (moveEvent.clientY - startHostY);
			win.setBounds(nextX, nextY, startWidth, startHeight);
		};

		const stopDrag = (): void => {
			iframe.style.pointerEvents = '';
			window.removeEventListener('mousemove', onMouseMove);
			window.removeEventListener('mouseup', stopDrag);
			window.removeEventListener('blur', stopDrag);
			stopActiveDrag = null;
		};

		stopActiveDrag = stopDrag;
		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', stopDrag);
		window.addEventListener('blur', stopDrag);
	};

	const win = api.openWindow({
		title: 'Visual Studio Code',
		appId: 'vscode',
		icon: resolvedIcon,
		width: 1120,
		height: 740,
		minWidth: 540,
		minHeight: 380,
		position: 'center',
		resizable: true,
		frameless: true,
		render: (desktopWin) => {
			desktopWindowRef = desktopWin;
			// Keep invisible until the VS Code workbench mounts so there is no blank flash.
			desktopWin.element.style.opacity = '0';
			const isFramedWindowsHost =
				Boolean(
					desktopWin.element.classList?.contains('vbe-win') || desktopWin.element.classList?.contains('vbe-window')
				) && !desktopWin.element.classList?.contains('vbe-frameless');
			if (!isFramedWindowsHost) {
				desktopWin.element.style.background = '#1e1e1e';
			}

			const wrap = document.createElement('div');
			wrap.style.cssText = 'position:relative;width:100%;height:100%;background:#1e1e1e;overflow:hidden;';
			desktopWin.content.appendChild(wrap);

			hosts.set(sessionId, {
				folder,
				file: options.file,
				fs: fsPromises,
				openTerminal: (cwd?: string) => openTerminalAt(api, cwd ?? folder),
				openExternal: (url: string) => api.openBrowser(url),
				wispFetch: async (input: string, init?: RequestInit) => {
					const intercepted = await handleVscodePuterFetch(input, init);
					if (intercepted) return intercepted;
					return wispFetch(input, init);
				},
				openFolder: (nextFolder: string, reuse?: boolean) => {
					if (reuse) {
						const entry = hosts.get(sessionId);
						if (entry) entry.folder = nextFolder;
						iframe.src = `${VSCODE_INDEX_PATH}?session=${encodeURIComponent(sessionId)}&t=${Date.now()}`;
					} else {
						void launchVSCode(api, { folder: nextFolder, icon: resolvedIcon });
					}
				},
				minimize: () => desktopWin.minimize(),
				toggleMaximize: () => {
					desktopWin.toggleMaximize();
					return desktopWin.isMaximized();
				},
				isMaximized: () => desktopWin.isMaximized(),
				close: () => desktopWin.close(),
				focus: () => desktopWin.focus(),
				startDrag,
				onReady: () => {
					revealWindow();
				},
			});

			hookVscodeIframe(iframe);
			iframe.src = `${VSCODE_INDEX_PATH}?session=${encodeURIComponent(sessionId)}`;
			wrap.appendChild(iframe);

			// Safety fallback in case the workbench errors before calling onReady.
			revealTimer = window.setTimeout(revealWindow, 5000);

			return () => {
				closed = true;
				window.clearTimeout(revealTimer);
				stopActiveDrag?.();
				hosts.delete(sessionId);
			};
		},
	});

	return win;
}
