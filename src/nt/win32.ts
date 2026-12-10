// Win32 API shim (kernel32, ntdll, user32, gdi32, advapi32) and built-in Windows program dispatcher.

import type { NtKernel } from './ntoskrnl';
import { CmdInterpreter, evaluateArithmetic } from './cmdInterpreter';
import { regTypeName } from './registry';
import {
	INVALID_HANDLE_VALUE,
	NtAccessMask,
	NtFileDisposition,
	NtStatus,
	ntSuccess,
	RegValueType,
	WINDOWS_VERSION_PROFILES,
	type NtHandle,
	type NtIoStreams,
	type NtStatusCode,
	type WindowsVersionKey,
} from './types';

export const WIN32_DLL_EXPORTS: Record<string, readonly string[]> = {
	'ntdll.dll': [
		'NtCreateFile',
		'NtReadFile',
		'NtWriteFile',
		'NtClose',
		'NtQueryDirectoryFile',
		'NtQuerySystemInformation',
		'NtOpenKey',
		'NtCreateKey',
		'NtQueryValueKey',
		'NtSetValueKey',
		'NtTerminateProcess',
		'RtlGetVersion',
		'RtlInitUnicodeString',
		'RtlAllocateHeap',
		'RtlFreeHeap',
	],
	'kernel32.dll': [
		'CreateFileW',
		'CreateFileA',
		'ReadFile',
		'WriteFile',
		'CloseHandle',
		'GetEnvironmentVariableW',
		'SetEnvironmentVariableW',
		'GetVersionExW',
		'GetModuleHandleW',
		'GetModuleHandleA',
		'GetProcAddress',
		'ExitProcess',
		'GetCurrentDirectoryW',
		'SetCurrentDirectoryW',
		'GetLastError',
		'SetLastError',
		'GetSystemDirectoryW',
		'GetWindowsDirectoryW',
		'GetStdHandle',
		'WriteConsoleW',
		'GetCommandLineW',
		'VirtualAlloc',
		'VirtualFree',
	],
	'user32.dll': [
		'MessageBoxW',
		'MessageBoxA',
		'CreateWindowExW',
		'RegisterClassExW',
		'ShowWindow',
		'UpdateWindow',
		'GetMessageW',
		'TranslateMessage',
		'DispatchMessageW',
		'DefWindowProcW',
		'PostQuitMessage',
	],
	'gdi32.dll': [
		'CreateCompatibleDC',
		'BitBlt',
		'SelectObject',
		'DeleteObject',
		'TextOutW',
		'GetStockObject',
	],
	'advapi32.dll': [
		'RegOpenKeyExW',
		'RegCreateKeyExW',
		'RegQueryValueExW',
		'RegSetValueExW',
		'RegCloseKey',
		'GetUserNameW',
	],
};

export interface Win32OsVersionInfo {
	majorVersion: number;
	minorVersion: number;
	buildNumber: number;
	platformId: number;
	productName: string;
	csdVersion: string;
}

export class Win32Subsystem {
	readonly kernel: NtKernel;
	private lastError = 0;
	private readonly moduleHandles = new Map<string, number>();

	constructor(kernel: NtKernel) {
		this.kernel = kernel;
		let base = 0x7ff00000;
		for (const dll of Object.keys(WIN32_DLL_EXPORTS)) {
			this.moduleHandles.set(dll, base);
			base += 0x100000;
		}
	}

	GetLastError(): number {
		return this.lastError;
	}

	SetLastError(code: number): void {
		this.lastError = code;
	}

	GetModuleHandle(name: string): number {
		const key = name.trim().toLowerCase();
		const normalized = key.endsWith('.dll') ? key : `${key}.dll`;
		return this.moduleHandles.get(normalized) ?? 0;
	}

	GetProcAddress(moduleHandle: number, procName: string): string | null {
		for (const [dll, base] of this.moduleHandles.entries()) {
			if (base === moduleHandle) {
				const exports = WIN32_DLL_EXPORTS[dll];
				if (exports && exports.includes(procName)) {
					return `${dll}!${procName}`;
				}
				return null;
			}
		}
		return null;
	}

	hasExport(dllName: string, procName: string): boolean {
		const mod = this.GetModuleHandle(dllName);
		if (!mod) return false;
		return this.GetProcAddress(mod, procName) !== null;
	}

	async CreateFileW(
		path: string,
		desiredAccess: number = NtAccessMask.GENERIC_READ,
		creationDisposition: number = NtFileDisposition.FILE_OPEN,
		cwdPosix?: string,
	): Promise<NtHandle> {
		const res = await this.kernel.NtCreateFile(
			path,
			desiredAccess,
			creationDisposition as (typeof NtFileDisposition)[keyof typeof NtFileDisposition],
			false,
			cwdPosix,
		);
		if (!ntSuccess(res.status)) {
			this.lastError = res.status;
			return INVALID_HANDLE_VALUE;
		}
		this.lastError = 0;
		return res.handle;
	}

	async ReadFile(handle: NtHandle, length?: number): Promise<{ ok: boolean; data: Uint8Array; bytesRead: number }> {
		const res = await this.kernel.NtReadFile(handle, length);
		if (!ntSuccess(res.status) && res.status !== NtStatus.STATUS_END_OF_FILE) {
			this.lastError = res.status;
			return { ok: false, data: new Uint8Array(0), bytesRead: 0 };
		}
		this.lastError = 0;
		return { ok: true, data: res.data, bytesRead: res.bytesRead };
	}

	async WriteFile(handle: NtHandle, data: Uint8Array): Promise<{ ok: boolean; bytesWritten: number }> {
		const res = await this.kernel.NtWriteFile(handle, data);
		if (!ntSuccess(res.status)) {
			this.lastError = res.status;
			return { ok: false, bytesWritten: 0 };
		}
		this.lastError = 0;
		return { ok: true, bytesWritten: res.bytesWritten };
	}

	CloseHandle(handle: NtHandle): boolean {
		const st: NtStatusCode = this.kernel.NtClose(handle);
		if (!ntSuccess(st)) {
			this.lastError = st;
			return false;
		}
		this.lastError = 0;
		return true;
	}

	GetEnvironmentVariableW(name: string, env: Record<string, string> = {}): string | null {
		for (const [k, v] of Object.entries(env)) {
			if (k.toLowerCase() === name.toLowerCase()) return v;
		}
		const regVal = this.kernel.registry.queryString(
			'HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment',
			name,
			'',
		);
		return regVal || null;
	}

	GetVersionExW(): Win32OsVersionInfo {
		const cv = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
		const major = Number(this.kernel.registry.queryString(cv, 'CurrentMajorVersionNumber', '10'));
		const minor = Number(this.kernel.registry.queryString(cv, 'CurrentMinorVersionNumber', '0'));
		const build = Number(this.kernel.registry.queryString(cv, 'CurrentBuild', '26100'));
		return {
			majorVersion: Number.isFinite(major) ? major : 10,
			minorVersion: Number.isFinite(minor) ? minor : 0,
			buildNumber: Number.isFinite(build) ? build : 26100,
			platformId: 2, // VER_PLATFORM_WIN32_NT
			productName: this.kernel.registry.queryString(cv, 'ProductName', 'LiberNT 11 Pro (vibeOS NT)'),
			csdVersion: this.kernel.registry.queryString(cv, 'CSDVersion', ''),
		};
	}

	async MessageBoxW(caption: string, text: string, io: NtIoStreams): Promise<number> {
		const width = Math.max(caption.length, text.length, 24) + 4;
		const border = '+' + '-'.repeat(width) + '+';
		await io.write(`${border}\n| ${caption.padEnd(width - 2, ' ')} |\n${border}\n`);
		for (const line of text.split('\n')) {
			await io.write(`| ${line.padEnd(width - 2, ' ')} |\n`);
		}
		await io.write(`${border}\n`);
		return 1; // IDOK
	}

	/**
	 * Dispatch a Windows program name (e.g. notepad, notepad.exe, C:\Windows\System32\cmd.exe).
	 * Returns exit code if handled as a built-in, or null if not a built-in program.
	 */
	async dispatchBuiltinProgram(program: string, args: string[], io: NtIoStreams): Promise<number | null> {
		await this.kernel.init();

		const baseName = program.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
		const stem = baseName.endsWith('.exe') ? baseName.slice(0, -4) : baseName;

		switch (stem) {
			case 'cmd': {
				const interp = new CmdInterpreter(this.kernel, io, (prog, progArgs, progIo) =>
					this.runProgram(prog, progArgs, progIo),
				);
				return interp.run(args);
			}

			case 'notepad': {
				const target = args[0];
				let posixPath: string | undefined;
				if (target) {
					posixPath = this.kernel.objectManager.windowsToPosix(target, io.cwdPosix);
					const parent = posixPath.slice(0, posixPath.lastIndexOf('/')) || '/';
					if (parent !== '/' && !(await this.kernel.fs.exists(parent))) {
						await this.kernel.fs.mkdir(parent, { recursive: true });
					}
					if (!(await this.kernel.fs.exists(posixPath))) {
						await this.kernel.fs.writeFile(posixPath, '');
					}
				}
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-notepad', posixPath ? [posixPath] : []);
					if (launched) {
						const winTarget = posixPath ? this.kernel.objectManager.posixToWindows(posixPath) : '(new document)';
						await io.write(`notepad.exe: launched Windows 2000 notepad.exe for ${winTarget}\n`);
						return 0;
					}
				}
				if (posixPath) {
					const winTarget = this.kernel.objectManager.posixToWindows(posixPath);
					await io.write(`notepad.exe: ${winTarget} -> ${posixPath} (headless mode; no GUI display attached)\n`);
				} else {
					await io.write('notepad.exe: LiberNT Notepad (headless mode; pass a file path or run inside vibeOS desktop)\n');
				}
				return 0;
			}

			case 'explorer': {
				const target = args[0] ?? 'C:\\Users\\user';
				const posixPath = this.kernel.objectManager.windowsToPosix(target, io.cwdPosix);
				if (io.launchDesktopApp) {
					const launched =
						(await io.launchDesktopApp('thunar', [posixPath])) ||
						(await io.launchDesktopApp('file-manager', [posixPath]));
					if (launched) {
						await io.write(`explorer.exe: opened ${this.kernel.objectManager.posixToWindows(posixPath)} in Thunar\n`);
						return 0;
					}
				}
				if (await this.kernel.fs.exists(posixPath)) {
					const st = await this.kernel.fs.stat(posixPath);
					if (st.isDirectory) {
						const entries = await this.kernel.fs.readdir(posixPath);
						await io.write(`explorer.exe: ${this.kernel.objectManager.posixToWindows(posixPath)} (${posixPath})\n`);
						for (const e of entries.sort()) await io.write(`  ${e}\n`);
						return 0;
					}
				}
				await io.write(`explorer.exe: ${this.kernel.objectManager.posixToWindows(posixPath)} -> ${posixPath}\n`);
				return 0;
			}

			case 'taskmgr': {
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-taskmgr', []);
					if (launched) {
						await io.write('taskmgr.exe: launched Windows 2000 taskmgr.exe\n');
						return 0;
					}
				}
				return this.runTasklist(io);
			}

			case 'winmine':
			case 'minesweeper': {
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-winmine', []);
					if (launched) {
						await io.write('winmine.exe: launched Windows 2000 winmine.exe\n');
						return 0;
					}
				}
				await io.write('winmine.exe: Minesweeper requires the vibeOS desktop GUI\n');
				return 0;
			}

			case 'sol':
			case 'solitaire': {
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-sol', []);
					if (launched) {
						await io.write('sol.exe: launched Windows 2000 sol.exe\n');
						return 0;
					}
				}
				await io.write('sol.exe: Solitaire requires the vibeOS desktop GUI\n');
				return 0;
			}

			case 'freecell': {
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-freecell', []);
					if (launched) {
						await io.write('freecell.exe: launched Windows 2000 freecell.exe\n');
						return 0;
					}
				}
				await io.write('freecell.exe: FreeCell requires the vibeOS desktop GUI\n');
				return 0;
			}

			case 'doom': {
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('game-doom-win32', []);
					if (launched) {
						await io.write('doom.exe: launched Win32 DOOM (Freedoom Phase 1)\n');
						return 0;
					}
				}
				await io.write('doom.exe: DOOM requires the vibeOS desktop GUI\n');
				return 0;
			}

			case 'calc': {
				if (args.length > 0 && args[0] !== '/?' && args[0] !== '--help') {
					const expr = args.join(' ');
					try {
						const result = evaluateArithmetic(expr);
						await io.write(`${result}\n`);
						return 0;
					} catch (err) {
						await io.error(`calc.exe: ${String((err as Error)?.message ?? err)}\n`);
						return 1;
					}
				}
				if (io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-calc', []);
					if (launched) {
						await io.write('calc.exe: launched Windows 2000 calc.exe\n');
						return 0;
					}
				}
				await io.write('calc.exe: LiberNT Calculator (usage: calc <expression>, e.g. calc "2 + 2 * 10")\n');
				return 0;
			}

			case 'winver': {
				const sys = this.kernel.NtQuerySystemInformation().info;
				const body = [
					`${sys.productName}`,
					`Version ${sys.version} (OS Build ${sys.buildNumber})`,
					`Architecture: ${sys.architecture}`,
					`Runtime: ${sys.unkernel.mode}`,
					`Prefix: ${sys.winePrefix}`,
				].join('\n');
				await this.MessageBoxW('About LiberNT / Windows', body, io);
				return 0;
			}

			case 'regedit': {
				if (args.length === 0 && io.launchDesktopApp) {
					const launched = await io.launchDesktopApp('win2k-regedit', []);
					if (launched) return 0;
				}
				return this.runRegedit(args, io);
			}

			case 'winecfg': {
				return this.runWinecfg(args, io);
			}

			case 'winepath': {
				return this.runWinepath(args, io);
			}

			case 'hostname': {
				await io.write((io.env.COMPUTERNAME || 'VIBEOS-NT') + '\n');
				return 0;
			}

			case 'whoami': {
				const host = (io.env.COMPUTERNAME || 'vibeos-nt').toLowerCase();
				const user = io.env.USER || 'user';
				await io.write(`${host}\\${user}\n`);
				return 0;
			}

			case 'ipconfig': {
				await io.write(
					'\nWindows IP Configuration\n\n' +
					'Ethernet adapter Wisp0:\n\n' +
					'   Connection-specific DNS Suffix  . : vibeos.local\n' +
					'   IPv4 Address. . . . . . . . . . . : 10.0.2.15\n' +
					'   Subnet Mask . . . . . . . . . . . : 255.255.255.0\n' +
					'   Default Gateway . . . . . . . . . : 10.0.2.2\n',
				);
				return 0;
			}

			case 'systeminfo': {
				const sys = this.kernel.NtQuerySystemInformation().info;
				await io.write(
					`Host Name:                 ${io.env.COMPUTERNAME || 'VIBEOS-NT'}\n` +
					`OS Name:                   ${sys.productName}\n` +
					`OS Version:                ${sys.version}.${sys.buildNumber} Build ${sys.buildNumber}\n` +
					`OS Manufacturer:           LiberNT / vibeOS\n` +
					`System Type:               ${sys.architecture}-based PC\n` +
					`Processor(s):              ${sys.processorCount} Processor(s) Installed (${sys.unkernel.mode})\n` +
					`Windows Directory:         ${sys.systemRoot}\n` +
					`System Directory:          ${sys.systemRoot}\\System32\n` +
					`Boot Device:               \\Device\\HarddiskVolume1\n` +
					`WINEPREFIX:                ${sys.winePrefix}\n` +
					`Unkernel Runtime:          ${sys.unkernel.mode} (${sys.unkernel.detail})\n`,
				);
				return 0;
			}

			case 'tasklist': {
				return this.runTasklist(io);
			}

			default:
				return null;
		}
	}

	async runProgram(program: string, args: string[], io: NtIoStreams): Promise<number | null> {
		const builtin = await this.dispatchBuiltinProgram(program, args, io);
		if (builtin !== null) return builtin;

		// Check if program resolves to a .bat/.cmd or .exe file on the VFS
		const posix = this.kernel.objectManager.windowsToPosix(program, io.cwdPosix);
		const candidates = [posix];
		if (!/\.(exe|bat|cmd)$/i.test(posix)) {
			candidates.push(posix + '.exe', posix + '.bat', posix + '.cmd');
		}
		for (const candidate of candidates) {
			if (await this.kernel.fs.exists(candidate)) {
				if (/\.(bat|cmd)$/i.test(candidate)) {
					const interp = new CmdInterpreter(this.kernel, io, (p, a, childIo) =>
						this.runProgram(p, a, childIo),
					);
					return interp.runBatchScript(candidate, [program, ...args]);
				}
				return this.kernel.executePeImage(candidate, args, io, (dll, fn) => this.hasExport(dll, fn));
			}
		}
		return null;
	}

	private async runTasklist(io: NtIoStreams): Promise<number> {
		const procs = this.kernel.listProcesses();
		await io.write('\nImage Name                     PID Session Name        Session#    Mem Usage\n');
		await io.write('========================= ======== ================ =========== ============\n');
		for (const p of procs) {
			const name = p.imageName.padEnd(25, ' ').slice(0, 25);
			const pid = String(p.pid).padStart(8, ' ');
			const sess = p.sessionName.padEnd(16, ' ').slice(0, 16);
			const sessId = String(p.sessionId).padStart(11, ' ');
			const mem = `${p.memUsageKb.toLocaleString('en-US')} K`.padStart(12, ' ');
			await io.write(`${name} ${pid} ${sess} ${sessId} ${mem}\n`);
		}
		return 0;
	}

	private async runRegedit(args: string[], io: NtIoStreams): Promise<number> {
		if (args.length === 0) {
			const cv = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
			await io.write('LiberNT Registry Editor (regedit.exe)\n');
			await io.write(`Prefix: ${this.kernel.objectManager.prefix} (system.reg, user.reg)\n`);
			await io.write(`CurrentVersion: ${this.kernel.registry.queryString(cv, 'ProductName')}\n`);
			await io.write('Usage:\n');
			await io.write('  regedit /e <file.reg> [key]        Export registry to .reg file\n');
			await io.write('  regedit /s <file.reg>              Import .reg file silently\n');
			await io.write('  regedit query <key> [value]        Query a key or value\n');
			await io.write('  regedit set <key> <value> <data>   Set a REG_SZ value\n');
			return 0;
		}

		const first = args[0].toLowerCase();
		if (first === '/e' && args[1]) {
			const outPosix = this.kernel.objectManager.windowsToPosix(args[1], io.cwdPosix);
			const text = this.kernel.registry.exportRegText(args[2]);
			await this.kernel.fs.writeFile(outPosix, text);
			await io.write(`regedit: exported registry to ${args[1]}\n`);
			return 0;
		}
		if ((first === '/s' || first === '-s') && args[1]) {
			const inPosix = this.kernel.objectManager.windowsToPosix(args[1], io.cwdPosix);
			if (!(await this.kernel.fs.exists(inPosix))) {
				await io.error(`regedit: file not found: ${args[1]}\n`);
				return 1;
			}
			const text = await this.kernel.fs.readFile(inPosix);
			const count = this.kernel.registry.importRegText(text);
			await this.kernel.registry.save(this.kernel.fs);
			await io.write(`regedit: imported ${count} value(s) from ${args[1]}\n`);
			return 0;
		}
		if (first === 'query' && args[1]) {
			const key = args[1];
			if (!this.kernel.registry.hasKey(key)) {
				await io.error(`regedit: key not found: ${key}\n`);
				return 1;
			}
			if (args[2]) {
				const val = this.kernel.registry.queryValue(key, args[2]);
				if (!val) {
					await io.error(`regedit: value not found: ${args[2]}\n`);
					return 1;
				}
				await io.write(`${args[2]} (${regTypeName(val.type)}) = ${String(val.data)}\n`);
				return 0;
			}
			const vals = this.kernel.registry.enumValues(key) ?? [];
			await io.write(`[${key}]\n`);
			for (const { name, value } of vals) {
				await io.write(`  ${name || '(Default)'} (${regTypeName(value.type)}) = ${String(value.data)}\n`);
			}
			return 0;
		}
		if (first === 'set' && args[1] && args[2] !== undefined && args[3] !== undefined) {
			this.kernel.registry.setValue(args[1], args[2], {
				type: RegValueType.REG_SZ,
				data: args.slice(3).join(' '),
			});
			await this.kernel.registry.save(this.kernel.fs);
			await io.write(`regedit: set ${args[1]}\\${args[2]}\n`);
			return 0;
		}
		// Treat a single .reg filename as import
		if (args[0].toLowerCase().endsWith('.reg')) {
			const inPosix = this.kernel.objectManager.windowsToPosix(args[0], io.cwdPosix);
			if (!(await this.kernel.fs.exists(inPosix))) {
				await io.error(`regedit: file not found: ${args[0]}\n`);
				return 1;
			}
			const text = await this.kernel.fs.readFile(inPosix);
			const count = this.kernel.registry.importRegText(text);
			await this.kernel.registry.save(this.kernel.fs);
			await io.write(`regedit: imported ${count} value(s) from ${args[0]}\n`);
			return 0;
		}

		await io.error(`regedit: unrecognized arguments: ${args.join(' ')}\n`);
		return 1;
	}

	private async runWinecfg(args: string[], io: NtIoStreams): Promise<number> {
		if (args.length >= 1) {
			const first = args[0].toLowerCase();
			if (first === '-v' || first === '--version-set' || first === 'version') {
				const ver = (args[1] ?? '').toLowerCase() as WindowsVersionKey;
				if (!ver) {
					await io.write(this.kernel.registry.getWindowsVersionKey() + '\n');
					return 0;
				}
				if (!(ver in WINDOWS_VERSION_PROFILES)) {
					await io.error(`winecfg: unsupported Windows version '${ver}' (use win11, win10, win7, winxp)\n`);
					return 1;
				}
				this.kernel.registry.setWindowsVersion(ver);
				await this.kernel.registry.save(this.kernel.fs);
				await io.write(`winecfg: Windows version set to ${ver} (${WINDOWS_VERSION_PROFILES[ver].productName})\n`);
				return 0;
			}
			if (first in WINDOWS_VERSION_PROFILES) {
				const ver = first as WindowsVersionKey;
				this.kernel.registry.setWindowsVersion(ver);
				await this.kernel.registry.save(this.kernel.fs);
				await io.write(`winecfg: Windows version set to ${ver} (${WINDOWS_VERSION_PROFILES[ver].productName})\n`);
				return 0;
			}
		}

		const sys = this.kernel.NtQuerySystemInformation().info;
		const verKey = this.kernel.registry.getWindowsVersionKey();
		const drives = this.kernel.objectManager.listDrives();
		await io.write('LiberNT / Wine Configuration (winecfg)\n');
		await io.write(`  Windows Version: ${verKey} (${sys.productName}, NT ${sys.version}.${sys.buildNumber})\n`);
		await io.write(`  WINEPREFIX:      ${sys.winePrefix}\n`);
		await io.write(`  Unkernel Status: ${sys.unkernel.detail}\n`);
		await io.write(`  NTOSKRNL WASM:   ${sys.unkernel.ntKernelWasmBuilt ? 'built' : 'not yet built (using TS NT compat layer)'}\n`);
		await io.write('  Drives:\n');
		for (const d of drives) {
			await io.write(`    ${d.letter} -> ${d.target}\n`);
		}
		await io.write('\nTip: run "winecfg -v win10" (or win11, win7, winxp) to change Windows version.\n');
		return 0;
	}

	private async runWinepath(args: string[], io: NtIoStreams): Promise<number> {
		let mode: 'unix' | 'windows' = 'unix';
		let nulTerm = false;
		const paths: string[] = [];

		for (const arg of args) {
			if (arg === '-h' || arg === '--help') {
				await io.write(
					'Usage: winepath [OPTION] [PATH]...\n' +
					'  -u, --unix      convert Windows path to Unix path\n' +
					'  -w, --windows   convert Unix path to Windows path\n' +
					'  -l, --long      long Windows path format (default)\n' +
					'  -s, --short     short Windows path format\n' +
					'  -0              separate output with NUL character\n',
				);
				return 0;
			}
			if (arg === '-u' || arg === '--unix') mode = 'unix';
			else if (arg === '-w' || arg === '--windows') mode = 'windows';
			else if (arg === '-l' || arg === '--long' || arg === '-s' || arg === '--short') continue;
			else if (arg === '-0') nulTerm = true;
			else paths.push(arg);
		}

		const sep = nulTerm ? '\0' : '\n';
		for (const p of paths) {
			const converted =
				mode === 'unix'
					? this.kernel.objectManager.windowsToPosix(p, io.cwdPosix)
					: this.kernel.objectManager.posixToWindows(p, io.cwdPosix);
			await io.write(converted + sep);
		}
		return 0;
	}
}
