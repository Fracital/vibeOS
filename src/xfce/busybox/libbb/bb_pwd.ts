// BusyBox 1.37.0, libbb/bb_pwd.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>
// Copyright (C) 2008 by Tito Ragusa <farmatito@tiscali.it>
// USE_BB_PWD_GRP is off: musl's getpwuid ()/getgrgid () read the files.
// Ported so far: uid2uname, gid2group, uid2uname_utoa, gid2group_utoa.
import { getpwuid, getgrgid } from '../runtime/libc.ts';
import { utoa } from './xfuncs.ts';

export function uid2uname(uid: number): string | null {
	const pw = getpwuid(uid);
	return pw ? pw.pw_name : null;
}

export function gid2group(gid: number): string | null {
	const gr = getgrgid(gid);
	return gr ? gr.gr_name : null;
}

export function uid2uname_utoa(uid: number): string {
	return uid2uname(uid) ?? utoa(uid >>> 0);
}

export function gid2group_utoa(gid: number): string {
	return gid2group(gid) ?? utoa(gid >>> 0);
}
