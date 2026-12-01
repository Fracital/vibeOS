// musl src/process/execvp.c (__execvpe, execvp) as busybox.wasm has it
// (MIT, Copyright 2005-2020 Rich Felker et al.). execve () is the vibeOS
// one (kfd.ts), which replaces Emscripten's weak stub in the wasm build.
import { execve, environ, getenv, setErrno, errno } from './libc.ts';
import { ENOENT, ENAMETOOLONG, EACCES, ENOTDIR } from './errno.ts';

const NAME_MAX = 255, PATH_MAX = 4096;

const cstr = (s: string): string => {
	const nul = s.indexOf('\0');
	return nul < 0 ? s : s.slice(0, nul);
};

export function __execvpe(file: string, argv: string[], envp: string[]): number {
	let path = getenv('PATH');
	let seen_eacces = false;
	setErrno(ENOENT);
	file = cstr(file);
	if (!file.length) return -1;
	if (file.includes('/')) return execve(file, argv, envp);
	if (path == null) path = '/usr/local/bin:/bin:/usr/bin';
	const k = Math.min(file.length, NAME_MAX + 1);
	if (k > NAME_MAX) {
		setErrno(ENAMETOOLONG);
		return -1;
	}
	path = cstr(path);
	const l = Math.min(path.length, PATH_MAX - 1) + 1;
	for (let p = 0, z: number; ; p = z) {
		z = path.indexOf(':', p);
		if (z < 0) z = path.length;
		if (z - p >= l) {
			if (z++ >= path.length) break;
			continue;
		}
		const b = path.slice(p, z) + (z > p ? '/' : '') + file;
		execve(b, argv, envp);
		switch (errno()) {
			case EACCES:
				seen_eacces = true;
			// fall through
			case ENOENT:
			case ENOTDIR:
				break;
			default:
				return -1;
		}
		if (z++ >= path.length) break;
	}
	if (seen_eacces) setErrno(EACCES);
	return -1;
}

export function execvp(file: string, argv: string[]): number {
	return __execvpe(file, argv, environ);
}
