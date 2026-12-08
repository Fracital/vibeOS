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

function ensureDefaultVscodeSettings(): void {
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
		if (!existingSettings) {
			const defaultSettings =
				JSON.stringify(
					{
						'window.titleBarStyle': 'native',
						...WORKSPACE_TRUST_DEFAULTS,
					},
					null,
					2
				) + '\n';
			files[settingsPath] = btoa(defaultSettings);
			changed = true;
		} else if (!('security.workspace.trust.enabled' in existingSettings)) {
			const merged: Record<string, unknown> = { ...existingSettings };
			for (const [k, v] of Object.entries(WORKSPACE_TRUST_DEFAULTS)) {
				if (!(k in merged)) merged[k] = v;
			}
			files[settingsPath] = btoa(JSON.stringify(merged, null, 2) + '\n');
			changed = true;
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
		chrome: true,
		render: (desktopWin) => {
			desktopWindowRef = desktopWin;
			// Keep invisible until the VS Code workbench mounts so there is no blank flash.
			desktopWin.element.style.opacity = '0';
			desktopWin.element.style.background = '#1e1e1e';

			const wrap = document.createElement('div');
			wrap.style.cssText = 'position:relative;width:100%;height:100%;background:#1e1e1e;overflow:hidden;';
			desktopWin.content.appendChild(wrap);

			hosts.set(sessionId, {
				folder,
				file: options.file,
				fs: fsPromises,
				openTerminal: (cwd?: string) => openTerminalAt(api, cwd ?? folder),
				openExternal: (url: string) => api.openBrowser(url),
				wispFetch: (input: string, init?: RequestInit) => wispFetch(input, init),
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
