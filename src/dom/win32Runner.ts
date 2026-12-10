import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { stompFetch } from './browser';
import { getKernel } from './kernel';
import { NtKernel } from '../nt/ntoskrnl';
import { X86HleKernel, type X86HleRunResult, type X86HleStepLoopHandle } from '../nt/x86hle/runner';
import {
	Win32HtmlRenderer,
	type Win32HtmlTheme,
	type Win32SecondaryWindowHost,
} from '../nt/x86hle/htmlRenderer';
import { openWin32HtmlHelp } from '../nt/x86hle/htmlHelpViewer';
import {
	isCleanWin32Title,
	isHelperWin32Window,
	selectPrimaryWin32Window,
	WS_THICKFRAME,
	type Win32FileDialogRequest,
	type Win32MessageBoxEvent,
	type Win32WindowSnapshot,
	type Win32WindowTreeSnapshot,
} from '../nt/x86hle/win32Hle';
import { createFetchWinNetTransport } from '../nt/x86hle/winNet';
import { extractWin2kBundle, extractWinXpBundle } from '../nt/x86hle/remoteDiskExtractor';

export interface BundledWin32AppExtraFile {
	url: string;
	name: string;
}

export interface BundledWin32AppSpec {
	id: string;
	title: string;
	exeUrl: string;
	exeName: string;
	extraFiles?: readonly BundledWin32AppExtraFile[];
	args?: readonly string[];
	cwd?: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	memoryMb?: number;
	maxMemoryMb?: number;
}

export interface Win2kAppSpec {
	id: string;
	title: string;
	exePath: string;
	companionPaths?: readonly string[];
	source?: 'winxp' | 'win2k';
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	cwd?: string;
	baseUrl?: string;
}

export type WinXpAppSpec = Win2kAppSpec;

function basenameOf(path: string): string {
	const normalized = path.replace(/\\/g, '/');
	const idx = normalized.lastIndexOf('/');
	return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

async function handleWin32FileDialog(
	ntKernel: NtKernel,
	req: Win32FileDialogRequest,
): Promise<string | null> {
	const { showPortalFileChooser } = await import('../vgtk/platform/xdgPortal');
	let currentFolder = '/home/user';
	if (req.initialDir) {
		try {
			const candidate = ntKernel.objectManager.windowsToPosix(req.initialDir);
			if (await ntKernel.fs.exists(candidate)) {
				const st = await ntKernel.fs.stat(candidate);
				if (st.isDirectory) currentFolder = candidate;
			}
		} catch {
			// Fall back to /home/user if initialDir cannot be resolved.
		}
	}

	const filters = req.filters.length > 0
		? req.filters.map((f) => ({ name: f.name, patterns: f.patterns }))
		: undefined;

	let currentName: string | undefined;
	if (req.mode === 'save') {
		let base = req.defaultFile ? basenameOf(req.defaultFile) : '';
		if (!base) {
			base = req.defaultExt ? `untitled.${req.defaultExt.replace(/^\./, '')}` : 'untitled.txt';
		} else if (req.defaultExt && !base.includes('.')) {
			base = `${base}.${req.defaultExt.replace(/^\./, '')}`;
		}
		currentName = base;
	}

	const res = await showPortalFileChooser({
		mode: req.mode,
		title: req.title || (req.mode === 'save' ? 'Save As' : 'Open'),
		currentFolder,
		...(currentName ? { currentName } : {}),
		...(filters ? { filters } : {}),
	});
	if (res.canceled || res.filePaths.length === 0) {
		return null;
	}

	const chosenPosix = res.filePaths[0];
	if (req.mode === 'save') {
		const slash = chosenPosix.lastIndexOf('/');
		const parentDir = slash > 0 ? chosenPosix.slice(0, slash) : '/';
		if (parentDir !== '/' && !(await ntKernel.fs.exists(parentDir))) {
			await ntKernel.fs.mkdir(parentDir, { recursive: true });
		}
	}
	return ntKernel.objectManager.posixToWindows(chosenPosix);
}

function quoteWinArg(arg: string): string {
	if (!/[\s"]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

function formatError(err: unknown): { summary: string; detail: string } {
	if (err instanceof Error) {
		return {
			summary: err.message || err.name || 'Unknown error',
			detail: err.stack && err.stack !== err.message ? err.stack : '',
		};
	}
	return { summary: String(err), detail: '' };
}

function getMessageBoxButtons(type: number): string[] {
	switch (type & 0x000f) {
		case 0x0001:
			return ['OK', 'Cancel'];
		case 0x0002:
			return ['Abort', 'Retry', 'Ignore'];
		case 0x0003:
			return ['Yes', 'No', 'Cancel'];
		case 0x0004:
			return ['Yes', 'No'];
		case 0x0005:
			return ['Retry', 'Cancel'];
		default:
			return ['OK'];
	}
}

function getMessageBoxIcon(type: number): string {
	switch (type & 0x00f0) {
		case 0x0010:
			return 'status/16/dialog-error.png';
		case 0x0030:
			return 'status/16/dialog-warning.png';
		case 0x0040:
			return 'status/16/dialog-information.png';
		default:
			return 'categories/16/applications-system.png';
	}
}

function openWin32MessageBox(
	api: DesktopAPI,
	event: Win32MessageBoxEvent,
	parentWin?: DesktopWindow,
): DesktopWindow {
	const text = event.text || '';
	const lines = text.split(/\r?\n/);
	const longestLine = lines.reduce((max, line) => Math.max(max, line.length), 0);
	const estimatedRows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 54)), 0);
	const width = Math.max(300, Math.min(460, Math.round(longestLine * 6.8 + 72)));
	const height = Math.max(138, Math.min(340, estimatedRows * 18 + 104));
	const buttons = getMessageBoxButtons(event.type);

	const dlgWin = api.openWindow({
		title: event.caption || 'Message',
		appId: 'win32-messagebox',
		icon: iconUrl(getMessageBoxIcon(event.type)),
		width,
		height,
		minWidth: 260,
		minHeight: 130,
		position: 'center',
		resizable: false,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-msgbox';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.background = '#ece9d8';
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';
			root.style.boxSizing = 'border-box';

			const body = document.createElement('div');
			body.style.flex = '1';
			body.style.padding = '16px 18px 12px 18px';
			body.style.overflow = 'auto';
			body.style.whiteSpace = 'pre-wrap';
			body.style.wordBreak = 'break-word';
			body.style.lineHeight = '1.4';
			body.style.userSelect = 'text';
			body.textContent = text;

			const footer = document.createElement('div');
			footer.style.display = 'flex';
			footer.style.justifyContent = 'flex-end';
			footer.style.alignItems = 'center';
			footer.style.gap = '8px';
			footer.style.padding = '10px 16px 12px 16px';
			footer.style.borderTop = '1px solid #d4d0c8';
			footer.style.background = '#e4e0d0';
			footer.style.flexShrink = '0';

			let firstBtn: HTMLButtonElement | null = null;
			for (let i = 0; i < buttons.length; i++) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.textContent = buttons[i];
				btn.style.minWidth = '74px';
				btn.style.height = '24px';
				btn.style.padding = '0 12px';
				btn.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
				btn.style.fontSize = '11px';
				btn.style.color = '#000000';
				btn.style.background = 'linear-gradient(180deg, #ffffff 0%, #ece9d8 85%, #dcd6c2 100%)';
				btn.style.border = i === 0 ? '1px solid #003c74' : '1px solid #7f9db9';
				btn.style.borderRadius = '3px';
				btn.style.cursor = 'pointer';
				btn.addEventListener('click', () => win.close());
				if (i === 0) firstBtn = btn;
				footer.appendChild(btn);
			}

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'Escape' || ev.key === 'Enter') {
					ev.preventDefault();
					ev.stopPropagation();
					win.close();
				}
			};
			root.tabIndex = -1;
			root.addEventListener('keydown', onKeyDown);

			root.append(body, footer);
			win.content.replaceChildren(root);

			queueMicrotask(() => {
				firstBtn?.focus();
			});

			return () => {
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
	if (parentWin) {
		dlgWin.setTransientFor(parentWin);
	}
	return dlgWin;
}

function measureDesktopFrameChrome(targetWin: DesktopWindow): { frameW: number; frameH: number } {
	const outerW = targetWin.element.offsetWidth;
	const outerH = targetWin.element.offsetHeight;
	const innerW = targetWin.content.clientWidth;
	const innerH = targetWin.content.clientHeight;
	const frameW = outerW > innerW && innerW > 0 ? outerW - innerW : 6;
	const frameH = outerH > innerH && innerH > 0 ? outerH - innerH : 33;
	return { frameW, frameH };
}

function createSecondaryDesktopWindowHost(
	api: DesktopAPI,
	parentWin: DesktopWindow,
	spec: { id: string; icon?: string },
	theme: Win32HtmlTheme,
	snap: Win32WindowSnapshot,
	onUserClose: () => void,
): Win32SecondaryWindowHost {
	const initClientW = Math.max(120, Math.round(snap.clientRect.right - snap.clientRect.left));
	const initClientH = Math.max(60, Math.round(snap.clientRect.bottom - snap.clientRect.top));
	const initMenuBarH = snap.menu && snap.menu.items.length > 0 ? 19 : 0;
	const isResizable = (snap.style & WS_THICKFRAME) !== 0;
	const initTitle = isCleanWin32Title(snap.text)
		? snap.text.trim()
		: (snap.text.trim() || 'Dialog');

	const hostContainer = document.createElement('div');
	hostContainer.className = `w32-desktop w32-theme-${theme} w32-embedded`;
	hostContainer.style.position = 'relative';
	hostContainer.style.width = '100%';
	hostContainer.style.height = '100%';
	hostContainer.style.overflow = 'hidden';

	let closingFromGuest = false;
	let closed = false;

	const dlgWin = api.openWindow({
		title: initTitle,
		appId: `${spec.id}-dialog`,
		icon: iconUrl(spec.icon ?? 'categories/16/applications-system.png'),
		width: initClientW + 6,
		height: initClientH + initMenuBarH + 33,
		minWidth: Math.min(initClientW, 160),
		minHeight: Math.min(initClientH + initMenuBarH, 80),
		position: 'center',
		resizable: isResizable,
		render: (win: DesktopWindow) => {
			win.content.replaceChildren(hostContainer);
			return () => {
				closed = true;
				if (!closingFromGuest) {
					onUserClose();
				}
			};
		},
	});
	dlgWin.setTransientFor(parentWin);

	return {
		container: hostContainer,
		setTitle(title: string): void {
			if (!closed && title.trim().length > 0) {
				dlgWin.setTitle(title.trim());
			}
		},
		setClientSize(width: number, height: number, menuBarHeight: number, initial: boolean): void {
			if (closed) return;
			const { frameW, frameH } = measureDesktopFrameChrome(dlgWin);
			const targetW = Math.max(120, Math.round(width)) + frameW;
			const targetH = Math.max(60, Math.round(height) + Math.max(0, Math.round(menuBarHeight))) + frameH;
			dlgWin.setSize(targetW, targetH, { initial });
		},
		focus(): void {
			if (!closed) {
				dlgWin.focus();
			}
		},
		close(): void {
			if (closed) return;
			closingFromGuest = true;
			closed = true;
			dlgWin.close();
		},
	};
}

function isAbortError(err: unknown): boolean {
	return err instanceof DOMException && err.name === 'AbortError';
}

interface HostWindowSyncController {
	attachKernel(kernel: X86HleKernel): void;
	onWindowTree(tree: Win32WindowTreeSnapshot): void;
	sawPrimaryWindow(): boolean;
	dispose(): void;
}

function createHostWindowSync(
	win: DesktopWindow,
	stage: HTMLElement,
	getRenderer: () => Win32HtmlRenderer | null,
	spec: { minWidth?: number; minHeight?: number },
): HostWindowSyncController {
	let activeKernel: X86HleKernel | null = null;
	let sawWindow = false;
	let lastPrimaryHwnd = 0;
	let lastPrimaryThickFrame = true;
	let lastPrimaryPureCanvas = false;
	let lastPrimaryExplicitSize = false;
	let lastGuestW = 0;
	let lastGuestH = 0;
	let lastMenuBarH = 0;
	let lastHintsKey = '';
	let lastSentHostW = 0;
	let lastSentHostH = 0;
	let resizePending = false;
	let queuedResize = false;
	let disposed = false;
	let resizeObserver: ResizeObserver | null = null;

	const measureFrameChrome = (): { frameW: number; frameH: number } => {
		const outerW = win.element.offsetWidth;
		const outerH = win.element.offsetHeight;
		const innerW = win.content.clientWidth;
		const innerH = win.content.clientHeight;
		const frameW = outerW > innerW && innerW > 0 ? outerW - innerW : 2;
		const frameH = outerH > innerH && innerH > 0 ? outerH - innerH : 32;
		return { frameW, frameH };
	};

	const pushStageSizeToGuest = (): void => {
		if (disposed || !activeKernel || !lastPrimaryThickFrame || lastPrimaryHwnd === 0) return;
		if (lastPrimaryPureCanvas && lastPrimaryExplicitSize) return;
		const rect = stage.getBoundingClientRect();
		const stageW = Math.round(rect.width);
		const stageH = Math.round(rect.height);
		if (stageW < 16 || stageH < 16) return;
		const menuBarH = getRenderer()?.getPrimaryMenuBarHeight() ?? lastMenuBarH;
		const targetW = Math.max(1, stageW);
		const targetH = Math.max(1, stageH - menuBarH);
		if (resizePending) {
			queuedResize = true;
			return;
		}
		if (targetW === lastSentHostW && targetH === lastSentHostH) return;
		if (targetW === lastGuestW && targetH === lastGuestH) return;
		lastSentHostW = targetW;
		lastSentHostH = targetH;
		resizePending = true;
		queuedResize = false;
		void activeKernel.resizePrimaryWindow(targetW, targetH).finally(() => {
			resizePending = false;
			if (queuedResize && !disposed) {
				queuedResize = false;
				pushStageSizeToGuest();
			}
		});
	};

	if (typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => {
			pushStageSizeToGuest();
		});
		resizeObserver.observe(stage);
	}

	return {
		attachKernel(kernel: X86HleKernel): void {
			activeKernel = kernel;
			pushStageSizeToGuest();
		},
		onWindowTree(tree: Win32WindowTreeSnapshot): void {
			const currentPrimary =
				lastPrimaryHwnd !== 0 ? tree.windows.find((w) => w.hwnd === lastPrimaryHwnd) : undefined;
			const keepCurrent =
				currentPrimary &&
				currentPrimary.visible &&
				currentPrimary.parentHwnd === 0 &&
				!isHelperWin32Window(currentPrimary);
			const primary = keepCurrent ? currentPrimary : selectPrimaryWin32Window(tree.windows);
			if (!primary) {
				if (sawWindow && tree.windows.length === 0 && !disposed) {
					win.close();
				}
				return;
			}

			const isFirstAppearance = !sawWindow || primary.hwnd !== lastPrimaryHwnd;
			sawWindow = true;
			lastPrimaryHwnd = primary.hwnd;

			const title = primary.text.trim();
			if (isCleanWin32Title(title)) {
				win.setTitle(title);
			}

			const clientW = Math.max(1, Math.round(primary.clientRect.right - primary.clientRect.left));
			const clientH = Math.max(1, Math.round(primary.clientRect.bottom - primary.clientRect.top));
			const menuBarH = primary.menu && primary.menu.items.length > 0 ? 19 : 0;
			const isThickFrame = (primary.style & WS_THICKFRAME) !== 0;
			const isPureCanvas = primary.children.length === 0;
			const guestSizeChanged = clientW !== lastGuestW || clientH !== lastGuestH || menuBarH !== lastMenuBarH;

			const hasExplicitSize = primary.hasExplicitSize === true;
			lastPrimaryThickFrame = isThickFrame;
			lastPrimaryPureCanvas = isPureCanvas;
			lastPrimaryExplicitSize = hasExplicitSize;
			lastGuestW = clientW;
			lastGuestH = clientH;
			lastMenuBarH = menuBarH;

			const minW = Math.max(
				120,
				Math.round(primary.minWidth ?? (isThickFrame || isPureCanvas ? (spec.minWidth ?? 240) : clientW)),
			);
			const minH = Math.max(
				80,
				Math.round(
					(primary.minHeight ?? (isThickFrame || isPureCanvas ? (spec.minHeight ?? 180) : clientH)) +
						menuBarH,
				),
			);
			const hintsKey = `${minW}x${minH}`;
			if (hintsKey !== lastHintsKey) {
				lastHintsKey = hintsKey;
				win.setGeometryHints({
					baseWidth: 0,
					baseHeight: 0,
					minWidth: minW,
					minHeight: minH,
					widthInc: 1,
					heightInc: 1,
				});
			}

			if (!isThickFrame || (isFirstAppearance && hasExplicitSize)) {
				// Fit the host vibeOS window tightly to the guest client + menu bar
				// for fixed-size apps and on first appearance of apps that specify
				// an explicit initial size (e.g. Solitaire, FreeCell, 3D Pinball, DOOM).
				if (isFirstAppearance || guestSizeChanged) {
					const { frameW, frameH } = measureFrameChrome();
					win.setSize(clientW + frameW, clientH + menuBarH + frameH, { initial: isFirstAppearance });
				}
			} else if (isThickFrame && isFirstAppearance) {
				// Resizable Win32 apps using CW_USEDEFAULT (e.g. Notepad): sync the host stage size into the guest.
				pushStageSizeToGuest();
			}
		},
		sawPrimaryWindow(): boolean {
			return sawWindow;
		},
		dispose(): void {
			disposed = true;
			queuedResize = false;
			if (resizeObserver) {
				resizeObserver.disconnect();
				resizeObserver = null;
			}
			activeKernel = null;
		},
	};
}

export function openEmulatedWin2kApp(
	api: DesktopAPI,
	spec: Win2kAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	return api.openWindow({
		title: spec.title,
		appId: spec.id,
		icon: iconUrl(spec.icon ?? 'categories/16/applications-system.png'),
		width: spec.width ?? 560,
		height: spec.height ?? 420,
		minWidth: spec.minWidth ?? 240,
		minHeight: spec.minHeight ?? 200,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.overflow = 'hidden';
			root.style.background = '#d4d0c8';
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';

			root.append(stage);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						win.setTitle(title.trim());
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(api, win, spec, 'win2k', snap, onUserClose);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			const hostSync = createHostWindowSync(win, stage, () => renderer, spec);
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			const stopRuntime = (): void => {
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const targetEl = document.createElement('div');
				targetEl.style.fontSize = '11px';
				targetEl.style.color = '#404040';
				targetEl.textContent = `Image path: ${spec.exePath}`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.borderTop = '1px solid #808080';
				msgEl.style.borderLeft = '1px solid #808080';
				msgEl.style.borderRight = '1px solid #ffffff';
				msgEl.style.borderBottom = '1px solid #ffffff';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) {
					lines.push('', 'stderr:', stderrChunks.join(''));
				}
				if (detail) {
					lines.push('', detail);
				}
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				root.replaceChildren(errorPane);
			};

			const fetchChunk = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				const response = await stompFetch(url, {
					headers: { 'Accept-Encoding': 'identity' },
					signal: abortController.signal,
				});
				if (!response.ok) {
					throw new Error(`HTTP ${response.status} ${response.statusText || ''} fetching ${url}`.trim());
				}
				return new Uint8Array(await response.arrayBuffer());
			};

			const boot = async (): Promise<void> => {
				try {
					const source = spec.source ?? 'winxp';
					const extractBundle = source === 'win2k' ? extractWin2kBundle : extractWinXpBundle;
					const [extracted, ntKernel] = await Promise.all([
						extractBundle(
							spec.exePath,
							spec.companionPaths ? [...spec.companionPaths] : undefined,
							{
								...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}),
								fetchChunk,
							},
						),
						getKernel().then(async (vibeKernel) => {
							const nk = new NtKernel(vibeKernel.fs);
							await nk.init();
							return nk;
						}),
					]);
					if (disposed || !renderer) return;

					const launchArgs = args.filter((a) => a.length > 0);
					const commandLine =
						launchArgs.length > 0
							? [extracted.exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: extracted.exeName;

					const hleKernel = new X86HleKernel({
						kernel: ntKernel,
						commandLine,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								renderer.renderWindowTree(tree);
								hostSync.onWindowTree(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
							},
							onMessageBox: (event) => {
								if (!disposed) {
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: extracted.exeName,
						files: extracted.files,
						args: launchArgs.length > 0 ? [...launchArgs] : undefined,
						cwd: spec.cwd ?? (source === 'win2k' ? 'C:\\WINNT\\system32' : 'C:\\WINDOWS\\system32'),
					});
					if (disposed || !renderer) return;

					detachRenderer = renderer.attachToKernel(hleKernel);
					hostSync.attachKernel(hleKernel);
					hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
					renderer.focusPrimaryWindow();

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 500_000,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && hostSync.sawPrimaryWindow()) {
								const hasVisibleWin =
									selectPrimaryWin32Window(hleKernel.getWindowTreeSnapshot().windows) !== null;
								if (!hasVisibleWin) {
									win.close();
								}
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${extracted.exeName} exited with code ${result.exitCode}\n\n${extra}`
									: `${extracted.exeName} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${spec.title} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${extracted.exeName}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${spec.title}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

export function openEmulatedWinXpApp(
	api: DesktopAPI,
	spec: WinXpAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	let companionPaths = spec.companionPaths;
	if (
		spec.exePath.toLowerCase().endsWith('/pinball.exe') &&
		(!companionPaths || companionPaths.length === 0)
	) {
		companionPaths = [
			'Program Files/Windows NT/Pinball/WAVEMIX.INF',
			'Program Files/Windows NT/Pinball/PINBALL.DAT',
			'Program Files/Windows NT/Pinball/TABLE.BMP',
		];
	}
	return openEmulatedWin2kApp(api, { ...spec, companionPaths, source: spec.source ?? 'winxp' }, args);
}

export function openBundledWin32App(
	api: DesktopAPI,
	spec: BundledWin32AppSpec,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const exeBasename = basenameOf(spec.exeName);
	const defaultDirName = exeBasename.replace(/\.exe$/i, '') || 'app';
	const mountCwd = spec.cwd ?? `C:\\${defaultDirName}`;

	return api.openWindow({
		title: spec.title,
		appId: spec.id,
		icon: iconUrl(spec.icon ?? 'categories/24/applications-games.png'),
		width: spec.width ?? 660,
		height: spec.height ?? 470,
		minWidth: spec.minWidth ?? 320,
		minHeight: spec.minHeight ?? 240,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.overflow = 'hidden';
			root.style.background = '#000000';
			root.style.color = '#f0f0f0';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';
			stage.style.background = '#000000';

			root.append(stage);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						win.setTitle(title.trim());
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(api, win, spec, 'win2k', snap, onUserClose);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			const hostSync = createHostWindowSync(win, stage, () => renderer, spec);
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			const stopRuntime = (): void => {
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const targetEl = document.createElement('div');
				targetEl.style.fontSize = '11px';
				targetEl.style.color = '#404040';
				targetEl.textContent = `Asset URL: ${spec.exeUrl}`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.borderTop = '1px solid #808080';
				msgEl.style.borderLeft = '1px solid #808080';
				msgEl.style.borderRight = '1px solid #ffffff';
				msgEl.style.borderBottom = '1px solid #ffffff';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) {
					lines.push('', 'stderr:', stderrChunks.join(''));
				}
				if (detail) {
					lines.push('', detail);
				}
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				root.replaceChildren(errorPane);
			};

			const fetchStaticAsset = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				const res = await fetch(url, { signal: abortController.signal });
				if (!res.ok) {
					throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${url}`.trim());
				}
				if (url.endsWith('.gz')) {
					if (!res.body) {
						throw new Error(`Empty response body while decompressing ${url}`);
					}
					const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
					return new Uint8Array(buf);
				}
				return new Uint8Array(await res.arrayBuffer());
			};

			const boot = async (): Promise<void> => {
				try {
					const extraList = spec.extraFiles ?? [];
					const [exeBytes, extraEntries, ntKernel] = await Promise.all([
						fetchStaticAsset(spec.exeUrl),
						Promise.all(
							extraList.map(async (extra) => [extra.name, await fetchStaticAsset(extra.url)] as const),
						),
						getKernel().then(async (vibeKernel) => {
							const nk = new NtKernel(vibeKernel.fs);
							await nk.init();
							return nk;
						}),
					]);
					if (disposed || !renderer) return;

					const files: Record<string, Uint8Array> = { [exeBasename]: exeBytes };
					for (const [name, data] of extraEntries) {
						files[name] = data;
					}

					const launchArgs = [...(spec.args ?? []), ...extraArgs].filter((a) => a.length > 0);
					const exeWinPath = `${mountCwd.replace(/\\+$/, '')}\\${exeBasename}`;
					const commandLine =
						launchArgs.length > 0
							? [quoteWinArg(exeWinPath), ...launchArgs.map(quoteWinArg)].join(' ')
							: quoteWinArg(exeWinPath);

					const hleKernel = new X86HleKernel({
						kernel: ntKernel,
						commandLine,
						memoryMb: spec.memoryMb ?? 48,
						maxMemoryMb: spec.maxMemoryMb ?? 128,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								renderer.renderWindowTree(tree);
								hostSync.onWindowTree(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
							},
							onMessageBox: (event) => {
								if (!disposed) {
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: exeBasename,
						files,
						args: launchArgs.length > 0 ? launchArgs : undefined,
						cwd: mountCwd,
					});
					if (disposed || !renderer) return;

					detachRenderer = renderer.attachToKernel(hleKernel);
					hostSync.attachKernel(hleKernel);
					hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
					renderer.focusPrimaryWindow();

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 8_000_000,
						maxWallMs: 14,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && hostSync.sawPrimaryWindow()) {
								const hasVisibleWin =
									selectPrimaryWin32Window(hleKernel.getWindowTreeSnapshot().windows) !== null;
								if (!hasVisibleWin) {
									win.close();
								}
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${exeBasename} exited with code ${result.exitCode}\n\n${extra}`
									: `${exeBasename} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${spec.title} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${exeBasename}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${spec.title}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				abortController.abort();
				stopRuntime();
			};
		},
	});
}
