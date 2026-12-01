// GNU findutils 4.10.0, lib/listfile.c (GPL-3.0-or-later): the long
// listing of find -ls and -fls.
// Copyright (C) 1991-2024 Free Software Foundation, Inc.
// With gnulib lib/idcache.c (getuser, getgroup; GPL-3.0-or-later),
// Copyright (C) 1985, 1988-1990, 1997-1998, 2003, 2005-2007, 2009-2024 Free
// Software Foundation, Inc., and the unibyte path of gnulib lib/mbswidth.c
// (GPL-3.0-or-later), Copyright (C) 2000-2024 Free Software Foundation, Inc.
// See COPYING in this directory.
//
// Differences forced by JavaScript, everything else follows the C:
// - The column widths listfile.c keeps in static variables, and idcache's
//   name lists, live in a ListState, one per find process (the vibeOS
//   guest runs several finds in one JavaScript realm).
// - list_file is async because the System and the Stream are.
// - stat-size.h on Linux: ST_NBLOCKS is st_blocks, ST_NBLOCKSIZE is 512.
import { type Bytes, type Stat, type System, S_ISBLK, S_ISCHR, S_ISLNK, errnoOf } from './system';
import { Exit, Stream, error, strerror, type Proc } from './lib';
import { human_ceiling, human_readable, strftime, strmode } from './format';

const ST_NBLOCKSIZE = 512;

export interface ListState {
	inode_number_width: number;
	block_size_width: number;
	nlink_width: number;
	owner_width: number;
	group_width: number;
	major_device_number_width: number;
	minor_device_number_width: number;
	file_size_width: number;
	// idcache: '' records an id without a name, as the C list does.
	users: Map<number, Bytes>;
	groups: Map<number, Bytes>;
	// error(3) needs the program name and both streams; without a proc
	// the messages go to sys.stderr as "find: ...".
	proc?: Proc;
}

// The minimum field sizes listfile.c starts with; they widen as larger
// values are printed.
export function createListState(proc?: Proc): ListState {
	return {
		inode_number_width: 9,
		block_size_width: 6,
		nlink_width: 3,
		owner_width: 8,
		group_width: 8,
		major_device_number_width: 3,
		minor_device_number_width: 3,
		file_size_width: 8,
		users: new Map(),
		groups: new Map(),
		proc,
	};
}

// idcache.c getuser and getgroup: one lookup per id per process, a failed
// lookup cached too.
export async function getuser(sys: System, state: ListState, uid: number): Promise<Bytes | null> {
	let name = state.users.get(uid);
	if (name === undefined) {
		name = (await sys.getpwuid(uid)) ?? '';
		state.users.set(uid, name);
	}
	return name || null;
}
export async function getgroup(sys: System, state: ListState, gid: number): Promise<Bytes | null> {
	let name = state.groups.get(gid);
	if (name === undefined) {
		name = (await sys.getgrgid(gid)) ?? '';
		state.groups.set(gid, name);
	}
	return name || null;
}

// mbswidth (S, 0) in the C locale: control characters count 0, every other
// byte 1 (bytes 0x80 and up are neither printable nor control there).
function mbswidth(s: Bytes): number {
	let width = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (!(c < 0x20 || c === 0x7f)) width++;
	}
	return width;
}

// glibc major () and minor () of a Linux dev_t.
function major(dev: number): number {
	const d = BigInt(dev);
	return Number(((d >> 8n) & 0xfffn) | ((d >> 32n) & ~0xfffn));
}
function minor(dev: number): number {
	const d = BigInt(dev);
	return Number((d & 0xffn) | ((d >> 12n) & ~0xffn));
}

const padLeft = (s: string, width: number): string => s.length >= width ? s : ' '.repeat(width - s.length) + s;
const padRight = (s: string, width: number): string => s.length >= width ? s : s + ' '.repeat(width - s.length);
// "%lu" of an unsigned long: a negative id or count wraps as in C.
const ulong = (n: number): string => BigInt.asUintN(64, BigInt(Math.trunc(n))).toString();

// print_name_with_quoting: ls -b style escapes; bytes outside 0x21-0x7e
// without a named escape print as \ooo.
function quoted(p: Bytes): Bytes {
	let out = '';
	for (let i = 0; i < p.length; i++) {
		const c = p.charCodeAt(i);
		switch (c) {
		case 0x5c: out += '\\\\'; break;
		case 0x0a: out += '\\n'; break;
		case 0x08: out += '\\b'; break;
		case 0x0d: out += '\\r'; break;
		case 0x09: out += '\\t'; break;
		case 0x0c: out += '\\f'; break;
		case 0x20: out += '\\ '; break;
		case 0x22: out += '\\"'; break;
		default:
			if (c > 0o40 && c < 0o177) out += p[i];
			else out += '\\' + c.toString(8).padStart(3, '0');
		}
	}
	return out;
}
// print_name: a C string stops at the first NUL.
function print_name(p: Bytes, literal_control_chars: boolean): Bytes {
	const nul = p.indexOf('\0');
	if (nul >= 0) p = p.slice(0, nul);
	return literal_control_chars ? p : quoted(p);
}

async function report(sys: System, state: ListState, out: Stream, status: number, errnum: string, message: Bytes): Promise<void> {
	if (state.proc) {
		await error(state.proc, status, errnum, message);
		return;
	}
	await out.flush();
	await sys.stderr.write('find: ' + message + (errnum ? ': ' + strerror(errnum) : '') + '\n');
	if (status) throw new Exit(status);
}

// list_file (NAME, DIR_FD, RELNAME, STATP, CURRENT_TIME, OUTPUT_BLOCK_SIZE,
// LITERAL_CONTROL_CHARS, STREAM). NAME is printed, RELNAME is what readlink
// opens (DIR_FD is the System's cwd). CURRENT_TIME is find's start time in
// seconds. A write error ends find with "Failed to write output (at stage
// N)" like the C, which sees it from fprintf, putc or fputs when the stdio
// buffer is written.
export async function list_file(sys: System, out: Stream, name: Bytes, relname: Bytes, statp: Stat, current_time: number,
	output_block_size: number, literal_control_chars: boolean, state: ListState = defaultListState): Promise<void> {
	let failed_at = 0;
	// fprintf fails when a write of the stdio buffer fails during it.
	const put = async (data: Bytes, stage: number): Promise<boolean> => {
		const before = out.error;
		await out.put(data);
		if (before === null && out.error !== null) {
			failed_at = stage;
			return false;
		}
		return true;
	};
	const run = async (): Promise<boolean> => {
		const modebuf = strmode(statp.mode);

		let s = padLeft(human_readable(statp.ino, human_ceiling, 1, 1), state.inode_number_width);
		if (!await put(s, 100)) return false;
		if (s.length > state.inode_number_width) state.inode_number_width = s.length;
		if (!await put(' ', 150)) return false;
		s = padLeft(human_readable(statp.blocks, human_ceiling, ST_NBLOCKSIZE, output_block_size), state.block_size_width);
		if (!await put(s, 200)) return false;
		if (s.length > state.block_size_width) state.block_size_width = s.length;
		if (!await put(' ', 250)) return false;
		// modebuf ends in the space before the link count.
		if (!await put(modebuf, 275)) return false;
		s = padLeft(ulong(statp.nlink), state.nlink_width);
		if (!await put(s, 300)) return false;
		if (s.length > state.nlink_width) state.nlink_width = s.length;

		if (!await put(' ', 250)) return false;
		const user_name = await getuser(sys, state, statp.uid);
		if (user_name !== null) {
			const len = mbswidth(user_name);
			if (len > state.owner_width) state.owner_width = len;
			if (!await put(padRight(user_name, state.owner_width) + ' ', 400)) return false;
		} else {
			s = padRight(ulong(statp.uid), 8) + ' ';
			// The C counts the trailing space in the new width.
			if (s.length > state.owner_width) state.owner_width = s.length;
			if (!await put(s, 450)) return false;
		}

		const group_name = await getgroup(sys, state, statp.gid);
		if (group_name !== null) {
			const len = mbswidth(group_name);
			if (len > state.group_width) state.group_width = len;
			if (!await put(padRight(group_name, state.group_width) + ' ', 500)) return false;
		} else {
			s = padRight(ulong(statp.gid), state.group_width);
			if (s.length > state.group_width) state.group_width = s.length;
			if (!await put(s, 550)) return false;
			if (!await put(' ', 525)) return false;
		}

		if (S_ISCHR(statp.mode) || S_ISBLK(statp.mode)) {
			s = padLeft(String(major(statp.rdev)), state.major_device_number_width);
			if (!await put(s, 600)) return false;
			if (s.length > state.major_device_number_width) state.major_device_number_width = s.length;
			if (!await put(', ', 625)) return false;
			s = padLeft(String(minor(statp.rdev)), state.minor_device_number_width);
			if (!await put(s, 650)) return false;
			if (s.length > state.minor_device_number_width) state.minor_device_number_width = s.length;
		} else {
			const blocksize = output_block_size < 0 ? output_block_size : 1;
			s = padLeft(human_readable(statp.size, human_ceiling, 1, blocksize), state.file_size_width);
			if (!await put(s, 800)) return false;
			if (s.length > state.file_size_width) state.file_size_width = s.length;
		}
		if (!await put(' ', 850)) return false;

		const mtime = statp.mtime.sec;
		const when_local = sys.localtime(mtime);
		if (when_local && Number.isFinite(when_local.year) && Number.isFinite(when_local.mday)) {
			// Old (over six 30-day months) or future (beyond an hour of NFS
			// clock slop) files show the year instead of the time.
			const fmt = current_time - 6 * 30 * 24 * 60 * 60 <= mtime && mtime <= current_time + 60 * 60
				? '%b %e %H:%M'
				: '%b %e  %Y';
			if (!await put(strftime(fmt, when_local) + ' ', 900)) return false;
		} else {
			// The time cannot be represented as a local time; print it as
			// a huge integer number of seconds.
			const width = 12;
			if (mtime < 0) {
				const num = human_readable(-BigInt(Math.trunc(mtime)), human_ceiling, 1, 1);
				const sign_width = width - num.length;
				if (!await put(padLeft('-', sign_width < 0 ? 0 : sign_width) + num + ' ', 1000)) return false;
			} else {
				if (!await put(padLeft(human_readable(mtime, human_ceiling, 1, 1), width) + ' ', 1100)) return false;
			}
		}

		if (!await put(print_name(name, literal_control_chars), 1200)) return false;

		if (S_ISLNK(statp.mode)) {
			let linkname: Bytes | null = null;
			try {
				linkname = await sys.readlink(relname);
			} catch (e) {
				// POSIX wants a nonzero exit after a diagnostic, but -ls is
				// an extension and list_file cannot tell its caller.
				await report(sys, state, out, 0, errnoOf(e), name);
			}
			if (linkname !== null) {
				if (!await put(' -> ', 1300)) return false;
				if (!await put(print_name(linkname, literal_control_chars), 1350)) return false;
			}
		}
		if (!await put('\n', 1400)) return false;
		return true;
	};
	if (!await run())
		await report(sys, state, out, 1, out.error ?? 'EIO', 'Failed to write output (at stage ' + failed_at + ')');
}

// The state list_file uses when the caller passes none.
export let defaultListState = createListState();
export function resetListState(): void {
	defaultListState = createListState();
}
