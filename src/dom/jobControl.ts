// Signal dispositions and shell job control for Dusk guest processes.
// Workers cannot be paused or preempted by the browser, so this is an
// emulation: a stopped process has its kernel IPC calls held until SIGCONT,
// default fatal signals end the worker and report 128+n, and the terminal's
// ^C, ^Z and ^\ are routed to the shell's foreground job.
import type { ProcessManager } from '@nightnetwork/dusk';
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
	pid: number;
	ppid: number;
	pgid: number;
	argv0: string;
	execPath: string;
	argv: string[];
	handle: { kill(): void };
	signalListeners: Set<string>;
}
interface Internals {
	processes: Map<number, Record_>;
	dispatchByPid: Map<number, (js: string) => Promise<void>>;
	_deliverSignal(pid: number, signal: string): void;
	buildSpawnFuncs(holder: unknown, callerPid?: number): IpcTable;
}
interface Job {
	id: number;
	shell: number;
	pid: number;
	command: string;
	state: 'Running' | 'Stopped' | 'Done';
	status?: number;
	stdout: Uint8Array[];
	stderr: Uint8Array[];
	// Pending reply to the shell that waits for this job, if any.
	settle?: (prefix: string, suffix: string, status: number) => void;
}

export interface JobControl {
	deliver(pid: number, signal: string): void;
	exitCode(pid: number, code: number): number;
	markInteractive(pid: number): void;
	state(pid: number): ProcessState;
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

export const installJobControl = (manager: ProcessManager): JobControl => {
	const internals = manager as unknown as Internals;
	const stopped = new Set<number>();
	const held = new Map<number, Array<() => void>>();
	const pendingWhileStopped = new Map<number, string[]>();
	const killedBy = new Map<number, string>();
	const shellSignals = new Map<number, string[]>();
	const interactive = new Set<number>();
	const foreground = new Map<number, Job>();
	const jobs = new Map<number, Job[]>();
	// Signals a guest registered process.on() handlers for (world patch).
	const listening = new Map<number, Set<string>>();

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
		if (signal === 'SIGTSTP') {
			if (!job) return;
			const child = internals.processes.get(job.pid);
			for (const record of child ? [child, ...descendants(child.pid)] : []) stop(record);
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
		if (job) {
			const child = internals.processes.get(job.pid);
			for (const record of child ? [child, ...descendants(child.pid)] : []) deliverOne(record, signal);
		}
		queueShell(shell, signal);
	};
	const deliverOne = (record: Record_, signal: string): void => {
		if (signal === 'SIGKILL') return terminate(record, signal);
		if (interactive.has(record.pid) && (signal === 'SIGINT' || signal === 'SIGQUIT' || signal === 'SIGTSTP'))
			return routeTerminal(record, signal);
		if (stopSignals.has(signal)) return stop(record);
		if (signal === 'SIGCONT') {
			resume(record);
			if (!isShell(record)) dispatch(record, signal);
			return;
		}
		if (stopped.has(record.pid)) {
			const pending = pendingWhileStopped.get(record.pid) ?? [];
			pending.push(signal);
			pendingWhileStopped.set(record.pid, pending);
			return;
		}
		if (isShell(record)) {
			// Interactive shells ignore SIGTERM, like bash.
			if (interactive.has(record.pid) && signal === 'SIGTERM') return;
			if (ignoredByDefault.has(signal)) return;
			queueShell(record, signal);
			setTimeout(() => {
				if (alive(record)) terminate(record, signal);
			}, GRACE_MS);
			return;
		}
		dispatch(record, signal);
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

	// Runs a child for a guest's spawnSync and keeps its output until the
	// call returns, so ^Z can hand control back to the shell early.
	const runChild = async (
		callerPid: number,
		message: Record<string, unknown>,
		send: (reply: IpcReply) => void
	): Promise<void> => {
		const options = {
			...((message['options'] as Record<string, unknown> | undefined) ?? {}),
			_parentPid: callerPid,
		};
		const args = ((message['args'] as unknown[] | undefined) ?? []).map(String);
		const command = String(message['command']);
		let child: Awaited<ReturnType<ProcessManager['spawn']>>;
		try {
			child = await manager.spawn(command, args, options as never);
		} catch (error) {
			send({ error: errorText(error) });
			return;
		}
		void child.stdin.close().catch(() => {});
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
		const pump = async (stream: ReadableStream<Uint8Array>, into: 'stdout' | 'stderr'): Promise<void> => {
			const reader = stream.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				if (value?.length) job[into].push(value);
			}
		};
		const [code] = await Promise.all([child.exit, pump(child.stdout, 'stdout'), pump(child.stderr, 'stderr')]);
		job.status = exitCode(child.pid, code);
		job.state = 'Done';
		if (foreground.get(callerPid) === job) foreground.delete(callerPid);
		job.settle?.('', '', job.status);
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
		},
		'vibe.jobs.pid': (m, send) => {
			const job = pick(shell, m['spec']);
			if (job && job.state !== 'Done') send({ value: job.pid });
			else send({ error: 'kill: ' + String(m['spec']) + ': no such job' });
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
			send({ value: '[' + job.id + ']+ ' + job.command + ' &\n' });
		},
	});

	// Stopped processes get no kernel service until SIGCONT.
	const gate = (pid: number, table: IpcTable): void => {
		for (const [name, call] of Object.entries(table)) {
			table[name] = ((message, send) => {
				if (!stopped.has(pid)) return call(message, send);
				const queue = held.get(pid) ?? [];
				queue.push(() => call(message, send));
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
	};
};
