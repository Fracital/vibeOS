// The operations the xdg-utils 1.2.1 scripts (xdg-open, xdg-mime) take from
// /bin/sh and the commands they run. The guest provides them from the vibeOS
// kernel (xdg-utils.command.ts); xdg-utils.test.mjs provides them from the
// host so the port runs against the same tree as the upstream script.
export interface XdgStat {
	kind: 'file' | 'directory' | 'symlink' | 'other';
	mode: number;
	uid: number;
	gid: number;
	size: number;
	ino: number;
	nlink: number;
	// seconds since the epoch and the nanoseconds within; null when the
	// backend has none
	mtime: number | null;
	atime: number | null;
	ctime: number | null;
	mtimeNsec: number;
	atimeNsec: number;
	ctimeNsec: number;
	target?: string;
}

export interface RunOptions {
	// 'inherit' writes the child's bytes to our own stream, 'null' drops
	// them (the scripts' >/dev/null), 'capture' returns them ($(...)),
	// 'stderr' and 'stdout' are 1>&2 and 2>&1
	stdout?: 'inherit' | 'null' | 'capture' | 'stderr';
	stderr?: 'inherit' | 'null' | 'capture' | 'stdout';
	env?: Record<string, string>;
}

export interface RunResult {
	status: number;
	stdout: Uint8Array;
	stderr: Uint8Array;
}

// A relative path names a file under cwd.
export interface XdgSys {
	// the script's $0, the path it was started as (/usr/bin/xdg-open)
	argv0: string;
	cwd: string;
	// the process environment; the scripts' exported assignments write to it
	env: Record<string, string>;
	out(text: string | Uint8Array): Promise<void>;
	err(text: string | Uint8Array): Promise<void>;
	// stat follows symbolic links, lstat does not; null for ENOENT or ENOTDIR
	stat(path: string): Promise<XdgStat | null>;
	lstat(path: string): Promise<XdgStat | null>;
	// test -r, -w, -x for the calling user
	access(path: string, mode: 'r' | 'w' | 'x'): Promise<boolean>;
	readFile(path: string): Promise<Uint8Array>;
	writeFile(path: string, bytes: Uint8Array, mode?: number): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	unlink(path: string): Promise<void>;
	// mkdir -p; new directories get 0777 less the umask
	mkdirp(path: string): Promise<void>;
	chmod(path: string, mode: number): Promise<void>;
	// names in a directory without . and .., unsorted; null when unreadable
	readdir(path: string): Promise<string[] | null>;
	readlink(path: string): Promise<string | null>;
	// command -v NAME for a name that is not a shell builtin: the path of
	// the first executable on PATH, or null
	which(name: string): Promise<string | null>;
	// runs ARGV with PATH lookup; status 127 and no output when not found
	run(argv: string[], options?: RunOptions): Promise<RunResult>;
	// system data the guest keeps outside the vibeOS file system (the
	// shared-mime-info database of the session's root file system); null
	// when the file is absent or no session provides it
	systemData(path: string): Promise<Uint8Array | null>;
	// the caller's uid and gid (id -u, id -g)
	uid: number;
	gid: number;
	// names from the guest's /etc/passwd and /etc/group, null when absent
	userName(uid: number): Promise<string | null>;
	groupName(gid: number): Promise<string | null>;
}

// the exit of a script: exit_success and the exit_failure_* functions throw
// it so every caller up the stack ends at once, as exit does in sh
export class ScriptExit {
	readonly status: number;
	constructor(status: number) { this.status = status; }
}
