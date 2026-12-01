// BusyBox 1.37.0, libbb/xfuncs_printf.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>,
// (C) 2006 Rob Landley, (C) 2006 Denys Vlasenko.
// Ported in order, as the port's applets need them: xfopen, xopen3, xopen,
// open3_or_warn, open_or_warn, xopen_nonblocking, xunlink, xrename,
// rename_or_warn, xpipe, xdup2, xmove_fd, xwrite, xwrite_str, xclose,
// xlseek, die_if_ferror, die_if_ferror_stdout, fflush_all, bb_putchar,
// fputs_stdout, xasprintf, xsetenv, bb_unsetenv, chdir_or_warn, xchdir,
// warn_opendir, xopendir, xstat, xfstat, ioctl_or_perror_and_die,
// ioctl_or_perror, bb_ioctl_or_warn, bb_xioctl. Memory allocation
// (xmalloc and friends) has no JS counterpart: excluded, as are
// sockets, uid switching, chroot, mmap, generate_uuid, the NOMMU
// re-exec helpers (in vfork_daemon_rexec.ts).

import * as L from '../runtime/libc.ts';
import { stdout, fflush, fputs, putchar, ferror, fopen, type FILE } from '../runtime/stdio.ts';
import { vasprintf, type Arg } from '../runtime/printf.ts';
import * as S from '../runtime/syscalls.ts';
import { bb_perror_msg_and_die, bb_perror_msg, bb_simple_perror_msg_and_die } from './perror_msg.ts';
import { bb_error_msg_and_die, bb_simple_error_msg_and_die, bb_verror_msg } from './verror_msg.ts';
import { full_write } from './full_write.ts';
import { xfunc_die } from './xfunc_die.ts';
import { bb_msg_memory_exhausted, bb_msg_standard_output } from './messages.ts';

export function bb_die_memory_exhausted(): never {
	return bb_simple_error_msg_and_die(bb_msg_memory_exhausted);
}

export function xfopen(path: string, mode: string): FILE {
	const fp = fopen(path, mode);
	if (fp == null) bb_perror_msg_and_die("can't open '%s'", path);
	return fp;
}

export function xopen3(pathname: string, flags: number, mode: number): number {
	const ret = L.open(pathname, flags, mode);
	if (ret < 0) bb_perror_msg_and_die("can't open '%s'", pathname);
	return ret;
}

export const xopen = (pathname: string, flags: number): number => xopen3(pathname, flags, 0o666);

export function open3_or_warn(pathname: string, flags: number, mode: number): number {
	const ret = L.open(pathname, flags, mode);
	if (ret < 0) bb_perror_msg("can't open '%s'", pathname);
	return ret;
}

export const open_or_warn = (pathname: string, flags: number): number => open3_or_warn(pathname, flags, 0o666);

export const xopen_nonblocking = (pathname: string): number => xopen(pathname, S.O_RDONLY | S.O_NONBLOCK);

export function xunlink(pathname: string): void {
	if (L.unlink(pathname)) bb_perror_msg_and_die("can't remove file '%s'", pathname);
}

export function xrename(oldpath: string, newpath: string): void {
	if (L.rename(oldpath, newpath)) bb_perror_msg_and_die("can't move '%s' to '%s'", oldpath, newpath);
}

export function rename_or_warn(oldpath: string, newpath: string): number {
	const n = L.rename(oldpath, newpath);
	if (n) bb_perror_msg("can't move '%s' to '%s'", oldpath, newpath);
	return n;
}

export function xpipe(filedes: number[]): void {
	if (L.pipe(filedes)) bb_simple_perror_msg_and_die("can't create pipe");
}

export function xdup2(from: number, to: number): void {
	if (L.dup2(from, to) !== to) bb_simple_perror_msg_and_die("can't duplicate file descriptor");
}

export function xmove_fd(from: number, to: number): void {
	if (from === to) return;
	xdup2(from, to);
	L.close(from);
}

export function xwrite(fd: number, buf: Uint8Array | string, count?: number): void {
	const n = count ?? buf.length;
	if (n) {
		const size = full_write(fd, buf, n);
		if (size !== n) bb_simple_perror_msg_and_die(size >= 0 ? 'short write' : 'write error');
	}
}

export const xwrite_str = (fd: number, str: string): void => xwrite(fd, str);

export function xclose(fd: number): void {
	if (L.close(fd)) bb_simple_perror_msg_and_die('close failed');
}

export function xlseek(fd: number, offset: number, whence: number): number {
	const off = L.lseek(fd, offset, whence);
	if (off === -1) bb_perror_msg_and_die('lseek(%llu, %d)', BigInt.asUintN(64, BigInt(offset)), whence);
	return off;
}

export function die_if_ferror(fp: FILE, fn: string): void {
	if (ferror(fp)) bb_error_msg_and_die('%s: I/O error', fn);
}

export const die_if_ferror_stdout = (): void => die_if_ferror(stdout, bb_msg_standard_output);
export const fflush_all = (): number => fflush(null);
export const bb_putchar = (ch: number): number => putchar(ch);
export const fputs_stdout = (s: string): number => fputs(s, stdout);

export function xasprintf(format: string, ...p: Arg[]): string {
	const r = vasprintf(format, p);
	if (r == null) bb_die_memory_exhausted();
	return r;
}

export function xsetenv(key: string, value: string): void {
	if (L.setenv(key, value, 1)) bb_die_memory_exhausted();
}

export function bb_unsetenv(v: string): void {
	const tp = v.indexOf('=');
	L.unsetenv(tp >= 0 ? v.slice(0, tp) : v);
}

export function chdir_or_warn(path: string): number {
	const r = L.chdir(path);
	if (r !== 0) bb_perror_msg("can't change directory to '%s'", path);
	return r;
}

export function xchdir(path: string): void {
	if (chdir_or_warn(path) !== 0) xfunc_die();
}

export function warn_opendir(path: string): L.DIR | null {
	const dp = L.opendir(path);
	if (!dp) bb_perror_msg("can't open '%s'", path);
	return dp;
}

export function xopendir(path: string): L.DIR {
	const dp = L.opendir(path);
	if (!dp) bb_perror_msg_and_die("can't open '%s'", path);
	return dp;
}

export function xstat(name: string): L.Stat {
	const st = L.stat(name);
	if (!st) bb_perror_msg_and_die("can't stat '%s'", name);
	return st;
}

export function xfstat(fd: number, errmsg: string): L.Stat {
	const st = L.fstat(fd);
	if (!st) bb_simple_perror_msg_and_die(errmsg);
	return st;
}

export function ioctl_or_perror_and_die(fd: number, request: number, argp: Uint8Array | number | null, fmt: string, ...p: Arg[]): number {
	const ret = L.ioctl(fd, request, argp);
	if (ret < 0) {
		bb_verror_msg(fmt, p, L.strerror(L.errno()));
		xfunc_die();
	}
	return ret;
}

export function ioctl_or_perror(fd: number, request: number, argp: Uint8Array | number | null, fmt: string, ...p: Arg[]): number {
	const ret = L.ioctl(fd, request, argp);
	if (ret < 0) bb_verror_msg(fmt, p, L.strerror(L.errno()));
	return ret;
}

export function bb_ioctl_or_warn(fd: number, request: number, argp: Uint8Array | number | null): number {
	const ret = L.ioctl(fd, request, argp);
	if (ret < 0) bb_perror_msg('ioctl %#x failed', request);
	return ret;
}

export function bb_xioctl(fd: number, request: number, argp: Uint8Array | number | null): number {
	const ret = L.ioctl(fd, request, argp);
	if (ret < 0) bb_perror_msg_and_die('ioctl %#x failed', request);
	return ret;
}

import { ttyname_r } from '../runtime/ttyname.ts';

// xmalloc_ttyname (): ttyname_r () into a 128 byte buffer, NUL excluded
export function xmalloc_ttyname(fd: number): string | null {
	const buf = { value: '' };
	if (ttyname_r(fd, buf, 128 - 1)) return null;
	return buf.value;
}

// xmkstemp (): mkstemp () or die; TEMPLATE.s gets the name
export function xmkstemp(template: { s: string }): number {
	const fd = L.mkstemp(template);
	if (fd < 0) bb_perror_msg_and_die("can't create temp file '%s'", template.s);
	return fd;
}

import { fdopen } from '../runtime/stdio.ts';

export function xfdopen_for_write(fd: number): FILE {
	const fp = fdopen(fd, 'w');
	if (!fp) bb_die_memory_exhausted();
	return fp;
}
