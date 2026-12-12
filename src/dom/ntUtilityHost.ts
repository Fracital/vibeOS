// Opens the pure TS NT utilities (Control Panel, rundll32, cmd, msiexec, MMC) as desktop windows.
// Inside a Windows session the DesktopAPI handed in is the session's own, so each window gets
// that era's frame; the hosts render the era-matching client area themselves.

import type { DesktopAPI, DesktopWindow } from './types';
import {
	createControlPanelWindow,
	defaultControlPanelRegistry,
	type ControlPanelSettingsState,
	type ControlPanelWindowHandle,
} from '../nt/controlPanelHost';
import { runDll32 } from '../nt/rundll32';
import { CmdProcessor, createNtFsAdapter, type CmdProcessProvider } from '../nt/cmdProcessor';
import {
	MsiExecEngine,
	parseMsiCommandLine,
	parseMsiPackage,
	type MsiExecutionResult,
	type MsiVirtualFs,
} from '../nt/msiexec';
import {
	MmcHost,
	getMmcThemeCss,
	renderMmcSnapInHtml,
	type EventLogChannel,
	type MmcSnapInView,
	type MmcTheme,
} from '../nt/mmc';
import { ServiceControlManager } from '../nt/services';
import type { NtKernel } from '../nt/ntoskrnl';
import type { NtProcessRecord } from '../nt/types';
import { getWindowsEraIcon } from '../nt/x86hle/kernelDesktop';
import {
	listLiveWin32Processes,
	registerLiveWin32Process,
	terminateLiveWin32Process,
} from './win32ProcessRegistry';
import {
	cmdEraInfoFor,
	controlPanelEraFor,
	mmcThemeFor,
	parseCmdSwitches,
	type NtMmcSnapIn,
	type NtUtilityEra,
	type NtUtilityRoute,
} from './ntUtilityRoute';
import './ntUtilityHost.css';

export interface NtUtilityContext {
	// the API windows open on: a Windows session's own API keeps them inside its desktop
	api: DesktopAPI;
	era: NtUtilityEra;
	// separates per-edition state (services, Control Panel settings) between sessions
	profileKey: string;
	getNtKernel(): Promise<NtKernel>;
	// ShellExecute for anything the utilities start (cmd's start, rundll32 url.dll, Admin Tools)
	launch(command: string, parameters?: string): boolean;
	openUrl(url: string): void;
}

export interface NtMsiPackageSource {
	// path msiexec reports and the engine opens (a Windows path, or a POSIX path of the vibeOS fs)
	path: string;
	// bytes for packages the NT fs cannot reach, such as files on a mounted VM disk
	readBytes?: () => Promise<Uint8Array>;
}

// one SCM per Windows edition so services.msc and "net start" in cmd see the same services
const scmByProfile = new Map<string, ServiceControlManager>();
const mmcHostByProfile = new Map<string, MmcHost>();
const controlPanelSettingsByProfile = new Map<string, Partial<ControlPanelSettingsState>>();

function scmFor(ctx: NtUtilityContext): ServiceControlManager {
	let scm = scmByProfile.get(ctx.profileKey);
	if (!scm) {
		scm = new ServiceControlManager({ era: ctx.era });
		scmByProfile.set(ctx.profileKey, scm);
	}
	return scm;
}

function mmcHostFor(ctx: NtUtilityContext): MmcHost {
	let host = mmcHostByProfile.get(ctx.profileKey);
	if (!host) {
		host = new MmcHost({ scm: scmFor(ctx) });
		mmcHostByProfile.set(ctx.profileKey, host);
	}
	return host;
}

export function openNtUtilityRoute(ctx: NtUtilityContext, route: NtUtilityRoute): boolean {
	switch (route.kind) {
		case 'control-panel':
			openNtControlPanel(ctx, route.applet, route.subIndex, route.tab);
			return true;
		case 'rundll32':
			void openNtRundll32(ctx, route.commandLine);
			return true;
		case 'cmd':
			openNtCommandPrompt(ctx, route.argsString);
			return true;
		case 'msiexec':
			openNtMsiexec(ctx, route.argsString);
			return true;
		case 'mmc':
			openNtMmc(ctx, route.snapIn);
			return true;
		case 'admin-tools':
			openNtAdminTools(ctx);
			return true;
	}
}

// ---------------------------------------------------------------------------
// Control Panel
// ---------------------------------------------------------------------------

function mountControlPanel(ctx: NtUtilityContext, handle: ControlPanelWindowHandle): DesktopWindow {
	const cpEra = controlPanelEraFor(ctx.era);
	const titleFor = (): string => {
		const state = handle.getState();
		const applet = state.activeAppletId ? handle.registry.getApplet(state.activeAppletId) : undefined;
		if (!applet) return 'Control Panel';

		// main.cpl holds two applets (@0 Mouse, @1 Keyboard); the title names the one asked for
		const subApplets = applet.subApplets ?? [];
		if (subApplets.length > 1 && subApplets[state.activeSubIndex]) return subApplets[state.activeSubIndex];
		return handle.registry.getAppletDisplayName(applet, cpEra);
	};
	return ctx.api.openWindow({
		title: titleFor(),
		appId: 'nt-control-panel',
		icon: getWindowsEraIcon(ctx.era, 'control-panel'),
		width: 780,
		height: 540,
		minWidth: 480,
		minHeight: 340,
		render(win) {
			win.content.classList.add('ntu-client');
			if (handle.element) win.content.appendChild(handle.element);

			// the host re-renders on every navigation; the title follows the open applet like Windows does
			const observer = new MutationObserver(() => win.setTitle(titleFor()));
			if (handle.element) observer.observe(handle.element, { childList: true });
			return () => {
				observer.disconnect();
				controlPanelSettingsByProfile.set(ctx.profileKey, handle.getSettings());
				handle.destroy();
			};
		},
	});
}

export function openNtControlPanel(
	ctx: NtUtilityContext,
	applet: string | null,
	subIndex = 0,
	tab?: number | string,
): DesktopWindow {
	const handle = createControlPanelWindow(controlPanelEraFor(ctx.era), {
		document,
		registry: defaultControlPanelRegistry,
		initialSettings: controlPanelSettingsByProfile.get(ctx.profileKey),
	});
	if (applet) {
		const result = handle.openApplet(applet, subIndex, tab);
		if (!result.ok) handle.openHome();
	}
	return mountControlPanel(ctx, handle);
}

// ---------------------------------------------------------------------------
// rundll32
// ---------------------------------------------------------------------------

export async function openNtRundll32(ctx: NtUtilityContext, commandLine: string): Promise<void> {
	try {
		const result = await runDll32(commandLine, {
			era: controlPanelEraFor(ctx.era),
			controlPanelOptions: {
				document,
				initialSettings: controlPanelSettingsByProfile.get(ctx.profileKey),
			},
			onFileProtocolHandler: (req) => {
				if (req.kind === 'url') {
					ctx.openUrl(req.target);
					return true;
				}
				return ctx.launch(req.target);
			},
			// locking and suspending the session have no host here: report failure like a denied call
			onLockWorkStation: () => false,
			onSetSuspendState: () => false,
			onPrintUIEntry: () => {
				openNtControlPanel(ctx, null);
				return true;
			},
		});
		const cpWindow = result.controlPanelWindow;
		if (cpWindow) {
			// Control_RunDLL with a missing applet still shows the folder, as shell32 does
			if (!result.ok) cpWindow.openHome();
			mountControlPanel(ctx, cpWindow);
		}
	} catch (err) {
		console.warn('[rundll32] dispatch failed', err);
	}
}

// ---------------------------------------------------------------------------
// cmd.exe
// ---------------------------------------------------------------------------

function toProcessRecord(p: ReturnType<typeof listLiveWin32Processes>[number]): NtProcessRecord {
	return {
		pid: p.pid,
		parentPid: p.parentPid,
		imageName: p.imageName,
		commandLine: p.imageName,
		sessionName: p.sessionId === 0 ? 'Services' : 'Console',
		sessionId: p.sessionId,
		memUsageKb: Math.round(p.workingSetBytes / 1024),
		exitCode: null,
		startedAt: p.startedAt,
	};
}

// tasklist and taskkill act on the same live process table Task Manager shows
const liveProcessProvider: CmdProcessProvider = {
	listProcesses: () => listLiveWin32Processes().map(toProcessRecord),
	killByPid: (pid) => terminateLiveWin32Process(pid),
	killByImageName: (imageName) => {
		const lower = imageName.toLowerCase();
		let killed = 0;
		for (const p of listLiveWin32Processes()) {
			if (p.imageName.toLowerCase() === lower && terminateLiveWin32Process(p.pid)) killed++;
		}
		return killed;
	},
};

function isSimpleCommandLine(line: string): boolean {
	return !/[|&<>]/.test(line);
}

export function openNtCommandPrompt(ctx: NtUtilityContext, argsString = ''): DesktopWindow {
	const info = cmdEraInfoFor(ctx.era);
	const switches = parseCmdSwitches(argsString);
	const modernTerminal = ctx.era === 'win11';
	return ctx.api.openWindow({
		title: modernTerminal ? 'Command Prompt' : 'C:\\WINDOWS\\system32\\cmd.exe',
		appId: 'nt-cmd',
		icon: getWindowsEraIcon(ctx.era, 'terminal'),
		width: 680,
		height: 420,
		minWidth: 320,
		minHeight: 200,
		render(win) {
			win.content.classList.add('ntu-client');
			const root = document.createElement('div');
			root.className = `ntu-cmd ntu-cmd-${ctx.era}${modernTerminal ? ' ntu-cmd-terminal' : ''}`;
			const output = document.createElement('pre');
			output.className = 'ntu-cmd-output';
			const line = document.createElement('div');
			line.className = 'ntu-cmd-line';
			const prompt = document.createElement('span');
			prompt.className = 'ntu-cmd-prompt';
			const input = document.createElement('input');
			input.className = 'ntu-cmd-input';
			input.type = 'text';
			input.spellcheck = false;
			input.autocomplete = 'off';
			input.setAttribute('aria-label', 'Command input');
			line.append(prompt, input);
			root.append(output, line);
			win.content.appendChild(root);

			let disposed = false;
			let busy = true;
			let processor: CmdProcessor | null = null;
			const history: string[] = [];
			let historyIndex = 0;

			const write = (text: string): void => {
				appendVtText(output, text.replace(/\r\n/g, '\n'));
				root.scrollTop = root.scrollHeight;
			};
			const defaultWindowTitle = modernTerminal ? 'Command Prompt' : 'C:\\WINDOWS\\system32\\cmd.exe';
			const updatePrompt = (): void => {
				prompt.textContent = processor ? processor.formatPrompt() : '';
				line.hidden = busy;
			};

			const processHandle = registerLiveWin32Process({
				imageName: 'cmd.exe',
				windowTitle: 'Command Prompt',
				workingSetBytes: 2 * 1024 * 1024,
				terminate: () => {
					if (!disposed) win.close();
				},
			});

			const run = async (commandLine: string): Promise<{ exited: boolean; clearedEmpty: boolean }> => {
				if (!processor) return { exited: false, clearedEmpty: false };
				const result = await processor.execute(commandLine);
				if (disposed) return { exited: true, clearedEmpty: false };
				if (result.cleared) {
					output.textContent = '';
					root.scrollTop = 0;
				}
				if (result.color) {
					root.style.backgroundColor = result.color.bg;
					root.style.color = result.color.fg;
				}
				if (result.title !== undefined) {
					win.setTitle(result.title || defaultWindowTitle);
				}
				if (result.dimensions) {
					root.dataset.cols = String(result.dimensions.cols);
					root.dataset.lines = String(result.dimensions.lines);
					const width = Math.max(320, Math.min(1400, Math.round(result.dimensions.cols * 8.4 + 24)));
					const height = Math.max(200, Math.min(900, Math.round(result.dimensions.lines * 17 + 44)));
					win.setSize(width, height);
				}
				if (result.codePage !== undefined) {
					root.dataset.codePage = String(result.codePage);
				}
				let stderr = result.stderr;
				// real cmd starts GUI programs it finds on PATH; the session launcher stands in for PATH here
				if (result.exitCode === 9009 && isSimpleCommandLine(commandLine)) {
					const { target, rest } = splitCommand(commandLine);
					if (ctx.launch(target, rest)) stderr = '';
				}
				write(result.stdout);
				write(stderr);
				return { exited: result.exited, clearedEmpty: result.cleared && !result.stdout && !stderr };
			};

			const submit = async (): Promise<void> => {
				if (busy || !processor) return;
				const text = input.value;
				input.value = '';
				write(`${processor.formatPrompt()}${text}\n`);
				if (text.trim()) {
					history.push(text);
					historyIndex = history.length;
				}
				busy = true;
				updatePrompt();
				const { exited, clearedEmpty } = await run(text);
				if (disposed) return;
				if (exited) {
					win.close();
					return;
				}
				if (!clearedEmpty) write('\n');
				busy = false;
				updatePrompt();
				input.focus();
			};

			input.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					void submit();
				} else if (event.key === 'ArrowUp' && history.length > 0) {
					event.preventDefault();
					historyIndex = Math.max(0, historyIndex - 1);
					input.value = history[historyIndex] ?? '';
				} else if (event.key === 'ArrowDown' && history.length > 0) {
					event.preventDefault();
					historyIndex = Math.min(history.length, historyIndex + 1);
					input.value = history[historyIndex] ?? '';
				}
			});
			root.addEventListener('mouseup', () => {
				if (!window.getSelection()?.toString()) input.focus();
			});

			const boot = async (): Promise<void> => {
				let fs: ReturnType<typeof createNtFsAdapter> | undefined;
				let registry: NtKernel['registry'] | undefined;
				try {
					const kernel = await ctx.getNtKernel();
					fs = createNtFsAdapter(kernel.fs, `${kernel.objectManager.prefix}/drive_c`);
					registry = kernel.registry;
				} catch (err) {
					// without the NT kernel the shell still runs on its in-memory drive
					console.warn('[cmd] NT kernel unavailable, using memory fs', err);
				}
				if (disposed) return;
				processor = new CmdProcessor({
					fs,
					registry,
					processes: liveProcessProvider,
					scm: scmFor(ctx),
					cwd: info.cwd,
					host: { osName: info.osName, osVersion: info.osVersion, osBuild: info.osBuild },
					onLaunchApp: (target, args) => ctx.launch(target, args.join(' ')),
					vt: true,
				});
				if (!switches.initial) write(`${info.banner}\n\n`);
				if (switches.initial) {
					const { exited, clearedEmpty } = await run(switches.initial);
					if (disposed) return;
					if (exited || switches.closeAfter) {
						win.close();
						return;
					}
					if (!clearedEmpty) write('\n');
				}
				busy = false;
				updatePrompt();
				input.focus();
			};
			updatePrompt();
			void boot();

			return () => {
				disposed = true;
				processHandle.unregister();
			};
		},
	});
}

// the 16 console colours of the Windows 10 Campbell scheme, for SGR 30-37 and 90-97
const VT_COLORS = ['#0c0c0c', '#c50f1f', '#13a10e', '#c19c00', '#0037da', '#881798', '#3a96dd', '#cccccc', '#767676', '#e74856', '#16c60c', '#f9f1a5', '#3b78ff', '#b4009e', '#61d6d6', '#f2f2f2'];

// appends text to the console, turning SGR colour sequences (ESC [ n m) into coloured spans; any
// other escape is dropped instead of printed
function appendVtText(output: HTMLElement, text: string): void {
	if (!text.includes('\x1b')) {
		output.append(text);
		return;
	}
	let color = '';
	let bold = false;
	const re = /\x1b\[([0-9;]*)([A-Za-z])/g;
	let last = 0;
	const flush = (chunk: string): void => {
		if (!chunk) return;
		if (!color && !bold) {
			output.append(chunk);
			return;
		}
		const span = document.createElement('span');
		span.textContent = chunk;
		if (color) span.style.color = color;
		if (bold) span.style.fontWeight = 'bold';
		output.append(span);
	};
	for (let m = re.exec(text); m; m = re.exec(text)) {
		flush(text.slice(last, m.index));
		last = re.lastIndex;
		if (m[2] !== 'm') continue;
		for (const part of (m[1] || '0').split(';')) {
			const n = Number(part);
			if (n === 0) {
				color = '';
				bold = false;
			} else if (n === 1) bold = true;
			else if (n === 22) bold = false;
			else if (n === 39) color = '';
			else if (n >= 30 && n <= 37) color = VT_COLORS[n - 30];
			else if (n >= 90 && n <= 97) color = VT_COLORS[n - 90 + 8];
		}
	}
	flush(text.slice(last));
}

function splitCommand(commandLine: string): { target: string; rest: string } {
	const trimmed = commandLine.trim();
	if (trimmed.startsWith('"')) {
		const close = trimmed.indexOf('"', 1);
		if (close > 0) return { target: trimmed.slice(1, close), rest: trimmed.slice(close + 1).trim() };
	}
	const space = trimmed.search(/\s/);
	return space < 0 ? { target: trimmed, rest: '' } : { target: trimmed.slice(0, space), rest: trimmed.slice(space + 1).trim() };
}

// ---------------------------------------------------------------------------
// msiexec
// ---------------------------------------------------------------------------

function createKernelMsiFs(kernel: NtKernel, overridePath?: string, overrideBytes?: Uint8Array): MsiVirtualFs {
	const toPosix = (winPath: string): string => kernel.objectManager.windowsToPosix(winPath);
	const isOverride = (winPath: string): boolean =>
		overridePath !== undefined && overrideBytes !== undefined && winPath.toLowerCase() === overridePath.toLowerCase();
	return {
		exists: async (winPath) => isOverride(winPath) || kernel.fs.exists(toPosix(winPath)),
		readBytes: async (winPath) =>
			isOverride(winPath) && overrideBytes ? overrideBytes : kernel.fs.readFileBytes(toPosix(winPath)),
		writeBytes: (winPath, data) => kernel.fs.writeFileBytes(toPosix(winPath), data),
		mkdir: (winPath, recursive = true) => kernel.fs.mkdir(toPosix(winPath), { recursive }),
		unlink: (winPath) => kernel.fs.rm(toPosix(winPath), { recursive: false }),
		rmdir: (winPath, recursive = false) => kernel.fs.rm(toPosix(winPath), { recursive }),
	};
}

function msiCommandFor(source: NtMsiPackageSource): string {
	return `/i "${source.path}"`;
}

export function openNtMsiPackage(ctx: NtUtilityContext, source: NtMsiPackageSource): DesktopWindow {
	return openNtMsiexec(ctx, msiCommandFor(source), source);
}

export function openNtMsiexec(ctx: NtUtilityContext, argsString: string, source?: NtMsiPackageSource): DesktopWindow {
	const parsed = parseMsiCommandLine(argsString);
	const modern = ctx.era === 'win7' || ctx.era === 'win81' || ctx.era === 'win10' || ctx.era === 'win11';
	const packageName = parsed.target ? parsed.target.replace(/^.*[\\/]/, '') : 'Windows Installer';
	return ctx.api.openWindow({
		title: parsed.action === 'help' ? 'Windows Installer' : packageName,
		appId: 'nt-msiexec',
		icon: getWindowsEraIcon(ctx.era, 'setup'),
		width: 500,
		height: 390,
		minWidth: 380,
		minHeight: 300,
		render(win) {
			win.content.classList.add('ntu-client');
			const root = document.createElement('div');
			root.className = `ntu-msi ntu-msi-${modern ? 'modern' : ctx.era === 'winxp' ? 'xp' : 'classic'}`;
			const banner = document.createElement('div');
			banner.className = 'ntu-msi-banner';
			const heading = document.createElement('h1');
			heading.className = 'ntu-msi-heading';
			const sub = document.createElement('p');
			sub.className = 'ntu-msi-sub';
			banner.append(heading, sub);
			const body = document.createElement('div');
			body.className = 'ntu-msi-body';
			const progress = document.createElement('progress');
			progress.className = 'ntu-msi-progress';
			progress.hidden = true;
			const log = document.createElement('pre');
			log.className = 'ntu-msi-log';
			log.hidden = true;
			body.append(progress, log);
			const buttons = document.createElement('div');
			buttons.className = 'ntu-msi-buttons';
			const primary = document.createElement('button');
			primary.type = 'button';
			primary.className = 'ntu-msi-btn';
			const cancel = document.createElement('button');
			cancel.type = 'button';
			cancel.className = 'ntu-msi-btn';
			cancel.textContent = 'Cancel';
			buttons.append(primary, cancel);
			root.append(banner, body, buttons);
			win.content.appendChild(root);

			let disposed = false;
			let onPrimary: (() => void) | null = null;
			primary.addEventListener('click', () => onPrimary?.());
			cancel.addEventListener('click', () => win.close());

			const processHandle = registerLiveWin32Process({
				imageName: 'msiexec.exe',
				windowTitle: packageName,
				workingSetBytes: 6 * 1024 * 1024,
				terminate: () => {
					if (!disposed) win.close();
				},
			});

			const page = (title: string, text: string, primaryLabel: string | null, action: (() => void) | null): void => {
				heading.textContent = title;
				sub.textContent = text;
				primary.hidden = primaryLabel === null;
				primary.textContent = primaryLabel ?? '';
				primary.disabled = false;
				onPrimary = action;
			};

			const showResult = (result: MsiExecutionResult, productName: string): void => {
				progress.hidden = true;
				log.hidden = false;
				log.textContent = result.log.join('\n');
				cancel.hidden = true;
				if (result.ok) {
					page(
						`Completed the ${productName} Setup Wizard`,
						result.action === 'uninstall'
							? `${productName} has been removed from your computer.`
							: `${productName} has been installed${result.installDir ? ` in ${result.installDir}` : ''}.`,
						'Finish',
						() => win.close(),
					);
				} else {
					page(
						`${productName} Setup Wizard ended prematurely`,
						`${result.error ?? 'The installation failed.'} (error ${result.exitCode})`,
						'Finish',
						() => win.close(),
					);
				}
			};

			if (parsed.action === 'help') {
				log.hidden = false;
				log.textContent = [
					'Windows (R) Installer.',
					'',
					'msiexec /Option <Required Parameter> [Optional Parameter]',
					'',
					'Install Options',
					'	</package | /i> <Product.msi>',
					'	/a <Product.msi>',
					'	</uninstall | /x> <Product.msi | ProductCode>',
					'	/f <Product.msi | ProductCode>',
					'Display Options',
					'	/quiet  /passive  /q[n|b|r|f]',
					'Logging Options',
					'	/l*v <LogFile>',
				].join('\n');
				page('Windows Installer', 'Command line options', 'OK', () => win.close());
				cancel.hidden = true;
				return () => {
					disposed = true;
					processHandle.unregister();
				};
			}

			page('Windows Installer', 'Preparing to install...', null, null);
			progress.hidden = false;

			const start = async (): Promise<void> => {
				let kernel: NtKernel;
				let overrideBytes: Uint8Array | undefined;
				try {
					kernel = await ctx.getNtKernel();
					if (source?.readBytes) overrideBytes = await source.readBytes();
				} catch (err) {
					if (disposed) return;
					progress.hidden = true;
					const detail = err instanceof Error ? err.message : String(err);
					page('Windows Installer', `The installer could not start: ${detail}`, 'OK', () => win.close());
					return;
				}
				if (disposed) return;
				const fs = createKernelMsiFs(kernel, source?.readBytes ? parsed.target : undefined, overrideBytes);

				let productName = packageName;
				let manufacturer = '';
				let version = '';
				if (parsed.action !== 'uninstall' || /\.msi$/i.test(parsed.target)) {
					try {
						const manifest = parseMsiPackage(await fs.readBytes(parsed.target));
						productName = manifest.productName || packageName;
						manufacturer = manifest.manufacturer;
						version = manifest.productVersion;
					} catch {
						if (disposed) return;
						progress.hidden = true;
						// error 1620, worded as Windows Installer words it
						page(
							'Windows Installer',
							'This installation package could not be opened. Contact the application vendor ' +
								'to verify that this is a valid Windows Installer package.',
							'OK',
							() => win.close(),
						);
						return;
					}
				}
				if (disposed) return;
				win.setTitle(`${productName} Setup`);

				const execute = async (): Promise<void> => {
					primary.disabled = true;
					cancel.disabled = true;
					progress.hidden = false;
					page(
						parsed.action === 'uninstall' ? `Removing ${productName}` : `Installing ${productName}`,
						'Please wait while the Setup Wizard installs the program. This may take several minutes.',
						null,
						null,
					);
					let result: MsiExecutionResult;
					try {
						result = await new MsiExecEngine({ fs, registry: kernel.registry }).run(argsString);
					} catch (err) {
						if (disposed) return;
						progress.hidden = true;
						const detail = err instanceof Error ? err.message : String(err);
						page('Windows Installer', `Installation failed: ${detail}`, 'Finish', () => win.close());
						return;
					}
					if (disposed) return;
					cancel.disabled = false;
					showResult(result, productName);
				};

				progress.hidden = true;
				if (parsed.uiLevel === 'none' || parsed.uiLevel === 'basic') {
					void execute();
					return;
				}
				const uninstall = parsed.action === 'uninstall';
				const verb = uninstall ? 'Remove' : 'Install';
				const about = [manufacturer, version].filter(Boolean).join(' ') || productName;
				page(
					uninstall ? `Remove ${productName}` : `Welcome to the ${productName} Setup Wizard`,
					`${about}. Click ${verb} to continue or Cancel to exit the Setup Wizard.`,
					verb,
					() => void execute(),
				);
			};
			void start();

			return () => {
				disposed = true;
				processHandle.unregister();
			};
		},
	});
}

// ---------------------------------------------------------------------------
// MMC snap-ins and Administrative Tools
// ---------------------------------------------------------------------------

function ensureMmcThemeCss(theme: MmcTheme): void {
	if (document.head.querySelector(`style[data-ntu-mmc-theme="${theme}"]`)) return;
	const style = document.createElement('style');
	style.dataset.ntuMmcTheme = theme;
	style.textContent = getMmcThemeCss(theme);
	document.head.appendChild(style);
}

const SNAPIN_TITLES: Readonly<Record<NtMmcSnapIn, string>> = {
	'devmgmt.msc': 'Device Manager',
	'services.msc': 'Services',
	'eventvwr.msc': 'Event Viewer',
	'diskmgmt.msc': 'Disk Management',
};

export function openNtMmc(ctx: NtUtilityContext, snapIn: NtMmcSnapIn): DesktopWindow {
	const theme = mmcThemeFor(ctx.era);
	const host = mmcHostFor(ctx);
	return ctx.api.openWindow({
		title: SNAPIN_TITLES[snapIn],
		appId: 'nt-mmc',
		icon: getWindowsEraIcon(ctx.era, 'system-tools'),
		width: 820,
		height: 520,
		minWidth: 480,
		minHeight: 300,
		render(win) {
			win.content.classList.add('ntu-client');
			ensureMmcThemeCss(theme);
			const holder = document.createElement('div');
			holder.className = 'ntu-mmc';
			win.content.appendChild(holder);

			let disposed = false;
			let category: string | undefined;
			let channel: EventLogChannel | undefined;
			let selectedRow: string | null = null;
			let statusOverride: string | null = null;

			const processHandle = registerLiveWin32Process({
				imageName: 'mmc.exe',
				windowTitle: SNAPIN_TITLES[snapIn],
				workingSetBytes: 12 * 1024 * 1024,
				terminate: () => {
					if (!disposed) win.close();
				},
			});

			const render = (): void => {
				const view: MmcSnapInView = host.openSnapIn(snapIn, { category, channel });
				if (statusOverride) view.statusBarText = statusOverride;
				holder.innerHTML = renderMmcSnapInHtml(view, theme);
				if (selectedRow) {
					for (const row of holder.querySelectorAll<HTMLElement>('.mmc-row')) {
						if (row.dataset.rowId === selectedRow) row.classList.add('is-selected');
					}
				}
			};

			holder.addEventListener('click', (event) => {
				const target = event.target as HTMLElement;
				const action = target.closest<HTMLElement>('.mmc-action-btn')?.dataset.action;
				if (action) {
					statusOverride = runMmcAction(host, snapIn, action, selectedRow, channel);
					render();
					return;
				}
				const row = target.closest<HTMLElement>('.mmc-row');
				if (row) {
					selectedRow = row.dataset.rowId ?? null;
					for (const other of holder.querySelectorAll('.mmc-row.is-selected')) other.classList.remove('is-selected');
					row.classList.add('is-selected');
					return;
				}
				const node = target.closest<HTMLElement>('.mmc-tree-item')?.dataset.nodeId;
				if (!node) return;
				event.stopPropagation();
				statusOverride = null;
				if (node.startsWith('cat:')) category = node.slice(4);
				else if (node === 'root-devmgmt') category = undefined;
				else if (node.startsWith('channel:')) channel = node.slice(8) as EventLogChannel;
				else return;
				selectedRow = null;
				render();
			});

			render();
			return () => {
				disposed = true;
				processHandle.unregister();
			};
		},
	});
}

function runMmcAction(
	host: MmcHost,
	snapIn: NtMmcSnapIn,
	action: string,
	selectedRow: string | null,
	channel: EventLogChannel | undefined,
): string | null {
	if (snapIn === 'services.msc' && ['start', 'stop', 'pause', 'restart'].includes(action)) {
		if (!selectedRow) return 'Select a service first.';
		return host.controlServiceAction(selectedRow, action as 'start' | 'stop' | 'pause' | 'restart').message;
	}
	if (snapIn === 'eventvwr.msc' && action === 'clear-log') {
		const active = channel ?? 'System';
		const cleared = host.eventLog.clearChannel(active);
		return `Cleared ${cleared} event(s) from ${active}.`;
	}
	if (action === 'refresh' || action === 'rescan' || action === 'scan-hardware') return null;
	return 'This action is not available in this snap-in.';
}

const ADMIN_TOOL_ENTRIES: ReadonlyArray<{ snapIn: NtMmcSnapIn; description: string }> = [
	{ snapIn: 'devmgmt.msc', description: 'View and update hardware settings and driver software.' },
	{ snapIn: 'diskmgmt.msc', description: 'Manage disks, partitions and volumes.' },
	{ snapIn: 'eventvwr.msc', description: 'View monitoring and troubleshooting messages.' },
	{ snapIn: 'services.msc', description: 'Start, stop and configure Windows services.' },
];

export function openNtAdminTools(ctx: NtUtilityContext): DesktopWindow {
	const theme = mmcThemeFor(ctx.era);
	return ctx.api.openWindow({
		title: 'Administrative Tools',
		appId: 'nt-admin-tools',
		icon: getWindowsEraIcon(ctx.era, 'system-tools'),
		width: 520,
		height: 360,
		minWidth: 320,
		minHeight: 240,
		render(win) {
			win.content.classList.add('ntu-client');
			const root = document.createElement('div');
			root.className = `ntu-admin ntu-admin-${theme}`;
			const list = document.createElement('ul');
			list.className = 'ntu-admin-list';
			for (const entry of ADMIN_TOOL_ENTRIES) {
				const item = document.createElement('li');
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'ntu-admin-item';
				const icon = document.createElement('img');
				icon.src = getWindowsEraIcon(ctx.era, 'system-tools');
				icon.alt = '';
				const label = document.createElement('span');
				label.className = 'ntu-admin-label';
				label.textContent = SNAPIN_TITLES[entry.snapIn];
				const desc = document.createElement('span');
				desc.className = 'ntu-admin-desc';
				desc.textContent = entry.description;
				button.append(icon, label, desc);
				button.addEventListener('dblclick', () => openNtMmc(ctx, entry.snapIn));
				button.addEventListener('keydown', (event) => {
					if (event.key === 'Enter') openNtMmc(ctx, entry.snapIn);
				});
				item.appendChild(button);
				list.appendChild(item);
			}
			root.appendChild(list);
			win.content.appendChild(root);
		},
	});
}
