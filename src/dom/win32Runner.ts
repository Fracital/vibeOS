import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { stompFetch } from './browser';
import { getKernel } from './kernel';
import { NtKernel } from '../nt/ntoskrnl';
import { X86HleKernel, type X86HleRunResult, type X86HleStepLoopHandle } from '../nt/x86hle/runner';
import { Win32HtmlRenderer } from '../nt/x86hle/htmlRenderer';
import type { Win32WindowTreeSnapshot } from '../nt/x86hle/win32Hle';
import { createFetchWinNetTransport } from '../nt/x86hle/winNet';
import { extractWin2kBundle } from '../nt/x86hle/remoteDiskExtractor';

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
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	cwd?: string;
	baseUrl?: string;
}

function basenameOf(path: string): string {
	const normalized = path.replace(/\\/g, '/');
	const idx = normalized.lastIndexOf('/');
	return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function quoteWinArg(arg: string): string {
	if (!/[\s"]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

function formatByteCount(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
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

export function openEmulatedWin2kApp(
	api: DesktopAPI,
	spec: Win2kAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	const exeBasename = basenameOf(spec.exePath);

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
			stage.style.display = 'none';

			const loadingPane = document.createElement('div');
			loadingPane.style.flex = '1';
			loadingPane.style.display = 'flex';
			loadingPane.style.flexDirection = 'column';
			loadingPane.style.alignItems = 'center';
			loadingPane.style.justifyContent = 'center';
			loadingPane.style.padding = '20px';
			loadingPane.style.gap = '8px';
			loadingPane.style.textAlign = 'center';

			const loadingTitle = document.createElement('div');
			loadingTitle.style.fontWeight = '700';
			loadingTitle.textContent = `Loading ${exeBasename} from Windows 2000 disk image...`;

			const loadingDetail = document.createElement('div');
			loadingDetail.style.color = '#404040';
			loadingDetail.style.fontSize = '11px';
			loadingDetail.style.maxWidth = '100%';
			loadingDetail.style.wordBreak = 'break-word';
			loadingDetail.textContent = `Streaming ${spec.exePath} over Wisp relay`;

			loadingPane.append(loadingTitle, loadingDetail);
			root.append(loadingPane, stage);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			let renderer: Win32HtmlRenderer | null = null;
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			let sawWindow = false;
			const stderrChunks: string[] = [];

			const stopRuntime = (): void => {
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

			const syncWindowTitle = (tree: Win32WindowTreeSnapshot): void => {
				if (tree.windows.length > 0) {
					sawWindow = true;
				}
				const primary = tree.windows.find((w) => w.visible && w.text.trim().length > 0) ?? tree.windows[0];
				if (primary && primary.text.trim().length > 0) {
					win.setTitle(primary.text.trim());
				}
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
					const extracted = await extractWin2kBundle(
						spec.exePath,
						spec.companionPaths ? [...spec.companionPaths] : undefined,
						{
							baseUrl: spec.baseUrl,
							fetchChunk,
							onProgress: (loadedBytes, detail) => {
								if (disposed) return;
								loadingDetail.textContent = detail
									? `${detail} (${formatByteCount(loadedBytes)})`
									: `Streamed ${formatByteCount(loadedBytes)}`;
							},
						},
					);
					if (disposed) return;

					loadingDetail.textContent = `Initializing Win32 HLE runtime for ${extracted.exeName}...`;
					const vibeKernel = await getKernel();
					if (disposed) return;

					const ntKernel = new NtKernel(vibeKernel.fs);
					await ntKernel.init();
					if (disposed) return;

					const launchArgs = args.filter((a) => a.length > 0);
					const commandLine =
						launchArgs.length > 0
							? [extracted.exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: extracted.exeName;

					renderer = new Win32HtmlRenderer(stage, {
						theme: 'win2k',
						autoInjectStyles: true,
						enableAudio: true,
					});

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
								syncWindowTitle(tree);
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
						cwd: spec.cwd ?? 'C:\\WINNT\\system32',
					});
					if (disposed) return;

					loadingPane.remove();
					stage.style.display = 'block';
					detachRenderer = renderer.attachToKernel(hleKernel);

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 50_000,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && sawWindow) {
								win.close();
								return;
							}
							if (result.exitCode !== 0 || !sawWindow) {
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
			stage.style.display = 'none';

			const loadingPane = document.createElement('div');
			loadingPane.style.flex = '1';
			loadingPane.style.display = 'flex';
			loadingPane.style.flexDirection = 'column';
			loadingPane.style.alignItems = 'center';
			loadingPane.style.justifyContent = 'center';
			loadingPane.style.padding = '20px';
			loadingPane.style.gap = '8px';
			loadingPane.style.textAlign = 'center';

			const loadingTitle = document.createElement('div');
			loadingTitle.style.fontWeight = '700';
			loadingTitle.textContent = `Loading ${spec.title}...`;

			const loadingDetail = document.createElement('div');
			loadingDetail.style.color = '#b8b8b8';
			loadingDetail.style.fontSize = '11px';
			loadingDetail.style.maxWidth = '100%';
			loadingDetail.style.wordBreak = 'break-word';
			loadingDetail.textContent = `Fetching ${exeBasename}...`;

			loadingPane.append(loadingTitle, loadingDetail);
			root.append(loadingPane, stage);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			let renderer: Win32HtmlRenderer | null = null;
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			let sawWindow = false;
			const stderrChunks: string[] = [];

			const stopRuntime = (): void => {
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

			const syncWindowTitle = (tree: Win32WindowTreeSnapshot): void => {
				if (tree.windows.length > 0) {
					sawWindow = true;
				}
				const primary = tree.windows.find((w) => w.visible && w.text.trim().length > 0) ?? tree.windows[0];
				if (primary && primary.text.trim().length > 0) {
					win.setTitle(primary.text.trim());
				}
			};

			const fetchStaticAsset = async (url: string, label: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				if (!disposed) {
					loadingDetail.textContent = `Fetching ${label}...`;
				}
				const res = await fetch(url, { signal: abortController.signal });
				if (!res.ok) {
					throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${url}`.trim());
				}
				if (url.endsWith('.gz')) {
					if (!disposed) {
						loadingDetail.textContent = `Decompressing ${label}...`;
					}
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
					const files: Record<string, Uint8Array> = {};
					files[exeBasename] = await fetchStaticAsset(spec.exeUrl, exeBasename);
					if (disposed) return;

					if (spec.extraFiles) {
						for (const extra of spec.extraFiles) {
							const data = await fetchStaticAsset(extra.url, extra.name);
							if (disposed) return;
							files[extra.name] = data;
						}
					}

					loadingDetail.textContent = `Initializing Win32 HLE runtime for ${exeBasename}...`;
					const vibeKernel = await getKernel();
					if (disposed) return;

					const ntKernel = new NtKernel(vibeKernel.fs);
					await ntKernel.init();
					if (disposed) return;

					const launchArgs = [...(spec.args ?? []), ...extraArgs].filter((a) => a.length > 0);
					const exeWinPath = `${mountCwd.replace(/\\+$/, '')}\\${exeBasename}`;
					const commandLine =
						launchArgs.length > 0
							? [quoteWinArg(exeWinPath), ...launchArgs.map(quoteWinArg)].join(' ')
							: quoteWinArg(exeWinPath);

					renderer = new Win32HtmlRenderer(stage, {
						theme: 'win2k',
						autoInjectStyles: true,
						enableAudio: true,
					});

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
								syncWindowTitle(tree);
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
					if (disposed) return;

					loadingPane.remove();
					stage.style.display = 'block';
					detachRenderer = renderer.attachToKernel(hleKernel);

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 200_000,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && sawWindow) {
								win.close();
								return;
							}
							if (result.exitCode !== 0 || !sawWindow) {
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
