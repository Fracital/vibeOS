// python3 in dsh writes its output as it comes. Dusk's python.exec runs the
// code on its Pyodide with a batched stdout and answers the whole output once
// the code ends, so a loop that prints and sleeps showed nothing until then,
// and ^C (the shell gave up waiting) dropped it. vibe.py.start runs the same
// code on the same Pyodide instance with per-write handlers; the shell drains
// the writes with vibe.py.read while it waits with vibe.py.wait, and
// vibe.py.kill raises KeyboardInterrupt through Pyodide's interrupt buffer.
import type { ProcessManager } from '@nightnetwork/dusk';
import type { IpcFunc, IpcReply, IpcTable } from './guestVfs';

interface Pyodide {
	setStdout(options: { write(buffer: Uint8Array): number }): void;
	setStderr(options: { write(buffer: Uint8Array): number }): void;
	setInterruptBuffer(buffer: Int32Array): void;
	runPython(code: string): unknown;
	runPythonAsync(code: string): Promise<unknown>;
}
interface Run {
	pid: number;
	stdout: Uint8Array[];
	stderr: Uint8Array[];
	interrupt?: Int32Array;
	killed: boolean;
	result?: { stdout: number[]; stderr: number[]; exitCode: number };
}

const concat = (parts: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) out.set(part, at), (at += part.length);
	return out;
};
const encoder = new TextEncoder();

export const installPythonStreaming = (manager: ProcessManager): void => {
	const runs = new Map<number, Run>();
	let nextToken = 0;
	// One Pyodide serves every process and its stdout handler is global, so
	// runs (these and Dusk's own python.exec) take turns.
	let turn: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const next = turn.then(work, work);
		turn = next.catch(() => {});
		return next;
	};
	let pyodide: Promise<Pyodide> | undefined;
	// Dusk keeps its Pyodide private; Python code hands out the API object
	// (pyodide_js), so this is the instance Dusk loaded, not a second one.
	const instance = (exec: IpcFunc): Promise<Pyodide> =>
		(pyodide ??= new Promise<Pyodide>((resolve, reject) => {
			// binds no names in the globals every run shares
			exec({ code: '__import__("js").__vibePyodide = __import__("pyodide_js")' }, (reply) => {
				const g = globalThis as { __vibePyodide?: Pyodide };
				const py = g.__vibePyodide;
				delete g.__vibePyodide;
				const result = reply.value as { exitCode?: number; stderr?: string } | undefined;
				if (py && !reply.error && !result?.exitCode) resolve(py);
				else reject(Error(reply.error ?? result?.stderr ?? 'Pyodide is unavailable'));
			});
		}).catch((error: unknown) => {
			pyodide = undefined;
			throw error;
		}));

	const execute = async (exec: IpcFunc, run: Run, message: Record<string, unknown>): Promise<void> => {
		let exitCode = 0;
		try {
			const py = await instance(exec);
			const take = (into: Uint8Array[]) => (buffer: Uint8Array): number => {
				// Pyodide reuses the buffer for the next write
				into.push(buffer.slice());
				return buffer.length;
			};
			py.setStdout({ write: take(run.stdout) });
			py.setStderr({ write: take(run.stderr) });
			run.interrupt = new Int32Array(new SharedArrayBuffer(4));
			py.setInterruptBuffer(run.interrupt);
			if (run.killed) run.interrupt[0] = 2;
			const argv = (message['argv'] as string[] | undefined) ?? ['python3'];
			const scriptPath = message['scriptPath'] as string | undefined;
			// the same setup as Dusk's python.exec
			py.runPython(
				`\nimport sys, io\nsys.argv = ${JSON.stringify(argv)}\nsys.stdin = io.StringIO(${JSON.stringify(String(message['stdin'] ?? ''))})\n${scriptPath ? `__file__ = ${JSON.stringify(scriptPath)}` : ''}\n`
			);
			try {
				await py.runPythonAsync(String(message['code'] ?? ''));
			} catch (error) {
				run.stderr.push(encoder.encode((error instanceof Error ? error.message : String(error)) + '\n'));
				exitCode = 1;
			}
			// a ^C that came after the code ended must not reach the next run
			run.interrupt[0] = 0;
		} catch (error) {
			run.stderr.push(encoder.encode('python3: ' + (error instanceof Error ? error.message : String(error)) + '\n'));
			exitCode = 1;
		}
		run.result = {
			stdout: Array.from(concat(run.stdout.splice(0))),
			stderr: Array.from(concat(run.stderr.splice(0))),
			exitCode: run.killed ? 130 : exitCode,
		};
	};

	// Dusk adds the python.* calls (its netFuncs) after buildFuncs, so they
	// are replaced where the process's whole table goes to its engine.
	const internals = manager as unknown as { engineFactory(pid: number, funcs: IpcTable): Promise<unknown> };
	const originalEngineFactory = internals.engineFactory.bind(manager);
	internals.engineFactory = (pid, table) => {
		const exec = table['python.exec'];
		if (exec) addPythonCalls(pid, table, exec);
		return originalEngineFactory(pid, table);
	};
	const addPythonCalls = (pid: number, table: IpcTable, exec: IpcFunc): void => {
		table['python.exec'] = (message, send) => {
			void inTurn(() => new Promise<void>((done) => exec(message, (reply) => (send(reply), done()))));
		};
		table['vibe.py.start'] = (message, send) => {
			const token = ++nextToken;
			const run: Run = { pid, stdout: [], stderr: [], killed: false };
			runs.set(token, run);
			void inTurn(() => execute(exec, run, message));
			send({ value: token });
		};
		const own = (message: Record<string, unknown>): Run | undefined => {
			const run = runs.get(Number(message['token']));
			return run?.pid === pid ? run : undefined;
		};
		table['vibe.py.read'] = (message, send) => {
			const run = own(message);
			if (!run || run.result || (!run.stdout.length && !run.stderr.length)) return send({ value: null });
			send({ value: { stdout: Array.from(concat(run.stdout.splice(0))), stderr: Array.from(concat(run.stderr.splice(0))) } });
		};
		table['vibe.py.wait'] = (message, send) => {
			const token = Number(message['token']);
			const run = own(message);
			if (!run) return send({ error: 'ESRCH: no such python run' });
			const until = Date.now() + Math.min(Math.max(Number(message['wait']) || 0, 0), 1000);
			const answer = (): void => {
				if (run.result) {
					runs.delete(token);
					send({ value: run.result } satisfies IpcReply);
				} else if (Date.now() >= until) send({ value: null });
				else setTimeout(answer, 5);
			};
			answer();
		};
		table['vibe.py.kill'] = (message, send) => {
			const run = own(message);
			if (run) {
				run.killed = true;
				if (run.interrupt) run.interrupt[0] = 2;
			}
			send({ value: !!run });
		};
	};
};
