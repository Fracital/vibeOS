import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { openVibeosApp } from './appRegistry';
import { stompFetch } from './browser';
import { getKernel } from './kernel';
import {
	recordWin32NetworkTransfer,
	registerLiveWin32Process,
	win32SystemProvider,
	type LiveWin32ProcessHandle,
} from './win32ProcessRegistry';
import { NtKernel } from '../nt/ntoskrnl';
import type { NtFsLike } from '../nt/types';
import {
	ensureCatalogBinary,
	getDefaultPrefixManager,
	getPrefixPath,
	loadPrefixHivesIntoRegistry,
} from '../nt/prefixManager';
import { X86HleKernel, type X86HleRunResult, type X86HleStepLoopHandle } from '../nt/x86hle/runner';
import {
	getWinXpMessageBoxIconUrl,
	renderWin32TextWithLinks,
	Win32HtmlRenderer,
	type Win32HtmlTheme,
	type Win32SecondaryWindowHost,
} from '../nt/x86hle/htmlRenderer';
import { openWin32HtmlHelp } from '../nt/x86hle/htmlHelpViewer';
import {
	isCleanWin32Title,
	isHelperWin32Window,
	selectPrimaryWin32Window,
	WINXP_ICON_BASE_URL,
	WS_THICKFRAME,
	type Win32BrowseFolderRequest,
	type Win32CompatProfile,
	type Win32FileDialogRequest,
	type Win32MessageBoxEvent,
	type Win32RunFileDialogRequest,
	type Win32ShellExecuteRequest,
	type Win32WindowSnapshot,
	type Win32WindowTreeSnapshot,
} from '../nt/x86hle/win32Hle';
import { createFetchWinNetTransport } from '../nt/x86hle/winNet';
import {
	CAMPBELL_PALETTE_16,
	VGA_PALETTE_16,
	type ConhostSnapshot,
} from '../nt/x86hle/conhost';
import { extractWin2kBundle, extractWinXpBundle } from '../nt/x86hle/remoteDiskExtractor';
import { extractPePrimaryIconDataUrl } from '../nt/x86hle/peIconExtractor';
import { HLE_OVERRIDE_DLLS } from '../nt/x86hle/peLoader';
import '../nt/x86hle/dwmCompositor.css';
import {
	createVmMountedNtFs,
	normalizeVmRelPath,
	vmMountPathToWinPath,
	type MountedVmDisk,
} from './vmDiskMount';
import {
	buildSupermiumCommandLine,
	formatSupermiumProfileText,
	SUPERMIUM_ASSETS,
	SUPERMIUM_MOUNT_DIR,
	SUPERMIUM_VERSION,
	SupermiumProfiler,
} from '../nt/x86hle/supermiumRunner';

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
	consoleStyle?: 'classic' | 'win11-terminal';
	preferGui?: boolean;
	compatProfile?: Win32CompatProfile;
}

let activeWin32CompatOverride: Win32CompatProfile | undefined;
let activeWin32SessionShutdown: ((flags: number) => void) | undefined;

export function withWin32CompatProfile<T>(profile: Win32CompatProfile, fn: () => T): T {
	const prev = activeWin32CompatOverride;
	activeWin32CompatOverride = profile;
	try {
		return fn();
	} finally {
		activeWin32CompatOverride = prev;
	}
}

export function withWin32SessionShutdown<T>(onShutdown: (flags: number) => void, fn: () => T): T {
	const prev = activeWin32SessionShutdown;
	activeWin32SessionShutdown = onShutdown;
	try {
		return fn();
	} finally {
		activeWin32SessionShutdown = prev;
	}
}

async function initNtKernelForProfile(
	vibeFs: NtFsLike,
	compatProfile?: Win32CompatProfile,
): Promise<NtKernel> {
	let prefix: string | undefined;
	let kernelFs: NtFsLike = vibeFs;
	if (compatProfile) {
		const provisioned = getDefaultPrefixManager().getProvisioned(compatProfile);
		if (provisioned) {
			prefix = provisioned.prefixPath;
			kernelFs = provisioned.shadowFs;
		} else {
			const candidatePrefix = getPrefixPath(compatProfile);
			if (await vibeFs.exists(`${candidatePrefix}/prefix.json`)) {
				prefix = candidatePrefix;
			}
		}
	}
	const nk = new NtKernel(kernelFs, prefix);
	await nk.init();
	if (compatProfile) {
		await loadPrefixHivesIntoRegistry(compatProfile, nk.registry, vibeFs).catch(() => {});
	}
	return nk;
}

async function tryLoadCatalogBinaryForProfile(
	vibeFs: NtFsLike,
	compatProfile: Win32CompatProfile | undefined,
	exeName: string,
	signal?: AbortSignal,
): Promise<Uint8Array | null> {
	if (!compatProfile) return null;
	const provisioned = getDefaultPrefixManager().getProvisioned(compatProfile);
	if (!provisioned?.catalog) return null;
	try {
		const materialized = await ensureCatalogBinary(compatProfile, exeName, vibeFs, {
			preferArch: 'x86',
			signal,
		});
		if (materialized && materialized.resolved.entry.arch === 'x86' && materialized.bytes.byteLength >= 64) {
			return materialized.bytes;
		}
	} catch {
		// Fall back cleanly to the default bundled or disk-extracted binary.
	}
	return null;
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
	consoleStyle?: 'classic' | 'win11-terminal';
	preferGui?: boolean;
	compatProfile?: Win32CompatProfile;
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

async function handleWin32BrowseFolder(
	ntKernel: NtKernel,
	req: Win32BrowseFolderRequest,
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
			// fall back to /home/user if initialDir cannot be resolved
		}
	}
	const res = await showPortalFileChooser({
		mode: 'select-folder',
		title: req.title || 'Browse For Folder',
		currentFolder,
	});
	if (res.canceled || res.filePaths.length === 0) {
		return null;
	}
	return ntKernel.objectManager.posixToWindows(res.filePaths[0]);
}

const WIN32_COMMAND_ALIASES: Readonly<Record<string, string>> = {
	notepad: 'win2k-notepad',
	calc: 'win2k-calc',
	calculator: 'win2k-calc',
	mspaint: 'winxp-mspaint',
	paint: 'winxp-mspaint',
	wordpad: 'winxp-wordpad',
	write: 'winxp-wordpad',
	taskmgr: 'win2k-taskmgr',
	regedit: 'win2k-regedit',
	charmap: 'winxp-charmap',
	sndvol32: 'winxp-sndvol32',
	sndvol: 'winxp-sndvol32',
	winver: 'winxp-winver',
	mplay32: 'winxp-mplay32',
	wmplayer: 'winxp-mplay32',
	osk: 'winxp-osk',
	clipbrd: 'winxp-clipbrd',
	dxdiag: 'winxp-dxdiag',
	winmine: 'win2k-winmine',
	minesweeper: 'win2k-winmine',
	sol: 'win2k-sol',
	solitaire: 'win2k-sol',
	freecell: 'win2k-freecell',
	spider: 'winxp-spider',
	mshearts: 'winxp-mshearts',
	hearts: 'winxp-mshearts',
	pinball: 'winxp-pinball',
	doom: 'game-doom-win32',
	explorer: 'winxp-explorer',
	supermium: 'winxp-supermium',
	chrome: 'winxp-supermium',
	chromium: 'winxp-supermium',
	iexplore: 'winxp-supermium',
	cmd: 'winxp-cmd',
	command: 'winxp-cmd',
	terminal: 'terminal',
	bash: 'terminal',
	sh: 'terminal',
	browser: 'browser',
	vibebrowser: 'browser',
	files: 'file-manager',
	thunar: 'file-manager',
	settings: 'settings',
	vscode: 'vscode',
	code: 'vscode',
	vibedos: 'vibedos-emulator',
	java: 'vibedos-java',
	javaw: 'vibedos-java',
	minecraft: 'game-minecraft-1122',
};

const RUN_DIALOG_SUGGESTIONS: readonly string[] = [
	'notepad',
	'calc',
	'mspaint',
	'wordpad',
	'doom',
	'cmd',
	'regedit',
	'dxdiag',
	'explorer',
	'supermium',
	'winmine',
	'sol',
	'pinball',
	'taskmgr',
];

function splitCommandLine(raw: string): { target: string; args: string[] } {
	const trimmed = raw.trim();
	if (!trimmed) return { target: '', args: [] };
	const tokens: string[] = [];
	let cur = '';
	let inQuote = false;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && /\s/.test(ch)) {
			if (cur.length > 0) {
				tokens.push(cur);
				cur = '';
			}
		} else {
			cur += ch;
		}
	}
	if (cur.length > 0) tokens.push(cur);
	return { target: tokens[0] ?? '', args: tokens.slice(1) };
}

export function launchWin32Command(api: DesktopAPI, rawCommand: string, rawParameters = ''): boolean {
	const trimmed = rawCommand.trim();
	if (!trimmed) return false;
	if (/^https?:\/\//i.test(trimmed)) {
		api.openBrowser(trimmed);
		return true;
	}
	if (/^www\./i.test(trimmed) || (!/\s/.test(trimmed) && /\.(com|org|net|io|dev|edu|gov)(\/|$)/i.test(trimmed))) {
		api.openBrowser(`https://${trimmed}`);
		return true;
	}

	const parsed = splitCommandLine(trimmed);
	const extraArgs = rawParameters.trim() ? splitCommandLine(rawParameters) : null;
	const args = extraArgs ? [extraArgs.target, ...extraArgs.args].filter(Boolean) : parsed.args;
	const target = parsed.target;
	if (!target) return false;

	const base = basenameOf(target).toLowerCase().replace(/\.exe$/i, '');
	const mappedId = WIN32_COMMAND_ALIASES[base];
	if (mappedId === 'winxp-supermium') {
		openSupermiumWin32App(api, args);
		return true;
	}
	if (mappedId && openVibeosApp(mappedId, args)) {
		return true;
	}
	if (openVibeosApp(base, args)) {
		return true;
	}
	return false;
}

function handleWin32ShellExecute(api: DesktopAPI, req: Win32ShellExecuteRequest): boolean {
	if (!req.file.trim()) return false;
	return launchWin32Command(api, req.file, req.parameters);
}

function openWin32RunDialog(
	api: DesktopAPI,
	ntKernel: NtKernel,
	req: Win32RunFileDialogRequest,
	parentWin?: DesktopWindow,
): Promise<string | null> {
	return new Promise<string | null>((resolve) => {
		let settled = false;
		const finish = (value: string | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const dlgWin = api.openWindow({
			title: req.title || 'Create New Task',
			appId: 'win32-run-dialog',
			icon: `${WINXP_ICON_BASE_URL}/system-run.png`,
			width: 386,
			height: 176,
			minWidth: 340,
			minHeight: 164,
			position: 'center',
			resizable: false,
			render: (win: DesktopWindow) => {
				const root = document.createElement('div');
				root.className = 'vo-app-root vo-win32-run-dialog';
				root.style.width = '100%';
				root.style.height = '100%';
				root.style.display = 'flex';
				root.style.flexDirection = 'column';
				root.style.background = '#ece9d8';
				root.style.color = '#000000';
				root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
				root.style.fontSize = '11px';
				root.style.boxSizing = 'border-box';
				root.style.padding = '12px 14px 10px 14px';
				root.style.gap = '10px';

				const header = document.createElement('div');
				header.style.display = 'flex';
				header.style.alignItems = 'flex-start';
				header.style.gap = '12px';

				const iconImg = document.createElement('img');
				iconImg.src = `${WINXP_ICON_BASE_URL}/system-run.png`;
				iconImg.alt = '';
				iconImg.width = 32;
				iconImg.height = 32;
				iconImg.style.flexShrink = '0';

				const promptEl = document.createElement('div');
				promptEl.style.lineHeight = '1.35';
				promptEl.textContent =
					req.prompt ||
					'Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.';
				header.append(iconImg, promptEl);

				const inputRow = document.createElement('div');
				inputRow.style.display = 'flex';
				inputRow.style.alignItems = 'center';
				inputRow.style.gap = '8px';

				const label = document.createElement('label');
				label.textContent = 'Open:';
				label.style.minWidth = '38px';

				const listId = `vo-win32-run-list-${Date.now()}`;
				const datalist = document.createElement('datalist');
				datalist.id = listId;
				for (const item of RUN_DIALOG_SUGGESTIONS) {
					const opt = document.createElement('option');
					opt.value = item;
					datalist.appendChild(opt);
				}

				const input = document.createElement('input');
				input.type = 'text';
				input.setAttribute('list', listId);
				input.placeholder = 'notepad, calc, doom, cmd, explorer, supermium...';
				input.style.flex = '1';
				input.style.height = '22px';
				input.style.padding = '0 5px';
				input.style.border = '1px solid #7f9db9';
				input.style.background = '#ffffff';
				input.style.color = '#000000';
				input.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
				input.style.fontSize = '11px';
				input.style.boxSizing = 'border-box';
				inputRow.append(label, input, datalist);

				const errorEl = document.createElement('div');
				errorEl.style.color = '#a40000';
				errorEl.style.minHeight = '14px';
				errorEl.style.fontSize = '11px';

				const footer = document.createElement('div');
				footer.style.display = 'flex';
				footer.style.justifyContent = 'flex-end';
				footer.style.alignItems = 'center';
				footer.style.gap = '8px';
				footer.style.marginTop = 'auto';

				const makeXpButton = (text: string, primary = false): HTMLButtonElement => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.textContent = text;
					btn.style.minWidth = '74px';
					btn.style.height = '23px';
					btn.style.padding = '0 10px';
					btn.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
					btn.style.fontSize = '11px';
					btn.style.color = '#000000';
					btn.style.background = 'linear-gradient(180deg, #ffffff 0%, #ece9d8 85%, #dcd6c2 100%)';
					btn.style.border = primary ? '1px solid #003c74' : '1px solid #7f9db9';
					btn.style.borderRadius = '3px';
					btn.style.cursor = 'pointer';
					return btn;
				};

				const submit = (): void => {
					const value = input.value.trim();
					if (!value) {
						errorEl.textContent = 'Enter the name of a program or URL to open.';
						input.focus();
						return;
					}
					if (launchWin32Command(api, value)) {
						finish(value);
						win.close();
					} else {
						errorEl.textContent = `Windows cannot find '${value}'. Make sure you typed the name correctly.`;
						input.focus();
						input.select();
					}
				};

				const okBtn = makeXpButton('OK', true);
				okBtn.addEventListener('click', submit);

				const cancelBtn = makeXpButton('Cancel');
				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});

				const browseBtn = makeXpButton('Browse...');
				browseBtn.addEventListener('click', () => {
					void (async () => {
						const chosen = await handleWin32FileDialog(ntKernel, {
							mode: 'open',
							title: 'Browse',
							filters: [
								{ name: 'Programs', patterns: ['*.exe', '*.com', '*.bat'] },
								{ name: 'All Files', patterns: ['*'] },
							],
							defaultFile: '',
							defaultExt: '',
							initialDir: req.workingDir || '',
						});
						if (chosen) {
							input.value = chosen;
							errorEl.textContent = '';
							input.focus();
						}
					})();
				});

				const onKeyDown = (ev: KeyboardEvent): void => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						ev.stopPropagation();
						submit();
					} else if (ev.key === 'Escape') {
						ev.preventDefault();
						ev.stopPropagation();
						finish(null);
						win.close();
					}
				};
				root.addEventListener('keydown', onKeyDown);

				footer.append(okBtn, cancelBtn, browseBtn);
				root.append(header, inputRow, errorEl, footer);
				win.content.replaceChildren(root);

				queueMicrotask(() => {
					input.focus();
				});

				return () => {
					root.removeEventListener('keydown', onKeyDown);
					finish(null);
				};
			},
		});
		if (parentWin) {
			dlgWin.setTransientFor(parentWin);
		}
	});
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
		case 0x0020:
			return 'status/16/dialog-question.png';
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
	const bodyIconUrl = getWinXpMessageBoxIconUrl(event.type);
	const lines = text.split(/\r?\n/);
	const longestLine = lines.reduce((max, line) => Math.max(max, line.length), 0);
	const estimatedRows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 50)), 0);
	const iconPad = bodyIconUrl ? 48 : 0;
	const width = Math.max(300, Math.min(480, Math.round(longestLine * 6.8 + 72 + iconPad)));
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
			root.style.background = '#d4d0c8';
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "MS Sans Serif", "Noto Sans", sans-serif';
			root.style.fontSize = '11px';
			root.style.boxSizing = 'border-box';

			const body = document.createElement('div');
			body.style.flex = '1';
			body.style.display = 'flex';
			body.style.alignItems = 'flex-start';
			body.style.gap = '12px';
			body.style.padding = '16px 18px 12px 18px';
			body.style.overflow = 'auto';

			if (bodyIconUrl) {
				const iconImg = document.createElement('img');
				iconImg.src = bodyIconUrl;
				iconImg.alt = '';
				iconImg.width = 32;
				iconImg.height = 32;
				iconImg.draggable = false;
				iconImg.style.width = '32px';
				iconImg.style.height = '32px';
				iconImg.style.flexShrink = '0';
				iconImg.style.imageRendering = 'pixelated';
				iconImg.style.display = 'block';
				body.appendChild(iconImg);
			}

			const textEl = document.createElement('div');
			textEl.style.flex = '1';
			textEl.style.whiteSpace = 'pre-wrap';
			textEl.style.wordBreak = 'break-word';
			textEl.style.lineHeight = '1.4';
			textEl.style.userSelect = 'text';
			renderWin32TextWithLinks(document, textEl, text, false);
			body.appendChild(textEl);

			const footer = document.createElement('div');
			footer.style.display = 'flex';
			footer.style.justifyContent = 'center';
			footer.style.alignItems = 'center';
			footer.style.gap = '8px';
			footer.style.padding = '8px 16px 12px 16px';
			footer.style.background = '#d4d0c8';
			footer.style.flexShrink = '0';

			let firstBtn: HTMLButtonElement | null = null;
			for (let i = 0; i < buttons.length; i++) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.textContent = buttons[i];
				btn.style.minWidth = '75px';
				btn.style.height = '23px';
				btn.style.padding = '0 12px';
				btn.style.fontFamily = '"Tahoma", "MS Sans Serif", "Noto Sans", sans-serif';
				btn.style.fontSize = '11px';
				btn.style.color = '#000000';
				btn.style.background = '#d4d0c8';
				btn.style.borderTop = '1px solid #ffffff';
				btn.style.borderLeft = '1px solid #ffffff';
				btn.style.borderRight = '1px solid #404040';
				btn.style.borderBottom = '1px solid #404040';
				btn.style.boxShadow =
					i === 0
						? 'inset 1px 1px 0 #dfdfdf, inset -1px -1px 0 #808080, 0 0 0 1px #000000'
						: 'inset 1px 1px 0 #dfdfdf, inset -1px -1px 0 #808080';
				btn.style.borderRadius = '0';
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
	osProfile?: Win32CompatProfile,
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
	if (osProfile) {
		hostContainer.dataset.w32Os = osProfile;
	}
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
	spec: { minWidth?: number; minHeight?: number; onAllWindowsClosed?: () => void },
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
		const innerW = stage.clientWidth > 0 ? stage.clientWidth : win.content.clientWidth;
		const innerH = stage.clientHeight > 0 ? stage.clientHeight : win.content.clientHeight;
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
					if (spec.onAllWindowsClosed) {
						spec.onAllWindowsClosed();
					} else {
						win.close();
					}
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

			const rawClientW = Math.max(1, Math.round(primary.clientRect.right - primary.clientRect.left));
			const rawClientH = Math.max(1, Math.round(primary.clientRect.bottom - primary.clientRect.top));
			const menuBarH = primary.menu && primary.menu.items.length > 0 ? 19 : 0;
			const isThickFrame = (primary.style & WS_THICKFRAME) !== 0;
			const isPureCanvas = primary.children.length === 0;
			let clientW = rawClientW;
			let clientH = rawClientH;
			if (!isThickFrame && primary.children.length > 0) {
				let maxChildRight = 0;
				let maxChildBottom = 0;
				for (const child of primary.children) {
					if (!child.visible) continue;
					if (child.rect.right > maxChildRight && child.rect.right <= rawClientW + 48) {
						maxChildRight = Math.ceil(child.rect.right);
					}
					if (child.rect.bottom > maxChildBottom && child.rect.bottom <= rawClientH + 48) {
						maxChildBottom = Math.ceil(child.rect.bottom);
					}
				}
				if (maxChildRight >= rawClientW - 3) {
					clientW = Math.max(rawClientW, maxChildRight + 6);
				}
				if (maxChildBottom >= rawClientH - 2) {
					clientH = Math.max(rawClientH, maxChildBottom + 4);
				}
			}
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

function domKeyToWin32Vk(ev: KeyboardEvent): number {
	const k = ev.key;
	if (k === 'Enter') return 0x0d;
	if (k === 'Backspace') return 0x08;
	if (k === 'Tab') return 0x09;
	if (k === 'Escape') return 0x1b;
	if (k === 'ArrowLeft') return 0x25;
	if (k === 'ArrowUp') return 0x26;
	if (k === 'ArrowRight') return 0x27;
	if (k === 'ArrowDown') return 0x28;
	if (k === 'Delete') return 0x2e;
	if (k === 'Home') return 0x24;
	if (k === 'End') return 0x23;
	if (k === 'PageUp') return 0x21;
	if (k === 'PageDown') return 0x22;
	if (k.length === 1) {
		const code = k.toUpperCase().charCodeAt(0);
		if (code >= 0x20 && code <= 0x7e) return code;
	}
	return ev.keyCode || 0;
}

interface MountedConhostView {
	render(snapshot?: ConhostSnapshot): void;
	setTitle(title: string): void;
	focus(): void;
	dispose(): void;
}

function mountWin32ConhostView(options: {
	hostEl: HTMLElement;
	win: DesktopWindow;
	hleKernel: X86HleKernel;
	style: 'classic' | 'win11-terminal';
	initialTitle: string;
	onTitleChange?: (title: string) => void;
}): MountedConhostView {
	const { hostEl, win, hleKernel, style, initialTitle, onTitleChange } = options;
	const conhost = hleKernel.win32.conhost;
	const isWin11 = style === 'win11-terminal';
	const palette = isWin11 ? CAMPBELL_PALETTE_16 : VGA_PALETTE_16;
	const bgDefault = palette[0];
	const fontFamily = isWin11
		? "'Cascadia Mono', 'Consolas', 'Lucida Console', 'Courier New', monospace"
		: "'Consolas', 'Lucida Console', 'Courier New', monospace";
	const fontSize = 14;
	const lineHeight = 18;

	hostEl.innerHTML = '';
	hostEl.style.display = 'flex';
	hostEl.style.flexDirection = 'column';
	hostEl.style.width = '100%';
	hostEl.style.height = '100%';
	hostEl.style.background = isWin11 ? '#1c1c1c' : bgDefault;
	hostEl.style.overflow = 'hidden';

	let tabTitleEl: HTMLElement | null = null;
	if (isWin11) {
		const tabBar = document.createElement('div');
		tabBar.style.display = 'flex';
		tabBar.style.alignItems = 'flex-end';
		tabBar.style.gap = '4px';
		tabBar.style.height = '34px';
		tabBar.style.padding = '4px 8px 0 8px';
		tabBar.style.background = 'rgba(32, 32, 32, 0.94)';
		tabBar.style.backdropFilter = 'blur(20px)';
		tabBar.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
		tabBar.style.userSelect = 'none';
		tabBar.style.flexShrink = '0';

		const activeTab = document.createElement('div');
		activeTab.style.display = 'flex';
		activeTab.style.alignItems = 'center';
		activeTab.style.gap = '8px';
		activeTab.style.height = '30px';
		activeTab.style.padding = '0 10px 0 12px';
		activeTab.style.background = '#0c0c0c';
		activeTab.style.color = '#f2f2f2';
		activeTab.style.fontFamily = "'Segoe UI Variable', 'Segoe UI', sans-serif";
		activeTab.style.fontSize = '12px';
		activeTab.style.borderRadius = '8px 8px 0 0';
		activeTab.style.border = '1px solid rgba(255, 255, 255, 0.08)';
		activeTab.style.borderBottom = 'none';
		activeTab.style.maxWidth = '240px';

		const glyph = document.createElement('span');
		glyph.textContent = '>_';
		glyph.style.fontFamily = fontFamily;
		glyph.style.fontSize = '11px';
		glyph.style.fontWeight = '700';
		glyph.style.color = '#cccccc';
		glyph.style.background = '#1f1f1f';
		glyph.style.padding = '1px 4px';
		glyph.style.borderRadius = '3px';

		tabTitleEl = document.createElement('span');
		tabTitleEl.textContent = initialTitle || 'Command Prompt';
		tabTitleEl.style.overflow = 'hidden';
		tabTitleEl.style.textOverflow = 'ellipsis';
		tabTitleEl.style.whiteSpace = 'nowrap';

		const closeBtn = document.createElement('button');
		closeBtn.type = 'button';
		closeBtn.textContent = '×';
		closeBtn.title = 'Close Tab';
		closeBtn.style.background = 'transparent';
		closeBtn.style.border = 'none';
		closeBtn.style.color = '#b0b0b0';
		closeBtn.style.cursor = 'pointer';
		closeBtn.style.fontSize = '14px';
		closeBtn.style.lineHeight = '1';
		closeBtn.style.padding = '0 2px';
		closeBtn.addEventListener('click', () => win.close());

		activeTab.append(glyph, tabTitleEl, closeBtn);
		tabBar.appendChild(activeTab);
		hostEl.appendChild(tabBar);
	}

	const viewport = document.createElement('div');
	viewport.tabIndex = 0;
	viewport.style.position = 'relative';
	viewport.style.flex = '1';
	viewport.style.width = '100%';
	viewport.style.height = '100%';
	viewport.style.background = bgDefault;
	viewport.style.outline = 'none';
	viewport.style.overflow = 'hidden';
	viewport.style.cursor = 'text';
	viewport.style.padding = isWin11 ? '8px 10px' : '4px 6px';
	viewport.style.boxSizing = 'border-box';

	const canvas = document.createElement('canvas');
	canvas.style.display = 'block';
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	viewport.appendChild(canvas);
	hostEl.appendChild(viewport);

	const ctx = canvas.getContext('2d');
	let cellWidth = 8.4;
	if (ctx) {
		ctx.font = `${fontSize}px ${fontFamily}`;
		const measured = ctx.measureText('M').width;
		if (measured > 4 && measured < 20) {
			cellWidth = measured;
		}
	}

	let disposed = false;
	let cursorBlinkOn = true;
	let focused = true;
	let scrollOffsetOverride: number | null = null;
	let lastRenderedVersion = -1;

	const paint = (snap?: ConhostSnapshot): void => {
		if (disposed || !ctx) return;
		const s = snap ?? conhost.getSnapshot();
		const dpr = Math.max(1, window.devicePixelRatio || 1);
		const rect = viewport.getBoundingClientRect();
		const padX = isWin11 ? 20 : 12;
		const padY = isWin11 ? 16 : 8;
		const availW = Math.max(160, Math.floor(rect.width - padX));
		const availH = Math.max(90, Math.floor(rect.height - padY));

		if (canvas.width !== Math.floor(availW * dpr) || canvas.height !== Math.floor(availH * dpr)) {
			canvas.width = Math.floor(availW * dpr);
			canvas.height = Math.floor(availH * dpr);
		}

		ctx.save();
		ctx.scale(dpr, dpr);
		ctx.fillStyle = bgDefault;
		ctx.fillRect(0, 0, availW, availH);
		ctx.font = `${fontSize}px ${fontFamily}`;
		ctx.textBaseline = 'top';

		const topRow =
			scrollOffsetOverride !== null
				? Math.max(0, Math.min(s.windowTop, scrollOffsetOverride))
				: s.windowTop;
		const visRows = Math.min(s.rows, s.bufferRows - topRow);

		for (let r = 0; r < visRows; r++) {
			const bufRow = topRow + r;
			const rowStart = bufRow * s.cols;
			const py = r * lineHeight;

			let c = 0;
			while (c < s.cols) {
				const attr = s.attrs[rowStart + c] & 0xff;
				const fgIdx = attr & 0x0f;
				const bgIdx = (attr >>> 4) & 0x0f;
				let runEnd = c + 1;
				while (runEnd < s.cols && (s.attrs[rowStart + runEnd] & 0xff) === attr) {
					runEnd++;
				}

				const px = c * cellWidth;
				const runW = (runEnd - c) * cellWidth;
				if (bgIdx !== 0) {
					ctx.fillStyle = palette[bgIdx] ?? bgDefault;
					ctx.fillRect(px, py, Math.ceil(runW), lineHeight);
				}

				let text = '';
				let hasNonSpace = false;
				for (let k = c; k < runEnd; k++) {
					const ch = s.chars[rowStart + k];
					if (ch !== 0x20 && ch !== 0) hasNonSpace = true;
					text += String.fromCharCode(ch || 0x20);
				}
				if (hasNonSpace) {
					ctx.fillStyle = palette[fgIdx] ?? palette[7];
					ctx.fillText(text, px, py + 2);
				}
				c = runEnd;
			}
		}

		// Blinking cursor
		if (s.cursorVisible && cursorBlinkOn && s.cursorY >= topRow && s.cursorY < topRow + visRows) {
			const cx = s.cursorX * cellWidth;
			const cy = (s.cursorY - topRow) * lineHeight;
			const cursorH = Math.max(2, Math.round((lineHeight * Math.max(10, s.cursorSize)) / 100));
			const cursorFg = palette[s.attributes & 0x0f] ?? palette[7];
			ctx.fillStyle = cursorFg;
			ctx.fillRect(cx, cy + lineHeight - cursorH, Math.max(2, Math.ceil(cellWidth)), cursorH);
		}

		ctx.restore();
		lastRenderedVersion = s.version;
	};

	const syncResize = (): void => {
		if (disposed) return;
		const rect = viewport.getBoundingClientRect();
		const padX = isWin11 ? 20 : 12;
		const padY = isWin11 ? 16 : 8;
		const availW = Math.max(160, rect.width - padX);
		const availH = Math.max(90, rect.height - padY);
		const cols = Math.max(40, Math.floor(availW / cellWidth));
		const rows = Math.max(10, Math.floor(availH / lineHeight));
		if (cols !== conhost.width || rows !== conhost.visibleRows) {
			conhost.resize(cols, rows);
		}
		paint();
	};

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (disposed) return;
		if (ev.key === 'Shift' || ev.key === 'Control' || ev.key === 'Alt' || ev.key === 'Meta') {
			return;
		}
		// Copy buffer text on Ctrl+Shift+C
		if (ev.ctrlKey && ev.shiftKey && (ev.key === 'C' || ev.key === 'c')) {
			ev.preventDefault();
			const txt = conhost.getVisibleText();
			void navigator.clipboard?.writeText?.(txt).catch(() => undefined);
			return;
		}
		// Paste on Ctrl+V / Ctrl+Shift+V
		if (ev.ctrlKey && !ev.altKey && (ev.key === 'v' || ev.key === 'V')) {
			ev.preventDefault();
			void navigator.clipboard
				?.readText?.()
				.then((text) => {
					if (!disposed && text) {
						scrollOffsetOverride = null;
						conhost.feedInput(text);
						paint();
					}
				})
				.catch(() => undefined);
			return;
		}

		ev.preventDefault();
		ev.stopPropagation();
		scrollOffsetOverride = null;
		cursorBlinkOn = true;
		conhost.handleKeyDown(ev.key, domKeyToWin32Vk(ev), ev.ctrlKey, ev.altKey, ev.shiftKey);
		paint();
	};

	const onPaste = (ev: ClipboardEvent): void => {
		if (disposed) return;
		const text = ev.clipboardData?.getData('text/plain');
		if (!text) return;
		ev.preventDefault();
		scrollOffsetOverride = null;
		conhost.feedInput(text);
		paint();
	};

	const onWheel = (ev: WheelEvent): void => {
		if (disposed) return;
		const delta = Math.sign(ev.deltaY) * 3;
		const base = scrollOffsetOverride ?? conhost.windowTop;
		const next = Math.max(0, Math.min(conhost.windowTop, base + delta));
		scrollOffsetOverride = next === conhost.windowTop ? null : next;
		paint();
	};

	const onPointerDown = (): void => {
		viewport.focus();
	};

	const onFocus = (): void => {
		focused = true;
		cursorBlinkOn = true;
		paint();
	};

	const onBlur = (): void => {
		focused = false;
		cursorBlinkOn = true;
		paint();
	};

	viewport.addEventListener('keydown', onKeyDown);
	viewport.addEventListener('paste', onPaste);
	viewport.addEventListener('wheel', onWheel, { passive: true });
	viewport.addEventListener('pointerdown', onPointerDown);
	viewport.addEventListener('focus', onFocus);
	viewport.addEventListener('blur', onBlur);

	const resizeObserver =
		typeof ResizeObserver !== 'undefined'
			? new ResizeObserver(() => {
					syncResize();
				})
			: null;
	resizeObserver?.observe(viewport);

	const blinkTimer = window.setInterval(() => {
		if (disposed) return;
		if (focused) {
			cursorBlinkOn = !cursorBlinkOn;
			paint();
		} else if (conhost.version !== lastRenderedVersion) {
			paint();
		}
	}, 530);

	conhost.setCallbacks({
		onUpdate: (snap) => {
			scrollOffsetOverride = null;
			paint(snap);
		},
		onTitleChange: (title) => {
			if (disposed) return;
			const clean = title.trim() || initialTitle;
			if (tabTitleEl) tabTitleEl.textContent = clean;
			win.setTitle(isWin11 ? 'Windows Terminal' : clean);
			onTitleChange?.(clean);
		},
	});

	requestAnimationFrame(() => {
		if (disposed) return;
		syncResize();
		viewport.focus();
	});

	return {
		render: (snap) => paint(snap),
		setTitle: (title) => {
			if (tabTitleEl) tabTitleEl.textContent = title;
		},
		focus: () => viewport.focus(),
		dispose: () => {
			disposed = true;
			window.clearInterval(blinkTimer);
			resizeObserver?.disconnect();
			viewport.removeEventListener('keydown', onKeyDown);
			viewport.removeEventListener('paste', onPaste);
			viewport.removeEventListener('wheel', onWheel);
			viewport.removeEventListener('pointerdown', onPointerDown);
			viewport.removeEventListener('focus', onFocus);
			viewport.removeEventListener('blur', onBlur);
			conhost.setCallbacks({});
		},
	};
}

export function openEmulatedWin2kApp(
	api: DesktopAPI,
	spec: Win2kAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = spec.compatProfile ?? activeWin32CompatOverride;
	const sessionShutdown = activeWin32SessionShutdown;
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
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: basenameOf(spec.exePath),
				windowTitle: spec.title,
				workingSetBytes: 6 * 1024 * 1024,
				terminate: () => win.close(),
			});
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						spec,
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			let isConsoleApp = false;
			let detachRenderer: (() => void) | null = null;
			let conhostView: MountedConhostView | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				...spec,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (conhostView) {
					conhostView.dispose();
					conhostView = null;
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
				const bytes = new Uint8Array(await response.arrayBuffer());
				recordWin32NetworkTransfer(bytes.byteLength, 384);
				return bytes;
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
						getKernel().then((vibeKernel) =>
							initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
						),
					]);
					if (disposed || !renderer) return;

					// Prefer the active edition's cataloged x86 binary when available.
					const catalogExeBytes = await tryLoadCatalogBinaryForProfile(
						ntKernel.fs,
						resolvedCompatProfile,
						extracted.exeName,
						abortController.signal,
					);
					if (catalogExeBytes) {
						extracted.files[extracted.exeName] = catalogExeBytes;
					}

					const launchArgs = args.filter((a) => a.length > 0);
					const commandLine =
						launchArgs.length > 0
							? [extracted.exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: extracted.exeName;

					const hleKernel = new X86HleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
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
							onShellExecute: (req) => {
								if (disposed) return false;
								return handleWin32ShellExecute(api, req);
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (isConsoleApp || (exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit'))) {
									closeImmediately();
								}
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

					isConsoleApp = hleKernel.loadedImage?.info.subsystem === 3 && !spec.preferGui;
					const promoteToGui = (tree?: ReturnType<X86HleKernel['getWindowTreeSnapshot']>): void => {
						if (!isConsoleApp || !renderer || !hleKernel) return;
						isConsoleApp = false;
						if (conhostView) {
							conhostView.dispose();
							conhostView = null;
						}
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						const snap = tree ?? hleKernel.getWindowTreeSnapshot();
						renderer.renderWindowTree(snap);
						hostSync.onWindowTree(snap);
						renderer.focusPrimaryWindow();
					};
					if (isConsoleApp) {
						const resolvedConsoleStyle: 'classic' | 'win11-terminal' =
							spec.consoleStyle ??
							(win.content.closest('.kd-profile-win11') ? 'win11-terminal' : 'classic');
						conhostView = mountWin32ConhostView({
							hostEl: stage,
							win,
							hleKernel,
							style: resolvedConsoleStyle,
							initialTitle: spec.title,
							onTitleChange: (title) => processHandle.updateTitle(title),
						});
						const prevOnTree = hleKernel.win32.callbacks.onWindowTreeUpdate;
						hleKernel.win32.callbacks.onWindowTreeUpdate = (tree) => {
							if (isConsoleApp && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								promoteToGui(tree);
								return;
							}
							prevOnTree?.(tree);
						};
					} else {
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
						renderer.focusPrimaryWindow();
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 500_000,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (isConsoleApp || (result.exitCode === 0 && hostSync.sawPrimaryWindow())) {
								closeImmediately();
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
				root.style.display = 'none';
				win.element.style.display = 'none';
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
	const resolvedCompatProfile = spec.compatProfile ?? activeWin32CompatOverride;
	const sessionShutdown = activeWin32SessionShutdown;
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
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: exeBasename,
				windowTitle: spec.title,
				workingSetBytes: (spec.memoryMb ?? 48) * 512 * 1024,
				terminate: () => win.close(),
			});
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						spec,
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			let isConsoleApp = false;
			let detachRenderer: (() => void) | null = null;
			let conhostView: MountedConhostView | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				...spec,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (conhostView) {
					conhostView.dispose();
					conhostView = null;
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
					const ntKernel = await getKernel().then((vibeKernel) =>
						initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
					);
					const catalogExeBytes = await tryLoadCatalogBinaryForProfile(
						ntKernel.fs,
						resolvedCompatProfile,
						exeBasename,
						abortController.signal,
					);
					const [exeBytes, extraEntries] = await Promise.all([
						catalogExeBytes ? Promise.resolve(catalogExeBytes) : fetchStaticAsset(spec.exeUrl),
						Promise.all(
							extraList.map(async (extra) => [extra.name, await fetchStaticAsset(extra.url)] as const),
						),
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
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						memoryMb: spec.memoryMb ?? 48,
						maxMemoryMb: spec.maxMemoryMb ?? 128,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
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
							onShellExecute: (req) => {
								if (disposed) return false;
								return handleWin32ShellExecute(api, req);
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (isConsoleApp || (exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit'))) {
									closeImmediately();
								}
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

					isConsoleApp = hleKernel.loadedImage?.info.subsystem === 3 && !spec.preferGui;
					let bundledConhostView: MountedConhostView | null = null;
					const promoteBundledToGui = (tree?: ReturnType<X86HleKernel['getWindowTreeSnapshot']>): void => {
						if (!isConsoleApp || !renderer || !hleKernel) return;
						isConsoleApp = false;
						if (bundledConhostView) {
							bundledConhostView.dispose();
							bundledConhostView = null;
						}
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						const snap = tree ?? hleKernel.getWindowTreeSnapshot();
						renderer.renderWindowTree(snap);
						hostSync.onWindowTree(snap);
						renderer.focusPrimaryWindow();
					};
					if (isConsoleApp) {
						const resolvedConsoleStyle: 'classic' | 'win11-terminal' =
							spec.consoleStyle ??
							(win.content.closest('.kd-profile-win11') ? 'win11-terminal' : 'classic');
						bundledConhostView = mountWin32ConhostView({
							hostEl: stage,
							win,
							hleKernel,
							style: resolvedConsoleStyle,
							initialTitle: spec.title,
							onTitleChange: (title) => processHandle.updateTitle(title),
						});
						detachRenderer = () => {
							bundledConhostView?.dispose();
							bundledConhostView = null;
						};
						const prevOnTree = hleKernel.win32.callbacks.onWindowTreeUpdate;
						hleKernel.win32.callbacks.onWindowTreeUpdate = (tree) => {
							if (isConsoleApp && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								promoteBundledToGui(tree);
								return;
							}
							prevOnTree?.(tree);
						};
					} else {
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
						renderer.focusPrimaryWindow();
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 8_000_000,
						maxWallMs: 14,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (isConsoleApp || (result.exitCode === 0 && hostSync.sawPrimaryWindow())) {
								closeImmediately();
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
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

export function openSupermiumWin32App(
	api: DesktopAPI,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = activeWin32CompatOverride;
	const sessionShutdown = activeWin32SessionShutdown;
	const spec: BundledWin32AppSpec = {
		id: 'winxp-supermium',
		title: 'Supermium',
		exeUrl: SUPERMIUM_ASSETS[0].url,
		exeName: 'chrome.exe',
		cwd: SUPERMIUM_MOUNT_DIR,
		width: 1024,
		height: 680,
		minWidth: 480,
		minHeight: 360,
		memoryMb: 64,
		maxMemoryMb: 512,
	};

	return api.openWindow({
		title: spec.title,
		appId: spec.id,
		icon: `${WINXP_ICON_BASE_URL}/web-browser.png`,
		width: spec.width ?? 1024,
		height: spec.height ?? 680,
		minWidth: spec.minWidth ?? 480,
		minHeight: spec.minHeight ?? 360,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.overflow = 'hidden';
			root.style.background = '#ffffff';

			const stage = document.createElement('div');
			stage.style.position = 'absolute';
			stage.style.inset = '0';
			stage.style.overflow = 'hidden';

			const statusEl = document.createElement('div');
			statusEl.style.position = 'absolute';
			statusEl.style.inset = '0';
			statusEl.style.display = 'flex';
			statusEl.style.alignItems = 'center';
			statusEl.style.justifyContent = 'center';
			statusEl.style.padding = '16px';
			statusEl.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			statusEl.style.fontSize = '12px';
			statusEl.style.color = '#333333';
			statusEl.style.background = '#f0f0f0';
			statusEl.textContent = 'Starting Supermium...';

			root.append(stage, statusEl);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			const profiler = new SupermiumProfiler();
			let disposed = false;

			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: 'chrome.exe',
				windowTitle: spec.title,
				workingSetBytes: 64 * 1024 * 1024,
				terminate: () => win.close(),
			});

			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						spec,
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});

			const hostSync = createHostWindowSync(win, stage, () => renderer, spec);
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;

			const stopRuntime = (): void => {
				profiler.detach();
				processHandle.unregister();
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

			const fetchAssetBytes = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				try {
					const direct = await fetch(url, { signal: abortController.signal });
					if (direct.ok) {
						return new Uint8Array(await direct.arrayBuffer());
					}
				} catch (err) {
					if (isAbortError(err)) throw err;
					// Fall back to Stomp proxy when pages.eli.gift has no CORS headers.
				}
				const proxied = await stompFetch(url, { signal: abortController.signal });
				if (!proxied.ok) {
					throw new Error(`HTTP ${proxied.status} fetching ${url}`);
				}
				return new Uint8Array(await proxied.arrayBuffer());
			};

			const showFailure = (msg: string): void => {
				statusEl.style.display = 'flex';
				statusEl.style.color = '#8b0000';
				statusEl.style.whiteSpace = 'pre-wrap';
				statusEl.textContent = msg;
			};

			const boot = async (): Promise<void> => {
				try {
					profiler.setPhase('fetching');
					const tFetch0 = performance.now();
					const eagerAssets = SUPERMIUM_ASSETS.filter((a) => a.eager);
					const [fetchedEntries, ntKernel] = await Promise.all([
						Promise.all(
							eagerAssets.map(async (asset) => [asset.relPath, await fetchAssetBytes(asset.url)] as const),
						),
						getKernel().then((vibeKernel) =>
							initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
						),
					]);
					if (disposed || !renderer) return;
					profiler.recordFetchMs(performance.now() - tFetch0);

					const files: Record<string, Uint8Array> = {};
					const versionPrefix = `${SUPERMIUM_VERSION}/`;
					for (const [relPath, bytes] of fetchedEntries) {
						files[relPath] = bytes;
						// Chromium DIR_ASSETS looks beside chrome.exe (C:\Supermium\icudtl.dat, *.pak, Locales\)
						if (relPath.startsWith(versionPrefix)) {
							files[relPath.slice(versionPrefix.length)] = bytes;
						}
					}

					const { args, commandLine } = buildSupermiumCommandLine(extraArgs);
					const supermiumDllCache = new Map<string, Uint8Array>();
					const hleKernel = new X86HleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						memoryMb: spec.memoryMb ?? 64,
						maxMemoryMb: spec.maxMemoryMb ?? 512,
						resolveDllBytes: async (dllName: string) => {
							const base = dllName.replace(/.*[/\\]/, '').toLowerCase();
							const cached = supermiumDllCache.get(base);
							if (cached) return cached;
							const match = SUPERMIUM_ASSETS.find(
								(a) => a.relPath.replace(/.*[/\\]/, '').toLowerCase() === base,
							);
							if (!match) return null;
							statusEl.style.display = 'flex';
							statusEl.textContent = `Loading ${base} (${Math.round(match.approxBytes / (1024 * 1024))} MB)...`;
							const bytes = await fetchAssetBytes(match.url);
							supermiumDllCache.set(base, bytes);
							return bytes;
						},
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								if (tree.windows.some((w) => w.visible)) {
									statusEl.style.display = 'none';
								}
								renderer.renderWindowTree(tree);
								hostSync.onWindowTree(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								statusEl.style.display = 'none';
								renderer.updateFramebuffer(hwnd, width, height, rgba);
							},
							onMessageBox: (event) => {
								if (!disposed) {
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								return handleWin32ShellExecute(api, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: 'chrome.exe',
						files,
						args,
						cwd: SUPERMIUM_MOUNT_DIR,
					});
					if (disposed || !renderer) return;

					detachRenderer = renderer.attachToKernel(hleKernel);
					hostSync.attachKernel(hleKernel);
					hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
					renderer.focusPrimaryWindow();

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 4_000_000,
						maxWallMs: 14,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							const detail = result.stderr.trim() || result.stdout.trim();
							const reason = detail
								? `Supermium exited (code ${result.exitCode}): ${detail}`
								: `Supermium exited (code ${result.exitCode}, EIP 0x${(hleKernel.cpu.eip >>> 0).toString(16)})`;
							profiler.setPhase('halted', reason);
							console.debug('[Supermium]', formatSupermiumProfileText(profiler.snapshot(8)));
							showFailure(reason);
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							const { summary } = formatError(err);
							profiler.setPhase('error', summary);
							console.debug('[Supermium]', formatSupermiumProfileText(profiler.snapshot(8)));
							showFailure(summary);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					const { summary } = formatError(err);
					profiler.setPhase('error', summary);
					showFailure(summary);
				}
			};

			void boot();

			return () => {
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

function createDwmButtonGlyph(kind: 'min' | 'max' | 'close'): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 10 10');
	svg.setAttribute('width', '10');
	svg.setAttribute('height', '10');
	svg.setAttribute('class', 'w32-dwm-btn-glyph');
	svg.setAttribute('aria-hidden', 'true');
	if (kind === 'min') {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', '1');
		line.setAttribute('y1', '8');
		line.setAttribute('x2', '9');
		line.setAttribute('y2', '8');
		line.setAttribute('stroke', 'currentColor');
		line.setAttribute('stroke-width', '1.4');
		svg.appendChild(line);
	} else if (kind === 'max') {
		const rect = document.createElementNS(ns, 'rect');
		rect.setAttribute('x', '1.5');
		rect.setAttribute('y', '1.5');
		rect.setAttribute('width', '7');
		rect.setAttribute('height', '7');
		rect.setAttribute('fill', 'none');
		rect.setAttribute('stroke', 'currentColor');
		rect.setAttribute('stroke-width', '1.3');
		svg.appendChild(rect);
	} else {
		const l1 = document.createElementNS(ns, 'line');
		l1.setAttribute('x1', '2');
		l1.setAttribute('y1', '2');
		l1.setAttribute('x2', '8');
		l1.setAttribute('y2', '8');
		l1.setAttribute('stroke', 'currentColor');
		l1.setAttribute('stroke-width', '1.4');
		const l2 = document.createElementNS(ns, 'line');
		l2.setAttribute('x1', '8');
		l2.setAttribute('y1', '2');
		l2.setAttribute('x2', '2');
		l2.setAttribute('y2', '8');
		l2.setAttribute('stroke', 'currentColor');
		l2.setAttribute('stroke-width', '1.4');
		svg.append(l1, l2);
	}
	return svg;
}

export function openWin32ExeFromVmDisk(
	api: DesktopAPI,
	mount: MountedVmDisk,
	relPath: string,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = activeWin32CompatOverride;
	const sessionShutdown = activeWin32SessionShutdown;
	const normRel = normalizeVmRelPath(relPath);
	const exeName = basenameOf(normRel) || 'program.exe';
	const parentSlash = normRel.lastIndexOf('/');
	const parentRel = parentSlash > 0 ? normRel.slice(0, parentSlash) : '/';
	const cwdWin = vmMountPathToWinPath(mount.vmId, parentRel);
	const appId = `vm-exe-${mount.vmId}-${exeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
	const defaultIcon = iconUrl('mimetypes/24/application-x-executable.png');

	return api.openWindow({
		title: exeName,
		appId,
		icon: defaultIcon,
		width: 640,
		height: 460,
		minWidth: 220,
		minHeight: 160,
		resizable: true,
		frameless: true,
		render: (win: DesktopWindow) => {
			win.element.classList.add('vo-window-win32-seamless');

			const dwmWin = document.createElement('div');
			dwmWin.className = 'w32-dwm-win';
			dwmWin.dataset.dwmStyle = mount.dwmStyle;
			dwmWin.dataset.active = 'true';
			dwmWin.dataset.maximized = 'false';
			dwmWin.style.position = 'relative';
			dwmWin.style.width = '100%';
			dwmWin.style.height = '100%';

			const glassSheet = document.createElement('div');
			glassSheet.className = 'w32-dwm-glass-sheet';

			const titlebar = document.createElement('div');
			titlebar.className = 'w32-dwm-titlebar';

			const dwmIcon = document.createElement('img');
			dwmIcon.className = 'w32-dwm-icon';
			dwmIcon.src = defaultIcon;
			dwmIcon.alt = '';
			dwmIcon.draggable = false;

			const dwmTitle = document.createElement('span');
			dwmTitle.className = 'w32-dwm-title';
			dwmTitle.textContent = exeName;

			const controls = document.createElement('div');
			controls.className = 'w32-dwm-controls';

			const makeCaptionBtn = (
				kind: 'min' | 'max' | 'close',
				label: string,
				onClick: () => void,
			): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = `w32-dwm-btn w32-dwm-btn-${kind}`;
				btn.title = label;
				btn.setAttribute('aria-label', label);
				btn.appendChild(createDwmButtonGlyph(kind));
				btn.addEventListener('pointerdown', (ev) => {
					ev.stopPropagation();
				});
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					onClick();
				});
				return btn;
			};

			controls.append(
				makeCaptionBtn('min', 'Minimize', () => win.minimize()),
				makeCaptionBtn('max', 'Maximize', () => win.toggleMaximize()),
				makeCaptionBtn('close', 'Close', () => win.close()),
			);
			titlebar.append(dwmIcon, dwmTitle, controls);

			const unbindTitlebar = win.bindTitlebar(titlebar);
			const unsubState = win.onStateChange?.(({ focused, maximized }) => {
				dwmWin.dataset.active = String(focused);
				dwmWin.dataset.maximized = String(maximized);
			});

			const clientWrap = document.createElement('div');
			clientWrap.className = 'w32-dwm-client';
			clientWrap.style.display = 'flex';
			clientWrap.style.flexDirection = 'column';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';

			clientWrap.append(stage);
			dwmWin.append(glassSheet, titlebar, clientWrap);
			win.content.replaceChildren(dwmWin);

			const abortController = new AbortController();
			let disposed = false;
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: exeName,
				windowTitle: exeName,
				workingSetBytes: 8 * 1024 * 1024,
				terminate: () => win.close(),
			});

			const setWindowTitle = (nextTitle: string): void => {
				const clean = nextTitle.trim();
				if (!clean || disposed) return;
				dwmTitle.textContent = clean;
				win.setTitle(clean);
				processHandle.updateTitle(clean);
			};

			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: mount.winTheme,
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						setWindowTitle(title);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						{ id: appId },
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});

			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});

			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				dwmWin.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				minWidth: 220,
				minHeight: 160,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				processHandle.unregister();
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
				targetEl.textContent = `VM disk path: ${vmMountPathToWinPath(mount.vmId, normRel)} (${mount.displayLabel})`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.border = '1px solid #808080';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) lines.push('', 'stderr:', stderrChunks.join(''));
				if (detail) lines.push('', detail);
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				stage.replaceChildren(errorPane);
			};

			const boot = async (): Promise<void> => {
				try {
					const [exeBytes, vibeKernel] = await Promise.all([
						mount.readFile(normRel),
						getKernel(),
					]);
					if (disposed || !renderer) return;

					const iconDataUrl = extractPePrimaryIconDataUrl(exeBytes, { size: 32 });
					if (iconDataUrl && !disposed) {
						dwmIcon.src = iconDataUrl;
						win.setIcon(iconDataUrl);
					}

					const vmFs = createVmMountedNtFs(vibeKernel.fs, mount);
					const ntKernel = new NtKernel(vmFs);
					await ntKernel.init();
					if (disposed || !renderer) return;

					const files: Record<string, Uint8Array> = {
						[exeName.toLowerCase()]: exeBytes,
					};

					// Pre-stage companion DLLs in the same folder on the VM disk (best effort).
					try {
						const siblings = await mount.listDir(parentRel);
						const dllCandidates = siblings
							.filter(
								(e) =>
									!e.directory &&
									/\.dll$/i.test(e.name) &&
									e.size > 0 &&
									e.size <= 16 * 1024 * 1024 &&
									!HLE_OVERRIDE_DLLS.has(e.name.toLowerCase()),
							)
							.slice(0, 12);
						await Promise.all(
							dllCandidates.map(async (entry) => {
								try {
									files[entry.name.toLowerCase()] = await mount.readFile(entry.relPath);
								} catch {
									// Ignore unreadable companion DLL.
								}
							}),
						);
					} catch {
						// Companion scan is best effort; runtime DLL lookup also reads C:\ directly.
					}
					if (disposed || !renderer) return;

					const launchArgs = extraArgs.filter((a) => a.length > 0);
					const commandLine =
						launchArgs.length > 0
							? [exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: exeName;

					const hleKernel = new X86HleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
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
							onShellExecute: (req) => {
								if (disposed) return false;
								return handleWin32ShellExecute(api, req);
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit')) {
									closeImmediately();
								}
							},
						},
					});

					await hleKernel.loadBundle({
						exeName,
						files,
						args: launchArgs.length > 0 ? [...launchArgs] : undefined,
						cwd: cwdWin,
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
								closeImmediately();
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${exeName} exited with code ${result.exitCode}\n\n${extra}`
									: `${exeName} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${exeName} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${exeName}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${exeName}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				dwmWin.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				unbindTitlebar();
				unsubState?.();
				stopRuntime();
			};
		},
	});
}
