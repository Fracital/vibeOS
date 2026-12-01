// musl src/unistd/ttyname_r.c and src/internal/procfdname.c as
// busybox.wasm has them (MIT, Copyright 2005-2020 Rich Felker et al.).
// The result is an errno value, 0 with NAME.value set on success.
import { errno, isatty, readlink, stat, fstat } from './libc.ts';
import { ERANGE, ENODEV } from './errno.ts';

export function ttyname_r(fd: number, name: { value: string }, size: number): number {
	if (!isatty(fd)) return errno();
	const procname = '/proc/self/fd/' + (fd >>> 0).toString();
	const l = readlink(procname, size);
	if (l == null) return errno();
	if (l.length === size) return ERANGE;
	name.value = l;
	const st1 = stat(l);
	if (!st1) return errno();
	const st2 = fstat(fd);
	if (!st2) return errno();
	if (st1.dev !== st2.dev || st1.ino !== st2.ino) return ENODEV;
	return 0;
}
