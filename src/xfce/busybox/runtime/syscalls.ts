// Emscripten's JS system calls as the busybox.wasm glue has them
// (src/lib/libsyscall.js and libwasi.js, MIT, Copyright 2010 The
// Emscripten Authors; read from native-a7fa4c5d session-www/busybox.js,
// lines 3595 to 5670 and 6066 to 6265). The C side passed pointers into the
// wasm heap; here a path is a JS string (UTF8ToString of the C bytes,
// decoded by the caller), a buffer a Uint8Array and a struct an object.
// Each returns what the glue returns to C: a value, or -errno (the fd_*
// calls: 0 or a positive errno, as WASI does).
// Excluded: sockets (connect, sendmsg, socket; BusyBox in this
// configuration has no networking applet), PIPEFS pipe2 (pipe () goes to
// the kernel, kpipe in kfd.ts), poll_nonblocking's pointer form (see poll
// in kfd.ts).

import { FS, PATH } from './emscripten-fs.js';
import * as E from './errno.ts';

export const AT_FDCWD = -100;
export const AT_SYMLINK_NOFOLLOW = 256, AT_REMOVEDIR = 512, AT_EMPTY_PATH = 4096, AT_NO_AUTOMOUNT = 2048;
export const O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2, O_ACCMODE = 2097155, O_CREAT = 64, O_EXCL = 128, O_NOCTTY = 256,
	O_TRUNC = 512, O_APPEND = 1024, O_NONBLOCK = 2048, O_DSYNC = 4096, O_ASYNC = 8192, O_DIRECT = 16384,
	O_LARGEFILE = 32768, O_DIRECTORY = 65536, O_NOFOLLOW = 131072, O_NOATIME = 262144, O_CLOEXEC = 524288,
	O_PATH = 2097152, O_TMPFILE = 4259840;
export const F_DUPFD = 0, F_GETFD = 1, F_SETFD = 2, F_GETFL = 3, F_SETFL = 4, F_GETLK = 12, F_SETLK = 13,
	F_SETLKW = 14, F_DUPFD_CLOEXEC = 1030, FD_CLOEXEC = 1;
export const SEEK_SET = 0, SEEK_CUR = 1, SEEK_END = 2;
export const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFCHR = 0o020000, S_IFBLK = 0o060000, S_IFREG = 0o100000,
	S_IFIFO = 0o010000, S_IFLNK = 0o120000, S_IFSOCK = 0o140000;
export const R_OK = 4, W_OK = 2, X_OK = 1, F_OK = 0;
export const FS_MAX_OPEN_FDS = 4096;
// ioctl requests
export const TCGETS = 0x5401, TCSETS = 0x5402, TCSETSW = 0x5403, TCSETSF = 0x5404, TCGETA = 0x5405,
	TCSETA = 0x5406, TCSETAW = 0x5407, TCSETAF = 0x5408, TCSBRK = 0x5409, TCXONC = 0x540a, TCFLSH = 0x540b,
	TIOCEXCL = 0x540c, TIOCNXCL = 0x540d, TIOCSCTTY = 0x540e, TIOCGPGRP = 0x540f, TIOCSPGRP = 0x5410,
	TIOCOUTQ = 0x5411, TIOCGWINSZ = 0x5413, TIOCSWINSZ = 0x5414, FIONREAD = 0x541b, TIOCPKT = 0x5420,
	FIONBIO = 0x5421, TIOCNOTTY = 0x5422, TIOCGSID = 0x5429, TIOCGPTN = 0x80045430, TIOCSPTLCK = 0x40045431,
	TIOCGPTPEER = 0x5441, FIONCLEX = 0x5450, FIOCLEX = 0x5451;

export interface Timespec {
	sec: number;
	nsec: number;
}

// struct stat as SYSCALLS.writeStat fills it
export interface Stat {
	dev: number;
	ino: number;
	mode: number;
	nlink: number;
	uid: number;
	gid: number;
	rdev: number;
	size: number;
	blksize: number;
	blocks: number;
	atim: Timespec;
	mtim: Timespec;
	ctim: Timespec;
}

const errnoOf = (e: any): number => {
	if (e && e.name === 'ErrnoError') return e.errno;
	throw e;
};

export const SYSCALLS = {
	currentUmask: 18,
	calculateAt(dirfd: number, path: string, allowEmpty = false): string {
		if (PATH.isAbs(path)) return path;
		let dir;
		if (dirfd === AT_FDCWD) {
			dir = FS.cwd();
		} else {
			const dirstream = SYSCALLS.getStreamFromFD(dirfd);
			dir = dirstream.path;
		}
		if (path.length == 0) {
			if (!allowEmpty) throw new FS.ErrnoError(E.ENOENT);
			return dir;
		}
		return dir + '/' + path;
	},
	writeStat(stat: any): Stat {
		const t = (d: Date): Timespec => {
			const ms = d.getTime();
			return { sec: Math.floor(ms / 1e3), nsec: (ms % 1e3) * 1e3 * 1e3 };
		};
		return {
			dev: stat.dev >>> 0, ino: stat.ino, mode: stat.mode >>> 0, nlink: stat.nlink >>> 0, uid: stat.uid >>> 0,
			gid: stat.gid >>> 0, rdev: stat.rdev >>> 0, size: stat.size, blksize: 4096, blocks: stat.blocks | 0,
			atim: t(stat.atime), mtim: t(stat.mtime), ctim: t(stat.ctime),
		};
	},
	getStreamFromFD(fd: number): any {
		return FS.getStreamChecked(fd);
	},
};

export function syscallChdir(path: string): number {
	try {
		FS.chdir(path);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallChmod(path: string, mode: number): number {
	try {
		FS.chmod(path, mode);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallDup(fd: number): number {
	try {
		const old = SYSCALLS.getStreamFromFD(fd);
		return FS.dupStream(old).fd;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallDup3(fd: number, newfd: number, flags: number): number {
	try {
		if (fd === newfd) return -E.EINVAL;
		if (flags & ~O_CLOEXEC) return -E.EINVAL;
		const old = SYSCALLS.getStreamFromFD(fd);
		if (newfd < 0 || newfd >= FS_MAX_OPEN_FDS) return -E.EBADF;
		const existing = FS.getStream(newfd);
		if (existing) FS.close(existing);
		const stream = FS.dupStream(old, newfd);
		if (flags & O_CLOEXEC) stream.flags |= O_CLOEXEC;
		return stream.fd;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFaccessat(dirfd: number, path: string, amode: number, flags: number): number {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		if (amode & ~7) return -E.EINVAL;
		const lookup = FS.lookupPath(path, { follow: true });
		const node = lookup.node;
		if (!node) return -E.ENOENT;
		let perms = '';
		if (amode & R_OK) perms += 'r';
		if (amode & W_OK) perms += 'w';
		if (amode & X_OK) perms += 'x';
		if (perms && FS.nodePermissions(node, perms)) return -E.EACCES;
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFchmod(fd: number, mode: number): number {
	try {
		FS.fchmod(fd, mode);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFchown32(fd: number, owner: number, group: number): number {
	try {
		FS.fchown(fd, owner, group);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFchownat(dirfd: number, path: string, owner: number, group: number, flags: number): number {
	try {
		const nofollow = flags & AT_SYMLINK_NOFOLLOW;
		path = SYSCALLS.calculateAt(dirfd, path);
		(nofollow ? FS.lchown : FS.chown)(path, owner, group);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

// ___syscall_fcntl64: ARG the vararg (an int)
export function syscallFcntl64(fd: number, cmd: number, arg: number): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		switch (cmd) {
			case F_DUPFD: {
				if (arg < 0) return -E.EINVAL;
				while (FS.streams[arg]) arg++;
				return FS.dupStream(stream, arg).fd;
			}
			case F_GETFD:
			case F_SETFD:
				return 0;
			case F_GETFL:
				return stream.flags;
			case F_SETFL: {
				const mask = O_APPEND | O_ASYNC | O_DIRECT | O_NOATIME | O_NONBLOCK;
				stream.flags = (stream.flags & ~mask) | (arg & mask);
				return 0;
			}
			case F_GETLK:
				return 0;
			case F_SETLK:
			case F_SETLKW:
				return 0;
		}
		return -E.EINVAL;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFstat64(fd: number, out: { st: Stat | null }): number {
	try {
		out.st = SYSCALLS.writeStat(FS.fstat(fd));
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallFtruncate64(fd: number, length: number): number {
	try {
		if (isNaN(length)) return -E.EFBIG;
		FS.ftruncate(fd, length);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

// ___syscall_getcwd: the string and its length with the NUL, or -errno
export function syscallGetcwd(size: number): { value: number; cwd: string } {
	if (!size) return { value: -E.EINVAL, cwd: '' };
	const cwd = FS.cwd();
	const len = new TextEncoder().encode(cwd).length + 1;
	if (size < len) return { value: -E.ERANGE, cwd: '' };
	return { value: len, cwd };
}

export interface Dirent {
	ino: number;
	off: number;
	reclen: number;
	type: number;
	name: string;
}

export const DT_UNKNOWN = 0, DT_FIFO = 1, DT_CHR = 2, DT_DIR = 4, DT_BLK = 6, DT_REG = 8, DT_LNK = 10, DT_SOCK = 12;

// ___syscall_getdents64: entries of 280 bytes each (COUNT bytes of room);
// returns the bytes filled or -errno
export function syscallGetdents64(fd: number, count: number, out: Dirent[]): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		stream.getdents ||= FS.readdir(stream.path);
		const structSize = 280;
		let pos = 0;
		const off = FS.llseek(stream, 0, SEEK_CUR);
		const startIdx = Math.floor(off / structSize);
		const endIdx = Math.min(stream.getdents.length, startIdx + Math.floor(count / structSize));
		let idx;
		for (idx = startIdx; idx < endIdx; idx++) {
			let id;
			let type;
			const name = stream.getdents[idx];
			if (name === '.') {
				id = stream.node.id;
				type = DT_DIR;
			} else if (name === '..') {
				const lookup = FS.lookupPath(stream.path, { parent: true });
				id = lookup.node.id;
				type = DT_DIR;
			} else {
				let child;
				try {
					child = FS.lookupNode(stream.node, name);
				} catch (e: any) {
					if (e?.errno === E.EINVAL) continue;
					throw e;
				}
				id = child.id;
				type = FS.isChrdev(child.mode) ? DT_CHR : FS.isDir(child.mode) ? DT_DIR : FS.isLink(child.mode) ? DT_LNK : DT_REG;
			}
			out.push({ ino: id, off: (idx + 1) * structSize, reclen: 280, type, name });
			pos += structSize;
		}
		FS.llseek(stream, idx * structSize, SEEK_SET);
		return pos;
	} catch (e) {
		return -errnoOf(e);
	}
}

// termios as the C struct (60 bytes): c_iflag, c_oflag, c_cflag, c_lflag,
// c_line, c_cc[32], 3 bytes padding, __c_ispeed, __c_ospeed
export const NCCS = 32;
export const TERMIOS_SIZE = 60;

// ___syscall_ioctl: Emscripten's own ioctl, which libc calls directly for
// isatty () and stdio's TIOCGWINSZ probe. ARG: the struct's bytes
export function syscallIoctl(fd: number, op: number, arg: Uint8Array | null): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		const dv = arg ? new DataView(arg.buffer, arg.byteOffset, arg.byteLength) : null;
		switch (op) {
			case TCGETA:
				if (!stream.tty) return -E.ENOTTY;
				return 0;
			case TCGETS: {
				if (!stream.tty) return -E.ENOTTY;
				if (stream.tty.ops.ioctl_tcgets) {
					const termios = stream.tty.ops.ioctl_tcgets(stream);
					dv!.setInt32(0, termios.c_iflag || 0, true);
					dv!.setInt32(4, termios.c_oflag || 0, true);
					dv!.setInt32(8, termios.c_cflag || 0, true);
					dv!.setInt32(12, termios.c_lflag || 0, true);
					for (let i = 0; i < NCCS; i++) arg![i + 17] = termios.c_cc[i] || 0;
					return 0;
				}
				return 0;
			}
			case TCSETA:
			case TCSETAW:
			case TCSETAF:
				if (!stream.tty) return -E.ENOTTY;
				return 0;
			case TCSETS:
			case TCSETSW:
			case TCSETSF: {
				if (!stream.tty) return -E.ENOTTY;
				if (stream.tty.ops.ioctl_tcsets) {
					const c_cc = [];
					for (let i = 0; i < NCCS; i++) c_cc.push(dv!.getInt8(i + 17));
					return stream.tty.ops.ioctl_tcsets(stream.tty, op, {
						c_iflag: dv!.getInt32(0, true), c_oflag: dv!.getInt32(4, true), c_cflag: dv!.getInt32(8, true),
						c_lflag: dv!.getInt32(12, true), c_cc,
					});
				}
				return 0;
			}
			case TIOCGPGRP:
				if (!stream.tty) return -E.ENOTTY;
				dv!.setInt32(0, 0, true);
				return 0;
			case TIOCSPGRP:
				if (!stream.tty) return -E.ENOTTY;
				return -E.EINVAL;
			case FIONBIO:
			case FIONREAD:
				return FS.ioctl(stream, op, arg);
			case TIOCGWINSZ: {
				if (!stream.tty) return -E.ENOTTY;
				if (stream.tty.ops.ioctl_tiocgwinsz) {
					const winsize = stream.tty.ops.ioctl_tiocgwinsz(stream.tty);
					if (dv) {
						dv.setInt16(0, winsize[0], true);
						dv.setInt16(2, winsize[1], true);
					}
				}
				return 0;
			}
			case TIOCSWINSZ:
				if (!stream.tty) return -E.ENOTTY;
				return 0;
			case TCFLSH:
				if (!stream.tty) return -E.ENOTTY;
				return 0;
			default:
				return -E.EINVAL;
		}
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallLinkat(olddirfd: number, oldpath: string, newdirfd: number, newpath: string, flags: number): number {
	try {
		oldpath = SYSCALLS.calculateAt(olddirfd, oldpath);
		newpath = SYSCALLS.calculateAt(newdirfd, newpath);
		FS.link(oldpath, newpath, flags);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallLstat64(path: string, out: { st: Stat | null }): number {
	try {
		out.st = SYSCALLS.writeStat(FS.lstat(path));
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallMkdirat(dirfd: number, path: string, mode: number): number {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		mode &= ~SYSCALLS.currentUmask;
		FS.mkdir(path, mode);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallMknodat(dirfd: number, path: string, mode: number, dev: number): number {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		mode &= ~SYSCALLS.currentUmask;
		switch (mode & S_IFMT) {
			case S_IFREG:
			case S_IFCHR:
			case S_IFBLK:
			case S_IFIFO:
			case S_IFSOCK:
				break;
			default:
				return -E.EINVAL;
		}
		FS.mknod(path, mode, dev);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallNewfstatat(dirfd: number, path: string, out: { st: Stat | null }, flags: number): number {
	try {
		const nofollow = flags & AT_SYMLINK_NOFOLLOW;
		const allowEmpty = (flags & AT_EMPTY_PATH) !== 0;
		path = SYSCALLS.calculateAt(dirfd, path, allowEmpty);
		out.st = SYSCALLS.writeStat(nofollow ? FS.lstat(path) : FS.stat(path));
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

// ___syscall_openat: MODE is the vararg (musl passes it always for
// O_CREAT and O_TMPFILE, else 0: varargs nonzero, mode 0 read)
export function syscallOpenat(dirfd: number, path: string, flags: number, mode: number): number {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		if (flags & O_CREAT) mode &= ~SYSCALLS.currentUmask;
		return FS.open(path, flags, mode).fd;
	} catch (e) {
		return -errnoOf(e);
	}
}

// pollOne (): the revents of FD for EVENTS
export const POLLIN = 1, POLLPRI = 2, POLLOUT = 4, POLLERR = 8, POLLHUP = 16, POLLNVAL = 32;
export function pollOne(fd: number, events: number): number {
	const stream = FS.getStream(fd);
	if (!stream) return POLLNVAL;
	const flags = stream.stream_ops?.poll?.(stream) ?? (POLLIN | POLLOUT);
	return flags & (events | POLLERR | POLLHUP | POLLNVAL);
}

export function syscallReadlinkat(dirfd: number, path: string, bufsize: number): { value: number; bytes: Uint8Array } {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		if (bufsize <= 0) return { value: -E.EINVAL, bytes: new Uint8Array(0) };
		const ret = FS.readlink(path);
		const all = new TextEncoder().encode(ret);
		const len = Math.min(bufsize, all.length);
		return { value: len, bytes: all.subarray(0, len) };
	} catch (e) {
		return { value: -errnoOf(e), bytes: new Uint8Array(0) };
	}
}

export function syscallRenameat(olddirfd: number, oldpath: string, newdirfd: number, newpath: string): number {
	try {
		oldpath = SYSCALLS.calculateAt(olddirfd, oldpath);
		newpath = SYSCALLS.calculateAt(newdirfd, newpath);
		FS.rename(oldpath, newpath);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallRmdir(path: string): number {
	try {
		FS.rmdir(path);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallStat64(path: string, out: { st: Stat | null }): number {
	try {
		out.st = SYSCALLS.writeStat(FS.stat(path));
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallSymlinkat(target: string, dirfd: number, linkpath: string): number {
	try {
		linkpath = SYSCALLS.calculateAt(dirfd, linkpath);
		FS.symlink(target, linkpath);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export function syscallUmask(mask: number): number {
	const old = SYSCALLS.currentUmask;
	SYSCALLS.currentUmask = mask;
	return old;
}

export function syscallUnlinkat(dirfd: number, path: string, flags: number): number {
	try {
		path = SYSCALLS.calculateAt(dirfd, path);
		if (!flags) FS.unlink(path);
		else if (flags === AT_REMOVEDIR) FS.rmdir(path);
		else return -E.EINVAL;
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

export const UTIME_NOW = 1073741823, UTIME_OMIT = 1073741822;

export function syscallUtimensat(dirfd: number, path: string, times: [Timespec, Timespec] | null, flags: number): number {
	try {
		const nofollow = flags & AT_SYMLINK_NOFOLLOW;
		path = SYSCALLS.calculateAt(dirfd, path, true);
		const now = Date.now();
		let atime, mtime;
		if (!times) {
			atime = now;
			mtime = now;
		} else {
			const readTimespec = (t: Timespec) => {
				if (t.nsec == UTIME_NOW) return now;
				if (t.nsec == UTIME_OMIT) return null;
				return (t.sec * 1e3) + Math.floor(t.nsec / (1e3 * 1e3));
			};
			atime = readTimespec(times[0]);
			mtime = readTimespec(times[1]);
		}
		if ((mtime ?? atime) !== null) FS.utime(path, atime, mtime, nofollow);
		return 0;
	} catch (e) {
		return -errnoOf(e);
	}
}

// ---- WASI fd calls: 0 or an errno ----

export function fdClose(fd: number): number {
	try {
		FS.close(SYSCALLS.getStreamFromFD(fd));
		return 0;
	} catch (e: any) {
		return errnoOf(e);
	}
}

export const WASI_FILETYPE_CHARACTER_DEVICE = 2, WASI_FILETYPE_DIRECTORY = 3, WASI_FILETYPE_REGULAR_FILE = 4,
	WASI_FILETYPE_SYMBOLIC_LINK = 7;

export function fdFdstatGet(fd: number, out: { type: number }): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		out.type = stream.tty ? WASI_FILETYPE_CHARACTER_DEVICE : FS.isDir(stream.mode) ? WASI_FILETYPE_DIRECTORY :
			FS.isLink(stream.mode) ? WASI_FILETYPE_SYMBOLIC_LINK : WASI_FILETYPE_REGULAR_FILE;
		return 0;
	} catch (e: any) {
		return errnoOf(e);
	}
}

// doReadv () with one iovec per entry of IOV
function doReadv(stream: any, iov: Uint8Array[], offset?: number): number {
	let ret = 0;
	for (const buf of iov) {
		let curr;
		try {
			curr = FS.read(stream, buf, 0, buf.length, offset);
		} catch (e: any) {
			if (ret > 0 && e instanceof FS.ErrnoError && (e.errno == E.EAGAIN)) break;
			throw e;
		}
		if (curr < 0) return -1;
		ret += curr;
		if (curr < buf.length) break;
		if (typeof offset !== 'undefined') offset += curr;
	}
	return ret;
}

export function fdRead(fd: number, iov: Uint8Array[], num: { n: number }): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		num.n = doReadv(stream, iov);
		return 0;
	} catch (e: any) {
		return errnoOf(e);
	}
}

export function fdSeek(fd: number, offset: number, whence: number, out: { pos: number }): number {
	try {
		if (isNaN(offset)) return E.EFBIG;
		const stream = SYSCALLS.getStreamFromFD(fd);
		FS.llseek(stream, offset, whence);
		out.pos = stream.position;
		if (stream.getdents && !offset && whence === SEEK_SET) stream.getdents = null;
		return 0;
	} catch (e: any) {
		return errnoOf(e);
	}
}

// doWritev (): the iovecs gathered into one FS.write
function doWritev(stream: any, iov: Uint8Array[], offset?: number): number {
	if (iov.length == 1) return FS.write(stream, iov[0], 0, iov[0].length, offset);
	let total = 0;
	for (const b of iov) total += b.length;
	const view = new Uint8Array(total);
	let voff = 0;
	for (const b of iov) {
		view.set(b, voff);
		voff += b.length;
	}
	return FS.write(stream, view, 0, total, offset);
}

export function fdWrite(fd: number, iov: Uint8Array[], num: { n: number }): number {
	try {
		const stream = SYSCALLS.getStreamFromFD(fd);
		num.n = doWritev(stream, iov);
		return 0;
	} catch (e: any) {
		return errnoOf(e);
	}
}

// pread/pwrite (fd_pread and fd_pwrite are not imported by busybox.wasm:
// musl's pread is __syscall_pread64, absent too, so they are ENOSYS there)
