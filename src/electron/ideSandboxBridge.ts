// Host-side Cross-Origin Site Isolation bridge for Electron IDEs.
// Launches each IDE inside an isolated origin iframe (Origin-Agent-Cluster: ?1)
// and bridges filesystem, window, terminal, browser, and portal RPCs over a MessagePort.
import { launchApplication } from '../dom/appRegistry';
import * as fsPromises from '../dom/fsPromises';
import { getKernel, KERNEL_HOME, KERNEL_SHELL, type KernelProcess } from '../dom/kernel';
import { openShellTerminal } from '../dom/terminal';
import { registerTerminalPort, TerminalPtyPort } from '../dom/terminalPty';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import {
	registerPortalDesktopApi,
	registerPortalGuestFs,
	showPortalFileChooser,
	showPortalMessageBox,
	type PortalMessageBoxOptions,
} from '../vgtk/platform/xdgPortal';
import type { PortalFileChooserOptions } from '../vgtk/platform/choosers';
import { listPuterModels, puterChat, type PuterChatOptions } from './puterAiBackend';

export type IsolatedIdeAppId = 'vscode' | 'cursor' | 'opencode' | 'antigravity' | 'claude';

export interface IsolatedIdeOptions {
	title: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	backgroundColor?: string;
	frameless?: boolean;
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

export type IdeHostEvent =
	| {
			event: 'window-state-changed';
			maximized: boolean;
			focused: boolean;
	  }
	| {
			event: 'pty-data';
			ptyId: number;
			data: string;
	  }
	| {
			event: 'pty-exit';
			ptyId: number;
			exitCode: number;
	  }
	| {
			event: 'puter-chat-chunk';
			streamId: number;
			chunk: string;
	  };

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

interface RemoteDragSession {
	startLeft: number;
	startTop: number;
	startWidth: number;
	startHeight: number;
	anchorDx: number;
	anchorDy: number;
	dragging: boolean;
}

interface HostPtySession {
	ptyId: number;
	process: KernelProcess | null;
	transport: TerminalPtyPort | null;
	releaseTransport: (() => void) | null;
	exited: boolean;
}

interface HostWindowRpcState {
	dragSession: RemoteDragSession | null;
	ptySessions: Map<number, HostPtySession>;
	nextPtyId: number;
	postEvent: (ev: IdeHostEvent) => void;
}

function shutdownHostPtySession(rpcState: HostWindowRpcState, ptyId: number, notifyExit = false): void {
	const session = rpcState.ptySessions.get(ptyId);
	if (!session) return;
	rpcState.ptySessions.delete(ptyId);
	if (session.exited) return;
	session.exited = true;
	session.releaseTransport?.();
	session.releaseTransport = null;
	session.transport = null;
	try {
		session.process?.kill();
	} catch {
		// Ignore kill errors on already-exited processes.
	}
	session.process = null;
	if (notifyExit) {
		rpcState.postEvent({ event: 'pty-exit', ptyId, exitCode: 0 });
	}
}

async function handleRpcMethod(
	api: DesktopAPI,
	desktopWin: DesktopWindow,
	rpcState: HostWindowRpcState,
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

		case 'shell:exec': {
			const command = typeof params.command === 'string' ? params.command : '';
			const cwd =
				typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : '/home/user';
			const kernel = await getKernel();
			const res = await kernel.exec(command, { cwd });
			return {
				result: {
					stdout: res.stdout,
					stderr: res.stderr,
					exitCode: res.exitCode,
				},
			};
		}

		case 'pty:spawn': {
			const executable =
				typeof params.executable === 'string' && params.executable.trim()
					? params.executable.trim()
					: KERNEL_SHELL;
			const args = Array.isArray(params.args) ? params.args.map((a) => String(a)) : [];
			let cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : KERNEL_HOME;
			const cols = typeof params.cols === 'number' && params.cols > 0 ? Math.floor(params.cols) : 80;
			const rows = typeof params.rows === 'number' && params.rows > 0 ? Math.floor(params.rows) : 24;

			const kernel = await getKernel();
			let proc: KernelProcess;
			try {
				proc = await kernel.spawn(executable, args, {
					cwd,
					pty: { cols, rows },
				});
			} catch {
				cwd = KERNEL_HOME;
				proc = await kernel.spawn(KERNEL_SHELL, [], {
					cwd: KERNEL_HOME,
					pty: { cols, rows },
				});
			}

			const ptyId = rpcState.nextPtyId++;
			const session: HostPtySession = {
				ptyId,
				process: proc,
				transport: null,
				releaseTransport: null,
				exited: false,
			};
			rpcState.ptySessions.set(ptyId, session);

			const streamDecoder = new TextDecoder();
			const emitChunk = (chunk: string): void => {
				if (!chunk || session.exited) return;
				rpcState.postEvent({ event: 'pty-data', ptyId, data: chunk });
			};

			const master = proc.master;
			if (master) {
				const transport = new TerminalPtyPort(
					{
						write: (bytes) => master.masterWrite(bytes),
						resize: (size) => master.resize(size.columns, size.rows),
						output: (bytes) => emitChunk(streamDecoder.decode(bytes, { stream: true })),
						error: (error) => emitChunk(`\r\n[Terminal transport error: ${String(error)}]\r\n`),
					},
					{ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 }
				);
				session.transport = transport;
				session.releaseTransport = registerTerminalPort(proc.pid, transport);
				master.onMasterData((bytes) => {
					emitChunk(streamDecoder.decode(bytes, { stream: true }));
				});
			} else {
				const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
					const reader = stream.getReader();
					const dec = new TextDecoder();
					try {
						for (;;) {
							const { done, value } = await reader.read();
							if (done) break;
							if (value?.length) {
								emitChunk(dec.decode(value, { stream: true }).replace(/\r?\n/g, '\r\n'));
							}
						}
					} catch {
						// Ignore stream close errors.
					}
				};
				void pump(proc.stdout);
				void pump(proc.stderr);
			}

			void proc.exit
				.then((code) => {
					if (session.exited) return;
					session.exited = true;
					session.releaseTransport?.();
					session.releaseTransport = null;
					session.transport = null;
					session.process = null;
					rpcState.ptySessions.delete(ptyId);
					rpcState.postEvent({ event: 'pty-exit', ptyId, exitCode: typeof code === 'number' ? code : 0 });
				})
				.catch(() => {
					if (session.exited) return;
					session.exited = true;
					session.releaseTransport?.();
					session.releaseTransport = null;
					session.transport = null;
					session.process = null;
					rpcState.ptySessions.delete(ptyId);
					rpcState.postEvent({ event: 'pty-exit', ptyId, exitCode: 1 });
				});

			return {
				result: {
					ptyId,
					pid: proc.pid,
					cwd,
				},
			};
		}

		case 'pty:write': {
			const ptyId = Number(params.ptyId);
			const session = rpcState.ptySessions.get(ptyId);
			if (!session || session.exited) return { result: null };
			const raw = params.data;
			const bytes =
				raw instanceof Uint8Array
					? raw
					: typeof raw === 'string'
						? new TextEncoder().encode(raw)
						: null;
			if (!bytes || bytes.byteLength === 0) return { result: null };
			if (session.transport) {
				session.transport.write(bytes);
			} else if (session.process) {
				void session.process.stdin.write(bytes).catch(() => {});
			}
			return { result: null };
		}

		case 'pty:resize': {
			const ptyId = Number(params.ptyId);
			const session = rpcState.ptySessions.get(ptyId);
			if (!session || session.exited) return { result: null };
			const cols = typeof params.cols === 'number' && params.cols > 0 ? Math.floor(params.cols) : 80;
			const rows = typeof params.rows === 'number' && params.rows > 0 ? Math.floor(params.rows) : 24;
			const pixelWidth = typeof params.pixelWidth === 'number' ? Math.floor(params.pixelWidth) : 0;
			const pixelHeight = typeof params.pixelHeight === 'number' ? Math.floor(params.pixelHeight) : 0;
			session.transport?.resize({ columns: cols, rows, pixelWidth, pixelHeight });
			return { result: null };
		}

		case 'pty:kill': {
			const ptyId = Number(params.ptyId);
			const signal = typeof params.signal === 'string' ? params.signal : '';
			const session = rpcState.ptySessions.get(ptyId);
			if (!session || session.exited) return { result: null };
			if (signal === 'SIGINT') {
				session.transport?.write(new Uint8Array([3]));
			} else {
				shutdownHostPtySession(rpcState, ptyId, true);
			}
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
		case 'window:dragStart': {
			desktopWin.focus();
			rpcState.dragSession = {
				startLeft: desktopWin.element.offsetLeft,
				startTop: desktopWin.element.offsetTop,
				startWidth: desktopWin.element.offsetWidth,
				startHeight: desktopWin.element.offsetHeight,
				anchorDx: 0,
				anchorDy: 0,
				dragging: false,
			};
			return { result: null };
		}
		case 'window:dragMove': {
			const drag = rpcState.dragSession;
			if (!drag) return { result: null };
			const dx = typeof params.dx === 'number' && Number.isFinite(params.dx) ? params.dx : 0;
			const dy = typeof params.dy === 'number' && Number.isFinite(params.dy) ? params.dy : 0;
			if (!drag.dragging) {
				if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return { result: null };
				drag.dragging = true;
				if (desktopWin.isMaximized()) {
					desktopWin.toggleMaximize();
					drag.startLeft = desktopWin.element.offsetLeft;
					drag.startTop = desktopWin.element.offsetTop;
					drag.startWidth = desktopWin.element.offsetWidth;
					drag.startHeight = desktopWin.element.offsetHeight;
					drag.anchorDx = dx;
					drag.anchorDy = dy;
				}
			}
			const nextX = drag.startLeft + (dx - drag.anchorDx);
			const nextY = drag.startTop + (dy - drag.anchorDy);
			desktopWin.setBounds(nextX, nextY, drag.startWidth, drag.startHeight);
			return { result: null };
		}
		case 'window:dragEnd': {
			rpcState.dragSession = null;
			return { result: null };
		}
		case 'window:titlebarDblClick': {
			desktopWin.toggleMaximize();
			return { result: desktopWin.isMaximized() };
		}
		case 'window:moveBy': {
			const dx = typeof params.dx === 'number' && Number.isFinite(params.dx) ? params.dx : 0;
			const dy = typeof params.dy === 'number' && Number.isFinite(params.dy) ? params.dy : 0;
			if (typeof desktopWin.moveBy === 'function') {
				desktopWin.moveBy(dx, dy);
			} else if (!desktopWin.isMaximized()) {
				desktopWin.setBounds(
					desktopWin.element.offsetLeft + dx,
					desktopWin.element.offsetTop + dy,
					desktopWin.element.offsetWidth,
					desktopWin.element.offsetHeight
				);
			}
			return { result: null };
		}
		case 'window:setBounds': {
			const x = typeof params.x === 'number' && Number.isFinite(params.x) ? params.x : desktopWin.element.offsetLeft;
			const y = typeof params.y === 'number' && Number.isFinite(params.y) ? params.y : desktopWin.element.offsetTop;
			const width = typeof params.width === 'number' && Number.isFinite(params.width) ? params.width : desktopWin.element.offsetWidth;
			const height = typeof params.height === 'number' && Number.isFinite(params.height) ? params.height : desktopWin.element.offsetHeight;
			desktopWin.setBounds(x, y, width, height);
			return { result: null };
		}
		case 'window:setFrameless': {
			const next = Boolean(params.frameless);
			desktopWin.element.classList.toggle('vo-window-chrome', next);
			desktopWin.element.classList.toggle('vo-window-frameless', next);
			return { result: null };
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
		case 'puter:chat': {
			const messagesOrPrompt = params.messagesOrPrompt as
				| string
				| ReadonlyArray<{ role: string; content: unknown }>;
			const rawOpts = (params.options && typeof params.options === 'object'
				? params.options
				: {}) as Record<string, unknown>;
			const streamId =
				typeof params.streamId === 'number' && params.streamId > 0 ? params.streamId : 0;
			const chatOpts: PuterChatOptions = {
				...(typeof rawOpts.model === 'string' ? { model: rawOpts.model } : {}),
				...(typeof rawOpts.stream === 'boolean' ? { stream: rawOpts.stream } : {}),
				...(typeof rawOpts.temperature === 'number' ? { temperature: rawOpts.temperature } : {}),
				...(typeof rawOpts.maxTokens === 'number' ? { maxTokens: rawOpts.maxTokens } : {}),
				...(typeof rawOpts.enableTools === 'boolean' ? { enableTools: rawOpts.enableTools } : {}),
				...(typeof rawOpts.cwd === 'string' ? { cwd: rawOpts.cwd } : {}),
				...(streamId > 0
					? {
							onChunk: (chunk: string) => {
								rpcState.postEvent({ event: 'puter-chat-chunk', streamId, chunk });
							},
						}
					: {}),
			};
			const text = await puterChat(messagesOrPrompt, chatOpts);
			return { result: text };
		}
		case 'puter:listModels': {
			const forceRefresh = Boolean(params.forceRefresh);
			const models = await listPuterModels(forceRefresh);
			return { result: models };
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
		...(options.frameless ? { frameless: true } : {}),
		render: (win) => {
			win.content.style.overflow = 'hidden';
			win.content.style.position = 'relative';
			win.content.style.background = bg;
			const isFramedWindowsHost =
				Boolean(win.element.classList?.contains('vbe-win') || win.element.classList?.contains('vbe-window')) &&
				!win.element.classList?.contains('vbe-frameless');
			if (options.frameless && !isFramedWindowsHost) {
				win.element.style.background = bg;
			}

			const iframe = document.createElement('iframe');
			iframe.className = 'vo-ide-sandbox-frame';
			iframe.dataset.ideApp = appId;
			iframe.dataset.ideSession = sessionId;
			iframe.style.cssText = `position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:${bg};`;
			iframe.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');

			const channel = new MessageChannel();
			let stopStateWatch: (() => void) | null = null;
			let closed = false;
			let connected = false;
			let helloTimer = 0;

			const postHostEvent = (payload: IdeHostEvent): void => {
				if (closed || !connected) return;
				try {
					channel.port1.postMessage(payload);
				} catch {
					// Ignore closed port.
				}
			};

			const rpcState: HostWindowRpcState = {
				dragSession: null,
				ptySessions: new Map<number, HostPtySession>(),
				nextPtyId: 1,
				postEvent: postHostEvent,
			};

			const cleanup = (): void => {
				if (closed) return;
				closed = true;
				rpcState.dragSession = null;
				for (const ptyId of [...rpcState.ptySessions.keys()]) {
					shutdownHostPtySession(rpcState, ptyId, false);
				}
				if (stopStateWatch) {
					stopStateWatch();
					stopStateWatch = null;
				}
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
				const fireAndForget = msg.id === 0;
				void handleRpcMethod(api, win, rpcState, msg.method, params)
					.then(({ result, transfer }) => {
						if (closed || fireAndForget) return;
						const response: IdeRpcResponse = { id: msg.id, result };
						if (transfer && transfer.length > 0) {
							channel.port1.postMessage(response, transfer);
						} else {
							channel.port1.postMessage(response);
						}
					})
					.catch((err) => {
						if (closed || fireAndForget) return;
						const response: IdeRpcResponse = {
							id: msg.id,
							error: serializeError(err),
						};
						channel.port1.postMessage(response);
					});
			};

			const pushWindowState = (maximized: boolean, focused: boolean): void => {
				if (closed || !connected) return;
				const payload: IdeHostEvent = {
					event: 'window-state-changed',
					maximized,
					focused,
				};
				try {
					channel.port1.postMessage(payload);
				} catch {
					// Ignore closed port.
				}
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

				if (typeof win.onStateChange === 'function') {
					stopStateWatch = win.onStateChange(({ maximized, focused }) => {
						pushWindowState(maximized, focused);
					});
				}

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
				pushWindowState(win.isMaximized(), win.isFocused?.() ?? true);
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
