// gnulib fts.c and fts-cycle.c (findutils-4.10.0 gl/lib): the file tree walk
// under find, for one start point at a time as ftsfind.c opens it.
// Copyright (C) 2004-2024 Free Software Foundation, Inc.
// Copyright (c) 1990, 1993, 1994 The Regents of the University of California.
// GPL-3.0-or-later (BSD-3-Clause parts); see COPYING in this directory.
//
// The C walk keeps a directory file descriptor per level (FTS_CWDFD) and
// reads names relative to it. A System has paths, not descriptors, so each
// entry also carries `sys', a path the System resolves against its cwd,
// while fts_accpath keeps the C value (the bare name below the root) for
// find's diagnostics. Not ported: batched reads of more than 100000
// entries per directory and the inode sort of directories with more than
// 10000 entries on some file system types (both change only the order of
// very large directories), and the re-fstat of each directory after it is
// opened.
import { type Bytes, type Stat, type System, errnoOf, S_ISDIR, S_ISLNK, S_ISREG } from './system';

export const FTS_COMFOLLOW = 0x0001, FTS_LOGICAL = 0x0002, FTS_NOCHDIR = 0x0004, FTS_NOSTAT = 0x0008,
	FTS_PHYSICAL = 0x0010, FTS_SEEDOT = 0x0020, FTS_XDEV = 0x0040, FTS_WHITEOUT = 0x0080,
	FTS_TIGHT_CYCLE_CHECK = 0x0100, FTS_CWDFD = 0x0200, FTS_DEFER_STAT = 0x0400, FTS_NOATIME = 0x0800,
	FTS_VERBATIM = 0x1000;
export const FTS_ROOTPARENTLEVEL = -1, FTS_ROOTLEVEL = 0;
export const FTS_D = 1, FTS_DC = 2, FTS_DEFAULT = 3, FTS_DNR = 4, FTS_DOT = 5, FTS_DP = 6, FTS_ERR = 7,
	FTS_F = 8, FTS_INIT = 9, FTS_NS = 10, FTS_NSOK = 11, FTS_SL = 12, FTS_SLNONE = 13, FTS_W = 14;
export const FTS_AGAIN = 1, FTS_FOLLOW = 2, FTS_NOINSTR = 3, FTS_SKIP = 4;

// st_mode 0 and the other fields zero, as memset (sbp, 0) leaves them.
export function emptyStat(): Stat {
	return {
		dev: 0, ino: 0, mode: 0, nlink: 0, uid: 0, gid: 0, rdev: 0, size: 0, blksize: 0, blocks: 0,
		atime: { sec: 0, nsec: 0 }, mtime: { sec: 0, nsec: 0 }, ctime: { sec: 0, nsec: 0 }, birthtime: null,
	};
}

export interface FTSENT {
	fts_cycle: FTSENT | null;
	fts_parent: FTSENT | null;
	fts_link: FTSENT | null;
	fts_accpath: Bytes;
	fts_path: Bytes;
	fts_pathlen: number;
	fts_name: Bytes;
	fts_namelen: number;
	fts_level: number;
	fts_info: number;
	fts_errno: string | 0;
	fts_instr: number;
	fts_statp: Stat;
	// The path the System uses for this entry.
	sys: Bytes;
	// FTS_STAT_REQUIRED: fts_read must stat this entry before returning it.
	stat_required: boolean;
}

function fts_alloc(name: Bytes): FTSENT {
	return {
		fts_cycle: null, fts_parent: null, fts_link: null, fts_accpath: name, fts_path: name, fts_pathlen: name.length,
		fts_name: name, fts_namelen: name.length, fts_level: 0, fts_info: 0, fts_errno: 0, fts_instr: FTS_NOINSTR,
		fts_statp: emptyStat(), sys: name, stat_required: false,
	};
}

const ISDOT = (a: Bytes) => a === '.' || a === '..';
// Length of the path up to where a child's name is appended.
const NAPPEND = (p: FTSENT) => (p.fts_path[p.fts_pathlen - 1] === '/' ? p.fts_pathlen - 1 : p.fts_pathlen);

export class FTS {
	fts_cur: FTSENT | null = null;
	fts_options: number;
	fts_dev = 0;
	private sys: System;
	private stopped = false;
	// fts-cycle.c Active_dir table, keyed by dev and ino.
	private active = new Map<string, FTSENT>();
	// errno after fts_read returns null, as the C caller reads it.
	errno: string | 0 = 0;

	private constructor(sys: System, options: number) {
		this.sys = sys;
		this.fts_options = options;
	}

	static async open(sys: System, argv: Bytes[], options: number): Promise<FTS> {
		const sp = new FTS(sys, options);
		// Logical walks turn on NOCHDIR; symbolic links are too hard.
		if (options & FTS_LOGICAL) sp.fts_options = (options | FTS_NOCHDIR) & ~FTS_CWDFD;
		const parent = fts_alloc('');
		parent.fts_level = FTS_ROOTPARENTLEVEL;
		let root: FTSENT | null = null, tmp: FTSENT | null = null;
		for (const arg of argv) {
			let len = arg.length;
			if (!(options & FTS_VERBATIM)) {
				// Trim all but one of two or more trailing slashes, but keep "//".
				if (2 < len && arg[len - 1] === '/')
					while (1 < len && arg[len - 2] === '/') --len;
			}
			const p = fts_alloc(arg.slice(0, len));
			p.fts_level = FTS_ROOTLEVEL;
			p.fts_parent = parent;
			p.fts_accpath = p.fts_name;
			// defer_stat: only the first argument is stat'ed now.
			if (root !== null) {
				p.fts_info = FTS_NSOK;
				p.stat_required = true;
			} else {
				p.fts_info = await sp.fts_stat(p, false);
			}
			if (root === null) tmp = root = p;
			else { tmp!.fts_link = p; tmp = p; }
		}
		const cur = fts_alloc('');
		cur.fts_link = root;
		cur.fts_info = FTS_INIT;
		cur.fts_level = 1;
		sp.fts_cur = cur;
		return sp;
	}

	fts_set(p: FTSENT, instr: number): void {
		p.fts_instr = instr;
	}

	private fts_load(p: FTSENT): void {
		// Root names keep their whole path; fts_name becomes the last component.
		p.fts_pathlen = p.fts_namelen;
		p.fts_path = p.fts_name;
		const cp = p.fts_name.lastIndexOf('/');
		if (cp >= 0 && (cp !== 0 || p.fts_name.length > 1)) {
			p.fts_name = p.fts_name.slice(cp + 1);
			p.fts_namelen = p.fts_name.length;
		}
		p.fts_accpath = p.fts_path;
		p.sys = p.fts_path;
	}

	private enter_dir(ent: FTSENT): void {
		const key = ent.fts_statp.dev + ':' + ent.fts_statp.ino;
		const existing = this.active.get(key);
		if (existing) {
			ent.fts_cycle = existing;
			ent.fts_info = FTS_DC;
		} else this.active.set(key, ent);
	}

	private leave_dir(ent: FTSENT): void {
		this.active.delete(ent.fts_statp.dev + ':' + ent.fts_statp.ino);
	}

	async fts_stat(p: FTSENT, follow: boolean): Promise<number> {
		if ((this.fts_options & FTS_LOGICAL) || ((this.fts_options & FTS_COMFOLLOW) && p.fts_level === FTS_ROOTLEVEL))
			follow = true;
		// A logical walk stats; a dangling link then reports FTS_SLNONE.
		try {
			p.fts_statp = follow ? await this.sys.stat(p.sys) : await this.sys.lstat(p.sys);
		} catch (e) {
			const code = errnoOf(e);
			if (follow && code === 'ENOENT') {
				try {
					p.fts_statp = await this.sys.lstat(p.sys);
					return FTS_SLNONE;
				} catch { /* report the stat error */ }
			}
			p.fts_errno = code;
			p.fts_statp = emptyStat();
			return FTS_NS;
		}
		const m = p.fts_statp.mode;
		if (S_ISDIR(m)) {
			// Command-line "." and ".." are real directories.
			if (ISDOT(p.fts_name)) return p.fts_level === FTS_ROOTLEVEL ? FTS_D : FTS_DOT;
			return FTS_D;
		}
		if (S_ISLNK(m)) return FTS_SL;
		if (S_ISREG(m)) return FTS_F;
		return FTS_DEFAULT;
	}

	private async fts_build(cur: FTSENT): Promise<FTSENT | null> {
		let list;
		try {
			// The C open adds O_NOFOLLOW on a physical walk. An entry only
			// reaches here as FTS_D, so it can be a link only if it was
			// replaced since its stat; that race is not reproduced.
			list = await this.sys.readdir(cur.sys);
		} catch (e) {
			cur.fts_info = FTS_DNR;
			cur.fts_errno = errnoOf(e);
			return null;
		}
		const len = NAPPEND(cur) + 1;
		const level = cur.fts_level + 1;
		let head: FTSENT | null = null, tail: FTSENT | null = null;
		let nitems = 0;
		const prefix = cur.fts_path.slice(0, NAPPEND(cur)) + '/';
		const sysPrefix = cur.sys.slice(0, cur.sys[cur.sys.length - 1] === '/' ? cur.sys.length - 1 : cur.sys.length) + '/';
		for (const d of list) {
			if (!(this.fts_options & FTS_SEEDOT) && ISDOT(d.name)) continue;
			const p = fts_alloc(d.name);
			p.fts_level = level;
			p.fts_parent = cur;
			p.fts_pathlen = len + d.name.length;
			p.fts_path = prefix + d.name;
			p.sys = sysPrefix + d.name;
			p.fts_statp.ino = d.ino;
			p.fts_accpath = (this.fts_options & FTS_NOCHDIR) ? p.fts_path : p.fts_name;
			// With d_type, a known non-directory (and on a logical walk, a
			// known non-link) needs no stat.
			const known = d.type !== 0;
			const skip_stat = !!(this.fts_options & FTS_NOSTAT) && known && !S_ISDIR(d.type)
				&& (!!(this.fts_options & FTS_PHYSICAL) || !S_ISLNK(d.type));
			p.fts_info = FTS_NSOK;
			p.fts_statp.mode = d.type;
			p.stat_required = !skip_stat;
			p.fts_link = null;
			if (head === null) head = tail = p;
			else { tail!.fts_link = p; tail = p; }
			++nitems;
		}
		if (!nitems) {
			if (cur.fts_info !== FTS_DNR && cur.fts_info !== FTS_ERR) cur.fts_info = FTS_DP;
			return null;
		}
		return head;
	}

	private async check_for_dir(p: FTSENT): Promise<FTSENT> {
		this.fts_cur = p;
		if (p.fts_info === FTS_NSOK && p.stat_required) {
			p.stat_required = false;
			p.fts_info = await this.fts_stat(p, false);
		}
		if (p.fts_info === FTS_D) {
			// A command-line directory gives the device for FTS_XDEV.
			if (p.fts_level === FTS_ROOTLEVEL) this.fts_dev = p.fts_statp.dev;
			this.enter_dir(p);
		}
		return p;
	}

	async fts_read(): Promise<FTSENT | null> {
		this.errno = 0;
		if (this.fts_cur === null || this.stopped) return null;
		let p: FTSENT = this.fts_cur;
		const instr = p.fts_instr;
		p.fts_instr = FTS_NOINSTR;
		// Any type of file may be re-visited; re-stat and re-turn.
		if (instr === FTS_AGAIN) {
			p.fts_info = await this.fts_stat(p, false);
			return p;
		}
		if (instr === FTS_FOLLOW && (p.fts_info === FTS_SL || p.fts_info === FTS_SLNONE)) {
			p.fts_info = await this.fts_stat(p, true);
			return this.check_for_dir(p);
		}
		// Directory in pre-order.
		if (p.fts_info === FTS_D) {
			// If skipped or crossed mount point, do post-order visit.
			if (instr === FTS_SKIP || ((this.fts_options & FTS_XDEV) && p.fts_statp.dev !== this.fts_dev)) {
				p.fts_info = FTS_DP;
				this.leave_dir(p);
				return p;
			}
			const child = await this.fts_build(p);
			if (child === null) {
				if (p.fts_errno && (p.fts_info as number) !== FTS_DNR) p.fts_info = FTS_ERR;
				this.leave_dir(p);
				return p;
			}
			return this.check_for_dir(child);
		}
		// Move to the next node on this level.
		for (;;) {
			const tmp: FTSENT = p;
			const next = p.fts_link;
			if (next !== null) {
				p = next;
				this.fts_cur = p;
				// Load the next root.
				if (p.fts_level === FTS_ROOTLEVEL) {
					this.active.clear();
					this.fts_load(p);
					return this.check_for_dir(p);
				}
				// fts_set on a node: skip it, or follow it.
				if (p.fts_instr === FTS_SKIP) continue;
				if (p.fts_instr === FTS_FOLLOW) {
					p.fts_info = await this.fts_stat(p, true);
					p.fts_instr = FTS_NOINSTR;
				}
				return this.check_for_dir(p);
			}
			// Move up to the parent node.
			p = tmp.fts_parent!;
			this.fts_cur = p;
			if (p.fts_level === FTS_ROOTPARENTLEVEL) {
				this.fts_cur = null;
				return null;
			}
			// Preserve FTS_DC; otherwise the post-order visit.
			if (p.fts_info !== FTS_DC) {
				p.fts_info = p.fts_errno ? FTS_ERR : FTS_DP;
				if (p.fts_errno === 0) this.leave_dir(p);
			}
			return p;
		}
	}
}
