// The operating system boundary for the GNU findutils 4.10.0 ports (find,
// xargs). The C programs call libc directly; these ports call a System, so
// the same translated code runs on the vibeOS guest (findutils.command.ts)
// and on a host Node filesystem for the byte comparisons against GNU
// (system-node.mjs in the tests).
//
// Every string crossing this boundary is a byte string: one UTF-16 code
// unit per byte, 0 to 255, like a C char array. The adapters convert to and
// from UTF-8 at the edge. That keeps file names that are not valid UTF-8,
// byte-oriented globbing and %-escapes in the C locale identical to GNU.

export type Bytes = string;

export interface Timespec { sec: number; nsec: number }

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
	atime: Timespec;
	mtime: Timespec;
	ctime: Timespec;
	// null when the filesystem has no birth time (statx without STATX_BTIME).
	birthtime: Timespec | null;
}

// d_type of a directory entry as S_IFMT bits, 0 when unknown (DT_UNKNOWN).
export interface DirEntry { name: Bytes; type: number; ino: number }

export interface Output {
	write(data: Bytes): Promise<void>;
}
export interface Input {
	// Returns '' at end of file.
	read(size: number): Promise<Bytes>;
	close(): Promise<void>;
}
export interface OutputFile extends Output {
	close(): Promise<void>;
	// Identity of the opened file, for sharefile's same-file check.
	dev: number;
	ino: number;
}

export interface Tm {
	sec: number; min: number; hour: number;
	mday: number; mon: number; year: number; // year - 1900, as struct tm
	wday: number; yday: number; isdst: number;
	gmtoff: number; zone: Bytes;
}

export interface SpawnOptions {
	cwd: Bytes;
	env: Record<Bytes, Bytes>;
	// 'inherit' keeps the caller's stdin, 'null' reads /dev/null (xargs
	// without -o), 'tty' opens /dev/tty (xargs -o), 'closed' leaves fd 0
	// closed (find -ok: its open_safer of /dev/null cannot take fd 0).
	stdin: 'inherit' | 'null' | 'tty' | 'closed';
}
// Exactly one of status, signal or errno. errno is an exec failure
// (ENOENT, EACCES, E2BIG...) reported before the program ran.
export interface SpawnResult { status?: number; signal?: number; errno?: string }
export interface Child { pid: number; wait: Promise<SpawnResult> }

export interface System {
	cwd: Bytes;
	env: Record<Bytes, Bytes>;
	pid: number;
	stdout: Output;
	stderr: Output;
	stdin: Input;
	isatty(fd: number): Promise<boolean>;
	lstat(path: Bytes): Promise<Stat>;
	stat(path: Bytes): Promise<Stat>;
	readdir(path: Bytes): Promise<DirEntry[]>;
	readlink(path: Bytes): Promise<Bytes>;
	unlink(path: Bytes): Promise<void>;
	rmdir(path: Bytes): Promise<void>;
	// mode is a mask of R_OK (4), W_OK (2), X_OK (1), or F_OK (0).
	access(path: Bytes, mode: number): Promise<void>;
	openRead(path: Bytes): Promise<Input>;
	// O_WRONLY|O_CREAT|O_TRUNC, mode 0666 & ~umask.
	openWrite(path: Bytes): Promise<OutputFile>;
	spawn(argv: Bytes[], options: SpawnOptions): Promise<Child>;
	now(): Timespec;
	localtime(sec: number): Tm;
	getpwuid(uid: number): Promise<Bytes | null>;
	getgrgid(gid: number): Promise<Bytes | null>;
	getpwnam(name: Bytes): Promise<{ uid: number; gid: number } | null>;
	getgrnam(name: Bytes): Promise<{ gid: number } | null>;
	// Type name of the file system holding path ("ext4", "tmpfs"...).
	fstype(path: Bytes, st: Stat): Promise<Bytes>;
	// Every file system type currently mounted, for -fstype's warning.
	mountedTypes(): Promise<Bytes[]>;
	umask(): number;
	// sysconf(_SC_ARG_MAX).
	argMax: number;
	// Registers a handler for SIGUSR1/SIGUSR2 (xargs -P); returns an unregister.
	onSignal(callback: (signal: string) => void): () => void;
	aborted(): boolean;
}

export class SysError extends Error {
	code: string;
	constructor(code: string, message?: string) {
		super(message ?? code);
		this.code = code;
	}
}

export const errnoOf = (e: unknown): string => {
	const code = (e as { code?: unknown })?.code;
	return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : 'EIO';
};

// <sys/stat.h>
export const S_IFMT = 0o170000;
export const S_IFSOCK = 0o140000;
export const S_IFLNK = 0o120000;
export const S_IFREG = 0o100000;
export const S_IFBLK = 0o060000;
export const S_IFDIR = 0o040000;
export const S_IFCHR = 0o020000;
export const S_IFIFO = 0o010000;
export const S_ISUID = 0o4000;
export const S_ISGID = 0o2000;
export const S_ISVTX = 0o1000;
export const S_ISDIR = (m: number) => (m & S_IFMT) === S_IFDIR;
export const S_ISREG = (m: number) => (m & S_IFMT) === S_IFREG;
export const S_ISLNK = (m: number) => (m & S_IFMT) === S_IFLNK;
export const S_ISCHR = (m: number) => (m & S_IFMT) === S_IFCHR;
export const S_ISBLK = (m: number) => (m & S_IFMT) === S_IFBLK;
export const S_ISFIFO = (m: number) => (m & S_IFMT) === S_IFIFO;
export const S_ISSOCK = (m: number) => (m & S_IFMT) === S_IFSOCK;
export const R_OK = 4, W_OK = 2, X_OK = 1, F_OK = 0;
