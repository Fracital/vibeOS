import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { stompFetch } from './browser';
import { getKernel } from './kernel';
import { NtKernel } from '../nt/ntoskrnl';
import { X86HleKernel, type X86HleRunResult, type X86HleStepLoopHandle } from '../nt/x86hle/runner';
import { Win32HtmlRenderer } from '../nt/x86hle/htmlRenderer';
import { openWin32HtmlHelp } from '../nt/x86hle/htmlHelpViewer';
import {
	isCleanWin32Title,
	isHelperWin32Window,
	selectPrimaryWin32Window,
	WS_THICKFRAME,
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
			if (!primary) return;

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

			lastPrimaryThickFrame = isThickFrame;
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

			if (!isThickFrame && !isPureCanvas) {
				// Fixed-size Win32 apps (e.g. Calculator, Minesweeper): fit the host vibeOS window tightly to the guest client + menu bar.
				if (isFirstAppearance || guestSizeChanged) {
					const { frameW, frameH } = measureFrameChrome();
					win.setSize(clientW + frameW, clientH + menuBarH + frameH, { initial: isFirstAppearance });
				}
			} else if (isThickFrame && isFirstAppearance) {
				// Resizable Win32 apps (e.g. Notepad, Task Manager): immediately sync the host stage size into the guest.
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
								if (!disposed && renderer) {
									renderer.showMessageBox(event);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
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
						maxInstructionsPerFrame: 50_000,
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
			root.style.background = '#101010';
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
								if (!disposed && renderer) {
									renderer.showMessageBox(event);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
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
						maxInstructionsPerFrame: 2_000_000,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && hostSync.sawPrimaryWindow()) {
								win.close();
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
