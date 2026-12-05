// Launches the real unmodified upstream Visual Studio Code 1.149.0 Web Workbench
// inside a vibeOS DesktopWindow, unpacking bundle.asar.gz into CacheStorage and
// bridging its filesystem and terminal hooks to vibeOS's real kernel FS and XFCE Terminal.
import { launchApplication } from '../dom/appRegistry';
import * as fsPromises from '../dom/fsPromises';
import { openShellTerminal } from '../dom/terminal';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar } from './asar';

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
	openFolder: (folder: string, reuse?: boolean) => void;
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
	}
}

let unpackInFlight: Promise<void> | null = null;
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

async function fetchWithProgress(
	url: string,
	onProgress: (ratio: number, status: string) => void
): Promise<Uint8Array> {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Failed to fetch VS Code bundle (${response.status} ${response.statusText})`);
	}

	const contentLengthHeader = response.headers.get('content-length');
	const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;
	if (!response.body) {
		const buf = new Uint8Array(await response.arrayBuffer());
		onProgress(0.45, 'Downloaded VS Code bundle');
		return buf;
	}

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) {
			chunks.push(value);
			received += value.byteLength;
			if (totalBytes > 0) {
				const dlRatio = Math.min(1, received / totalBytes);
				const mb = (received / (1024 * 1024)).toFixed(1);
				const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
				onProgress(dlRatio * 0.45, `Downloading VS Code (${mb} / ${totalMb} MiB)...`);
			} else {
				const mb = (received / (1024 * 1024)).toFixed(1);
				onProgress(0.25, `Downloading VS Code (${mb} MiB)...`);
			}
		}
	}

	const merged = new Uint8Array(received);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

async function ensureAssetsCached(onProgress: (ratio: number, status: string) => void): Promise<void> {
	const cache = await caches.open(VSCODE_CACHE_NAME);
	const [hasWorkbench, hasManifest] = await Promise.all([
		cache.match(VSCODE_SENTINEL_PATH),
		cache.match(VSCODE_MANIFEST_PATH),
	]);
	if (hasWorkbench && hasManifest) {
		onProgress(0.9, 'VS Code cache ready');
		return;
	}

	if (!unpackInFlight) {
		unpackInFlight = (async () => {
			onProgress(0.05, 'Downloading VS Code 1.149.0...');
			const compressed = await fetchWithProgress(assetUrl(VSCODE_BUNDLE_PATH), onProgress);

			onProgress(0.5, 'Decompressing ASAR archive...');
			const asarBytes = await gunzipBytes(compressed);

			onProgress(0.6, 'Parsing ASAR archive...');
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
						});
						const response = new Response(copy, { status: 200, headers });
						return cache.put(`${VSCODE_APP_PREFIX}${relPath}`, response);
					})
				);
				const doneCount = Math.min(files.length, i + slice.length);
				const ratio = 0.62 + (doneCount / Math.max(1, files.length)) * 0.28;
				onProgress(ratio, `Unpacking VS Code (${doneCount}/${files.length} files)...`);
			}
		})().finally(() => {
			unpackInFlight = null;
		});
	}

	await unpackInFlight;
}

async function ensureServiceWorker(): Promise<void> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}

	const reg = await navigator.serviceWorker.register(VSCODE_SW_PATH, {
		scope: VSCODE_APP_PREFIX,
	});

	if (reg.active && reg.active.state === 'activated') {
		return;
	}

	const worker = reg.installing ?? reg.waiting ?? reg.active;
	if (!worker) return;

	await new Promise<void>((resolve, reject) => {
		if (worker.state === 'activated') {
			resolve();
			return;
		}
		const onStateChange = (): void => {
			if (worker.state === 'activated') {
				worker.removeEventListener('statechange', onStateChange);
				resolve();
			} else if (worker.state === 'redundant') {
				worker.removeEventListener('statechange', onStateChange);
				reject(new Error('VS Code Service Worker became redundant during activation'));
			}
		};
		worker.addEventListener('statechange', onStateChange);
	});
}

function buildLoadingView(iconSrc: string): {
	overlay: HTMLDivElement;
	setProgress: (ratio: number, status: string) => void;
	setError: (message: string) => void;
} {
	const overlay = document.createElement('div');
	overlay.style.cssText = [
		'position:absolute',
		'inset:0',
		'z-index:2',
		'display:flex',
		'flex-direction:column',
		'align-items:center',
		'justify-content:center',
		'gap:14px',
		'background:#1e1e1e',
		'color:#d4d4d4',
		'font-family:system-ui,-apple-system,"Segoe UI",sans-serif',
		'padding:24px',
		'box-sizing:border-box',
	].join(';');

	const img = document.createElement('img');
	img.src = iconSrc;
	img.alt = 'Visual Studio Code';
	img.width = 64;
	img.height = 64;
	img.style.cssText = 'width:64px;height:64px;object-fit:contain;';

	const title = document.createElement('div');
	title.textContent = 'Visual Studio Code';
	title.style.cssText = 'font-size:16px;font-weight:600;color:#ffffff;';

	const barWrap = document.createElement('div');
	barWrap.style.cssText =
		'width:260px;max-width:80%;height:5px;border-radius:999px;background:#323233;overflow:hidden;';

	const barFill = document.createElement('div');
	barFill.style.cssText =
		'width:4%;height:100%;background:#007acc;transition:width 140ms ease;';
	barWrap.appendChild(barFill);

	const statusEl = document.createElement('div');
	statusEl.textContent = 'Preparing Visual Studio Code...';
	statusEl.style.cssText = 'font-size:12px;color:#9da5b4;text-align:center;max-width:420px;';

	overlay.append(img, title, barWrap, statusEl);

	return {
		overlay,
		setProgress(ratio: number, status: string) {
			const pct = Math.max(4, Math.min(100, Math.round(ratio * 100)));
			barFill.style.width = `${pct}%`;
			statusEl.textContent = status;
		},
		setError(message: string) {
			barFill.style.background = '#f14c4c';
			barFill.style.width = '100%';
			statusEl.style.color = '#f48771';
			statusEl.textContent = message;
		},
	};
}

export async function launchVSCode(
	api: DesktopAPI,
	options: LaunchVSCodeOptions = {}
): Promise<DesktopWindow> {
	ensureRpcBridge(api);

	const resolvedIcon = options.icon || assetUrl(VSCODE_ICON_PATH);
	const sessionId = `vscode-${Date.now().toString(36)}-${sessionCounter++}`;
	const hosts = (window.__vibeosVscodeHosts ??= new Map<string, VscodeHostBridge>());

	let containerEl: HTMLDivElement | null = null;
	let closed = false;

	const win = api.openWindow({
		title: 'Visual Studio Code',
		appId: 'vscode',
		icon: resolvedIcon,
		width: 1120,
		height: 740,
		minWidth: 540,
		minHeight: 380,
		position: 'center',
		render: (desktopWin) => {
			const wrap = document.createElement('div');
			wrap.style.cssText = 'position:relative;width:100%;height:100%;background:#1e1e1e;overflow:hidden;';
			desktopWin.content.appendChild(wrap);
			containerEl = wrap;
			return () => {
				closed = true;
				hosts.delete(sessionId);
			};
		},
	});

	if (!containerEl) {
		return win;
	}

	const hostContainer: HTMLDivElement = containerEl;
	const loader = buildLoadingView(resolvedIcon);
	hostContainer.appendChild(loader.overlay);

	try {
		await ensureAssetsCached((ratio, status) => {
			if (!closed) loader.setProgress(ratio, status);
		});

		if (closed) return win;
		loader.setProgress(0.93, 'Activating VS Code Service Worker...');
		await ensureServiceWorker();

		if (closed) return win;
		loader.setProgress(0.98, 'Starting Visual Studio Code...');

		const folder = options.folder || '/home/user';
		const iframe = document.createElement('iframe');
		iframe.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#1e1e1e;';
		iframe.setAttribute('allow', 'clipboard-read; clipboard-write');

		hosts.set(sessionId, {
			folder,
			file: options.file,
			fs: fsPromises,
			openTerminal: (cwd?: string) => openTerminalAt(api, cwd ?? folder),
			openExternal: (url: string) => api.openBrowser(url),
			openFolder: (nextFolder: string, reuse?: boolean) => {
				if (reuse) {
					const entry = hosts.get(sessionId);
					if (entry) entry.folder = nextFolder;
					iframe.src = `${VSCODE_INDEX_PATH}?session=${encodeURIComponent(sessionId)}&t=${Date.now()}`;
				} else {
					void launchVSCode(api, { folder: nextFolder, icon: resolvedIcon });
				}
			},
			onReady: () => {
				loader.overlay.remove();
			},
		});

		iframe.src = `${VSCODE_INDEX_PATH}?session=${encodeURIComponent(sessionId)}`;
		hostContainer.appendChild(iframe);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.error('[vibeos-vscode] launch failed:', err);
		if (!closed) {
			loader.setError(`Failed to start Visual Studio Code: ${msg}`);
		}
	}

	return win;
}
