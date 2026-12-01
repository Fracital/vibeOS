// fastfetch 2.71.0 src/common/io.h and src/common/impl/io_unix.c over the
// Guest's libc calls. ffSuppressIO is not needed: the only callers are
// detectors whose children are captured by spawnCapture. ffPathExpandEnv is
// the FF_HAVE_GLOB variant (the wasm build sets ENABLE_WORDEXP=OFF).
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppendS, ffStrbufClear, ffStrbufEnsureEndsWithC, ffStrbufSetS, ffStrbufSubstrBefore } from '../FFstrbuf';
import { ffTimeGetNow } from './time';
import { sprintf } from '../libc';
import type { GuestDirent, GuestStat } from '../../guest';

export const FF_PATHTYPE_FILE = 1 << 0;
export const FF_PATHTYPE_DIRECTORY = 1 << 1;
export const FF_PATHTYPE_ANY = FF_PATHTYPE_FILE | FF_PATHTYPE_DIRECTORY;
export const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000, S_IFBLK = 0o060000, S_IFCHR = 0o020000, S_IFIFO = 0o010000, S_IFSOCK = 0o140000;
export const S_ISDIR = (m: number): boolean => (m & S_IFMT) === S_IFDIR;
export const S_ISREG = (m: number): boolean => (m & S_IFMT) === S_IFREG;
export const S_ISLNK = (m: number): boolean => (m & S_IFMT) === S_IFLNK;
export const S_ISBLK = (m: number): boolean => (m & S_IFMT) === S_IFBLK;
export const DT_UNKNOWN = 0, DT_DIR = 4, DT_REG = 8, DT_LNK = 10;
export const F_OK = 0, X_OK = 1, W_OK = 2, R_OK = 4;

export async function ffPathExists(ff: FF, path: string, pathType: number): Promise<boolean> {
	if (pathType === FF_PATHTYPE_ANY) return await ff.guest.access(path, F_OK);
	const st = await ff.guest.stat(path);
	if (!st) return false;
	const mode = st.mode & S_IFMT;
	if (pathType & FF_PATHTYPE_FILE && mode !== S_IFDIR) return true;
	if (pathType & FF_PATHTYPE_DIRECTORY && mode === S_IFDIR) return true;
	return false;
}
// ffAppendFileBuffer: false when open fails or nothing was read
export async function ffAppendFileBuffer(ff: FF, fileName: string, buffer: FFstrbuf): Promise<boolean> {
	const data = await ff.guest.readFile(fileName);
	if (data === null) return false;
	buffer.chars += data;
	return buffer.length > 0;
}
export async function ffReadFileBuffer(ff: FF, fileName: string, buffer: FFstrbuf): Promise<boolean> {
	ffStrbufClear(buffer);
	return await ffAppendFileBuffer(ff, fileName, buffer);
}
// ffReadFileData: up to DATASIZE bytes from one read (2); -1 when open fails
export async function ffReadFileData(ff: FF, fileName: string, dataSize: number): Promise<string | null> {
	const data = await ff.guest.readFile(fileName);
	if (data === null) return null;
	return data.slice(0, dataSize);
}
// ffAppendFDBuffer (STDIN_FILENO)
export async function ffAppendStdinBuffer(ff: FF, buffer: FFstrbuf): Promise<boolean> {
	buffer.chars += await ff.guest.readStdin();
	return buffer.length > 0;
}
export async function ffWriteFileData(ff: FF, fileName: string, data: string): Promise<boolean> {
	if (await ff.guest.writeFile(fileName, data)) return data.length > 0;
	if (ff.guest.lastErrno() !== 'ENOENT') return false;
	// createSubfolders
	let path = '';
	let rest = fileName;
	for (let i = rest.indexOf('/'); i >= 0; i = rest.indexOf('/')) {
		path += rest.slice(0, i + 1);
		await ff.guest.mkdir(path, 0o744);
		rest = rest.slice(i + 1);
	}
	if (!(await ff.guest.writeFile(fileName, data))) return false;
	return data.length > 0;
}
export const ffStat = (ff: FF, path: string): Promise<GuestStat | null> => ff.guest.stat(path);
// open () of a device node the C then drives with ioctl, pread or mmap, which
// the Guest has no call for: a node that does not exist fails the open with
// the stat errno; one that exists stops the port instead of guessing what the
// device answers. Returns the errno name of the failed open.
export async function ffOpenDeviceErrno(ff: FF, path: string): Promise<string> {
	if (await ff.guest.stat(path) === null) return ff.guest.lastErrno();
	throw Error('PENDING Guest gap: open ("' + path + '") of an existing device node, and the ioctl, pread or mmap after it');
}
export const ffOpenDir = (ff: FF, path: string): Promise<GuestDirent[] | null> => ff.guest.readDir(path);
export const ffIsTerminal = (ff: FF, fd: number): boolean => ff.guest.isatty(fd);
export const ffRemoveFile = (ff: FF, fileName: string): Promise<boolean> => ff.guest.unlink(fileName);
export async function ffPathGetMtime(ff: FF, path: string): Promise<number> {
	const st = await ff.guest.stat(path);
	if (!st || st.mtimeMs < 1000) return 0;
	return Math.floor(st.mtimeMs);
}
// realpath (3) over lstat and readlink
export async function ffRealpath(ff: FF, path: string): Promise<string | null> {
	let todo = path.startsWith('/') ? path : ff.guest.cwd().replace(/\/$/, '') + '/' + path;
	let out: string[] = [];
	let links = 0;
	let parts = todo.split('/').filter(Boolean);
	while (parts.length) {
		const part = parts.shift()!;
		if (part === '.') continue;
		if (part === '..') { out.pop(); continue; }
		const cur = '/' + [...out, part].join('/');
		const st = await ff.guest.lstat(cur);
		if (!st) return null;
		if (S_ISLNK(st.mode)) {
			if (++links > 40) return null;
			const target = await ff.guest.readlink(cur);
			if (target === null) return null;
			if (target.startsWith('/')) out = [];
			parts = [...target.split('/').filter(Boolean), ...parts];
			continue;
		}
		out.push(part);
	}
	return '/' + out.join('/');
}

// glob (3) with GLOB_TILDE | GLOB_BRACE | GLOB_NOSORT: [matches] or null
async function globPaths(ff: FF, pattern: string): Promise<string[] | null> {
	if (pattern.startsWith('~')) {
		const slash = pattern.indexOf('/');
		const user = pattern.slice(1, slash < 0 ? undefined : slash);
		if (user === '') {
			const home = ff.guest.env.HOME ?? ff.instance.state.platform.homeDir.chars.replace(/\/$/, '');
			pattern = home + (slash < 0 ? '' : pattern.slice(slash));
		}
	}
	const expandBraces = (p: string): string[] => {
		const m = /\{([^{}]*)\}/.exec(p);
		if (!m || !m[1].includes(',')) return [p];
		return m[1].split(',').flatMap(alt => expandBraces(p.slice(0, m.index) + alt + p.slice(m.index + m[0].length)));
	};
	const results: string[] = [];
	for (const p of expandBraces(pattern)) {
		if (!/[*?[]/.test(p)) {
			if (await ff.guest.access(p, F_OK)) results.push(p);
			continue;
		}
		const comps = p.split('/');
		let bases = [comps[0] === '' ? '/' : ''];
		for (let i = comps[0] === '' ? 1 : 0; i < comps.length; i++) {
			const comp = comps[i];
			const next: string[] = [];
			for (const base of bases) {
				const join = (n: string) => (base === '' ? n : base.endsWith('/') ? base + n : base + '/' + n);
				if (!/[*?[]/.test(comp)) { next.push(join(comp)); continue; }
				const rx = new RegExp('^' + comp.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
				const entries = await ff.guest.readDir(base === '' ? '.' : base);
				for (const e of entries ?? []) if ((!e.name.startsWith('.') || comp.startsWith('.')) && rx.test(e.name)) next.push(join(e.name));
			}
			bases = next;
		}
		for (const b of bases) if (await ff.guest.access(b, F_OK)) results.push(b);
	}
	return results.length ? results : null;
}
export async function ffPathExpandEnv(ff: FF, input: string, out: FFstrbuf): Promise<boolean> {
	const paths = await globPaths(ff, input);
	if (!paths) return false;
	ffStrbufSetS(out, paths[paths.length > 1 ? ffTimeGetNow(ff) % paths.length : 0]);
	return true;
}

const FF_IO_TERM_RESP_WAIT_MS = 1000;
// ffGetTerminalResponse: the reply to REQUEST read from the terminal, then
// parsed by the caller (vsscanf); [error, reply]
export async function ffGetTerminalResponse(ff: FF, request: string, parse: (reply: string) => number, nParams: number): Promise<string | null> {
	if (!ff.statics.has('ftty')) {
		const tty = await ff.guest.openTerminal();
		if (tty === 'open') return 'open("/dev/tty", O_RDWR | O_NOCTTY | O_CLOEXEC) failed';
		if (tty === 'tcgetattr') return 'tcgetattr(STDIN_FILENO, &oldTerm) failed';
		if (tty === 'tcsetattr') return 'tcsetattr(STDIN_FILENO, TCSAFLUSH, &newTerm)';
		ff.statics.set('ftty', true);
	}
	await ff.guest.writeTerminal(request);
	let buffer = await ff.guest.readTerminal(FF_IO_TERM_RESP_WAIT_MS);
	if (buffer === null) return 'poll(/dev/tty) timeout or failed';
	for (;;) {
		if (buffer.length === 0) return 'read(STDIN_FILENO, buffer, sizeof(buffer) - 1) failed';
		const ret = parse(buffer);
		if (ret <= 0) return 'vsscanf(buffer, format, args) failed';
		if (ret >= nParams) break;
		const more = await ff.guest.readTerminal(FF_IO_TERM_RESP_WAIT_MS);
		if (more === null) return 'poll(/dev/tty) timeout or failed';
		buffer += more;
	}
	return null;
}

async function listFilesRecursively(ff: FF, baseLength: number, folder: FFstrbuf, indentation: number, folderName: string | null, pretty: boolean): Promise<void> {
	const entries = await ff.guest.readDir(folder.chars);
	if (entries === null) return;
	const folderLength = folder.length;
	if (pretty && folderName !== null) {
		for (let i = 0; i < indentation - 1; i++) ff.out('  | ');
		ff.out(sprintf('%s/\n', folderName));
	}
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		let isDir = false;
		if (entry.type !== DT_UNKNOWN && entry.type !== DT_LNK) isDir = entry.type === DT_DIR;
		else {
			const st = await ff.guest.stat(folder.chars + entry.name);
			isDir = st !== null && S_ISDIR(st.mode);
		}
		if (isDir) {
			ffStrbufAppendS(folder, entry.name);
			folder.chars += '/';
			await listFilesRecursively(ff, baseLength, folder, indentation + 1, entry.name, pretty);
			ffStrbufSubstrBefore(folder, folderLength);
			continue;
		}
		if (pretty) for (let i = 0; i < indentation; i++) ff.out('  | ');
		else ff.out(folder.chars.slice(baseLength));
		ff.out(entry.name + '\n');
	}
}
export async function ffListFilesRecursively(ff: FF, path: string, pretty: boolean): Promise<void> {
	const folder = new FFstrbuf(path);
	ffStrbufEnsureEndsWithC(folder, '/');
	await listFilesRecursively(ff, folder.length, folder, 0, null, pretty);
}
export async function ffSearchUserConfigFile(ff: FF, configDirs: readonly FFstrbuf[], fileSubpath: string, result: FFstrbuf): Promise<boolean> {
	for (const dir of configDirs) {
		result.chars = dir.chars + fileSubpath;
		if (await ffPathExists(ff, result.chars, FF_PATHTYPE_FILE)) return true;
	}
	return false;
}
