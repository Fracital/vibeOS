import { envInvocation, type GuestExec } from './guestExec';
// One process world for vibeOS and its native session (full build only,
// docs/UNIFIED_KERNEL.md). The native session (src/dom/nativeSession.ts,
// wasm/xfce/vibeos-session-wasm) runs upstream XFCE programs as wasm
// processes of its own process kernel (proc-kernel.mjs); the vibeOS kernel
// (src/dom/kernel.ts) runs dsh, node and every vibeOS command as Dusk
// processes. This module joins the two:
//
//  - window.vibeosNativeHost, which the session page looks for in its
//    parent: the session serves /home/user and /tmp from the vibeOS kernel's
//    file system (src/dom/nativeFs.ts), takes its pids from the vibeOS
//    kernel's counter, and lists the vibeOS kernel's commands in its PATH as
//    host programs;
//  - host processes: a native program that starts a vibeOS command (VTE
//    starting the user's shell, Thunar starting xfce-open, g_spawn () of sh)
//    gets a process of the native kernel that is a Dusk process here, with
//    the same pid. Its terminal, pipes and files are carried both ways, and
//    signals sent to it in the native kernel reach the Dusk process;
//  - native commands in dsh: each program of the session is a command of the
//    vibeOS kernel (a streaming host binary under its name and /bin/NAME)
//    that starts it in the session with the shell's working directory,
//    arguments and environment, with the pid of its Dusk record, its output
//    on the command's stdout and stderr, and its exit status back; job
//    control signals reach the native process;
//  - ps, pgrep and kill see the session's processes (src/dom/processTools.ts).
import type { ProcessManager } from '@nightnetwork/dusk';
import { getKernel, KERNEL_ENV, KERNEL_HOME, KERNEL_SHELL, runtimeManager, type ProcessRuntime, type VibeKernel } from './kernel';
import { createKernelFs, createNativeFs, kernelFsWanted, NATIVE_HOME, NATIVE_TMP, type NativeFsServer, type NativeSkel } from './nativeFs';
import { SIGNALS } from './jobControl';
import { setForeignProcessSource, type ForeignProcess } from './processTools';
import { nativeSessionBase, runningNativeSession, startNativeSession, type VibeosSessionApi } from './nativeSession';
import { assetUrl } from './types';

// request codes of vibeos-proc.h (proc-kernel.mjs K)
const K = { READ: 1, WRITE: 2, IOCTL: 3, FS: 18 } as const;
// kernel-tty.mjs
const KIND_PTS = 2;
const TCGETS = 0x5401;
const TCSETS = 0x5402;
const TIOCGWINSZ = 0x5413;
// WASI errno values
const EINTR = 27;
// $VKFILES operations (nativeFs.ts)
const FS_READ = 13;
const FS_WRITE = 14;
const SIGWINCH = 28;
const SIGKILL = 9;

// the programs of the session that are not commands: services the session
// starts itself, and its BusyBox
const notCommands = new Set(['busybox', 'xfconfd', 'xfce4-notifyd']);
// shell variables and session settings a native program must not inherit
// from dsh: the session sets its own
const privateEnv =
	/^(PATH|HOME|PWD|OLDPWD|SHLVL|SHELL|HISTFILE|HISTSIZE|DSH_PROMPT|PS1|PS2|IFS|DBUS_.*|XDG_.*|FONTCONFIG_.*|GTK_.*|GDK_.*|VIBEOS_.*|LD_.*)$/;

interface NativeFd {
	fd: number;
	id?: number;
	kind?: number;
	kh?: number;
	path?: string;
	flags: number;
}
interface NativeInit {
	pid: number;
	ppid: number;
	argv: string[];
	env: Record<string, string>;
	cwd: string;
	fds: NativeFd[];
}
interface NativeProc {
	pid: number;
	ppid: number;
	name: string;
	exited: boolean;
	host?: boolean;
	hostPath?: string;
}
interface NativeReply {
	value: number;
	bytes: Uint8Array | null;
}
interface NativeKernel {
	hostCall(
		proc: NativeProc,
		msg: { op: number; a?: number; b?: number; c?: number; bytes?: Uint8Array | null }
	): Promise<NativeReply>;
	hostExit(proc: NativeProc, code: number, signal?: number): void;
	output(proc: NativeProc, fd: number, text: string): void;
}
interface DuskHandle {
	pid: number;
	exit: Promise<number>;
	stdin: { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> };
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	master?: {
		masterWrite(bytes: Uint8Array): void;
		onMasterData(cb: (bytes: Uint8Array) => void): void;
		resize(cols: number, rows: number): void;
	};
	kill(): void;
}
interface DuskRecord {
	pid: number;
	ppid: number;
	execPath: string;
}
interface Bridge {
	proc: NativeProc;
	duskPid: number;
	pty: number;
	master: DuskHandle['master'] | null;
	duskEnded: boolean;
	nativeEnded: boolean;
}

interface NativeAppTree {
	dirs: Array<[string,number]>;
	files: Array<{path:string;mode:number;bytes:Uint8Array}>;
	links: Array<[string,string]>;
}

export interface VibeosNativeHost {
	attachSession(options: { log: (line: string) => void; skel: NativeSkel; home: string }): Promise<NativeFsServer>;
	commands(): string[];
	commandRuntimes(): Record<string, ProcessRuntime>;
	appTree(): Promise<NativeAppTree | undefined>;
	kernelHost: {
		spawn(proc: NativeProc, init: NativeInit): void;
		signal(proc: NativeProc, signal: number): void;
		reaped(proc: NativeProc): void;
	};
	allocPid(): number;
	kernelStarted(kernel: NativeKernel): void;
	// the vibeOS kernel's processes, for the session's /proc (kernel-proc.mjs)
	processes(): Array<{ pid: number; ppid: number; pgid: number; argv: string[]; execPath: string; startTime: number; runtime: ProcessRuntime }>;
	// a signal to one of those processes (kill () in the session of a pid
	// that /proc lists, xfce4-taskmanager's End and Kill); false if none
	signal(pid: number, signal: number): boolean;
}

const encoder = /* @__PURE__ */ new TextEncoder();
const signalName = (signal: number): string | undefined =>
	Object.keys(SIGNALS).find((name) => SIGNALS[name] === signal);
const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(prefix + '/');
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let vibe: VibeKernel | null = null;
let nativeKernel: NativeKernel | null = null;
let files: NativeFsServer | null = null;
let log: (line: string) => void = (line) => console.info(line);
const bridges = new Map<NativeProc, Bridge>();
// the native programs that are commands of the vibeOS kernel
const nativeCommands = new Set<string>();
// native processes started from the vibeOS kernel, by pid: their end
const running = new Map<number, (code: number) => void>();

const counterOf = (kernel: VibeKernel): { nextPid: number } => kernel.manager as unknown as { nextPid: number };

// a Dusk spawn that gives the new process PID, a pid this counter handed to
// the native kernel: Dusk numbers a process synchronously, before its spawn
// () first awaits, so the counter is set around that call alone
const spawnWithPid = (kernel: VibeKernel, pid: number, spawn: () => Promise<DuskHandle>): Promise<DuskHandle> => {
	const counter = counterOf(kernel);
	const saved = counter.nextPid;
	if (pid <= 0 || pid >= saved || kernel.manager.getProcessRecord(pid)) return spawn();
	counter.nextPid = pid;
	try {
		return spawn();
	} finally {
		counter.nextPid = Math.max(saved, counter.nextPid);
	}
};

// ---- host processes: native processes that are Dusk processes ----

const hostCall = (proc: NativeProc, msg: Parameters<NativeKernel['hostCall']>[1]): Promise<NativeReply> => {
	if (!nativeKernel) return Promise.resolve({ value: -8, bytes: null });
	return nativeKernel.hostCall(proc, msg);
};
const fsPayload = (data: Uint8Array | null): Uint8Array => {
	const out = new Uint8Array(4 + (data ? data.length : 0));
	if (data) out.set(data, 4);
	return out;
};

// a sink for a native descriptor: its endpoint, its open file, or the
// kernel's output routing (the parent's capture, the page or the log)
const sinkFor = (proc: NativeProc, fd: number, entry: NativeFd | undefined): ((bytes: Uint8Array | null) => Promise<void>) => {
	if (entry?.id != null) {
		const id = entry.id;
		return async (bytes) => {
			if (bytes?.length) await hostCall(proc, { op: K.WRITE, a: id, b: 0, c: 0, bytes });
		};
	}
	if (entry?.kh != null) {
		const kh = entry.kh;
		return async (bytes) => {
			if (bytes?.length) await hostCall(proc, { op: K.FS, a: FS_WRITE, b: kh, c: 0, bytes: fsPayload(bytes) });
		};
	}
	if (entry?.path != null) return async () => undefined;
	let pending = '';
	const text = new TextDecoder();
	return async (bytes) => {
		pending += bytes ? text.decode(bytes, { stream: true }) : text.decode();
		const lines = pending.split('\n');
		pending = bytes ? (lines.pop() ?? '') : '';
		if (!bytes && lines[lines.length - 1] === '') lines.pop();
		for (const line of lines) nativeKernel?.output(proc, fd, line);
	};
};
const pumpStream = async (stream: ReadableStream<Uint8Array>, sink: (bytes: Uint8Array | null) => Promise<void>): Promise<void> => {
	const reader = stream.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value?.length) await sink(value);
		}
	} finally {
		await sink(null);
	}
};

// the native terminal becomes a raw byte channel: the Dusk pty behind it
// has the line discipline (echo, ^C, ^Z, line editing) the shell expects
const makeRaw = async (proc: NativeProc, id: number): Promise<void> => {
	const current = await hostCall(proc, { op: K.IOCTL, a: id, b: TCGETS, c: 0 });
	if (current.value < 0 || !current.bytes) return;
	const termios = current.bytes.slice();
	const view = new DataView(termios.buffer);
	const clear = (offset: number, bits: number): void => view.setUint32(offset, view.getUint32(offset, true) & ~bits, true);
	// iflag: IGNBRK BRKINT PARMRK ISTRIP INLCR IGNCR ICRNL IXON; oflag: OPOST;
	// lflag: ISIG ICANON ECHO ECHONL IEXTEN
	clear(0, 0o1 | 0o2 | 0o10 | 0o40 | 0o100 | 0o200 | 0o400 | 0o2000);
	clear(4, 0o1);
	clear(12, 0o1 | 0o2 | 0o10 | 0o100 | 0o100000);
	// VMIN 1, VTIME 0
	termios[17 + 6] = 1;
	termios[17 + 5] = 0;
	await hostCall(proc, { op: K.IOCTL, a: id, b: TCSETS, c: 0, bytes: termios });
};
const winsize = async (proc: NativeProc, id: number): Promise<{ cols: number; rows: number }> => {
	const reply = await hostCall(proc, { op: K.IOCTL, a: id, b: TIOCGWINSZ, c: 0 });
	if (reply.value < 0 || !reply.bytes || reply.bytes.length < 4) return { cols: 80, rows: 24 };
	const view = new DataView(reply.bytes.buffer, reply.bytes.byteOffset, reply.bytes.byteLength);
	const rows = view.getUint16(0, true);
	const cols = view.getUint16(2, true);
	return { cols: cols || 80, rows: rows || 24 };
};

const startBridge = async (proc: NativeProc, init: NativeInit): Promise<void> => {
	const kernel = vibe ?? (await getKernel());
	const manager = kernel.manager;
	const name = (proc.hostPath ?? proc.name).split('/').pop() || proc.name;
	let command = '/bin/' + name;
	let args = init.argv.slice(1);
	let cwd = init.cwd || KERNEL_HOME;
	try {
		if (!(await kernel.fs.stat(cwd)).isDirectory) cwd = KERNEL_HOME;
	} catch {
		cwd = KERNEL_HOME;
	}
	let env: Record<string, string> = {
		...KERNEL_ENV,
		...init.env,
		HOME: KERNEL_HOME,
		SHELL: KERNEL_SHELL,
		PWD: cwd,
	};
	// execve of a script supplies the interpreter as argv[0] and the
	// original file path in hostPath. Resolve env before reserving the
	// Dusk PID, so the node runtime uses the same kernel process record.
	if (init.argv[0] === '/usr/bin/env' || name === 'env') {
		const result = await envInvocation(kernel.fs,manager,args,cwd,env);
		if ('command' in result) {
			const resolved: GuestExec=result;
			command=resolved.command;args=resolved.args;env=resolved.env;
		} else command='/usr/bin/env';
	} else if (init.argv[0] === '/bin/node' && name !== 'node') {
		command='/bin/node';
	}
	const fdOf = (fd: number): NativeFd | undefined => init.fds.find((entry) => entry.fd === fd);
	const terminal = [0, 1, 2].map(fdOf).find((entry) => entry?.kind === KIND_PTS && entry.id != null);
	const bridge: Bridge = { proc, duskPid: 0, pty: terminal?.id ?? 0, master: null, duskEnded: false, nativeEnded: false };
	bridges.set(proc, bridge);
	const end = (code: number): void => {
		bridge.duskEnded = true;
		bridges.delete(proc);
		if (!bridge.nativeEnded) nativeKernel?.hostExit(proc, code & 0xff);
	};

	if (terminal?.id != null) {
		const id = terminal.id;
		const size = await winsize(proc, id);
		await makeRaw(proc, id);
		const child = await spawnWithPid(kernel, proc.pid, () =>
			manager.spawn(command, args, { cwd, env, pty: size, _parentPid: proc.ppid } as never) as unknown as Promise<DuskHandle>
		);
		bridge.duskPid = child.pid;
		if (child.pid !== proc.pid) log('native-host: ' + name + ' is pid ' + proc.pid + ' in the session and ' + child.pid + ' in the vibeOS kernel');
		if (['dsh', 'sh', 'jsh'].includes(name)) kernel.jobs.markInteractive(child.pid);
		const master = child.master!;
		bridge.master = master;
		if (bridge.nativeEnded) child.kill();
		// the shell's output to the terminal, in order
		let writes: Promise<unknown> = Promise.resolve();
		let hungUp = false;
		master.onMasterData((bytes) => {
			// after a hangup nothing reads the terminal any more
			if (hungUp) return;
			const copy = bytes.slice();
			writes = writes.then(() => hostCall(proc, { op: K.WRITE, a: id, b: 0, c: 0, bytes: copy })).catch(() => undefined);
		});
		// what the terminal types, to the shell
		void (async () => {
			for (;;) {
				const reply = await hostCall(proc, { op: K.READ, a: id, b: 65536, c: 0 });
				if (reply.value > 0 && reply.bytes) {
					master.masterWrite(reply.bytes.slice(0, reply.value));
					continue;
				}
				if (reply.value === -EINTR) continue;
				break;
			}
			// the terminal went away: the shell gets SIGHUP
			hungUp = true;
			if (!bridge.duskEnded) {
				try {
					kernel.jobs.deliver(child.pid, 'SIGHUP');
				} catch {
					// it ended meanwhile
				}
			}
		})();
		const code = kernel.jobs.exitCode(child.pid, await child.exit);
		// a write to a terminal that hung up may never be answered
		await Promise.race([writes, new Promise((resolve) => setTimeout(resolve, hungUp ? 0 : 2000))]);
		end(code);
		return;
	}

	const child = await spawnWithPid(kernel, proc.pid, () =>
		manager.spawn(command, args, { cwd, env, _parentPid: proc.ppid } as never) as unknown as Promise<DuskHandle>
	);
	bridge.duskPid = child.pid;
	if (bridge.nativeEnded) child.kill();
	const input = fdOf(0);
	void (async () => {
		try {
			if (input?.id != null || input?.kh != null) {
				for (;;) {
					const reply =
						input.id != null
							? await hostCall(proc, { op: K.READ, a: input.id, b: 65536, c: 0 })
							: await hostCall(proc, { op: K.FS, a: FS_READ, b: input.kh!, c: 65536, bytes: fsPayload(null) });
					if (reply.value === -EINTR) continue;
					if (reply.value <= 0 || !reply.bytes) break;
					const data = input.id != null ? reply.bytes.slice(0, reply.value) : reply.bytes.slice(8, 8 + reply.value);
					await child.stdin.write(data);
				}
			}
		} finally {
			await child.stdin.close().catch(() => undefined);
		}
	})();
	const [code] = await Promise.all([
		child.exit,
		pumpStream(child.stdout, sinkFor(proc, 1, fdOf(1))),
		pumpStream(child.stderr, sinkFor(proc, 2, fdOf(2))),
	]);
	end(kernel.jobs.exitCode(child.pid, code));
};

const kernelHost: VibeosNativeHost['kernelHost'] = {
	spawn: (proc, init) => {
		startBridge(proc, init).catch((error: unknown) => {
			log('native-host: FAIL ' + proc.name + '[' + proc.pid + ']: ' + errorText(error));
			bridges.delete(proc);
			nativeKernel?.hostExit(proc, 127);
		});
	},
	signal: (proc, signal) => {
		const bridge = bridges.get(proc);
		if (!bridge || !vibe || bridge.duskEnded) return;
		const kernel = vibe;
		if (signal === SIGWINCH && bridge.pty && bridge.master) {
			const master = bridge.master;
			void winsize(proc, bridge.pty).then(({ cols, rows }) => master.resize(cols, rows));
			return;
		}
		const name = signalName(signal);
		if (!name || !bridge.duskPid) return;
		try {
			kernel.jobs.deliver(bridge.duskPid, name);
		} catch {
			// the Dusk process already ended
		}
	},
	reaped: (proc) => {
		const bridge = bridges.get(proc);
		if (!bridge) return;
		bridge.nativeEnded = true;
		if (bridge.duskEnded || !bridge.duskPid || !vibe) return;
		try {
			vibe.jobs.deliver(bridge.duskPid, 'SIGKILL');
		} catch {
			// it ended meanwhile
		}
	},
};

// ---- native programs as commands of the vibeOS kernel ----

// the Dusk record of a streaming host binary that is starting: Dusk creates
// it before it calls the binary, in pid order, so the oldest unclaimed
// record of the name is this call's
const claimed = new Set<number>();
const claimRecord = (kernel: VibeKernel, name: string): DuskRecord | null => {
	const processes = (kernel.manager as unknown as { processes: Map<number, DuskRecord> }).processes;
	let found: DuskRecord | null = null;
	for (const record of processes.values()) {
		if (record.execPath !== name || claimed.has(record.pid)) continue;
		if (!found || record.pid < found.pid) found = record;
	}
	if (found) claimed.add(found.pid);
	return found;
};

const nativeEnv = (env: Record<string, string>, cwd: string): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env))
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !privateEnv.test(key)) out[key] = String(value);
	out['PWD'] = cwd;
	return out;
};

const nativeCommand =
	(kernel: VibeKernel, name: string) =>
	({ args, cwd, env, stdout, stderr }: { args: string[]; cwd: string; env: Record<string, string>; stdout(chunk: Uint8Array): Promise<void>; stderr(chunk: Uint8Array): Promise<void> }) => {
		const record = claimRecord(kernel, name);
		// read now: the answer holds only while dsh's spawn of this command runs
		const toTerminal = record ? kernel.jobs.startsToTerminal(record.ppid) : false;
		let session: VibeosSessionApi | null = null;
		let nativePid = 0;
		let killed = false;
		const exit = (async (): Promise<number> => {
			let started: VibeosSessionApi;
			try {
				started = await startNativeSession();
				session = started;
			} catch (error) {
				await stderr(encoder.encode(name + ': the native session could not start: ' + errorText(error) + '\n'));
				return 127;
			}
			if (killed) return 128 + SIGKILL;
			const dir = under(cwd, NATIVE_HOME) || under(cwd, NATIVE_TMP) ? cwd : NATIVE_HOME;
			let lines = Promise.resolve();
			const write = (fd: number, line: string): void => {
				const bytes = encoder.encode(line + '\n');
				lines = lines.then(() => (fd === 2 ? stderr(bytes) : stdout(bytes))).catch(() => undefined);
			};
			// a shell on a native terminal (xfce4-terminal) with this command's
			// output going to that terminal: the program gets a terminal of
			// the terminal's size, as it would on Linux, so isatty () and
			// TIOCGWINSZ answer (fastfetch's colors and logo width). Its bytes
			// reach the shell's output as they are written. In a pipe, a
			// redirect or $(...) its output is captured, and isatty () is 0.
			const shell = record && toTerminal ? [...bridges.values()].find((b) => b.duskPid === record.ppid && b.pty && !b.nativeEnded) : undefined;
			let tty: { rows: number; cols: number; onData: (bytes: Uint8Array) => void } | undefined;
			if (shell) {
				const size = await winsize(shell.proc, shell.pty);
				tty = {
					rows: size.rows,
					cols: size.cols,
					onData: (bytes) => {
						const copy = bytes.slice();
						lines = lines.then(() => stdout(copy)).catch(() => undefined);
					},
				};
			}
			// output captured by dsh (a pipe, a redirect, $(...)): stdout and
			// stderr are pipes, so `fastfetch | cat` prints no colors
			const pipe =
				record && !toTerminal
					? (fd: number, bytes: Uint8Array): void => {
							const copy = bytes.slice();
							lines = lines.then(() => (fd === 2 ? stderr(copy) : stdout(copy))).catch(() => undefined);
						}
					: undefined;
			let ended: (code: number) => void = () => undefined;
			const done = new Promise<number>((resolve) => {
				ended = resolve;
			});
			try {
				nativePid = started.spawn([name, ...args], {
					cwd: dir,
					env: nativeEnv(env, dir),
					onOutput: write,
					pid: record?.pid ?? 0,
					ppid: record?.ppid ?? 0,
					nativeOnly: true,
					tty,
					pipe,
				}).pid;
			} catch (error) {
				await stderr(encoder.encode(name + ': ' + errorText(error) + '\n'));
				return 127;
			}
			running.set(nativePid, ended);
			const stop = started.onExit((info) => {
				if (info.pid !== nativePid) return;
				ended(info.signal ? 128 + (info.signal & 0x7f) : info.code);
			});
			// Ctrl+C, kill and job control signals reach the native process
			if (record) {
				const target = started;
				const pid = nativePid;
				kernel.jobs.setForeign(record.pid, (signal) => {
					const number = SIGNALS[signal];
					if (number) target.kill(pid, number);
				});
			}
			try {
				return await done;
			} finally {
				stop();
				running.delete(nativePid);
				if (record) {
					kernel.jobs.setForeign(record.pid, null);
					claimed.delete(record.pid);
				}
				await lines;
			}
		})();
		return {
			exit,
			kill: () => {
				killed = true;
				if (session && nativePid) session.kill(nativePid, SIGKILL);
			},
		};
	};

// xfce-open and exo-open (XFCE's launcher of preferred applications, what
// Thunar's "Open Terminal Here" and many desktop files run): the session's
// terminal and file manager, the text editor for files, and the vibeOS
// browser for web addresses (through window.vibeosApps when the vibeOS
// application registry is installed)
interface AppsApi {
	launch(name: string, args?: string[]): Promise<boolean>;
}
const appsApi = (): AppsApi | null => (window as unknown as { vibeosApps?: AppsApi }).vibeosApps ?? null;
const openCommand = (kernel: VibeKernel, name: string) => async ({ args, cwd }: { args: string[]; cwd: string }) => {
	const usage = 'usage: ' + name + ' [--working-directory DIR] [--launch TYPE [PARAMETER...] | URL-OR-FILE...]\n';
	let directory = cwd;
	let launch: string | null = null;
	const rest: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--working-directory') directory = args[++index] ?? directory;
		else if (arg.startsWith('--working-directory=')) directory = arg.slice('--working-directory='.length);
		else if (arg === '--launch') launch = args[++index] ?? '';
		else if (arg === '--help' || arg === '-h') return { stdout: usage, stderr: '', status: 0 };
		else rest.push(arg);
	}
	const absolute = (path: string): string => (path.startsWith('/') ? path : (cwd === '/' ? '' : cwd) + '/' + path);
	const run = async (argv: string[]): Promise<string | null> => {
		try {
			const session = await startNativeSession();
			const dir = under(directory, NATIVE_HOME) || under(directory, NATIVE_TMP) ? directory : NATIVE_HOME;
			session.spawn(argv, { cwd: dir, nativeOnly: true });
			return null;
		} catch (error) {
			return name + ': ' + argv[0] + ': ' + errorText(error) + '\n';
		}
	};
	const web = async (url: string): Promise<string | null> => {
		const apps = appsApi();
		if (!apps) return name + ': no web browser: the vibeOS application registry (window.vibeosApps) is not installed\n';
		return (await apps.launch('xfce-open', ['--launch', 'WebBrowser', url])) ? null : name + ': the web browser did not start\n';
	};
	const errors: string[] = [];
	if (launch !== null) {
		const type = launch.toLowerCase();
		let error: string | null;
		if (type === 'terminalemulator') error = await run(['xfce4-terminal', '--working-directory', absolute(directory)]);
		else if (type === 'filemanager') error = await run(['thunar', ...(rest.length ? rest.map(absolute) : [absolute(directory)])]);
		else if (type === 'webbrowser') error = await web(rest[0] ?? 'about:blank');
		else error = name + ': no preferred application for "' + launch + '"\n';
		if (error) errors.push(error);
	} else {
		if (!rest.length) return { stdout: '', stderr: usage, status: 2 };
		for (const target of rest) {
			let error: string | null;
			if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('file:')) error = await web(target);
			else {
				const path = absolute(target.startsWith('file://') ? decodeURIComponent(target.slice(7)) : target);
				let directoryTarget = false;
				try {
					directoryTarget = (await kernel.fs.stat(path)).isDirectory;
				} catch {
					errors.push(name + ': ' + target + ': No such file or directory\n');
					continue;
				}
				error = await run(directoryTarget ? ['thunar', path] : ['mousepad', path]);
			}
			if (error) errors.push(error);
		}
	}
	return { stdout: '', stderr: errors.join(''), status: errors.length ? 1 : 0 };
};

const registerStreaming = (
	manager: ProcessManager,
	name: string,
	run: (context: { args: string[]; cwd: string }) => Promise<{ stdout: string; stderr: string; status: number }>
): void => {
	manager.registerStreamingHostBinary(name, ({ args, cwd, stdout, stderr }) => ({
		exit: (async () => {
			const result = await run({ args, cwd });
			if (result.stdout) await stdout(encoder.encode(result.stdout));
			if (result.stderr) await stderr(encoder.encode(result.stderr));
			return result.status;
		})(),
		kill: () => undefined,
	}));
	manager.registerAlias('/bin/' + name, name);
};

let commandsInstalled: Promise<void> | null = null;
export const installNativeCommands = (kernel: VibeKernel): Promise<void> => {
	commandsInstalled ??= (async () => {
		vibe = kernel;
		let table: Record<string, { alias?: string }>;
		try {
			const response = await fetch(assetUrl(nativeSessionBase + 'programs.json'), { cache: 'no-cache' });
			if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) throw Error('HTTP ' + response.status);
			table = (await response.json()) as Record<string, { alias?: string }>;
		} catch (error) {
			console.warn('vibeOS: the native session is not staged; its programs are not commands', error);
			return;
		}
		const manager = kernel.manager;
		for (const name of Object.keys(table)) {
			if (notCommands.has(name) || !/^[a-z0-9][a-z0-9._+-]*$/i.test(name)) continue;
			manager.registerStreamingHostBinary(name, nativeCommand(kernel, name));
			runtimeManager(manager).setBinaryRuntime(name, 'wasm');
			manager.registerAlias('/bin/' + name, name);
			nativeCommands.add(name);
		}
		for (const name of ['xfce-open', 'exo-open'])
			if (!manager.hasBinary(name) && !manager.hasBinary('/bin/' + name)) registerStreaming(manager, name, openCommand(kernel, name));
		setForeignProcessSource({
			list: (): ForeignProcess[] => {
				const session = runningNativeSession();
				if (!session) return [];
				return session
					.processes()
					.filter((proc) => !proc.host)
					.map((proc) => ({ pid: proc.pid, ppid: proc.ppid, pgid: proc.pgid, name: proc.name, argv: proc.argv }));
			},
			signal: (pid, signal) => {
				const session = runningNativeSession();
				const number = SIGNALS[signal];
				if (!session || !number) return false;
				return session.kill(pid, number) >= 0;
			},
		});
	})();
	return commandsInstalled;
};

// the names native programs find in the session's PATH as vibeOS commands
const hostCommandNames = (kernel: VibeKernel): string[] => {
	const names = new Set<string>();
	for (const entry of kernel.manager.listBinaries()) {
		const name = entry.startsWith('/bin/') ? entry.slice(5) : entry.includes('/') ? '' : entry;
		if (name && !nativeCommands.has(name) && /^[A-Za-z0-9._+-]+$/.test(name)) names.add(name);
	}
	return [...names].sort();
};

// the session ended: what waited on its processes ends with SIGHUP
export const nativeSessionEnded = (): void => {
	for (const [pid, end] of [...running]) {
		running.delete(pid);
		end(128 + 1);
	}
	for (const bridge of [...bridges.values()]) kernelHost.reaped(bridge.proc);
	bridges.clear();
	nativeKernel = null;
	files = null;
};

let installed = false;
export const installNativeHost = (): void => {
	if (installed) return;
	installed = true;
	const host: VibeosNativeHost = {
		attachSession: async (options) => {
			const kernel = await getKernel();
			vibe = kernel;
			await installNativeCommands(kernel);
			log = options.log;
			if (options.home !== NATIVE_HOME) throw Error('the session home ' + options.home + ' is not ' + NATIVE_HOME);
			files ??= kernelFsWanted() ? await createKernelFs(kernel, options.log) : createNativeFs(kernel, options.log);
			await files.applySkel(options.skel);
			return files;
		},
		commands: () => (vibe ? hostCommandNames(vibe) : []),
		appTree: async () => {
			const vfs=vibe?.vfs as (VibeKernel['vfs'] & {nativeAppTree?():Promise<NativeAppTree>})|undefined;
			return await vfs?.nativeAppTree?.();
		},
		commandRuntimes: () => vibe ? Object.fromEntries(hostCommandNames(vibe).map(name => [
			name, runtimeManager(vibe!.manager).runtimeForBinary('/bin/' + name)
		])) : {},
		kernelHost,
		allocPid: () => {
			if (!vibe) throw Error('the vibeOS kernel is not running');
			return counterOf(vibe).nextPid++;
		},
		kernelStarted: (kernel) => {
			nativeKernel = kernel;
		},
		processes: () =>
			vibe ? vibe.processes().map((p) => ({ pid: p.pid, ppid: p.ppid, pgid: p.pgid, argv: [...p.argv], execPath: p.execPath, startTime: p.startTime, runtime: p.runtime })) : [],
		signal: (pid, signal) => {
			if (!vibe || !vibe.processes().some((p) => p.pid === pid)) return false;
			if (signal === 0) return true;
			const name = signalName(signal);
			if (!name) return false;
			try {
				vibe.jobs.deliver(pid, name);
				return true;
			} catch {
				return false;
			}
		},
	};
	(window as unknown as { vibeosNativeHost?: VibeosNativeHost }).vibeosNativeHost = host;
};

