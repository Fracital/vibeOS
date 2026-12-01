// What fastfetch.wasm gets from the vibeOS session through its libc, as one
// interface per invocation. The CLI adapter (port.ts) implements it with the
// session kernel's own answers for the invoking process; tests replay traced
// answers. All paths and contents are byte strings (one char per byte).
// Every member mirrors one libc call; none invents a fact.

export interface GuestStat {
	mode: number; // st_mode with the S_IFMT bits
	size: number;
	ino: number;
	dev: number;
	nlink: number;
	uid: number;
	gid: number;
	mtimeMs: number; // st_mtim in milliseconds
	ctimeMs: number;
	atimeMs: number;
	blocks: number;
	rdev: number;
}
export interface GuestStatvfs { bsize: number; frsize: number; blocks: number; bfree: number; bavail: number; files: number; ffree: number; fsid: number; flags: number; namelen: number }
export interface GuestUname { sysname: string; nodename: string; release: string; version: string; machine: string }
export interface GuestDirent { name: string; type: number } // d_type: DT_DIR 4, DT_REG 8, DT_LNK 10, DT_UNKNOWN 0
export interface GuestCapture { status: number; stdout: string; stderr: string } // raw wait status
export interface GuestWinsize { rows: number; cols: number; xpixel: number; ypixel: number }

export interface Guest {
	readonly argv0: string;
	readonly env: Readonly<Record<string, string>>;
	readonly pid: number;
	// getppid (): the session kernel's parent of the invoking process
	readonly ppid: number;
	// get_nprocs_conf () and get_nprocs (): Emscripten answers both with
	// emscripten_num_logical_cores (), navigator.hardwareConcurrency
	nprocs(): number;
	// socket (AF_NETLINK, ...): whether the session kernel serves the netlink
	// family (musl's getifaddrs () and if_nameindex () fail without it)
	netlinkSocket(): boolean;
	// a TCP request of src/common/networking: connect () to HOST:PORT, send
	// REQUEST, then the bytes recv () returns until EOF; null when connect ()
	// fails
	tcpExchange(host: string, port: number, request: string): Promise<string | null>;
	readonly uid: number;
	readonly pageSize: number;
	// getcwd ()
	cwd(): string;
	uname(): Promise<GuestUname | null>;
	isatty(fd: number): boolean;
	// TIOCGWINSZ on FD, null when it is no terminal
	winsize(fd: number): Promise<GuestWinsize | null>;

	// open + read to EOF; null when open fails (the errno in lastErrno)
	readFile(path: string): Promise<string | null>;
	stat(path: string): Promise<GuestStat | null>;
	lstat(path: string): Promise<GuestStat | null>;
	readlink(path: string): Promise<string | null>;
	// readdir order, without "." and ".."; null when opendir fails
	readDir(path: string): Promise<GuestDirent[] | null>;
	statvfs(path: string): Promise<GuestStatvfs | null>;
	access(path: string, mode: number): Promise<boolean>;
	writeFile(path: string, data: string): Promise<boolean>;
	mkdir(path: string, mode: number): Promise<boolean>;
	unlink(path: string): Promise<boolean>;
	// errno of the last failed call above (ENOENT 44 in Emscripten numbering is not used: Linux names)
	lastErrno(): string;

	// posix_spawnp with the selected streams on one pipe (the others on
	// /dev/null) and stdin inherited, read to EOF, then waitpid. 'ENOENT' when
	// posix_spawnp fails with it, 'spawn' for any other spawn failure,
	// 'timeout' when no byte arrived within TIMEOUTMS (the child is then
	// killed with SIGTERM and reaped).
	spawnCapture(argv: readonly string[], options: { capture: 'stdout' | 'stderr' | 'both'; env: Readonly<Record<string, string>>; timeoutMs: number }): Promise<{ output: string; status: number } | 'ENOENT' | 'spawn' | 'timeout'>;

	// read (0, ...) to EOF
	readStdin(): Promise<string>;
	// open ("/dev/tty") and the raw mode of ffGetTerminalResponse: null when
	// it succeeded, otherwise the step that failed (restored at exit)
	openTerminal(): Promise<null | 'open' | 'tcgetattr' | 'tcsetattr'>;
	// bytes from /dev/tty within TIMEOUTMS (poll), null on timeout, '' at EOF
	readTerminal(timeoutMs: number): Promise<string | null>;
	writeTerminal(data: string): Promise<void>;

	// clock_gettime (CLOCK_REALTIME) as the Emscripten import returns it: Date.now () in ms
	realtimeMs(): number;
	// CLOCK_MONOTONIC / performance.now () in ms
	monotonicMs(): number;
	// libc local time zone: minutes east of UTC at EPOCHMS, and the abbreviation tm_zone
	localOffsetMinutes(epochMs: number): number;
	tzName(epochMs: number): string;
	sleep(ms: number): Promise<void>;

	// libxfconf-0 xfconf_channel_get_property: null when unset
	xfconf(channel: string, property: string): Promise<{ type: 'string' | 'int' | 'uint' | 'bool'; value: string | number | boolean } | null>;
	xfconfProperties(channel: string, prefix: string): Promise<[string, { type: 'string' | 'int' | 'uint' | 'bool'; value: string | number | boolean }][] | null>;
}
