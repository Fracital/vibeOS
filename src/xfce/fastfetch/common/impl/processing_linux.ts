// fastfetch 2.71.0 src/common/processing.h and src/common/impl/processing_linux.c
// (the __linux__ branches). ffProcessSpawn and ffProcessReadOutput are one
// guest call: spawn with the selected streams on the pipe, read until EOF
// with the processing timeout per poll, waitpid.
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppendNS, ffStrbufClear, ffStrbufLastIndexC, ffStrbufSet, ffStrbufSetNS, ffStrbufSetS, ffStrbufTrimLeft, ffStrbufTrimRightSpace } from '../FFstrbuf';
import { ffStrEquals, ffStrEqualsIgnCase, ffStrStartsWith, ffStrStartsWithIgnCase } from '../strutil';
import { ffPathExists, ffReadFileBuffer, ffReadFileData, FF_PATHTYPE_ANY, X_OK } from './io_unix';
import { sprintf } from '../libc';

export const FF_PROCESS_OUTPUT_STDOUT_BIT = 1 << 0;
export const FF_PROCESS_OUTPUT_STDERR_BIT = 1 << 1;
export const FF_PROCESS_OUTPUT_BOTH = 3;

// environ with LANG=C.UTF-8 as ffProcessSpawn hands it to the child
function childEnv(ff: FF): Record<string, string> {
	const env = { ...ff.guest.env };
	if ('LANG' in env) {
		const v = env.LANG;
		// `environ[i]` is "LANG=...", so its "C." test never matches
		if (!(ffStrEqualsIgnCase(v, 'C') || ffStrEqualsIgnCase(v, 'en_US') || ffStrStartsWithIgnCase(v, 'en_US.'))) env.LANG = 'C.UTF-8';
	}
	return env;
}

// ffProcessSpawn + ffProcessReadOutput: null on success
export async function ffProcessSpawnRead(ff: FF, argv: readonly string[], useOutput: number, buffer: FFstrbuf): Promise<string | null> {
	const capture = useOutput === FF_PROCESS_OUTPUT_BOTH ? 'both' : useOutput & FF_PROCESS_OUTPUT_STDOUT_BIT ? 'stdout' : 'stderr';
	const r = await ff.guest.spawnCapture(argv, { capture, env: childEnv(ff), timeoutMs: ff.instance.config.general.processingTimeout });
	if (r === 'ENOENT') return 'command not found';
	if (r === 'spawn') return 'posix_spawnp() failed';
	if (r === 'timeout') return 'poll(&pollfd, 1, timeout) timeout (try increasing --processing-timeout)';
	ffStrbufAppendNS(buffer, r.output.length, r.output);
	const status = r.status;
	if ((status & 0x7f) !== 0) return 'child process exited abnormally';
	if (((status >> 8) & 0xff) === 127) return 'command not found';
	return null;
}
export async function ffProcessAppendStdOut(ff: FF, buffer: FFstrbuf, argv: readonly string[]): Promise<string | null> {
	const error = await ffProcessSpawnRead(ff, argv, FF_PROCESS_OUTPUT_STDOUT_BIT, buffer);
	if (!error) ffStrbufTrimRightSpace(buffer);
	return error;
}
export async function ffProcessAppendStdErr(ff: FF, buffer: FFstrbuf, argv: readonly string[]): Promise<string | null> {
	const error = await ffProcessSpawnRead(ff, argv, FF_PROCESS_OUTPUT_STDERR_BIT, buffer);
	if (!error) ffStrbufTrimRightSpace(buffer);
	return error;
}

export interface FFProcessInfo { exeName: number } // index into exe of the name after the last '/'
// ffProcessGetInfoLinux: fills EXE (and EXEPATH); returns the exeName offset in EXE
export async function ffProcessGetInfoLinux(ff: FF, pid: number, processName: FFstrbuf, exe: FFstrbuf, exePath: FFstrbuf | null): Promise<number> {
	ffStrbufClear(exe);
	if (exePath) ffStrbufClear(exePath);
	let filePath = sprintf('/proc/%d/cmdline', pid);
	if (await ffReadFileBuffer(ff, filePath, exe)) {
		const chars = exe.chars;
		let p = 0;
		let len = chars.indexOf('\0') < 0 ? chars.length : chars.indexOf('\0');
		if (len + 1 < exe.length) {
			const slash = chars.lastIndexOf('/', len - 1);
			const name = slash >= 0 && slash < len ? chars.slice(slash + 1, len) : chars.slice(0, len);
			if (ffStrStartsWith(name, 'python') || ffStrEquals(name, 'guile')) {
				// exe is NUL terminated twice: cmdline's own and ffReadFileBuffer's
				const padded = chars + '\0';
				p = len + 1;
				while (padded[p] && padded[p] === '-') p = padded.indexOf('\0', p) + 1;
				if (padded[p] && padded[p] !== '\0') {
					const e = padded.indexOf('\0', p);
					len = e - p;
					exe.chars = padded.slice(p, e);
					p = 0;
				}
			}
		}
		exe.chars = exe.chars.slice(p, p + len);
		ffStrbufTrimLeft(exe, '-');
	}
	if (exePath) {
		filePath = sprintf('/proc/%d/exe', pid);
		const buf = await ff.guest.readlink(filePath);
		if (buf !== null && buf.length > 0) {
			if (await ffPathExists(ff, buf, FF_PATHTYPE_ANY)) ffStrbufSetNS(exePath, buf.length, buf);
		}
		if (exePath.length === 0 && await ff.guest.access(filePath, X_OK)) ffStrbufSetS(exePath, filePath);
	}
	if (exe.length === 0) ffStrbufSet(exe, processName);
	const lastSlashIndex = ffStrbufLastIndexC(exe, '/');
	return lastSlashIndex < exe.length ? lastSlashIndex + 1 : -1;
}

// ffProcessGetBasicInfoLinux: [error, ppid, tty]; WANT says whether ppid or tty was asked for
export async function ffProcessGetBasicInfoLinux(ff: FF, pid: number, name: FFstrbuf, want: boolean): Promise<{ error: string | null; ppid: number; tty: number }> {
	const fail = (error: string) => ({ error, ppid: 0, tty: 0 });
	if (pid <= 0) return fail('Invalid pid');
	if (want) {
		const buf = await ffReadFileData(ff, sprintf('/proc/%d/stat', pid), 32 * 1024 - 1);
		if (buf === null || buf.length <= 8) return fail('ffReadFileData(/proc/pid/stat, PROC_FILE_BUFFSIZ-1, buf) failed');
		const start = buf.indexOf('(');
		if (start < 0) return fail("memchr(stat, '(') failed");
		const end = buf.lastIndexOf(')');
		if (end < start + 1) return fail("memrchr(stat, ')') failed");
		ffStrbufSetNS(name, end - start - 1, buf.slice(start + 1));
		ffStrbufTrimRightSpace(name);
		if ((name.chars[0] ?? '\0') === '\0') return fail('process name is empty');
		// pState = end + 2; sscanf (pState + 2, "%d %*d %*d %d")
		const m = /^\s*([+-]?\d+)\s+[+-]?\d+\s+[+-]?\d+\s+([+-]?\d+)/.exec(buf.slice(end + 4).split('\0')[0]);
		if (!m) return fail('sscanf(stat) failed');
		return { error: null, ppid: parseInt(m[1], 10) | 0, tty: (parseInt(m[2], 10) | 0) & 0xff };
	}
	if (!(await ffReadFileBuffer(ff, sprintf('/proc/%d/comm', pid), name))) return fail('ffReadFileBuffer(/proc/pid/comm, name) failed');
	ffStrbufTrimRightSpace(name);
	return { error: null, ppid: 0, tty: 0 };
}
