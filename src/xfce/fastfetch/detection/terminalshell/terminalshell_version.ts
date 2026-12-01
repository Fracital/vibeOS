// fastfetch 2.71.0 src/detection/terminalshell/terminalshell.c: the shell and
// terminal version probes (the Linux branches). ffBinaryExtractStrings is the
// ENABLE_ELF=OFF stub, so every probe that tries a binary's strings first
// falls through to running the program.
import type { FF } from '../../common/ff';
import {
	FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufClear, ffStrbufEndsWithS, ffStrbufEqualS, ffStrbufFirstIndexC, ffStrbufFirstIndexS, ffStrbufIgnCaseEqualS,
	ffStrbufNextIndexC, ffStrbufSet, ffStrbufSetF, ffStrbufSetNS, ffStrbufSetS, ffStrbufStartsWithIgnCaseS, ffStrbufStartsWithS, ffStrbufSubstrAfter,
	ffStrbufSubstrAfterFirstC, ffStrbufSubstrAfterFirstS, ffStrbufSubstrAfterLastC, ffStrbufSubstrBefore, ffStrbufSubstrBeforeFirstC, ffStrbufSubstrBeforeLastC,
	ffStrbufTrimLeft, ffStrbufTrimRight,
} from '../../common/FFstrbuf';
import { ffProcessAppendStdErr, ffProcessAppendStdOut } from '../../common/impl/processing_linux';
import { ffBinaryExtractStrings } from '../../common/impl/binary_linux';
import { ffFindExecutableInPath, ffIsAbsolutePath } from '../../common/impl/path';
import { ffGetTerminalResponse, ffReadFileData } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffCharIsEnglishAlphabet, ffStrEquals, ffStrEqualsIgnCase, ffStrStartsWith } from '../../common/strutil';
import { cstr, isspace, isxdigit, strtol } from '../../common/libc';

const FASTFETCH_TARGET_DIR_USR = '/usr';

async function getExeVersionRaw(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	return (await ffProcessAppendStdOut(ff, version, [exe.chars, '--version'])) === null && version.length > 0;
}

async function getExeVersionGeneral(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	ffStrbufSubstrAfterFirstC(version, ' ');
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getShellVersionBash(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffBinaryExtractStrings(exe.chars, () => true, '@(#)Bash version 0.0.0(0) release GNU'.length);
	if (version.length > 0) return true;
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// GNU bash, version 5.1.16(1)-release (x86_64-pc-msys)
	ffStrbufSubstrBeforeFirstC(version, '(');
	ffStrbufSubstrAfterLastC(version, ' ');
	return true;
}

async function getShellVersionFish(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// fish, version 4.0.2-1 (the word "version" can be localized)
	if (version.length < 'fish, v'.length || !ffStrbufStartsWithS(version, 'fish')) return false;
	let index = ffStrbufFirstIndexC(version, ' ');
	while (index + 1 < version.length && !ffCharIsDigit(version.chars[index + 1])) index = ffStrbufNextIndexC(version, index + 1, ' ');
	if (index + 1 >= version.length) return false;
	ffStrbufSubstrAfter(version, index);
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return true;
}

async function getShellVersionPwsh(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const env = ff.guest.env.POWERSHELL_VERSION;
	if (env !== undefined) { ffStrbufSetS(version, env); return true; }
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	ffStrbufSubstrAfterLastC(version, ' ');
	return true;
}

const isSpace = (c: string | undefined): boolean => c !== undefined && isspace(c);

async function getShellVersionKsh(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffStrbufClear(version);
	// ksh93 has used both stderr and stdout for --version, with no consistent exit status
	for (let attempt = 0; attempt < 4; ++attempt) {
		ffStrbufClear(version);
		if (attempt < 2 && (ffStrbufEndsWithS(exe, 'mksh') || ffStrbufEndsWithS(exe, 'pdksh') || ffStrbufEndsWithS(exe, 'oksh'))) continue;
		if (attempt === 0) await ffProcessAppendStdErr(ff, version, [exe.chars, '--version']);
		else if (attempt === 1) await ffProcessAppendStdOut(ff, version, [exe.chars, '--version']);
		else if (attempt === 2) await ffProcessAppendStdOut(ff, version, [exe.chars, '-c', "printf '%s\\n' \"${KSH_VERSION:-${SH_VERSION:-}}\""]);
		else await ffProcessAppendStdOut(ff, version, [exe.chars, '-c', "printf '%s\\n' \"${.sh.version}\""]);

		const s = cstr(version.chars);
		const at = (i: number) => s[i] ?? '\0';
		let p = 0;
		while (at(p) !== '\0' && isSpace(at(p))) ++p;
		if (at(p) === '\0') continue;

		// @(#)PD KSH v5.2.14, @(#)MIRBSD KSH R59, @(#)LEGACY KSH R59
		if (ffStrStartsWith(s.slice(p), '@(#)')) {
			const marker = s.indexOf(' KSH ', p);
			if (marker < 0) continue;
			let start = marker + ' KSH '.length;
			while (at(start) !== '\0' && isSpace(at(start))) ++start;
			let end = start;
			while (at(end) !== '\0' && !isSpace(at(end))) ++end;
			let length = end - start;
			if (length > 1 && at(start) === 'v' && ffCharIsDigit(at(start + 1))) { ++start; --length; }
			if (length === 0 || (!ffCharIsDigit(at(start)) && !(at(start) === 'R' && length > 1 && ffCharIsDigit(at(start + 1))))) continue;
			ffStrbufSetNS(version, length, s.slice(start));
			return true;
		}

		let core: number;
		if (ffStrStartsWith(s.slice(p), 'version')) {
			// ksh93 self-doc: version sh (AT&T Research) ...
			const selfDoc = s.indexOf(' sh (', p);
			const end = selfDoc >= 0 ? s.indexOf(')', selfDoc) : -1;
			if (end < 0) continue;
			core = end + 1;
		} else if (ffStrStartsWith(s.slice(p), 'Version ')) {
			// $KSH_VERSION / ${.sh.version}: Version <features> <version> <date>
			core = p + 'Version '.length;
		} else continue;

		while (at(core) !== '\0' && isSpace(at(core))) ++core;
		let token = core;
		while (at(token) !== '\0') {
			while (at(token) !== '\0' && isSpace(at(token))) ++token;
			if (at(token) === '\0') break;
			let end = token;
			while (at(end) !== '\0' && !isSpace(at(end))) ++end;
			const length = end - token;
			const tok = s.slice(token, end);
			let valid = false;
			if (length >= 2 && tok[0] === '9' && tok[1] === '3') {
				valid = true;
				for (let i = 2; i < length; ++i) {
					const c = tok[i];
					if (!(ffCharIsDigit(c) || ffCharIsEnglishAlphabet(c) || c === '+' || c === '.' || c === '_' || c === '/' || c === '-')) { valid = false; break; }
				}
			} else if (length >= 5 && tok[0] === 'M' && tok[1] === '-') {
				for (let i = 2; i + 2 < length; ++i) if (tok[i] === '/' && tok[i + 1] === '9' && tok[i + 2] === '3') { valid = true; break; }
			} else if (length > 0 && ffCharIsDigit(tok[0]) && (tok.includes('.') || tok.includes('-'))) valid = true;
			else if (length > 1 && tok[0] === 'v' && ffCharIsDigit(tok[1])) valid = true;

			if (valid) {
				let resultLength = length;
				const date = length >= 10 && ffCharIsDigit(tok[0]) && ffCharIsDigit(tok[1]) && ffCharIsDigit(tok[2]) && ffCharIsDigit(tok[3]) && tok[4] === '-' &&
					ffCharIsDigit(tok[5]) && ffCharIsDigit(tok[6]) && tok[7] === '-' && ffCharIsDigit(tok[8]) && ffCharIsDigit(tok[9]);
				if (date) {
					let next = end;
					while (at(next) !== '\0' && isSpace(at(next))) ++next;
					let nextEnd = next;
					while (at(nextEnd) !== '\0' && !isSpace(at(nextEnd))) ++nextEnd;
					const nextLength = nextEnd - next;
					if (nextLength > 0 && nextLength <= 2) {
						let suffix = true;
						for (let i = 0; i < nextLength; ++i) if (!ffCharIsEnglishAlphabet(at(next + i)) && at(next + i) !== '+') { suffix = false; break; }
						if (suffix) resultLength = nextEnd - token;
					}
				}
				let start = token;
				if (resultLength > 1 && at(start) === 'v' && ffCharIsDigit(at(start + 1))) { ++start; --resultLength; }
				ffStrbufSetNS(version, resultLength, s.slice(start));
				return version.length > 0;
			}
			token = end;
		}
	}
	ffStrbufClear(version);
	return false;
}

async function getShellVersionOksh(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// Homebrew version
	if ((await ffProcessAppendStdOut(ff, version, [exe.chars, '-c', 'echo $OKSH_VERSION'])) !== null) return false;
	// oksh 7.3
	ffStrbufSubstrAfterFirstC(version, ' ');
	return true;
}

async function getShellVersionOils(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if ((await ffProcessAppendStdOut(ff, version, [exe.chars, '--version'])) !== null) return false;
	// Oils 0.18.0		https://www.oilshell.org/...
	ffStrbufSubstrAfterFirstC(version, ' ');
	ffStrbufSubstrBeforeFirstC(version, '\t');
	return true;
}

async function getShellVersionNushell(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffStrbufSetS(version, ff.guest.env.NU_VERSION);
	if (version.length) return true;
	return getExeVersionRaw(ff, exe, version); // 0.73.0
}

async function getShellVersionAsh(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffBinaryExtractStrings(exe.chars, () => true, 'BusyBox v0.0.0'.length);
	if (version.length > 0) return true;
	const error = ffStrbufEndsWithS(exe, 'busybox')
		? await ffProcessAppendStdErr(ff, version, [exe.chars, 'ash', '--help'])
		: await ffProcessAppendStdErr(ff, version, [exe.chars, '--help']);
	if (error !== null) return false;
	// BusyBox v1.36.1 (2023-11-07 18:53:09 UTC) multi-call binary...
	ffStrbufSubstrAfterFirstC(version, ' ');
	ffStrbufSubstrBeforeFirstC(version, ' ');
	ffStrbufTrimLeft(version, 'v');
	return true;
}

async function getShellVersionXonsh(ff: FF, _exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffStrbufSetS(version, ff.guest.env.XONSH_VERSION);
	if (version.length) return true;
	// exe is python here
	if ((await ffProcessAppendStdErr(ff, version, ['xonsh', '--version'])) !== null) return false;
	// xonsh/0.14.1
	ffStrbufSubstrAfterFirstC(version, '/');
	return true;
}

async function getShellVersionZsh(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffBinaryExtractStrings(exe.chars, () => true, 'zsh-0.0-0'.length);
	if (version.length) return true;
	return getExeVersionGeneral(ff, exe, version); // zsh 5.9 (arm-apple-darwin21.3.0)
}

export async function fftsGetShellVersion(ff: FF, exe: FFstrbuf, exeName: string, version: FFstrbuf): Promise<boolean> {
	const is = (n: string) => ffStrEqualsIgnCase(exeName, n);
	if (is('sh')) return false; // fastfetch #849
	if (is('bash')) return getShellVersionBash(ff, exe, version);
	if (is('zsh')) return getShellVersionZsh(ff, exe, version);
	if (is('fish')) return getShellVersionFish(ff, exe, version);
	if (is('pwsh')) return getShellVersionPwsh(ff, exe, version);
	if (is('csh') || is('tcsh')) return getExeVersionGeneral(ff, exe, version);
	if (is('nu')) return getShellVersionNushell(ff, exe, version);
	if (is('ksh') || is('ksh93') || is('mksh') || is('pdksh')) return getShellVersionKsh(ff, exe, version);
	if (is('oksh')) return getShellVersionOksh(ff, exe, version);
	if (is('oil.ovm')) return getShellVersionOils(ff, exe, version);
	if (is('elvish')) return getExeVersionRaw(ff, exe, version);
	if (is('ash') || is('busybox')) return getShellVersionAsh(ff, exe, version);
	if (is('xonsh')) return getShellVersionXonsh(ff, exe, version);
	if (is('brush')) return getExeVersionGeneral(ff, exe, version); // brush 0.2.23 (git:2835487)
	return false;
}

async function getTerminalVersionGnome(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (ffIsAbsolutePath(exe.chars)) {
		ffBinaryExtractStrings(exe.chars, () => true, '0.0.0'.length);
		if (version.length) return true;
	}
	if (await ffProcessAppendStdOut(ff, version, ['gnome-terminal', '--version'])) return false;
	// # GNOME Terminal 3.46.7 using VTE 0.70.2 +BIDI +GNUTLS +ICU +SYSTEMD
	if (!ffStrbufSubstrAfterFirstS(version, 'Terminal ')) return false;
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionXfce4Terminal(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (ffIsAbsolutePath(exe.chars)) {
		ffBinaryExtractStrings(exe.chars, () => true, '0.0.0'.length);
		if (version.length) return true;
	}
	return getExeVersionGeneral(ff, exe, version); // xfce4-terminal 1.0.4 (Xfce 4.18)...
}

async function getTerminalVersionKonsole(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const konsoleVersion = ff.guest.env.KONSOLE_VERSION;
	if (konsoleVersion !== undefined) {
		// 221201
		let [major, end] = strtol(konsoleVersion);
		if (end !== 0 && end === cstr(konsoleVersion).length && major >= 0) {
			const patch = major % 100;
			major = Math.trunc(major / 100);
			const minor = major % 100;
			major = Math.trunc(major / 100);
			ffStrbufSetF(version, '%ld.%ld.%ld', major, minor, patch);
			return true;
		}
	}
	// Likely TDE konsole (fastfetch #2319)
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	return ffStrbufSubstrAfterLastC(version, ' ');
}

// sscanf (reply, "\e[>1;%2u%2u%2u;0c"): the fields converted
function scanFootReply(reply: string, out: number[]): number {
	const prefix = '\x1b[>1;';
	if (!reply.startsWith(prefix)) return 0;
	let i = prefix.length, n = 0;
	for (let k = 0; k < 3; k++) {
		while (isSpace(reply[i])) i++;
		const m = /^[+-]?\d{1,2}/.exec(reply.slice(i, i + 2));
		if (!m) return n;
		out[n++] = Number(m[0]) >>> 0;
		i += m[0].length;
	}
	return n;
}

async function getTerminalVersionFoot(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const v: number[] = [0, 0, 0];
	if ((await ffGetTerminalResponse(ff, '\x1b[>c', reply => scanFootReply(reply, v), 3)) === null) {
		ffStrbufSetF(version, '%u.%u.%u', v[0], v[1], v[2]);
		return true;
	}
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// foot version: 1.13.1 -pgo +ime -graphemes -assertions
	if (!ffStrbufSubstrAfterFirstS(version, 'version: ')) return false;
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionMateTerminal(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffBinaryExtractStrings(exe.chars, () => true, '0.0.0'.length);
	if (version.length > 0) return true;
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// MATE Terminal 1.26.1
	if (!ffStrbufSubstrAfterLastC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionCockpit(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// Version: 295\n...
	ffStrbufSubstrBeforeFirstC(version, '\n');
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionXterm(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	ffStrbufSetS(version, ff.guest.env.XTERM_VERSION);
	if (!version.length) {
		if (await ffProcessAppendStdOut(ff, version, [exe.chars, '-v'])) return false;
	}
	// xterm(273)
	ffStrbufTrimRight(version, ')');
	if (!ffStrbufSubstrAfterFirstC(version, '(')) return false;
	return version.length > 0;
}

async function getTerminalVersionBlackbox(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (await ffProcessAppendStdOut(ff, version, [exe.chars, '--version'])) return false;
	// BlackBox version 0.14.0 (flatpak)
	if (!ffStrbufSubstrAfterFirstS(version, 'version ')) return false;
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionUrxvt(ff: FF, _exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// not exe: it may be urxvtd
	if (await ffProcessAppendStdErr(ff, version, ['urxvt', '-invalid'])) return false;
	// rxvt-unicode (urxvt) v9.31 - released: 2023-01-02
	if (!ffStrbufSubstrAfterFirstS(version, '(urxvt) v')) return false;
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionSt(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (await ffProcessAppendStdErr(ff, version, [exe.chars, '-v'])) return false;
	// st 0.9
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionLxterminal(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// lxterminal 0.3.2
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionWeston(ff: FF, _exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// weston-terminal reports no version of its own
	if (await ffProcessAppendStdOut(ff, version, ['weston', '--version'])) return false;
	// weston 8.0.0
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionKmscon(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (ffIsAbsolutePath(exe.chars)) {
		ffBinaryExtractStrings(exe.chars, () => true, 'v0.0.0'.length);
		if (version.length) return true;
	}
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// kmscon version v10.0.0
	if (!ffStrbufSubstrAfterLastC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionContour(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const env = ff.guest.env.TERMINAL_VERSION_STRING;
	if (env !== undefined && cstr(env).length > 0) {
		ffStrbufAppendS(version, env);
		return version.length > 0;
	}
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// Contour Terminal Emulator 0.3.12.262
	if (!ffStrbufSubstrAfterLastC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionScreen(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// Screen version 4.09.01 (GNU) 20-Aug-23
	if (!ffStrbufSubstrAfterFirstS(version, 'Screen version ')) return false;
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionTmux(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if ((await ffProcessAppendStdOut(ff, version, [exe.chars, '-V'])) !== null) return false;
	// tmux 3.4
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionZellij(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (!(await getExeVersionRaw(ff, exe, version))) return false;
	// zellij 0.39.2
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionZed(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const cli = new FFstrbuf(exe.chars);
	ffStrbufSubstrBeforeLastC(cli, '/');
	ffStrbufAppendS(cli, '/cli');
	if ((await ffProcessAppendStdOut(ff, version, [cli.chars, '--version'])) !== null) return false;
	// "Zed 0.142.6", then a dash and the app path
	if (!ffStrbufStartsWithS(version, 'Zed ')) return false;
	ffStrbufSubstrAfter(version, 'Zed '.length - 1);
	ffStrbufSubstrBeforeFirstC(version, ' ');
	return version.length > 0;
}

async function getTerminalVersionSshd(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const exePath = new FFstrbuf();
	if (ffIsAbsolutePath(exe.chars)) ffStrbufSet(exePath, exe);
	else if ((await ffFindExecutableInPath(ff, 'sshd', exePath)) !== null) return false;
	ffBinaryExtractStrings(exePath.chars, () => true, 'OpenSSH0.0'.length);
	if (version.length) return true;
	if ((await ffProcessAppendStdErr(ff, version, [exePath.chars, '-V'])) !== null) return false;
	// `unknown option -- V` (ancient OpenSSH)
	if (ffStrbufStartsWithS(version, 'unknown ')) {
		if (!ffStrbufSubstrAfterFirstC(version, '\n')) return false;
	}
	if (!ffStrbufStartsWithS(version, 'OpenSSH_')) return false;
	ffStrbufSubstrAfter(version, 'OpenSSH_'.length - 1);
	// OpenSSH_10.0p2 Ubuntu-5ubuntu5, OpenSSL 3.5.3 16 Sep 2025
	ffStrbufSubstrBeforeFirstC(version, ',');
	return version.length > 0;
}

// sscanf (p, "%d,%d,%d", ...) == 3
function scanThreeInts(s: string): number[] | null {
	const m = /^\s*([+-]?\d+),\s*([+-]?\d+),\s*([+-]?\d+)/.exec(s);
	return m ? [strtol(m[1])[0], strtol(m[2])[0], strtol(m[3])[0]] : null;
}

// "\eP1+r%*[^=]=%63[^\e]\e\\\\": the one field converted, or 0
function scanKittyReply(reply: string, out: string[]): number {
	const prefix = '\x1bP1+r';
	if (!reply.startsWith(prefix)) return 0;
	let i = prefix.length;
	const st = i;
	while (i < reply.length && reply[i] !== '=') i++;
	if (i === st || reply[i] !== '=') return 0;
	i++;
	const st2 = i;
	while (i < reply.length && reply[i] !== '\x1b' && i - st2 < 63) i++;
	if (i === st2) return 0;
	out[0] = reply.slice(st2, i);
	return 1;
}

async function getTerminalVersionKitty(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// ffReadFileData returns -1 when open fails, which `||` takes as success
	let buffer = await ffReadFileData(ff, FASTFETCH_TARGET_DIR_USR + '/lib64/kitty/kitty/constants.py', 1024 - 1);
	let found = buffer === null || buffer.length > 0;
	if (!found) {
		buffer = await ffReadFileData(ff, FASTFETCH_TARGET_DIR_USR + '/lib/kitty/kitty/constants.py', 1024 - 1);
		found = buffer === null || buffer.length > 0;
	}
	if (found) {
		// kitty 0.17.0 and later
		const text = buffer ?? '';
		const p = text.indexOf('version: Version = Version(');
		if (p >= 0) {
			const v = scanThreeInts(text.slice(p + 'version: Version = Version('.length).split('\0')[0]);
			if (v) {
				ffStrbufSetF(version, '%d.%d.%d', v[0], v[1], v[2]);
				return true;
			}
		}
	}
	const versionHex: string[] = [''];
	// fastfetch discussion #1030: kitty-query-version
	if ((await ffGetTerminalResponse(ff, '\x1bP+q6b697474792d71756572792d76657273696f6e\x1b\\', reply => scanKittyReply(reply, versionHex), 1)) === null) {
		const hex = versionHex[0];
		for (let p = 0; p + 1 < hex.length; p += 2) {
			if (isxdigit(hex[p])) {
				const m = /^[0-9a-fA-F]{1,2}/.exec(hex.slice(p, p + 2))!;
				ffStrbufAppendC(version, String.fromCharCode(parseInt(m[0], 16) & 0xff));
			}
		}
		if (version.length > 0) return true;
	}
	// kitty 0.21.2 created by Kovid Goyal
	return getExeVersionGeneral(ff, exe, version);
}

async function getTerminalVersionPtyxis(ff: FF, _exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if ((await ffProcessAppendStdOut(ff, version, ['ptyxis', '--version'])) !== null) return false;
	ffStrbufSubstrBeforeFirstC(version, '\n');
	if (!ffStrbufSubstrAfterFirstC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionTilix(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	if (ffIsAbsolutePath(exe.chars)) {
		ffBinaryExtractStrings(exe.chars, () => true, '0.0.0'.length);
		if (version.length) return true;
	}
	if ((await ffProcessAppendStdOut(ff, version, [exe.chars, '--version'])) !== null) return false;
	let index = ffStrbufFirstIndexS(version, 'Tilix version: ');
	if (index === version.length) return false;
	index += 'Tilix version:'.length;
	const end = ffStrbufNextIndexC(version, index, '\n');
	ffStrbufSubstrBefore(version, end);
	ffStrbufSubstrAfter(version, index);
	return version.length > 0;
}

async function getTerminalVersionSakura(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// sakura version is 3.8.8
	if ((await ffProcessAppendStdErr(ff, version, [exe.chars, '--version'])) !== null) return false;
	if (!ffStrbufSubstrAfterLastC(version, ' ')) return false;
	return version.length > 0;
}

async function getTerminalVersionTermite(ff: FF, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	// termite v16.9\nvte 0.78.1 +BIDI +GNUTLS +ICU +SYSTEMD
	if ((await ffProcessAppendStdOut(ff, version, [exe.chars, '--version'])) !== null) return false;
	ffStrbufSubstrBeforeFirstC(version, '\n');
	if (!ffStrbufSubstrAfterLastC(version, 'v')) return false;
	return version.length > 0;
}

export async function fftsGetTerminalVersion(ff: FF, processName: FFstrbuf, exe: FFstrbuf, version: FFstrbuf): Promise<boolean> {
	const eq = (n: string) => ffStrbufIgnCaseEqualS(processName, n);
	const sw = (n: string) => ffStrbufStartsWithIgnCaseS(processName, n);
	if (sw('gnome-terminal')) return getTerminalVersionGnome(ff, exe, version);
	if (eq('konsole')) return getTerminalVersionKonsole(ff, exe, version);
	if (eq('yakuake')) return getTerminalVersionKonsole(ff, exe, version); // yakuake shares code with konsole
	if (eq('xfce4-terminal')) return getTerminalVersionXfce4Terminal(ff, exe, version);
	if (eq('terminator')) return getExeVersionGeneral(ff, exe, version); // terminator 2.1.3
	if (eq('deepin-terminal')) return getExeVersionGeneral(ff, exe, version); // deepin-terminal 5.4.36
	if (eq('foot')) return getTerminalVersionFoot(ff, exe, version);
	if (eq('qterminal')) return getExeVersionRaw(ff, exe, version); // 1.2.0
	if (eq('mate-terminal')) return getTerminalVersionMateTerminal(ff, exe, version);
	if (eq('cockpit-bridge')) return getTerminalVersionCockpit(ff, exe, version);
	if (eq('xterm')) return getTerminalVersionXterm(ff, exe, version);
	if (eq('blackbox')) return getTerminalVersionBlackbox(ff, exe, version);
	if (eq('st')) return getTerminalVersionSt(ff, exe, version);
	if (eq('lxterminal')) return getTerminalVersionLxterminal(ff, exe, version);
	if (eq('weston-terminal')) return getTerminalVersionWeston(ff, exe, version);
	if (eq('urxvt') || eq('urxvtd') || eq('rxvt') || eq('rxvt-unicode')) return getTerminalVersionUrxvt(ff, exe, version);
	if (eq('ptyxis-agent')) return getTerminalVersionPtyxis(ff, exe, version);
	if (eq('tilix')) return getTerminalVersionTilix(ff, exe, version);
	if (eq('sakura')) return getTerminalVersionSakura(ff, exe, version);
	if (eq('termite')) return getTerminalVersionTermite(ff, exe, version);
	if (eq('cosmic-term')) return getTerminalVersionTmux(ff, exe, version);
	if (eq('kmscon')) return getTerminalVersionKmscon(ff, exe, version);
	if (eq('kitty')) return getTerminalVersionKitty(ff, exe, version);
	if (eq('Tabby') && await getExeVersionRaw(ff, exe, version)) return true;
	if (sw('alacritty')) return getExeVersionGeneral(ff, exe, version);
	if (sw('contour')) return getTerminalVersionContour(ff, exe, version);
	if (sw('screen')) return getTerminalVersionScreen(ff, exe, version);
	if (sw('zellij')) return getTerminalVersionZellij(ff, exe, version);
	if (sw('zed')) return getTerminalVersionZed(ff, exe, version);

	let termProgramVersion = ff.guest.env.TERM_PROGRAM_VERSION;
	if (termProgramVersion !== undefined && cstr(termProgramVersion).length > 0) {
		const termProgram = ff.guest.env.TERM_PROGRAM;
		if (termProgram !== undefined) {
			if (sw(termProgram) || (ffStrEquals(termProgram, 'vscode') && sw('code')) || (ffStrEquals(termProgram, 'WarpTerminal') && ffStrbufEqualS(processName, 'warp'))) {
				ffStrbufSetS(version, termProgramVersion);
				return version.length > 0;
			}
		}
	}
	termProgramVersion = ff.guest.env.LC_TERMINAL_VERSION;
	if (termProgramVersion !== undefined && cstr(termProgramVersion).length > 0) {
		const termProgram = ff.guest.env.LC_TERMINAL;
		if (termProgram !== undefined) {
			if (sw(termProgram) || (ffStrEquals(termProgram, 'vscode') && sw('code')) || (ffStrStartsWith(termProgram, 'iTerm') && sw('iTermServer-'))) {
				ffStrbufSetS(version, termProgramVersion);
				return version.length > 0;
			}
		}
	}
	if (sw('tmux')) return getTerminalVersionTmux(ff, exe, version);
	if (eq('sshd') || sw('sshd-')) return getTerminalVersionSshd(ff, exe, version);
	return false;
}
