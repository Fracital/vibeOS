import { NiceScheduler } from '../../wasm/xfce/session-wasm/www/kernel-tty.mjs';
import { dispatchProcessSignal } from './processSignalDisposition';
// Signal dispositions and shell job control for Dusk guest processes.
// Workers cannot be paused or preempted by the browser, so this is an
// emulation: a stopped process has its kernel IPC calls held until SIGCONT,
// default fatal signals end the worker and report 128+n, and the terminal's
// ^C, ^Z and ^\ are routed to the shell's foreground job.
import type { ProcessManager, FSBackend } from '@nightnetwork/dusk';
import { launchForeground } from './terminalPty';
import { completeShell, type CompletionEnvironment, type CompletionResult } from './shellCompletion';
import type { GuestVfs } from './guestVfs';
import { extendGuestIpc, type IpcFunc, type IpcReply, type IpcTable, type ProcessState } from './guestVfs';

export const SIGNALS: Readonly<Record<string, number>> = {
	SIGHUP: 1,
	SIGINT: 2,
	SIGQUIT: 3,
	SIGILL: 4,
	SIGTRAP: 5,
	SIGABRT: 6,
	SIGBUS: 7,
	SIGFPE: 8,
	SIGKILL: 9,
	SIGUSR1: 10,
	SIGSEGV: 11,
	SIGUSR2: 12,
	SIGPIPE: 13,
	SIGALRM: 14,
	SIGTERM: 15,
	SIGCHLD: 17,
	SIGCONT: 18,
	SIGSTOP: 19,
	SIGTSTP: 20,
	SIGTTIN: 21,
	SIGTTOU: 22,
	SIGURG: 23,
	SIGWINCH: 28,
};
const ignoredByDefault = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH']);
const stopSignals = new Set(['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']);
const signalLabels: Readonly<Record<string, string>> = {
	SIGHUP: 'Hangup',
	SIGINT: 'Interrupt',
	SIGQUIT: 'Quit',
	SIGKILL: 'Killed',
	SIGTERM: 'Terminated',
	SIGPIPE: 'Broken pipe',
	SIGUSR1: 'User defined signal 1',
	SIGUSR2: 'User defined signal 2',
};
const shellPaths = new Set(['/bin/dsh', '/bin/sh', '/bin/jsh', 'dsh', 'sh', 'jsh']);
// A signal handler gets this long to run before a busy or eval-blocked
// worker is ended with the default disposition.
const GRACE_MS = 1000;

interface Record_ {
	nice?: number;
	systemMicros?: number;
	pid: number;
	ppid: number;
	pgid: number;
	argv0: string;
	execPath: string;
	argv: string[];
	handle: { kill(): void };
	signalListeners: Set<string>;
	// what proc.readStdin hands out; a terminal's lines once typed
	stdinBuffer: Uint8Array[];
}
interface Internals {
	processes: Map<number, Record_>;
	dispatchByPid: Map<number, (js: string) => Promise<void>>;
	_deliverSignal(pid: number, signal: string): void;
	buildSpawnFuncs(holder: unknown, callerPid?: number): IpcTable;
	engineFactory(pid: number, funcs: IpcTable): Promise<unknown>;
}
interface ShellPty {
	rawMode: boolean;
	setPrompt(prompt: string, history: string[], size: number, complete?: (prefix: string) => Promise<CompletionResult>, readline?: unknown): void;
	slaveWrite(bytes: Uint8Array): void;
	takeEditRequest(): string | null;
}
interface Job {
	id: number;
	shell: number;
	pid: number;
	command: string;
	state: 'Running' | 'Stopped' | 'Done';
	status?: number;
	// Native foreground owns its termios and process group.
	signalForeground?: (signum: number) => Promise<void>;
	// started with & (vibe.jobs.spawn)
	background?: boolean;
	stdout: Uint8Array[];
	stderr: Uint8Array[];
	// Pending reply to the shell that waits for this job, if any.
	settle?: (prefix: string, suffix: string, status: number) => void;
	// A stopped job whose process has ended: it reads Stopped until it is
	// continued (fg, bg, kill -CONT %N), then completes with this.
	finish?: () => void;
}

export interface JobControl {
	deliver(pid: number, signal: string): void;
	exitCode(pid: number, code: number): number;
	markInteractive(pid: number): void;
	state(pid: number): ProcessState;
	setNice(pid: number, nice: number): boolean;
	// a process of another kernel behind this pid (a native program started
	// from dsh, src/dom/nativeHost.ts): signals go to it, not to Dusk
	setForeign(pid: number, deliver: ((signal: string) => void) | null): void;
	// whether the child shell PID is starting now writes to the terminal as
	// it comes (vibe.child.start: the last command of a line, no redirect
	// and no substitution), not into a pipe or a capture
	startsToTerminal(pid: number): boolean;
}

const encoder = new TextEncoder();
const concat = (chunks: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
};
const errnoError = (code: string, message: string): Error => Object.assign(new Error(code + ': ' + message), { code });
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const installJobControl = (manager: ProcessManager, fs: FSBackend, vfs: GuestVfs): JobControl => {
	const internals = manager as unknown as Internals;
	const stopped = new Set<number>();
	const scheduler = new NiceScheduler();
	const held = new Map<number, Array<() => void>>();
	const pendingWhileStopped = new Map<number, string[]>();
	const killedBy = new Map<number, string>();
	const shellSignals = new Map<number, string[]>();
	const interactive = new Set<number>();
	const foreground = new Map<number, Job>();
	const jobs = new Map<number, Job[]>();
	// Signals a guest registered process.on() handlers for (world patch).
	const listening = new Map<number, Set<string>>();
	const foreign = new Map<number, (signal: string) => void>();
	// shells blocked in the wait builtin, released by ^C
	const waiting = new Map<number, (status: number) => void>();
	// foreground children a shell started with vibe.child.start, by token
	const started = new Map<number, { shell: number; job?: Job; result?: IpcReply }>();
	let nextToken = 0;
	// A child an interactive line started with the terminal as its stdin
	// (dsh passes options.vibeTty): its reads take the typed lines of the
	// shell that holds the pty, as it asks for them.
	const ttyOwner = new Map<number, number>();
	// shells whose child, being spawned now, writes to the terminal
	const spawningToTerminal = new Set<number>();

	const isShell = (record: Record_): boolean => shellPaths.has(record.argv0) || shellPaths.has(record.execPath);
	const alive = (record: Record_): boolean => internals.processes.get(record.pid) === record;
	const descendants = (pid: number): Record_[] => {
		const found: Record_[] = [];
		const queue = [pid];
		while (queue.length) {
			const parent = queue.shift()!;
			for (const record of internals.processes.values())
				if (record.ppid === parent && record.pid !== parent && !found.includes(record)) {
					found.push(record);
					queue.push(record.pid);
				}
		}
		return found;
	};

	const release = (pid: number): void => {
		stopped.delete(pid);
		const calls = held.get(pid) ?? [];
		held.delete(pid);
		for (const call of calls) call();
	};
	const terminate = (record: Record_, signal: string): void => {
		if (!alive(record)) return;
		killedBy.set(record.pid, signal);
		setTimeout(() => killedBy.delete(record.pid), 60_000);
		release(record.pid);
		try {
			record.handle.kill();
		} catch {
			// The worker may already be gone.
		}
	};
	const stop = (record: Record_): void => {
		stopped.add(record.pid);
	};
	const resume = (record: Record_): void => {
		release(record.pid);
		const pending = pendingWhileStopped.get(record.pid) ?? [];
		pendingWhileStopped.delete(record.pid);
		for (const signal of pending) deliverOne(record, signal);
	};
	const dispatch = (record: Record_, signal: string): void => {
		const run = internals.dispatchByPid.get(record.pid);
		if (!run) {
			// Host binaries have no JavaScript signal handlers.
			if (!ignoredByDefault.has(signal)) terminate(record, signal);
			return;
		}
		void run(
			'if (globalThis.__process && globalThis.__process.onSignal) globalThis.__process.onSignal(' +
				JSON.stringify(signal) +
				', ' +
				SIGNALS[signal] +
				');'
		);
		// Without a handler the guest's own default action exits 128+n once
		// its event loop runs; a busy worker is ended after the grace period.
		if (!ignoredByDefault.has(signal) && !listening.get(record.pid)?.has(signal))
			setTimeout(() => {
				if (alive(record)) terminate(record, signal);
			}, GRACE_MS);
	};
	// Shell (dsh) workers block eval while a script runs, so they poll for
	// signals between statements and inside builtins such as sleep.
	const queueShell = (record: Record_, signal: string): void => {
		const queue = shellSignals.get(record.pid) ?? [];
		queue.push(signal);
		shellSignals.set(record.pid, queue);
	};
	const routeTerminal = (shell: Record_, signal: string): void => {
		const job = foreground.get(shell.pid);
		if (job?.signalForeground) {
			void job.signalForeground(SIGNALS[signal]).catch(() => {});
			return;
		}
		if (signal === 'SIGTSTP') {
			if (!job) return;
			const child = internals.processes.get(job.pid);
			// a nested interactive shell passes ^Z on to its own foreground
			// job and is not stopped itself, like bash
			if (child && interactive.has(child.pid)) return routeTerminal(child, signal);
			for (const record of child ? [child, ...descendants(child.pid)] : []) deliverOne(record, signal);
			if (!child || !stopped.has(child.pid)) return;
			job.state = 'Stopped';
			foreground.delete(shell.pid);
			addJob(job);
			job.settle?.(
				'',
				'\n[' + job.id + ']+  Stopped                 ' + job.command + '\n',
				128 + SIGNALS.SIGTSTP
			);
			return;
		}
		let caughtByChild = false;
		if (job) {
			const child = internals.processes.get(job.pid);
			for (const record of child ? [child, ...descendants(child.pid)] : [])
				if (deliverOne(record, signal) && record.pid === job.pid) caughtByChild = true;
		}
		// A foreground child that installed its own SIGINT handler (an interactive
		// REPL such as /bin/python3) catches the interrupt and keeps running, so
		// the shell must not stop waiting on it or clear its own prompt, as bash
		// does not abandon a job that handles the signal.
		if (caughtByChild) return;
		const waiter = waiting.get(shell.pid);
		if (waiter && signal === 'SIGINT') waiter(128 + SIGNALS.SIGINT);
		queueShell(shell, signal);
	};
	// Returns true when the process caught the signal with its own disposition,
	// so a caller that must not disturb a self-handling foreground job can tell.
	const deliverOne = (record: Record_, signal: string): boolean => {
		const other = foreign.get(record.pid);
		if (other) {
			other(signal);
			return false;
		}
		if (signal === 'SIGKILL') { terminate(record, signal); return false; }
		if (signal === 'SIGSTOP') { stop(record); return false; }
		if (signal === 'SIGCONT') {
			resume(record);
			if (!dispatchProcessSignal(manager, record.pid, SIGNALS[signal]) && !isShell(record)) dispatch(record, signal);
			return false;
		}
		if (stopped.has(record.pid)) {
			const pending = pendingWhileStopped.get(record.pid) ?? [];
			pending.push(signal);
			pendingWhileStopped.set(record.pid, pending);
			return false;
		}
		if (dispatchProcessSignal(manager,record.pid,SIGNALS[signal])) return true;
		if (interactive.has(record.pid) && (signal === 'SIGINT' || signal === 'SIGQUIT' || signal === 'SIGTSTP')) {
			routeTerminal(record, signal);
			return false;
		}
		if (stopSignals.has(signal)) {
			if (listening.get(record.pid)?.has(signal)) dispatch(record, signal);
			else stop(record);
			return false;
		}
		if (isShell(record)) {
			// Interactive shells ignore SIGTERM, like bash.
			if (interactive.has(record.pid) && signal === 'SIGTERM') return false;
			// bash passes a hangup on to its jobs, woken first if stopped
			if (interactive.has(record.pid) && signal === 'SIGHUP') hangupJobs(record.pid);
			if (ignoredByDefault.has(signal)) return false;
			queueShell(record, signal);
			setTimeout(() => {
				if (alive(record)) terminate(record, signal);
			}, GRACE_MS);
			return false;
		}
		dispatch(record, signal);
		return Boolean(listening.get(record.pid)?.has(signal));
	};
	const hangupJobs = (shell: number): void => {
		const list = [...(jobs.get(shell) ?? [])];
		const current = foreground.get(shell);
		if (current && !list.includes(current)) list.push(current);
		for (const job of list) {
			if (job.state === 'Done') continue;
			const child = internals.processes.get(job.pid);
			if (!child) continue;
			const group = [...descendants(child.pid).reverse(), child];
			for (const record of group) deliverOne(record, 'SIGHUP');
			if (job.state === 'Stopped') for (const record of group) deliverOne(record, 'SIGCONT');
		}
	};
	const deliver = (pid: number, signal: string): void => {
		const name = signal.startsWith('SIG') ? signal : 'SIG' + signal;
		if (!(name in SIGNALS)) throw errnoError('EINVAL', 'invalid signal: ' + signal);
		if (pid < 0) {
			const group = [...internals.processes.values()].filter((record) => record.pgid === -pid);
			if (!group.length) throw errnoError('ESRCH', 'no such process group: ' + -pid);
			for (const record of group) deliverOne(record, name);
			return;
		}
		const record = internals.processes.get(pid);
		if (!record) throw errnoError('ESRCH', 'no such process: ' + pid);
		deliverOne(record, name);
	};
	internals._deliverSignal = deliver;

	const addJob = (job: Job): void => {
		const list = jobs.get(job.shell) ?? [];
		if (!list.includes(job)) {
			job.id = list.reduce((max, item) => Math.max(max, item.id), 0) + 1;
			list.push(job);
		}
		jobs.set(job.shell, list);
	};
	// A process can end while its job is stopped (a host binary such as
	// sleep keeps running); like a stopped Linux process, the job reads
	// Stopped and completes when it is continued.
	const complete = (job: Job, status: number): void => {
		job.status = status;
		job.finish = () => {
			job.finish = undefined;
			job.state = 'Done';
			if (foreground.get(job.shell) === job) foreground.delete(job.shell);
			job.settle?.('', '', status);
		};
		if (job.state !== 'Stopped') job.finish();
	};
	const pick = (shell: number, spec: unknown): Job | undefined => {
		const list = jobs.get(shell) ?? [];
		const text = typeof spec === 'string' ? spec.replace(/^%/, '') : '';
		if (!text || text === '+' || text === '%') return list[list.length - 1];
		if (text === '-') return list[list.length - 2];
		return list.find((job) => String(job.id) === text);
	};
	const drainOutput = (job: Job): { stdout: Uint8Array; stderr: Uint8Array } => {
		const result = { stdout: concat(job.stdout), stderr: concat(job.stderr) };
		job.stdout = [];
		job.stderr = [];
		return result;
	};

	// a background job's output on its interactive shell's terminal, as it
	// comes; a raw terminal (the line editor reading) gets CR LF line ends
	const ptys = (manager as unknown as { ptyManager: { get(pid: number): ShellPty | undefined } }).ptyManager;
	const toTerminal = (shell: number, bytes: Uint8Array): boolean => {
		const pty = ptys.get(shell);
		if (!pty) return false;
		if (!pty.rawMode) {
			pty.slaveWrite(bytes);
			return true;
		}
		const out: number[] = [];
		bytes.forEach((byte, index) => {
			if (byte === 10 && bytes[index - 1] !== 13) out.push(13);
			out.push(byte);
		});
		pty.slaveWrite(Uint8Array.from(out));
		return true;
	};

	const terminalOf = (pid: number): number | undefined => (ptys.get(pid) ? pid : ttyOwner.get(pid));
	// A terminal child reads only while its job is the terminal's foreground
	// job; a job sent to the background with bg gets nothing.
	const inForeground = (pid: number, owner: number): boolean => {
		const job = foreground.get(owner);
		for (let record = internals.processes.get(pid); job && record; ) {
			if (record.pid === job.pid) return true;
			if (record.ppid === record.pid) break;
			record = internals.processes.get(record.ppid);
		}
		return false;
	};
	// The next typed line for a terminal child: [] for nothing yet (also
	// while it is not the foreground job), null for ^D at an empty line.
	const ttyChunk = (pid: number): number[] | null => {
		const owner = ttyOwner.get(pid);
		const record = owner === undefined ? undefined : internals.processes.get(owner);
		if (!record || !inForeground(pid, owner!)) return [];
		const chunk = record.stdinBuffer.shift();
		return !chunk ? [] : chunk.length ? Array.from(chunk) : null;
	};

	// Runs a child for a guest's spawnSync and keeps its output until the
	// call returns, so ^Z can hand control back to the shell early.
	const runChild = async (
		callerPid: number,
		message: Record<string, unknown>,
		send: (reply: IpcReply) => void,
		onStart?: (job: Job) => void
	): Promise<void> => {
		const options: Record<string, unknown> = {
			...((message['options'] as Record<string, unknown> | undefined) ?? {}),
			_parentPid: callerPid,
		};
		const args = ((message['args'] as unknown[] | undefined) ?? []).map(String);
		const command = String(message['command']);
		// Only an uncaptured foreground invocation with terminal stdin may
		// reserve the native PTY. Pipes, substitutions, redirects and
		// background jobs retain the existing Dusk process path.
		if (onStart && options['vibeForeground'] === true && options['vibeTty'] === true && interactive.has(callerPid)) {
			let job: Job | undefined;
			try {
				const result = launchForeground(callerPid, command, args, {
					cwd: typeof options['cwd'] === 'string' ? options['cwd'] : undefined,
					env: options['env'] as Record<string, string> | undefined,
				}, (pid, signal) => {
					job = {id: 0, shell: callerPid, pid, command: [command, ...args].join(' '),
						state: 'Running', stdout: [], stderr: [], signalForeground: signal};
					foreground.set(callerPid, job);
					onStart(job);
				});
				if (result !== undefined) {
					const status = await result;
					if (job) {
						job.status = status;
						job.state = 'Done';
						if (foreground.get(callerPid) === job) foreground.delete(callerPid);
					}
					send({value: {stdout: [], stderr: [], status}});
					return;
				}
			} catch (error) {
				if (job && foreground.get(callerPid) === job) foreground.delete(callerPid);
				send({error: errorText(error)});
				return;
			}
		}
		let child: Awaited<ReturnType<ProcessManager['spawn']>>;
		// a host binary starts inside spawn () and asks then
		// (startsToTerminal); only vibe.child.start passes onStart
		if (onStart) spawningToTerminal.add(callerPid);
		try {
			child = await manager.spawn(command, args, options as never);
		} catch (error) {
			send({ error: errorText(error) });
			return;
		} finally {
			spawningToTerminal.delete(callerPid);
		}
		// Only Dusk programs (workers) read stdin through proc.readStdin; a
		// host binary's stdin stream is closed as before.
		const owner = options['vibeTty'] && internals.dispatchByPid.has(child.pid) ? terminalOf(callerPid) : undefined;
		// a bare nested shell (dsh passes vibeTtyOut) is interactive: its
		// prompt and output go to the terminal as they come
		const live = owner !== undefined && !!options['vibeTtyOut'];
		if (owner !== undefined) ttyOwner.set(child.pid, owner);
		else void child.stdin.close().catch(() => {});
		if (live) interactive.add(child.pid);
		const job: Job = {
			id: 0,
			shell: callerPid,
			pid: child.pid,
			command: [command, ...args].join(' '),
			state: 'Running',
			stdout: [],
			stderr: [],
		};
		const reply = (prefix: string, suffix: string, status: number): void => {
			job.settle = undefined;
			const output = drainOutput(job);
			send({
				value: {
					stdout: Array.from(concat([encoder.encode(prefix), output.stdout])),
					stderr: Array.from(concat([output.stderr, encoder.encode(suffix)])),
					status,
				},
			});
		};
		job.settle = reply;
		if (interactive.has(callerPid)) foreground.set(callerPid, job);
		onStart?.(job);
		const pump = async (stream: ReadableStream<Uint8Array>, into: 'stdout' | 'stderr'): Promise<void> => {
			const reader = stream.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				if (value?.length && !(live && toTerminal(owner!, value))) job[into].push(value);
			}
		};
		const [code] = await Promise.all([child.exit, pump(child.stdout, 'stdout'), pump(child.stderr, 'stderr')]);
		ttyOwner.delete(child.pid);
		interactive.delete(child.pid);
		complete(job, exitCode(child.pid, code));
	};

	const jobFuncs = (shell: number): IpcTable => ({
		'process.signal.listen': (m, send) => {
			const signal = String(m['signal']);
			const set = listening.get(shell) ?? new Set<string>();
			set.add(signal);
			listening.set(shell, set);
			if (signal === 'SIGCHLD') internals.processes.get(shell)?.signalListeners.add(signal);
			send({ value: true });
		},
		// The shell's terminal input. proc.readStdin answers [] both for
		// nothing typed yet and for the empty line the line discipline queues
		// on ^D at an empty line, so dsh could not see the end of input; here
		// that line is null. A command that blocks on the terminal (cat, read)
		// waits up to `wait` ms for input, cut short by a signal for the shell.
		// A terminal child (sh -c on an interactive line) reads the same way.
		'vibe.tty.prompt': (m, send) => {
			const record = internals.processes.get(shell);
			const owner = terminalOf(shell);
			const pty = owner === undefined ? undefined : ptys.get(owner);
			if (!record || !isShell(record) || !pty || (owner !== shell && !inForeground(shell, owner!))) {
				send({ error: 'ENOTTY: not a foreground shell' });
				return;
			}
			const size = Math.max(1, Math.min(100000, Math.floor(Number(m['size']) || 1000)));
			const history = Array.isArray(m['history']) ? m['history'].filter((line): line is string => typeof line === 'string').slice(-size) : [];
			const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
			const env: CompletionEnvironment = {cwd: String(m['cwd'] ?? '/'), home: String(m['home'] ?? '/home/user'),
				path: String(m['path'] ?? '/usr/bin:/bin'), builtins: strings(m['builtins']), commands: strings(m['commands'])};
			pty.setPrompt(String(m['prompt'] ?? ''), history, size, async prefix => {
				if (!alive(record) || (owner !== shell && !inForeground(shell, owner!))) return {start: 0, word: '', quote: '', matches: []};
				return completeShell(prefix, env, {readdir: fs.readdir.bind(fs), stat: vfs.stat.bind(vfs)}, manager.listBinaries(), shell);
			}, m["readline"]);
			send({ value: true });
		},
		'vibe.tty.takeEdit': (_m, send) => {
			const record = internals.processes.get(shell);
			const owner = terminalOf(shell);
			const pty = owner === undefined ? undefined : ptys.get(owner);
			if (!record || !isShell(record) || !pty || (owner !== shell && !inForeground(shell, owner!))) {
				send({error: 'ENOTTY: not a foreground shell'});
				return;
			}
			send({value: pty.takeEditRequest()});
		},
		'vibe.tty.read': (m, send) => {
			const record = internals.processes.get(shell);
			if (!record || terminalOf(shell) === undefined) {
				send({ error: 'ENOTTY: not a terminal' });
				return;
			}
			const until = Date.now() + Math.min(Math.max(Number(m['wait']) || 0, 0), 1000);
			const answer = (): void => {
				let value: number[] | null = [];
				if (ptys.get(shell)) {
					const chunk = record.stdinBuffer.shift();
					if (chunk) value = chunk.length ? Array.from(chunk) : null;
				} else value = ttyChunk(shell);
				if (value === null || value.length) send({ value });
				else if (Date.now() >= until || shellSignals.get(shell)?.length) send({ value: [] });
				else setTimeout(answer, 10);
			};
			answer();
		},
		// whether this shell's stdin is the terminal of the line that ran it
		'vibe.tty.is': (_m, send) => send({ value: ttyOwner.has(shell) }),
		'vibe.signal.poll': (_m, send) => {
			const queue = shellSignals.get(shell) ?? [];
			shellSignals.delete(shell);
			send({ value: queue });
		},
		'vibe.jobs.list': (_m, send) => {
			const list = jobs.get(shell) ?? [];
			let text = '';
			const outputs: Uint8Array[] = [];
			const errors: Uint8Array[] = [];
			list.forEach((job, index) => {
				const output = drainOutput(job);
				outputs.push(output.stdout);
				errors.push(output.stderr);
				const marker = index === list.length - 1 ? '+' : index === list.length - 2 ? '-' : ' ';
				const signal = Object.keys(SIGNALS).find((name) => SIGNALS[name] === (job.status ?? 0) - 128);
				const label =
					job.state !== 'Done' || !job.status
						? job.state
						: signal
							? (signalLabels[signal] ?? signal)
							: 'Exit ' + job.status;
				text +=
					'[' +
					job.id +
					']' +
					marker +
					'  ' +
					label.padEnd(24) +
					job.command +
					(job.state === 'Running' ? ' &' : '') +
					'\n';
			});
			jobs.set(
				shell,
				list.filter((job) => job.state !== 'Done')
			);
			send({
				value: {
					stdout: Array.from(concat([...outputs, encoder.encode(text)])),
					stderr: Array.from(concat(errors)),
				},
			});
		},
		'vibe.jobs.fg': (m, send) => {
			const job = pick(shell, m['spec']);
			if (!job) {
				send({ error: 'fg: ' + (typeof m['spec'] === 'string' ? m['spec'] : 'current') + ': no such job' });
				return;
			}
			jobs.set(
				shell,
				(jobs.get(shell) ?? []).filter((item) => item !== job)
			);
			const reply = (prefix: string, suffix: string, status: number): void => {
				job.settle = undefined;
				const output = drainOutput(job);
				send({
					value: {
						stdout: Array.from(concat([encoder.encode(job.command + '\n' + prefix), output.stdout])),
						stderr: Array.from(concat([output.stderr, encoder.encode(suffix)])),
						status,
					},
				});
			};
			if (job.state === 'Done') {
				reply('', '', job.status ?? 0);
				return;
			}
			job.settle = reply;
			job.state = 'Running';
			foreground.set(shell, job);
			const child = internals.processes.get(job.pid);
			for (const record of child ? [child, ...descendants(child.pid)] : []) deliverOne(record, 'SIGCONT');
			job.finish?.();
		},
		'vibe.jobs.pid': (m, send) => {
			const job = pick(shell, m['spec']);
			if (job && job.state !== 'Done') send({ value: job.pid });
			else send({ error: 'kill: ' + String(m['spec']) + ': no such job' });
		},
		// cmd & : the statement runs as `dsh -c` in a job of its own; an
		// interactive shell's terminal gets its output as it comes
		'vibe.jobs.spawn': (m, send) => {
			const script = String(m['script'] ?? '');
			const env = (m['env'] as Record<string, string> | undefined) ?? {};
			const cwd = typeof m['cwd'] === 'string' ? m['cwd'] : '/';
			manager.spawn('/bin/dsh', ['-c', script], { cwd, env, _parentPid: shell } as never).then(
				(child) => {
					void child.stdin.close().catch(() => {});
					const job: Job = {
						id: 0,
						shell,
						pid: child.pid,
						command: script,
						state: 'Running',
						stdout: [],
						stderr: [],
						background: true,
					};
					addJob(job);
					const live = interactive.has(shell);
					send({ value: { id: job.id, pid: child.pid, interactive: live } });
					const pump = async (stream: ReadableStream<Uint8Array>, into: 'stdout' | 'stderr'): Promise<void> => {
						const reader = stream.getReader();
						for (;;) {
							const { done, value } = await reader.read();
							if (done) return;
							if (value?.length && !(live && toTerminal(shell, value))) job[into].push(value);
						}
					};
					void Promise.all([child.exit, pump(child.stdout, 'stdout'), pump(child.stderr, 'stderr')]).then(
						([code]) => complete(job, exitCode(child.pid, code))
					);
				},
				(error: unknown) => send({ error: errorText(error) })
			);
		},
		// the wait builtin: the jobs named (%N or a pid), or every running job
		'vibe.jobs.wait': (m, send) => {
			const specs = ((m['specs'] as unknown[] | undefined) ?? []).map(String);
			const list = jobs.get(shell) ?? [];
			const targets: Array<Job | null> = specs.length
				? specs.map((spec) =>
						/^\d+$/.test(spec)
							? (list.find((job) => job.pid === Number(spec)) ?? null)
							: (pick(shell, spec) ?? null)
					)
				: list.filter((job) => job.state !== 'Done');
			const outputs: Uint8Array[] = [];
			const errors: Uint8Array[] = [];
			let status = 0;
			let answered = false;
			const answer = (code: number): void => {
				if (answered) return;
				answered = true;
				waiting.delete(shell);
				for (const job of targets) if (job?.settle && job.state !== 'Done') job.settle = undefined;
				send({ value: { stdout: Array.from(concat(outputs)), stderr: Array.from(concat(errors)), status: code } });
			};
			const next = (index: number): void => {
				if (answered) return;
				if (index >= targets.length) return answer(status);
				const job = targets[index];
				if (!job) {
					status = 127;
					errors.push(encoder.encode('dsh: wait: ' + specs[index] + ': no such job\n'));
					return next(index + 1);
				}
				const collect = (): void => {
					job.settle = undefined;
					const output = drainOutput(job);
					outputs.push(output.stdout);
					errors.push(output.stderr);
					status = job.status ?? 0;
					jobs.set(
						shell,
						(jobs.get(shell) ?? []).filter((item) => item !== job)
					);
					next(index + 1);
				};
				if (job.state === 'Done') return collect();
				job.settle = collect;
			};
			waiting.set(shell, answer);
			next(0);
		},
		// kill %N: the job's process and every process it started
		'vibe.jobs.signal': (m, send) => {
			const job = pick(shell, m['spec']);
			if (!job || job.state === 'Done') {
				send({ error: 'kill: ' + String(m['spec']) + ': no such job' });
				return;
			}
			const raw = String(m['signal'] ?? 'SIGTERM').toUpperCase();
			const name = /^\d+$/.test(raw)
				? (Object.keys(SIGNALS).find((key) => SIGNALS[key] === Number(raw)) ?? raw)
				: raw.startsWith('SIG')
					? raw
					: 'SIG' + raw;
			if (!(name in SIGNALS)) {
				send({ error: 'kill: ' + raw + ': invalid signal specification' });
				return;
			}
			const child = internals.processes.get(job.pid);
			for (const record of child ? [...descendants(child.pid).reverse(), child] : []) deliverOne(record, name);
			if (job.finish && name === 'SIGCONT') job.finish();
			else if (job.finish && !ignoredByDefault.has(name) && !stopSignals.has(name)) {
				// its process is gone; the signal ends the stopped job
				job.state = 'Running';
				complete(job, 128 + SIGNALS[name]);
			}
			send({ value: true });
		},
		// A builtin that runs a child in the foreground without blocking the
		// shell (sleep on an interactive line): start answers a token once
		// the child runs, wait answers its result or null after up to `wait`
		// ms, and kill signals it when the builtin's own signal aborts (the
		// timeout builtin). ^C and ^Z reach it as the foreground job.
		'vibe.child.start': (m, send) => {
			const token = ++nextToken;
			const entry: { shell: number; job?: Job; result?: IpcReply } = { shell };
			started.set(token, entry);
			void runChild(
				shell,
				m,
				(reply) => {
					if (entry.job) entry.result = reply;
					else {
						started.delete(token);
						send(reply);
					}
				},
				(job) => {
					entry.job = job;
					send({ value: token });
				}
			);
		},
		'vibe.child.wait': (m, send) => {
			const token = Number(m['token']);
			const entry = started.get(token);
			if (!entry || entry.shell !== shell) {
				send({ error: 'ECHILD: no such child' });
				return;
			}
			const until = Date.now() + Math.min(Math.max(Number(m['wait']) || 0, 0), 1000);
			const answer = (): void => {
				if (entry.result) {
					started.delete(token);
					send(entry.result);
				} else if (Date.now() >= until) send({ value: null });
				else setTimeout(answer, 5);
			};
			answer();
		},
		// the output a running child wrote since the last read, so dsh can
		// write it as it comes instead of when the child ends
		'vibe.child.read': (m, send) => {
			const entry = started.get(Number(m['token']));
			if (!entry || entry.shell !== shell || !entry.job || entry.result) {
				send({ value: null });
				return;
			}
			const output = drainOutput(entry.job);
			send({ value: output.stdout.length || output.stderr.length ? { stdout: Array.from(output.stdout), stderr: Array.from(output.stderr) } : null });
		},
		'vibe.child.kill': (m, send) => {
			const entry = started.get(Number(m['token']));
			const job = entry?.shell === shell ? entry.job : undefined;
			const child = job ? internals.processes.get(job.pid) : undefined;
			const name = String(m['signal'] ?? 'SIGTERM');
			if (job?.signalForeground && name in SIGNALS) {
				void job.signalForeground(SIGNALS[name]).then(() => send({value: true}), error => send({error: errorText(error)}));
				return;
			}
			if (child && name in SIGNALS)
				for (const record of [...descendants(child.pid).reverse(), child]) deliverOne(record, name);
			send({ value: !!child });
		},
		'vibe.jobs.bg': (m, send) => {
			const job = pick(shell, m['spec']);
			if (!job || job.state === 'Done') {
				send({ error: 'bg: ' + (typeof m['spec'] === 'string' ? m['spec'] : 'current') + ': no such job' });
				return;
			}
			job.state = 'Running';
			const child = internals.processes.get(job.pid);
			for (const record of child ? [child, ...descendants(child.pid)] : []) deliverOne(record, 'SIGCONT');
			job.finish?.();
			send({ value: '[' + job.id + ']+ ' + job.command + ' &\n' });
		},
	});

	// Stopped processes get no kernel service until SIGCONT.
	const gate = (pid: number, table: IpcTable): void => {
		for (const [name, call] of Object.entries(table)) {
			table[name] = ((message, send) => {
				const run = () => {
					const record = internals.processes.get(pid);
					// buildFuncs can run during spawn, before the record is published.
					scheduler.run(pid, record?.nice ?? 0, () => {
						if (record && !alive(record)) return;
						if (stopped.has(pid)) {
							const queue = held.get(pid) ?? [];
							queue.push(run); held.set(pid, queue); return;
						}
						const start = performance.now();
						try { call(message, send); }
						finally { if (record) record.systemMicros = (record.systemMicros ?? 0) + (performance.now() - start) * 1000; }
					});
				};
				if (!stopped.has(pid)) return run();
				const queue = held.get(pid) ?? [];
				queue.push(run);
				held.set(pid, queue);
			}) satisfies IpcFunc;
		}
	};
	extendGuestIpc(manager, (pid, table) => {
		Object.assign(table, jobFuncs(pid));
		gate(pid, table);
	});
	const originalSpawnFuncs = internals.buildSpawnFuncs.bind(manager);
	internals.buildSpawnFuncs = (holder: unknown, callerPid?: number): IpcTable => {
		const table = originalSpawnFuncs(holder, callerPid);
		if (callerPid === undefined || callerPid <= 0) return table;
		table['process.spawnSync'] = (message, send) => {
			void runChild(callerPid, message, send);
		};
		gate(callerPid, table);
		return table;
	};

	// proc.readStdin of a terminal child takes the terminal's lines (held
	// while the child is stopped, like the gated kernel calls).
	const originalEngineFactory = internals.engineFactory.bind(manager);
	internals.engineFactory = (pid, funcs) => {
		const own = funcs['proc.readStdin'];
		if (own)
			funcs['proc.readStdin'] = (message, send) => {
				if(message['max']===0)return send({value:[]});
				if (!ttyOwner.has(pid)) return own(message, send);
				const read = (): void => send({ value: ttyChunk(pid) });
				if (!stopped.has(pid)) return read();
				const queue = held.get(pid) ?? [];
				queue.push(read);
				held.set(pid, queue);
			};
		return originalEngineFactory(pid, funcs);
	};

	const exitCode = (pid: number, code: number): number => {
		const signal = killedBy.get(pid);
		return signal ? 128 + SIGNALS[signal] : code;
	};
	return {
		deliver,
		exitCode,
		markInteractive: (pid) => {
			interactive.add(pid);
		},
		state: (pid) => (stopped.has(pid) ? 'T' : 'S'),
		setNice: (pid, nice) => {
			const record = internals.processes.get(pid);
			if (!record) return false;
			record.nice = nice;
			return true;
		},
		setForeign: (pid, target) => {
			if (target) foreign.set(pid, target);
			else foreign.delete(pid);
		},
		startsToTerminal: (pid) => spawningToTerminal.has(pid),
	};
};
