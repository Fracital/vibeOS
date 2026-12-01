// BusyBox 1.37.0, libbb/fclose_nonstdin.c (GPL-2.0-or-later).
import { setErrno } from '../runtime/libc.ts';
import { EIO } from '../runtime/errno.ts';
import { stdin, ferror, fclose, type FILE } from '../runtime/stdio.ts';

export function fclose_if_not_stdin(f:FILE):number{
	const r=ferror(f);
	if(r)setErrno(EIO);
	return f!==stdin?r|fclose(f):r;
}
