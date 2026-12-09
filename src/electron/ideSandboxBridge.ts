// Host-side Cross-Origin Site Isolation bridge for Electron IDEs.
// Launches each IDE inside an isolated origin iframe (Origin-Agent-Cluster: ?1)
// and bridges filesystem, window, terminal, browser, and portal RPCs over a MessagePort.
import { launchApplication } from '../dom/appRegistry';
import * as fsPromises from '../dom/fsPromises';
import { openShellTerminal } from '../dom/terminal';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import {
	registerPortalDesktopApi,
	registerPortalGuestFs,
	showPortalFileChooser,
	showPortalMessageBox,
	type PortalMessageBoxOptions,
} from '../vgtk/platform/xdgPortal';
import type { PortalFileChooserOptions } from '../vgtk/platform/choosers';

export type IsolatedIdeAppId = 'vscode' | 'cursor' | 'opencode' | 'antigravity' | 'claude';

export interface IsolatedIdeOptions {
	title: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	backgroundColor?: string;
	args?: readonly string[];
	folder?: string;
	file?: string;
}

export interface IdeRpcRequest {
	id: number;
	method: string;
	params?: Record<string, unknown>;
}

export interface IdeRpcResponse {
	id: number;
	result?: unknown;
	error?: {
		message: string;
		name?: string;
		code?: string;
	};
}

export interface IdeRunnerInitPayload {
	type: 'vibeos-ide-runner-init';
	sessionId: string;
	appId: IsolatedIdeAppId;
	options: {
		args: string[];
		folder?: string;
		file?: string;
		icon?: string;
	};
	theme: {
		dark: boolean;
	};
}

declare global {
	interface Window {
		__vibeosIdeSandboxOrigin?: string;
	}
}

const DEFAULT_PROD_SANDBOX_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const HELLO_TIMEOUT_MS = 6000;

let ideSessionSeq = 1;

function parseOrigin(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed.origin;
		}
	} catch {
		// Invalid URL override is ignored.
	}
	return null;
}

export function selectIdeSandboxOrigin(): string | null {
	if (typeof window === 'undefined' || typeof location === 'undefined') return null;
	const queryOverride = new URLSearchParams(location.search).get('ideSandboxOrigin');
	const parsedQuery = parseOrigin(queryOverride);
	if (parsedQuery) return parsedQuery;

	const globalOverride = parseOrigin(window.__vibeosIdeSandboxOrigin);
	if (globalOverride) return globalOverride;

	if (location.hostname === 'vibeos.fracit.al') {
		return DEFAULT_PROD_SANDBOX_ORIGIN;
	}
	return null;
}

function serializeError(err: unknown): { message: string; name?: string; code?: string } {
	if (err instanceof Error) {
		const withCode = err as Error & { code?: unknown };
		return {
			message: err.message,
			name: err.name,
			...(typeof withCode.code === 'string' ? { code: withCode.code } : {}),
		};
	}
	return { message: String(err) };
}

function openHostTerminal(api: DesktopAPI, cwd?: string): void {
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

async function handleRpcMethod(
	api: DesktopAPI,
	desktopWin: DesktopWindow,
	method: string,
	params: Record<string, unknown>
): Promise<{ result: unknown; transfer?: Transferable[] }> {
	switch (method) {
		case 'fs:stat': {
			const st = await fsPromises.stat(String(params.path));
			return { result: fsPromises.serializeStats(st) };
		}
		case 'fs:lstat': {
			const st = await fsPromises.lstat(String(params.path));
			return { result: fsPromises.serializeStats(st) };
		}
		case 'fs:readdir': {
			const opts = params.options as { withFileTypes?: boolean; recursive?: boolean } | undefined;
			if (opts?.withFileTypes) {
				const entries = await fsPromises.readdir(String(params.path), {
					withFileTypes: true,
					recursive: opts.recursive,
				});
				return { result: entries.map(fsPromises.serializeDirent) };
			}
			const names = await fsPromises.readdir(String(params.path), {
				withFileTypes: false,
				recursive: opts?.recursive,
			});
			return { result: names };
		}
		case 'fs:readFile': {
			const raw = await fsPromises.readFile(String(params.path));
			// Ensure the transferred ArrayBuffer matches the exact byte slice.
			const bytes =
				raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
					? raw
					: raw.slice();
			return { result: bytes, transfer: [bytes.buffer] };
		}
		case 'fs:writeFile': {
			const data = params.data as Uint8Array;
			const opts = params.options as { flag?: string; mode?: number } | undefined;
			await fsPromises.writeFile(String(params.path), data, opts);
			return { result: null };
		}
		case 'fs:appendFile': {
			const data = params.data as Uint8Array;
			const opts = params.options as { flag?: string; mode?: number } | undefined;
			await fsPromises.appendFile(String(params.path), data, opts);
			return { result: null };
		}
		case 'fs:mkdir': {
			const opts = params.options as { recursive?: boolean } | undefined;
			await fsPromises.mkdir(String(params.path), opts);
			return { result: null };
		}
		case 'fs:rm': {
			const opts = params.options as { recursive?: boolean; force?: boolean } | undefined;
			await fsPromises.rm(String(params.path), opts);
			return { result: null };
		}
		case 'fs:unlink': {
			await fsPromises.unlink(String(params.path));
			return { result: null };
		}
		case 'fs:rmdir': {
			const opts = params.options as { recursive?: boolean } | undefined;
			await fsPromises.rmdir(String(params.path), opts);
			return { result: null };
		}
		case 'fs:rename': {
			await fsPromises.rename(String(params.from), String(params.to));
			return { result: null };
		}
		case 'fs:realpath': {
			return { result: await fsPromises.realpath(String(params.path)) };
		}
		case 'fs:readlink': {
			return { result: await fsPromises.readlink(String(params.path)) };
		}
		case 'fs:symlink': {
			await fsPromises.symlink(String(params.target), String(params.path));
			return { result: null };
		}
		case 'fs:chmod': {
			await fsPromises.chmod(String(params.path), Number(params.mode));
			return { result: null };
		}
		case 'fs:access': {
			const mode = typeof params.mode === 'number' ? params.mode : undefined;
			await fsPromises.access(String(params.path), mode);
			return { result: null };
		}
		case 'fs:copyFile': {
			const mode = typeof params.mode === 'number' ? params.mode : undefined;
			await fsPromises.copyFile(String(params.from), String(params.to), mode);
			return { result: null };
		}
		case 'fs:truncate': {
			const length = typeof params.length === 'number' ? params.length : undefined;
			await fsPromises.truncate(String(params.path), length);
			return { result: null };
		}

		case 'window:setTitle': {
			const nextTitle = typeof params.title === 'string' ? params.title.trim() : '';
			if (nextTitle) desktopWin.setTitle(nextTitle);
			return { result: null };
		}
		case 'window:setIcon': {
			const nextIcon = typeof params.icon === 'string' ? params.icon.trim() : '';
			if (nextIcon) desktopWin.setIcon(nextIcon);
			return { result: null };
		}
		case 'window:focus': {
			desktopWin.focus();
			return { result: null };
		}
		case 'window:close': {
			desktopWin.close();
			return { result: null };
		}
		case 'window:minimize': {
			desktopWin.minimize();
			return { result: null };
		}
		case 'window:maximize': {
			if (!desktopWin.isMaximized()) desktopWin.toggleMaximize();
			return { result: null };
		}
		case 'window:unmaximize': {
			if (desktopWin.isMaximized()) desktopWin.toggleMaximize();
			return { result: null };
		}
		case 'window:toggleMaximize': {
			desktopWin.toggleMaximize();
			return { result: desktopWin.isMaximized() };
		}
		case 'window:isMaximized': {
			return { result: desktopWin.isMaximized() };
		}

		case 'host:openExternal': {
			const url = typeof params.url === 'string' ? params.url : '';
			if (url) {
				if (typeof api.openBrowser === 'function') {
					api.openBrowser(url);
				} else {
					api.openWebApp(url, url);
				}
			}
			return { result: null };
		}
		case 'host:openWebApp': {
			const title = typeof params.title === 'string' ? params.title : 'Web App';
			const url = typeof params.url === 'string' ? params.url : '';
			const icon = typeof params.icon === 'string' ? params.icon : undefined;
			const width = typeof params.width === 'number' ? params.width : undefined;
			const height = typeof params.height === 'number' ? params.height : undefined;
			if (url) {
				api.openWebApp(title, url, icon, width, height);
			}
			return { result: null };
		}
		case 'host:openTerminal': {
			const cwd = typeof params.cwd === 'string' ? params.cwd : undefined;
			openHostTerminal(api, cwd);
			return { result: null };
		}
		case 'host:showMessageBox': {
			registerPortalDesktopApi(api);
			registerPortalGuestFs(fsPromises);
			const opts = (params.options ?? { message: '' }) as PortalMessageBoxOptions;
			return { result: await showPortalMessageBox(opts) };
		}
		case 'host:showFileChooser': {
			registerPortalDesktopApi(api);
			registerPortalGuestFs(fsPromises);
			const opts = (params.options ?? {}) as Partial<PortalFileChooserOptions>;
			return { result: await showPortalFileChooser(opts) };
		}
		default:
			throw new Error(`Unknown IDE sandbox RPC method: ${method}`);
	}
}

export function launchIsolatedIde(
	api: DesktopAPI,
	appId: IsolatedIdeAppId,
	options: IsolatedIdeOptions,
	fallbackLocalLaunch: (api: DesktopAPI) => void | Promise<unknown>
): DesktopWindow | void {
	const sandboxOrigin = selectIdeSandboxOrigin();
	if (!sandboxOrigin) {
		void fallbackLocalLaunch(api);
		return;
	}

	const sessionId = `${appId}-${Date.now().toString(36)}-${ideSessionSeq++}`;
	const resolvedIcon = options.icon ? assetUrl(options.icon) : undefined;
	const bg = options.backgroundColor || '#1e1e1e';

	const iframeUrl = new URL('/', sandboxOrigin);
	iframeUrl.searchParams.set('vibeos_ide_runner', '1');
	iframeUrl.searchParams.set('app', appId);
	iframeUrl.searchParams.set('session', sessionId);
	iframeUrl.searchParams.set('hostOrigin', location.origin);

	const desktopWindow = api.openWindow({
		title: options.title,
		appId,
		icon: resolvedIcon,
		width: options.width ?? 1160,
		height: options.height ?? 740,
		minWidth: options.minWidth ?? 540,
		minHeight: options.minHeight ?? 380,
		position: 'center',
		resizable: true,
		render: (win) => {
			win.content.style.overflow = 'hidden';
			win.content.style.position = 'relative';
			win.content.style.background = bg;

			const iframe = document.createElement('iframe');
			iframe.className = 'vo-ide-sandbox-frame';
			iframe.dataset.ideApp = appId;
			iframe.dataset.ideSession = sessionId;
			iframe.style.cssText = `position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:${bg};`;
			iframe.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');

			const channel = new MessageChannel();
			let closed = false;
			let connected = false;
			let helloTimer = 0;

			const cleanup = (): void => {
				if (closed) return;
				closed = true;
				if (helloTimer) {
					window.clearTimeout(helloTimer);
					helloTimer = 0;
				}
				window.removeEventListener('message', onHelloMessage);
				channel.port1.onmessage = null;
				try {
					channel.port1.close();
				} catch {
					// Ignore already-closed port.
				}
			};

			const onPortMessage = (event: MessageEvent<IdeRpcRequest>): void => {
				if (closed) return;
				const msg = event.data;
				if (!msg || typeof msg.id !== 'number' || typeof msg.method !== 'string') return;
				const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
				void handleRpcMethod(api, win, msg.method, params)
					.then(({ result, transfer }) => {
						if (closed) return;
						const response: IdeRpcResponse = { id: msg.id, result };
						if (transfer && transfer.length > 0) {
							channel.port1.postMessage(response, transfer);
						} else {
							channel.port1.postMessage(response);
						}
					})
					.catch((err) => {
						if (closed) return;
						const response: IdeRpcResponse = {
							id: msg.id,
							error: serializeError(err),
						};
						channel.port1.postMessage(response);
					});
			};

			const onHelloMessage = (event: MessageEvent): void => {
				if (closed || connected) return;
				if (event.origin !== sandboxOrigin) return;
				if (event.source !== iframe.contentWindow) return;
				const data = event.data as { type?: unknown; sessionId?: unknown } | null;
				if (!data || data.type !== 'vibeos-ide-runner-hello' || data.sessionId !== sessionId) return;

				connected = true;
				if (helloTimer) {
					window.clearTimeout(helloTimer);
					helloTimer = 0;
				}
				window.removeEventListener('message', onHelloMessage);

				channel.port1.onmessage = onPortMessage;
				channel.port1.start();

				const initPayload: IdeRunnerInitPayload = {
					type: 'vibeos-ide-runner-init',
					sessionId,
					appId,
					options: {
						args: options.args ? [...options.args] : [],
						...(options.folder ? { folder: options.folder } : {}),
						...(options.file ? { file: options.file } : {}),
						...(options.icon ? { icon: options.icon } : {}),
					},
					theme: {
						dark: true,
					},
				};
				iframe.contentWindow?.postMessage(initPayload, sandboxOrigin, [channel.port2]);
			};

			window.addEventListener('message', onHelloMessage);

			helloTimer = window.setTimeout(() => {
				if (closed || connected) return;
				console.warn(
					`[ideSandbox] Isolated ${appId} runner at ${sandboxOrigin} did not respond within ${HELLO_TIMEOUT_MS}ms; falling back to in-process launch.`
				);
				cleanup();
				iframe.remove();
				win.close();
				void fallbackLocalLaunch(api);
			}, HELLO_TIMEOUT_MS);

			iframe.src = iframeUrl.toString();
			win.content.appendChild(iframe);

			return cleanup;
		},
	});

	return desktopWindow;
}
