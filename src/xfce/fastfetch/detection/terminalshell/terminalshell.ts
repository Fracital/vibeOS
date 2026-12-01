// fastfetch 2.71.0 src/detection/terminalshell/terminalshell.h and
// terminalshell_linux.c (the __linux__ branches). The version probes of
// terminalshell.c are in terminalshell_version.ts. exeName is a pointer into
// exe in C; here it is an offset into exe, read through the exeName getter.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufContainS, ffStrbufEndsWithS, ffStrbufEqualS, ffStrbufLastIndexC, ffStrbufSet, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithC, ffStrbufStartsWithS, ffStrbufSubstrAfter, ffStrbufSubstrBeforeLastC } from '../../common/FFstrbuf';
import { ffCacheGet } from '../../common/impl/FFcache';
import { ffProcessGetBasicInfoLinux, ffProcessGetInfoLinux } from '../../common/impl/processing_linux';
import { ffStrEquals, ffStrSet } from '../../common/strutil';
import { strncmp, strtol } from '../../common/libc';
import { fftsGetShellVersion, fftsGetTerminalVersion } from './terminalshell_version';

export class FFShellResult {
	processName = new FFstrbuf();
	exe = new FFstrbuf(); // arg0 on *nix
	exeNameOffset = 0;
	exePath = new FFstrbuf(); // full real path to the executable
	prettyName = new FFstrbuf();
	version = new FFstrbuf();
	pid = 0;
	ppid = 0;
	tty = -1;
	get exeName(): string { return this.exe.chars.slice(this.exeNameOffset); }
}
export class FFTerminalResult {
	processName = new FFstrbuf();
	exe = new FFstrbuf();
	prettyName = new FFstrbuf();
	exeNameOffset = 0;
	exePath = new FFstrbuf();
	version = new FFstrbuf();
	tty = new FFstrbuf();
	pid = 0;
	ppid = 0;
	get exeName(): string { return this.exe.chars.slice(this.exeNameOffset); }
}

function setExeName(r: { exe: FFstrbuf; exeNameOffset: number }): void {
	const lastSlashIndex = ffStrbufLastIndexC(r.exe, '/');
	if (lastSlashIndex < r.exe.length) r.exeNameOffset = lastSlashIndex + 1;
}

// ffProcessGetInfoLinux's exeName out parameter: set only when exe has a '/'
async function getInfo(ff: FF, pid: number, r: { processName: FFstrbuf; exe: FFstrbuf; exeNameOffset: number; exePath: FFstrbuf }): Promise<void> {
	const offset = await ffProcessGetInfoLinux(ff, pid, r.processName, r.exe, r.exePath);
	if (offset >= 0) r.exeNameOffset = offset;
}

// musl ttyname (TTY_NAME_MAX 32): isatty, readlink of /proc/self/fd/FD, then
// stat of the link target. The final fstat (FD) dev/ino comparison has no
// Guest call, so a target that stat succeeds on is taken as FD's terminal.
async function ttyname(ff: FF, fd: number): Promise<string | null> {
	if (!ff.guest.isatty(fd)) return null;
	const name = await ff.guest.readlink('/proc/self/fd/' + fd);
	if (name === null || name.length === 32) return null;
	if (await ff.guest.stat(name) === null) return null;
	return name;
}

const SHELL_SKIP = ['sh', 'sudo', 'su', 'strace', 'gdb', 'lldb', 'lldb-mi', 'login', 'ltrace', 'perf', 'guake-wrapped', 'time', 'clifm', 'valgrind', 'fastfetch', 'flashfetch', 'mise', 'mise-shim', 'atuin', 'proot', 'script', 'run-parts'];

async function getShellInfo(ff: FF, result: FFShellResult, pid: number): Promise<number> {
	let ppid = 0;
	let tty = -1;
	const userShell = ff.instance.state.platform.userShell;
	const index = ffStrbufLastIndexC(userShell, '/');
	const userShellName = index === userShell.length ? userShell.chars : userShell.chars.slice(index + 1);
	while (pid > 1) {
		const info = await ffProcessGetBasicInfoLinux(ff, pid, result.processName, true);
		if (info.error !== null) break;
		ppid = info.ppid;
		tty = info.tty;
		if (!ffStrbufEqualS(result.processName, userShellName)) {
			// programs between the terminal and this process that are not the shell
			if (pid === 1 || SHELL_SKIP.some(n => ffStrbufEqualS(result.processName, n)) ||
				ffStrbufContainS(result.processName, 'debug') || ffStrbufContainS(result.processName, 'command-not-') || ffStrbufEndsWithS(result.processName, '.sh')) {
				pid = ppid;
				ffStrbufClear(result.processName);
				continue;
			}
		}
		result.pid = pid >>> 0;
		result.ppid = ppid >>> 0;
		result.tty = tty;
		await getInfo(ff, pid, result);
		break;
	}
	return pid > 1 ? ppid : 0;
}

const TERMINAL_SKIP = ['sudo', 'su', 'sh', 'ash', 'bash', 'zsh', 'ksh', 'ksh93', 'mksh', 'pdksh', 'oksh', 'csh', 'tcsh', 'fish', 'dash', 'pwsh', 'nu', 'git-shell', 'elvish', 'oil.ovm', 'xonsh', 'login', 'clifm', 'chezmoi', 'proot', 'script'];

async function getTerminalInfo(ff: FF, result: FFTerminalResult, pid: number): Promise<number> {
	let ppid = 0;
	while (pid > 1) {
		const info = await ffProcessGetBasicInfoLinux(ff, pid, result.processName, true);
		if (info.error !== null) break;
		ppid = info.ppid;
		// known shells
		if (pid === 1 || TERMINAL_SKIP.some(n => ffStrbufEqualS(result.processName, n)) ||
			ffStrbufStartsWithS(result.processName, 'Relay(') || ffStrbufStartsWithS(result.processName, 'flatpak-') || ffStrbufEqualS(result.processName, 'run-parts') ||
			ffStrbufEndsWithS(result.processName, '.sh')) {
			pid = ppid;
			ffStrbufClear(result.processName);
			continue;
		}
		result.pid = pid >>> 0;
		result.ppid = ppid >>> 0;
		await getInfo(ff, pid, result);
		break;
	}
	return pid > 1 ? ppid : 0;
}

async function getTerminalInfoByPidEnv(ff: FF, result: FFTerminalResult, pidEnv: string): Promise<boolean> {
	const envStr = ff.guest.env[pidEnv];
	if (envStr === undefined) return false;
	const pid = strtol(envStr)[0];
	result.pid = pid >>> 0;
	const info = await ffProcessGetBasicInfoLinux(ff, pid, result.processName, true);
	if (info.error === null) {
		result.ppid = info.ppid >>> 0;
		await getInfo(ff, pid, result);
		return true;
	}
	return false;
}

async function getTerminalFromEnv(ff: FF, result: FFTerminalResult): Promise<void> {
	const getenv = (n: string): string | undefined => ff.guest.env[n];
	if (result.processName.length > 0) {
		const p = result.processName;
		if (!ffStrbufStartsWithS(p, 'login') && !ffStrbufEqualS(p, '(login)') && !ffStrbufEqualS(p, 'systemd') && !ffStrbufEqualS(p, 'init') &&
			!ffStrbufEqualS(p, '(init)') && !ffStrbufEqualS(p, 'SessionLeader') && !ffStrbufEqualS(p, '0')) return;
		ffStrbufClear(result.processName);
		ffStrbufClear(result.exe);
		result.exeNameOffset = 0;
		ffStrbufClear(result.exePath);
		result.pid = result.ppid = 0;
	}
	let term: string | null | undefined = null;
	if (getenv('SSH_TTY') !== undefined) term = getenv('SSH_TTY');
	else if (getenv('KITTY_PID') !== undefined || getenv('KITTY_INSTALLATION_DIR') !== undefined) {
		if (await getTerminalInfoByPidEnv(ff, result, 'KITTY_PID')) return;
		term = 'kitty';
	} else if (getenv('WT_SESSION') !== undefined || getenv('WT_PROFILE_ID') !== undefined) term = 'Windows Terminal';
	else if (getenv('ConEmuPID') !== undefined) term = 'ConEmu';
	else if (getenv('ALACRITTY_SOCKET') !== undefined || getenv('ALACRITTY_LOG') !== undefined || getenv('ALACRITTY_WINDOW_ID') !== undefined) term = 'Alacritty';
	else if (getenv('KONSOLE_VERSION') !== undefined) term = 'konsole';
	else if (getenv('GNOME_TERMINAL_SCREEN') !== undefined || getenv('GNOME_TERMINAL_SERVICE') !== undefined) term = 'gnome-terminal';
	else if (getenv('TERM_PROGRAM') !== undefined) term = getenv('TERM_PROGRAM');
	else if (getenv('LC_TERMINAL') !== undefined) term = getenv('LC_TERMINAL');
	else {
		term = getenv('TERM');
		// TTY
		if (!ffStrSet(term) || ffStrEquals(term!, 'linux')) term = await ttyname(ff, 0);
	}
	if (ffStrSet(term)) {
		ffStrbufSetS(result.processName, term);
		ffStrbufSetS(result.exe, term);
		setExeName(result);
	}
}

function getUserShellFromEnv(ff: FF, result: FFShellResult): void {
	// shell detection via processes failed
	const userShell = ff.instance.state.platform.userShell;
	if (result.processName.length === 0 && userShell.length > 0) {
		ffStrbufSet(result.exe, userShell);
		setExeName(result);
		ffStrbufAppendS(result.processName, result.exeName);
	}
}

function setShellInfoDetails(result: FFShellResult): void {
	if (ffStrbufEqualS(result.processName, 'pwsh')) ffStrbufSetStatic(result.prettyName, 'PowerShell');
	else if (ffStrbufEqualS(result.processName, 'nu')) ffStrbufSetStatic(result.prettyName, 'nushell');
	else if (ffStrbufEqualS(result.processName, 'oil.ovm')) ffStrbufSetStatic(result.prettyName, 'Oils');
	else if (ffStrbufEqualS(result.processName, 'busybox')) ffStrbufSetStatic(result.prettyName, 'ash');
	else ffStrbufSetS(result.prettyName, result.exeName);
}

function setTerminalInfoDetails(result: FFTerminalResult): void {
	// Nixpkgs wrappers (fastfetch #510): processName is used for version and font detection
	if (ffStrbufStartsWithC(result.processName, '.') && ffStrbufStartsWithS(result.exePath, '/nix/store')) {
		ffStrbufSubstrAfter(result.processName, 0);
		if (result.exeName.length < 15) ffStrbufSubstrBeforeLastC(result.processName, '-');
	}
	const p = result.processName;
	if (ffStrbufEqualS(p, 'wezterm-gui')) ffStrbufSetStatic(result.prettyName, 'WezTerm');
	else if (ffStrbufStartsWithS(p, 'tmux:')) ffStrbufSetStatic(result.prettyName, 'tmux');
	else if (ffStrbufStartsWithS(p, 'screen-')) ffStrbufSetStatic(result.prettyName, 'screen');
	else if (ffStrbufEqualS(p, 'sshd') || ffStrbufStartsWithS(p, 'sshd-')) {
		if (result.tty.length) ffStrbufSet(result.prettyName, result.tty);
		else ffStrbufSetStatic(result.prettyName, 'sshd');
	} else if (ffStrbufStartsWithS(p, 'gnome-terminal')) ffStrbufSetStatic(result.prettyName, 'GNOME Terminal');
	else if (ffStrbufStartsWithS(p, 'kgx')) ffStrbufSetStatic(result.prettyName, 'GNOME Console');
	else if (ffStrbufEqualS(p, 'urxvt') || ffStrbufEqualS(p, 'urxvtd') || ffStrbufEqualS(p, 'rxvt')) ffStrbufSetStatic(result.prettyName, 'rxvt-unicode');
	else if (ffStrbufStartsWithS(p, 'ptyxis-agent')) ffStrbufSetStatic(result.prettyName, 'Ptyxis');
	// exeName starting with processName: print it; nixpkgs: exeName when processName can't be unwrapped
	else if (strncmp(result.exeName, p.chars, p.length) === 0 || (ffStrbufStartsWithS(result.exePath, '/nix/store') && result.exeName.length > 15)) ffStrbufSetS(result.prettyName, result.exeName);
	else ffStrbufSet(result.prettyName, p);
}

export function ffDetectShell(ff: FF): Promise<FFShellResult> {
	return ffCacheGet(ff, 'shell', async () => {
		const result = new FFShellResult();
		let ppid = ff.guest.ppid;
		const ignoreParent = ff.guest.env.FFTS_IGNORE_PARENT;
		if (ignoreParent !== undefined && ffStrEquals(ignoreParent, '1')) {
			const info = await ffProcessGetBasicInfoLinux(ff, ppid, new FFstrbuf(), true);
			if (info.error === null) ppid = info.ppid;
		}
		ppid = await getShellInfo(ff, result, ppid);
		getUserShellFromEnv(ff, result);
		if (result.processName.length > 0) {
			setShellInfoDetails(result);
			if (ff.instance.config.general.detectVersion) {
				if (!(await fftsGetShellVersion(ff, result.exePath.length > 0 ? result.exePath : result.exe, result.exeName, result.version))) ffStrbufClear(result.version);
			}
		}
		return result;
	});
}

export function ffDetectTerminal(ff: FF): Promise<FFTerminalResult> {
	return ffCacheGet(ff, 'terminal', async () => {
		const result = new FFTerminalResult();
		ffStrbufSetS(result.tty, await ttyname(ff, 1));
		let ppid = (await ffDetectShell(ff)).ppid;
		if (ppid) ppid = await getTerminalInfo(ff, result, ppid);
		await getTerminalFromEnv(ff, result);
		if (result.processName.length > 0) {
			setTerminalInfoDetails(result);
			if (ff.instance.config.general.detectVersion) {
				if (!(await fftsGetTerminalVersion(ff, result.processName, result.exePath.length > 0 ? result.exePath : result.exe, result.version))) ffStrbufClear(result.version);
			}
		}
		return result;
	});
}
