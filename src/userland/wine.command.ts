// Registers wine, winepath, winecfg, and Windows command aliases (notepad, cmd, winver,
// regedit, calc, taskmgr, explorer, plus .exe variants) backed by the src/nt/ compatibility layer.

import type { CommandContext, RegisterCommand } from './registry';
import { NtKernel, VENDORED_UNKERNEL_VERSION } from '../nt/ntoskrnl';
import { Win32Subsystem } from '../nt/win32';
import { DEFAULT_WINE_PREFIX } from '../nt/objectManager';
import type { NtFsLike, NtIoStreams } from '../nt/types';

const decoder = new TextDecoder();

interface VibeosAppsGlobal {
	vibeosApps?: {
		launch(name: string, args?: readonly string[]): Promise<boolean>;
		open(appId: string, args?: readonly string[]): boolean;
	};
}

function adaptFs(ctx: CommandContext): NtFsLike {
	const { fs, caller } = ctx;
	return {
		readFile: (path) => fs.readFile(path, caller),
		writeFile: (path, data) => fs.writeFile(path, data, caller),
		readFileBytes: (path) => fs.readFileBytes(path, caller),
		writeFileBytes: (path, data) => fs.writeFileBytes(path, data, caller),
		readdir: (path) => fs.readdir(path, caller),
		mkdir: (path, opts) => fs.mkdir(path, opts, caller),
		rm: (path, opts) => fs.rm(path, opts, caller),
		exists: (path) => fs.exists(path, caller),
		stat: (path) => fs.stat(path, caller),
		rename: (from, to) => fs.rename(from, to, caller),
	};
}

function createLineReader(ctx: CommandContext): () => Promise<string | null> {
	let buffer = '';
	let eof = false;
	return async () => {
		for (;;) {
			const nl = buffer.indexOf('\n');
			if (nl >= 0) {
				const line = buffer.slice(0, nl).replace(/\r$/, '');
				buffer = buffer.slice(nl + 1);
				return line;
			}
			if (eof) {
				if (buffer.length > 0) {
					const last = buffer.replace(/\r$/, '');
					buffer = '';
					return last;
				}
				return null;
			}
			const chunk = await ctx.read(4096);
			if (chunk.length === 0) {
				eof = true;
			} else {
				buffer += decoder.decode(chunk, { stream: true });
			}
		}
	};
}

function createNtIo(ctx: CommandContext): NtIoStreams {
	const apps = (globalThis as unknown as VibeosAppsGlobal).vibeosApps;
	return {
		cwdPosix: ctx.cwd,
		env: ctx.env,
		write: (text) => ctx.write(text),
		error: (text) => ctx.error(text),
		readLine: createLineReader(ctx),
		launchDesktopApp: apps
			? async (appName: string, args: string[] = []): Promise<boolean> => {
					try {
						if (apps.open(appName, args)) return true;
						return await apps.launch(appName, args);
					} catch {
						return false;
					}
			  }
			: undefined,
	};
}

function createSubsystem(ctx: CommandContext): { kernel: NtKernel; win32: Win32Subsystem; io: NtIoStreams } {
	const prefix = ctx.env.WINEPREFIX || DEFAULT_WINE_PREFIX;
	const kernel = new NtKernel(adaptFs(ctx), prefix);
	const win32 = new Win32Subsystem(kernel);
	const io = createNtIo(ctx);
	return { kernel, win32, io };
}

export async function runWineCommand(ctx: CommandContext): Promise<number> {
	const { kernel, win32, io } = createSubsystem(ctx);
	await kernel.init();

	const args = ctx.argv;
	if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
		await io.write(
			'Usage: wine [OPTIONS] <program> [arguments...]\n' +
			'  wine --version             Show Wine / LiberNT version\n' +
			'  wine --inspect <file.exe>  Inspect PE32/PE32+ headers and imports\n' +
			'  wine notepad [file]        Open file in Notepad / Mousepad\n' +
			'  wine cmd [/c command]      Run Windows Command Prompt\n' +
			'  wine winver                Display LiberNT / Windows version\n' +
			'  wine regedit [...]         Inspect or edit the Windows Registry\n' +
			'  wine winecfg [...]         Configure Windows version and drives\n' +
			'  wine <script.bat>          Run a Windows batch script\n',
		);
		return 0;
	}

	if (args[0] === '--version') {
		await io.write(`wine-10.0 (vibeOS LiberNT compatibility layer, nt-compat-ts; vendored unkernel ${VENDORED_UNKERNEL_VERSION})\n`);
		return 0;
	}

	if (args[0] === '--inspect' && args[1]) {
		const posix = kernel.objectManager.windowsToPosix(args[1], io.cwdPosix);
		return kernel.executePeImage(posix, args.slice(2), io, (dll, fn) => win32.hasExport(dll, fn), true);
	}

	const program = args[0];
	const rest = args.slice(1);
	const code = await win32.runProgram(program, rest, io);
	if (code !== null) return code;

	await io.error(`wine: could not load '${program}': file not found\n`);
	return 2;
}

function makeAliasRunner(programName: string): (ctx: CommandContext) => Promise<number> {
	return async (ctx: CommandContext): Promise<number> => {
		const { kernel, win32, io } = createSubsystem(ctx);
		await kernel.init();
		const code = await win32.dispatchBuiltinProgram(programName, ctx.argv, io);
		if (code !== null) return code;
		await io.error(`${programName}: program not available\n`);
		return 1;
	};
}

const WINDOWS_ALIASES: Array<{ name: string; program: string; description: string }> = [
	{ name: 'winepath', program: 'winepath', description: 'Convert between Windows and Unix paths' },
	{ name: 'winecfg', program: 'winecfg', description: 'Configure LiberNT / Wine prefix and Windows version' },
	{ name: 'notepad', program: 'notepad', description: 'Run Windows 2000 notepad.exe on x86hle' },
	{ name: 'notepad.exe', program: 'notepad', description: 'Windows 2000 Notepad' },
	{ name: 'winmine', program: 'winmine', description: 'Run Windows 2000 winmine.exe on x86hle' },
	{ name: 'winmine.exe', program: 'winmine', description: 'Windows 2000 Minesweeper' },
	{ name: 'minesweeper', program: 'winmine', description: 'Run Windows 2000 winmine.exe on x86hle' },
	{ name: 'sol', program: 'sol', description: 'Run Windows 2000 sol.exe on x86hle' },
	{ name: 'sol.exe', program: 'sol', description: 'Windows 2000 Solitaire' },
	{ name: 'solitaire', program: 'sol', description: 'Run Windows 2000 sol.exe on x86hle' },
	{ name: 'freecell', program: 'freecell', description: 'Run Windows 2000 freecell.exe on x86hle' },
	{ name: 'freecell.exe', program: 'freecell', description: 'Windows 2000 FreeCell' },
	{ name: 'doom', program: 'doom', description: 'Run Win32 doom.exe (Freedoom Phase 1) on x86hle' },
	{ name: 'doom.exe', program: 'doom', description: 'Win32 DOOM' },
	{ name: 'cmd', program: 'cmd', description: 'Windows Command Prompt interpreter' },
	{ name: 'cmd.exe', program: 'cmd', description: 'Windows Command Prompt alias' },
	{ name: 'winver', program: 'winver', description: 'Display Windows NT / LiberNT version information' },
	{ name: 'winver.exe', program: 'winver', description: 'Windows winver alias' },
	{ name: 'regedit', program: 'regedit', description: 'Inspect and edit the Windows Registry' },
	{ name: 'regedit.exe', program: 'regedit', description: 'Windows Registry Editor alias' },
	{ name: 'calc', program: 'calc', description: 'Evaluate expressions or launch Calculator' },
	{ name: 'calc.exe', program: 'calc', description: 'Windows Calculator alias' },
	{ name: 'taskmgr', program: 'taskmgr', description: 'Launch Task Manager or list NT processes' },
	{ name: 'taskmgr.exe', program: 'taskmgr', description: 'Windows Task Manager alias' },
	{ name: 'explorer', program: 'explorer', description: 'Open Windows Explorer (Thunar) at a Windows or Unix path' },
	{ name: 'explorer.exe', program: 'explorer', description: 'Windows Explorer alias' },
];

export function registerCommands(register: RegisterCommand): void {
	register(
		'wine',
		{ run: runWineCommand },
		{
			upstream: 'Wine / LiberNT NT compatibility layer (vibeOS)',
			description: 'Run Windows programs, batch scripts, and inspect PE32/PE32+ executables',
		},
	);

	for (const alias of WINDOWS_ALIASES) {
		register(
			alias.name,
			{ run: makeAliasRunner(alias.program) },
			{
				upstream: 'Wine / LiberNT NT compatibility layer (vibeOS)',
				description: alias.description,
			},
		);
	}
}
